// hooks/answer-recorder.mjs — records AskUserQuestion answers in a cycle and guards the record.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeRepo, writeInto } from "./helpers.mjs";

const HOOK = fileURLToPath(new URL("../../hooks/answer-recorder.mjs", import.meta.url));
const HOOKS_JSON = fileURLToPath(new URL("../../hooks/hooks.json", import.meta.url));
const RUN = "00000000000000a1";
const Q = "task-2-review: the gate is red on the base too. How do we go on?";

function fixture(stage = "execution") {
  const repo = makeRepo();
  writeInto(repo, ".devcycle/state.md", `# devcycle state\n- stage: ${stage}\n- run: ${RUN}\n`);
  writeInto(repo, ".devcycle/ledger.md", "Plan: `docs/plan.md`\n\n");
  return repo;
}
function fire(repo, input) {
  const r = spawnSync("node", [HOOK], { input: typeof input === "string" ? input : JSON.stringify({ cwd: repo, session_id: "s", ...input }), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}
const ask = (answers) => ({ hook_event_name: "PostToolUse", tool_name: "AskUserQuestion", tool_use_id: "toolu_9", tool_input: {}, tool_response: { answers } });
const ledger = (repo) => readFileSync(join(repo, ".devcycle/ledger.md"), "utf8");

test("a recorded payload naming task-2-review with a narrowing appends the answer and the decision line", () => {
  const repo = fixture();
  try {
    assert.equal(fire(repo, ask({ [Q]: "Narrow the gate: grep -q a1 src/a.txt" })), "");
    const record = JSON.parse(readFileSync(join(repo, ".devcycle/answers.jsonl"), "utf8").trim());
    assert.deepEqual([record.toolUseId, record.answers], ["toolu_9", { [Q]: "Narrow the gate: grep -q a1 src/a.txt" }]);
    assert.match(ledger(repo), /task=2 event=user-decision outcome=task-2-review: Narrow the gate — task-2-review narrow gate: grep -q a1 src\/a\.txt ref=\.devcycle\/answers\.jsonl key=2\/user-decision\/0\/0\n$/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("outside a cycle, at stage done, for another tool or on bad input the hook writes nothing and never fails", () => {
  const done = fixture("done");
  const bare = makeRepo();
  try {
    for (const dir of [done, bare]) {
      assert.equal(fire(dir, ask({ [Q]: "Fix the environment" })), "");
      assert.equal(existsSync(join(dir, ".devcycle/answers.jsonl")), false);
    }
  } finally {
    rmSync(done, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
  const repo = fixture();
  try {
    assert.equal(fire(repo, { hook_event_name: "PostToolUse", tool_name: "Bash", tool_response: { answers: { [Q]: "Fix the environment" } } }), "");
    assert.equal(fire(repo, ask("not an object")), "");
    assert.equal(fire(repo, "{not json"), "");
    assert.equal(existsSync(join(repo, ".devcycle/answers.jsonl")), false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a Write or Edit naming the answers record is denied; any other path is allowed", () => {
  const repo = fixture();
  try {
    const out = fire(repo, { hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: join(repo, ".devcycle/answers.jsonl"), content: "{}" } });
    assert.deepEqual(JSON.parse(out).hookSpecificOutput, {
      hookEventName: "PreToolUse", permissionDecision: "deny",
      permissionDecisionReason: "devcycle: .devcycle/answers.jsonl is written only by hooks/answer-recorder.mjs, from AskUserQuestion answers",
    });
    assert.equal(JSON.parse(fire(repo, { hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: ".devcycle/answers.jsonl" } })).hookSpecificOutput.permissionDecision, "deny");
    assert.equal(fire(repo, { hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: join(repo, "src/answers.jsonl") } }), "");
    assert.equal(fire(repo, { hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: join(repo, ".devcycle/ledger.md") } }), "");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the hook is registered on PostToolUse over AskUserQuestion and on PreToolUse over Write|Edit", () => {
  const { hooks } = JSON.parse(readFileSync(HOOKS_JSON, "utf8"));
  const command = 'node "${CLAUDE_PLUGIN_ROOT}/hooks/answer-recorder.mjs"';
  for (const [event, matcher] of [["PostToolUse", "AskUserQuestion"], ["PreToolUse", "Write|Edit"]])
    assert.deepEqual(hooks[event].find((e) => e.matcher === matcher)?.hooks, [{ type: "command", command, timeout: 5 }], `${event} ${matcher}`);
});
