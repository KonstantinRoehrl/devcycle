import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync,readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { isMarkCall, markLines } from "../../src/measure/depth-probe.mjs";
import { field } from "../../src/core/pure/md-field-core.mjs";
import { recordPath } from "../../src/core/run-store.mjs";
import { tableAction } from "../../scripts/stage-boundary.mjs";
import { missedProceedReason } from "../../hooks/lib/missed-proceed.mjs";
import { commitAll, gitInit, sh, writeInto } from "./helpers.mjs";

process.env.DEVCYCLE_RUNS_DIR = makeTempDir("stage-boundary-runs-");
const RUN = "0123456789abcdef";
const ENTERED = "2026-10-16T09:00:00Z";
const script = (name) => join(process.cwd(), "scripts", `${name}.mjs`);

function cycle({ stage = "scoping", tokens = 10_000, run = RUN, rows = [] } = {}) {
  const root = realpathSync(makeTempDir("stage-boundary-root-"));
  mkdirSync(join(root, ".devcycle"));
  const statePath = join(root, ".devcycle/state.md");
  writeFileSync(statePath, ["# devcycle state", `- stage: ${stage}`, `- run: ${run}`, "- scope: none", "- spec: none", "- plan: none",
    "- checklist: none", "- knobs: handoffNotification=both", `- updated: ${ENTERED}`, ...rows, ""].join("\n"));
  const projects = makeTempDir("stage-boundary-projects-");
  mkdirSync(join(projects, "slug"));
  writeFileSync(join(projects, "slug", "s.jsonl"), JSON.stringify({ type: "assistant", message: { id: "a", model: "claude-opus-5", content: [],
    usage: { input_tokens: 1_000, cache_creation_input_tokens: 0, cache_read_input_tokens: tokens, output_tokens: 50 } } }) + "\n");
  const call = (name, args, env = {}) => {
    const { DEVCYCLE_DRIVE_TOKEN, ...rest } = process.env;
    return spawnSync(process.execPath, [script(name), ...args],
      { cwd: root, encoding: "utf8", env: { ...rest, CLAUDE_CODE_SESSION_ID: "s", CLAUDE_DOCTOR_PROJECTS: projects, ...env } });
  };
  return {
    root, call, text: () =>readFileSync(statePath, "utf8"), at: (key) => field(readFileSync(statePath, "utf8"), key),
    write: (text) => writeFileSync(statePath, text),
    boundary: (args, env) => call("stage-boundary", ["--state", ".devcycle/state.md", ...args], env),
    rows: () => {
      try {
        return readFileSync(recordPath(root, RUN), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
      } catch {
        return [];
      }
    },
  };
}
const stages = (c) => c.rows().filter((r) => r.kind === "stage").map((r) => [r.stage, r.outcome]);
const TO_BRAINSTORM = ["--completed", "scoping", "--next", "brainstorm", "--set", "scope=.devcycle/scope.md", "--artifact", ".devcycle/scope.md",
  "--lessons", "1 matched / 3 consulted", "--carry-over", "one open item"];

test("the action comes from the handoff table, qualifiers and all", () => {
  assert.deepEqual([["scoping", "brainstorm"], ["branch-review", "on-device"], ["branch-review", "finish"], ["on-device", "on-device"],
    ["fast-path", "finish"], ["finish", "done"], ["wave", "wave"]].map(([a, b]) => tableAction(a, b)),
  ["Reset rule", "Fresh session", "Reset rule", "Fresh session", "Continue", "Continue", "Reset rule"]);
  assert.equal(tableAction("scoping", "finish"), null);
});

test("a Continue boundary moves the state, records the stage, marks both handoffs and prints the block and the next entry", () => {
  const c = cycle();
  const r = c.boundary(TO_BRAINSTORM);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([c.at("stage"), c.at("scope")], ["brainstorm", ".devcycle/scope.md"]);
  const [row] = c.rows().filter((x) => x.kind === "stage");
  assert.deepEqual([row.stage, row.outcome, row.startedAt, row.endedAt], ["scoping", "complete", ENTERED, c.at("updated")]);
  assert.match(c.at("handoff"), /^pending /);
  assert.deepEqual(markLines(r.stdout).map((l) => [l.state, l.stage]), [["ready", null], ["pending", "brainstorm"]]);
  assert.match(r.stdout, /^entry: superpowers:brainstorming$/m);
  assert.ok(r.stdout.includes("No clear needed: carry on with brainstorm in this session now.\n\n## Handoff\n- Stage completed: scoping\n" +
    "- Artifacts: .devcycle/scope.md\n- Lessons read: 1 matched / 3 consulted\n- Carry-overs: one open item\n- Context depth: 11000 tokens"), r.stdout);
  assert.match(r.stdout, /^- Context action: Continue$/m);
});

test("the ceiling forces a clear: ready only, no pending mark, no entry, the notifications printed", () => {
  const c = cycle({ tokens: 900_000 });
  const r = c.boundary(TO_BRAINSTORM);
  assert.equal(r.status, 0, r.stderr);
  assert.match(c.at("handoff"), /^ready /);
  assert.match(r.stdout, /^notify: push devcycle: scoping done/m);
  assert.match(r.stdout, /^Clear needed: /m);
  assert.match(r.stdout, /^- Context action: Clear \+ \/devcycle:continue$/m);
  assert.doesNotMatch(r.stdout, /^entry: /m);
  assert.equal(c.rows().find((x) => x.kind === "session-end").rule, "ceiling");
});

test("a cycle that ends past the ceiling reads as done, with the clear as advice before new work (#874)", () => {
  for (const [stage, completed] of [["finish", "finish"], ["audit", "audit"], ["done", "receiving-review"]]) {
    const r = cycle({ stage, tokens: 900_000 }).boundary(["--completed", completed, "--next", "done"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^No clear needed: the cycle is done\.\n\nUse \/clear before you start something new\.$/m, completed);
    assert.match(r.stdout, /^- Context depth: 901000 tokens \([^)]*\)$/m, `${completed}: the block still advises a reset`);
    assert.match(r.stdout, /^- Context action: Continue$/m, completed);
    assert.doesNotMatch(r.stdout, /^notify: |\/devcycle:continue/m, completed);
  }
});

test("a short cycle that ends gives no clear advice, and a driven one past the ceiling is told to clear as before", () => {
  const short = cycle({ stage: "finish" }).boundary(["--completed", "finish", "--next", "done"]);
  assert.doesNotMatch(short.stdout, /Use \/clear/);
  const driven = cycle({ stage: "finish", tokens: 900_000 }).boundary(["--completed", "finish", "--next", "done"], { DEVCYCLE_DRIVE_TOKEN: "t" });
  assert.match(driven.stdout, /^- Context action: Clear \+ \/devcycle:continue$/m);
  assert.match(driven.stdout, /^- Context depth: .* — reset: reset \(ceiling rule/m);
  assert.doesNotMatch(driven.stdout, /Use \/clear/);
});

test("a fixed row records the table as the rule, and a skipped stage gets its zero-width row", () => {
  const fixed = cycle({ stage: "branch-review" });
  assert.match(fixed.boundary(["--completed", "branch-review", "--next", "on-device"]).stdout, /^- Context action: Fresh session$/m);
  assert.equal(fixed.rows().find((x) => x.kind === "session-end").rule, "table");
  const skip = cycle({ stage: "branch-review" });
  skip.boundary(["--completed", "branch-review", "--next", "finish", "--skipped", "on-device"]);
  assert.deepEqual(stages(skip), [["branch-review", "complete"], ["on-device", "skipped"]]);
  const skipped = skip.rows().find((x) => x.stage === "on-device");
  assert.equal(skipped.startedAt, skipped.endedAt);
});

test("wave, mid-wave and planning-group ends keep their stage, record it partial and use their own first field", () => {
  for (const [stage, unit, label] of [
    ["execution", ["--wave", "1/3"], "Wave completed: 1 of 3 (stage: execution)"],
    ["execution", ["--mid-wave", "2/5"], "Session ended mid-wave: 2 of 5 tasks done (stage: execution)"],
    ["planning", ["--planning-group", "1/2"], "Session ended mid-planning: group 1 of 2"],
  ]) {
    const c = cycle({ stage });
    const r = c.boundary(["--completed", stage, "--next", stage, ...unit]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes(`## Handoff\n- ${label}\n`), r.stdout);
    assert.deepEqual([c.at("stage"), stages(c)], [stage, [[stage, "partial"]]]);
    if (unit[0] !== "--wave") assert.match(r.stdout, /^- Context action: Clear \+ /m);
  }
});

test("planning to execution leaves the pending mark to the execution resume; finish to done opens nothing", () => {
  const c = delegatedCycle({ spec: "none", rows: [PLAN_OK] });
  const r = c.boundary([...TO_EXECUTION, "--set", "plan-counts=planned=3 waves=2",
    "--after-artifacts", "planning: strategy=inline drafters=0 est=$1 actual=$2"]);
  assert.match(c.at("handoff"), /^ready /);
  assert.equal(c.at("plan-counts"), "planned=3 waves=2");
  assert.match(r.stdout, /^next: .*commands\/continue\.md § Execution resume/m);
  assert.ok(r.stdout.includes("- Artifacts: none\n- planning: strategy=inline"), r.stdout);
  const done = cycle({ stage: "finish" });
  assert.match(done.boundary(["--completed", "finish", "--next", "done"]).stdout, /No clear needed: the cycle is done\./);
  assert.deepEqual([done.at("stage"), done.at("handoff").split(" ")[0]], ["done", "ready"]);
});

test("the same call again prints the same block and writes nothing", () => {
  const c = cycle();
  const first = c.boundary(TO_BRAINSTORM);
  const [text, rows] = [c.text(), c.rows().length];
  const again = c.boundary(TO_BRAINSTORM);
  assert.deepEqual([again.status, again.stdout, c.text(), c.rows().length], [0, first.stdout, text, rows]);
});

test("a later session that ends at the same point is recorded, not replayed", () => {
  const c = cycle({ stage: "execution", rows: ["- handoff: ready 2026-10-16T08:00:00Z"] });
  const mid = ["--completed", "execution", "--next", "execution", "--mid-wave", "2/5"];
  const driven = (session) => c.boundary(mid, { DEVCYCLE_DRIVE_TOKEN: "t", CLAUDE_CODE_SESSION_ID: session });
  assert.equal(driven("s").status, 0);
  // The stage row is keyed on the second its stage was entered, so the next one needs a later second.
  c.write(c.text().replace(/^- updated: .*$/m, "- updated: 2026-10-16T09:30:00Z"));
  assert.equal(driven("t").status, 0);
  assert.equal(stages(c).length, 2);
});

test("a stop that stays at its stage needs no table row of its own and opens nothing", () => {
  const c = cycle({ stage: "planning" });
  const r = c.boundary(["--completed", "planning", "--next", "planning", "--outcome", "blocked"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([c.at("stage"), stages(c), c.at("handoff").split(" ")[0]], ["planning", [["planning", "blocked"]], "ready"]);
  assert.doesNotMatch(r.stdout, /^entry: /m);
  assert.match(cycle({ stage: "planning" }).boundary(["--completed", "planning", "--next", "planning"]).stderr, /no boundary planning → planning/);
});

// The reset rule alone would answer Continue here, and hooks/proceed-guard.mjs would then push the session on.
test("a stage that stops to wait for the user is never told to carry on", () => {
  const c = cycle({ stage: "planning" });
  const r = c.boundary(["--completed", "planning", "--next", "planning", "--outcome", "blocked"]);
  assert.match(r.stdout, /^Clear needed: /m);
  assert.match(r.stdout, /^- Context action: Clear \+ \/devcycle:continue$/m);
  const sessionEnds = c.rows().filter((x) => x.kind === "session-end");
  assert.deepEqual(sessionEnds.map((x) => [x.action, x.rule]), [["reset", "table"]]);
  assert.equal(missedProceedReason({ stateText: c.text(), sessionEnds }), null);
  const fix = cycle({ stage: "on-device" }).boundary(["--completed", "on-device", "--next", "on-device", "--outcome", "partial"]);
  assert.match(fix.stdout, /^- Context action: Fresh session$/m);
});

test("a cycle that ends at its audit report, or goes back to scoping, has a boundary", () => {
  assert.deepEqual([tableAction("audit", "done"), tableAction("diagnosis", "scoping")], ["Continue", "Reset rule"]);
  for (const [from, to] of [["audit", "done"], ["diagnosis", "scoping"]]) {
    const c = cycle({ stage: from });
    const r = c.boundary(["--completed", from, "--next", to]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([c.at("stage"), stages(c)], [to, [[from, "complete"]]]);
    assert.match(r.stdout, /^- Context action: Continue$/m);
  }
});

test("a reopen is only recommended: receiving a review never moves a finished cycle", () => {
  for (const args of [["--next", "brainstorm"], ["--next", "receiving-review", "--outcome", "blocked"]]) {
    const c = cycle({ stage: "done" });
    const before = c.text();
    const r = c.boundary(["--completed", "receiving-review", ...args]);
    assert.equal(r.status, 1, r.stdout);
    assert.deepEqual([c.text(), c.rows()], [before, []]);
  }
});

test("a failed depth probe asks for a clear, except where the cycle is already over", () => {
  const unreadable = { CLAUDE_CODE_SESSION_ID: "no-such-session" };
  const open = cycle().boundary(TO_BRAINSTORM, unreadable);
  assert.match(open.stdout, /^- Context action: Clear \+ \/devcycle:continue$/m);
  const done = cycle({ stage: "finish" }).boundary(["--completed", "finish", "--next", "done"], unreadable);
  assert.match(done.stdout, /^- Context depth: unknown \(/m);
  assert.match(done.stdout, /^- Context action: Continue$/m);
  assert.match(done.stdout, /^No clear needed: the cycle is done\.$/m);
});

test("receiving a review ends on a cycle that is already done", () => {
  const c = cycle({ stage: "done" });
  const r = c.boundary(["--completed", "receiving-review", "--next", "done"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([c.at("stage"), stages(c)], ["done", [["receiving-review", "complete"]]]);
});

// The real intake, so the test fails if the two scripts stop agreeing on where a round's envelope is.
test("a second review round in the same session is recorded, and a rerun of one round writes nothing", () => {
  const c = cycle({ stage: "done" });
  const paste = join(makeTempDir("stage-boundary-paste-"), "review.md");
  writeFileSync(paste, "Please rename this.\n");
  const intake = () => assert.equal(c.call("pr-review-intake", ["--from-paste", "--paste-file", paste, "--run", RUN]).status, 0);
  const call = (session = "s") => c.boundary(["--completed", "receiving-review", "--next", "done"], { CLAUDE_CODE_SESSION_ID: session });
  intake();
  const first = call();
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual([call().stdout, stages(c).length], [first.stdout, 1]);
  intake();
  const second = call();
  assert.equal(second.status, 0, second.stderr);
  assert.equal(stages(c).length, 2);
  const [text, rows] = [c.text(), c.rows().length];
  assert.deepEqual([call().stdout, call("t").stdout, c.text(), c.rows().length], [second.stdout, second.stdout, text, rows]);
});

// With no intake envelope to go by, only the session tells a new round from a rerun.
test("a later session's review round is recorded, while a rerun in the same session is replayed", () => {
  const c = cycle({ stage: "done" });
  const round = (session) => c.boundary(["--completed", "receiving-review", "--next", "done"], { CLAUDE_CODE_SESSION_ID: session });
  const first = round("s");
  assert.equal(first.status, 0, first.stderr);
  assert.equal(round("s").stdout, first.stdout);
  assert.equal(stages(c).length, 1);
  const later = round("t");
  assert.equal(later.status, 0, later.stderr);
  assert.equal(stages(c).length, 2);
  assert.notEqual(later.stdout, first.stdout);
});

test("a failed step is named with what stands, and the rerun finishes the boundary once", () => {
  const c = cycle();
  const blocked = join(makeTempDir("stage-boundary-blocked-"), "file");
  writeFileSync(blocked, "");
  const r = c.boundary(TO_BRAINSTORM, { DEVCYCLE_RUNS_DIR: blocked });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^stage-boundary: failed: stage-row — /m);
  assert.match(r.stderr, /^stage-boundary: done before it: none$/m);
  assert.equal(c.at("stage"), "scoping");
  assert.equal(c.boundary(TO_BRAINSTORM).status, 0);
  assert.deepEqual(stages(c), [["scoping", "complete"]]);
});

test("nothing is written when the call does not fit the cycle", () => {
  for (const [opts, args, why] of [
    [{}, ["--completed", "planning", "--next", "execution"], /at stage: scoping, not planning/],
    [{}, ["--completed", "scoping", "--next", "finish"], /no boundary scoping → finish.*passes --next scoping --outcome blocked/],
    [{}, [...TO_BRAINSTORM, "--set", "knobs=x"], /--set takes one of/],
    [{ stage: "brainstorm", rows: ["- spec: docs/s.md"] }, ["--completed", "brainstorm", "--next", "planning", "--set", "spec=docs/s.md"], /planning needs an approved spec/],
  ]) {
    const c = cycle(opts);
    const before = c.text();
    const r = c.boundary(args);
    assert.equal(r.status, 1);
    assert.match(r.stderr, why);
    assert.deepEqual([c.text(), c.rows()], [before, []]);
  }
});

test("a driven session records the boundary, leaves the handoff row alone and is told to clear", () => {
  const c = cycle({ stage: "execution", rows: ["- handoff: ready 2026-10-16T08:00:00Z"] });
  const r = c.boundary(["--completed", "execution", "--next", "branch-review"], { DEVCYCLE_DRIVE_TOKEN: "t" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([c.at("stage"), c.at("handoff")], ["branch-review", "ready 2026-10-16T08:00:00Z"]);
  assert.match(r.stdout, /^- Context action: Clear \+ \/devcycle:continue$/m);
  assert.doesNotMatch(r.stdout, /^entry: /m);
});

// #811: what the separate calls left behind, and how many there were.
test("one call leaves what the six separate calls left", () => {
  const old = cycle();
  const state = ["--state", ".devcycle/state.md"];
  const at = "2026-10-16T10:00:00Z";
  const calls = [
    () => old.write(old.text().replace("- stage: scoping", "- stage: brainstorm").replace("- scope: none", "- scope: .devcycle/scope.md").replace(ENTERED, at)),
    () => old.call("run-record", ["append", "--run", RUN, "--kind", "stage", "--stage", "scoping", "--outcome", "complete", "--startedAt", ENTERED, "--endedAt", at]),
    () => old.call("depth-probe", ["--stage", "brainstorm"]),
    () => old.call("handoff-mark", [...state, "--ready", "--action", "continue", "--completed", "scoping"]),
    () => old.call("handoff-mark", [...state, "--pending"]),
    () => old.call("stage-entry", ["brainstorm"]),
  ];
  for (const step of calls) assert.ok([undefined, 0].includes(step()?.status));
  const folded = cycle();
  folded.boundary(TO_BRAINSTORM);
  const shape = (c) => [c.text().replace(/\d{4}-\d\d-\d\dT[\d:]+Z/g, "<t>"), c.rows().map((r) => [r.kind, r.stage, r.outcome ?? r.action, r.rule])];
  assert.deepEqual(shape(folded), shape(old));
  assert.equal(calls.length, 6);
});

test("the boundary call counts as a mark call", () => {
  assert.equal(isMarkCall({ type: "tool_use", name: "Bash", input: { command: 'node "/p/scripts/stage-boundary.mjs" --state x' } }), true);
});

const sha8 = (text) => createHash("sha256").update(text).digest("hex").slice(0, 8);
const DELEGATED = '- delegated: triage, brainstorm — "Judge for yourself, including approval of the spec."';
const WITHDRAWN = "- delegated: withdrawn 2026-12-27T20:00:00Z";
const BY_AGENT = `docs/s.md (spec approved ${sha8("spec\n")} by agent)`;
const PLAN_OK = `- plan-approved: ${sha8("plan\n")}`;
const TO_EXECUTION = ["--completed", "planning", "--next", "execution", "--set", "plan=docs/p.md"];
function delegatedCycle({ stage = "planning", spec = BY_AGENT, rows = [DELEGATED, PLAN_OK] } = {}) {
  const c = cycle({ stage, rows });
  c.write(c.text().replace("- spec: none", `- spec: ${spec}`));
  mkdirSync(join(c.root, "docs"));
  writeFileSync(join(c.root, "docs/s.md"), "spec\n");
  writeFileSync(join(c.root, "docs/p.md"), "plan\n");
  return c;
}

test("a boundary keeps a delegated cycle's own rows and lets it into planning on the agent's approval (#722)", () => {
  const c = delegatedCycle({ stage: "brainstorm", rows: [DELEGATED] });
  const r = c.boundary(["--completed", "brainstorm", "--next", "planning"]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(c.text().split("\n").includes(DELEGATED), c.text());
  const approved = delegatedCycle();
  const e = approved.boundary(TO_EXECUTION);
  assert.equal(e.status, 0, e.stderr);
  assert.ok(approved.text().split("\n").includes(PLAN_OK), approved.text());
});

test("no cycle reaches execution without the user's plan approval, nor a delegated one without a current spec approval (#722, #833)", () => {
  for (const [opts, why] of [
    [{ rows: [] }, /approval needed: the user has not approved the plan/],
    [{ rows: ["- plan-approved: 00000000"] }, /the plan changed since/],
    [{ rows: [DELEGATED] }, /the user has not approved the plan/],
    [{ rows: [DELEGATED, "- plan-approved: 00000000"] }, /the plan changed since/],
    [{ spec: "docs/s.md (spec approved 00000000 by agent)" }, /the spec has no current approval/],
    [{ rows: [WITHDRAWN, PLAN_OK] }, /the spec has no current approval/],
  ]) {
    const c = delegatedCycle(opts);
    const before = c.text();
    const r = c.boundary(TO_EXECUTION);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, why);
    assert.equal(c.text(), before);
  }
  assert.equal(delegatedCycle({ spec: "docs/s.md", rows: [PLAN_OK] }).boundary(TO_EXECUTION).status, 0, "a cycle that is not delegated needs no spec approval here");
});

test("leaving a delegated brainstorm unapproved names the agent's call, not the user's (#722)", () => {
  const r = delegatedCycle({ stage: "brainstorm", spec: "docs/s.md", rows: [DELEGATED] }).boundary(["--completed", "brainstorm", "--next", "planning"]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /planning needs an approved spec.*approve --delegated/);
});

test("a delegated brainstorm that wrote no spec does not cross into planning (#722)", () => {
  const c = delegatedCycle({ stage: "brainstorm", spec: "none", rows: [DELEGATED] });
  const before = c.text();
  const r = c.boundary(["--completed", "brainstorm", "--next", "planning"]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /spec: row names none.*approve --delegated/);
  assert.equal(c.text(), before);
});

test("planning to execution asks for a clear under walk=session, and goes on without it", () => {
  const action = (row) => {
    const c = cycle({ stage: "planning", rows: [`- drive: manual chosen=${ENTERED} via=answer${row}`] });
    const r = c.boundary(["--completed", "planning", "--next", "execution"]);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.match(/^- Context action: (.*)$/m)[1];
  };
  assert.equal(action(""), "Continue");
  assert.equal(action(" walk=session"), "Clear + /devcycle:continue");
});

// A walk=session cycle with its one task committed, ready for fast-path.mjs's review and close; `tests` is
// the package's test script, the same on the base and on HEAD.
function inSession(tests = "process.exit(0);\n") {
  const c = cycle({ stage: "execution", rows: [`- drive: manual chosen=${ENTERED} via=answer walk=session`] });
  gitInit(c.root);
  writeInto(c.root, ".gitignore", ".devcycle/\n");
  writeInto(c.root, "package.json", "{}");
  writeInto(c.root, "ok.mjs", "process.exit(0);\n");
  writeInto(c.root, "pkg.mjs", tests);
  writeInto(c.root, "docs/plan.md", ["# Plan", "", "**Verification gate:** `node ok.mjs`", "**Package tests:** `.`: `node pkg.mjs`", "",
    "### Task 1: a", "", "**Files:**", "- Modify: a.txt", "", "## Dispatch Map", "", "- Wave 1: Task 1", ""].join("\n"));
  commitAll(c.root, "chore: base");
  const base = sh("git", ["rev-parse", "HEAD"], { cwd: c.root }).trim();
  sh("git", ["switch", "-qc", "feat/x"], { cwd: c.root });
  writeInto(c.root, "a.txt", "changed\n");
  commitAll(c.root, "feat: x");
  writeInto(c.root, ".devcycle/ledger.md", `Plan: \`docs/plan.md\`\n\n- [${ENTERED}] task=1 event=committed outcome=green gate passed ref=abc1234\n`);
  writeInto(c.root, ".devcycle/evidence/base-gate.txt", "# devcycle-cmd: node ok.mjs\nran\n# exit 0\n");
  c.write(c.text().replace("- plan: none", `- plan: docs/plan.md\n- branch: feat/x (cut from main at ${base})`));
  return c;
}

const TO_REVIEW = ["--completed", "execution", "--next", "branch-review"];
const EXIT_REVIEW = ["review", "--lens-review", "--class", "convention"];
const EXIT_CLOSE = ["close", "--status", "resolved", "--rounds", "1", "--lens-review"];
const CLOSE_OVER = ["close", "--status", "exhausted-with-residue", "--residue", "1", "--carried-to", "branch-review", "--rounds", "1", "--lens-review"];

function refused(c, why) {
  const before = [c.text(), c.rows()];
  const r = c.boundary(TO_REVIEW);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, why);
  assert.deepEqual([c.text(), c.rows()], before);
}

const passes = (c, args) => {
  const r = c.call("fast-path", args);
  assert.equal(r.status, 0, r.stderr);
};

test("under walk=session execution is left only behind a closed exit check of HEAD", () => {
  const c = inSession();
  refused(c, /no exit check of HEAD.*fast-path\.mjs" review --lens-review --class convention/);
  passes(c, EXIT_REVIEW);
  refused(c, /not closed.*fast-path\.mjs" close --status resolved --rounds 1 --lens-review/);
  passes(c, EXIT_CLOSE);
  writeInto(c.root, "a.txt", "later\n");
  commitAll(c.root, "feat: later");
  refused(c, /no exit check of HEAD/);
  passes(c, EXIT_REVIEW);
  refused(c, /not closed/);
  passes(c, EXIT_CLOSE);
  const r = c.boundary(TO_REVIEW);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(c.at("stage"), "branch-review");
});

test("a red the base shares lets execution go only once it is closed over, whatever an earlier close left", () => {
  const c = inSession("process.exit(1);\n");
  writeInto(c.root, ".devcycle/findings/fast-path-status.md", "status: resolved rounds: 1/2 residue: none carried-to: none\n");
  assert.equal(c.call("fast-path", EXIT_REVIEW).status, 3);
  refused(c, /not closed.*close --status exhausted-with-residue --residue 1 --carried-to branch-review/);
  passes(c, CLOSE_OVER);
  writeInto(c.root, "a.txt", "later\n");
  commitAll(c.root, "feat: later");
  assert.equal(c.call("fast-path", EXIT_REVIEW).status, 3);
  refused(c, /not closed.*close --status exhausted-with-residue/);
  passes(c, CLOSE_OVER);
  assert.equal(c.boundary(TO_REVIEW).status, 0);
});

test("the exit check gates no other boundary and no other cycle", () => {
  const wave = inSession().boundary(["--completed", "execution", "--next", "execution", "--mid-wave", "0/1"]);
  assert.equal(wave.status, 0, wave.stderr);
  const dispatched = cycle({ stage: "execution", rows: [`- drive: manual chosen=${ENTERED} via=answer`] }).boundary(TO_REVIEW);
  assert.equal(dispatched.status, 0, dispatched.stderr);
});

test("a boundary records what the stage's reviews found, once, and a pass it cannot read never stops it (#691)", () => {
  const c = cycle({ stage: "execution", rows: ["- ledger: .devcycle/ledger.md"] });
  const verdictLine = (task) => `- [2026-12-30T10:00:00Z] task=${task} event=review-verdict outcome=accepted ref=.devcycle/findings/${task}-round-1.md key=${task}/review-verdict/1/0\n`;
  mkdirSync(join(c.root, ".devcycle/findings"));
  writeFileSync(join(c.root, ".devcycle/ledger.md"), verdictLine("1") + verdictLine("2"));
  writeFileSync(join(c.root, ".devcycle/findings/1-round-1.md"), "Verdict: accept\n\n1. [low] a finding\n");
  const found = () => c.rows().filter((r) => r.kind === "findings").map((r) => [r.caughtAt, r.task, r.round, r.counts]);
  const wave = c.boundary(["--completed", "execution", "--next", "execution", "--wave", "1/2"]);
  assert.equal(wave.status, 0, wave.stderr);
  assert.match(wave.stdout, /^findings not recorded: task 2 round 1: no \.devcycle\/findings\/2-round-1\.md$/m);
  assert.deepEqual(found(), [["task-review", "1", 1, { "low-unverified": 1 }], ["task-review", "2", 1, null]]);
  writeFileSync(join(c.root, ".devcycle/findings/2-round-1.md"), "Verdict: accept\n\nNo findings.\n");
  const end = c.boundary(["--completed", "execution", "--next", "branch-review"]);
  assert.equal(end.status, 0, end.stderr);
  assert.doesNotMatch(end.stdout, /findings not recorded/);
  assert.deepEqual(found(), [["task-review", "1", 1, { "low-unverified": 1 }], ["task-review", "2", 1, null], ["task-review", "2", 1, {}]]);
});
