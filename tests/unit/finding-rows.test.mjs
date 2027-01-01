// scripts/finding-rows.mjs: what each review stage leaves on disk, read back as counts per severity and outcome (#691).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { recordPath } from "../../src/core/run-store.mjs";
import { branchReviewRows, fastPathRows, onDeviceRows, recordFastPathFindings, recordStageFindings, taskReviewRows } from "../../scripts/finding-rows.mjs";
import { findingSeverities } from "../../src/execute/task-verdict.mjs";
import { makeRepo, writeInto } from "./helpers.mjs";

process.env.DEVCYCLE_RUNS_DIR = makeTempDir("finding-rows-runs-");
const RUN = "0123456789abcdef";
const LEDGER = ".devcycle/ledger.md";
const RESULTS = "docs/x/on-device-results.md";
const CHECKLIST = "docs/x/on-device-checklist.md";

const ledgerLine = (task, event, outcome, ref, key) => `- [2026-12-30T10:00:00Z] task=${task} event=${event} outcome=${outcome} ref=${ref}${key ? ` key=${key}` : ""}`;
const verdict = (task, round, outcome, retry = 0) => ledgerLine(task, "review-verdict", outcome, `.devcycle/findings/${task}-round-${round}.md`, `${task}/review-verdict/${round}/${retry}`);
function checkout(files) {
  const root = makeTempDir("finding-rows-");
  for (const [path, body] of Object.entries(files)) writeInto(root, path, typeof body === "string" ? body : JSON.stringify(body));
  return root;
}
const accept = (...severities) => ["Verdict: accept", "", ...severities.map((s, i) => `${i + 1}. [${s}] a finding`)].join("\n");
const reject = (...severities) => ["Verdict: needs-changes", "Culprit: plan-defect", "", ...severities.map((s, i) => `${i + 1}. [${s}] a finding`)].join("\n");
const taskRows = (root) => taskReviewRows(root, join(root, LEDGER));
// The row of a pass that could not be derived.
const unread = (caughtAt, round, task) => ({ caughtAt, ...(task && { task }), round, counts: null });

test("task review: a blocking finding is fixed once a later round accepts, and nobody confirmed the rest", () => {
  const root = checkout({
    [LEDGER]: [verdict("3", 1, "rejected (blocking 2)"), verdict("3", 2, "accepted"), verdict("4", 1, "accepted"), verdict("5", 1, "rejected (blocking 1)")].join("\n"),
    ".devcycle/findings/3-round-1.md": reject("critical", "high", "medium"),
    ".devcycle/findings/3-round-2.md": accept("low"),
    ".devcycle/findings/4-round-1.md": accept(),
    ".devcycle/findings/5-round-1.md": reject("high"),
  });
  assert.deepEqual(taskRows(root), { gaps: [], rows: [
    { caughtAt: "task-review", task: "3", round: 1, counts: { "critical-fixed": 1, "high-fixed": 1, "medium-unverified": 1 } },
    { caughtAt: "task-review", task: "3", round: 2, counts: { "low-unverified": 1 } },
    { caughtAt: "task-review", task: "4", round: 1, counts: {} },
    { caughtAt: "task-review", task: "5", round: 1, counts: { "high-unverified": 1 } },
  ] });
});

test("task review: a red gate, a file with no verdict, the branch's own lines and quoted findings are no findings", () => {
  const root = checkout({
    [LEDGER]: [verdict("3", 1, "accepted"), ledgerLine("3", "review-verdict", "rejected (green gate: exit 1)", ".devcycle/evidence/3-gate.txt", "3/review-verdict/1/1"),
      verdict("4", 1, "rejected (missing findings file)"), ledgerLine("branch", "review-verdict", "resolved", "docs/spec.md")].join("\n"),
    ".devcycle/findings/3-round-1.md": `${accept("low")}\n\`\`\`\n2. [high] quoted\n\`\`\`\n`,
  });
  assert.deepEqual(taskRows(root), { gaps: [], rows: [{ caughtAt: "task-review", task: "3", round: 1, counts: { "low-unverified": 1 } }] });
});

