// hooks/dispatch-guard.mjs: at execution, a joined session dispatches an implementer or task reviewer
// only from a brief task-dispatch.mjs prepared, on the model it routed. deny = a permissionDecision
// object on stdout; allow = empty stdout. Both exit 0.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { hashSession, recordPath } from "../../src/core/run-store.mjs";
import { makeRepo, writeInto } from "./helpers.mjs";

const HOOK = fileURLToPath(new URL("../../hooks/dispatch-guard.mjs", import.meta.url));
const RUN = "0123456789abcdef";
const SESSION = "walking-session";
const BRIEF = ".devcycle/briefs/5-implementer.md";
const REVIEW_BRIEF = ".devcycle/briefs/5-reviewer-round-1.md";
const OPEN = { startedAt: "2026-12-23T10:00:00Z", sessionId: SESSION, routing: { dispatchModel: "sonnet" } };

// `records` maps a dispatch record's file name to its content.
function cycle({ stage = "execution", joined = SESSION, records = {} } = {}) {
  const repo = makeRepo();
  const runs = makeTempDir("dispatch-guard-runs-");
  writeInto(repo, ".devcycle/state.md", `# devcycle state\n- stage: ${stage}\n- run: ${RUN}\n`);
  const saved = process.env.DEVCYCLE_RUNS_DIR;
  process.env.DEVCYCLE_RUNS_DIR = runs;
  const runFile = recordPath(gitToplevel(repo), RUN);
  if (saved === undefined) delete process.env.DEVCYCLE_RUNS_DIR;
  else process.env.DEVCYCLE_RUNS_DIR = saved;
  mkdirSync(dirname(runFile), { recursive: true });
  writeFileSync(runFile, JSON.stringify({ kind: "session", runId: RUN, sessionHash: hashSession(joined) }) + "\n");
  for (const [name, record] of Object.entries(records)) writeInto(repo, `.devcycle/dispatch/${name}.json`, typeof record === "string" ? record : JSON.stringify(record));
  return { repo, runs };
}
function callRaw(stdin, runs) {
  const r = spawnSync(process.execPath, [HOOK], { input: stdin, encoding: "utf8", env: { ...process.env, ...(runs ? { DEVCYCLE_RUNS_DIR: runs } : {}) } });
  assert.equal(r.status, 0, r.stderr);
  if (r.stdout === "") return "allow";
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.deepEqual([out.hookEventName, out.permissionDecision], ["PreToolUse", "deny"]);
  return out.permissionDecisionReason;
}
const decide = ({ repo, runs }, tool = {}, input = {}) => callRaw(JSON.stringify({
  cwd: repo, session_id: SESSION, tool_name: "Agent",
  tool_input: { subagent_type: "devcycle:implementer", model: "sonnet", prompt: `Follow ${BRIEF}.`, ...tool }, ...input,
}), runs);

test("a prepared brief on its routed model is allowed, in both spellings of the agent type", () => {
  const c = cycle({ records: { "5-implementer-0-0": OPEN } });
  assert.equal(decide(c), "allow");
  assert.equal(decide(c, { subagent_type: "implementer" }), "allow");
});

