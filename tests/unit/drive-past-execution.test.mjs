// scripts/drive-execution.mjs past the waves: which stages a `drive:` row lets it run, the model each
// session starts on, what counts as progress there, and where the run ends.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { classifyDrive } from "../../scripts/drive-result.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { calls, DONE, drive, DRIVER, driveLogOf, harness, line, makeCycle, records, resultOf, rowsOf, startDriver, statePathOf } from "./drive-execution-harness.mjs";

const OPUS = "claude-opus-5-5";
const SONNET = "claude-sonnet-5-6";
const ROW = `- drive: auto model=${OPUS} effort=high opted=2026-12-27T00:00:00Z via=answer`;
const THROUGH = `${ROW} through=finish`;
const SPEC = "docs/spec.md";
const NOT_RENDERED = "none — on-device not applicable (docs only)";
const cycle = (stage, { row = THROUGH, checklist = "none" } = {}) =>
  makeCycle({ stage, drive: row, state: [`- spec: ${SPEC}`, `- checklist: ${checklist}`] });
const round = (n) => `task=branch event=review-round outcome=round ${n} (single) ref=${SPEC}`;
const verdict = `task=branch event=review-verdict outcome=resolved ref=${SPEC}`;
const REVIEWED = { ledger: [round(1), verdict], checklist: NOT_RENDERED, stage: "finish" };
const FINISHED = { stage: "done" };
const modelsOf = (r) => r.calls.map(({ argv }) => argv[argv.indexOf("--model") + 1]);
const nextOf = (root) => classifyDrive({ statePath: statePathOf(root) }).next;
const fix = (n) => ({ files: { "src/a.txt": `fix ${n}\n` }, commit: `fix: finding ${n}` });

test("through=finish: a run goes from the last wave through the branch review and finish, each a fresh session on its own model", async () => {
  const root = cycle("execution");
  const r = await drive(root, [{ ledger: DONE, stage: "branch-review" }, REVIEWED, FINISHED]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(modelsOf(r), [SONNET, OPUS, SONNET]);
  assert.deepEqual(r.records.map((x) => [x.model, x.exitReason]), [[SONNET, "handoff"], [OPUS, "handoff"], [SONNET, "handoff"]]);
  assert.deepEqual([resultOf(root).outcome, nextOf(root)], ["complete", "finished"]);
  for (const starts of [/session 1 starts — wave 1, /, /session 2 starts — branch review, /, /session 3 starts — finish, /]) assert.match(driveLogOf(root), starts);
});

test("--model overrides the model of every stage's session", async () => {
  const r = await drive(cycle("branch-review"), [REVIEWED, FINISHED], { flags: ["--model", SONNET] });
  assert.deepEqual([r.code, modelsOf(r)], [0, [SONNET, SONNET]], r.out);
});

test("a row without through= never starts a review session: it ends at the branch review and refuses to start past execution", async () => {
  const root = cycle("execution", { row: ROW });
  const [run, ...refused] = await Promise.all([
    drive(root, [{ ledger: DONE, stage: "branch-review" }, REVIEWED]),
    ...["branch-review", "finish", "on-device"].map((stage) => drive(cycle(stage, { row: ROW, checklist: NOT_RENDERED }), [REVIEWED])),
  ]);
  assert.deepEqual([run.code, run.calls.length, nextOf(root)], [0, 1, "branch-review"], run.out);
  assert.match(run.out, /execution is complete — the branch is ready for branch review/);
  for (const r of refused) {
    assert.deepEqual([r.code, r.calls.length], [3, 0], r.out);
    assert.match(r.out, /the state is at stage \S+, not execution\n/);
  }
});

test("a run ends for the person at on-device, whichever stage sent the cycle there, and never drives finish after a check", async () => {
  const [fromReview, fromFinish] = [cycle("branch-review"), cycle("finish", { checklist: NOT_RENDERED })];
  const [review, finish, after, onDevice, planning] = await Promise.all([
    drive(fromReview, [{ ledger: [round(1), verdict], stage: "on-device" }]),
    drive(fromFinish, [{ stage: "on-device" }]),
    drive(cycle("finish", { checklist: "docs/checklists/x.md" }), [FINISHED]),
    drive(cycle("on-device"), [FINISHED]),
    drive(cycle("branch-review"), [{ stage: "planning" }]),
  ]);
  for (const [root, r] of [[fromReview, review], [fromFinish, finish]]) {
    assert.deepEqual([r.code, r.calls.length, resultOf(root).outcome, nextOf(root)], [0, 1, "complete", "on-device"], r.out);
    assert.match(r.out, /the on-device check is yours to start/);
  }
  assert.deepEqual([after.code, after.calls.length], [3, 0], after.out);
  assert.match(after.out, /at finish after an on-device check, which stays yours/);
  assert.deepEqual([onDevice.code, onDevice.calls.length], [3, 0], onDevice.out);
  assert.match(onDevice.out, /the state is at stage on-device, not execution, branch-review, finish/);
  assert.deepEqual([planning.code, planning.records.at(-1).exitReason], [1, "handoff"], planning.out);
});

test("a run starts again at the branch review and at finish", async () => {
  const [review, finish] = await Promise.all([
    drive(cycle("branch-review"), [REVIEWED, FINISHED]),
    drive(cycle("finish", { checklist: NOT_RENDERED }), [FINISHED]),
  ]);
  assert.deepEqual([review.code, modelsOf(review)], [0, [OPUS, SONNET]], review.out);
  assert.deepEqual([finish.code, modelsOf(finish)], [0, [SONNET]], finish.out);
});

test("a review session cut off between two fixes is no stall and no backoff: its commit counts, and the next session goes on", async () => {
  const root = cycle("branch-review");
  const cutOff = { ledger: [round(1)], ...fix(1), noResult: true, exitCode: 1 };
  const r = await drive(root, [cutOff, { ...fix(2), noResult: true, exitCode: 1 }, REVIEWED, FINISHED], { flags: ["--max-stalls", "1", "--max-churn", "1", "--max-backoff", "0"] });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.records.map((x) => [x.exitReason, x.stallCount]), [["error", 0], ["error", 0], ["handoff", 0], ["handoff", 0]]);
  assert.equal(resultOf(root).progressed, true);
});