test("task review: a findings file that is gone is a gap, written as not recorded, never as a pass that found nothing", () => {
  const root = checkout({ [LEDGER]: verdict("3", 1, "accepted") });
  assert.deepEqual(taskRows(root), { rows: [unread("task-review", 1, "3")], gaps: ["task 3 round 1: no .devcycle/findings/3-round-1.md"] });
});

test("task review: a note that an earlier finding is resolved is no finding, and one that says it is not still counts", () => {
  const notes = [
    "1. [high] Resolved. The paragraph now says what the rule says.",
    "2. [low] **Resolved**: the hub row names all three.",
    "3. [medium] `from pkg import helpers` then `helpers.run_case(1)`: resolved. The submodule is bound.",
    "4. [low] no-op `WARN.replace`: resolved.",
    "5. [low] Resolved",
  ];
  const open = [
    "6. [medium] Not resolved. The old wording stands.",
    "7. [medium] non-GitHub runners: not resolved.",
    "8. [medium] Resolved paths are compared as strings.",
    "9. [medium] A close that reads `status: resolved.` loses its residue.",
    "10. [medium] The status line: resolved runs are dropped.",
    "11. [medium] Resolved, but the same hole is open one call further on.",
  ];
  const root = checkout({
    [LEDGER]: [verdict("3", 1, "rejected (blocking 1)"), verdict("3", 2, "rejected (blocking 1)"), verdict("3", 3, "accepted")].join("\n"),
    ".devcycle/findings/3-round-1.md": reject("high"),
    ".devcycle/findings/3-round-2.md": [reject("high"), ...notes.slice(0, 1)].join("\n"),
    ".devcycle/findings/3-round-3.md": ["Verdict: accept", "", ...notes, ...open].join("\n"),
  });
  assert.deepEqual(taskRows(root).rows.map((r) => r.counts), [{ "high-fixed": 1 }, { "high-fixed": 1 }, { "medium-unverified": 6 }]);
});

test("task review: a finding that only looks like a resolved note still counts", () => {
  const open = [
    "Resolved. But the new guard now rejects every empty list",
    "Resolved (partly). The error path still swallows the exit code",
    "Resolved: the first half only; the second half still fails",
    "A red gate still writes status: resolved; the residue is lost",
    "The close line says status: resolved (rounds: 2/2) even when a finding is open",
    "**Resolved.** However, the second caller is unchanged.",
    "**Resolved**: only for the first caller.",
    "Resolved.mjs is skipped by the scanner.",
  ];
  assert.deepEqual(open.filter((line) => !findingSeverities(`1. [high] ${line}`).length), []);
});

test("the fast path: residue carried over on purpose is deferred, and a full lens review is a gap", () => {
  const root = checkout({ ".devcycle/findings/fast-round-1.md": reject("high", "low"), ".devcycle/findings/fast-round-2.md": reject("high") });
  const counts = (close) => fastPathRows(root, { rounds: 2, lensReview: false, ...close }).rows.map((r) => [r.task, r.round, r.counts]);
  assert.deepEqual(counts({ status: "exhausted-with-residue" }), [["fast", 1, { "high-unverified": 1, "low-unverified": 1 }], ["fast", 2, { "high-deferred": 1 }]]);
  writeInto(root, ".devcycle/findings/fast-round-2.md", accept());
  assert.deepEqual(counts({ status: "resolved" }), [["fast", 1, { "high-fixed": 1, "low-unverified": 1 }], ["fast", 2, {}]]);
  assert.deepEqual(fastPathRows(root, { rounds: 1, status: "resolved", lensReview: true }), { rows: [unread("task-review", 1, "fast")], gaps: ["the full lens review of a fast path"] });
});

