import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { behindClone, gitInit, makeRepo } from "./helpers.mjs";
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

test("no test file runs its own git init: each goes through gitInit", () => {
  // Every git init in this suite passes -q, so the pair finds them and never a commit message "init".
  const offenders = readdirSync(DIR)
    .filter((name) => name.endsWith(".mjs") && name !== "helpers.mjs")
    .filter((name) => /"init",\s*"-q"/.test(readFileSync(join(DIR, name), "utf8")));
  assert.deepEqual(offenders, [], `use gitInit from helpers.mjs in: ${offenders.join(", ")}`);
});
