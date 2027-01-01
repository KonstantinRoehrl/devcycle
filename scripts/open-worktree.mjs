#!/usr/bin/env node
// Sets up a ready worktree for a parallel work item (playbooks/opening-worktrees.md).
//   survey                          -> the repo's setup and what could be suggested for it; writes nothing
//   setup --file <json> [--dry-run] -> what the answers would copy; without --dry-run it also writes the setup
import { resolve } from "node:path";
import { parseFlags } from "./cli-flags.mjs";
import { isMain } from "./is-main.mjs";
import { readJson } from "../src/core/json-file.mjs";
import { applySetup, sourceCheckout, survey } from "../src/worktree/worktree-setup.mjs";

const COMMANDS = {
  survey(args, cwd) {
    parseFlags(args, {});
    return survey(sourceCheckout(cwd));
  },
  setup(args, cwd) {
    const { flags } = parseFlags(args, { "--file": "value", "--dry-run": "none" }, { requireValues: "nonEmpty" });
    const file = flags["--file"];
    if (file === undefined) throw new Error("setup needs --file <json>");
    return applySetup(sourceCheckout(cwd), readJson(resolve(cwd, file)), { dryRun: Boolean(flags["--dry-run"]) });
  },
};

export function main([command, ...args], cwd = process.cwd()) {
  try {
    if (!Object.hasOwn(COMMANDS, command ?? "")) throw new Error(`usage: open-worktree.mjs <${Object.keys(COMMANDS).join("|")}>`);
    return { code: 0, out: { ok: true, ...COMMANDS[command](args, cwd) } };
  } catch (error) {
    return { code: 1, out: { ok: false, reason: error.message } };
  }
}

if (isMain(import.meta.url, process.argv[1])) {
  const { code, out } = main(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  process.exitCode = code;
}