// One branch-review cycle: each round's judged findings, and the stage-log and ledger lines around them.
const found = (ref, severity, outcome, claim = ref) => ({ refs: [ref], severity, outcome, claim, claims: [claim] });
function branch({ rounds, fixes = [], reopened = [], extra = {} }) {
  const step = (key, rest) => JSON.stringify({ stage: "branch-review", key, at: "2026-12-30T10:00:00Z", ...rest });
  const files = Object.fromEntries(Object.entries(rounds).map(([n, { findings, changed = n !== "1" }]) => [
    `.devcycle/review/round-${n}/_refutation.json`, { reviewed: { base: "a", branch: changed ? "b" : "a" }, findings }]));
  const root = checkout({
    ...files, ...extra,
    [`.devcycle/stage-log/${RUN}.jsonl`]: [...[...new Set([...Object.keys(rounds), ...Object.keys(extra).map((path) => /round-(\d+)/.exec(path)[1])])]
      .map((n) => step(`refutation-${n}`, { ref: `.devcycle/review/round-${n}` })), ...fixes.map(([key, findings]) => step(key, { data: { sha: "c", findings } }))].join("\n"),
    [LEDGER]: reopened.map(([n, refs]) => ledgerLine("branch", "gate", `round ${n} reopened ${refs}`, "docs/spec.md")).join("\n"),
  });
  const { rows, gaps } = branchReviewRows(root, { run: RUN, ledgerPath: join(root, LEDGER) });
  return { gaps, counts: Object.fromEntries(rows.map((r) => [r.round, r.counts])) };
}

test("branch review: each outcome of one round, and a gate repair is no finding's fix", () => {
  const { counts, gaps } = branch({
    rounds: { 1: { findings: [found("a#1", "medium", "verified"), found("a#2", "medium", "verified"), found("a#3", "low", "unverified"), found("a#4", "high", "refuted"), found("a#5", "low", "verified")] } },
    fixes: [["fix-1-1", [1, 5]], ["fix-1-gate-2", undefined]],
  });
  assert.deepEqual([gaps, counts], [[], { 1: { "high-refuted": 1, "medium-fixed": 1, "medium-deferred": 1, "low-fixed": 1, "low-unverified": 1 } }]);
});

test("branch review: a carried finding settles the one it repeats and is not counted again", () => {
  const first = [found("a#1", "high", "verified", "leaks"), found("a#2", "high", "verified", "hangs")];
  const rounds = { 1: { findings: first }, 2: { findings: [found("previous#1", "high", "refuted", "leaks"), found("previous#2", "high", "verified", "hangs"), found("combined#1", "low", "verified", "typo")] } };
  const fixes = [["fix-1-1", [1, 2]]];
  assert.deepEqual(branch({ rounds, fixes }).counts, { 1: { "high-fixed": 1, "high-deferred": 1 }, 2: { "low-deferred": 1 } });
  assert.deepEqual(branch({ rounds, fixes: [...fixes, ["fix-2-2", [2]]] }).counts, { 1: { "high-fixed": 2 }, 2: { "low-deferred": 1 } });
});

test("branch review: refuted on the re-review is fixed after a commit, logged or not, and refuted without one", () => {
  const rounds = (changed) => ({ 1: { findings: [found("a#1", "high", "verified", "leaks")] }, 2: { changed, findings: [found("previous#1", "high", "refuted", "leaks")] } });
  assert.deepEqual(branch({ rounds: rounds(true) }).counts, { 1: { "high-fixed": 1 }, 2: {} });
  assert.deepEqual(branch({ rounds: rounds(false) }).counts, { 1: { "high-refuted": 1 }, 2: {} });
  assert.deepEqual(branch({ rounds: rounds(true), fixes: [["fix-1-9", [9]]] }).counts, { 1: { "high-refuted": 1 }, 2: {} }, "the round logged its fixes, and none covers it");
});

test("branch review: a red gate reopens a fixed finding until a later fix covers it", () => {
  const one = { rounds: { 1: { findings: [found("a#1", "high", "verified", "leaks")] } }, fixes: [["fix-1-1", [1]]] };
  assert.deepEqual(branch({ ...one, reopened: [["1", "a#1"]] }).counts, { 1: { "high-deferred": 1 } });
  const two = { ...one, rounds: { ...one.rounds, 2: { findings: [found("previous#1", "high", "refuted", "leaks")] } }, reopened: [["1", "previous#1"]] };
  assert.deepEqual(branch(two).counts, { 1: { "high-deferred": 1 }, 2: {} });
  assert.deepEqual(branch({ ...two, fixes: [["fix-1-1", [1]], ["fix-2-1", [1]]] }).counts, { 1: { "high-fixed": 1 }, 2: {} });
});

