// #620: devcycle's own hooks never rewrite a Bash call's input. A PreToolUse hook that answers with
// updatedInput can make auto mode refuse that call and every other call in its response
// (docs/platform-notes.md § (q)); devcycle's guards deny or stay silent, never rewrite.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import "./helpers.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const HOOKS = join(ROOT, "hooks");
const COMMANDS = ["git status", "git log --oneline -3", "grep -rn foo .", "ls -la", "cat README.md",
  "find . -name '*.md'", "node --test tests/unit/x.test.mjs", "git stash", "git diff HEAD~1", "echo hi && git status"];
const AGENTS = [undefined, "devcycle:implementer"];

function matchesBash(matcher) {
  if (matcher === undefined || matcher === "" || matcher === "*") return true;
  try {
    return new RegExp(`^(?:${matcher})$`).test("Bash");
  } catch {
    return false;
  }
}

function bashHooks() {
  const { hooks } = JSON.parse(readFileSync(join(HOOKS, "hooks.json"), "utf8"));
  return (hooks.PreToolUse ?? []).filter((e) => matchesBash(e.matcher))
    .flatMap((e) => e.hooks.filter((h) => h.type === "command").map((h) => h.command));
}

test("hooks.json registers at least one PreToolUse command hook that sees Bash", () => {
  assert.ok(bashHooks().length > 0);
});

test("no PreToolUse hook that sees Bash answers with updatedInput, for the main thread or a guarded agent", () => {
  const cwd = makeTempDir("devcycle-never-rewrite-");
  for (const command of bashHooks())
    for (const agent_type of AGENTS)
      for (const bash of COMMANDS) {
        const payload = { session_id: "s", transcript_path: "/dev/null", cwd, hook_event_name: "PreToolUse",
          permission_mode: "auto", tool_name: "Bash", tool_input: { command: bash, description: "d" }, tool_use_id: "t",
          ...(agent_type ? { agent_type, agent_id: "a1" } : {}) };
        const r = spawnSync("sh", ["-c", command], { input: JSON.stringify(payload), cwd, encoding: "utf8",
          env: { ...process.env, CLAUDE_PLUGIN_ROOT: ROOT } });
        assert.equal(r.status, 0, `${command} exited ${r.status} on ${bash}: ${r.stderr}`);
        const out = r.stdout.trim() ? JSON.parse(r.stdout) : {};
        assert.equal(out.hookSpecificOutput?.updatedInput, undefined, `${command} rewrote ${bash} (${agent_type ?? "main"})`);
      }
});

test("no hook source writes updatedInput", () => {
  const writers = [HOOKS, join(ROOT, "src")].flatMap((dir) => readdirSync(dir, { recursive: true }).map(String)
    .filter((f) => /\.(mjs|js|ts)$/.test(f)).map((f) => join(dir, f)))
    .filter((f) => readFileSync(f, "utf8").includes("updatedInput"));
  assert.deepEqual(writers, []);
});
