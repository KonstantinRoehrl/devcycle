#!/usr/bin/env node
// Reports every worktree of the repo (playbooks/closing-worktrees.md).
//   scan -> every worktree with its size, item, pull request and verdict; reads only
import { parseFlags } from "./cli-flags.mjs";
import { isMain } from "./is-main.mjs";
import { scanWorktrees } from "../src/worktree/worktree-scan.mjs";

const COMMANDS = {
  async scan(args, cwd, env) {
    parseFlags(args, {});
    const board = await scanWorktrees({ cwd, env });
    return { ...board, worktrees: board.worktrees.map(({ disk, merged, ...row }) => row) };
  },
};

export async function main([command, ...args], cwd = process.cwd(), env = process.env) {
  try {
    if (!Object.hasOwn(COMMANDS, command ?? "")) throw new Error(`usage: close-worktrees.mjs <${Object.keys(COMMANDS).join("|")}>`);
    return { code: 0, out: { ok: true, ...await COMMANDS[command](args, cwd, env) } };
  } catch (error) {
    return { code: 1, out: { ok: false, reason: error.message } };
  }
}

if (isMain(import.meta.url, process.argv[1])) {
  const { code, out } = await main(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  process.exitCode = code;
}