test("branch review: a finding a red gate reopened and re-added under another key is counted once, with its last outcome", () => {
  const leak = (ref, outcome) => found(ref, "high", outcome, "leaks");
  const rounds = (last) => ({ 1: { findings: [leak("a#1", "verified")] }, 2: { findings: [leak("previous#1", "refuted")] }, 3: { findings: [leak("gate#1", last)] } });
  const reopened = [["1", "previous#1"]];
  assert.deepEqual(branch({ rounds: rounds("verified"), reopened, fixes: [["fix-1-1", [1]], ["fix-3-1", [1]]] }).counts, { 1: { "high-fixed": 1 }, 2: {}, 3: {} });
  assert.deepEqual(branch({ rounds: rounds("refuted"), reopened, fixes: [["fix-1-1", [1]], ["fix-2-1", [1]]] }).counts, { 1: { "high-fixed": 1 }, 2: {}, 3: {} });
  assert.deepEqual(branch({ rounds: rounds("verified"), reopened, fixes: [["fix-1-1", [1]], ["fix-2-1", [1]]] }).counts, { 1: { "high-deferred": 1 }, 2: {}, 3: {} }, "still found in its last round");
  assert.deepEqual(branch({ rounds: rounds("verified"), fixes: [["fix-1-1", [1]]] }).counts, { 1: { "high-fixed": 1 }, 2: {}, 3: { "high-deferred": 1 } }, "nothing reopened it, so the same claim is a new finding");
});

test("branch review: a re-review that merges carried findings settles every one it holds", () => {
  const first = { findings: [found("a#1", "high", "verified", "leaks"), found("a#2", "high", "verified", "hangs")] };
  const merged = (outcome) => ({ findings: [{ ...found("previous#1", "high", outcome), refs: ["previous#1", "previous#2"], claims: ["leaks", "hangs"] }] });
  const fixes = [["fix-1-1", [1, 2]]];
  const still = { 1: first, 2: merged("verified") };
  assert.deepEqual(branch({ rounds: still, fixes }).counts, { 1: { "high-deferred": 2 }, 2: {} }, "its verdict");
  assert.deepEqual(branch({ rounds: still, fixes: [...fixes, ["fix-2-1", [1]]] }).counts, { 1: { "high-fixed": 2 }, 2: {} }, "a later fix");
  assert.deepEqual(branch({ rounds: { 1: first, 2: merged("refuted") }, fixes, reopened: [["1", "previous#2"]] }).counts, { 1: { "high-deferred": 2 }, 2: {} }, "a reopen");
});

test("branch review: of two entries with one claim, a carried finding is the newest", () => {
  const leak = (ref, outcome) => ({ findings: [found(ref, "high", outcome, "leaks")] });
  const rounds = { 1: leak("a#1", "refuted"), 2: leak("b#1", "verified"), 3: leak("previous#1", "verified") };
  assert.deepEqual(branch({ rounds }).counts, { 1: { "high-refuted": 1 }, 2: { "high-deferred": 1 }, 3: {} });
});

test("branch review: a round with no findings is a pass that found nothing, an unreadable one a gap, another run's rounds nobody's", () => {
  const none = branch({ rounds: {}, extra: { ".devcycle/review/round-1/_findings.json": { reviewed: null, findings: [], groups: [] } } });
  assert.deepEqual(none, { gaps: [], counts: { 1: {} } });
  const unjudged = branch({ rounds: {}, extra: { ".devcycle/review/round-1/_findings.json": { reviewed: null, findings: [found("a#1", "low", undefined)], groups: [] } } });
  assert.deepEqual(unjudged, { gaps: ["branch review round 1: no readable result in .devcycle/review/round-1"], counts: { 1: null } });
  const root = checkout({ ".devcycle/review/round-1/_refutation.json": { reviewed: null, findings: [found("a#1", "high", "verified")] }, [LEDGER]: "" });
  assert.deepEqual(branchReviewRows(root, { run: RUN, ledgerPath: join(root, LEDGER) }), { rows: [], gaps: [] });
});

