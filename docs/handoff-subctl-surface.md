# Handoff: subctl surface for subctl-buddy bridge

**To:** subctl maintainer
**From:** subctl-buddy project
**Subctl version targeted:** v3.1.0+
**Estimated effort:** 50–150 lines TypeScript across 2–3 files

---

## TL;DR

`subctl-buddy` is a hardware companion (M5Stack ESP32 device on a desk)
that mirrors subctl state and lets the operator answer yes/no questions
by tapping a physical button instead of opening Telegram. The
hardware-side BLE protocol already works end-to-end; the bridge daemon
that translates subctl ↔ device already polls subctl and pushes
heartbeats successfully.

**What's blocked:** the operator-in-the-loop path needs two surfaces
from subctl that don't currently exist on disk or via HTTP:

1. **Read** — a way to enumerate pending `notify ask-*` questions so the
   bridge can display them on the device.
2. **Write** — a documented way for an external client to submit a reply
   for a given question id, identical in effect to a Telegram button tap.

Both are small. The read surface is the only one that genuinely blocks
new functionality; the write surface is probably *already* working via
`~/.config/subctl/inbox.jsonl` but the schema isn't documented and we
haven't verified subctl honors externally-injected entries.

---

## Background — how the bridge currently sees subctl

The bridge runs on the same Mac as subctl, as a Bun process. It polls:

