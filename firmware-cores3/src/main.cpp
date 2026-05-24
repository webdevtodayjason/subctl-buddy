// subctl-buddy CoreS3 firmware.
//
// Speaks the same wire protocol as firmware/ (the M5StickC Plus build), but
// renders to the CoreS3's 320×240 landscape touch display and uses three
// virtual touch buttons (M5.BtnA/B/C — bottom strip on M5Unified) instead of
// the physical A/B buttons.
//
// Layout:
//   24 px top:        status bar (firmware version, BLE state)
//   176 px middle:    dashboard (heartbeat state OR approval panel)
//   40 px bottom:     three touch zones with contextual labels
//
// Not yet:
//   - Pet rendering (waiting on art direction)
//   - GIF character pack (no xfer.h yet)
//   - Per-account columns (waiting on subctl-side state surface)
//   - Recent-events feed (waiting on /api/events SSE)

#include <M5Unified.h>
#include "ble_bridge.h"
#include "data.h"

static const char* FW_VERSION = "0.1.0-cores3";

static const int W = 320;
static const int H = 240;
static const int STATUS_H = 24;
static const int TOUCH_H = 40;
static const int BODY_Y = STATUS_H;
static const int BODY_H = H - STATUS_H - TOUCH_H;

// Off-screen canvas — all draw* helpers target this, then a single
// pushSprite blits to the LCD. Without this, full-frame redraws of the
// 320×240 panel show visible flicker because each fillRect + drawString
// triggers an immediate SPI burst to the LCD. CoreS3 has 8MB PSRAM so
// the 150KB framebuffer fits comfortably.
static M5Canvas canvas(&M5.Display);

static char btName[16] = "subctl";
static void startBt() {
  uint8_t mac[6] = {0};
  esp_read_mac(mac, ESP_MAC_BT);
  snprintf(btName, sizeof(btName), "subctl-%02X%02X", mac[4], mac[5]);
  bleInit(btName);
}

static TamaState tama;
static char    lastPromptId[40] = "";
static bool    responseSent = false;
static uint32_t promptArrivedMs = 0;
static uint32_t lastDraw = 0;

// Forward decl for the BLE writer (used by reply path).
static void sendCmd(const char* json) {
  size_t n = strlen(json);
  bleWrite((const uint8_t*)json, n);
  bleWrite((const uint8_t*)"\n", 1);
}

// ─── drawing ──────────────────────────────────────────────────────────────

static void drawStatusBar() {
  auto& d = canvas;
  d.fillRect(0, 0, W, STATUS_H, TFT_BLACK);
  d.drawFastHLine(0, STATUS_H - 1, W, 0x4208);   // subtle separator
  d.setTextSize(1);
  d.setTextDatum(top_left);
  d.setTextColor(TFT_WHITE, TFT_BLACK);
  d.setCursor(6, 8);
  d.printf("subctl-buddy %s", FW_VERSION);

  bool conn = bleConnected();
  bool sec  = bleSecure();
  uint16_t col = !conn ? TFT_DARKGRAY : (sec ? TFT_GREEN : TFT_ORANGE);
  const char* label = !conn ? "BLE: --" : (sec ? "BLE: secure" : "BLE: open");
  d.setTextColor(col, TFT_BLACK);
  d.setTextDatum(top_right);
  d.drawString(label, W - 6, 8);
  d.setTextDatum(top_left);
}

// Bottom strip — labels change based on whether a prompt is active.
static void drawTouchBar() {
  auto& d = canvas;
  bool inPrompt = tama.promptId[0] && !responseSent;

  d.fillRect(0, H - TOUCH_H, W, TOUCH_H, 0x1082);
  d.drawFastHLine(0, H - TOUCH_H, W, 0x4208);

  const int third = W / 3;
  if (inPrompt) {
    d.fillRect(0,         H - TOUCH_H + 1, third,         TOUCH_H - 1, 0x0440);  // green tinge
    d.fillRect(third,     H - TOUCH_H + 1, third,         TOUCH_H - 1, 0x4000);  // red tinge
    d.fillRect(third * 2, H - TOUCH_H + 1, W - third * 2, TOUCH_H - 1, 0x1082);
  }

  d.setTextDatum(middle_center);
  d.setTextSize(2);
  d.setTextColor(TFT_WHITE);
  if (inPrompt) {
    d.drawString("APPROVE", third / 2,             H - TOUCH_H / 2);
    d.drawString("DENY",    third + third / 2,     H - TOUCH_H / 2);
    d.drawString("…",       third * 2 + third / 2, H - TOUCH_H / 2);
  } else {
    d.setTextColor(TFT_DARKGRAY);
    d.drawString("—",   third / 2,             H - TOUCH_H / 2);
    d.drawString("—",   third + third / 2,     H - TOUCH_H / 2);
    d.drawString("MENU", third * 2 + third / 2, H - TOUCH_H / 2);
  }
  d.setTextDatum(top_left);
}