const walked = (n, line, round = 0) => JSON.stringify({ stage: "on-device", key: `item-${n}`, at: "2026-12-30T10:00:00Z", data: { line, round } });
const failed = (n, severity) => `- #${n} Item ${n}: FAILED — it breaks — severity: ${severity}`;
const onDevice = (root, over = {}) => onDeviceRows(root, { run: RUN, ledgerPath: join(root, LEDGER), checklist: CHECKLIST, stageOutcome: "complete", ...over });

test("on-device: a failed item keeps its first walk's severity after a re-walk rewrote its line", () => {
  const root = checkout({
    [RESULTS]: ["- #1 Item 1: passed (re-walk, round 1) — fine now", failed(2, "medium"), "- #3 Item 3: unverified (re-walk, round 1) — no driver", "- #4 Item 4: passed — ok", failed(5, "low"), "- #6 Item 6: unverified — needs eyes"].join("\n"),
    [`.devcycle/stage-log/${RUN}.jsonl`]: [walked(1, failed(1, "high")), walked(1, "- #1 Item 1: passed (re-walk, round 1) — fine now", 1),
      JSON.stringify({ stage: "on-device", key: "batch-answer", at: "2026-12-30T10:00:00Z", data: { lines: { 2: failed(2, "medium"), 3: failed(3, "high") }, round: 0 } })].join("\n"),
    [LEDGER]: [ledgerLine("on-device", "user-decision", "failed-item #2 Item 2: waive (known)", RESULTS), ledgerLine("on-device", "user-decision", "failed-item #5 Item 5: fix", RESULTS)].join("\n"),
  });
  assert.deepEqual(onDevice(root), { gaps: [], rows: [{ caughtAt: "on-device", round: 1, unobserved: 2,
    counts: { "high-fixed": 1, "high-unverified": 1, "medium-deferred": 1, "low-unverified": 1 } }] });
});

test("on-device: no checklist and a skipped stage leave nothing, a missing report or an unknown severity a gap", () => {
  const root = checkout({ [LEDGER]: "" });
  assert.deepEqual(onDevice(root, { checklist: "none — on-device not applicable (no rendered surface)" }), { rows: [], gaps: [] });
  assert.deepEqual(onDevice(root, { stageOutcome: "skipped" }), { rows: [], gaps: [] });
  assert.deepEqual(onDevice(root), { rows: [unread("on-device", 1)], gaps: [`on-device: no ${RESULTS}`] });
  writeInto(root, RESULTS, "- #1 Item 1: FAILED — it breaks");
  assert.deepEqual(onDevice(root), { rows: [unread("on-device", 1)], gaps: ["on-device: item #1 failed with no known severity"] });
});

test("on-device: a FAILED line that cannot be read makes the pass not recorded", () => {
  const unreadable = "- #1 Item 1 FAILED — it breaks — severity: high";
  const root = checkout({ [LEDGER]: "", [RESULTS]: unreadable });
  assert.deepEqual(onDevice(root), { rows: [unread("on-device", 1)], gaps: [`on-device: a FAILED line in ${RESULTS} cannot be read as an item`] });
  writeInto(root, RESULTS, "- #1 Item 1: passed (re-walk, round 1) — fine now");
  writeInto(root, `.devcycle/stage-log/${RUN}.jsonl`, walked(1, unreadable));
  assert.deepEqual(onDevice(root), { rows: [unread("on-device", 1)], gaps: ["on-device: a FAILED line in the first walk of the stage log cannot be read as an item"] });
});

