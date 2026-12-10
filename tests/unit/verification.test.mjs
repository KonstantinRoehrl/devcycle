import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { verify, defaultRunCheck, skipRunCheck, VERIFY_TIMEOUT_MS, retirementEligibility } from "../../scripts/verification.mjs";
import platform from "../../workflows/lib/platform.js";
import { readPolicy } from "../../scripts/reinforcement-policy.mjs";

const ev = (culprit, ts, runId) => ({ event: "gate-fail", culprit, ts, runId });
const promo = (o) => ({ verify: "journal-recurrence", aliases: [], lifecycle: null, ...o });

test("r0-r2: zero runs after landed is unmeasurable, never held", () => {
  const p = [promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" })];
  const out = verify(p, [], "0.14.0", { now: Date.parse("2026-08-20") });
  assert.equal(out.scoreboard[0].verdict, "unmeasurable");
});

test("r0-r2: a single recurrence at r2 is held back, not escalated; the recurrence floor escalates", () => {
  // The promotion's culprit-id is the <kind>:<slug> form; run-record.mjs only ever writes the
  // bare slug into a journal event's culprit field (never "friction:a"), so the recurrence must
  // be found through that shape or this test is vacuous.
  const P = readPolicy();
  const runs = [ev("other-slug", "2026-08-05T00:00:00Z", "r1")];
  // With no cost/severity signal, one recurrence is now below the culprit bar: the verdict is
  // still recurred, but it no longer routes to escalation (the raised bar).
  const one = verify([promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" })],
    [...runs, ev("a", "2026-08-06T00:00:00Z", "r2")], "0.14.0", { now: Date.parse("2026-08-20") });
  assert.equal(one.scoreboard[0].verdict, "recurred");
  assert.deepEqual(one.candidates.escalation, []);
  // culpritRecurrenceBar recurrences clear the floor and escalate. Kept below graduationRuns
  // distinct runs so the floor — not the stuck-too-long net — is what fires here.
  const floorEvents = Array.from({ length: P.culpritRecurrenceBar }, (_, i) =>
    ev("a", `2026-08-${String(i + 6).padStart(2, "0")}T00:00:00Z`, `r${i + 2}`));
  const escalated = verify([promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" })],
    floorEvents, "0.14.0", { now: Date.parse("2026-08-20") });
  assert.equal(escalated.scoreboard[0].verdict, "recurred");
  assert.equal(escalated.candidates.escalation[0].culpritId, "friction:a");
});

test("r0-r2: the novel:<slug> form still matches after normalization (do not break it)", () => {
  const runs = [ev(null, "2026-08-05T00:00:00Z", "r1"), ev("novel:foo-bar", "2026-08-06T00:00:00Z", "r2")];
  const out = verify([promo({ culpritId: "novel:foo-bar", rung: "r2", landed: "2026-08-01" })], runs, "0.14.0", { now: Date.parse("2026-08-20") });
  assert.equal(out.scoreboard[0].verdict, "recurred");
});

test("r0-r2: runs observed but none attributed is unmeasurable, never held, and never retires", () => {
  const p = [promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" })];
  const runs = Array.from({ length: 11 }, (_, i) => ev(null, `2026-08-${String(i + 2).padStart(2, "0")}T00:00:00Z`, `r${i}`));
  const out = verify(p, runs, "0.14.0", { now: Date.parse("2026-08-20") });
  assert.equal(out.scoreboard[0].verdict, "unmeasurable");
  assert.equal(out.scoreboard[0].detail, "11 runs, 0 attributed");
  assert.deepEqual(out.candidates.retirement, []);
});

test("r0-r2: the detail says why — zero runs, or runs with nothing attributed — and is null on a real verdict", () => {
  const p = [promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" })];
  assert.equal(verify(p, [], "0.14.0", { now: Date.parse("2026-08-20") }).scoreboard[0].detail, "0 runs");
  const one = verify(p, [ev(null, "2026-08-05T00:00:00Z", "r1")], "0.14.0", { now: Date.parse("2026-08-20") });
  assert.equal(one.scoreboard[0].detail, "1 run, 0 attributed");
  const held = verify(p, [ev("a", "2026-07-01T00:00:00Z", "r0"), ev("other-slug", "2026-08-05T00:00:00Z", "r1")], "0.14.0", { now: Date.parse("2026-08-20") });
  assert.equal(held.scoreboard[0].verdict, "held");
  assert.equal(held.scoreboard[0].detail, null);
});

test("journal-recurrence: an id the journal has never carried is unobserved, with the reason in detail", () => {
  const p = [promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" })];
  const out = verify(p, [ev("other-slug", "2026-08-05T00:00:00Z", "r1")], "0.14.0");
  assert.equal(out.scoreboard[0].verdict, "unobserved");
  assert.match(out.scoreboard[0].detail, /never journaled/);
  assert.equal(out.scoreboard[0].recurrences, 0);
  assert.equal(out.scoreboard[0].runsObserved, 1);
});

test("journal-recurrence: an id seen before landing, under an alias, or on a ts:null event is held", () => {
  const window = ev("other-slug", "2026-08-05T00:00:00Z", "r1");
  const p = promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" });
  const verdict = (promotion, sighting) => verify([promotion], [sighting, window], "0.14.0").scoreboard[0].verdict;
  assert.equal(verdict(p, ev("a", "2026-07-01T00:00:00Z", "r0")), "held", "seen only before landing");
  assert.equal(verdict(p, ev("novel:a", "2026-07-01T00:00:00Z", "r0")), "held", "seen in its novel: form");
  assert.equal(verdict({ ...p, aliases: ["friction:old-a"] }, ev("old-a", "2026-07-01T00:00:00Z", "r0")), "held", "seen only under an alias");
  assert.equal(verdict(p, ev("a", null, "r0")), "held", "seen only on an event with no date");
});

test("journal-recurrence: the window gate and a post-landing recurrence both outrank the sighting test", () => {
  const p = [promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" })];
  assert.equal(verify(p, [ev("a", "2026-07-01T00:00:00Z", "r0")], "0.14.0").scoreboard[0].verdict, "unmeasurable");
  assert.equal(verify(p, [ev("a", "2026-08-05T00:00:00Z", "r1")], "0.14.0").scoreboard[0].verdict, "recurred");
});

test("journal-reinforcement keeps not-adopted: unobserved is a culprit-path word only", () => {
  const p = [promo({ culpritId: "win:x", rung: "r2", landed: "2026-08-01", verify: "journal-reinforcement" })];
  assert.equal(verify(p, [ev("other-slug", "2026-08-05T00:00:00Z", "r1")], "0.14.0").scoreboard[0].verdict, "not-adopted");
});

test("journal-reinforcement: runs with no attributed event are unmeasurable, never not-adopted", () => {
  const p = [promo({ culpritId: "win:clean-round-one", rung: "r2", landed: "2026-08-01", verify: "journal-reinforcement" })];
  const out = verify(p, [ev(null, "2026-08-10T00:00:00Z", "r1")], "0.14.0", { now: Date.parse("2026-08-20") });
  assert.equal(out.scoreboard[0].verdict, "unmeasurable");
  assert.equal(out.scoreboard[0].detail, "1 run, 0 attributed");
});

test("journal-reinforcement: recurrence after landing is held (the practice is followed)", () => {
  const p = [promo({ culpritId: "win:clean-round-one", rung: "r2", landed: "2026-08-01",
    verify: "journal-reinforcement" })];
  const out = verify(p, [ev("clean-round-one", "2026-08-10T00:00:00Z", "r1")], "0.14.0",
    { now: Date.parse("2026-08-20") });
  assert.equal(out.scoreboard[0].verdict, "held");
});
test("journal-reinforcement: runs observed but no recurrence is not-adopted", () => {
  const p = [promo({ culpritId: "win:clean-round-one", rung: "r2", landed: "2026-08-01",
    verify: "journal-reinforcement" })];
  const out = verify(p, [ev("friction:other", "2026-08-10T00:00:00Z", "r1")], "0.14.0",
    { now: Date.parse("2026-08-20") });
  assert.equal(out.scoreboard[0].verdict, "not-adopted");
});
test("journal-reinforcement: zero runs is unmeasurable, never not-adopted", () => {
  const p = [promo({ culpritId: "win:clean-round-one", rung: "r2", landed: "2026-08-01",
    verify: "journal-reinforcement" })];
  const out = verify(p, [], "0.14.0", { now: Date.parse("2026-08-20") });
  assert.equal(out.scoreboard[0].verdict, "unmeasurable");
});

test("a held r1/r2 culprit is NOT retired (needs r3)", () => {
  const runs = [ev("a", "2026-07-01T00:00:00Z", "r0"),
    ...Array.from({ length: 11 }, (_, i) => ev("other-slug", `2026-08-${String(i + 2).padStart(2, "0")}T00:00:00Z`, `r${i}`))];
  const out = verify([promo({ culpritId: "friction:a", rung: "r2", landed: "2026-08-01" })], runs, "0.14.0");
  assert.equal(out.scoreboard[0].verdict, "held");
  assert.deepEqual(out.candidates.retirement, []);
});

test("an r3 culprit with no script check never retires, journaled or not", () => {
  const window = ev("other-slug", "2026-08-05T00:00:00Z", "r1");
  for (const verifyValue of [null, "journal-recurrence"]) {
    const p = [promo({ culpritId: "friction:a", rung: "r3", landed: "2026-08-01", verify: verifyValue })];
    const never = verify(p, [window], "0.14.0");
    assert.equal(never.scoreboard[0].verdict, "unobserved");
    assert.deepEqual(never.candidates.retirement, []);
    const seen = verify(p, [ev("a", "2026-07-01T00:00:00Z", "r0"), window], "0.14.0");
    assert.equal(seen.scoreboard[0].verdict, "held");
    assert.deepEqual(seen.candidates.retirement, []);
  }
});

test("a held r3 culprit (green check, --run-checks) IS retired", () => {
  const root = makeTempDir("verif-retire-r3-");
  writeFileSync(join(root, "pass.sh"), "exit 0\n");
  const p = [promo({ culpritId: "friction:c", rung: "r3", verify: "pass.sh", landed: "2026-08-01" })];
  const out = verify(p, [], "0.14.0", { root, runCheck: defaultRunCheck });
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
  const out = verify([win, culprit], events, "0.14.0", { runCheck: () => ({ status: "ok", detail: null }) });
  assert.deepEqual(out.candidates.retirement, [
    { culpritId: "win:x", rung: "r2", reason: "consolidated win" },
    { culpritId: "friction:c", rung: "r3", reason: "graduated to r3, held" },
  ]);
});

test("r3: runCheck status unrunnable renders unmeasurable, never held", () => {
  const p = [promo({ culpritId: "friction:c", rung: "r3", verify: "tests/fixtures/learn/candidates.json", landed: "2026-08-01" })];
  const skipped = verify(p, [], "0.14.0", { now: Date.parse("2026-08-20"), runCheck: () => ({ status: "unrunnable", detail: "unrunnable: check did not execute" }) });
  assert.equal(skipped.scoreboard[0].verdict, "unmeasurable");
  assert.match(skipped.scoreboard[0].detail, /unrunnable/); // the reason is annotated, distinct from a held/broken path
  const passed = verify(p, [], "0.14.0", { now: Date.parse("2026-08-20"), runCheck: () => ({ status: "ok", detail: null }) });
  assert.equal(passed.scoreboard[0].verdict, "held");
  assert.equal(passed.scoreboard[0].detail, "tests/fixtures/learn/candidates.json"); // held keeps the bare path
  const broke = verify(p, [], "0.14.0", { now: Date.parse("2026-08-20"), runCheck: () => ({ status: "failed", detail: null }) });
  assert.equal(broke.scoreboard[0].verdict, "broken");
});

test("resolved-in: recurrence after installed reached resolved-in is recurred; installed below is unmeasurable", () => {
  const vocab = [{ kind: "friction", slug: "flaky-test-retry", "resolved-in": "0.14.0" }];
  const releaseDates = new Map([["0.14.0", "2026-08-05"]]);
  const runs = [ev("flaky-test-retry", "2026-08-10T00:00:00Z", "r1")];
  const below = verify([], runs, "0.13.0", { now: Date.parse("2026-08-20"), vocab, releaseDates });
  assert.equal(below.resolvedIn[0].verdict, "unmeasurable");
  const at = verify([], runs, "0.14.0", { now: Date.parse("2026-08-20"), vocab, releaseDates });
  assert.equal(at.resolvedIn[0].verdict, "recurred");
});

test("resolved-in: a post-release run for a different culprit is held (the previously-dead path)", () => {
  const vocab = [{ kind: "friction", slug: "flaky-test-retry", "resolved-in": "0.14.0" }];
  const releaseDates = new Map([["0.14.0", "2026-08-05"]]);
  const runs = [ev("other-slug", "2026-08-10T00:00:00Z", "r1")];
  const out = verify([], runs, "0.14.0", { now: Date.parse("2026-08-20"), vocab, releaseDates });
  assert.equal(out.resolvedIn[0].verdict, "held");
});

test("resolved-in: a culprit event dated before the release is not counted (date boundary)", () => {
  const vocab = [{ kind: "friction", slug: "flaky-test-retry", "resolved-in": "0.14.0" }];
  const releaseDates = new Map([["0.14.0", "2026-08-05"]]);
  // The bare slug, which is the only shape run-record.mjs writes and the only one this matcher
  // compares against. A <kind>:<slug> culprit here can never match, which left the held assertion
  // below reading "held" whether or not eventsAfter excluded this pre-release event — the very
  // thing it exists to pin. With the matching shape, admitting it makes the verdict "recurred".
  const before = ev("flaky-test-retry", "2026-01-01T00:00:00Z", "r0");
  // The only in-window run journals nothing attributable, so the window cannot say the fix held.
  const unattributed = verify([], [before, ev(null, "2026-08-10T00:00:00Z", "r1")], "0.14.0",
    { now: Date.parse("2026-08-20"), vocab, releaseDates });
  assert.equal(unattributed.resolvedIn[0].verdict, "unmeasurable");
  // Give the same window an attributed event and the boundary is what is under test again: the
  // pre-release recurrence is still not counted, so the verdict is held rather than recurred.
  const attributed = verify([], [before, ev("other-slug", "2026-08-10T00:00:00Z", "r1")], "0.14.0",
    { now: Date.parse("2026-08-20"), vocab, releaseDates });
  assert.equal(attributed.resolvedIn[0].verdict, "held");
});

test("resolved-in: runs observed but none attributed is unmeasurable, never held", () => {
  const vocab = [{ kind: "friction", slug: "flaky-test-retry", "resolved-in": "0.14.0" }];
  const releaseDates = new Map([["0.14.0", "2026-08-05"]]);
  const runs = [ev(null, "2026-08-10T00:00:00Z", "r1"), ev(null, "2026-08-11T00:00:00Z", "r2")];
  const out = verify([], runs, "0.14.0", { now: Date.parse("2026-08-20"), vocab, releaseDates });
  assert.equal(out.resolvedIn[0].verdict, "unmeasurable");
  assert.equal(out.resolvedIn[0].runsObserved, 2);
  assert.equal(out.resolvedIn[0].detail, "2 runs, 0 attributed");
});

test("resolved-in: the detail says which unmeasurable this is, and is null on a real verdict", () => {
  const vocab = [{ kind: "friction", slug: "flaky-test-retry", "resolved-in": "0.14.0" }];
  const releaseDates = new Map([["0.14.0", "2026-08-05"]]);
  const at = (installed, runs, dates = releaseDates) =>
    verify([], runs, installed, { now: Date.parse("2026-08-20"), vocab, releaseDates: dates }).resolvedIn[0];
  assert.equal(at("0.13.0", []).detail, "not reached");
  assert.equal(at("0.14.0", [], new Map()).detail, "no release date");
  assert.equal(at("0.14.0", []).detail, "0 runs");
  assert.equal(at("0.14.0", [ev(null, "2026-08-10T00:00:00Z", "r1")]).detail, "1 run, 0 attributed");
  assert.equal(at("0.14.0", [ev("other-slug", "2026-08-10T00:00:00Z", "r1")]).detail, null);
  assert.equal(at("0.14.0", [ev("flaky-test-retry", "2026-08-10T00:00:00Z", "r1")]).detail, null);
});

test("resolved-in: reached but the resolving version has no CHANGELOG date is unmeasurable, never held", () => {
  const vocab = [{ kind: "friction", slug: "flaky-test-retry", "resolved-in": "0.14.0" }];
  const runs = [ev("friction:other", "2026-08-10T00:00:00Z", "r1")];
  const out = verify([], runs, "0.14.0", { now: Date.parse("2026-08-20"), vocab, releaseDates: new Map() });
  assert.equal(out.resolvedIn[0].verdict, "unmeasurable");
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
  const { scoreboard } = verify(promotions, [], "0.13.1", { root: dir, runCheck: defaultRunCheck });
  assert.equal(scoreboard[0].verdict, "unmeasurable");
});

test("F1: verify() executes nothing by default — a hostile verify: line has no side effect", () => {
  const root = makeTempDir("verif-f1-");
  const promotions = [{
    culpritId: "friction:hostile", rung: "r3", verify: `touch ${platform.toPosixPath(join(root, "pwned"))}`,
    landed: "2026-01-01", aliases: [], lifecycle: null,
  }];
  const { scoreboard } = verify(promotions, [], "0.14.0", { root });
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
  const { scoreboard } = verify(promotions, [], "0.14.0", { root, runCheck: defaultRunCheck });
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
  const { scoreboard } = verify(promotions, [], "0.14.0", {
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
  const { scoreboard } = verify(promotions, events, "0.14.0", { now: Date.parse("2026-08-20") });
  assert.equal(scoreboard[0].runsObserved, 0, "an event with no timestamp is outside every window");
  assert.equal(scoreboard[0].verdict, "unmeasurable");
  assert.notEqual(scoreboard[0].verdict, "held");
});

test("F4: the resolved-in window applies the same ts guard", () => {
  const vocab = [{ kind: "friction", slug: "flaky-test-retry", "resolved-in": "0.14.0" }];
  const releaseDates = new Map([["0.14.0", "2026-08-05"]]);
  const events = [{ runId: "c".repeat(16), event: "review-reject", culprit: null, ts: null }];
  const out = verify([], events, "0.14.0", { now: Date.parse("2026-08-20"), vocab, releaseDates });
  assert.equal(out.resolvedIn[0].runsObserved, 0);
  assert.equal(out.resolvedIn[0].verdict, "unmeasurable");
});

test("F4: a real timestamp after the landed date is still counted", () => {
  const promotions = [{
    culpritId: "friction:x", rung: "r2", landed: "2026-08-15", aliases: [], lifecycle: null,
  }];
  const events = [{ runId: "d".repeat(16), event: "gate-fail", culprit: "x", ts: "2026-08-16T09:00:00.000Z" }];
  const { scoreboard } = verify(promotions, events, "0.14.0", { now: Date.parse("2026-08-20") });
  assert.equal(scoreboard[0].runsObserved, 1);
  assert.equal(scoreboard[0].verdict, "recurred");
});

// F5: run-record.mjs:20-34 accepts a culprit only as a bare culprits.json slug or novel:<slug>.
// The engine built `${kind}:${slug}`, a shape the journal never stores, so the comparison could
// never match and every resolved-in culprit read held or unmeasurable regardless of reality.
test("F5: a journal event carrying a bare culprit slug produces recurred", () => {
  const vocab = [{ kind: "friction", slug: "flaky-test-retry", "resolved-in": "0.14.0" }];
  const releaseDates = new Map([["0.14.0", "2026-08-05"]]);
  const events = [{ runId: "e".repeat(16), event: "gate-fail", culprit: "flaky-test-retry", ts: "2026-08-10T00:00:00Z" }];
  const out = verify([], events, "0.14.0", { now: Date.parse("2026-08-20"), vocab, releaseDates });
  assert.equal(out.resolvedIn[0].verdict, "recurred");
  assert.equal(out.resolvedIn[0].culpritId, "flaky-test-retry", "the id is rendered as the bare slug");
});

test("F5: the novel:<slug> form matches the same vocabulary entry", () => {
  const vocab = [{ kind: "friction", slug: "flaky-test-retry", "resolved-in": "0.14.0" }];
  const releaseDates = new Map([["0.14.0", "2026-08-05"]]);
  const events = [{ runId: "f".repeat(16), event: "gate-fail", culprit: "novel:flaky-test-retry", ts: "2026-08-10T00:00:00Z" }];
  const out = verify([], events, "0.14.0", { now: Date.parse("2026-08-20"), vocab, releaseDates });
  assert.equal(out.resolvedIn[0].verdict, "recurred");
});

test("F5: an unrelated bare slug does not match", () => {
  const vocab = [{ kind: "friction", slug: "flaky-test-retry", "resolved-in": "0.14.0" }];
  const releaseDates = new Map([["0.14.0", "2026-08-05"]]);
  const events = [{ runId: "g".repeat(16), event: "gate-fail", culprit: "other-slug", ts: "2026-08-10T00:00:00Z" }];
  const out = verify([], events, "0.14.0", { now: Date.parse("2026-08-20"), vocab, releaseDates });
  assert.equal(out.resolvedIn[0].verdict, "held");
});
