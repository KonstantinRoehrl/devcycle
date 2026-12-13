// scripts/drive-progress.mjs builds the drive band's data file from scripts/wave-setup.mjs's planProgress:
// the run state the driver holds, and per wave each task's band step, review round and rejection count.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { parseLedgerLine, RESET_CAP, RESET_OUTCOME } from "../../scripts/task-ledger.mjs";
import { buildProgress, PRODUCIBLE_ROUTING_LABELS, PROGRESS_REL, removeProgress, ROUTING_FORMS, routingLabel, WAIT_KIND, writeProgress } from "../../scripts/drive-progress.mjs";
import { windowFor } from "../../scripts/depth-bands.mjs";
import { planProgress, taskPosition } from "../../scripts/wave-setup.mjs";
import { slowTier, writeInto } from "./helpers.mjs";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const RUN = { state: "running", session: 4, model: "claude-opus-5-5", effort: "high", startedAt: "2026-10-25T08:00:00Z",
  waitUntil: null, waitWhat: null, waitKind: null, stopDetail: null, outcome: null };
const { session: _session, model: _model, effort: _effort, ...RUN_HEAD } = RUN;
const FALLBACK_DRIVER = { model: "claude-opus-5-5", effort: "high", watcher: false };
const windowOf = (model) => windowFor(model).window;
const entry = (task, event, outcome, key = "") =>
  parseLedgerLine(`- [2026-10-25T08:00:00Z] task=${task} event=${event} outcome=${outcome} ref=none${key ? ` key=${key}` : ""}`);
const UNPARSEABLE = "rejected (unparseable findings file: no verdict line)";
const PLAN = [
  "# Fixture plan", "",
  "### Task 1: first", "", "**Files:**", "- Modify: src/a.txt", "",
  "### Task 2: second", "", "**Files:**", "- Modify: src/b.txt", "",
  "### Task 3: third", "", "**Files:**", "- Modify: src/c.txt", "",
  "## Dispatch Map", "",
  "- Wave 1: Task 1, Task 2 (no dependencies)",
  "- Wave 2: Task 3 (needs Tasks 1+2 committed)", "",
].join("\n");

function makeRoot({ ledgerPlan = "docs/plan.md", plan = PLAN, statePlan = "docs/plan.md", lines = [] } = {}) {
  const root = makeTempDir("devcycle-drive-progress-");
  writeInto(root, "docs/plan.md", plan);
  writeInto(root, ".devcycle/state.md", `# devcycle state\n- stage: execution\n- plan: ${statePlan}\n- run: 0123456789abcdef\n`);
  writeInto(root, ".devcycle/ledger.md", `Plan: \`${ledgerPlan}\`\n\n${lines.map((l) => `- [2026-10-25T08:00:00Z] ${l}\n`).join("")}`);
  return root;
}

test("each wave-setup position reads as its band step, and every other position as needs-user", slowTier(), () => {
  const steps = {
    "not-dispatched": "pending", dispatched: "implementing", "missing-report": "implementing",
    "report-received": "reviewing", "review-round": "reviewing", "missing-findings": "reviewing",
    rejected: "fixing", "intake-bounce": "fixing", accepted: "committing", deferred: "committing", committed: "committed",
    "exhausted-unresolved": "needs-user", "sweep-decision": "needs-user", "sweep-dispatched": "needs-user",
    "user-decision": "needs-user", "retry-cap": "needs-user", blocked: "needs-user", unknown: "needs-user",
    "reset-implementer": "implementing", "reset-reviewer": "reviewing", "reset-cap": "needs-user",
  };
  const positions = Object.keys(steps);
  const tasks = positions.map((_, i) => String(i + 1));
  const plan = {
    overview: { waves: 1, tasks: tasks.length, committed: 1, nextWave: 1, perWave: [{ wave: 1, tasks, committed: 1 }] },
    positions: new Map(positions.map((position, i) => [String(i + 1), { position, next: "x" }])),
    entries: new Map(),
  };
  const progress = buildProgress({ run: RUN, plan });
  assert.deepEqual(progress.waves.flatMap((w) => w.tasks.map((t) => t.step)), Object.values(steps));
});