test("in a review a new result file is progress without an outcome; a round's bookkeeping files and its dispatch are none", async () => {
  const lens = (name) => ({ files: { [`.devcycle/review/round-1/${name}.json`]: "{}" } });
  const [results, bookkeeping, dispatched] = await Promise.all([
    drive(cycle("branch-review"), [lens("correctness"), lens("spec"), lens("_refutation"), lens("late")]),
    drive(cycle("branch-review"), [lens("_lenses")]),
    drive(cycle("branch-review"), [{ ledger: [round(1)] }]),
  ]);
  assert.deepEqual([results.code, results.calls.length], [5, 3], results.out);
  assert.match(results.out, /3 sessions in a row left review results but no verdict or commit/);
  for (const r of [bookkeeping, dispatched]) {
    assert.deepEqual([r.code, r.calls.length], [5, 2], r.out);
    assert.match(r.out, /2 sessions in a row moved the branch review no further/);
  }
});

test("in finish only a commit is progress", async () => {
  const at = (scenario) => drive(cycle("finish", { checklist: NOT_RENDERED }), scenario);
  const [lines, commits] = await Promise.all([
    at([{ ledger: [verdict] }]),
    at([{}, fix(1), {}, FINISHED]),
  ]);
  assert.deepEqual([lines.code, lines.calls.length], [5, 2], lines.out);
  assert.deepEqual([commits.code, commits.records.map((x) => x.stallCount)], [0, [1, 0, 1, 0]], commits.out);
});

test("a usage limit during the review is waited out, and the run goes on", async () => {
  const root = cycle("branch-review");
  const h = harness([{ ledger: [round(1)], rateLimitInSec: 3600 }, REVIEWED, FINISHED], { DEVCYCLE_DRIVE_SLICE_MS: "5" });
  h.env.DEVCYCLE_DRIVE_CLOCK_FILE = join(makeTempDir("devcycle-review-clock-"), "clock");
  let t = Date.now();
  writeFileSync(h.env.DEVCYCLE_DRIVE_CLOCK_FILE, String(t));
  const tick = setInterval(() => writeFileSync(h.env.DEVCYCLE_DRIVE_CLOCK_FILE, String((t += 300_000))), 10);
  try {
    const r = await startDriver(root, h).result();
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /wait: usage limit until its reset/);
    assert.deepEqual(records(h).map((x) => x.exitReason), ["budget", "handoff", "handoff"]);
  } finally {
    clearInterval(tick);
  }
});

test("a stop a review session signals ends the run for the person, naming no task", async () => {
  const root = cycle("branch-review");
  const detail = "review cap reached: the export drops the last row";
  const r = await drive(root, [{ ledger: [round(3), verdict], stop: { reason: "needs-user", detail } }]);
  assert.equal(r.code, 4, r.out);
  const end = resultOf(root);
  assert.deepEqual([end.outcome, end.reason, end.task, end.detail, nextOf(root)], ["gate-stop", "needs-user", null, detail, "answer-gate"]);
});

test("--stop during the review ends the run stopped, and the band's file names the stage and the round", async () => {
  const root = cycle("branch-review");
  const h = harness([{ ledger: [round(1), verdict, round(2)], hangMs: 60_000 }], { DEVCYCLE_DRIVE_HEARTBEAT_MS: "50", DEVCYCLE_DRIVE_STOP_GRACE_MS: "200" });
  const driver = startDriver(root, h);
  const progressPath = join(root, ".devcycle", "drive-progress.json");
  const shown = () => {
    try {
      const { stage, reviewRound } = JSON.parse(readFileSync(progressPath, "utf8"));
      return [stage, reviewRound];
    } catch {
      return [];
    }
  };
  try {
    for (let i = 0; i < 400 && shown()[1] !== 2; i++) await new Promise((done) => setTimeout(done, 25));
    assert.deepEqual(shown(), ["branch-review", 2]);
    const stop = spawnSync(process.execPath, [DRIVER, "--stop", "--state", statePathOf(root)], { cwd: root, env: h.env, encoding: "utf8" });
    assert.equal(stop.status, 0, stop.stderr);
    const r = await driver.result();
    assert.deepEqual([r.code, calls(h).length, resultOf(root).outcome, nextOf(root)], [130, 1, "stopped", "answer-gate"], r.out);
  } finally {
    driver.child.kill("SIGKILL");
  }
});

test("a stop request found between sessions records the stage it was found at", async () => {
  const root = cycle("branch-review");
  const request = ".devcycle/drive-stop-request";
  const h = harness([{ ...fix(1), files: { "src/a.txt": "fix\n", [request]: "2026-12-27T00:00:00Z\n" } }]);
  const r = await startDriver(root, h).result();
  assert.equal(r.code, 130, r.out);
  assert.deepEqual(rowsOf(h, "event").map((x) => [x.event, x.stage]), [["stop-request", "branch-review"]]);
  assert.equal(existsSync(join(root, request)), false);
});
