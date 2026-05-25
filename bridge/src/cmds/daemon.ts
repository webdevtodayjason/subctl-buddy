// subctl-buddy bridge — main loop.
//
// 1. discover + connect to first BLE peripheral advertising NUS with a name
//    starting with "subctl-" (legacy: "Claude-")
// 2. poll subctl status (1s), dashboard state (5s)
// 3. on any change, push a heartbeat over BLE
// 4. on incoming {cmd:"permission",id,decision}, submit reply to subctl

import { discoverFirstBuddy, type BuddyLink } from "../ble.ts";
import { getStatus, getState, replyAsk } from "../subctl.ts";
import { buildHeartbeat, type Heartbeat } from "../protocol.ts";
import { upsertDevice } from "../config.ts";

const TICK_STATUS = 1000;
const TICK_STATE  = 5000;
const KEEPALIVE   = 10_000;
// Pending-asks poll disabled — /api/notifications/inbox returned 404 in
// v3.2.0 (referenced in an earlier integration doc but never landed). Will
// be re-enabled once the subctl-side surface ships (see
// docs/handoff-subctl-surface.md).

let lastHbJson = "";
let lastSentAt = 0;

async function pushIfChanged(link: BuddyLink, hb: Heartbeat) {
  const j = JSON.stringify(hb);
  const now = Date.now();
  // Send on change, or every KEEPALIVE — matches Claude desktop's pattern so
  // the firmware's 30s "stale connection" detector stays happy.
  if (j === lastHbJson && now - lastSentAt < KEEPALIVE) return;
  const reason = j === lastHbJson ? "keepalive" : "changed";
  lastHbJson = j;
  lastSentAt = now;
  try {
    await link.write(hb);
    console.log(`[hb] ${reason} → ${j.length}B`);
  } catch (e) {
    console.error(`[hb] write FAILED:`, e);
    throw e;
  }
}

async function sendTime(link: BuddyLink) {
  // Firmware draws its clock face from this. Send once on connect; resend on
  // the daily-rollover boundary if we cared about it (we don't, yet).
  const now = Math.floor(Date.now() / 1000);
  const tzOffset = -new Date().getTimezoneOffset() * 60;
  await link.write({ time: [now, tzOffset] });
}

async function sendOwner(link: BuddyLink) {
  // Firmware shows "Jason's Buddy" on the splash + pet screen if owner is set.
  const owner = process.env.SUBCTL_OWNER_NAME || process.env.USER || "operator";
  await link.write({ cmd: "owner", name: owner });
}

async function handleIncoming(obj: unknown) {
  if (!obj || typeof obj !== "object") return;
  const o = obj as Record<string, unknown>;

  if (o.cmd === "permission" && typeof o.id === "string" && typeof o.decision === "string") {
    const answer = o.decision === "once" ? "yes" : "no";
    console.log(`[reply] id=${o.id} answer=${answer}`);
    const ok = await replyAsk(o.id, answer);
    console.log(`[reply] subctl ack: ${ok}`);
    return;
  }

  // Acks for our commands (name/owner/status/etc) — just log.
  if (typeof o.ack === "string") {
    console.log(`[ack] ${o.ack} ok=${o.ok}`);
  }
}

export async function runDaemon(args: string[] = []): Promise<void> {
  // Optional: --device <name> targets a specific peripheral by localName.
  let targetName: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--device" && args[i + 1]) {
      targetName = args[i + 1];
      i++;
    }
  }

  console.log("[bridge] subctl-buddy starting");
  console.log(targetName
    ? `[bridge] scanning continuously for ${targetName}…`
    : "[bridge] scanning continuously for subctl-* BLE peripherals…");

  // timeoutMs=0 → scan forever. When the device is powered off, the daemon
  // sits in the scan call until the device re-advertises; reconnect is
  // typically <1s after power-on (one BLE advertising interval).
  const link = await discoverFirstBuddy(0, targetName);
  console.log(`[bridge] connected: ${link.name}`);
  console.log(`[trace] step 1: upsertDevice`);
  await upsertDevice(link.name, link.id);
  console.log(`[trace] step 2: onLine handler attached`);
  link.onLine(handleIncoming);

  // BLE link dropped — peripheral unplugged, out of range, etc. Exit so
  // the supervisor (launchd via `subctl-buddy install`) restarts us; the
  // alternative is in-process reconnect which previously piled up event
  // listeners on every failed write and degraded silently.
  link.onDisconnect(() => {
    console.error(`[bridge] BLE link to ${link.name} dropped — exiting (supervisor restarts)`);
    process.exit(1);
  });

  console.log(`[trace] step 3: sendTime`);
  try { await sendTime(link); console.log(`[trace] step 3 ok`); }
  catch (e) { console.error(`[trace] step 3 FAILED:`, e); throw e; }

  console.log(`[trace] step 4: sendOwner`);
  try { await sendOwner(link); console.log(`[trace] step 4 ok`); }
  catch (e) { console.error(`[trace] step 4 FAILED:`, e); throw e; }

  // Cached views — each updater refreshes its slice on its own cadence.
  let cachedStatus: Awaited<ReturnType<typeof getStatus>> = null;
  let cachedState:  Awaited<ReturnType<typeof getState>>  = null;
  let cachedInbox:  Awaited<ReturnType<typeof getInbox>>  = [];

  const tickStatus = setInterval(async () => {
    cachedStatus = await getStatus();
    await pushIfChanged(link, buildHeartbeat(cachedStatus, cachedState, cachedInbox));
  }, TICK_STATUS);

  const tickState = setInterval(async () => {
    cachedState = await getState();
    await pushIfChanged(link, buildHeartbeat(cachedStatus, cachedState, cachedInbox));
  }, TICK_STATE);

  // First-pass populate so we send something within ~1s of connect.
  cachedStatus = await getStatus();
  cachedState  = await getState();
  await pushIfChanged(link, buildHeartbeat(cachedStatus, cachedState, cachedInbox));

  const shutdown = async () => {
    console.log("\n[bridge] shutting down");
    clearInterval(tickStatus);
    clearInterval(tickState);
    await link.disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