test("a task's round is its latest review round, and its rejections count reviewer and gate rejections and intake bounces, never a findings file with no verdict", slowTier(), () => {
  for (const noVerdict of ["rejected (missing findings file)", UNPARSEABLE]) {
    const seven = [
      entry(7, "dispatched", "model sonnet"), entry(7, "report-received", "complete"),
      entry(7, "review-round", "round 1", "7/review-round/1/0"), entry(7, "review-verdict", "rejected", "7/review-verdict/1/0"),
      entry(7, "report-received", "rejected (intake bounce)", "7/report-received/2/0"),
      entry(7, "review-round", "round 2", "7/review-round/2/0"), entry(7, "review-verdict", noVerdict, "7/review-verdict/2/0"),
      entry(7, "review-round", "round 2", "7/review-round/2/1"), entry(7, "review-verdict", "rejected (green gate: exit 1)", "7/review-verdict/2/1"),
    ];
    const plan = {
      overview: { waves: 2, tasks: 3, committed: 1, nextWave: 2,
        perWave: [{ wave: 1, tasks: ["6"], committed: 1 }, { wave: 2, tasks: ["7", "8"], committed: 0 }] },
      positions: new Map([["6", { position: "committed", next: "done" }], ["7", { position: "rejected", next: "fix" }],
        ["8", { position: "not-dispatched", next: "dispatch-implementer" }]]),
      entries: new Map([["6", [entry(6, "committed", "green gate passed")]], ["7", seven], ["8", []]]),
    };
    const { updatedAt, ...progress } = buildProgress({ run: RUN, plan });
    assert.deepEqual(progress, { v: 2, ...RUN_HEAD, driver: FALLBACK_DRIVER, session: null, currentWave: 2, committed: 1, total: 3, waves: [
      { wave: 1, committed: 1, tasks: [{ task: "6", step: "committed", round: 0, rejections: 0 }] },
      { wave: 2, committed: 0, tasks: [{ task: "7", step: "fixing", round: 2, rejections: 3 }, { task: "8", step: "pending", round: 0, rejections: 0 }] },
    ] }, noVerdict);
    assert.match(updatedAt, ISO);
  }
});

test("the band counts a review round's rejection once, whether its findings file is read again or its gate then runs red", slowTier(), () => {
  const verdict = (round, retry, outcome) => entry(9, "review-verdict", outcome, `9/review-verdict/${round}/${retry}`);
  const first = [verdict(1, 0, "rejected (blocking 1)"), verdict(1, 1, "rejected (blocking 2)")];
  assert.equal(stepOf(first).rejections, 1);
  const gated = [...first, verdict(1, 2, "accepted"), verdict(1, 3, "rejected (green gate: exit 1)")];
  assert.equal(stepOf(gated).rejections, 1);
  assert.equal(stepOf([...gated, verdict(2, 4, "rejected (green gate: exit 1)"),
    entry(9, "report-received", "rejected (intake bounce)", "9/report-received/2/0")]).rejections, 3);
});

// The step buildProgress reports for one task whose ledger lines are `entries`, positioned as wave-setup positions them.
const stepOf = (entries) => {
  const plan = {
    overview: { waves: 1, tasks: 1, committed: 0, nextWave: 1, perWave: [{ wave: 1, tasks: ["9"], committed: 0 }] },
    positions: new Map([["9", taskPosition(entries)]]), entries: new Map([["9", entries]]),
  };
  return buildProgress({ run: RUN, plan }).waves[0].tasks[0];
};

test("a held gate shows as needs-user and a retry note waiting on its commit as committing", slowTier(), () => {
  const accepted = [entry(9, "review-round", "round 1", "9/review-round/1/0"), entry(9, "review-verdict", "accepted", "9/review-verdict/1/0")];
  assert.equal(stepOf([...accepted, entry(9, "gate", "held (environmental: red on base, exit 1)", "9/gate/1/0")]).step, "needs-user");
  assert.equal(stepOf([...accepted, entry(9, "gate", "retried (red, then green)", "9/gate/1/0")]).step, "committing");
  assert.equal(stepOf([...accepted, entry(9, "gate", "held (environmental: red on base, exit 1)", "9/gate/1/0")]).rejections, 0);
});

