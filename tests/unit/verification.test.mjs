import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { verify, defaultRunCheck, skipRunCheck, VERIFY_TIMEOUT_MS, retirementEligibility } from "../../scripts/verification.mjs";
import platform from "../../workflows/lib/platform.js";
import { readPolicy } from "../../scripts/reinforcement-policy.mjs";

const ev = (culprit, ts, runId) => ({ event: "gate-fail", culprit, ts, runId });
const promo = (o) => ({ verify: "journal-recurrence", aliases: [], lifecycle: null, ...o });

test("r0-r2: a single recurrence at r2 is held back, not escalated; the recurrence floor escalates", () => {
  // The promotion's culprit-id is the <kind>:<slug> form; run-record.mjs only ever writes the
  // bare slug into a journal event's culprit field (never "friction:a"), so the recurrence must
  // be found through that shape or this test is vacuous.
  const P = readPolicy();
  const runs = [ev("other-slug", "2026-08-05T00:00:00Z", "r1")];
  // With no cost/severity signal, one recurrence is now below the culprit bar: the verdict is
  // still recurred, but it no longer routes to escalation (the raised bar).
  const one = verify([promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" })],
    [...runs, ev("a", "2026-08-06T00:00:00Z", "r2")], { now: Date.parse("2026-08-20") });
  assert.equal(one.scoreboard[0].verdict, "recurred");
  assert.deepEqual(one.candidates.escalation, []);
  // culpritRecurrenceBar recurrences clear the floor and escalate. Kept below graduationRuns
  // distinct runs so the floor — not the stuck-too-long net — is what fires here.
  const floorEvents = Array.from({ length: P.culpritRecurrenceBar }, (_, i) =>
    ev("a", `2026-08-${String(i + 6).padStart(2, "0")}T00:00:00Z`, `r${i + 2}`));
  const escalated = verify([promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" })],
    floorEvents, { now: Date.parse("2026-08-20") });
  assert.equal(escalated.scoreboard[0].verdict, "recurred");
  assert.equal(escalated.candidates.escalation[0].culpritId, "friction:a");
});

test("r0-r2: the novel:<slug> form still matches after normalization (do not break it)", () => {
  const runs = [ev(null, "2026-08-05T00:00:00Z", "r1"), ev("novel:foo-bar", "2026-08-06T00:00:00Z", "r2")];
  const out = verify([promo({ culpritId: "novel:foo-bar", rung: "r2", landed: "2026-08-01" })], runs, { now: Date.parse("2026-08-20") });
  assert.equal(out.scoreboard[0].verdict, "recurred");
});

test("r0-r2: runs observed but none attributed is unmeasurable, never held, and never retires", () => {
  const p = [promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" })];
  const runs = Array.from({ length: 11 }, (_, i) => ev(null, `2026-08-${String(i + 2).padStart(2, "0")}T00:00:00Z`, `r${i}`));
  const out = verify(p, runs, { now: Date.parse("2026-08-20") });
  assert.equal(out.scoreboard[0].verdict, "unmeasurable");
  assert.equal(out.scoreboard[0].detail, "11 runs, 0 attributed");
  assert.deepEqual(out.candidates.retirement, []);
});

test("r0-r2: the detail says why — zero runs, or runs with nothing attributed — and is null on a real verdict", () => {
  const p = [promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" })];
  assert.equal(verify(p, [], { now: Date.parse("2026-08-20") }).scoreboard[0].detail, "0 runs");
  const one = verify(p, [ev(null, "2026-08-05T00:00:00Z", "r1")], { now: Date.parse("2026-08-20") });
  assert.equal(one.scoreboard[0].detail, "1 run, 0 attributed");
  const held = verify(p, [ev("a", "2026-07-01T00:00:00Z", "r0"), ev("other-slug", "2026-08-05T00:00:00Z", "r1")], { now: Date.parse("2026-08-20") });
  assert.equal(held.scoreboard[0].verdict, "held");
  assert.equal(held.scoreboard[0].detail, null);
});

test("journal-recurrence: an id the journal has never carried is unobserved, with the reason in detail", () => {
  const p = [promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" })];
  const out = verify(p, [ev("other-slug", "2026-08-05T00:00:00Z", "r1")]);
  assert.equal(out.scoreboard[0].verdict, "unobserved");
  assert.match(out.scoreboard[0].detail, /never journaled/);
  assert.equal(out.scoreboard[0].recurrences, 0);
  assert.equal(out.scoreboard[0].runsObserved, 1);
});

test("journal-recurrence: an id seen before landing, under an alias, or on a ts:null event is held", () => {
  const window = ev("other-slug", "2026-08-05T00:00:00Z", "r1");
  const p = promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" });
  const verdict = (promotion, sighting) => verify([promotion], [sighting, window]).scoreboard[0].verdict;
  assert.equal(verdict(p, ev("a", "2026-07-01T00:00:00Z", "r0")), "held", "seen only before landing");
  assert.equal(verdict(p, ev("novel:a", "2026-07-01T00:00:00Z", "r0")), "held", "seen in its novel: form");
  assert.equal(verdict({ ...p, aliases: ["friction:old-a"] }, ev("old-a", "2026-07-01T00:00:00Z", "r0")), "held", "seen only under an alias");
  assert.equal(verdict(p, ev("a", null, "r0")), "held", "seen only on an event with no date");
});

test("journal-recurrence: the window gate and a post-landing recurrence both outrank the sighting test", () => {
  const p = [promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" })];
  assert.equal(verify(p, [ev("a", "2026-07-01T00:00:00Z", "r0")]).scoreboard[0].verdict, "unmeasurable");
  assert.equal(verify(p, [ev("a", "2026-08-05T00:00:00Z", "r1")]).scoreboard[0].verdict, "recurred");
});

test("journal-reinforcement keeps not-adopted: unobserved is a culprit-path word only", () => {
  const p = [promo({ culpritId: "win:x", rung: "r2", landed: "2026-08-01", verify: "journal-reinforcement" })];
  assert.equal(verify(p, [ev("other-slug", "2026-08-05T00:00:00Z", "r1")]).scoreboard[0].verdict, "not-adopted");
});

test("journal-reinforcement: runs with no attributed event are unmeasurable, never not-adopted", () => {
  const p = [promo({ culpritId: "win:clean-round-one", rung: "r2", landed: "2026-08-01", verify: "journal-reinforcement" })];
  const out = verify(p, [ev(null, "2026-08-10T00:00:00Z", "r1")], { now: Date.parse("2026-08-20") });
  assert.equal(out.scoreboard[0].verdict, "unmeasurable");
  assert.equal(out.scoreboard[0].detail, "1 run, 0 attributed");
});

test("journal-reinforcement: recurrence after landing is held (the practice is followed)", () => {
  const p = [promo({ culpritId: "win:clean-round-one", rung: "r2", landed: "2026-08-01",
    verify: "journal-reinforcement" })];
  const out = verify(p, [ev("clean-round-one", "2026-08-10T00:00:00Z", "r1")],
    { now: Date.parse("2026-08-20") });
  assert.equal(out.scoreboard[0].verdict, "held");
});
test("journal-reinforcement: runs observed but no recurrence is not-adopted", () => {
  const p = [promo({ culpritId: "win:clean-round-one", rung: "r2", landed: "2026-08-01",
    verify: "journal-reinforcement" })];
  const out = verify(p, [ev("friction:other", "2026-08-10T00:00:00Z", "r1")],
    { now: Date.parse("2026-08-20") });
  assert.equal(out.scoreboard[0].verdict, "not-adopted");
});

test("an r3 culprit with no script check never retires, journaled or not", () => {
  const window = ev("other-slug", "2026-08-05T00:00:00Z", "r1");
  for (const verifyValue of [null, "journal-recurrence"]) {
    const p = [promo({ culpritId: "friction:a", rung: "r3", landed: "2026-08-01", verify: verifyValue })];
    const never = verify(p, [window]);
    assert.equal(never.scoreboard[0].verdict, "unobserved");
    assert.deepEqual(never.candidates.retirement, []);
    const seen = verify(p, [ev("a", "2026-07-01T00:00:00Z", "r0"), window]);
    assert.equal(seen.scoreboard[0].verdict, "held");
    assert.deepEqual(seen.candidates.retirement, []);
  }
});

test("a held r3 culprit (green check, --run-checks) IS retired", () => {
  const root = makeTempDir("verif-retire-r3-");
  writeFileSync(join(root, "pass.sh"), "exit 0\n");
  const p = [promo({ culpritId: "friction:c", rung: "r3", verify: "pass.sh", landed: "2026-08-01" })];
  const out = verify(p, [], { root, runCheck: defaultRunCheck });
  assert.equal(out.scoreboard[0].verdict, "held");
  assert.deepEqual(out.candidates.retirement, [
    { culpritId: "friction:c", rung: "r3", reason: "graduated to r3, held" },
  ]);
});

test("retirementEligibility: five-row truth table", () => {
  assert.deepEqual(retirementEligibility({ kind: "win", rung: "r2", consolidated: true, verdict: "held" }),
    { eligible: true, reason: "consolidated win" });
  assert.deepEqual(retirementEligibility({ kind: "win", rung: "r2", consolidated: false, verdict: "held" }),
    { eligible: false, reason: "not consolidated" });
  assert.deepEqual(retirementEligibility({ kind: "culprit", rung: "r3", consolidated: false, verdict: "held", scriptChecked: true }),
    { eligible: true, reason: "graduated to r3, held" });
  assert.deepEqual(retirementEligibility({ kind: "culprit", rung: "r3", consolidated: false, verdict: "held", scriptChecked: false }),
    { eligible: false, reason: "held at r3 on the journal alone, no script check ran" });
  assert.equal(retirementEligibility({ kind: "culprit", rung: "r3", consolidated: false, verdict: "held" }).eligible, false,
    "an absent input never reads as a script check");
  assert.deepEqual(retirementEligibility({ kind: "culprit", rung: "r2", consolidated: false, verdict: "held" }),
    { eligible: false, reason: "held but not graduated to r3 (at r2)" });
});

test("retirementEligibility: a win's eligibility is verdict-independent; a culprit's is not", () => {
  assert.equal(retirementEligibility({ kind: "win", rung: "r2", consolidated: true, verdict: "not-adopted" }).eligible, true);
  assert.equal(retirementEligibility({ kind: "culprit", rung: "r3", consolidated: false, verdict: "broken" }).eligible, false);
});

test("verify(): a consolidated win retires (structural), a held r3 culprit retires (graduated)", () => {
  // A consolidated win at r2 goes through the journal branch; a grounding event makes it read
  // adopted. The r3 culprit's injected green check makes its verdict `held`. `consolidated` is a
  // new promo() field threaded straight into the fixture record and read via isConsolidated.
  const win = promo({ culpritId: "win:x", rung: "r2", verify: "journal-reinforcement",
    consolidated: "2026-09-01", landed: "2026-08-01" });
  const culprit = promo({ culpritId: "friction:c", rung: "r3", verify: "fixture.json", landed: "2026-08-01" });
  const events = [ev("x", "2026-08-10T00:00:00Z", "r1")];
  const out = verify([win, culprit], events, { runCheck: () => ({ status: "ok", detail: null }) });
  assert.deepEqual(out.candidates.retirement, [
    { culpritId: "win:x", rung: "r2", reason: "consolidated win" },
    { culpritId: "friction:c", rung: "r3", reason: "graduated to r3, held" },
  ]);
});

test("r3: runCheck status unrunnable renders unmeasurable, never held", () => {
  const p = [promo({ culpritId: "friction:c", rung: "r3", verify: "tests/fixtures/learn/candidates.json", landed: "2026-08-01" })];
  const skipped = verify(p, [], { now: Date.parse("2026-08-20"), runCheck: () => ({ status: "unrunnable", detail: "unrunnable: check did not execute" }) });
  assert.equal(skipped.scoreboard[0].verdict, "unmeasurable");
  assert.match(skipped.scoreboard[0].detail, /unrunnable/); // the reason is annotated, distinct from a held/broken path
  const passed = verify(p, [], { now: Date.parse("2026-08-20"), runCheck: () => ({ status: "ok", detail: null }) });
  assert.equal(passed.scoreboard[0].verdict, "held");
  assert.equal(passed.scoreboard[0].detail, "tests/fixtures/learn/candidates.json"); // held keeps the bare path
  const broke = verify(p, [], { now: Date.parse("2026-08-20"), runCheck: () => ({ status: "failed", detail: null }) });
  assert.equal(broke.scoreboard[0].verdict, "broken");
});

test("defaultRunCheck runs an existing runnable script/test and uses its exit code (F3)", () => {
  const root = makeTempDir("verif-runcheck-");
  writeFileSync(join(root, "fail.sh"), "exit 3\n");
  writeFileSync(join(root, "pass.sh"), "exit 0\n");
  writeFileSync(join(root, "data.json"), "{}\n");
  assert.deepEqual(defaultRunCheck("fail.sh", { root }), { status: "failed", detail: null });
  assert.deepEqual(defaultRunCheck("pass.sh", { root }), { status: "ok", detail: null });
  assert.deepEqual(defaultRunCheck("data.json", { root }), { status: "unrunnable", detail: "unrunnable: check did not execute" });
});

test("defaultRunCheck reports an existing but non-runnable verify: path as unmeasurable, not held", () => {
  const dir = makeTempDir("verif-");
  writeFileSync(join(dir, "fixture.json"), "{}\n");           // exists, not runnable-as-a-check
  const r = defaultRunCheck("fixture.json", { root: dir });
  assert.deepEqual(r, { status: "unrunnable", detail: "unrunnable: check did not execute" });
});

test("verify() maps a non-runnable r3 verify: path to unmeasurable", () => {
  const promotions = [{ culpritId: "x:y", rung: "r3", verify: "fixture.json", landed: "2026-01-01" }];
  const dir = makeTempDir("verif-");
  writeFileSync(join(dir, "fixture.json"), "{}\n");
  const { scoreboard } = verify(promotions, [], { root: dir, runCheck: defaultRunCheck });
  assert.equal(scoreboard[0].verdict, "unmeasurable");
});

test("F1: verify() executes nothing by default — a hostile verify: line has no side effect", () => {
  const root = makeTempDir("verif-f1-");
  const promotions = [{
    culpritId: "friction:hostile", rung: "r3", verify: `touch ${platform.toPosixPath(join(root, "pwned"))}`,
    landed: "2026-01-01", aliases: [], lifecycle: null,
  }];
  const { scoreboard } = verify(promotions, [], { root });
  assert.equal(existsSync(join(root, "pwned")), false, "the default runCheck must not execute anything");
  assert.equal(scoreboard[0].verdict, "unmeasurable");
  assert.match(scoreboard[0].detail, /not run: pass --run-checks/);
});

test("F1: passing defaultRunCheck explicitly opts back into execution", () => {
  const root = makeTempDir("verif-f1-optin-");
  const promotions = [{
    culpritId: "friction:hostile", rung: "r3", verify: `touch ${platform.toPosixPath(join(root, "pwned"))}`,
    landed: "2026-01-01", aliases: [], lifecycle: null,
  }];
  const { scoreboard } = verify(promotions, [], { root, runCheck: defaultRunCheck });
  assert.equal(existsSync(join(root, "pwned")), true, "--run-checks must actually run the check");
  assert.equal(scoreboard[0].verdict, "held");
});

test("skipRunCheck reports skipped and names the flag", () => {
  assert.deepEqual(skipRunCheck(), { status: "skipped", detail: "not run: pass --run-checks" });
});

test("F48: a check that outlives its timeout is errored, not unmeasurable and not broken", () => {
  const root = makeTempDir("verif-timeout-");
  const r = defaultRunCheck("sleep 30", { root, timeoutMs: 250 });
  assert.equal(r.status, "errored");
  assert.match(r.detail, /errored:/);
});

test("F48: a check that floods stdout past maxBuffer is errored, not unmeasurable", () => {
  const root = makeTempDir("verif-enobuf-");
  const r = defaultRunCheck("yes hello", { root, timeoutMs: 5000, maxBuffer: 64 });
  assert.equal(r.status, "errored");
  assert.match(r.detail, /errored:/);
});

test("F48: verify() maps an errored check to the errored verdict, distinct from unmeasurable", () => {
  const promotions = [{
    culpritId: "friction:slow", rung: "r3", verify: "sleep 30",
    landed: "2026-01-01", aliases: [], lifecycle: null,
  }];
  const { scoreboard } = verify(promotions, [], {
    root: makeTempDir("verif-errored-"), runCheck: defaultRunCheck, timeoutMs: 250,
  });
  assert.equal(scoreboard[0].verdict, "errored");
  assert.match(scoreboard[0].detail, /\(errored: /);
});

test("defaultRunCheck bounds are exported so callers cannot spawn unbounded", () => {
  assert.equal(typeof VERIFY_TIMEOUT_MS, "number");
  assert.ok(VERIFY_TIMEOUT_MS > 0 && VERIFY_TIMEOUT_MS <= 120_000);
});

// F4: doctor.mjs:1455,1457 emits derived review-reject / first-round-accept events with ts: null.
// The old filter compared raw strings, and "null" > "2026-08-15" is true, so every such event fell
// inside every promotion's window, inflating runsObserved. Derived events carry no culprit, so
// recurrences stayed 0 — which is exactly the combination that renders `held`.
test("F4: a promotion whose only events carry ts:null is unmeasurable, never held", () => {
  const promotions = [{
    culpritId: "friction:x", rung: "r2", landed: "2026-08-15", aliases: [], lifecycle: null,
  }];
  const events = [
    { runId: "a".repeat(16), event: "review-reject", culprit: null, ts: null },
    { runId: "b".repeat(16), event: "first-round-accept", culprit: null, ts: null },
  ];
  const { scoreboard } = verify(promotions, events, { now: Date.parse("2026-08-20") });
  assert.equal(scoreboard[0].runsObserved, 0, "an event with no timestamp is outside every window");
  assert.equal(scoreboard[0].verdict, "unmeasurable");
  assert.notEqual(scoreboard[0].verdict, "held");
});

test("F4: a real timestamp after the landed date is still counted", () => {
  const promotions = [{
    culpritId: "friction:x", rung: "r2", landed: "2026-08-15", aliases: [], lifecycle: null,
  }];
  const events = [{ runId: "d".repeat(16), event: "gate-fail", culprit: "x", ts: "2026-08-16T09:00:00.000Z" }];
  const { scoreboard } = verify(promotions, events, { now: Date.parse("2026-08-20") });
  assert.equal(scoreboard[0].runsObserved, 1);
  assert.equal(scoreboard[0].verdict, "recurred");
});

test("verify returns the scoreboard, the unscored records and the candidates, and takes its options third", () => {
  const out = verify([], [], { root: process.cwd() });
  assert.deepEqual(Object.keys(out).sort(), ["candidates", "notScored", "scoreboard"]);
  let asked = 0;
  verify([promo({ culpritId: "friction:a", rung: "r3", landed: "2026-08-01", verify: "tests/unit/x.test.mjs" })], [],
    { runCheck: () => { asked += 1; return { status: "ok" }; } });
  assert.equal(asked, 1, "the options reached the third argument");
});

test("references/reinforcement-policy.md explains every verdict the engine gives, and no other", () => {
  const code = readFileSync(new URL("../../scripts/verification.mjs", import.meta.url), "utf8");
  const statuses = code.match(/const VERDICT_BY_STATUS = \{([^}]*)\}/)[1];
  const scored = code.match(/const verdict = windowGap([\s\S]*?);/)[1];
  const given = [...`${statuses} ${scored}`.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
  const policy = readFileSync(new URL("../../references/reinforcement-policy.md", import.meta.url), "utf8");
  const explained = policy.split("\n## Verdicts\n")[1]?.split("\n## ")[0].match(/(?<=^- `)[a-z-]+(?=`)/gm) ?? [];
  assert.deepEqual(explained.sort(), [...new Set(given)].sort());
});

const closing = (o) => ({ lifecycle: "retirement", rung: "r2", landed: "2026-08-01", at: "2026-08-20", aliases: [], ...o });
const green = { runCheck: () => ({ status: "ok", detail: null }) };
const recurring = (n, from = 10) => Array.from({ length: n }, (_, i) => ev("a", `2026-09-${from + i}T00:00:00Z`, `r${i}`));

test("a later r3 record replaces the r2 one: no escalation, and the output says what replaced it", () => {
  const r2 = promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" });
  const r3 = promo({ culpritId: "a", rung: "r3", landed: "2026-09-05", verify: "x.test.mjs" });
  const events = recurring(readPolicy().culpritRecurrenceBar);
  assert.equal(verify([r2], events).candidates.escalation.length, 1, "alone, the r2 record escalates");
  for (const records of [[r2, r3], [r3, r2]]) {
    const out = verify(records, events);
    assert.deepEqual(out.candidates.escalation, []);
    assert.deepEqual(out.scoreboard.map((r) => [r.culpritId, r.rung]), [["a", "r3"]]);
    assert.deepEqual(out.notScored, [
      { culpritId: "friction:a", rung: "r2", landed: "2026-08-01", reason: "replaced by the r3 record landed 2026-09-05" },
    ]);
  }
});

test("of several records on one rung the newest is scored, and an alias joins them", () => {
  const older = promo({ culpritId: "novel:old-name", rung: "r2", landed: "2026-08-01" });
  const newer = promo({ culpritId: "friction:a", aliases: ["old-name"], rung: "r2", landed: "2026-09-01" });
  const out = verify([older, newer], recurring(1));
  assert.deepEqual(out.scoreboard.map((r) => r.culpritId), ["friction:a"]);
  assert.equal(out.notScored[0].reason, "replaced by the r2 record landed 2026-09-01");
});

test("a retired or reverted record is not scored, and a record landed after that is", () => {
  const record = promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" });
  const events = recurring(readPolicy().culpritRecurrenceBar);
  for (const [lifecycle, word] of [["retirement", "retired"], ["revert", "reverted"]]) {
    const out = verify([record, closing({ culpritId: "a", lifecycle })], events);
    assert.deepEqual([out.scoreboard, out.candidates.escalation], [[], []]);
    assert.deepEqual(out.notScored, [{ culpritId: "friction:a", rung: "r2", landed: "2026-08-01", reason: `${word} 2026-08-20` }]);
  }
  const again = promo({ culpritId: "friction:a", rung: "r1", landed: "2026-08-20" });
  const out = verify([record, closing({ culpritId: "friction:a" }), again], events);
  assert.deepEqual(out.scoreboard.map((r) => r.landed ?? r.rung), ["r1"], "a record landed on the retirement's day starts over");
  assert.equal(out.candidates.escalation.length, 1);
});

test("a retirement closes the lower rungs that landed before it, not only the record it names", () => {
  const out = verify([
    promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" }),
    promo({ culpritId: "friction:a", rung: "r3", landed: "2026-08-10", verify: "x.test.mjs" }),
    closing({ culpritId: "friction:a", rung: "r3", landed: "2026-08-10" }),
  ], recurring(3));
  assert.deepEqual(out.scoreboard, []);
  assert.deepEqual(out.notScored.map((r) => r.reason), ["retired 2026-08-20", "retired 2026-08-20"]);
});

test("an r3 culprit that came back reads recurred and never retires, whether its check passes or did not run", () => {
  const r3 = [promo({ culpritId: "friction:a", rung: "r3", landed: "2026-09-01", verify: "x.test.mjs" })];
  const passes = verify(r3, recurring(3), green);
  assert.deepEqual(passes.scoreboard, [{ culpritId: "friction:a", rung: "r3", verdict: "recurred", runsObserved: 3,
    recurrences: 3, lastRecurrence: "2026-09-12", detail: "x.test.mjs (check passes)" }]);
  assert.deepEqual(passes.candidates, { escalation: [], retirement: [], reinforcement: [] });
  const notRun = verify(r3, recurring(3)).scoreboard[0];
  assert.deepEqual([notRun.verdict, notRun.detail], ["recurred", "x.test.mjs (not run: pass --run-checks)"]);
  const quiet = verify(r3, [ev("a", "2026-08-10T00:00:00Z", "r0")], green);
  assert.deepEqual([quiet.scoreboard[0].verdict, quiet.scoreboard[0].runsObserved, quiet.candidates.retirement.length], ["held", 0, 1]);
});

test("a failing or broken-harness r3 check stays the verdict and carries the recurrences beside it", () => {
  const r3 = [promo({ culpritId: "friction:a", rung: "r3", landed: "2026-09-01", verify: "x.test.mjs" })];
  for (const [status, verdict] of [["failed", "broken"], ["errored", "errored"]]) {
    const row = verify(r3, recurring(2), { runCheck: () => ({ status, detail: null }) }).scoreboard[0];
    assert.deepEqual([row.verdict, row.recurrences, row.lastRecurrence], [verdict, 2, "2026-09-11"]);
  }
});

test("a recurrence count carries the date of the last one, in the row and in the escalation", () => {
  const n = readPolicy().culpritRecurrenceBar;
  const events = recurring(n).reverse();
  const out = verify([promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" })], events);
  const last = `2026-09-${10 + n - 1}`;
  assert.equal(out.scoreboard[0].lastRecurrence, last, "the latest date, whatever the order of the events");
  assert.equal(out.candidates.escalation[0].reason, `recurred ${n}×, last ${last}`);
  const quiet = verify([promo({ culpritId: "friction:a", rung: "r2", landed: "2026-10-01" })], events);
  assert.equal(quiet.scoreboard[0].lastRecurrence, null);
});

test("a consolidated win with two records is proposed for retirement, whichever of them carries the consolidation", () => {
  const win = (o) => promo({ culpritId: "win:x", rung: "r2", verify: "journal-reinforcement", ...o });
  const consolidated = win({ landed: "2026-08-01", consolidated: "2026-08-15" });
  const events = [ev("x", "2026-09-10T00:00:00Z", "r1")];
  for (const later of [win({ landed: "2026-09-01" }), win({ rung: "r3", landed: "2026-09-01" })]) {
    for (const records of [[consolidated, later], [later, consolidated]]) {
      assert.deepEqual(verify(records, events).candidates.retirement,
        [{ culpritId: "win:x", rung: later.rung, reason: "consolidated win" }]);
    }
  }
  const reverted = closing({ culpritId: "win:x", lifecycle: "revert" });
  const out = verify([consolidated, reverted, win({ landed: "2026-09-01" })], events);
  assert.deepEqual(out.candidates.retirement, [], "a closed record's consolidation does not count");
});

test("a culprit that came back under a replaced record's alias reads recurred and never retires", () => {
  const r2 = promo({ culpritId: "friction:a", aliases: ["old-name"], rung: "r2", landed: "2026-08-01" });
  const r3 = promo({ culpritId: "a", rung: "r3", landed: "2026-09-05", verify: "x.test.mjs" });
  const out = verify([r2, r3], [ev("old-name", "2026-09-10T00:00:00Z", "r1")], green);
  assert.deepEqual(out.scoreboard.map((r) => [r.rung, r.verdict, r.recurrences]), [["r3", "recurred", 1]]);
  assert.deepEqual(out.candidates.retirement, []);
});

test("a retirement closes every record of the culprit, also one that only an alias joins to it", () => {
  const older = promo({ culpritId: "friction:old-name", rung: "r2", landed: "2026-08-01" });
  const newer = promo({ culpritId: "friction:a", aliases: ["old-name"], rung: "r2", landed: "2026-08-10" });
  const out = verify([older, newer, closing({ culpritId: "friction:a", landed: "2026-08-10" })],
    recurring(readPolicy().culpritRecurrenceBar));
  assert.deepEqual([out.scoreboard, out.candidates.escalation], [[], []]);
  assert.deepEqual(out.notScored.map((r) => [r.culpritId, r.reason]),
    [["friction:old-name", "retired 2026-08-20"], ["friction:a", "retired 2026-08-20"]]);
});

test("a third record that aliases two ids joins all three into one scored culprit", () => {
  const a = promo({ culpritId: "friction:a", rung: "r3", landed: "2026-09-01", verify: "x.test.mjs" });
  const b = promo({ culpritId: "friction:b", rung: "r3", landed: "2026-09-05", verify: "x.test.mjs" });
  const joining = promo({ culpritId: "friction:c", aliases: ["a", "b"], rung: "r2", landed: "2026-08-01" });
  for (const records of [[a, b, joining], [joining, a, b]]) {
    const out = verify(records, []);
    assert.deepEqual(out.scoreboard.map((r) => r.culpritId), ["friction:b"]);
    assert.deepEqual(out.notScored.map((r) => r.culpritId).sort(), ["friction:a", "friction:c"]);
  }
});

test("a retirement or revert of a lower rung leaves the higher rung scored", () => {
  const r2 = promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" });
  const r3 = promo({ culpritId: "friction:a", rung: "r3", landed: "2026-09-05", verify: "x.test.mjs" });
  const events = [ev("a", "2026-09-20T00:00:00Z", "r1")];
  for (const lifecycle of ["revert", "retirement"]) {
    const out = verify([r2, r3, closing({ culpritId: "friction:a", lifecycle, at: "2026-09-10" })], events);
    assert.deepEqual(out.scoreboard.map((r) => [r.rung, r.verdict]), [["r3", "recurred"]]);
    assert.deepEqual(out.notScored.map((r) => [r.rung, r.reason]), [["r2", "replaced by the r3 record landed 2026-09-05"]]);
  }
  const noRung = verify([r2, r3, closing({ culpritId: "friction:a", rung: null, at: "2026-09-10" })], events);
  assert.deepEqual(noRung.scoreboard, [], "a lifecycle record with no rung closes any rung");
});