test("a dispatch that names no brief is denied, and told the call to make", () => {
  const c = cycle();
  assert.match(decide(c, { prompt: "Implement task 5." }), /names no implementer brief.*task-dispatch\.mjs" --run <run id> --task <id> --role implementer/);
  assert.match(decide(c, { subagent_type: "task-reviewer", prompt: "Review task 5." }), /names no reviewer brief.*--role reviewer --round <n>/);
});

test("a brief with no open record of this session is denied, and pointed at --reattempt", () => {
  const cases = {
    "never prepared": {},
    "another session's": { "5-implementer-0-0": { ...OPEN, sessionId: "other" } },
    "taken by an agent": { "5-implementer-0-0": { ...OPEN, agentId: "a1" } },
    ended: { "5-implementer-0-0": { ...OPEN, endedAt: "2026-12-23T10:05:00Z" } },
    stopped: { "5-implementer-0-0": { ...OPEN, stopped: "2026-12-23T10:05:00Z" } },
    unreadable: { "5-implementer-0-0": "{ torn" },
    "another round's": { "5-implementer-1-1": OPEN },
    "another task's": { "15-implementer-0-0": OPEN },
  };
  for (const [why, records] of Object.entries(cases))
    assert.match(decide(cycle({ records })), /5-implementer\.md has no open dispatch record of this session.*--reattempt/, why);
});

test("the call's model must be the routed one, and none where none was routed", () => {
  const routed = cycle({ records: { "5-implementer-0-0": OPEN } });
  assert.match(decide(routed, { model: "opus" }), /routed to model sonnet, but the call names opus/);
  assert.match(decide(routed, { model: undefined }), /routed to model sonnet, but the call names no model/);
  const inherits = cycle({ records: { "5-implementer-0-0": { ...OPEN, routing: {} } } });
  assert.match(decide(inherits), /routed to the session's own model, but the call names sonnet/);
  assert.equal(decide(inherits, { model: undefined }), "allow");
  const { routing, ...unrouted } = OPEN;
  assert.equal(decide(cycle({ records: { "5-implementer-0-0": unrouted } }), { model: "opus" }), "allow", "a record without routing");
});

test("of several open retries the highest decides, by number", () => {
  const at = (dispatchModel) => ({ ...OPEN, routing: { dispatchModel } });
  const c = cycle({ records: { "5-implementer-0-2": at("sonnet"), "5-implementer-0-10": at("opus") } });
  assert.equal(decide(c, { model: "opus" }), "allow");
  assert.match(decide(c), /routed to model opus/);
});

test("a reviewer's prompt may name the implementer's brief too; only the reviewer's record counts", () => {
  const prompt = `The task's brief is ${BRIEF}; yours is ${REVIEW_BRIEF}.`;
  const reviewer = { subagent_type: "devcycle:task-reviewer", prompt };
  assert.equal(decide(cycle({ records: { "5-reviewer-1-0": OPEN, "5-implementer-0-0": { ...OPEN, agentId: "a1" } } }), reviewer), "allow");
  assert.match(decide(cycle({ records: { "5-implementer-0-0": OPEN } }), reviewer), /5-reviewer-round-1\.md has no open dispatch record/);
});

test("another agent type is covered only when its prompt names a brief", () => {
  const c = cycle();
  assert.match(decide(c, { subagent_type: "general-purpose" }), /no open dispatch record/);
  assert.equal(decide(c, { subagent_type: "general-purpose", prompt: "Survey the repo." }), "allow");
  assert.equal(decide(c, { subagent_type: "general-purpose", prompt: "List .devcycle/briefs/ for me." }), "allow");
  assert.equal(decide(cycle({ records: { "5-implementer-0-0": OPEN } }), { subagent_type: "general-purpose" }), "allow");
});

test("another agent type that only reads a used brief is told to drop the path, never to re-attempt the task", () => {
  const c = cycle({ records: { "5-implementer-0-0": { ...OPEN, endedAt: "2026-12-23T10:05:00Z" } } });
  for (const subagent_type of ["Explore", "general-purpose"]) {
    const reason = decide(c, { subagent_type, prompt: `Read ${BRIEF} and summarise it.` });
    assert.match(reason, /only reads or mentions the brief, leave its path out of the prompt/, subagent_type);
    assert.doesNotMatch(reason, /--reattempt/, subagent_type);
  }
});

test("another agent type sent to do a task's work is told how to dispatch it, with its round", () => {
  const c = cycle();
  const general = (prompt) => decide(c, { subagent_type: "general-purpose", prompt });
  assert.match(general(`Follow ${BRIEF}.`), /send it as `devcycle:implementer`.*task-dispatch\.mjs" --run <run id> --task 5 --role implementer`/);
  assert.match(general("Follow .devcycle/briefs/5-implementer-round-2.md."), /--role implementer --round 2`/);
  assert.match(general(`Follow ${REVIEW_BRIEF}.`), /send it as `devcycle:task-reviewer`.*--role reviewer --round 1`/);
});

test("outside the scope every call is allowed: another stage, a session that never joined, no cycle, another tool, malformed input", () => {
  for (const stage of ["fast-path", "branch-review"]) assert.equal(decide(cycle({ stage })), "allow", stage);
  assert.equal(decide(cycle({ joined: "someone-else" })), "allow");
  assert.equal(decide({ repo: makeTempDir("dispatch-guard-bare-") }), "allow");
  assert.equal(decide(cycle(), {}, { tool_name: "Read" }), "allow");
  assert.equal(decide(cycle(), {}, { session_id: undefined }), "allow");
  for (const stdin of ["", "{ torn", "null", "[]", '{"tool_name":"Agent"}', '{"tool_name":"Agent","tool_input":7}']) assert.equal(callRaw(stdin), "allow", stdin);
});

test("the call to make carries the round of a fix pass, and never round 0 for a reviewer", () => {
  const c = cycle();
  assert.match(decide(c, { prompt: "Follow .devcycle/briefs/5-implementer-round-2.md." }), /--role implementer --reattempt.*with --round 2 and the brief text/);
  assert.match(decide(c, { subagent_type: "task-reviewer", prompt: "Follow .devcycle/briefs/5-reviewer.md." }), /with --round <n> and the brief text/);
  assert.match(decide(c, { prompt: "Implement task 5." }), /--role implementer`.*a fix pass adds --round <n>/);
});

test("inside the scope an input the guard cannot read is denied", () => {
  assert.match(decide(cycle({ records: { "5-implementer-0-0": OPEN } }), { prompt: 7 }), /^devcycle: .*could not be checked.*task-dispatch\.mjs/);
});

test("hooks.json registers the guard on PreToolUse over Agent alone", () => {
  const { PreToolUse } = JSON.parse(readFileSync(new URL("../../hooks/hooks.json", import.meta.url), "utf8")).hooks;
  const entries = PreToolUse.filter((g) => g.hooks.some((h) => h.command === 'node "${CLAUDE_PLUGIN_ROOT}/hooks/dispatch-guard.mjs"'));
  assert.deepEqual(entries.map((g) => g.matcher), ["Agent"]);
});