static void drawApproval() {
  auto& d = canvas;
  d.fillRect(0, BODY_Y, W, BODY_H, 0x2104);

  d.setTextSize(1);
  d.setTextColor(TFT_ORANGE, 0x2104);
  d.setTextDatum(top_left);
  d.setCursor(12, BODY_Y + 12);
  uint32_t waitedS = (millis() - promptArrivedMs) / 1000;
  d.printf("approve? %lus", (unsigned long)waitedS);

  d.setTextColor(TFT_WHITE, 0x2104);
  d.setTextSize(3);
  d.setCursor(12, BODY_Y + 32);
  // Tool name big; truncate to ~13 chars to keep on one line at size 3.
  char tool[14];
  strncpy(tool, tama.promptTool, sizeof(tool) - 1); tool[sizeof(tool) - 1] = 0;
  d.print(tool);

  d.setTextSize(1);
  d.setTextColor(TFT_LIGHTGRAY, 0x2104);
  // Hint wraps at ~45 chars (size 1, 6px/glyph, ~270px usable).
  int hlen = strlen(tama.promptHint);
  for (int row = 0; row * 45 < hlen && row < 4; row++) {
    int start = row * 45;
    int len = hlen - start; if (len > 45) len = 45;
    char buf[46]; memcpy(buf, tama.promptHint + start, len); buf[len] = 0;
    d.setCursor(12, BODY_Y + 80 + row * 12);
    d.print(buf);
  }

  if (responseSent) {
    d.setTextColor(TFT_DARKGRAY, 0x2104);
    d.setCursor(12, BODY_Y + BODY_H - 16);
    d.print("sent. waiting for subctl…");
  }
}

static void drawDashboard() {
  auto& d = canvas;
  d.fillRect(0, BODY_Y, W, BODY_H, TFT_BLACK);

  d.setTextDatum(top_left);
  d.setTextSize(2);
  d.setTextColor(tama.connected ? TFT_GREEN : TFT_DARKGRAY, TFT_BLACK);
  d.setCursor(12, BODY_Y + 12);
  d.print(tama.connected ? "subctl" : "subctl unreachable");

  d.setTextSize(1);
  d.setTextColor(TFT_LIGHTGRAY, TFT_BLACK);

  // Session stats row.
  d.setCursor(12, BODY_Y + 44);
  d.printf("sessions  %u total   %u running   %u waiting",
           tama.sessionsTotal, tama.sessionsRunning, tama.sessionsWaiting);

  // Latest msg.
  d.setCursor(12, BODY_Y + 64);
  d.printf("latest    %.40s", tama.msg);

  // Recent entries — show up to 4 lines, newest first.
  d.setCursor(12, BODY_Y + 92);
  d.setTextColor(TFT_DARKGRAY, TFT_BLACK);
  d.print("recent:");
  for (uint8_t i = 0; i < tama.nLines && i < 4; i++) {
    d.setTextColor(i == 0 ? TFT_WHITE : TFT_LIGHTGRAY, TFT_BLACK);
    d.setCursor(20, BODY_Y + 108 + i * 12);
    d.printf("%.42s", tama.lines[i]);
  }

  // Footer: tokens + age of last update.
  d.setTextColor(TFT_DARKGRAY, TFT_BLACK);
  d.setCursor(12, BODY_Y + BODY_H - 16);
  uint32_t age = tama.lastUpdated ? (millis() - tama.lastUpdated) / 1000 : 0;
  d.printf("tokens %lu   today %lu   last msg %lus",
           (unsigned long)tama.tokensToday + tama.lastUpdated,  // placeholder math
           (unsigned long)tama.tokensToday,
           (unsigned long)age);
}

static void drawSplash() {
  auto& d = canvas;
  d.clear(TFT_BLACK);
  d.setTextDatum(middle_center);
  d.setTextSize(4);
  d.setTextColor(TFT_WHITE);
  d.drawString("subctl", W / 2, H / 2 - 20);
  d.setTextSize(1);
  d.setTextColor(TFT_DARKGRAY);
  d.drawString("buddy awakens", W / 2, H / 2 + 14);
  d.drawString(FW_VERSION, W / 2, H / 2 + 30);
  d.drawString(btName, W / 2, H - 18);
  d.setTextDatum(top_left);
}

static void drawPasskey(uint32_t pk) {
  auto& d = canvas;
  d.clear(TFT_BLACK);
  d.setTextDatum(top_left);
  d.setTextSize(1);
  d.setTextColor(TFT_DARKGRAY);
  d.setCursor(12, 12);
  d.print("BLUETOOTH PAIRING");

  d.setTextDatum(middle_center);
  d.setTextSize(6);
  d.setTextColor(TFT_WHITE);
  char b[8]; snprintf(b, sizeof(b), "%06lu", (unsigned long)pk);
  d.drawString(b, W / 2, H / 2);

  d.setTextSize(1);
  d.setTextColor(TFT_DARKGRAY);
  d.drawString("enter on Mac", W / 2, H - 20);
  d.setTextDatum(top_left);
}

// ─── input ────────────────────────────────────────────────────────────────

