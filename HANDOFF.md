# HANDOFF — subctl-buddy

**Last session:** 2026-05-24
**Branch:** `main` (clean, 3 commits)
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
| **M5StickC Plus** firmware | ✅ Rebranded (subctl-XXXX BLE name, all info-page copy), encrypted BLE, paired |
| **M5Stack CoreS3** firmware | ✅ Landscape dashboard, sprite-buffered (no flicker), encrypted BLE, paired, live subctl heartbeats flowing |
| **Bridge daemon** | ✅ Running against CoreS3 (PID may vary; relaunch with `bun run src/cli.ts daemon --device subctl-E4C1`). Pushes heartbeats every state-change + 10s keepalive |
| **CLI surface** | ✅ `subctl-buddy daemon|list|pair|forget|flash` all working, `--device <name>` flag for targeting |
| **Config** | ✅ Persisted at `~/.config/subctl-buddy/config.json` |

You can watch the bridge "breathe": CoreS3's `last msg Xs` counter
ticks 0..9, daemon's keepalive fires, counter resets. Token count
updates as subctl's `master.transcript_msgs` grows.

---

## Git history

```
b877e3c fix(cores3): sprite double-buffer to eliminate dashboard flicker
4302675 fix(cores3): disable USB CDC on boot — unblocks BLE asymmetric-state bug
7ee56fe Initial scaffold: bridge daemon, dual-board firmware, handoff docs
```

---

## Last decision

Stayed on the legacy `ESP32 BLE Arduino @ 2.0.0` library rather than
porting to NimBLE. The CDC-disable + sprite-buffer fixes resolved both
the asymmetric-connection bug and the flicker, so the NimBLE port is no
longer urgent. It remains a known-good backup if Bluedroid issues
resurface (see `docs/cores3-ble-investigation.md`).

---

## Next step (when you come back)

**Pick one of these. None are blocked; each is self-contained.**

### Quick polish (~30 min each)

- **Bump CoreS3 font sizes** — body fields are size 1 (6px tall) on a
  320×240 panel; Jason noticed they're small. `drawDashboard()` in
  `firmware-cores3/src/main.cpp` is the place. Try size 2 for "sessions
  …" and "latest …" rows, size 1 stays for the recent feed.
- **Wire the CoreS3 MENU touch zone** — `M5.BtnC` currently logs but
  does nothing. Natural first action: brightness cycle, or
  enter/exit demo mode (`dataSetDemo(true)`).
- **Touch labels go dim when daemon is disconnected** — currently APPROVE/DENY
  still show colored even when there's no prompt to approve. Cosmetic.

### Bigger items

- **Visual rebrand** — still using upstream ASCII species + bufo GIF.
  Jason wants subctl-themed art. Awaits creative direction. See
  conversation log around the "we need our own ASCII graphics" turn.
- **CoreS3 dashboard polish** — once subctl-side `/api/asks/pending`
  surface ships (see `docs/handoff-subctl-surface.md`), wire the
  prompt-arrival path on CoreS3 (the `prompt` field handler is there
  but never tested with real data). Then design the account-columns
  layout — needs the data to flow first.
- **CoreS3 BLE re-encryption** — characteristics currently have
  `ESP_GATT_PERM_READ` / `WRITE` (no encryption required) as part of
  the CDC=0 debugging. Pairing happens anyway via leftover macOS bond,
  so the link comes up `BLE: secure`. Re-enabling `_ENCRYPTED` on the
  characteristics should still work and would make the security claim
  match the firmware. Worth a careful test before committing.

### Blocked (waiting on others)

- **Operator-loop end-to-end test** — needs the other subctl dev to
  implement either (a) a watcher on `inbox.jsonl` for `acked:false`
  entries, or (b) a `subctl notify reply --id X --answer yes` CLI
  verb. Full spec in `docs/handoff-subctl-surface.md`. Jason handed
  the doc to that dev mid-session.

---

## Open questions

- **Channel routing** — does subctl-side dev want to add `--to
  telegram,buddy` to `notify ask-*`? Discussed as optional in handoff
  doc but not pinned down. Jason hasn't decided what the operator UX
  should be — both channels always, or per-ask routing.
- **What to do with the StampS3 and second StickC Plus 2** — both are
  parked. Jason has them but no clear role. Could be ambient
  indicators in other rooms, or spares.

---

## Inventory (verified hardware)

| Board | MAC | Chip | Role |
|---|---|---|---|
| M5StickC Plus | `f0:24:f9:bb:5f:d8` | ESP32-PICO-D4 | Ambient desk indicator. Flashed + paired |
| M5StickC Plus 2 | `f0:24:f9:99:02:10` | ESP32-PICO-V3-02 + PSRAM | Spare (lighter orange shell) |
| M5Stack CoreS3 | `24:ec:4a:36:e4:c0` | ESP32-S3 | **Primary operator device.** DIN-mounted, 9V powered, paired |
| M5AtomS3R | `48:ca:43:3a:03:6c` | ESP32-S3 + PSRAM + magnetometer | Future wearable / pocket indicator |
| M5Cardputer | `b0:81:84:95:15:84` | ESP32-S3 | Future remote text-replier (keyboard) |
| M5StampS3 | (not scanned) | ESP32-S3 | Parked |

CoreS3's BT MAC = base + 1, so it advertises as `subctl-E4C1`.
StickC's BT MAC = base + 2, so it advertises as `subctl-5FDA`.

---

## How to resume the daemon quickly

```bash
cd /Users/sem/code/subctl-buddy/bridge
bun run src/cli.ts daemon --device subctl-E4C1    # CoreS3 (primary)
# or
bun run src/cli.ts daemon --device subctl-5FDA    # StickC
```

To see what's advertising:
```bash
bun run src/cli.ts list
```

To reflash either firmware:
```bash
cd /Users/sem/code/subctl-buddy/firmware-cores3  # or firmware/
pio run -t upload                                  # auto-detects port
```

---

## Cross-pollination workflow (validated this session)

When a hard technical problem won't crack after ~2 hours of focused
attempts, write up a self-contained problem statement (goal, stack,
what works, what fails, attempts, hypotheses, specific question) and
have Jason ferry it to Grok. Two single-line fixes this session came
from Grok's reading of our problem doc — well worth the writeup time.
A future MCP server to query Grok directly is on Jason's wish list.
Memory recorded at:
- `~/.claude/projects/-Users-sem-code-claude-desktop-buddy/memory/feedback_cross-pollinate-when-stuck.md`
- `~/.claude/projects/-Users-sem-code-claude-desktop-buddy/memory/project_grok-mcp-server.md`

---

## Reference paths

- Repo: `/Users/sem/code/subctl-buddy/`
- subctl install: `/Users/sem/.config/subctl/` (master is symlink to `evy/`)
- Bridge config: `/Users/sem/.config/subctl-buddy/config.json`
- PlatformIO: `~/.local/bin/pio` (via pipx, on Python 3.13 — Homebrew's 3.14 build segfaults)
