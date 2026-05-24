# subctl-buddy

Hardware companion for [subctl](https://github.com/JBrashear/subctl). A small
ESP32-based device on your desk that mirrors subctl state (sessions running
across all accounts, rate-limit posture, recent events) and lets you answer
operator yes/no questions with a button tap instead of opening Telegram.

Built on the wire protocol from
[claude-desktop-buddy](https://github.com/anthropics/claude-desktop-buddy) —
the firmware speaks the same Nordic UART Service JSON, so the existing
firmware works as-is for ambient observation. The new piece is the **bridge
daemon** that translates subctl state into that protocol and routes button
taps back to subctl's notification inbox.

## Layout

```
bridge/      Bun + noble BLE central daemon (Phase 1)
firmware/    Per-device firmware forks (Phase 2+, currently empty)
docs/        Design doc, integration notes
```

## Status

- **Phase 1** (in progress): bridge daemon + reuse of existing
  claude-desktop-buddy firmware on M5StickC Plus.
- **Phase 2**: CoreS3 firmware fork with richer multi-account UI.
- **Phase 3**: Cardputer remote-replier for freeform text answers.

See `docs/design.md` for the full plan and the subctl integration surface.

## Quick start (Phase 1)

```bash
cd bridge
bun install
bun run src/index.ts
```

Requires:
- macOS with Bluetooth permission granted to the terminal/process
- subctl running locally (`subctl status` exits 0)
- An M5StickC Plus flashed with claude-desktop-buddy firmware, powered on

The bridge auto-discovers any BLE peripheral advertising the Nordic UART
Service with a name starting with `Claude`, connects, and starts streaming
subctl-derived heartbeats.
