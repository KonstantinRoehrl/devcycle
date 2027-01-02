import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { costUSD } from "../../src/core/pure/pricing.mjs";
import { depthLine, pendingLine, readyLine, resolveReset } from "../../src/measure/depth-probe.mjs";
import { expectedTurns } from "../../src/measure/reset-figures.mjs";
import { FALLBACK_FIGURES, MIN_ROWS, carriedCost, fallbackFigures, fallbackTurns } from "../../src/measure/reset-rule.mjs";
import { hashSession, recordPath } from "../../src/core/run-store.mjs";
import { recordSessionEnd, sessionCosts } from "../../scripts/session-end.mjs";
import platform from "../../workflows/lib/platform.js";

process.env.DEVCYCLE_RUNS_DIR = makeTempDir("session-end-runs-");

const MODEL = "claude-opus-5";
const RUN = "0123456789abcdef";
const usageAt = (depth) => ({ input_tokens: 10_000, cache_creation_input_tokens: 0, cache_read_input_tokens: depth - 10_000, output_tokens: 50 });
const request = (id, depth, content, extra = {}) => ({ type: "assistant", timestamp: "2026-12-03T10:00:00Z", message: { id, model: MODEL, usage: usageAt(depth), content }, ...extra });
const tool = (name, input = {}) => ({ type: "tool_use", id: `t-${name}`, name, input });
const user = (text) => ({ type: "user", message: { role: "user", content: text } });
const CONTINUE = "<command-name>/devcycle:continue</command-name>";
const price = (...depths) => depths.reduce((s, d) => s + costUSD(usageAt(d), MODEL), 0);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
const text = [{ type: "text", text: "ok" }];
const AUTO_COMPACT = { type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "auto", preTokens: 367_000 } };
const fast = (r) => (r.message?.usage ? { ...r, message: { ...r.message, usage: { ...r.message.usage, speed: "fast" } } } : r);

// A resumed session: two orientation requests, the first work call, a commit, two close-out requests.
const RESUMED = [
  user(CONTINUE),
  request("a", 50_000, [tool("Bash", { command: "node scripts/resume-check.mjs" })]),
  request("b", 90_000, [tool("Edit")]),
  request("side", 95_000, [tool("Write")], { isSidechain: true }),
  request("c", 100_000, [tool("Bash", { command: "git commit -m 'feat: x'" })]),
  request("d", 110_000, [{ type: "text", text: "done" }]),
  request("e", 120_000, [tool("Bash", { command: "node scripts/handoff-mark.mjs --ready" })]),
];

// The resume's own --pending mark and the line it printed, as continue.md runs it once its gates have passed.
const PENDING = tool("Bash", { command: 'node "x/scripts/handoff-mark.mjs" --state .devcycle/state.md --pending' });
const printed = (stage) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: PENDING.id, content: `handoff: pending 2026-12-03T10:00:00Z stage=${stage}` }] } });
const resumedAt = (stage) => [RESUMED[0], request("a", 50_000, [tool("Bash", { command: "node scripts/resume-check.mjs" }), PENDING]), printed(stage), ...RESUMED.slice(2)];
const stateEdit = tool("Write", { file_path: "/w/repo/.devcycle/state.md" });

function transcript(lines) {
  const file = join(makeTempDir("session-end-transcript-"), "s.jsonl");
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return file;
}

test("sessionCosts: start-up runs to the first work call, close-out after the last; a sidechain is not the session's", () => {
  const c = sessionCosts(transcript(RESUMED));
  assert.equal(c.resumed, true);
  assert.equal(c.restartDepth, 90_000);
  assert.ok(Math.abs(c.startUpUSD - price(50_000, 90_000)) < 1e-9, `${c.startUpUSD}`);
  assert.ok(Math.abs(c.closeOutUSD - price(110_000, 120_000)) < 1e-9, `${c.closeOutUSD}`);
  assert.deepEqual([c.compacted, c.model], [false, MODEL]);
});

test("sessionCosts: no work call leaves every figure null; a plain first message is not a resume; an auto compaction is flagged", () => {
  const c = sessionCosts(transcript([user("hello"), request("a", 50_000, text), AUTO_COMPACT]));
  assert.deepEqual([c.startUpUSD, c.restartDepth, c.closeOutUSD, c.resumed, c.compacted], [null, null, null, false, true]);
});

