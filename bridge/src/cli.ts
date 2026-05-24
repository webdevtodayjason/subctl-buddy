#!/usr/bin/env bun
// subctl-buddy CLI — dispatch to subcommand.

import { runDaemon } from "./cmds/daemon.ts";
import { runList } from "./cmds/list.ts";
import { runPair } from "./cmds/pair.ts";
import { runForget } from "./cmds/forget.ts";
import { runFlash } from "./cmds/flash.ts";

const USAGE = `subctl-buddy — hardware companion for subctl

Usage:
  subctl-buddy daemon [--device N]   Run the bridge (poll subctl → BLE).
                                     Optional --device to target by name.
  subctl-buddy pair                  Scan, pick a device, bond, save
  subctl-buddy list                  Show known + live devices
  subctl-buddy forget <name|id>      Remove device from config
  subctl-buddy flash [port]          Build + flash firmware over USB
  subctl-buddy --help                This help

Config: ~/.config/subctl-buddy/config.json
Firmware: ../firmware/ (PlatformIO project)
Docs:    https://subctl.com/buddy
`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case "daemon":   return await runDaemon(rest);
    case "list":     return await runList();
    case "pair":     return await runPair();
    case "forget":   return await runForget(rest);
    case "flash":    return await runFlash(rest);
    case undefined:
    case "--help":
    case "-h":
    case "help":
      process.stdout.write(USAGE);
      return;
    default:
      console.error(`unknown subcommand: ${cmd}`);
      process.stdout.write("\n" + USAGE);
      process.exit(1);
  }
}

main()
  .then(() => {
    // The daemon subcommand runs forever (SIGINT-only exit). Other subcommands
    // finish and should exit cleanly — noble keeps the BLE adapter open which
    // holds the event loop, so we have to force exit.
    if (process.argv[2] !== "daemon") process.exit(0);
  })
  .catch((err) => {
    console.error("✗", err instanceof Error ? err.message : err);
    process.exit(1);
  });
