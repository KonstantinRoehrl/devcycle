import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SKIPPABLE, gateVerdict } from "../../scripts/ci-gate.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { read, parseJobs } from "./workflow-yaml.mjs";
import "./helpers.mjs";

const ok = (...ids) => Object.fromEntries(ids.map((id) => [id, { result: "success" }]));
const ALL = ["changes", "validate","windows", "versions", "plugin-load", "pr-title", "pr-issue-reference", "commit-convention"];

test("every needed job green passes the gate", () => {
  assert.deepEqual(gateVerdict(ok(...ALL), { windowsRequired: true }), { ok: true, failures: [] });
});

test("a failed or cancelled job fails the gate, whichever job it is", () => {
  for (const id of ALL) {
    for (const result of ["failure", "cancelled"]) {
      const v = gateVerdict({ ...ok(...ALL), [id]: { result } }, { windowsRequired: true });
      assert.equal(v.ok, false, `${id} ${result}`);
      assert.deepEqual(v.failures, [`${id}: ${result}`]);
    }
  }
});

test("a skip passes only for a job allowed to skip", () => {
  for (const id of ["pr-title", "pr-issue-reference", "commit-convention"]) {
    assert.equal(gateVerdict({ ...ok(...ALL), [id]: { result: "skipped" } }, { windowsRequired: true }).ok, true, id);
  }
  for (const id of ["validate", "versions", "plugin-load"]) {
    assert.deepEqual(gateVerdict({ ...ok(...ALL), [id]: { result: "skipped" } }, { windowsRequired: true }).failures, [`${id}: skipped`]);
  }
  assert.deepEqual([...SKIPPABLE], ["windows", "pr-title", "pr-issue-reference", "commit-convention"]);
  assert.ok(Object.isFrozen(SKIPPABLE));
});

test("a Windows skip passes when Windows was not required, and fails when it was", () => {
  const skipped = { ...ok(...ALL), windows: { result: "skipped" } };
  assert.equal(gateVerdict(skipped, { windowsRequired: false }).ok, true);
  assert.deepEqual(gateVerdict(skipped, { windowsRequired: true }).failures, ["windows: skipped, but the changes job said Windows must run"]);
});

test("a failed changes job fails the gate even though every job that needs it was skipped", () => {
  const skipped = Object.fromEntries(["validate", "windows", "versions", "plugin-load"].map((id) => [id, { result: "skipped" }]));
  const v = gateVerdict({ ...ok(...ALL), ...skipped, changes: { result: "failure" } }, { windowsRequired: false });
  assert.equal(v.ok, false);
  assert.ok(v.failures.includes("changes: failure"));
});

test("an unknown result fails the gate rather than passing it", () => {
  assert.deepEqual(gateVerdict({ ...ok(...ALL), validate: { result: "neutral" } }, { windowsRequired: true }).failures, ["validate: neutral"]);
});

const CLI = fileURLToPath(new URL("../../scripts/ci-gate.mjs", import.meta.url));
const run = (needs, required, entry = CLI) => spawnSync(process.execPath, [entry], {
  encoding: "utf8", env: { ...process.env, NEEDS_JSON: JSON.stringify(needs), WINDOWS_REQUIRED: required },
});

test("the CLI exits 1 with each failure on stderr, and 0 with one line on stdout", () => {
  const red = run({ ...ok(...ALL), versions: { result: "failure" } }, "true");
  assert.equal(red.status, 1);
  assert.match(red.stderr, /^versions: failure$/m);
  const green = run(ok(...ALL), "false");
  assert.equal(green.status, 0, green.stderr);
  assert.equal(green.stdout.trim(), "CI passed: every needed job succeeded or was allowed to skip");
});

test("the CLI takes whether Windows was required from WINDOWS_REQUIRED", () => {
  const skipped = { ...ok(...ALL), windows: { result: "skipped" } };
  const required = run(skipped, "true");
  assert.equal(required.status, 1);
  assert.match(required.stderr, /^windows: skipped, but the changes job said Windows must run$/m);
  assert.equal(run(skipped, "false").status, 0);
});

test("the CLI still judges the jobs when reached through a symlink", () => {
  const link = join(makeTempDir("devcycle-ci-gate-"), "ci-gate.mjs");
  symlinkSync(CLI, link);
  const red = run({ ...ok(...ALL), validate: { result: "failure" } }, "true", link);
  assert.equal(red.status, 1, "a symlinked entry exited green without reading any job result");
  assert.match(red.stderr, /^validate: failure$/m);
});

test("validate.yml: CI passed needs every other job, always runs, and hands needs to the script through env", () => {
  const jobs = parseJobs(read(".github/workflows/validate.yml"));
  const gate = jobs["ci-passed"]?.join("\n");
  assert.ok(gate, "validate.yml has no ci-passed job");
  assert.match(gate, /^ {4}name: CI passed$/m);
  assert.match(gate, /^ {4}if: always\(\)$/m, "the gate does not run when a needed job failed or was skipped");
  const needs = gate.match(/^ {4}needs: \[([^\]]+)\]$/m)?.[1].split(",").map((s) => s.trim()).sort();
  assert.deepEqual(needs, Object.keys(jobs).filter((id) => id !== "ci-passed").sort(), "the gate does not need every job");
  assert.match(gate, /NEEDS_JSON: \$\{\{ toJSON\(needs\) \}\}/);
  assert.match(gate, /run: node scripts\/ci-gate\.mjs$/m);
  assert.ok(!/run:.*\$\{\{/.test(gate), "the gate interpolates an expression into a shell command");
});