test("sessionCosts: the resume command counts anywhere before the first reply, behind /clear's records too, and not after it", () => {
  const cleared = [user("<local-command-caveat>Caveat: local commands follow</local-command-caveat>"), user("<command-name>/clear</command-name>")];
  const [, first, ...later] = RESUMED;
  const resumed = (lines) => sessionCosts(transcript(lines)).resumed;
  assert.equal(resumed([...cleared, user(CONTINUE), first, ...later]), true);
  assert.equal(resumed([...cleared, first, user(CONTINUE), ...later]), false);
  assert.equal(resumed([{ ...user(CONTINUE), isSidechain: true }, first, ...later]), false);
});

test("sessionCosts: Write and Agent are work calls, a split request counts once, and a sidechain's work leaves close-out where it is", () => {
  const part = (output_tokens, content) => ({ type: "assistant", requestId: "req-b", message: { id: "b", model: MODEL, usage: { ...usageAt(90_000), output_tokens }, content } });
  const longContext = (r) => (r.message?.model ? { ...r, message: { ...r.message, model: `${MODEL}[1m]` } } : r);
  const c = sessionCosts(transcript([
    user("hello"),
    request("a", 50_000, text),
    part(1, text),
    part(50, [tool("Write")]),
    request("c", 100_000, [tool("Agent")]),
    request("d", 110_000, text),
    request("side", 115_000, [tool("Edit")], { isSidechain: true }),
    request("e", 120_000, text),
  ].map(longContext)));
  assert.equal(c.restartDepth, 90_000);
  close(c.startUpUSD, price(50_000, 90_000));
  close(c.closeOutUSD, price(110_000, 120_000));
});

test("sessionCosts: a state-file edit before the --pending mark is a gate's, and does not end the start-up", () => {
  const c = sessionCosts(transcript([
    user(CONTINUE), request("a", 50_000, [stateEdit]), request("m", 60_000, [PENDING]), printed("execution"),
    request("b", 90_000, [tool("Edit", { file_path: "/w/repo/src/x.mjs" })]), request("d", 110_000, text),
  ]));
  assert.deepEqual([c.restartDepth, c.resumedStage], [90_000, "execution"]);
  close(c.startUpUSD, price(50_000, 60_000, 90_000));
  close(c.closeOutUSD, price(110_000));
});

test("sessionCosts: after the --pending mark a state-file edit is work; a session that only edited it at its gates has no start-up", () => {
  const worked = sessionCosts(transcript([user(CONTINUE), request("m", 60_000, [PENDING]), printed("planning"), request("b", 90_000, [stateEdit])]));
  assert.equal(worked.restartDepth, 90_000);
  const gated = sessionCosts(transcript([user(CONTINUE), request("a", 50_000, [stateEdit]), request("d", 110_000, text)]));
  assert.deepEqual([gated.startUpUSD, gated.restartDepth, gated.resumedStage], [null, null, null]);
  close(gated.closeOutUSD, price(110_000));
});

test("sessionCosts: only a handoff-mark call's printed line is the mark, and the first one names the resumed stage", () => {
  const quoted = { ...PENDING, input: { command: "cat notes.txt" } };
  assert.equal(sessionCosts(transcript([user(CONTINUE), request("a", 50_000, [quoted]), printed("planning")])).resumedStage, null);
  const twice = [user(CONTINUE), request("m", 60_000, [PENDING]), printed("planning"), request("n", 70_000, [PENDING]), printed("execution")];
  assert.equal(sessionCosts(transcript(twice)).resumedStage, "planning");
});

test("sessionCosts: a fast session's figures are on the standard basis the reset rule's carried cost is priced on", () => {
  const c = sessionCosts(transcript(RESUMED.map(fast)));
  close(c.startUpUSD, price(50_000, 90_000));
  close(c.closeOutUSD, price(110_000, 120_000));
});

test("sessionCosts: an unpriced request nulls the sum it belongs to and only that one", () => {
  const unpriced = (id) => sessionCosts(transcript(RESUMED.map((r) => (r.message.id === id ? { ...r, message: { ...r.message, model: "claude-zephyr-9" } } : r))));
  const early = unpriced("a");
  assert.equal(early.startUpUSD, null);
  close(early.closeOutUSD, price(110_000, 120_000));
  const late = unpriced("d");
  assert.equal(late.closeOutUSD, null);
  close(late.startUpUSD, price(50_000, 90_000));
});

