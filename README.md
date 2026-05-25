# subctl-buddy

Hardware companion for [subctl](https://github.com/JBrashear/subctl). An
M5Stack ESP32 device on your desk that mirrors subctl state (dispatch
verdict across all accounts, active conversations, cost saved this month)
and lets you answer operator yes/no questions with a button tap instead of
opening Telegram.

Built on the wire protocol from
[claude-desktop-buddy](https://github.com/anthropics/claude-desktop-buddy) —
the firmware speaks the same Nordic UART Service JSON. The bridge daemon
translates subctl state into that protocol and routes button taps back to
subctl's notification inbox.

## Layout

```
bridge/             Bun + noble BLE central daemon (TypeScript)
firmware/           M5StickC Plus firmware (v0.1.x)
firmware-cores3/    M5Stack CoreS3 firmware (v0.2.0)
docs/               Design doc, integration notes, BLE investigation log
HANDOFF.md          Latest session state — read this first
```

## Status

**Phase 2 shipped (2026-05-24/25).** CoreS3 runs the v0.2.0 firmware:
animated pet (bufo GIF or one of 18 ASCII species) on the left half, live
subctl dashboard (dispatch verdict, account chips, conversation summary,
cost saved) in a thought-bubble on the right. Settings menu, buddy profile
overlay, level-up loop wired to real output-token counts. Bridge daemon
runs under launchd with KeepAlive + continuous BLE scan — device off/on
auto-reconnects in <1s once first-run BT permission is granted.

**Blocked on subctl-side surface:** the operator-prompt path (buddy receives
a question, taps APPROVE/DENY, reply lands in subctl). Firmware is wired;
waiting on `/api/asks/pending` from the subctl maintainer. See
`docs/handoff-subctl-surface.md`.

**StickC Plus:** still on v0.1.x. Wire protocol is forward-compat so it
still works with the new bridge, just renders the bare dashboard.

## Quick start

```bash
# One-time install of the launchd-supervised daemon
# (auto-opens System Settings → Bluetooth for the one-time TCC grant):
bridge/src/cli.ts install --device subctl-E4C1

# OR run manually:
cd bridge && bun run src/cli.ts daemon --device subctl-E4C1
```

If `subctl-buddy` resolves globally (wrapper at `~/.bun/bin/subctl-buddy`),
just `subctl-buddy install`.

## Read this next

- `HANDOFF.md` — full state-of-the-world, "where are we, what's next"
- `docs/design.md` — original architecture sketch
- `docs/handoff-subctl-surface.md` — what we need from the subctl maintainer to
  unblock the operator-prompt path
