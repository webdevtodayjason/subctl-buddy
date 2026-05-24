# CoreS3 BLE asymmetric-connection investigation

**Status: RESOLVED 2026-05-24.** The fix was a one-line change to
`firmware-cores3/platformio.ini`: `-DARDUINO_USB_CDC_ON_BOOT=0`. With USB
CDC disabled at boot, the BLE radio no longer contends with the native USB
controller, the device's `onConnect` fires normally, GATT writes land, and
the dashboard receives subctl heartbeats live. Bond completed silently
(macOS reused leftover LTK from an earlier attempt), connection is
encrypted. The full diagnostic record below is preserved for future
reference; everything below this paragraph describes the broken state
that no longer exists.

**Resolution credit:** Grok identified USB CDC + BLE radio contention on
ESP32-S3 as a likely cause from the cross-pollination problem statement
sent on 2026-05-24. Two other hypotheses (swap to NimBLE-Arduino,
sdkconfig changes) remain valid backup paths if the issue resurfaces.

## Symptom

After `peripheral.connectAsync()` resolves in the Bun/noble bridge:

- Daemon completes `tx.subscribeAsync()` and successive `rx.writeAsync(json)` calls without errors
- Daemon log shows `[hb] changed → 342B`, `[hb] keepalive → 342B` on schedule
- macOS System Settings → Bluetooth shows the CoreS3 as "Connected"
- **But the CoreS3 firmware's `ServerCallbacks::onConnect()` never fires.** Serial is silent. `bleConnected()` returns false. Dashboard shows `BLE: --` and `subctl unreachable`.

The bridge, macOS BT stack, and CoreS3 are in **asymmetric connection state** — three parties disagree about whether the link exists.

## What works (control case)

The identical bridge code + identical firmware (modulo display + PMIC libraries) runs cleanly on the **M5StickC Plus** (classic ESP32). Connects, pairs (LE Secure Connections + MITM passkey display), exchanges JSON.

## Stack

| Layer | Component |
|---|---|
| Peripheral | ESP32-S3 (M5Stack CoreS3) with native USB-Serial-JTAG (no external USB-UART) |
| Firmware lib | `ESP32 BLE Arduino @ 2.0.0` (legacy nkolban-style, Bluedroid backend) |
| Display lib | `M5Unified @ 0.2.15` |
| Service | Nordic UART Service (`6e400001-…`) |
| Central | macOS CoreBluetooth via `@abandonware/noble@1.9.2-26` |
| Runtime | Bun 1.2.17 |

## Things attempted

| Config | Result |
|---|---|
| `ESP_GATT_PERM_*_ENCRYPTED` + `SC_MITM_BOND` + `IO_CAP_OUT` (StickC's working setup) | Serial logs `GATT_INSUF_AUTHENTICATION`. macOS pops passcode dialog. Device's `onPassKeyNotify` callback never fires — no number to enter. Pairing times out. |
| `SC_BOND` + `IO_CAP_NONE` (Just Works LESC) | Same `INSUF_AUTH`, same silent timeout. |
| `ESP_GATT_PERM_READ` / `WRITE` (no encryption at all) | macOS pops "Do you want to connect?" dialog. User clicks Yes. macOS shows Connected. Bridge writes succeed. **Device still never sees `onConnect`.** Symptom above. |
| Toggle macOS Bluetooth off/on (cache flush) | Same |
| `Forget Device` in System Settings | Same |
| Power-cycle the CoreS3 | Same |
| Kill bridge, restart clean | Same |

## What's been ruled out

- Not a noble bug per se — same noble works fine against StickC
- Not encryption — fails even with characteristics fully unencrypted
- Not the macOS cache — survives Forget + BT toggle
- Not flash/partition size — firmware is 1.05MB of 6.5MB available
- Not missing `ServerCallbacks` registration — identical code class registers fine on StickC

## Diagnostic data

Daemon log on a representative attempt:

```
[bridge] subctl-buddy starting
[bridge] targeting subctl-E4C1…
[ble] found subctl-E4C1 (1434653fd29f58272baf902bdf2178bd)
[bridge] connected: subctl-E4C1
[trace] step 1: upsertDevice
[trace] step 2: onLine handler attached
[trace] step 3: sendTime
[trace] step 3 ok
[trace] step 4: sendOwner
[trace] step 4 ok
[hb] changed → 342B
[hb] keepalive → 342B
```

CoreS3 serial during the same window: empty. No `[ble] connected`, no `[ble] mtu=…`, no RX writes registered.

## Main hypothesis

The native USB-Serial-JTAG on ESP32-S3 shares controller resources with the BLE radio. The act of having the USB CDC interface enumerated on macOS may interfere with how CoreBluetooth's connection state machine sees the peripheral.

Alternate: legacy `ESP32 BLE Arduino @ 2.0.0` has known issues on the S3's Bluedroid stack that don't reproduce on classic ESP32 because the Bluedroid backends differ between targets.

## Proposed next attempt

Swap CoreS3 firmware from `ESP32 BLE Arduino @ 2.0.0` to `h2zero/NimBLE-Arduino @ ^1.4`. NimBLE is actively maintained, has better macOS compatibility per community reports, and is the default in arduino-esp32 v3.x. API translation is ~30 lines: `BLEDevice` → `NimBLEDevice`, `BLEServerCallbacks` → `NimBLEServerCallbacks`, etc.

If NimBLE doesn't fix it, suspect lower in the stack: try `setRoles(only_low_energy)`, disable USB CDC during BLE operation, or move `setMTU()` before `init()`.

## Workaround in place

CoreS3 firmware ships with characteristics marked `ESP_GATT_PERM_READ` / `WRITE` (no encryption) so at minimum the BLE connection establishes from macOS's view. Operator-loop is not functional via this device until the asymmetric-state issue is resolved. StickC remains the operating buddy.