// A cycle at `stage` whose sessions `sids` each left the `lines` transcript; `env(sid)` is that session's environment.
function cycle(stage, sids, lines = null, run = RUN) {
  const root = makeTempDir("session-end-root-");
  mkdirSync(join(root, ".devcycle"));
  const statePath = join(root, ".devcycle", "state.md");
  const advance = (to) => writeFileSync(statePath, `# devcycle state\n- stage: ${to}\n- run: ${run}\n`);
  advance(stage);
  const projects = makeTempDir("session-end-projects-");
  const slug = join(projects, platform.projectSlug(root));
  mkdirSync(slug, { recursive: true });
  const transcribe = (sid, resumedInto = stage) => writeFileSync(join(slug, `${sid}.jsonl`), (lines ?? resumedAt(resumedInto)).map((l) => JSON.stringify(l)).join("\n") + "\n");
  sids.forEach((sid) => transcribe(sid));
  const env = (sid) => ({ CLAUDE_CODE_SESSION_ID: sid, CLAUDE_DOCTOR_PROJECTS: projects });
  const mark = (sid, action, rule = null) => recordSessionEnd({ root, statePath, env: env(sid), rule, action });
  return { root, statePath, env, mark, advance, transcribe };
}
const rows = (root, kind) => {
  try {
    return readFileSync(recordPath(root, RUN), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind === kind);
  } catch {
    return [];
  }
};

test("recordSessionEnd: an identical repeated mark adds nothing, and a resumed session writes its reset-cost once", () => {
  const { root, statePath, env } = cycle("execution", ["sess-1"]);
  const mark = () => recordSessionEnd({ root, statePath, env: env("sess-1"), rule: "table", action: "reset" });
  assert.equal(mark().written, true);
  mark();
  const [end, ...moreEnds] = rows(root, "session-end");
  assert.equal(moreEnds.length, 0, "a repeated mark wrote a second row");
  assert.deepEqual([end.sessionHash, end.stage, end.rule, end.action, end.depth, end.model, end.compacted, end.resetCostSource],
    [hashSession("sess-1"), "execution", "table", "reset", 120_000, MODEL, false, "fallback"]);
  assert.ok(Math.abs(end.closeOutUSD - price(110_000, 120_000)) < 1e-9);
  const [cost, ...moreCosts] = rows(root, "reset-cost");
  assert.equal(moreCosts.length, 0);
  assert.deepEqual([cost.stage, cost.restartDepth, cost.model, cost.againstContinue], ["execution", 90_000, MODEL, false]);
});

test("recordSessionEnd: a clear after a recommended continue is flagged; the rule defaults to the reset answer's", () => {
  const { root, statePath, env } = cycle("planning", ["sess-a", "sess-b"]);
  recordSessionEnd({ root, statePath, env: env("sess-a"), action: "continue" });
  recordSessionEnd({ root, statePath, env: env("sess-b"), action: "reset" });
  // 120,000 tokens on a priced model with the fallback figures: the cost rule answers.
  assert.deepEqual(rows(root, "session-end").map((r) => [r.rule, r.action]), [["cost", "continue"], ["cost", "reset"]]);
  assert.deepEqual(rows(root, "reset-cost").map((r) => r.againstContinue), [false, true]);
});

test("recordSessionEnd writes nothing without a valid run id or a session id, and a row with null figures without a transcript", () => {
  const bad = cycle("planning", ["sess-x"], null, "abc");
  assert.equal(recordSessionEnd({ root: bad.root, statePath: bad.statePath, env: bad.env("sess-x"), action: "reset" }).written, false);
  const { root, statePath, env } = cycle("planning", ["sess-y"]);
  assert.equal(recordSessionEnd({ root, statePath, env: {}, action: "reset" }).written, false);
  assert.equal(recordSessionEnd({ root, statePath, env: env("sess-missing"), rule: "stopped", action: "continue" }).written, true);
  const [end] = rows(root, "session-end");
  assert.deepEqual([end.rule, end.action, end.depth, end.carried, end.closeOutUSD, end.model, end.compacted], ["stopped", "continue", null, null, null, null, false]);
});

