// What a hook loads before it can return is what every call of it costs, in a session with no cycle too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { writeInto } from "./helpers.mjs";

const HOOKS = ["dispatch-sensor.mjs", "proceed-guard.mjs"];
// Lists the files a process loaded on stderr as it exits.
const LISTS_LOADED = `import { registerHooks } from "node:module";
const files = [];
registerHooks({ load(url, context, next) { if (url.startsWith("file:")) files.push(url); return next(url, context); } });
process.on("exit", () => process.stderr.write(JSON.stringify(files)));`;

function loadedOn(hook, input, cwd) {
  const r = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(LISTS_LOADED)}`, fileURLToPath(new URL(`../../hooks/${hook}`, import.meta.url))], {
    input: JSON.stringify({ session_id: "s1", cwd, ...input }), encoding: "utf8",
    env: { ...process.env, DEVCYCLE_DRIVE_TOKEN: "", DEVCYCLE_RUNS_DIR: makeTempDir("hook-startup-runs") },
  });
  assert.deepEqual([r.status, r.stdout], [0, ""], r.stderr);
  return JSON.parse(r.stderr).map((url) => basename(fileURLToPath(url)));
}

test("a stop with no cycle in reach loads none of the libraries the hook works with", () => {
  const cwd = makeTempDir("hook-startup-idle");
  const light = ["dispatch-sensor.mjs", "proceed-guard.mjs", "find-state-file.mjs", "devcycle-paths.mjs", "run-scope.mjs", "md-field-core.mjs", "run-id.mjs", "stages.mjs", "plain-object.mjs", "is-main.mjs", "depth-bands.mjs", "pricing.mjs"];
  for (const hook of HOOKS)
    for (const event of ["Stop", ...(hook === "dispatch-sensor.mjs" ? ["SubagentStop"] : [])])
      assert.deepEqual(loadedOn(hook, { hook_event_name: event }, cwd).filter((file) => !light.includes(file)), [], `${hook} on ${event}`);
});

test("a tool call with no cycle in reach loads none of the files a stop is read with", () => {
  const cwd = makeTempDir("hook-startup-idle-tool");
  const light = ["stop-guard.mjs", "find-state-file.mjs", "devcycle-paths.mjs", "md-field-core.mjs"];
  const files = loadedOn("stop-guard.mjs", { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } }, cwd);
  assert.deepEqual(files.filter((file) => !light.includes(file)), []);
});

test("a stop of a session that never joined the run loads no more than it takes to see that", () => {
  const cwd = makeTempDir("hook-startup-cycle");
  writeInto(cwd, ".devcycle/state.md", "# devcycle state\n- stage: planning\n- run: 00000000000000c5\n");
  for (const hook of HOOKS) {
    const files = loadedOn(hook, { hook_event_name: "Stop" }, cwd);
    assert.ok(files.includes("run-store.mjs"), `${hook} reads the run record`);
    assert.deepEqual(files.filter((file) => ["run-record.mjs", "dispatch-health.mjs", "handoff-mark.mjs", "depth-probe.mjs"].includes(file)), [], hook);
  }
});

test("naming one of the plugin's scripts loads the root path and the platform layer, not the stage table", () => {
  const url = new URL("../../scripts/own-script.mjs", import.meta.url).href;
  const r = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(LISTS_LOADED)}`, "--input-type=module", "-e", `await import(${JSON.stringify(url)})`], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stderr).map((loaded) => basename(fileURLToPath(loaded))).sort(), ["own-script.mjs", "platform.js", "plugin-root.mjs"]);
});
