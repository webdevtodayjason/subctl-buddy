# HANDOFF — subctl-buddy

**Last session:** 2026-05-25 morning (extending 2026-05-24 evening v0.2.0 push)
**Branch:** `main` (clean, 9 commits)
**Repo:** `/Users/sem/code/subctl-buddy/`

A hardware companion to subctl. ESP32 device on a desk mirrors subctl
state over BLE and lets the operator answer yes/no questions with a
button tap. Wire protocol forked from claude-desktop-buddy. Zero
dependency on the Claude desktop app — the firmware just happens to
speak that protocol.

---

## What's live RIGHT NOW

| Component | State |
|---|---|
| **M5StickC Plus** firmware (v0.1.x) | ✅ Flashed, paired, encrypted BLE. Hasn't been updated to v0.2.x. |
| **M5Stack CoreS3** firmware (v0.2.0-cores3) | ✅ Pet (bufo or 18 ASCII species) + thought-bubble dashboard + buddy profile + settings menu + about + level-up + heart-on-tap. On battery, may be sleeping. |
| **Bufo character on LittleFS** | ✅ Installed via `pio run -t uploadfs`. 16 GIFs, ~600KB. Loops continuously. |
| **Bridge daemon** | ⚠ Running under launchd (PID 93673 at write time), **continuous-scan**, **waiting on one-time macOS Bluetooth permission grant for `bun`**. |
| **`subctl-buddy` global command** | ✅ `~/.bun/bin/subctl-buddy` wrapper → resolves from any cwd |
| **launchd LaunchAgent** | ✅ Loaded (`com.jbrashear.subctl-buddy`); KeepAlive=true, ThrottleInterval=10s; logs to `~/Library/Logs/subctl-buddy/{out,err}.log` |

---

## Single remaining manual step

`subctl-buddy install` was run; System Settings → Privacy & Security →
Bluetooth was opened automatically. **Toggle `bun` ON in that pane** to
grant the daemon BLE access. Then:

```bash
launchctl kickstart -k gui/$(id -u)/com.jbrashear.subctl-buddy
# OR simpler: just unplug + replug the buddy. Launchd auto-respawns.
```

After that: **device off → daemon exits → launchd respawns within 10s →
continuous scan → device on → reconnects in <1s**. Survives reboots,
power cycles, walking out of BLE range. The "consumer device" experience.

Until the toggle happens: daemon scans forever, never sees the device (BT
denied silently), uses ~zero CPU. Harmless. `subctl-buddy uninstall`
removes the launchd agent if you want to back out.

---

## What the CoreS3 dashboard shows

**Left half:** Animated pet. If `/characters/bufo/` is on LittleFS, plays
bufo's full-color GIFs reacting to subctl state. Else falls back to the
18-species ASCII zoo. **Tap the pet** → heart-eyes one-shot.

**Right half:** Thought-bubble panel with:
- **Dispatch verdict** dot + label (GO / WARN / BLOCKED), ready count
- **5 account chips** with status-colored dot + alias + provider tag (cld/oai)
- **Active conversations** count + freshest project + age
- **Cost saved this month** (soft yellow)
- **Last msg Xs** heartbeat pulse

**Touch bar (bottom 40px):**
- Idle: **CYCLE** / **PET** / **MENU**
- During prompt: **APPROVE** / **DENY** / …
- Stats page open: **CLOSE** / **DONE** / MENU
- Settings menu open: **CLOSE** / — / —

Persona derivation:
- Pending prompt OR verdict=red → ATTENTION
- Not connected → IDLE
- sessionsRunning ≥ 1 → BUSY
- verdict=yellow → DIZZY
- default → IDLE

**Level-up:** Every 5M output tokens (summed across all accounts from
`/api/state.cost.this_month[].total_tokens.output`), bufo plays
`celebrate.gif` for 4s with a beep. First-sight latches at the cumulative
total so the buddy doesn't instantly max-level.

---

## Git history (9 commits)

```
ce3c60b feat(bridge): continuous BLE scan + smoother install first-run
d662161 feat: real token counts feed level-up loop
3a3c904 feat(bridge): launchd auto-start + graceful disconnect handling
b5c667d feat(cores3): full-color GIF pets, settings menu, animation fixes
a68e0fd feat(cores3): rich dashboard with pet + thought-bubble panel
4c60b99 docs: add HANDOFF.md for next session
b877e3c fix(cores3): sprite double-buffer to eliminate dashboard flicker
4302675 fix(cores3): disable USB CDC on boot — unblocks BLE asymmetric-state bug
7ee56fe Initial scaffold: bridge daemon, dual-board firmware, handoff docs
```

---

## How to resume

```bash
# Daemon is already supervised by launchd (preferred):
launchctl print gui/$(id -u)/com.jbrashear.subctl-buddy   # check state
tail -f ~/Library/Logs/subctl-buddy/out.log               # watch heartbeats

# Force a daemon respawn (e.g., after granting BT permission):
launchctl kickstart -k gui/$(id -u)/com.jbrashear.subctl-buddy

# Reinstall the launchd agent (also auto-opens System Settings BT pane):
subctl-buddy uninstall
subctl-buddy install --device subctl-E4C1

# Manual one-shot daemon (no supervisor, for debugging):
subctl-buddy daemon --device subctl-E4C1

# Other CLI verbs:
subctl-buddy list                       # scan 5s, show known + live devices
subctl-buddy pair                       # interactive scan + pick + bond
subctl-buddy forget <name|id>           # remove from local config
subctl-buddy flash                      # build + flash firmware over USB
```

If `subctl-buddy` isn't found, the wrapper got removed. Recreate it:

```bash
cat > ~/.bun/bin/subctl-buddy <<'SH'
#!/bin/bash
exec /Users/sem/.bun/bin/bun run /Users/sem/code/subctl-buddy/bridge/src/cli.ts "$@"
SH
chmod +x ~/.bun/bin/subctl-buddy
```

To reinstall bufo on a fresh CoreS3 flash:

```bash
cp -r ~/code/claude-desktop-buddy/characters/bufo \
      ~/code/subctl-buddy/firmware-cores3/data/characters/
cd ~/code/subctl-buddy/firmware-cores3
pio run -t uploadfs
```

(Bufo GIFs are gitignored — separate licensing from bufo.zone, see
`/Users/sem/code/claude-desktop-buddy/characters/bufo/README.md`.)

---

## What's blocked / known limits

### Operator-prompt path is wired but blocked on subctl side

The CoreS3 firmware can receive a `prompt: {id, tool, hint}` field in
the heartbeat → take over body with approval panel + APPROVE/DENY touch
zones → send `{cmd:"permission", id, decision}` back over BLE.

The bridge daemon would normally read pending asks from
`GET http://127.0.0.1:8787/api/notifications/inbox` and forward them as
prompts. **That endpoint returns 404 in subctl v3.2.0** — the spec was
referenced in an earlier integration doc but never landed. Full handoff
to the subctl maintainer in `docs/handoff-subctl-surface.md`. When that
ships, re-add the poll to `bridge/src/cmds/daemon.ts` (the `getInbox()`
import is still exported) and the prompt path lights up automatically.

### macOS Bluetooth TCC permission for launchd-spawned bun

Fundamental to macOS, not a bug — every third-party BT app gets a TCC
dialog. `subctl-buddy install` auto-opens the right pane. After grant,
permission persists across reboots. See
`Obsidian Vault/subctl-buddy/06 - Known Gotchas.md` for the full record.

### Two-daemon BLE adapter race

If a manual `subctl-buddy daemon` and the launchd-supervised one are
both running, they fight for the BT adapter. `pkill -9 -f "bun.*cli.ts
daemon"` then start fresh. Future fix: PID file enforcement.

### StickC Plus is still on v0.1.x

All v0.2.0 work this session was CoreS3-only. The StickC firmware under
`firmware/` is unchanged. The wire protocol's `subctl.*` extension is
forward-compat (StickC ignores it).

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

CoreS3 advertises as `subctl-E4C1`. StickC advertises as `subctl-5FDA`.

---

## Next-session candidates

1. **Verify launchd auto-recovery end-to-end** — once Jason grants BT
   permission, power-cycle the CoreS3 and time how fast the dashboard
   comes back. Target: <5s. Document the result.
2. **`subctl-buddy status` verb** — show launchd state + last connection +
   BT permission + last error. Removes the "is this thing working?"
   grep dance. ~30 min.
3. **PID file + single-instance enforcement on daemon** — prevent the
   two-daemons-racing-BLE gotcha. ~30 min.
4. **Settings menu v2** — Forget bond, Power off, Factory reset
   (tap-twice-confirm pattern from StickC's `applyReset()`).
5. **StickC v0.2.0 parity** — port rich dashboard architecture, redesign
   for 135×240 portrait. Wire protocol is already compat.
6. **`subctl-buddy push <character-dir>` BLE pipeline** — port `xfer.h`
   from `firmware/` to CoreS3, add bridge CLI verb. Install characters
   without USB.
7. **Custom subctl mascot** — replace bufo as default. Awaits creative
   direction from Jason.
8. **When subctl-side `/api/asks/pending` ships**: re-add the poll,
   smoke test end-to-end with `subctl notify ask-yesno --to buddy --wait`.

Larger investment (defer until subctl-buddy becomes a distributed product):
- **`.app` bundle + SMAppService** — proper macOS Login Item with named
  app in TCC dialogs. Requires Apple Developer ID ($99/yr) for
  distribution. See Decision 12 in the vault's Decisions Log.

---

## Reference paths

- Repo: `/Users/sem/code/subctl-buddy/`
- Vault: `/Users/sem/Documents/Obsidian Vault/subctl-buddy/`
  (mirror of this handoff with deeper per-topic notes)
- subctl install: `/Users/sem/.config/subctl/` (master is symlink to `evy/`)
- Bridge config: `/Users/sem/.config/subctl-buddy/config.json`
- Launchd plist: `~/Library/LaunchAgents/com.jbrashear.subctl-buddy.plist`
- Launchd logs: `~/Library/Logs/subctl-buddy/{out,err}.log`
- Global CLI wrapper: `~/.bun/bin/subctl-buddy`
- PlatformIO: `~/.local/bin/pio` (via pipx, Python 3.13)
- Upstream characters (bufo): `/Users/sem/code/claude-desktop-buddy/characters/`

---

## See also (Obsidian vault)

The vault has the same story from the project-narrative angle:

- `01 - Current State.md` — live snapshot, source of truth for "where are we"
- `04 - Roadmap.md` — full next-session option set
- `05 - Decisions Log.md` — architectural decisions with rationale (Decision 12 documents the launchd-vs-`.app` reasoning)
- `06 - Known Gotchas.md` — landmines hit so far
- `07 - Initiative History.md` — wave-by-wave shipped log
- `Orchestration Handoffs/2026-05-25 - morning polish wrap.md` — same content as this file, vault-flavored
- `Daily Updates/2026-05-25.md` — today's change log
- `Lessons Learned/2026-05-24 - Cute over utilitarian for CoreS3.md` — the design philosophy that survived from yesterday
