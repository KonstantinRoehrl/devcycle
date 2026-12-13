import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { runScript, slowTier } from "./helpers.mjs";

const PLATFORM = fileURLToPath(new URL("../../workflows/lib/platform.js", import.meta.url));

test("runScript's isolated PATH reaches git and the layer's sh, and no claude", () => {
  const dir = makeTempDir("helpers-isolate-");
  const probe = join(dir, "probe.cjs");
  writeFileSync(probe, `
const { spawnSync } = require("node:child_process");
const platform = require(${JSON.stringify(PLATFORM)});
const git = spawnSync("git", ["--version"], { encoding: "utf8", windowsHide: true });
let sh;
try {
  const cmd = platform.shCommand("echo shell-ok");
  sh = spawnSync(cmd.file, cmd.args, { encoding: "utf8", windowsHide: true }).stdout.trim();
} catch (err) {
  sh = err.message;
}
process.stdout.write(JSON.stringify({ git: git.status, sh, claude: platform.resolveCommand("claude") }));
`);
  const res = runScript(probe, {}, { cwd: dir, isolatePath: true });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout), { git: 0, sh: "shell-ok", claude: null });
});

test("slowTier skips a test only at the pr tier, naming the tier", () => {
  const saved = process.env.DEVCYCLE_TEST_TIER;
  try {
    process.env.DEVCYCLE_TEST_TIER = "pr";
    assert.deepEqual(slowTier(), { skip: "slow tier: runs on Windows only in the weekly and release runs (DEVCYCLE_TEST_TIER=pr)" });
    process.env.DEVCYCLE_TEST_TIER = "full";
    assert.deepEqual(slowTier(), {});
    delete process.env.DEVCYCLE_TEST_TIER;
    assert.deepEqual(slowTier(), {});
  } finally {
    if (saved === undefined) delete process.env.DEVCYCLE_TEST_TIER;
    else process.env.DEVCYCLE_TEST_TIER = saved;
  }
});
