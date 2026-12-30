import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { loadPasses, renderPasses } from "../../scripts/perf-passes.mjs";
import { criticalPath } from "../../scripts/perf-path.mjs";
import { FINISHED, SESSIONS, jsonl, prompt, req, said, writeTranscripts } from "./perf-timeline-fixture.mjs";

const PATCH = "diff --git a/a.mjs b/a.mjs\n--- a/a.mjs\n+++ b/a.mjs\n@@ -1,2 +1,3 @@\n-old\n+new\n same\n+more\n";
const outcome = (id, path, ticket, usd) => ({
  id, path, ticket, outcome: "done", usd, model: "claude-opus-5-6", pluginVersion: "0.41.9", claudeCodeVersion: "2.1.358",
  loadBefore: [2.9], loadAfter: [3.2], sessions: 2, sessionsWithCostState: 2, legTraced: true, driverTraced: true, spanWriteError: null,
  startedAt: `2026-12-26T1${usd > 10 ? 1 : 2}:00:00Z`,
});

// A full run of the fixture's run record, a run without devcycle, one still running and an overhead check.
function passes() {
  const root = makeTempDir("perf-passes-");
  const passDir = (name) => {
    const dir = join(root, "passes", `profile-${name}`, name);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  const full = passDir("full-1");
  writeFileSync(join(full, "outcome.json"), JSON.stringify(outcome("full-1", "full", "ticket-763.md", 30.97)));
  mkdirSync(join(full, "runs", "repo-1"), { recursive: true });
  // A record can name a session twice: its transcript is still one session.
  writeFileSync(join(full, "runs", "repo-1", "r1.jsonl"), jsonl([...FINISHED, FINISHED.find((r) => r.kind === "session")]));
  writeTranscripts(join(full, "corpus", "-clone"), SESSIONS);
  writeFileSync(join(full, "diff.patch"), PATCH);
  writeFileSync(join(full, "spans.jsonl"), jsonl([{ name: "claude_code.llm_request", start: Date.parse("2026-12-10T10:00:01Z"), end: Date.parse("2026-12-10T10:00:05Z"), attrs: { ttft_ms: 1000, "gen_ai.response.id": "m-r1" } }]));
  const plain = passDir("plain-763");
  writeFileSync(join(plain, "outcome.json"), JSON.stringify(outcome("plain-763", "plain", "ticket-763.md", 3.95)));
  writeTranscripts(join(plain, "corpus", "-clone"), { "p-one": { records: [prompt(0), req(1, "p1"), said(60, "p1")] } });
  writeFileSync(join(plain, "diff.patch"), PATCH);
  passDir("routine-3b");
  mkdirSync(join(root, "passes", "overhead-1"), { recursive: true });
  const pair = (on) => ({ calls: 10, off: { durationMs: 1000, durationApiMs: 500 }, on: { durationMs: 1000 + on, durationApiMs: 500 } });
  writeFileSync(join(root, "passes", "overhead-1", "overhead.json"), JSON.stringify({ usd: 0.05, measured: [pair(-200), pair(100), pair(3000)] }));
  writeFileSync(join(root, "predictions.json"), JSON.stringify({ writtenAt: "2026-12-26T22:06:48Z", runs: [{ run: "full-1", runId: "r1", elapsedMin: 4, savedMin: [1, 2, 3], predictedPlainMin: 1 }] }));
  return join(root, "passes");
}

const read = loadPasses(passes());
const report = (name) => renderPasses(read, [name]);
const row = (text, start) => text.split("\n").find((line) => line.startsWith(`| ${start} |`))?.split("|").slice(1, -1).map((cell) => cell.trim());

test("a run is read from its own pass directory: record, transcripts, spans, outcome and diff", () => {
  assert.deepEqual(row(report("runs"), "full-1"), ["full-1", "ticket-763", "full", "done", "4.0", "2.8", "30.97", "2.9 / 3.2", "3 / 1"]);
  assert.deepEqual(row(report("runs"), "plain-763"), ["plain-763", "ticket-763", "plain", "done", "1.0", "1.0", "3.95", "2.9 / 3.2", "3 / 1"]);
  assert.match(report("runs"), /Still running, so in no table: routine-3b\./);
});

test("the spread and the cost count finished runs and every paid cent", () => {
  assert.deepEqual(row(report("spread"), "full, #763"), ["full, #763", "1", "4.0", "2.8", "30.97"]);
  assert.match(report("cost"), /^Paid: \$34\.97 = \$34\.92 on 2 runs and \$0\.05 on the overhead check\./m);
});

test("the trace table joins spans by id and names how much of the permission wait is on the path", () => {
  assert.deepEqual(row(report("traces"), "full-1")?.slice(0, 4), ["full-1", "9", "1", "0"]);
});

test("each run's waits on the path are listed by kind, and the overhead check by its pairs", () => {
  assert.deepEqual(row(report("pass-waits"), "full-1"), ["full-1", "0.0", "0.0", "0.4", "0.0", "0.0", "0.0", "0.0", "0.0"]);
  assert.match(report("cost"), /^Tracing on took a median 10\.0 ms per tool call longer than off, over 3 pairs that ran from -20\.0 to 300\.0 ms\.$/m);
});

test("an unknown wait on a run's path is counted in a column of its own", () => {
  const path = [{ start: 0, end: 10 * 60_000, layer: "wait", label: "unknown wait" }];
  const out = renderPasses({ passes: [{ id: "full-9", path }] }, ["pass-waits"]);
  assert.equal(row(out, "full-9")[row(out, "Run").indexOf("unknown wait, path minutes")], "10.0");
});

test("a delay taken out of a run is taken out of what the devcycle change leaves of it too", () => {
  // Ten minutes of a command the change keeps as repo work, a minute of thinking it removes, a minute of editing.
  const seg = (start, end, layer, label, target) => ({ start: start * 60_000, end: end * 60_000, layer, label, meta: { target } });
  const segments = [seg(0, 10, "tools", "other shell", "code"), seg(10, 11, "model", "thinking"), seg(11, 12, "tools", "edit", "code")];
  const timeline = { start: 0, end: 12 * 60_000, unknown: [], links: [], lanes: [{ id: "main", kind: "main", calls: [], replies: [], segments }] };
  const pass = (id, path, length, extra) => ({ id, ran: true, ticket: "t", outcome: { path }, length, ...extra });
  const out = renderPasses({ passes: [pass("routine-9", "routine", timeline.end, { timeline, path: criticalPath(timeline) }), pass("plain-9", "plain", 60_000, { timeline: { lanes: [] } })], predictions: { runs: [{ run: "routine-9" }] } }, ["delays"]);
  assert.deepEqual(row(out, "routine-9"), ["routine-9", "tools, other shell", "10.0", "2.0", "1.0", "1.0", "0 %"]);
});

test("the stage table gives every stage a run has a column, and no stage none has", () => {
  const stage = (min) => ({ agentActiveMs: min * 60_000 });
  const pass = (id, path, stages) => ({ id, ran: true, ticket: "t", outcome: { path }, stages });
  const text = renderPasses({ passes: [pass("routine-9", "routine", { "fast-path": stage(23), finish: stage(1) }),
    pass("full-9", "full", { scoping: stage(5.9), diagnosis: stage(1.8), finish: stage(2) })] }, ["stage-spread"]);
  assert.deepEqual(row(text, "Run"), ["Run", "scoping, agent-active minutes", "diagnosis, agent-active minutes", "fast-path, agent-active minutes", "finish, agent-active minutes"]);
  assert.deepEqual(row(text, "routine-9"), ["routine-9", "-", "-", "23.0", "1.0"]);
  assert.deepEqual(row(text, "full-9"), ["full-9", "5.9", "1.8", "-", "2.0"]);
});

test("a run dropped at the spending cap left only its outcome: it is named, and every table still prints", () => {
  const dir = passes();
  const dropped = join(dir, "profile-full-9", "full-9");
  mkdirSync(dropped, { recursive: true });
  writeFileSync(join(dropped, "outcome.json"), JSON.stringify({ id: "full-9", path: "full", outcome: "dropped", usd: 0 }));
  let found;
  assert.doesNotThrow(() => { found = loadPasses(dir); });
  assert.match(renderPasses(found, ["runs"]), /^Dropped at the spending cap, so in no table: full-9\.$/m);
  assert.equal(row(renderPasses(found, ["runs"]), "full-9"), undefined);
  assert.match(renderPasses(found, ["cost"]), /^Paid: \$34\.97 = \$34\.92 on 2 runs /m);
  assert.doesNotThrow(() => renderPasses(found));
});

test("the prediction written before the plain runs is kept apart from the figure computed afterwards", () => {
  const text = report("prediction");
  assert.match(text, /Written before the runs without devcycle/);
  assert.match(text, /computed after the measured times were known/);
  assert.deepEqual(row(text, "full-1")?.slice(0, 5), ["full-1", "4.0", "3.0", "1.0", "1.0"]);
});
