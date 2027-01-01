#!/usr/bin/env node
// Sets up a ready worktree for a parallel work item (playbooks/opening-worktrees.md).
//   survey                          -> the repo's setup and what could be suggested for it; writes nothing
//   setup --file <json> [--dry-run] -> what the answers would copy; without --dry-run it also writes the setup
//   create --name <n> --branch <b> --item <text> [--paths <p,…>]
//                                   -> the worktree at the fetched base, filled and recorded; refuses a taken name or branch
//   create --resume <path>          -> copies what that worktree still lacks
import { resolve } from "node:path";
import { parseFlags } from "./cli-flags.mjs";
import { isMain } from "./is-main.mjs";
import { readJson } from "../src/core/json-file.mjs";
import { createWorktree, resumeWorktree } from "../src/worktree/worktree-create.mjs";
import { applySetup, sourceCheckout, survey } from "../src/worktree/worktree-setup.mjs";

const CREATE_FLAGS = { "--name": "value", "--branch": "value", "--item": "value", "--paths": "value", "--resume": "value" };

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
  create(args, cwd) {
    const { flags } = parseFlags(args, CREATE_FLAGS, { requireValues: "nonEmpty" });
    const source = sourceCheckout(cwd);
    if (flags["--resume"] !== undefined) return resumeWorktree({ source, worktree: resolve(cwd, flags["--resume"]) });
    for (const name of ["--name", "--branch", "--item"]) if (flags[name] === undefined) throw new Error(`create needs ${name}`);
    return createWorktree({ source, name: flags["--name"], branch: flags["--branch"], item: flags["--item"], paths: (flags["--paths"] ?? "").split(",") });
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
