#!/usr/bin/env node
// Reports every worktree of the repo and removes picked ones (playbooks/closing-worktrees.md).
//   scan                            -> every worktree with its size, item, pull request and verdict; reads only
//   close --file <json>             -> saves what exists only in one worktree, then removes it
//   forget --path <p> [--confirmed] -> clears the record of one worktree whose folder is gone
//   discard --file <archive>        -> deletes one saved archive that learn has read
import { resolve } from "node:path";
import { parseFlags } from "./cli-flags.mjs";
import { isMain } from "./is-main.mjs";
import { readJson } from "../src/core/json-file.mjs";
import { closeWorktree, discardArchive, forgetWorktree } from "../src/worktree/worktree-close.mjs";
import { scanWorktrees } from "../src/worktree/worktree-scan.mjs";

function required(flags, command, name, shape) {
  if (flags[name] === undefined) throw new Error(`${command} needs ${name} ${shape}`);
  return flags[name];
}

const COMMANDS = {
  async scan(args, cwd, env) {
    parseFlags(args, {});
    const board = await scanWorktrees({ cwd, env });
    return { ...board, worktrees: board.worktrees.map(({ disk, merged, ...row }) => row) };
  },
  close(args, cwd, env) {
    const { flags } = parseFlags(args, { "--file": "value" }, { requireValues: "nonEmpty" });
    return closeWorktree({ cwd, env, answers: readJson(resolve(cwd, required(flags, "close", "--file", "<json>"))) });
  },
  forget(args, cwd) {
    const { flags } = parseFlags(args, { "--path": "value", "--confirmed": "none" }, { requireValues: "nonEmpty" });
    return forgetWorktree({ cwd, path: required(flags, "forget", "--path", "<path>"), confirmed: Boolean(flags["--confirmed"]) });
  },
  discard(args, cwd) {
    const { flags } = parseFlags(args, { "--file": "value" }, { requireValues: "nonEmpty" });
    return discardArchive({ cwd, file: required(flags, "discard", "--file", "<archive>") });
  },
};

export async function main([command, ...args], cwd = process.cwd(), env = process.env) {
  try {
    if (!Object.hasOwn(COMMANDS, command ?? "")) throw new Error(`usage: close-worktrees.mjs <${Object.keys(COMMANDS).join("|")}>`);
    return { code: 0, out: { ok: true, ...await COMMANDS[command](args, cwd, env) } };
  } catch (error) {
    return { code: 1, out: { ok: false, reason: error.message, ...error.details } };
  }
}

if (isMain(import.meta.url, process.argv[1])) {
  const { code, out } = await main(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  process.exitCode = code;
}