test("an error while a stage's facts are read is a notice, never a throw", () => {
  const root = checkout({ ".devcycle/state.md": "# devcycle state\n- stage: branch-review\n" });
  const notices = recordStageFindings({ statePath: join(root, ".devcycle/state.md"), stage: "branch-review", outcome: "partial" });
  assert.match(notices.join("\n"), /^findings not recorded: the branch-review stage: a stage log belongs to a 16-hex run id/);
});

test("a row that cannot be appended is its own notice, and the next one is still tried", () => {
  const root = makeRepo();
  writeInto(root, ".devcycle/state.md", `# devcycle state\n- stage: execution\n- ledger: ${LEDGER}\n`);
  writeInto(root, LEDGER, `${verdict("3", 1, "accepted")}\n${verdict("4", 1, "accepted")}\n`);
  writeInto(root, ".devcycle/findings/3-round-1.md", accept());
  writeInto(root, ".devcycle/findings/4-round-1.md", accept());
  const notices = recordStageFindings({ statePath: join(root, ".devcycle/state.md"), stage: "execution", outcome: "partial" });
  assert.deepEqual(notices.map((line) => line.replace(/: task-ledger: .*/, "")), ["findings not recorded: task-review task 3 round 1", "findings not recorded: task-review task 4 round 1"]);
});

test("an error while a fast path's findings are read is a notice, never a throw", () => {
  const root = checkout({});
  mkdirSync(join(root, ".devcycle/findings/fast-round-1.md"), { recursive: true });
  const notices = recordFastPathFindings({ root, run: RUN, rounds: 1, status: "resolved", lensReview: false });
  assert.match(notices.join("\n"), /^findings not recorded: the fast path: EISDIR/);
});

test("a boundary appends a pass once, again only when it changed, and a round it cannot judge is a notice", () => {
  const root = makeRepo();
  const state = (stage) => writeInto(root, ".devcycle/state.md", `# devcycle state\n- stage: ${stage}\n- run: ${RUN}\n- ledger: ${LEDGER}\n- checklist: none\n`);
  const call = (stage) => recordStageFindings({ statePath: join(root, ".devcycle/state.md"), stage, outcome: "partial" });
  const rows = () => {
    const path = recordPath(gitToplevel(root), RUN);
    return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((r) => [r.caughtAt, r.task, r.round, r.counts]) : [];
  };
  state("execution");
  writeInto(root, ".devcycle/findings/3-round-1.md", reject("high"));
  writeInto(root, LEDGER, `${verdict("3", 1, "rejected (blocking 1)")}\n`);
  assert.deepEqual([call("execution"), call("execution"), rows()], [[], [], [["task-review", "3", 1, { "high-unverified": 1 }]]]);
  writeInto(root, ".devcycle/findings/3-round-2.md", accept());
  writeInto(root, LEDGER, `${verdict("3", 1, "rejected (blocking 1)")}\n${verdict("3", 2, "accepted")}\n`);
  assert.deepEqual(call("execution"), []);
  assert.deepEqual(rows().slice(1), [["task-review", "3", 1, { "high-fixed": 1 }], ["task-review", "3", 2, {}]]);
  assert.deepEqual(call("planning"), [], "a stage with no review records nothing");
  writeInto(root, `.devcycle/stage-log/${RUN}.jsonl`, JSON.stringify({ stage: "branch-review", key: "refutation-1", ref: ".devcycle/review/round-1" }));
  const judged = (body) => writeInto(root, ".devcycle/review/round-1/_refutation.json", JSON.stringify({ findings: [body] }));
  const unreadable = { severity: "high", outcome: "verified" };
  const readable = { ...unreadable, refs: ["a#1"], claim: "leaks" };
  const added = () => rows().slice(3).map(([caughtAt, , round, counts]) => [caughtAt, round, counts]);
  const failed = ["branch-review", 1, null];
  const derived = ["branch-review", 1, { "high-deferred": 1 }];
  judged(unreadable);
  assert.match(call("branch-review").join(), /^findings not recorded: /);
  assert.match(call("branch-review").join(), /^findings not recorded: /);
  assert.deepEqual(added(), [failed], "repeating a boundary adds nothing");
  judged(readable);
  assert.deepEqual([call("branch-review"), added()], [[], [failed, derived]], "a later derivation supersedes the failure");
  judged(unreadable);
  call("branch-review");
  assert.deepEqual(added(), [failed, derived, failed], "and a later failure supersedes the derivation");
  judged(readable);
  call("branch-review");
  judged({ ...readable, severity: "see src/a.js" });
  assert.match(call("branch-review").join(), /^findings not recorded: branch-review round 1: .*row rejected/);
  assert.deepEqual(added().at(-1), failed, "a row the record refuses leaves no older one standing");
});

