import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { fileURLToPath } from "node:url";
import "./helpers.mjs";

const TASK_SCRIPTS = ["task-intake", "task-commit", "task-verdict", "task-dispatch", "wave-setup", "ledger-slot", "on-device-routing"];
// The moved script itself, never the stub it left in scripts/.
const scriptPath = (name) => ["src/execute", "scripts"].map((dir) => fileURLToPath(new URL(`../../${dir}/${name}.mjs`, import.meta.url))).find((file) => existsSync(file));
const run = (name, args, cwd) => spawnSync(process.execPath, [scriptPath(name), ...args], { cwd, encoding: "utf8", input: "" });

function scratch(t) {
  const dir = makeTempDir("task-script-help-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

for (const name of TASK_SCRIPTS)
  test(`${name} --help answers its usage object and exits 0`, (t) => {
    const r = run(name, ["--help"], scratch(t));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.action, "usage");
    assert.ok(out.required.length + out.optional.length > 0);
    assert.ok([...out.required, ...out.optional].every((flag) => flag.startsWith("--")));
  });

test("task-intake missing --run, --task and --status names all three in one error", (t) => {
  const r = run("task-intake", ["--report", "r.md"], scratch(t));
  assert.equal(r.status, 2);
  assert.match(JSON.parse(r.stdout).error, /--run, --task, --status are required/);
});

for (const name of ["capture-evidence", "dispatch-health"])
  test(`${name} --help prints its usage line and exits 0`, (t) => {
    const r = run(name, ["--help"], scratch(t));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`^usage: ${name}\\.mjs `));
  });
