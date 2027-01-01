#!/usr/bin/env node
// Runs one command on clean HEAD: in a temporary worktree of this repository, made as the commit proof
// makes its own, so a test that calls git finds a repository there, which an unpacked `git archive` lacks.
// The checkout with its uncommitted edits is never touched, and the copy is gone when the command ends.
// It is the clean half of the reproduction references/evidence.md § Reviewer verdicts asks for.
import { join } from "node:path";
import { gitOut, withDetachedWorktree } from "../src/execute/commit-proof.mjs";
import { runShell } from "./evidence-capture.mjs";
import { isMain } from "./is-main.mjs";
import { proofPaths } from "../src/execute/task-files.mjs";
import { HelpRequest, ledgerPlanText, taskFlags, usageLine, workTreeRoot } from "../src/execute/task-ledger.mjs";
import { LEDGER_REL } from "../src/core/pure/devcycle-paths.mjs";

export function runOnCleanHead(cmd, cwd = process.cwd()) {
  const root = workTreeRoot(cwd);
  const sha = gitOut(root, ["rev-parse", "HEAD"]).trim();
  const paths = proofPaths(ledgerPlanText(join(root, LEDGER_REL)) ?? "");
  const copy = withDetachedWorktree(root, sha, (dir, limits) => ({ limits, run: runShell(dir, cmd) }), { proofPaths: paths });
  if (!copy.added) throw new Error(`the clean copy could not be made: ${copy.error}`);
  return { sha, ...copy.value };
}

function main(argv) {
  try {
    const { "--cmd": cmd } = taskFlags(argv, { "--cmd": "value" }, ["--cmd"]);
    const { sha, limits, run } = runOnCleanHead(cmd);
    process.stdout.write(run.output);
    for (const limit of limits) console.log(`clean-copy: limit — ${limit}`);
    console.log(`clean-copy: ran on clean HEAD ${sha}, exit ${run.status}`);
    process.exitCode = run.status;
  } catch (err) {
    if (err instanceof HelpRequest) return console.log(usageLine("clean-copy", err.usage));
    console.error(`clean-copy: ${err.message}`);
    process.exitCode = 1;
  }
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
