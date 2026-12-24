// The forwarding stub kept until #608: it prints scripts/self-dev-check.mjs's comparison of the two
// evidence contracts (tests/unit/self-dev-check.test.mjs covers its outcomes) and keeps the old exit codes.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { writeInto } from "./helpers.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "contract-staleness-check.mjs");

function makeRoot(version) {
  const dir = makeTempDir("csc-");
  writeInto(dir, "references/evidence.md", `# Evidence\n\n<!-- evidence-contract-version: ${version} -->\n`);
  return dir;
}

const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

test("the stub prints the stale line with exit 0, and exits 1 without --repo-root", () => {
  const pluginRoot = makeRoot(1);
  const stale = run(["--plugin-root", pluginRoot, "--repo-root", makeRoot(2)]);
  assert.equal(stale.status, 0, stale.stdout + stale.stderr);
  assert.equal(
    stale.stdout.trim(),
    "contract-staleness: stale — cached plugin contract v1 < repo v2; reinstall the plugin",
  );

  const usage = run(["--plugin-root", pluginRoot]);
  assert.equal(usage.status, 1, usage.stdout + usage.stderr);
  assert.match(usage.stderr, /--repo-root/);
});