| Surface | Cadence | Works? |
|---|---|---|
| `subctl status --json` | 1 s | ✅ |
| `GET http://127.0.0.1:8787/api/state` | 5 s | ✅ (returns `master.*` JSON; doc says it returns "accounts table + memory tier counts" but our v3.1.0 just returns the same shape as `subctl status --json`) |
| `GET http://127.0.0.1:8788/health` (Evy) | n/a | ✅ |
| `GET http://127.0.0.1:8787/api/notifications/inbox` | — | ❌ 404 (referenced in earlier integration doc, doesn't actually exist in v3.1.0) |
| `GET http://127.0.0.1:8787/api/events` (SSE) | — | ❌ 404 |

Reads work fine for the **ambient-observer** role (device shows session
count, profile, transcript counter etc). The blocking gap is below.

---

## Required change 1: pending-asks surface

### Problem

`subctl notify ask-yesno --id X "Q"` works and delivers a Telegram
message with inline Yes/No buttons whose callback data carries `X`.
The `X` is held in master-daemon memory only — there's no file or HTTP
endpoint that lists outstanding asks.

Confirmed by:

```bash
$ subctl notify ask-yesno "test" --id BLE-PROBE-1
 ✓ ask-yesno sent · id=BLE-PROBE-1

$ grep -r "BLE-PROBE-1" ~/.config/subctl/
# (no matches)
```

The bridge can't show the operator a question that subctl has only
posted to Telegram, because it has no way to see it exists.

### Proposed shape — file-based (lightest)

Append-on-ask, delete-on-answer file at:

```
~/.config/subctl/evy/asks-pending.jsonl
```

Schema (one ask per line):

```json
{
  "id": "BLE-PROBE-1",
  "kind": "ask-yesno",
  "question": "test",
  "default": "yes",
  "options": null,
  "created_at": "2026-05-24T22:18:31.000Z",
  "timeout_at": null,
  "source_tool": "notify",
  "channels": ["telegram"]
}
```

- `kind` ∈ `"ask-yesno" | "ask-choice" | "ask-text"`
- `options` is `[{id, label}]` for `ask-choice`, null otherwise
- `default` is the default answer if timeout (yesno only)
- `timeout_at` is set if `--timeout` was passed
- `channels` lists where the ask was delivered (`telegram`, future:
  `buddy`); useful so multiple consumers don't double-display
- `source_tool` is `notify` for CLI calls, distinguishable from MCP
  calls if those ever land

When an ask is answered (Telegram tap OR external reply per change 2),
the line is removed atomically (write-temp + rename, same pattern as
existing `*.jsonl.offset` files).

### Proposed shape — HTTP (cleaner for multi-consumer)

```
GET  /api/asks/pending           → [{...}, {...}]
GET  /api/asks/pending?id=X      → {…} | 404
```

Bridge would poll this on a 2 s tick. Server-Sent Events would be even
better (no poll) — `GET /api/asks/events` emits `ask-open` and
`ask-closed` SSE events — but a poll endpoint is enough for v1.

### Either works

The bridge can adapt to either. File-based is simpler to ship and
matches the existing `~/.config/subctl/evy/*.jsonl` pattern. HTTP is
more discoverable and gives cleaner concurrency semantics.

If you go file-based, please also expose a one-line CLI verb:

```
subctl notify asks-pending [--id X] [--json]
```

so the bridge isn't the only thing that can read it (debuggability).

---

## Required change 2: external reply injection

### Problem

**Empirically tested as of 2026-05-24.** Telegram button taps land in
`~/.config/subctl/inbox.jsonl` with this shape (real entry, captured
after the operator tapped Yes on `BLE-fw-2`):

```json
{
  "ts": "2026-05-24T20:24:11.608Z",
  "source": "callback_query",
  "type": "yesno-answer",
  "question_id": null,
  "answer": "yes",
  "answer_label": null,
  "from_id": 8693117634,
  "from_name": "Jason",
  "raw_text": "BLE-fw-2:yes",
  "acked": false
}
```

Key surprises:

- **`question_id` is `null` even on real button taps** — the ID is
  encoded in `raw_text` as `"{question_id}:{answer}"`. Whatever code
  parses replies to match against pending asks must be using
  `raw_text`, not `question_id`.
- **`acked: false` is the steady state** for entries the master can't
  process — observed both on injected entries and on real Telegram
  taps that arrived after a daemon restart (in-memory ask state lost).

### Confirmed: external injection does NOT work today

Test run, same day:

```bash
$ subctl notify ask-yesno "test" --id BUDDY-RC1 --wait --timeout 15s &
$ sleep 2
$ echo '{"ts":"2026-05-24T21:11:00Z","source":"callback_query","type":"yesno-answer","question_id":null,"answer":"yes","answer_label":null,"from_id":0,"from_name":"subctl-buddy","raw_text":"BUDDY-RC1:yes","acked":false}' >> ~/.config/subctl/inbox.jsonl
$ wait
 ✗ timeout — no reply received in 15s, no default
EXIT=2
```

The master appears to consume replies only from the Telegram listener
process directly, not from a file watcher on `inbox.jsonl`. The file is
a write-only audit log on the Telegram-listener side; external clients
cannot inject into it and expect the master to react.

So **doc + schema confirmation is not sufficient** — the master needs
either (a) a watcher on `inbox.jsonl` that matches unacked entries to
pending asks, or (b) a dedicated reply verb / endpoint that does the
same job through a documented contract.

### Proposed shape for an external reply

```json
{
  "ts": "2026-05-24T22:30:00.000Z",
  "source": "buddy",
  "type": "button",
  "question_id": "BLE-PROBE-1",
  "answer": "yes",
  "answer_label": "Yes",
  "from_id": null,
  "from_name": "M5StickC Plus",
  "raw_text": "yes",
  "acked": false
}
```

Field semantics we'd like to lock in:

- `source: "buddy"` — distinguishes from Telegram (`message`/`callback`).
  Future hardware could use other source tags.
- `from_name` — human-readable device label so logs show which buddy
  answered.
- `acked: false` — the master sets this `true` once it consumes the
  entry, same as it does for Telegram messages.

### Ask of you

- **Document the inbox.jsonl reply schema** (button-tap shape) so the
  bridge can produce identical entries.
- **Verify externally-injected entries are honored.** If yes, no code
  change needed beyond docs. If no, either add support or expose a
  dedicated verb:

```
subctl notify reply --id BLE-PROBE-1 --answer yes [--source buddy] [--from-name "M5StickC Plus"]
```

A CLI verb is the cleanest contract — the bridge can shell out and
not depend on file-write semantics.

---

## Optional but useful — channel routing

Once the file/endpoint exists, an ergonomic next step is letting the
ask-originator say where the question should go:

```
subctl notify ask-yesno "Deploy?" --id X --to telegram,buddy
```

This lets a worker say "ask the operator, but **only** on the buddy,
not on Telegram" (e.g. for low-stakes questions that shouldn't fill
the operator's phone). Default would be `telegram` for backwards
compatibility.

Implementation is a single field on the ask record (`channels`) and a
fan-out check in the delivery loop. The bridge already knows how to
filter by `channels` (per the schema above).

---

## Acceptance criteria

The bridge will be considered unblocked when:

1. `subctl notify ask-yesno --id BUDDY-acceptance "test" --to buddy`
   appears in the pending-asks surface within ~1 s.
2. The bridge can poll/subscribe to that surface and receive the new
   ask without restarting.
3. Writing a properly-formed reply (per the schema agreed in change 2)
   causes the ask to be removed from the pending surface within ~1 s.
4. The original caller of `ask-yesno` (with `--wait`) returns with the
   submitted answer, as if a Telegram tap had answered it.
5. Telegram does NOT also receive the ask when `--to buddy` is used.
   (Or whatever the channel routing semantics end up being.)

All five can be verified by a single shell session:

```bash
# in terminal A:
subctl notify ask-yesno "acceptance test" --id ACC-1 --to buddy --wait

# in terminal B, before A returns:
curl -s http://127.0.0.1:8787/api/asks/pending      # should show ACC-1
echo '{"ts":"...","source":"buddy","question_id":"ACC-1","answer":"yes",...}' \
  >> ~/.config/subctl/inbox.jsonl
# (or: subctl notify reply --id ACC-1 --answer yes --source buddy)

# back in A: should print "yes" and exit 0
# in B again:
curl -s http://127.0.0.1:8787/api/asks/pending      # should NOT show ACC-1
```

---

## Files likely affected (best guess from outside)

- Wherever `subctl notify ask-yesno` is implemented (probably
  `components/evy/notify-ask.ts` or similar): persist to
  asks-pending.jsonl on send, remove on consume.
- Wherever the Telegram callback handler is: extract the existing
  consume logic into a helper that the bridge's reply path can call too.
- New: `components/evy/asks-pending.ts` (load/persist/remove helpers).
- New CLI verb: `subctl notify asks-pending` and `subctl notify reply`.
- HTTP route registration in the dashboard server (if going the HTTP
  route).

---

## Not in scope for this handoff

- `plan_approval_request` HMAC workflow — separate concern, the bridge
  doesn't need it for v1.
- MCP-tool variants — the bridge uses CLI/HTTP, not MCP. Adding MCP
  versions of any new verbs is welcome but optional.
- Multi-buddy fanout (one ask, N devices) — protocol-level concern,
  not subctl's job.

---

## Contact

The subctl-buddy bridge code lives at
`/Users/sem/code/subctl-buddy/bridge/`. The two files that will consume
this work are `src/subctl.ts` (read pending asks) and `src/index.ts`
(submit replies). Both currently have `// TODO` markers at the relevant
call sites that reference this document.
