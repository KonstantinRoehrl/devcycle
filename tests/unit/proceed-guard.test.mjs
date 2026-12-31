import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { missedProceedReason } from "../../hooks/lib/missed-proceed.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { makeRepo, writeInto } from "./helpers.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { hashSession, repoSlug } from "../../src/core/run-store.mjs";

const HOOK = fileURLToPath(new URL("../../hooks/proceed-guard.mjs", import.meta.url));
const RUN = "00000000000000c5";
const SESSION = "walked-session-1";
const STAMP = "2026-12-19T18:51:37Z";
const state = ({ stage = "planning", handoff = `ready ${STAMP}`, extra = "" } = {}) =>
  `# devcycle state\n- stage: ${stage}\n- run: ${RUN}\n${handoff === null ? "" : `- handoff: ${handoff}\n`}${extra}`;
const ending = (over = {}) => ({ kind: "session-end", runId: RUN, sessionHash: hashSession(SESSION), stage: "planning", rule: "cost", action: "continue", ts: STAMP, ...over });

test("missedProceedReason: a ready Continue mark with no --pending after it names the next stage", () => {
  const reason = missedProceedReason({ stateText: state(), sessionEnds: [ending({ action: "reset", ts: "2026-12-19T10:00:00Z" }), ending()] });
  assert.match(reason, /context action was Continue, so no clear is needed/);
  assert.match(reason, /handoff-mark\.mjs" --state \.devcycle\/state\.md --pending and start planning now/);
  assert.ok(!reason.includes("/clear"), "the reason never tells the agent to clear");
});

test("missedProceedReason: no reason when the boundary is not an unanswered Continue", () => {
  const cases = {
    "pending mark": { stateText: state({ handoff: `pending ${STAMP}` }), sessionEnds: [ending()] },
    "no handoff row": { stateText: state({ handoff: null }), sessionEnds: [ending()] },
    "cycle done": { stateText: state({ stage: "done" }), sessionEnds: [ending({ stage: "done" })] },
    "stopped row": { stateText: state({ extra: "- stopped: 2026-12-19T18:52:00Z\n" }), sessionEnds: [ending()] },
    "clear recommended": { stateText: state(), sessionEnds: [ending({ action: "reset" })] },
    "stop mark": { stateText: state(), sessionEnds: [ending({ rule: "stopped" })] },
    "ending at another stage": { stateText: state(), sessionEnds: [ending({ stage: "brainstorm" })] },
    "ending older than the mark": { stateText: state(), sessionEnds: [ending({ ts: "2026-12-19T18:00:00Z" })] },
    "no ending": { stateText: state(), sessionEnds: [] },
  };
  for (const [name, input] of Object.entries(cases)) assert.equal(missedProceedReason(input), null, name);
});

function fixture({ endings = [ending()], stateText = state() } = {}) {
  const repo = makeRepo();
  writeInto(repo, ".devcycle/state.md", stateText);
  const runsDir = makeTempDir("proceed-guard-runs");
  const runFile = join(runsDir, repoSlug(gitToplevel(repo)), `${RUN}.jsonl`);
  mkdirSync(dirname(runFile), { recursive: true });
  const rows = [{ kind: "session", runId: RUN, sessionHash: hashSession(SESSION) }, ...endings];
  writeFileSync(runFile, rows.map((r) => JSON.stringify(r) + "\n").join(""));
  return { repo, runsDir };
}
function callStop(fx, input = {}, env = {}) {
  return spawnSync("node", [HOOK], {
    input: JSON.stringify({ hook_event_name: "Stop", cwd: fx.repo, session_id: SESSION, stop_hook_active: false, background_tasks: [], ...input }),
    encoding: "utf8", env: { ...process.env, DEVCYCLE_DRIVE_TOKEN: "", DEVCYCLE_RUNS_DIR: fx.runsDir, ...env } });
}

test("the hook blocks a walked session's first stop after a Continue mark", () => {
  const r = callStop(fixture());
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, "block");
  assert.match(out.reason, /start planning now/);
});

test("the hook lets the stop through: second stop, subagent, driven session, unjoined session, malformed input, no Continue", () => {
  const fx = fixture();
  for (const [name, r] of [
    ["stop_hook_active", callStop(fx, { stop_hook_active: true })],
    ["subagent", callStop(fx, { agent_id: "a1" })],
    ["driven", callStop(fx, {}, { DEVCYCLE_DRIVE_TOKEN: "tok" })],
    ["unjoined", callStop(fx, { session_id: "another-session" })],
    ["other event", callStop(fx, { hook_event_name: "SubagentStop" })],
    ["clear recommended", callStop(fixture({ endings: [ending({ action: "reset" })] }))],
  ]) {
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    assert.equal(r.stdout, "", name);
  }
  const bad = spawnSync("node", [HOOK], { input: "{not json", encoding: "utf8" });
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, "", "malformed input is an allow");
});

test("the hook is registered on Stop with a five-second timeout", () => {
  const hooks = JSON.parse(readFileSync(new URL("../../hooks/hooks.json", import.meta.url), "utf8")).hooks;
  const entry = hooks.Stop.find((e) => e.hooks.some((h) => h.command.includes("hooks/proceed-guard.mjs")));
  assert.equal(entry?.matcher, "*");
  assert.equal(entry.hooks[0].type, "command");
  assert.equal(entry.hooks[0].timeout, 5);
});