test("an implementer dispatched after a rejection or an intake bounce is a fix pass, fixing for its whole run; a first dispatch stays implementing", slowTier(), () => {
  const reviewed = [
    entry(9, "dispatched", "model sonnet"), entry(9, "report-received", "complete"),
    entry(9, "review-round", "round 1", "9/review-round/1/0"), entry(9, "review-verdict", "rejected", "9/review-verdict/1/0"),
  ];
  assert.deepEqual(stepOf([...reviewed, entry(9, "dispatched", "model sonnet", "9/dispatched/2/0")]),
    { task: "9", step: "fixing", round: 1, rejections: 1 });
  assert.deepEqual(stepOf([entry(9, "dispatched", "model sonnet"), entry(9, "report-received", "rejected (intake bounce)", "9/report-received/1/0"),
    entry(9, "dispatched", "model sonnet", "9/dispatched/2/0")]), { task: "9", step: "fixing", round: 0, rejections: 1 });
  assert.deepEqual(stepOf([entry(9, "dispatched", "model sonnet")]), { task: "9", step: "implementing", round: 0, rejections: 0 });
  assert.equal(stepOf([...reviewed, entry(9, "dispatched", "model sonnet", "9/dispatched/2/0"), entry(9, "report-received", "complete", "9/report-received/2/0")]).step, "reviewing");
  assert.equal(stepOf([...reviewed, entry(9, "dispatched", "model sonnet", "9/dispatched/2/0"),
    entry(9, "report-received", `${RESET_OUTCOME} 1 of ${RESET_CAP}`, "9/report-received/2/0")]).step, "fixing", "a reset after a rejection is still the fix pass");
});

test("with no usable plan the file still carries the run state, with no waves", slowTier(), () => {
  const { updatedAt, ...progress } = buildProgress({ run: { ...RUN, state: "ended", outcome: "complete" }, plan: null });
  assert.deepEqual(progress, { v: 2, ...RUN_HEAD, driver: FALLBACK_DRIVER, session: null, state: "ended", outcome: "complete", currentWave: null, committed: 0, total: 0, waves: [] });
  assert.match(updatedAt, ISO);
});