static void handleTouch() {
  bool inPrompt = tama.promptId[0] && !responseSent;

  if (M5.BtnA.wasPressed()) {
    if (inPrompt) {
      char cmd[96];
      snprintf(cmd, sizeof(cmd),
        "{\"cmd\":\"permission\",\"id\":\"%s\",\"decision\":\"once\"}",
        tama.promptId);
      sendCmd(cmd);
      responseSent = true;
      M5.Speaker.tone(2400, 60);
      Serial.println("[touch] APPROVE sent");
    }
  }
  if (M5.BtnB.wasPressed()) {
    if (inPrompt) {
      char cmd[96];
      snprintf(cmd, sizeof(cmd),
        "{\"cmd\":\"permission\",\"id\":\"%s\",\"decision\":\"deny\"}",
        tama.promptId);
      sendCmd(cmd);
      responseSent = true;
      M5.Speaker.tone(600, 60);
      Serial.println("[touch] DENY sent");
    }
  }
  if (M5.BtnC.wasPressed()) {
    // Menu placeholder — not wired to anything yet.
    Serial.println("[touch] MENU (no-op yet)");
  }
}

// ─── setup / loop ─────────────────────────────────────────────────────────

void setup() {
  auto cfg = M5.config();
  M5.begin(cfg);
  M5.Display.setRotation(1);     // landscape, USB-C right
  M5.Display.setBrightness(180);
  M5.Speaker.setVolume(128);

  // Off-screen framebuffer for flicker-free redraws.
  canvas.setPsram(true);
  canvas.createSprite(W, H);
  canvas.fillSprite(TFT_BLACK);

  statsLoad();
  startBt();

  drawSplash();
  canvas.pushSprite(0, 0);
  delay(1500);

  canvas.fillSprite(TFT_BLACK);
  drawStatusBar();
  drawDashboard();
  drawTouchBar();
  canvas.pushSprite(0, 0);

  Serial.printf("subctl-buddy CoreS3 %s — advertising as %s\n",
                FW_VERSION, btName);
}

void loop() {
  M5.update();
  uint32_t now = millis();

  dataPoll(&tama);

  // Passkey takeover — when the BLE stack is asking for one, we MUST show
  // it (the only way the operator can complete pairing). Drives all other
  // UI off the screen until pairing completes or the passkey is cleared.
  static uint32_t lastPk = 0;
  uint32_t pk = blePasskey();
  if (pk) {
    if (pk != lastPk) {
      lastPk = pk;
      drawPasskey(pk);
      canvas.pushSprite(0, 0);
      M5.Speaker.tone(1800, 60);
      Serial.printf("[ble] passkey %06lu shown on screen\n", (unsigned long)pk);
    }
    delay(50);
    return;
  } else if (lastPk) {
    // Passkey cleared (auth done or disconnect) — repaint full UI.
    lastPk = 0;
    canvas.fillSprite(TFT_BLACK);
    drawStatusBar();
    drawDashboard();
    drawTouchBar();
    canvas.pushSprite(0, 0);
  }

  // Prompt arrival edge — switch UI immediately and beep.
  if (strcmp(tama.promptId, lastPromptId) != 0) {
    strncpy(lastPromptId, tama.promptId, sizeof(lastPromptId) - 1);
    lastPromptId[sizeof(lastPromptId) - 1] = 0;
    responseSent = false;
    if (tama.promptId[0]) {
      promptArrivedMs = now;
      M5.Speaker.tone(1200, 80);
      Serial.printf("[prompt] %s: %s\n", tama.promptTool, tama.promptHint);
    }
  }

  handleTouch();

  // Redraw only when state actually changed, or every 1s as a heartbeat
  // (so the "last msg Xs ago" footer stays current). Full-body repaints at
  // 4Hz visibly flicker on the 320×240 panel; this gates them aggressively.
  bool needsPush = false;

  static bool lastInPrompt = false;
  bool inPrompt = tama.promptId[0] && !responseSent;
  if (inPrompt != lastInPrompt) {
    lastInPrompt = inPrompt;
    drawTouchBar();
    needsPush = true;
  }

  static uint16_t lastLineGen = 0xFFFF;
  static uint8_t lastWaiting = 0xFF;
  static uint8_t lastRunning = 0xFF;
  static uint8_t lastTotal = 0xFF;
  static uint32_t lastTokens = 0;
  bool stateChanged =
       tama.lineGen != lastLineGen
    || tama.sessionsWaiting != lastWaiting
    || tama.sessionsRunning != lastRunning
    || tama.sessionsTotal != lastTotal
    || tama.tokensToday != lastTokens;

  if (stateChanged || now - lastDraw > 1000) {
    lastDraw = now;
    lastLineGen = tama.lineGen;
    lastWaiting = tama.sessionsWaiting;
    lastRunning = tama.sessionsRunning;
    lastTotal = tama.sessionsTotal;
    lastTokens = tama.tokensToday;
    drawStatusBar();
    if (inPrompt) drawApproval();
    else          drawDashboard();
    needsPush = true;
  }

  if (needsPush) canvas.pushSprite(0, 0);

  delay(20);
}
