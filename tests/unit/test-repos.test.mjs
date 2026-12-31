import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { behindClone, cleanEnv, commitAll, gitInit, makeRepo, repoTemplate, writeInto } from "./helpers.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";

const DIR = dirname(fileURLToPath(import.meta.url));
const autocrlf = (dir) => spawnSync("git", ["config", "core.autocrlf"], { cwd: dir, encoding: "utf8" }).stdout.trim();

test("every throwaway repo the helpers make keeps LF, whatever the system git config says", () => {
  assert.equal(autocrlf(makeRepo()), "false");
  const { origin, clone } = behindClone();
  assert.equal(autocrlf(origin), "false");
  assert.equal(autocrlf(clone), "false");
  const bare = makeTempDir("devcycle-test-bare-");
  gitInit(bare, ["--bare"]);
  assert.equal(autocrlf(bare), "false");
});

test("a throwaway repo commits where no global or system git identity exists", () => {
  // A CI runner's state: an empty global config that also forbids guessing an identity, and no system one.
  const global = join(makeTempDir("devcycle-test-gitconfig-"), "config");
  writeFileSync(global, "[user]\n\tuseConfigOnly = true\n");
  const env = { ...cleanEnv(), GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: "1" };
  delete env.EMAIL;
  const dir = makeTempDir("devcycle-test-identity-");
  gitInit(dir);
  const commit = spawnSync("git", ["commit", "--allow-empty", "-qm", "c"], { cwd: dir, env, encoding: "utf8" });
  assert.equal(commit.status, 0, commit.stderr);
});

test("each repo a template hands out is its own: the build runs once and no copy sees another's changes", () => {
  let builds = 0;
  const make = repoTemplate((dir) => {
    builds += 1;
    gitInit(dir, ["-b", "main"]);
    writeInto(dir, "a.txt", "seed\n");
    commitAll(dir, "seed");
  });
  const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim();
  const [first, second] = [make(), make()];
  assert.equal(git(first, "status", "--porcelain"), "", "a copy starts clean");
  writeInto(first, "a.txt", "changed\n");
  commitAll(first, "change");
  assert.equal(git(first, "log", "--format=%s"), "change\nseed");
  for (const other of [second, make()]) {
    assert.equal(git(other, "log", "--format=%s"), "seed");
    assert.equal(readFileSync(join(other, "a.txt"), "utf8"), "seed\n");
    assert.equal(git(other, "status", "--porcelain"), "");
  }
  assert.equal(builds, 1);
});

test("no test file runs its own git init: each goes through gitInit", () => {
  // Every git init in this suite passes -q, so the pair finds them and never a commit message "init".
  const offenders = readdirSync(DIR)
    .filter((name) => name.endsWith(".mjs") && name !== "helpers.mjs")
    .filter((name) => /"init",\s*"-q"/.test(readFileSync(join(DIR, name), "utf8")));
  assert.deepEqual(offenders, [], `use gitInit from helpers.mjs in: ${offenders.join(", ")}`);
});

test("a copied git init is a repo of its own: its hooks folder exists, and a config set in one never reaches the next", () => {
  const made = () => {
    const dir = makeTempDir("devcycle-test-init-copy-");
    gitInit(dir, ["-b", "main"]);
    return dir;
  };
  const config = (dir, ...args) => spawnSync("git", ["config", ...args], { cwd: dir, encoding: "utf8" }).stdout.trim();
  const first = made();
  config(first, "devcycle.mark", "first");
  assert.equal(config(first, "--get", "devcycle.mark"), "first");
  for (const dir of [first, made()]) assert.ok(existsSync(join(dir, ".git", "hooks")), "a test writes its hooks there");
  assert.equal(config(made(), "--get", "devcycle.mark"), "", "a config set in one repo reached another");
});
