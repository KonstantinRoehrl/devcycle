// A repo whose pull request #7 (`feat/x` into `dev`) was squash-merged, as the after-merge tests need it:
// a clone that still holds the topic branch, and its origin under a GitHub address git maps to the folder.
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { main } from "../../src/merge/after-merge.mjs";
import { DECLARATION } from "../../src/merge/declared-steps.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, makeRepo, NO_MANAGED_SETTINGS, NO_SETTINGS_DIR, sh, writeInto } from "./helpers.mjs";

process.env.DEVCYCLE_AFTER_MERGE_DIR = makeTempDir("after-merge-store-");
Object.assign(process.env, NO_MANAGED_SETTINGS, { CLAUDE_CONFIG_DIR: NO_SETTINGS_DIR });

export const git = (dir, ...args) => sh("git", ["-C", dir, ...args], { stdio: ["ignore", "pipe", "pipe"] }).trim();
export const call = (cwd, ...args) => main(args, cwd).out;
export const declare = (dir, steps) => writeInto(dir, DECLARATION, JSON.stringify({ steps }));

// Commits on the origin's dev and fetches it into the clone.
export function onDev({ origin, clone }, write) {
  git(origin, "checkout", "-q", "dev");
  write(origin);
  commitAll(origin, "chore: later work");
  git(origin, "checkout", "-q", "main");
  git(clone, "fetch", "-q");
}

export function cloneOf(origin, name = "clone") {
  const clone = join(realpathSync(makeTempDir("after-merge-")), name);
  sh("git", ["clone", "-q", origin, clone]);
  for (const [key, value] of [["core.autocrlf", "false"], ["user.name", "t"], ["user.email", "t@t.invalid"],
    ["remote.origin.url", "https://github.com/o/r.git"], [`url.${origin}.insteadOf`, "https://github.com/o/r.git"]])
    git(clone, "config", key, value);
  return clone;
}

export function mergedFixture({ steps, files = {} } = {}) {
  const origin = realpathSync(makeRepo());
  for (const [rel, text] of Object.entries({ "README.md": "x\n", ...files })) writeInto(origin, rel, text);
  if (steps) declare(origin, steps);
  commitAll(origin, "chore: files");
  git(origin, "branch", "dev");
  const clone = cloneOf(origin);
  git(clone, "checkout", "-q", "--no-track", "-b", "feat/x", "origin/dev");
  writeInto(clone, "a.txt", "a\n");
  commitAll(clone, "feat: a");
  git(clone, "push", "-q", "origin", "feat/x");
  onDev({ origin, clone }, () => git(origin, "merge", "--squash", "-q", "feat/x"));
  return { origin, clone, headOid: git(clone, "rev-parse", "feat/x"), mergeCommit: git(clone, "rev-parse", "origin/dev") };
}

// Every file of the store, so a test can show that a second run changed none.
export const storeText = (clone) => readFileSync(call(clone, "steps", "--base", "dev").record, "utf8");