// Stamps are to the second: age the stored rows, as the work between two real boundaries would.
function age(root) {
  const path = recordPath(root, RUN);
  writeFileSync(path, readFileSync(path, "utf8").replace(/"ts":"[^"]+"/g, '"ts":"2026-01-01T00:00:00Z"'));
}

test("recordSessionEnd appends every distinct ending of one session at one stage, one seen before an intervening ending included", () => {
  const { root, mark } = cycle("execution", ["sess-b1"]);
  const written = () => [mark("sess-b1", "continue", "table"), mark("sess-b1", "continue", "table"), mark("sess-b1", "reset", "ceiling")].map((r) => r.written);
  assert.deepEqual(written(), [true, false, true]);
  age(root);
  assert.equal(mark("sess-b1", "continue", "table").written, true);
  assert.deepEqual(rows(root, "session-end").map((r) => r.action), ["continue", "reset", "continue"]);
  assert.equal(rows(root, "reset-cost").length, 1);
});

test("a start-up is filed under the stage the session resumed into, not the one the state file has advanced to", () => {
  const { root, mark, advance, transcribe } = cycle("brainstorm", ["sess-c0", "sess-c1", "sess-c2"]);
  transcribe("sess-c2", "planning");
  mark("sess-c0", "reset");
  advance("planning");
  mark("sess-c1", "reset");
  advance("execution");
  mark("sess-c2", "reset");
  assert.deepEqual(rows(root, "session-end").map((r) => r.stage), ["brainstorm", "planning", "execution"]);
  assert.deepEqual(rows(root, "reset-cost").map((r) => r.stage), ["brainstorm", "brainstorm", "planning"]);
});

test("an earlier mark of the same session is never the ending it resumed from", () => {
  const { root, mark, advance, transcribe } = cycle("planning", ["sess-o1"]);
  mark("sess-o1", "reset", "table");
  advance("execution");
  mark("sess-o2", "continue", "table");
  transcribe("sess-o2", "planning");
  mark("sess-o2", "continue", "table");
  assert.deepEqual(rows(root, "reset-cost").slice(1).map((r) => [r.stage, r.againstContinue]), [["planning", false]]);
});

test("a previous stop is no recommendation to continue", () => {
  const { root, mark } = cycle("execution", ["sess-d1", "sess-d2"]);
  mark("sess-d1", "continue", "stopped");
  mark("sess-d2", "reset", "table");
  assert.deepEqual(rows(root, "reset-cost").map((r) => r.againstContinue), [false, false]);
});

test("another run's record file, malformed line and all, neither unwrites the ending nor supplies the previous one", () => {
  const { root, mark } = cycle("planning", ["sess-e1"]);
  const runId = "fedcba9876543210";
  const other = recordPath(root, runId);
  mkdirSync(dirname(other), { recursive: true });
  writeFileSync(other, `${JSON.stringify({ kind: "session-end", runId, sessionHash: hashSession("sess-e0"), stage: "execution", rule: "table", action: "continue" })}\n{not json\n`);
  assert.deepEqual(mark("sess-e1", "reset", "table"), { written: true });
  assert.deepEqual(rows(root, "reset-cost").map((r) => [r.stage, r.againstContinue]), [["planning", false]]);
});

test("an error after the session-end row is written still reports it written", () => {
  // A resumed stage the schema rejects makes the reset-cost append throw.
  const { root, mark } = cycle("planning", ["sess-h1"], resumedAt("no-such-stage"));
  assert.deepEqual(mark("sess-h1", "reset", "table"), { written: true });
  assert.deepEqual([rows(root, "session-end").length, rows(root, "reset-cost").length], [1, 0]);
});

test("a resume after sessions that left no ending is filed under the stage it resumed into, against no recommendation", () => {
  const { root, mark, advance, transcribe } = cycle("execution", ["sess-m0"]);
  transcribe("sess-m0", "planning");
  mark("sess-m0", "continue", "table");
  // The driver walks the waves, writing no session-end row; a person then resumes into branch-review.
  advance("on-device");
  transcribe("sess-m1", "branch-review");
  mark("sess-m1", "reset", "table");
  assert.deepEqual(rows(root, "reset-cost").map((r) => [r.stage, r.againstContinue]), [["planning", false], ["branch-review", false]]);
});

test("a resumed session with no --pending mark writes its ending and no start-up under a guessed stage", () => {
  const { root, mark } = cycle("execution", ["sess-n1"], RESUMED);
  assert.deepEqual(mark("sess-n1", "reset", "table"), { written: true });
  assert.deepEqual([rows(root, "session-end").length, rows(root, "reset-cost").length], [1, 0]);
});

test("a Vertex-form model id is recorded on both rows", () => {
  const vertex = `${MODEL}@20261001`;
  const lines = resumedAt("planning").map((r) => (r.message?.model ? { ...r, message: { ...r.message, model: vertex } } : r));
  const { root, mark } = cycle("planning", ["sess-p1"], lines);
  assert.deepEqual(mark("sess-p1", "reset", "table"), { written: true });
  assert.deepEqual([...rows(root, "session-end"), ...rows(root, "reset-cost")].map((r) => r.model), [vertex, vertex]);
});

test("a session-end row carries the compaction, the carried cost and the reset cost of the stage it is marked at", () => {
  const { root, mark } = cycle("planning", ["sess-f1"], [...resumedAt("planning"), AUTO_COMPACT, request("f", 100_000, text)]);
  mark("sess-f1", "reset", "table");
  const [end] = rows(root, "session-end");
  assert.equal(end.compacted, true);
  close(end.carried, carriedCost([100_000], FALLBACK_FIGURES.restartDepth, MODEL));
  assert.equal(end.resetCost, fallbackFigures({ role: "session", stage: "planning", model: MODEL }).resetCost);
});

test("a fast session is told to reset where a standard one is, and its depth line states both sides at double", () => {
  const read = (lines) => {
    const { root, env } = cycle("planning", ["sess-q"], lines);
    return resolveReset(env("sess-q"), root, { stage: "planning" });
  };
  const standard = read(resumedAt("planning"));
  const doubled = read(resumedAt("planning").map(fast));
  assert.deepEqual(doubled.reset, standard.reset);
  const { carried, resetCost } = standard.reset;
  const figures = (by) => `carrying has cost $${(by * carried).toFixed(2)}, a reset costs $${(by * resetCost).toFixed(2)},`;
  assert.ok(depthLine(standard).includes(figures(1)), depthLine(standard));
  assert.ok(depthLine(doubled).includes(figures(2)), depthLine(doubled));
  // Fast mode switched off again: the latest request's speed prices the line.
  const switched = read([...resumedAt("planning").map(fast), request("z", 120_000, text)]);
  assert.match(depthLine(switched), new RegExp(`a reset costs \\$${resetCost.toFixed(2)},`));
});

test("an identical mark repeated in a later second adds nothing", () => {
  const { root, mark } = cycle("execution", ["sess-l1"]);
  mark("sess-l1", "reset", "table");
  age(root);
  assert.equal(mark("sess-l1", "reset", "table").written, false);
  assert.equal(rows(root, "session-end").length, 1);
});

test("the session that finishes a cycle files its ending as done", () => {
  const { root, mark } = cycle("done", ["sess-i1"], [user("hello"), ...RESUMED.slice(1)]);
  assert.deepEqual(mark("sess-i1", "continue", "table"), { written: true });
  assert.deepEqual(rows(root, "session-end").map((r) => [r.stage, r.action]), [["done", "continue"]]);
});

test("a resumed session that finishes a cycle files its start-up under the stage it resumed into", () => {
  const { root, mark, advance } = cycle("finish", ["sess-j0", "sess-j1"]);
  mark("sess-j0", "continue", "table");
  advance("done");
  assert.deepEqual(mark("sess-j1", "continue", "table"), { written: true });
  assert.deepEqual(rows(root, "session-end").map((r) => r.stage), ["finish", "done"]);
  assert.deepEqual(rows(root, "reset-cost").map((r) => [r.stage, r.againstContinue]), [["finish", false], ["finish", true]]);
});

test("a refused session-end append still writes the resumed session's reset-cost, and reports the refusal", () => {
  const { root, mark, advance } = cycle("planning", ["sess-k0", "sess-k1"]);
  mark("sess-k0", "continue", "table");
  advance("no-such-stage");
  const result = mark("sess-k1", "reset", "table");
  assert.equal(result.written, false);
  assert.match(result.reason, /"stage" value "no-such-stage"/);
  assert.deepEqual(rows(root, "session-end").map((r) => r.stage), ["planning"]);
  assert.deepEqual(rows(root, "reset-cost").map((r) => [r.stage, r.againstContinue]), [["planning", false], ["planning", true]]);
});

test("a session that did not resume this cycle writes no reset-cost row", () => {
  const { root, mark } = cycle("planning", ["sess-g1"], [user("hello"), ...RESUMED.slice(1)]);
  mark("sess-g1", "reset", "table");
  assert.deepEqual([rows(root, "session-end").length, rows(root, "reset-cost").length], [1, 0]);
});

// `n` requests, and one that ran a mark and got its printed line back.
let calls = 0;
const turns = (n, depth = 100_000) => Array.from({ length: n }, () => request(`q${++calls}`, depth, text));
function marked(flags, line, depth = 100_000) {
  const call = { ...tool("Bash", { command: `node scripts/handoff-mark.mjs --state .devcycle/state.md ${flags}` }), id: `m${++calls}` };
  return [request(`q${++calls}`, depth, [call]), { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: line }] } }];
}
const pendingMark = (stage, depth) => marked("--pending", pendingLine("2026-12-03T10:00:00Z", stage), depth);
const readyMark = (action) => marked(`--ready --action ${action}`, readyLine("2026-12-03T10:00:00Z"));
const worked = (root) => rows(root, "session-end").map((r) => [r.stage, r.endedStage, r.turns]);

