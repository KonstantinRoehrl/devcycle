// hooks/answer-recorder.mjs — records AskUserQuestion answers in a cycle and guards the record.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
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

const write = (agent_type, file_path, tool_name = "Write") =>
  ({ hook_event_name: "PreToolUse", tool_name, agent_type, agent_id: "a1", tool_input: { file_path } });
const reasonOf = (out) => (out ? JSON.parse(out).hookSpecificOutput.permissionDecisionReason : null);

const LIMITED = [
  { agent: "devcycle:task-reviewer", allowed: [".devcycle/findings/2-round-1.md", ".devcycle/findings/fast-round-3.md"],
    denied: ["src/a.txt", ".devcycle/state.md", ".devcycle/findings/task-2-review-status.md", ".devcycle/findings/sub/2-round-1.md", ".devcycle/findings/../2-round-1.md", ".devcycle/plan-work/a1/tasks/task-1.md"] },
  { agent: "devcycle:plan-drafter", allowed: [".devcycle/plan-work/00000000000000a1/tasks/task-12.md"],
    denied: ["src/a.txt", "docs/plan.md", ".devcycle/plan-work/a1/pack.md", ".devcycle/plan-work/a1/tasks/notes.md", ".devcycle/findings/2-round-1.md"] },
  { agent: "devcycle:red-team-reviewer", allowed: [], denied: ["src/a.txt", ".devcycle/findings/2-round-1.md"] },
  { agent: "devcycle:spec-reviewer", allowed: [], denied: ["docs/spec.md", ".devcycle/spec-verified.md"] },
];

for (const { agent, allowed, denied } of LIMITED)
  test(`${agent} may write only its own files, in a cycle and outside one, by absolute or relative path`, () => {
    for (const repo of [fixture(), makeRepo()])
      try {
        for (const tool of ["Write", "Edit"])
          for (const at of [(p) => p, (p) => `${repo}/${p}`]) {
            for (const p of allowed) assert.equal(fire(repo, write(agent, at(p), tool)), "", `${tool} ${at(p)}`);
            for (const p of denied) assert.match(reasonOf(fire(repo, write(agent, at(p), tool))) ?? "", new RegExp(`^devcycle: ${agent} `), `${tool} ${at(p)}`);
          }
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
  });

test("a refused write names the path and, for an agent with a file of its own, that file", () => {
  const repo = fixture();
  try {
    const reviewer = reasonOf(fire(repo, write("devcycle:task-reviewer", "src/a.txt"))) ?? "";
    assert.ok(reviewer.includes("src/a.txt") && reviewer.includes(".devcycle/findings/<id>-round-<n>.md"), reviewer);
    assert.match(reasonOf(fire(repo, write("devcycle:spec-reviewer", "src/a.txt"))) ?? "", /return .*report/i);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a limited agent's own path in another checkout is refused", () => {
  const repo = fixture();
  const other = fixture();
  try {
    assert.ok(reasonOf(fire(repo, write("devcycle:task-reviewer", join(other, ".devcycle/findings/2-round-1.md")))));
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});

test("from a subfolder, and from a cwd reached through a link, the checkout's own path is allowed", () => {
  const repo = realpathSync(fixture());
  const link = join(makeTempDir("write-limits-"), "link");
  symlinkSync(repo, link, "junction");
  mkdirSync(join(repo, "src/deep"), { recursive: true });
  try {
    const target = join(repo, ".devcycle/findings/2-round-1.md");
    for (const cwd of [join(repo, "src/deep"), link])
      assert.equal(fire(repo, { ...write("devcycle:task-reviewer", target), cwd }), "", cwd);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the main thread, other devcycle agents and same-named agents that are not devcycle's are not limited", () => {
  const repo = fixture();
  try {
    for (const agent of [undefined, "", 5, "devcycle:implementer", "task-reviewer", "other:task-reviewer", "devcycle:toString"])
      assert.equal(fire(repo, write(agent, "src/a.txt")), "", String(agent));
    assert.equal(fire(repo, { ...write("devcycle:task-reviewer", undefined), tool_input: {} }), "");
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
