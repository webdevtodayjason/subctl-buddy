# HANDOFF — subctl-buddy

**Last session:** 2026-05-24 (extended evening)
**Branch:** `main` (clean, 6 commits)
**Repo:** `/Users/sem/code/subctl-buddy/`

A hardware companion to subctl. ESP32 device on a desk mirrors subctl
state over BLE and lets the operator answer yes/no questions with a
button tap. Wire protocol forked from claude-desktop-buddy. Zero
dependency on the Claude desktop app — the firmware just happens to
speak that protocol.

---

## Current working state — what's live

| Component | State |
|---|---|
| **M5StickC Plus** firmware | ✅ v0.1.x — rebranded, encrypted BLE, paired. Hasn't been updated to v0.2.x — still has the older dashboard. Pet system unchanged. |
| **M5Stack CoreS3** firmware | ✅ **v0.2.0-cores3** — pet (18 ASCII species + bufo GIF if installed) on left, thought-bubble dashboard on right, stats sub-page, settings menu, About sub-page |
| **Bridge daemon** | ✅ Rich heartbeat with dispatch/accounts/convs/cost from `/api/state` v3.2.0. Survives BLE disconnects (exits cleanly, supervisor restarts). |
| **CLI surface** | ✅ `subctl-buddy daemon\|list\|pair\|forget\|flash\|install\|uninstall` |
| **Auto-start** | ✅ `subctl-buddy install` writes a launchd LaunchAgent (`com.jbrashear.subctl-buddy.plist`). KeepAlive + ThrottleInterval=10s. ⚠ First-run requires Bluetooth permission grant — see "Known limits" below. |
| **Config** | ✅ Persisted at `~/.config/subctl-buddy/config.json` |
| **Logs (when installed)** | `~/Library/Logs/subctl-buddy/{out,err}.log` |

---

## What the CoreS3 dashboard shows now

**Left half:** Animated pet (~144×80px at scale 2). If `/characters/bufo/` is
installed on LittleFS, that plays as full-color GIFs reacting to subctl state
(sleep / idle×9 variants / busy "typing" / attention / celebrate / dizzy /
heart). Else falls back to the 18-species ASCII zoo. **Tap the pet** → heart-
eyes one-shot.

**Right half:** Thought-bubble panel with:
- **Dispatch verdict** dot + label (GO / WARN / BLOCKED) + ready count "5/5"
- **5 account chips** with status-colored dot + alias (claude-/openai- prefix
  stripped) + provider tag (cld / oai)
- **Active conversations** count + freshest project + age
- **Cost saved this month** (USD, soft yellow)
- **Last msg Xs** heartbeat pulse

**Touch bar (bottom 40px):**
- Idle: **CYCLE** / **PET** / **MENU**
- During prompt: **APPROVE** / **DENY** / …
- Stats page open: **CLOSE** / **DONE** / MENU
- Settings menu open: **CLOSE** / — / —

Persona derivation:
- Pending prompt OR verdict=red → ATTENTION
- Not connected → IDLE (used to be SLEEP; IDLE renders better)
- sessionsRunning ≥ 1 → BUSY
- verdict=yellow → DIZZY
- default → IDLE

---

## Git history (this session's work)

```
3a3c904 feat(bridge): launchd auto-start + graceful disconnect handling
b5c667d feat(cores3): full-color GIF pets, settings menu, animation fixes
a68e0fd feat(cores3): rich dashboard with pet + thought-bubble panel
4c60b99 docs: add HANDOFF.md for next session
b877e3c fix(cores3): sprite double-buffer to eliminate dashboard flicker
4302675 fix(cores3): disable USB CDC on boot — unblocks BLE asymmetric-state bug
7ee56fe Initial scaffold: bridge daemon, dual-board firmware, handoff docs
```

---

## How auto-start works (and the macOS caveat)

`subctl-buddy install --device subctl-E4C1` writes
`~/Library/LaunchAgents/com.jbrashear.subctl-buddy.plist` and
`launchctl bootstrap`s it. The plist:

- `RunAtLoad: true` — starts at login
- `KeepAlive: true` — restarts on any exit (the daemon now exits non-zero on
  BLE disconnect by design — see `bridge/src/cmds/daemon.ts`'s `onDisconnect`)
- `ThrottleInterval: 10` — minimum 10s between respawns

**macOS Bluetooth permission caveat** (real, observed):
launchd-spawned processes don't inherit Terminal's Bluetooth permission via
TCC. On first install the daemon may silently hang at "targeting subctl-XXXX…"
because noble's scan is being denied without an error.

Workaround if the dashboard doesn't come up within ~30s of install:
1. **System Settings → Privacy & Security → Bluetooth** → enable `bun`
2. `launchctl kickstart -k gui/$(id -u)/com.jbrashear.subctl-buddy`

The install command's output prints this guidance so future-you doesn't have
to chase it. Once granted, the permission persists; subsequent boots Just Work.

---

## Bufo character (image pet)

Bufo's 16 GIFs (~600 KB) are **not in this repo** — they're separately
licensed (bufo.zone) and live at `/Users/sem/code/claude-desktop-buddy/
characters/bufo/`. To install on a fresh checkout:

```bash
cp -r ~/code/claude-desktop-buddy/characters/bufo \
      firmware-cores3/data/characters/
cd firmware-cores3
pio run -t uploadfs
```

When LittleFS contains `/characters/<name>/manifest.json`, the firmware uses
that GIF set. CYCLE button rotates GIF → ASCII species 0 → … → species 17 →
GIF. NVS persists the choice across reboots.

Single-gif states LOOP via `gif.reset()` (cheap — same open file handle, no
LittleFS re-read). The StickC's old close-and-freeze pattern was for ESP32-S1
BT-stack contention; the S3 has the headroom to animate continuously.

---

## Settings menu (current items)

| Item | Behavior | Persistence |
|---|---|---|
| Brightness | 5 levels (40/80/120/180/240) | NVS `buddy/bright` |
| Sound | Toggle on/off — gates every `beep()` call | NVS via `settingsSave()` |
| Demo mode | Cycles fake scenarios every 8s — for offline showoffs | RAM only |
| About | Sub-page: fw version, BT name, MAC, uptime, heap, owner | (read-only) |

Deferred to v2: Forget bond, Power off, Factory reset (all need
tap-twice-confirm UX).

---

## Known limits / blocked items

### Operator-prompt path is wired but blocked on subctl side

The CoreS3 firmware can:
- Receive a `prompt: {id, tool, hint}` field in the heartbeat → take over the
  body with an approval panel + APPROVE/DENY touch zones
- Send `{cmd:"permission", id, decision}` back over BLE on tap

The bridge daemon would normally read pending asks from
`GET http://127.0.0.1:8787/api/notifications/inbox` and forward them as
prompts. **That endpoint returns 404 in subctl v3.2.0** — the spec was
referenced in an earlier integration doc but never landed. Full handoff to the
subctl maintainer in `docs/handoff-subctl-surface.md`; the bridge's
`/api/notifications/inbox` poll has been removed to avoid log spam in the
meantime.

When the subctl-side surface ships, re-add the poll to
`bridge/src/cmds/daemon.ts` (the `getInbox()` import is still exported) and
the prompt path lights up automatically.

### `tokens` in the heartbeat is really a message count

`bridge/src/protocol.ts` sends `master.transcript_msgs` as the `tokens` field.
That's how many messages have happened, not actual token usage. The buddy's
level-up math (`stats.h`: `TOKENS_PER_LEVEL = 50000`) is calibrated for actual
tokens. Right now you'd need 50K *messages* to level up — unrealistic. Fix:
switch to `cost.totals.output_tokens` and bump `TOKENS_PER_LEVEL` to ~1-2M.

Also: `statsPollLevelUp()` is never called in the CoreS3 main loop, so even
if the threshold were crossed, the CELEBRATE one-shot wouldn't fire. Add the
poll near `derivePersona()`.

### StickC Plus is still on v0.1.x

All this session's pet/menu/dashboard work is CoreS3-only. The StickC firmware
under `firmware/` is unchanged from the prior session. If we want feature
parity, port the same protocol.ts heartbeat additions to `firmware/src/data.h`
and let the StickC consume them (its dashboard layout would need redesigning).

---

## How to resume

```bash
# Manually (this session's flow):
cd /Users/sem/code/subctl-buddy/bridge
bun run src/cli.ts daemon --device subctl-E4C1

# As a launchd agent (first-run needs BT permission grant):
bun run src/cli.ts install --device subctl-E4C1
# … grant Bluetooth permission to `bun` if dashboard hangs …
launchctl kickstart -k gui/$(id -u)/com.jbrashear.subctl-buddy

# To stop the launchd agent:
bun run src/cli.ts uninstall

# To see what's advertising:
bun run src/cli.ts list
```

To reflash either firmware:
```bash
cd /Users/sem/code/subctl-buddy/firmware-cores3   # or firmware/
pio run -t upload
pio run -t uploadfs   # CoreS3 only — uploads bufo if staged in data/
```

---

## Inventory (verified hardware)

| Board | MAC | Chip | Role |
|---|---|---|---|
| M5StickC Plus | `f0:24:f9:bb:5f:d8` | ESP32-PICO-D4 | Ambient desk indicator. Flashed + paired. **Still on v0.1.x.** |
| M5StickC Plus 2 | `f0:24:f9:99:02:10` | ESP32-PICO-V3-02 + PSRAM | Spare (lighter orange shell) |
| M5Stack CoreS3 | `24:ec:4a:36:e4:c0` | ESP32-S3 | **Primary operator device.** Running v0.2.0-cores3. |
| M5AtomS3R | `48:ca:43:3a:03:6c` | ESP32-S3 + PSRAM + magnetometer | Future wearable / pocket indicator |
| M5Cardputer | `b0:81:84:95:15:84` | ESP32-S3 | Future remote text-replier (keyboard) |
| M5StampS3 | (not scanned) | ESP32-S3 | Parked |

CoreS3's BT MAC = base + 1, so it advertises as `subctl-E4C1`.
StickC's BT MAC = base + 2, so it advertises as `subctl-5FDA`.

---

## Next-session candidates

1. **Hook up real token counts** for the level-up loop (see Known limits §2).
   ~15 min of bridge work + 1 line in main.cpp.
2. **Port the v0.2.0 architecture to the StickC.** The StickC's wire format
   ignores the `subctl.*` extension already, so the heartbeat is forward-compat.
   Just the dashboard rendering would need redesign for 135×240 portrait.
3. **Build a `subctl-buddy push <character-dir>` BLE-pushed character pipeline**
   (the StickC firmware has it via `xfer.h`; CoreS3 firmware doesn't yet —
   currently characters install via `pio run -t uploadfs` over USB only).
4. **Add Forget bond / Power off / Factory reset to the settings menu** —
   needs the tap-twice-confirm pattern the StickC's `applyReset()` uses.
5. **Visual rebrand** — custom subctl-themed mascot to replace bufo as the
   default. Awaits creative direction.
6. **When subctl-side `/api/asks/pending` ships:** re-add the poll, smoke test
   end-to-end with `subctl notify ask-yesno --to buddy --wait`.

---

## Reference paths

- Repo: `/Users/sem/code/subctl-buddy/`
- subctl install: `/Users/sem/.config/subctl/` (master is symlink to `evy/`)
- Bridge config: `/Users/sem/.config/subctl-buddy/config.json`
- Launchd plist (when installed): `~/Library/LaunchAgents/com.jbrashear.subctl-buddy.plist`
- Launchd logs: `~/Library/Logs/subctl-buddy/{out,err}.log`
- PlatformIO: `~/.local/bin/pio` (via pipx, Python 3.13)
- Upstream characters (bufo): `/Users/sem/code/claude-desktop-buddy/characters/`