test("a ready mark that ends a stage records the stage, its turns and the carry expected of the next one", () => {
  const { root, mark } = cycle("execution", ["sess-t1"], [...pendingMark("planning"), ...turns(7, 200_000)]);
  assert.deepEqual(mark("sess-t1", "continue"), { written: true });
  assert.deepEqual(worked(root), [["execution", "planning", 7]]);
  const [end] = rows(root, "session-end");
  close(end.expectedCarry, fallbackTurns("execution") * carriedCost([200_000], FALLBACK_FIGURES.restartDepth, MODEL));
});

test("two walked waves in one session total their turns, and wave to wave records no expected carry", () => {
  const lines = [...pendingMark("execution"), ...turns(4), ...readyMark("continue"), ...pendingMark("execution"), ...turns(5)];
  const { root, mark } = cycle("execution", ["sess-t2"], lines);
  mark("sess-t2", "continue");
  assert.deepEqual(worked(root), [["execution", "execution", 4 + 1 + 5]]);
  assert.equal("expectedCarry" in rows(root, "session-end")[0], false);
});

test("a driver start and a stop record no turns, and a driver started from a planning session leaves that count alone", () => {
  for (const [name, ending] of [["started", { rule: "table", action: "reset", finished: false }], ["stopped", { rule: "stopped", action: "continue", finished: false }]]) {
    const { root, statePath, env } = cycle("execution", [name], [...pendingMark("execution"), ...turns(4)]);
    recordSessionEnd({ root, statePath, env: env(name), ...ending });
    assert.deepEqual(worked(root), [["execution", undefined, undefined]], name);
  }
  const planned = [...pendingMark("planning"), ...turns(6)];
  const { root, statePath, env, mark, transcribe } = cycle("execution", ["sess-t3"], planned);
  mark("sess-t3", "continue");
  planned.push(...readyMark("continue"), ...turns(3));
  transcribe("sess-t3");
  recordSessionEnd({ root, statePath, env: env("sess-t3"), rule: "table", action: "reset", finished: false });
  assert.deepEqual(worked(root), [["execution", "planning", 6], ["execution", undefined, undefined]]);
  assert.deepEqual(expectedTurns(Array.from({ length: MIN_ROWS }, (_, i) => rows(root, "session-end").map((r) => ({ ...r, sessionHash: `s${i}` }))).flat(), "planning"),
    { nextTurns: 6, nextTurnsSource: "measured" });
});

test("a branch-review handoff written after a driver run records no turns", () => {
  const { root, mark } = cycle("branch-review", ["sess-t4"], [...pendingMark("execution"), ...turns(2), ...readyMark("started"), ...turns(9)]);
  mark("sess-t4", "continue");
  assert.deepEqual(worked(root), [["branch-review", undefined, undefined]]);
});