test("writeProgress writes the object and a newline into .devcycle with no temp file left, and removeProgress removes it, present or not", slowTier(), () => {
  const root = makeTempDir("devcycle-drive-progress-");
  try {
    writeInto(root, ".devcycle/state.md", "# devcycle state\n");
    const progress = buildProgress({ run: RUN, plan: null });
    writeProgress(root, progress);
    const path = join(root, ".devcycle", "drive-progress.json");
    assert.equal(join(root, PROGRESS_REL), path);
    assert.equal(existsSync(path), true, "no progress file was written");
    assert.equal(readFileSync(path, "utf8"), JSON.stringify(progress) + "\n");
    assert.deepEqual(readdirSync(join(root, ".devcycle")).sort(), ["drive-progress.json", "state.md"], "a temp file was left behind");
    removeProgress(root);
    assert.equal(existsSync(path), false);
    removeProgress(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planProgress is wave-setup's overview with every Dispatch Map task's position and ledger lines", slowTier(), () => {
  const root = makeRoot({ lines: ["task=1 event=committed outcome=green gate passed ref=abc1234", "task=2 event=dispatched outcome=model sonnet ref=none"] });
  try {
    const plan = planProgress({ root, statePath: join(root, ".devcycle", "state.md") });
    assert.ok(plan, "planProgress returned null for a usable plan and ledger");
    assert.deepEqual(plan.overview, { waves: 2, tasks: 3, committed: 1, nextWave: 1,
      perWave: [{ wave: 1, tasks: ["1", "2"], committed: 1 }, { wave: 2, tasks: ["3"], committed: 0 }] });
    assert.deepEqual([...plan.positions].map(([task, p]) => [task, p.position]), [["1", "committed"], ["2", "dispatched"], ["3", "not-dispatched"]]);
    assert.deepEqual([...plan.entries].map(([task, lines]) => [task, lines.map((l) => l.event)]), [["1", ["committed"]], ["2", ["dispatched"]], ["3", []]]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planProgress is null for a ledger another plan wrote, a state naming no plan, or a plan with no Dispatch Map", slowTier(), () => {
  const roots = [
    makeRoot({ ledgerPlan: "docs/other-plan.md" }),
    makeRoot({ statePlan: "none" }),
    makeRoot({ plan: PLAN.slice(0, PLAN.indexOf("## Dispatch Map")) }),
  ];
  try {
    for (const root of roots) assert.equal(planProgress({ root, statePath: join(root, ".devcycle", "state.md") }), null, root);
  } finally {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  }
});

test("a dispatch that ended without its output shows its role's step until it is redispatched; past the cap it waits on a person", slowTier(), () => {
  const dispatched = entry(5, "dispatched", "model x", "5/dispatched/0/0");
  const dead = (role, retry) => entry(5, "dispatch-ended", `without output (${role})`, `5/dispatch-ended/0/${retry}`);
  assert.equal(stepOf([dispatched, dead("implementer", 0)]).step, "implementing");
  assert.equal(stepOf([dispatched, dead("reviewer", 0)]).step, "reviewing");
  assert.equal(stepOf([dispatched, dead("implementer", 0), dead("implementer", 1)]).step, "needs-user");
});

test("a task the heartbeat measured carries its health; the rest are unchanged", slowTier(), () => {
  const root = makeRoot({ lines: ["task=1 event=dispatched outcome=model x ref=none key=1/dispatched/0/0"] });
  const health = new Map([["1", { state: "quiet", elapsedMs: 900_000, toolUses: 4, sinceActivityMs: 880_000 }]]);
  const p = buildProgress({ run: RUN, plan: planProgress({ root, statePath: join(root, ".devcycle/state.md") }), health });
  const [one, two] = p.waves[0].tasks;
  assert.deepEqual(one.health, { state: "quiet", elapsedMs: 900_000, toolUses: 4, sinceActivityMs: 880_000 });
  assert.equal("health" in two, false);
});

test("routingLabel maps each ledger routing outcome to its band label and drops every other form", slowTier(), () => {
  const cases = [
    ["model fast:claude-haiku-5-5 (rung 1)", "fast"],
    ["model fast (rung 1)", "fast"],
    ["model model fast:claude-haiku-5-5 (rung 1)", "fast"],
    ["model session (rung 3)", "session"],
    ["model session (auto)", "session"],
    ["model session (auto: no file list)", null],
    ["model claude-sonnet-5-5 (pinned, rung 1)", "pinned"],
    ["model claude-sonnet-5-5 (pinned, clamped from claude-opus-5-5, rung 1)", "pinned, clamped"],
    ["model claude-sonnet-5-5 (pooled: entry 2/3, rung 2)", "pool 2/3"],
    ["model claude-sonnet-5-5 (pooled: entry 2/3, clamped from claude-opus-5-5, rung 2)", "pool 2/3 + clamped"],
    ["model session (ceiling: claude-foo-9 unranked)", "ceiling"],
    ["model session (ceiling: no rung at or below claude-opus-5-5)", "ceiling"],
    ["model session (escalated, unreachable and unranked)", null],
    ["model claude-opus-5-5 (escalated, session unreachable: explicit override)", null],
    ["model sonnet", null], ["model x", null], ["round 2", null], ["implementer retry 1", null],
    ["", null], [null, null], [undefined, null],
  ];
  for (const [outcome, label] of cases) assert.equal(routingLabel(outcome), label, String(outcome));
});

test("v2 carries the driver session and the live driven session as their own tiers, a window only where windowFor knows one", slowTier(), () => {
  const p = buildProgress({ run: RUN, plan: null, tiers: {
    driver: { watcher: true, model: "claude-opus-5-5", effort: "xhigh", tokens: 230_100 },
    session: { startedAt: "2026-10-25T08:10:00Z", model: "claude-sonnet-5-5", tokens: 182_400 },
  } });
  assert.equal(p.v, 2);
  for (const gone of ["model", "effort"]) assert.equal(gone in p, false, `v2's head has no ${gone}: the tiers carry it`);
  assert.deepEqual(p.driver, { model: "claude-opus-5-5", effort: "xhigh", tokens: 230_100, window: windowOf("claude-opus-5-5"), watcher: true });
  assert.deepEqual(p.session, { n: 4, startedAt: "2026-10-25T08:10:00Z", model: "claude-sonnet-5-5", effort: "high", tokens: 182_400, window: windowOf("claude-sonnet-5-5") });
  const assumed = buildProgress({ run: RUN, plan: null, tiers: { driver: { watcher: true, model: "gpt-x", tokens: 5000 } } });
  assert.deepEqual(assumed.driver, { model: "gpt-x", tokens: 5000, window: 1_000_000, windowAssumed: true, watcher: true });
  const unknown = buildProgress({ run: RUN, plan: null, tiers: { driver: { watcher: true, model: "claude-sonnet-3-5", tokens: 5000 } } });
  assert.deepEqual(unknown.driver, { model: "claude-sonnet-3-5", tokens: 5000, watcher: true });
  const bare = buildProgress({ run: RUN, plan: null, tiers: { driver: { watcher: true, model: "claude-opus-5-5", effort: null, tokens: null } } });
  assert.deepEqual(bare.driver, { model: "claude-opus-5-5", watcher: true });
});

test("with no watcher the driver row is the drive row's model and effort, and a default effort is left out", slowTier(), () => {
  const none = buildProgress({ run: RUN, plan: null });
  assert.deepEqual([none.driver, none.session], [FALLBACK_DRIVER, null]);
  const dflt = buildProgress({ run: { ...RUN, effort: "default" }, plan: null, tiers: { driver: null, session: { startedAt: "2026-10-25T08:10:00Z" } } });
  assert.deepEqual(dflt.driver, { model: "claude-opus-5-5", watcher: false });
  assert.deepEqual(dflt.session, { n: 4, startedAt: "2026-10-25T08:10:00Z", model: "claude-opus-5-5" });
});

test("a running or quiet dispatch carries its model, effort, depth and the routing of its role's latest line; any other health carries none", slowTier(), () => {
  const root = makeRoot({ lines: [
    "task=1 event=dispatched outcome=model fast:claude-haiku-5-5 (rung 1) ref=none",
    "task=2 event=dispatched outcome=model fast:claude-haiku-5-5 (rung 1) ref=none",
    "task=2 event=report-received outcome=complete ref=none",
    "task=2 event=review-round outcome=model session (review, class step 1) ref=none key=2/review-round/1/0",
  ] });
  const plan = planProgress({ root, statePath: join(root, ".devcycle/state.md") });
  const live = (state, role, over = {}) => ({ state, elapsedMs: 180_000, toolUses: 9, sinceActivityMs: 4000, role,
    model: "claude-sonnet-5-5", effort: "high", tokens: 36_000, ...over });
  const [one, two] = buildProgress({ run: RUN, plan, health: new Map([["1", live("running", "implementer")], ["2", live("quiet", "reviewer")]]) }).waves[0].tasks;
  assert.deepEqual(one.health, { state: "running", elapsedMs: 180_000, toolUses: 9, sinceActivityMs: 4000 });
  assert.deepEqual(one.dispatch, { role: "implementer", model: "claude-sonnet-5-5", effort: "high", tokens: 36_000, window: windowOf("claude-sonnet-5-5"), routing: "fast" });
  assert.equal(two.dispatch.routing, "session");
  const unrouted = buildProgress({ run: RUN, plan, health: new Map([["2", live("running", "reviewer", { model: null, effort: null, tokens: null })]]) }).waves[0].tasks[1];
  assert.deepEqual(unrouted.dispatch, { role: "reviewer", routing: "session" });
  for (const state of ["ended-with-output", "ended-without-output", "unbound"]) {
    const t = buildProgress({ run: RUN, plan, health: new Map([["1", live(state, "implementer")]]) }).waves[0].tasks[0];
    assert.equal("dispatch" in t, false, state);
    assert.equal(t.health.state, state);
  }
});

test("a reviewer whose latest review-round line carries no routing decision draws no routing, even after one that did", slowTier(), () => {
  const root = makeRoot({ lines: [
    "task=1 event=dispatched outcome=model session (auto) ref=none",
    "task=1 event=report-received outcome=complete ref=none",
    "task=1 event=review-round outcome=model fast (review, class step 0) ref=none key=1/review-round/1/0",
    "task=1 event=review-verdict outcome=rejected ref=none key=1/review-verdict/1/0",
    "task=1 event=review-round outcome=round 2 ref=none key=1/review-round/2/0",
  ] });
  const plan = planProgress({ root, statePath: join(root, ".devcycle/state.md") });
  const health = new Map([["1", { state: "running", elapsedMs: 1000, toolUses: 1, sinceActivityMs: 0, role: "reviewer", model: "claude-sonnet-5-5" }]]);
  const [one] = buildProgress({ run: RUN, plan, health }).waves[0].tasks;
  assert.deepEqual(one.dispatch, { role: "reviewer", model: "claude-sonnet-5-5" });
});

// A task that has left its dispatch still has the last beat's health, so the step decides whether that health's dispatch is drawn.
test("a dispatch is carried only while the task's step is its role's: implementing or fixing for an implementer, reviewing for a reviewer", slowTier(), () => {
  const dispatched = entry(1, "dispatched", "model sonnet"), received = entry(1, "report-received", "complete");
  const round = entry(1, "review-round", "round 1", "1/review-round/1/0");
  const rejected = entry(1, "review-verdict", "rejected", "1/review-verdict/1/0");
  const accepted = entry(1, "review-verdict", "accepted", "1/review-verdict/1/0");
  const committed = entry(1, "committed", "green gate passed");
  const stale = (role) => new Map([["1", { state: "running", elapsedMs: 1000, toolUses: 1, sinceActivityMs: 0, role, model: "claude-sonnet-5-5", effort: "high", tokens: 9000 }]]);
  const taskOf = (entries, role, position = taskPosition(entries)) => {
    const plan = {
      overview: { waves: 1, tasks: 1, committed: 0, nextWave: 1, perWave: [{ wave: 1, tasks: ["1"], committed: 0 }] },
      positions: new Map([["1", position]]), entries: new Map([["1", entries]]),
    };
    return buildProgress({ run: RUN, plan, health: stale(role) }).waves[0].tasks[0];
  };
  const cases = [
    ["report-received", [dispatched, received], "reviewing", "implementer", false],
    ["accepted", [dispatched, received, round, accepted], "committing", "reviewer", false],
    ["committed", [dispatched, received, round, accepted, committed], "committed", "reviewer", false],
    ["committed", [dispatched, received, round, accepted, committed], "committed", "implementer", false],
    ["not-dispatched", [], "pending", "implementer", false],
    ["rejected", [dispatched, received, round, rejected], "fixing", "reviewer", false],
    ["dispatched", [dispatched], "implementing", "reviewer", false],
    ["review-round", [dispatched, received, round], "reviewing", "reviewer", true],
    ["dispatched", [dispatched], "implementing", "implementer", true],
  ];
  for (const [position, entries, step, role, carries] of cases) {
    const t = taskOf(entries, role);
    assert.equal(t.step, step, position);
    assert.equal("dispatch" in t, carries, `${position} with a ${role}`);
    assert.equal(t.health.state, "running", position);
  }
  const fix = taskOf([dispatched, received, round, rejected, entry(1, "dispatched", "model sonnet", "1/dispatched/2/0")], "implementer");
  assert.deepEqual([fix.step, "dispatch" in fix], ["fixing", true]);
  const waiting = taskOf([dispatched, received, round], "reviewer", { position: "exhausted-unresolved", next: "ask-user" });
  assert.deepEqual([waiting.step, "dispatch" in waiting], ["needs-user", false]);
});

test("a driven dispatch's session forms, which name the ceiling, read as their interactive labels", slowTier(), () => {
  assert.equal(routingLabel("model session:claude-opus-5-5 (rung 3)"), "session");
  assert.equal(routingLabel("model session:claude-opus-5-5 (auto)"), "session");
  assert.equal(routingLabel("model session:claude-opus-5-5 (review, class step 1)"), "session");
  assert.equal(routingLabel("model fast:claude-sonnet-5-5 (rung 1)"), "fast");
  assert.equal(routingLabel("model session:claude-opus-5-5 (escalated, unreachable and unranked)"), null);
});

test("a reset re-dispatch, whose outcome opens with the reset, keeps its routing label and any capped or approved note", slowTier(), () => {
  const reset = (n, audit) => `${RESET_OUTCOME} ${n} of ${RESET_CAP}: ${audit}`;
  assert.equal(routingLabel(reset(1, "model session:claude-opus-5-5 (auto)")), "session");
  assert.equal(routingLabel(reset(2, "model fast:claude-sonnet-5-5 (rung 1, capped: opus not approved)")), "capped opus");
  assert.equal(routingLabel(reset(1, "model escalated:claude-opus-5-5 (approved escalation)")), "approved");
  assert.equal(routingLabel(`${RESET_OUTCOME} 1 of ${RESET_CAP}`), null, "the report line's reset carries no routing");
});

test("the documented routing vocabulary is exactly the band's producible labels", slowTier(), () => {
  const doc = readFileSync(new URL("../../docs/playbooks/executing-waves/unattended.md", import.meta.url), "utf8");
  const list = doc.match(/the routing outcome that picked the model \(([^)]*)\)/)?.[1] ?? "";
  const documented = [...list.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  assert.deepEqual([...documented].sort(), [...PRODUCIBLE_ROUTING_LABELS].sort());
  assert.equal(PRODUCIBLE_ROUTING_LABELS.length, ROUTING_FORMS.length);
  assert.deepEqual(PRODUCIBLE_ROUTING_LABELS, ["capped <family>", "approved", "start <rule>", "session, <why rung 2 was skipped>", "fast",
    "fast, effort <level>", "fast, at its limit", "session", "ceiling", "pinned", "pinned, effort <level>", "pinned, clamped",
    "pool <i>/<len>", "pool <i>/<len>, effort <level>", "pool <i>/<len> + clamped"]);
});

test("every ladder outcome reads as its label; a form with no producer reads as none", slowTier(), () => {
  const S = "claude-sonnet-5-5";
  const O = "claude-opus-5-5";
  for (const [outcome, label] of [
    [`model fast:${S} (rung 1)`, "fast"], [`model fast:${S} (review, class step 0)`, "fast"], [`model fast:${S} (review, class step 1)`, "fast"],
    [`model fast:${S} (rung 2, effort xhigh)`, "fast, effort xhigh"], [`model fast:${S} (rung 3, effort xhigh)`, "fast, effort xhigh"],
    [`model fast:${S} (rung 3, no stronger tier or effort)`, "fast, at its limit"],
    ["model session (rung 3)", "session"], [`model session:${O} (rung 3)`, "session"], ["model session (review, class step 1)", "session"], ["model session (auto)", "session"],
    ["model session (rung 3, rung 2 skipped: effort not reachable)", "session, effort not reachable"],
    [`model session:${O} (rung 3, rung 2 skipped: effort at cap)`, "session, effort at cap"],
    ["model session (rung 3, start rule test-start)", "start test-start"],
    [`model escalated:claude-fable-5-2 (approved escalation)`, "approved"],
    [`model fast:${S} (rung 1, capped: fable not approved)`, "capped fable"],
    ["model session (ceiling: claude-nova-1 unranked)", "ceiling"],
    [`model ${S} (pinned, rung 1)`, "pinned"], [`model ${S} (pinned, review)`, "pinned"], [`model ${S} (pinned, rung 3, no stronger tier or effort)`, "pinned"],
    [`model ${S} (pinned, rung 2, effort xhigh)`, "pinned, effort xhigh"],
    [`model ${S} (pinned, clamped from ${O}, rung 1)`, "pinned, clamped"],
    [`model ${S} (pooled: entry 1/2, rung 1)`, "pool 1/2"], [`model ${O} (pooled: entry 2/2, review)`, "pool 2/2"],
    [`model ${S} (pooled: entry 1/2, rung 2, effort xhigh)`, "pool 1/2, effort xhigh"],
    [`model ${S} (pooled: entry 2/2, clamped from ${O}, rung 3)`, "pool 2/2 + clamped"],
  ]) assert.equal(routingLabel(outcome), label, outcome);
  for (const old of [`model fast:${S} (auto: files=1, deps=none, steps=specified)`, "model session (auto: escalated on files=9)",
    `model escalated:${O} (auto: approved escalation on files=9)`, `model ${S} (pooled: rung 1/2)`])
    assert.equal(routingLabel(old), null, old);
  assert.equal(routingLabel(`${RESET_OUTCOME} 1 of ${RESET_CAP}: model fast:${S} (rung 2, effort xhigh)`), "fast, effort xhigh");
});

test("an approved escalation and a capped one read as their own labels, ahead of the forms they extend", slowTier(), () => {
  assert.equal(routingLabel("model escalated:claude-opus-5-5 (approved escalation)"), "approved");
  assert.equal(routingLabel("model fast:claude-sonnet-5-5 (rung 1, capped: opus not approved)"), "capped opus");
  assert.equal(routingLabel("model session:claude-opus-5-5 (rung 3, capped: fable not approved)"), "capped fable");
  assert.equal(routingLabel("model claude-sonnet-5-5 (pooled: entry 2/2, clamped from claude-opus-5-5, rung 3, capped: opus not approved)"), "capped opus");
  assert.equal(routingLabel("model escalated:claude-opus-5-5 (auto)"), null);
  assert.equal(routingLabel("model session:claude-opus-5-5 (rung 3)"), "session");
});

test("buildProgress carries the run's wait kind, and null for a run that names none", slowTier(), () => {
  const { waitKind: _kind, ...older } = RUN;
  assert.equal(buildProgress({ run: older, plan: null }).waitKind, null, "a run object without the key");
  const waiting = buildProgress({ run: { ...RUN, state: "waiting", waitUntil: "2026-10-25T09:00:00Z",
    waitWhat: "usage limit until its reset (no usage credits reported)", waitKind: WAIT_KIND.usageLimit }, plan: null });
  assert.equal(waiting.waitKind, "usage-limit");
  assert.deepEqual(Object.keys(waiting).slice(0, 8), ["v", "state", "startedAt", "updatedAt", "waitUntil", "waitWhat", "waitKind", "stopDetail"]);
  assert.deepEqual(WAIT_KIND, { usageLimit: "usage-limit", backoff: "backoff" });
  assert.ok(Object.isFrozen(WAIT_KIND));
});

test("buildProgress writes the run's advisor total when there is one, with a plan or without, and no advisor key otherwise", slowTier(), () => {
  const advisor = { alias: "opus", calls: 12, costUsd: 5.77, unmeasured: 1, countUnknown: false };
  const plan = { overview: { waves: 0, tasks: 0, committed: 0, nextWave: null, perWave: [] }, positions: new Map(), entries: new Map() };
  for (const p of [null, plan]) {
    assert.deepEqual(buildProgress({ run: RUN, plan: p, advisor }).advisor, advisor);
    assert.equal("advisor" in buildProgress({ run: RUN, plan: p }), false);
  }
});
