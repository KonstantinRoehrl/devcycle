import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
// Loaded for its effect: the script started here must not see this session's id (CONTRIBUTING.md).
import "./helpers.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/open-worktree.mjs", import.meta.url));

test("run as a process, a refusal prints its JSON and exits 1", () => {
  const run = spawnSync(process.execPath, [SCRIPT, "unknown"], { cwd: makeTempDir("devcycle-open-worktree-cli-"), encoding: "utf8" });
  assert.equal(run.status, 1, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), { ok: false, reason: "usage: open-worktree.mjs <survey|setup|create>" });
});