test("a stage that cannot be read at all marks the passes it recorded before as not recorded", () => {
  const root = makeRepo();
  const statePath = join(root, ".devcycle/state.md");
  writeInto(root, ".devcycle/state.md", `# devcycle state\n- stage: execution\n- run: ${RUN}\n- ledger: ${LEDGER}\n`);
  writeInto(root, LEDGER, `${verdict("7", 1, "accepted")}\n${verdict("8", 1, "accepted")}\n`);
  writeInto(root, ".devcycle/findings/7-round-1.md", accept("low"));
  writeInto(root, ".devcycle/findings/8-round-1.md", accept());
  const call = () => recordStageFindings({ statePath, stage: "execution", outcome: "partial" });
  const rows = () => readFileSync(recordPath(gitToplevel(root), RUN), "utf8").trim().split("\n")
    .map((l) => JSON.parse(l)).filter((r) => ["7", "8"].includes(r.task)).map((r) => [r.task, r.counts]);
  call();
  const recorded = rows();
  assert.deepEqual(recorded, [["7", { "low-unverified": 1 }], ["8", {}]]);

  // A directory where a findings file should be makes the whole derivation throw.
  rmSync(join(root, ".devcycle/findings/7-round-1.md"));
  mkdirSync(join(root, ".devcycle/findings/7-round-1.md"));
  assert.match(call().join(), /^findings not recorded: the execution stage: EISDIR/);
  call();
  assert.deepEqual(rows().slice(2), [["7", null], ["8", null]]);

  rmSync(join(root, ".devcycle/findings/7-round-1.md"), { recursive: true });
  writeInto(root, ".devcycle/findings/7-round-1.md", accept("low"));
  assert.deepEqual([call(), rows().slice(4)], [[], recorded]);
});

test("an on-device check that cannot be read at all is written as not recorded, with no earlier row", () => {
  const root = makeRepo();
  const statePath = join(root, ".devcycle/state.md");
  writeInto(root, ".devcycle/state.md", `# devcycle state\n- stage: on-device\n- run: ${RUN}\n- checklist: ${CHECKLIST}\n`);
  mkdirSync(join(root, RESULTS), { recursive: true });
  const notices = recordStageFindings({ statePath, stage: "on-device", outcome: "partial" });
  assert.match(notices.join(), /^findings not recorded: the on-device stage: EISDIR/);
  const rows = readFileSync(recordPath(gitToplevel(root), RUN), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => [r.caughtAt, r.round, r.counts]), [["on-device", 1, null]]);
});

test("a fast path that cannot be read marks what an earlier close recorded as not recorded", () => {
  const root = makeRepo();
  writeInto(root, ".devcycle/findings/fast-round-1.md", accept());
  const call = () => recordFastPathFindings({ root, run: RUN, rounds: 1, status: "resolved", lensReview: false });
  const rows = () => readFileSync(recordPath(gitToplevel(root), RUN), "utf8").trim().split("\n")
    .map((l) => JSON.parse(l)).filter((r) => r.task === "fast").map((r) => r.counts);
  assert.deepEqual([call(), rows()], [[], [{}]]);
  rmSync(join(root, ".devcycle/findings/fast-round-1.md"));
  mkdirSync(join(root, ".devcycle/findings/fast-round-1.md"));
  assert.match(call().join(), /^findings not recorded: the fast path: EISDIR/);
  assert.deepEqual(rows(), [{}, null]);
});
