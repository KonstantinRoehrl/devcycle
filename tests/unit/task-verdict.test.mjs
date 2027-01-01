import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { parseLedgerLine } from "../../src/core/ledger.mjs";
import { taskPosition } from "../../src/execute/wave-setup.mjs";
import { makeRepo, sh, writeInto } from "./helpers.mjs";
import { EARLY_RUN_FILE, cancelEarlyProof, startEarlyProof } from "../../src/execute/early-proof.mjs";
import { pathToFileURL } from "node:url";
import { callTaskScript } from "./task-script-harness.mjs";

const RUN = "0123456789abcdef";
const PREAMBLE = "Plan: `docs/plan.md`\nBranch: `feat/x` (cut from `dev` at `abc1234`)\nProfile: `standard` (evidence tail 20 lines)\n";
const ACCEPT = "Verdict: accept\n\n1. [low] a naming nit\n";
const REJECT = "Verdict: needs-changes\nCulprit: novel:missing-edge-case\n\n1. [high] the empty ledger is not handled\n2. [critical] a line is lost under concurrency\n3. [medium] a comment restates the code\n";

const reviewRoundLine = (round, retry) =>
  `- [2026-10-08T10:00:00Z] task=5 event=review-round outcome=round ${round} ref=.devcycle/briefs/5-reviewer-round-${round}.md key=5/review-round/${round}/${retry}\n`;

function fixture(round = 1) {
  const repo = makeRepo();
  writeInto(repo, ".devcycle/ledger.md", PREAMBLE + reviewRoundLine(round, 0));
  return { repo, runsDir: makeTempDir("task-verdict-runs-") };
}
const ledgerPath = ({ repo }) => join(repo, ".devcycle/ledger.md");

function verdict({ repo, runsDir }, round = 1, extra = [], { launch = false } = {}) {
  const env = { ...process.env, DEVCYCLE_RUNS_DIR: runsDir, CLAUDE_DOCTOR_PROJECTS: makeTempDir("task-verdict-projects-") };
  delete env.CLAUDE_CODE_SESSION_ID;
  const r = callTaskScript("task-verdict", ["--run", RUN, "--task", "5", "--round", String(round),
    "--findings", `.devcycle/findings/5-round-${round}.md`, "--evidence-class", "red-green", ...extra],
  { cwd: repo, env, launch });
  assert.notEqual(r.stdout, "", `no JSON object on stdout — stderr: ${r.stderr}`);
  return { status: r.status, out: JSON.parse(r.stdout), stderr: r.stderr };
}
const ledgerTail = (f) => readFileSync(ledgerPath(f), "utf8").trim().split("\n").at(-1);
const rows = ({ runsDir }) => {
  const [slug] = readdirSync(runsDir);
  return slug ? readFileSync(join(runsDir, slug, `${RUN}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
};

test("an accept verdict: review-verdict accepted and a passing verdict row with its blocking count", () => {
  const f = fixture();
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", ACCEPT);
  const r = verdict(f, 1, [], { launch: true });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.out.action, r.out.verdict, r.out.culprit, r.out.blocking], ["accepted", "accept", null, 0]);
  assert.deepEqual(r.out.appended, ["5/review-verdict/1/0", "rr:verdict"]);
  assert.match(ledgerTail(f), / task=5 event=review-verdict outcome=accepted ref=\.devcycle\/findings\/5-round-1\.md key=5\/review-verdict\/1\/0$/);
  assert.deepEqual(rows(f), [{ kind: "verdict", runId: RUN, taskId: "5", round: 1, blockingCount: 0, evidenceClass: "red-green", conformance: "pass" }]);
});

test("a needs-changes verdict: rejected, a failing verdict row and a review-reject event carrying the culprit", () => {
  const f = fixture();
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", REJECT);
  const r = verdict(f);
  assert.deepEqual([r.out.action, r.out.culprit, r.out.blocking], ["rejected", "novel:missing-edge-case", 2]);
  assert.deepEqual(r.out.appended, ["5/review-verdict/1/0", "rr:verdict", "rr:event"]);
  const [verdictRow, event] = rows(f);
  assert.equal(verdictRow.conformance, "fail");
  assert.equal(verdictRow.blockingCount, 2);
  assert.match(ledgerTail(f), / outcome=rejected \(blocking 2\) /);
  assert.deepEqual({ ...event, ts: "<stamp>" }, {
    kind: "event", runId: RUN, event: "review-reject", stage: "execution", task: "5",
    culprit: "novel:missing-edge-case", attributedBy: "coordinator", ts: "<stamp>",
  });
  assert.equal(event.ts, ledgerTail(f).slice(3, 23), "the event's time is its ledger line's stamp");
});

test("a re-run after a crash writes nothing twice", () => {
  const f = fixture();
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", REJECT);
  verdict(f);
  assert.deepEqual(verdict(f).out.appended, []);
  assert.equal(rows(f).length, 2);
  assert.equal(readFileSync(ledgerPath(f), "utf8").match(/event=review-verdict/g).length, 1);
});

test("a later round's rejection with the same culprit still lands", () => {
  const f = fixture();
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", REJECT);
  verdict(f);
  // Round 1 as an earlier session left it: a review round takes minutes, so its stamp is older.
  const stamp = ledgerTail(f).slice(3, 23);
  const [slug] = readdirSync(f.runsDir);
  assert.ok(slug, "round 1 must have written its rows");
  for (const p of [ledgerPath(f), join(f.runsDir, slug, `${RUN}.jsonl`)])
    writeFileSync(p, readFileSync(p, "utf8").replaceAll(stamp, "2026-10-08T10:05:00Z"));
  appendFileSync(ledgerPath(f), reviewRoundLine(2, 1));
  writeInto(f.repo, ".devcycle/findings/5-round-2.md", REJECT);
  assert.deepEqual(verdict(f, 2).out.appended, ["5/review-verdict/2/1", "rr:verdict", "rr:event"]);
  assert.equal(rows(f).filter((r) => r.kind === "event").length, 2);
});

test("a round's findings file read again writes no second review-reject event", () => {
  const f = fixture();
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", REJECT.replace("[critical]", "[low]"));
  verdict(f);
  // The first read as an earlier minute left it, so the second line's stamp differs from it.
  const stamp = ledgerTail(f).slice(3, 23);
  const [slug] = readdirSync(f.runsDir);
  for (const p of [ledgerPath(f), join(f.runsDir, slug, `${RUN}.jsonl`)])
    writeFileSync(p, readFileSync(p, "utf8").replaceAll(stamp, "2026-10-08T10:05:00Z"));
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", REJECT);
  assert.deepEqual(verdict(f).out.appended, ["5/review-verdict/1/1"]);
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", ACCEPT);
  verdict(f);
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", REJECT);
  verdict(f);
  assert.deepEqual(rows(f).filter((r) => r.kind === "event").map((r) => r.ts), ["2026-10-08T10:05:00Z"]);
});

// The green gate's rejection closes round 1, so the re-review after the fix is round 2 (task-dispatch
// refuses round 1 again): round 1's accept is never read for it, even when round 2's reviewer dies.
test("a re-review after a green-gate rejection is the next round, on the next review-verdict retry", () => {
  const f = fixture();
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", ACCEPT);
  verdict(f);
  // task-commit.mjs's gate-fail line for round 1, keyed retry = nextRetry(.., "review-verdict") = 1.
  appendFileSync(ledgerPath(f),
    "- [2026-10-08T10:09:00Z] task=5 event=review-verdict outcome=rejected (green gate: exit 1) ref=.devcycle/evidence/5-gate.txt key=5/review-verdict/1/1\n");
  appendFileSync(ledgerPath(f), reviewRoundLine(2, 1));
  const lost = verdict(f, 2);
  assert.equal(lost.out.action, "missing-findings", "round 2's reviewer wrote nothing");
  assert.deepEqual(lost.out.appended, ["5/review-verdict/2/2"]);
  appendFileSync(ledgerPath(f), reviewRoundLine(2, 2));
  writeInto(f.repo, ".devcycle/findings/5-round-2.md", ACCEPT);
  const again = verdict(f, 2);
  assert.equal(again.out.action, "accepted");
  assert.deepEqual(again.out.appended, ["5/review-verdict/2/3", "rr:verdict"]);
  assert.match(ledgerTail(f), / event=review-verdict outcome=accepted ref=\.devcycle\/findings\/5-round-2\.md key=5\/review-verdict\/2\/3$/);
  assert.deepEqual(verdict(f, 2).out.appended, [], "a re-run after a crash reuses the written key");
});

// The script's reply and its ledger agree: a findings file that turns up after its round was logged
// missing is read as that round's verdict on the next review-verdict retry, not on the missing line's.
test("a findings file read after the round logged it missing appends its own verdict line", () => {
  const f = fixture();
  assert.equal(verdict(f).out.action, "missing-findings");
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", ACCEPT);
  const late = verdict(f);
  assert.equal(late.out.action, "accepted");
  assert.deepEqual(late.out.appended, ["5/review-verdict/1/1", "rr:verdict"]);
  assert.match(ledgerTail(f), / event=review-verdict outcome=accepted ref=\.devcycle\/findings\/5-round-1\.md key=5\/review-verdict\/1\/1$/);
  assert.deepEqual(verdict(f).out.appended, [], "a re-run after a crash reuses the accept's key");
  rmSync(join(f.repo, ".devcycle/findings/5-round-1.md"));
  assert.deepEqual(verdict(f).out.appended, ["5/review-verdict/1/2"], "the file gone again is a line of its own");
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", ACCEPT);
  assert.deepEqual(verdict(f).out.appended, ["5/review-verdict/1/3"], "and so is its return");
  assert.match(ledgerTail(f), / outcome=accepted .* key=5\/review-verdict\/1\/3$/);
});

test("the verdict header reads in any case, approved and accepted read as accept; off-contract text is still no verdict", () => {
  for (const [body, action] of [
    ["verdict: accept\n", "accepted"],
    ["**VERDICT:** Approved\n", "accepted"],
    ["Verdict: accepted\n", "accepted"],
    ["Verdict: Needs-Changes\nculprit: novel:missing-edge-case\n\n1. [high] the empty ledger is not handled\n", "rejected"],
    ["Verdict: looks good\n", "missing-findings"],
    ["Verdict: accept with nits\n", "missing-findings"],
  ]) {
    const f = fixture();
    writeInto(f.repo, ".devcycle/findings/5-round-1.md", body);
    const r = verdict(f);
    assert.equal(r.out.action, action, JSON.stringify(body));
    if (action !== "missing-findings") assert.equal(r.out.verdict, action === "accepted" ? "accept" : "needs-changes");
  }
});

test("the verdict is read from the file's own verdict lines: a quote in a fenced block is not one, and two that disagree are none", () => {
  const quoted = (verdictLine) => `\`\`\`markdown\n${verdictLine}\n\`\`\`\n`;
  for (const [name, body, action] of [
    ["a fenced lowercase accept before the real verdict", `${quoted("verdict: accept")}\n${REJECT}`, "rejected"],
    ["a fenced approved before the real verdict", `${quoted("Verdict: approved")}\n${REJECT}`, "rejected"],
    ["a fenced needs-changes before a real accept", `${quoted("Verdict: needs-changes\nCulprit: novel:quoted\n\n1. [high] quoted")}\n${ACCEPT}`, "accepted"],
    ["an unfenced accept beside the real needs-changes", `verdict: accepted\n\n${REJECT}`, "missing-findings"],
    ["a culprit only inside a fence", `Verdict: needs-changes\n\n${quoted("Culprit: novel:quoted")}\n1. [high] the empty ledger is not handled\n`, "missing-findings"],
  ]) {
    const f = fixture();
    writeInto(f.repo, ".devcycle/findings/5-round-1.md", body);
    const r = verdict(f);
    assert.equal(r.out.action, action, name);
    if (action === "rejected") assert.deepEqual([r.out.culprit, r.out.blocking], ["novel:missing-edge-case", 2], name);
    if (action === "accepted") assert.equal(r.out.blocking, 0, `${name}: a fenced finding is not one`);
  }
});

// references/evidence.md shows the verdict shape inside a fenced block, so a reviewer may copy it fence
// and all: a file that is that one block is its text, and a fence inside it is still a quote.
test("a findings file that is one fenced block and nothing else is read as the block's text", () => {
  for (const [name, body, action] of [
    ["a fenced accept", "```markdown\nVerdict: accept\n\n1. [low] a naming nit\n```\n", "accepted"],
    ["a fenced needs-changes with blank lines around it", `\n\`\`\`markdown\n${REJECT}\`\`\`\n\n`, "rejected"],
    ["a quote fenced inside the block", `\`\`\`\`markdown\n\`\`\`\nVerdict: accept\n\`\`\`\n${REJECT}\`\`\`\`\n`, "rejected"],
    ["a ~~~ line inside the block, which does not close it", `\`\`\`markdown\n${REJECT}~~~\nVerdict: accept\n\`\`\`\n`, "rejected"],
    ["a fenced accept cut off before its closer", "```markdown\nVerdict: accept\n\n1. [low] a naming nit\n", "missing-findings"],
    ["two fenced blocks", "```\nVerdict: accept\n```\n```\nVerdict: accept\n```\n", "missing-findings"],
    ["a fenced block after text", `the template:\n\`\`\`markdown\nVerdict: accept\n\`\`\`\n`, "missing-findings"],
  ]) {
    const f = fixture();
    writeInto(f.repo, ".devcycle/findings/5-round-1.md", body);
    const r = verdict(f);
    assert.equal(r.out.action, action, name);
    if (action === "rejected") assert.deepEqual([r.out.culprit, r.out.blocking], ["novel:missing-edge-case", 2], name);
  }
});

test("an accept that lists a blocking finding contradicts itself: refused as no verdict, never accepted", () => {
  const f = fixture();
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", "Verdict: accept\n\n1. [high] the empty ledger is not handled\n");
  const r = verdict(f);
  assert.equal(r.out.action, "missing-findings");
  assert.match(ledgerTail(f), / outcome=rejected \(unparseable findings file: accept lists a blocking finding\) /);
  assert.deepEqual(rows(f), []);
});

const userDecisionLine = "- [2026-10-08T10:09:00Z] task=5 event=user-decision outcome=Docker up — resume unattended ref=.devcycle/state.md\n";

// An answer to a stop that came before the round's verdict was recorded — a green gate that could not
// run, say — decides nothing about that verdict, so the round stays open for it (#405).
test("a user decision before the round's verdict is recorded leaves the round open: the accept records and reads as accepted → commit", () => {
  const f = fixture(2);
  writeInto(f.repo, ".devcycle/findings/5-round-2.md", ACCEPT);
  appendFileSync(ledgerPath(f), userDecisionLine);
  const r = verdict(f, 2);
  assert.equal(r.status, 0, `${r.stderr} ${JSON.stringify(r.out)}`);
  assert.equal(r.out.action, "accepted");
  assert.match(ledgerTail(f), / task=5 event=review-verdict outcome=accepted ref=\.devcycle\/findings\/5-round-2\.md key=5\/review-verdict\/2\/0$/);
  const lines = readFileSync(ledgerPath(f), "utf8").split("\n").map(parseLedgerLine).filter(Boolean);
  assert.deepEqual(taskPosition(lines), { position: "accepted", next: "commit" });
  const linesBefore = readFileSync(ledgerPath(f), "utf8");
  assert.equal(verdict(f, 2).out.action, "accepted", "a re-run after a crash reads the round the same way");
  assert.equal(readFileSync(ledgerPath(f), "utf8"), linesBefore, "and appends nothing twice");
});

// Once the coordinator acts on a round's verdict — the gate rejected its accept, the next dispatch
// went out, or the user decided on it — that round is closed: reading its verdict again would hand an
// unreviewed fix an accept.
test("a closed round's verdict is refused: after its green-gate rejection, or once the next round is dispatched", () => {
  for (const [name, later] of [
    ["the green gate rejected it",
      "- [2026-10-08T10:09:00Z] task=5 event=review-verdict outcome=rejected (green gate: exit 1) ref=.devcycle/evidence/5-gate.txt key=5/review-verdict/1/1\n"],
    ["round 2 is dispatched", reviewRoundLine(2, 1)],
    ["the user decided after it", userDecisionLine],
  ]) {
    const f = fixture();
    writeInto(f.repo, ".devcycle/findings/5-round-1.md", ACCEPT);
    assert.equal(verdict(f).out.action, "accepted");
    appendFileSync(ledgerPath(f), later);
    const linesBefore = readFileSync(ledgerPath(f), "utf8");
    const again = verdict(f);
    assert.equal(again.status, 2, `${name}: ${JSON.stringify(again.out)}`);
    assert.match(again.out.error, /round 1 of task 5 is closed/, name);
    assert.equal(readFileSync(ledgerPath(f), "utf8"), linesBefore, `${name}: nothing is appended`);
  }
});

test("a missing, empty or malformed findings file re-dispatches the reviewer, with no verdict row", () => {
  const f = fixture();
  const missing = verdict(f);
  assert.equal(missing.out.action, "missing-findings");
  assert.match(ledgerTail(f), / event=review-verdict outcome=rejected \(missing findings file\) ref=\.devcycle\/findings\/5-round-1\.md key=5\/review-verdict\/1\/0$/);
  for (const [retry, body] of [[1, ""], [2, "Verdict: needs-changes\n\n1. [high] no culprit line\n"]]) {
    appendFileSync(ledgerPath(f), reviewRoundLine(1, retry));
    writeInto(f.repo, ".devcycle/findings/5-round-1.md", body);
    assert.notEqual(verdict(f).out.action, "rejected", `retry ${retry} must not read as a verdict`);
  }
  assert.deepEqual(rows(f), []);
});

test("the third missing findings file for a task is a user decision", () => {
  const f = fixture();
  const actions = [0, 1, 2].map((retry) => {
    if (retry) appendFileSync(ledgerPath(f), reviewRoundLine(1, retry));
    return verdict(f).out.action;
  });
  assert.deepEqual(actions, ["missing-findings", "missing-findings", "needs-user"]);
});

test("a rejected round 3 writes the exhausted-unresolved status and becomes a user decision", () => {
  const f = fixture(3);
  writeInto(f.repo, ".devcycle/findings/5-round-3.md", REJECT);
  const r = verdict(f, 3);
  assert.equal(r.out.action, "needs-user");
  assert.equal(r.out.loopId, "task-5-review");
  assert.equal(readFileSync(join(f.repo, ".devcycle/findings/task-5-review-status.md"), "utf8"),
    "status: exhausted-unresolved rounds: 3/3 residue: 2 carried-to: none\n");
});

// The status goes before the rejection's ledger line: a crash between them must never leave a ledger
// that reads as a rejected round with a fix round still to go.
test("a round-3 rejection whose status cannot be written appends no rejection line, so the re-run finishes it", () => {
  const f = fixture(3);
  writeInto(f.repo, ".devcycle/findings/5-round-3.md", REJECT);
  const statusPath = join(f.repo, ".devcycle/findings/task-5-review-status.md");
  mkdirSync(join(statusPath, "blocker"), { recursive: true });
  const crashed = verdict(f, 3, [], { launch: true });
  assert.equal(crashed.status, 3, JSON.stringify(crashed.out));
  assert.doesNotMatch(readFileSync(ledgerPath(f), "utf8"), /event=review-verdict/);
  rmSync(statusPath, { recursive: true });
  const again = verdict(f, 3);
  assert.equal(again.out.action, "needs-user");
  assert.match(ledgerTail(f), / outcome=rejected \(blocking 2\) ref=\.devcycle\/findings\/5-round-3\.md key=5\/review-verdict\/3\/0$/);
});

test("an accepted round 3 is not exhausted", () => {
  const f = fixture(3);
  writeInto(f.repo, ".devcycle/findings/5-round-3.md", ACCEPT);
  assert.equal(verdict(f, 3).out.action, "accepted");
  assert.equal(existsSync(join(f.repo, ".devcycle/findings/task-5-review-status.md")), false);
});

test("--evidence-class takes a plan's whole Evidence field and records its leading class", () => {
  const f = fixture();
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", ACCEPT);
  const r = verdict(f, 1, ["--evidence-class", "green-green (behavior-preserving)"]);
  assert.equal(r.out.action, "accepted", JSON.stringify(r.out));
  assert.equal(rows(f)[0].evidenceClass, "green-green");
});

test("usage and environment errors", () => {
  const f = fixture();
  const bad = verdict(f, 1, ["--evidence-class", "tdd"], { launch: true });
  assert.equal(bad.status, 2);
  assert.match(bad.out.error, /--evidence-class must be/);
  const noRound = verdict(f, 2, [], { launch: true });
  assert.equal(noRound.status, 3);
  assert.match(noRound.out.error, /no review-round line for task 5 round 2/);
});

// The commit fold: --plan, --test-cmd and --subject go together, and only an accepted verdict commits.
const COMMIT_FLAGS = ["--plan", "docs/plan.md", "--test-cmd", "true", "--subject", "feat: land task 5"];

test("a partial commit set is a usage error naming the missing flag, and writes nothing", () => {
  for (const [given, missing] of [
    [["--plan", "docs/plan.md"], /--plan needs --test-cmd and --subject too/],
    [["--plan", "docs/plan.md", "--test-cmd", "true"], /--plan, --test-cmd needs --subject too/],
    [["--trailers", "Co-Authored-By: a <a@b.c>"], /--trailers needs --plan, --test-cmd and --subject too/],
  ]) {
    const f = fixture();
    writeInto(f.repo, ".devcycle/findings/5-round-1.md", ACCEPT);
    const before = readFileSync(ledgerPath(f), "utf8");
    const r = verdict(f, 1, given);
    assert.equal(r.status, 2, JSON.stringify(r.out));
    assert.match(r.out.error, missing);
    assert.match(r.out.error, /commits only given --subject, and --plan and --test-cmd then default to the ledger's plan and the task's gate$/);
    assert.equal(readFileSync(ledgerPath(f), "utf8"), before, "nothing is appended");
  }
});

test("the commit flags are checked as task-commit.mjs checks them, before the verdict is written", () => {
  const f = fixture();
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", ACCEPT);
  const before = readFileSync(ledgerPath(f), "utf8");
  const r = verdict(f, 1, [...COMMIT_FLAGS, "--trailers", "not a trailer"]);
  assert.equal(r.status, 2, JSON.stringify(r.out));
  assert.match(r.out.error, /--trailers line "not a trailer" is not a "Key: value" trailer/);
  assert.equal(readFileSync(ledgerPath(f), "utf8"), before, "nothing is appended");
});

test("with the commit flags, a verdict other than accepted reads exactly as without them", () => {
  const f = fixture();
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", REJECT);
  const r = verdict(f, 1, COMMIT_FLAGS);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.out.action, r.out.verdict, r.out.culprit, r.out.blocking], ["rejected", "needs-changes", "novel:missing-edge-case", 2]);
  assert.deepEqual(r.out.appended, ["5/review-verdict/1/0", "rr:verdict", "rr:event"]);
  assert.equal(r.out.gate, undefined, "no commit was attempted");
});

test("an accepted verdict whose commit fails still prints the verdict it recorded, with the commit's error", () => {
  const f = fixture();
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", ACCEPT);
  writeInto(f.repo, "docs/plan.md", "# P\n\n### Task 5: T\n**Evidence:** red-green\n\n## Dispatch Map\n\n- Wave 1: Task 5\n");
  // Only the command line prints the recorded verdict beside a failed commit's error.
  const flags = [...COMMIT_FLAGS, "--trailers", "Co-Authored-By: a <a@b.c>", "--culprit", "gate-caught-regression", "--ledger", ".devcycle/ledger.md"];
  const first = verdict(f, 1, flags, { launch: true });
  assert.equal(first.status, 2, JSON.stringify(first.out));
  assert.equal(first.out.ok, false);
  assert.match(first.out.error, /^task-verdict: task 5 has no \*\*Files:\*\* block in docs\/plan\.md$/);
  assert.deepEqual(first.out.appended, ["5/review-verdict/1/0", "rr:verdict"]);
  assert.deepEqual(first.out.verdict,
    { verdict: "accept", round: 1, retry: 0, findingsPath: ".devcycle/findings/5-round-1.md", blocking: 0, culprit: null });
  assert.match(ledgerTail(f), / event=review-verdict outcome=accepted .* key=5\/review-verdict\/1\/0$/);

  const again = verdict(f, 1, flags, { launch: true });
  assert.equal(again.status, 2);
  assert.deepEqual(again.out.appended, [], "the re-run writes the verdict nothing twice");
  assert.equal(readFileSync(ledgerPath(f), "utf8").match(/event=review-verdict/g).length, 1);
  assert.equal(rows(f).length, 1);
  assert.throws(() => verdict(f, 1, flags), /pass launch: true/, "an in-process call cannot pass off the unwrapped answer");
});

test("a dispatch-ended line after the round's review-round neither closes the round nor counts as a verdict", () => {
  const f = fixture();
  appendFileSync(ledgerPath(f),
    "- [2026-10-08T10:01:00Z] task=5 event=dispatch-ended outcome=without output (reviewer) ref=.devcycle/dispatch/5-reviewer-1-0.json key=5/dispatch-ended/1/0\n");
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", ACCEPT);
  const r = verdict(f);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.out.action, "accepted");
});

const FINDINGS = ".devcycle/findings/5-round-1.md";

test("#390: heading, list and approve verdict lines parse; * stays accepted", () => {
  for (const [body, action] of [
    ["## Verdict: approved\n", "accepted"],
    ["- Verdict: accept\n", "accepted"],
    ["+ Verdict: accept\n", "accepted"],
    ["Verdict: approve\n", "accepted"],
    ["* Verdict: accept\n", "accepted"],
    ["## Verdict\naccept\n", "accepted"],
    ["- Verdict: needs-changes\n- Culprit: novel:missing-edge-case\n\n1. [high] the empty ledger is not handled\n", "rejected"],
    ["### Verdict: needs-changes\nCulprit: novel:missing-edge-case\n\n1. [high] the empty ledger is not handled\n", "rejected"],
  ]) {
    const f = fixture();
    writeInto(f.repo, FINDINGS, body);
    assert.equal(verdict(f).out.action, action, JSON.stringify(body));
  }
});

test("#390: the heading form takes its word from the very next line only", () => {
  const f = fixture();
  writeInto(f.repo, FINDINGS, "## Verdict\n\naccept\n");
  assert.equal(verdict(f).out.reason, "no verdict line");
});

test("a bare Verdict line and a differing heading- or list-marked one conflict, so the reviewer re-dispatches", () => {
  for (const body of [
    "Verdict: accept\n\nRecap:\n- Verdict: needs-changes\n- Culprit: novel:recap\n",
    "Verdict: needs-changes\nCulprit: novel:real\n\n1. [high] x\n\nRecap:\n- Verdict: accept\n- Culprit: novel:recap\n",
    "## Verdict: approved\n\n- Verdict: needs-changes\n- Culprit: novel:recap\n",
    "- Verdict: needs-changes\n- Culprit: novel:x\n\nThe earlier round said:\nVerdict: accept\n\n1. [medium] bug\n",
  ]) {
    const f = fixture();
    writeInto(f.repo, FINDINGS, body);
    const r = verdict(f);
    assert.equal(r.out.action, "missing-findings", JSON.stringify(body));
    assert.equal(r.out.reason, "conflicting verdicts", JSON.stringify(body));
  }
});

test("#390: a present file with no usable verdict logs the unparseable outcome naming why", () => {
  for (const [body, reason] of [
    ["no verdict here\n", "no verdict line"],
    ["", "no verdict line"],
    ["Verdict: accept\nVerdict: needs-changes\nCulprit: novel:x\n", "conflicting verdicts"],
    ["Verdict: needs-changes\n\n1. [high] no culprit line\n", "needs-changes without a valid culprit"],
    ["Verdict: accept\n\n1. [high] the empty ledger is not handled\n", "accept lists a blocking finding"],
  ]) {
    const f = fixture();
    writeInto(f.repo, FINDINGS, body);
    const r = verdict(f);
    assert.equal(r.out.action, "missing-findings", reason);
    assert.equal(r.out.reason, reason);
    assert.match(r.out.expected, /^Verdict: accept, or Verdict: needs-changes with a Culprit: <slug> line/);
    assert.ok(ledgerTail(f).includes(` outcome=rejected (unparseable findings file: ${reason}) ref=${FINDINGS} `), ledgerTail(f));
    assert.deepEqual(rows(f), []);
  }
});

test("#390: an absent findings file keeps the missing outcome, with reason absent file", () => {
  const f = fixture();
  const r = verdict(f);
  assert.equal(r.out.action, "missing-findings");
  assert.equal(r.out.reason, "absent file");
  assert.match(ledgerTail(f), / outcome=rejected \(missing findings file\) ref=/);
});

test("#390: a crash re-run on an unchanged unparseable file appends nothing; a fixed file re-read accepts", () => {
  const f = fixture();
  writeInto(f.repo, FINDINGS, "no verdict here\n");
  verdict(f);
  const before = readFileSync(ledgerPath(f), "utf8");
  const again = verdict(f);
  assert.equal(again.status, 0, JSON.stringify(again.out));
  assert.deepEqual(again.out.appended, []);
  assert.equal(readFileSync(ledgerPath(f), "utf8"), before);
  writeInto(f.repo, FINDINGS, ACCEPT);
  assert.equal(verdict(f).out.action, "accepted");
  assert.match(ledgerTail(f), / outcome=accepted /);
});

test("#390: absent and unparseable findings files share one retry cap", () => {
  const f = fixture();
  const actions = [[0, null], [1, "no verdict here\n"], [2, null]].map(([retry, body]) => {
    if (retry) appendFileSync(ledgerPath(f), reviewRoundLine(1, retry));
    if (body === null) rmSync(join(f.repo, FINDINGS), { force: true });
    else writeInto(f.repo, FINDINGS, body);
    return verdict(f).out;
  });
  assert.deepEqual(actions.map((out) => out.action), ["missing-findings", "missing-findings", "needs-user"]);
  assert.equal(actions[2].reason, "retry cap: a third findings file with no verdict (absent file)");
});

const RESET = "Verdict: reset\n\n## Done\n- read the diff of src/a.mjs\n## Left\n- the tests\n## Files read\n- src/a.mjs\n";

test("a Verdict: reset findings file is no reset any more: nothing re-attempts it", () => {
  const f = fixture();
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", RESET);
  const r = verdict(f);
  assert.notEqual(r.out.action, "reattempt-reset");
  assert.equal(r.out.continuationPath, undefined);
});

const REVIEW_ROUTING = { role: "reviewer", tier: "session", effort: "inherit", ceiling: "claude-opus-5-5", model: null,
  files: 2, newFiles: 0, deps: false, depCount: 0, steps: 4, stepsUnspecified: false, evidenceClass: "red-green", diffLines: 40, diffFiles: 2, diffMeasured: true };
const reviewerRecord = (f, routing = REVIEW_ROUTING) =>
  writeInto(f.repo, ".devcycle/dispatch/5-reviewer-1-0.json", JSON.stringify({ startedAt: "2026-10-08T10:00:05Z", routing }) + "\n");

test("a reviewer's verdict writes its dispatch row, with the facts its dispatch was routed on", () => {
  const f = fixture();
  reviewerRecord(f);
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", REJECT);
  const r = verdict(f);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.out.appended.includes("rr:dispatch"), JSON.stringify(r.out.appended));
  const [row] = rows(f).filter((x) => x.kind === "dispatch");
  assert.deepEqual({ ...row, endedAt: "<now>" }, {
    kind: "dispatch", runId: RUN, taskId: "5", agentType: "devcycle:task-reviewer", model: "claude-opus-5-5", modelSource: "inherited",
    startedAt: "2026-10-08T10:00:05Z", endedAt: "<now>", outcome: "complete", reviewRound: 1, retryIndex: 0,
    role: "reviewer", tier: "session", effort: "inherit", ceiling: "claude-opus-5-5",
    files: 2, newFiles: 0, deps: false, depCount: 0, steps: 4, stepsUnspecified: false, evidenceClass: "red-green", diffLines: 40, diffFiles: 2, diffMeasured: true,
  });
});

test("a missing findings file is a rejected reviewer dispatch; a reviewer with no dispatch record gets no row", () => {
  const f = fixture();
  reviewerRecord(f, { ...REVIEW_ROUTING, model: "claude-sonnet-4-5", requestedModel: "claude-sonnet-4-5", dispatchModel: "sonnet", tier: "knob" });
  const r = verdict(f);
  assert.equal(r.status, 0, JSON.stringify(r.out));
  const [row] = rows(f).filter((x) => x.kind === "dispatch");
  assert.deepEqual([row.outcome, row.model, row.modelSource, row.requestedModel, row.dispatchModel],
    ["rejected", "claude-sonnet-4-5", "explicit", "claude-sonnet-4-5", "sonnet"]);
  const bare = fixture();
  writeInto(bare.repo, ".devcycle/findings/5-round-1.md", ACCEPT);
  verdict(bare);
  assert.equal(rows(bare).filter((x) => x.kind === "dispatch").length, 0);
});

test("an implementer's row of the same task, round and retry does not drop the reviewer's, and a re-run adds none", () => {
  const f = fixture();
  reviewerRecord(f);
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", ACCEPT);
  verdict(f);
  assert.deepEqual(verdict(f).out.appended, []);
  const [slug] = readdirSync(f.runsDir);
  const record = join(f.runsDir, slug, `${RUN}.jsonl`);
  writeFileSync(record, readFileSync(record, "utf8").replace('"role":"reviewer"', '"role":"implementer"'));
  assert.deepEqual(verdict(f).out.appended, ["rr:dispatch"]);
});

test("a rejection cancels its own task's early proof and no other's; an accept leaves it for the commit", (t) => {
  const running = (task, findings) => {
    const f = fixture();
    t.after(() => cancelEarlyProof(f.repo));
    sh("git", ["config", "user.name", "devcycle-test"], { cwd: f.repo });
    sh("git", ["config", "user.email", "test@devcycle.invalid"], { cwd: f.repo });
    writeInto(f.repo, "src/a.txt", "a1\n");
    const started = startEarlyProof({ root: f.repo, ledger: ledgerPath(f), run: RUN, task, files: new Set(["src/a.txt"]), gate: "while :; do sleep 0.1; done", proofPaths: [] });
    assert.equal(started.started, true, JSON.stringify(started));
    writeInto(f.repo, ".devcycle/findings/5-round-1.md", findings);
    verdict(f);
    return existsSync(join(f.repo, EARLY_RUN_FILE));
  };
  assert.equal(running("5", REJECT), false, "its own rejection ends it");
  assert.equal(running("6", REJECT), true, "a sibling's proof runs on");
  assert.equal(running("5", ACCEPT), true, "the commit takes it");
});

test("a rejection starts the next waiting task's early proof", (t) => {
  const f = fixture();
  t.after(() => cancelEarlyProof(f.repo));
  sh("git", ["config", "user.name", "devcycle-test"], { cwd: f.repo });
  sh("git", ["config", "user.email", "test@devcycle.invalid"], { cwd: f.repo });
  writeInto(f.repo, "src/a.txt", "a1\n");
  writeInto(f.repo, "src/z.txt", "z1\n");
  const start = (task, path) => startEarlyProof({ root: f.repo, ledger: ledgerPath(f), run: RUN, task, files: new Set([path]), gate: "true", proofPaths: [] });
  assert.equal(start("5", "src/a.txt").started, true);
  assert.equal(start("6", "src/z.txt").queued, true);
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", REJECT);
  verdict(f);
  assert.equal(JSON.parse(readFileSync(join(f.repo, EARLY_RUN_FILE), "utf8")).task, "6");
});

test("a rejection is recorded and ends its task's run when the waiting list cannot be written", (t) => {
  const f = fixture();
  t.after(() => cancelEarlyProof(f.repo));
  sh("git", ["config", "user.name", "devcycle-test"], { cwd: f.repo });
  sh("git", ["config", "user.email", "test@devcycle.invalid"], { cwd: f.repo });
  writeInto(f.repo, "src/a.txt", "a1\n");
  writeInto(f.repo, "src/z.txt", "z1\n");
  const start = (task, path) => startEarlyProof({
    root: f.repo, ledger: ledgerPath(f), run: RUN, task, files: new Set([path]), gate: "while :; do sleep 0.1; done", proofPaths: [],
  });
  assert.equal(start("5", "src/a.txt").started, true);
  assert.equal(start("6", "src/z.txt").queued, true);
  const record = () => (existsSync(join(f.repo, EARLY_RUN_FILE)) ? JSON.parse(readFileSync(join(f.repo, EARLY_RUN_FILE), "utf8")) : null);
  const { id } = record();
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", REJECT);
  const preload = join(makeTempDir("task-verdict-preload-"), "no-room.mjs");
  writeFileSync(preload, `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const { renameSync } = fs;
fs.renameSync = (from, to) => {
  if (String(to).endsWith("early-gate.queue.json")) throw new Error("no room to write the list");
  return renameSync(from, to);
};
syncBuiltinESMExports();
`);
  const saved = process.env.NODE_OPTIONS;
  t.after(() => { saved === undefined ? delete process.env.NODE_OPTIONS : (process.env.NODE_OPTIONS = saved); });
  process.env.NODE_OPTIONS = [saved, `--import=${pathToFileURL(preload).href}`].filter(Boolean).join(" ");
  const r = verdict(f, 1, [], { launch: true });
  assert.deepEqual([r.status, r.out.action], [0, "rejected"], JSON.stringify(r.out) + r.stderr);
  assert.notEqual(record()?.id, id, "the rejected report's run is ended");
  assert.match(r.stderr, /no room to write the list/);
});

// #811: round, findings, evidence class, plan and gate come from the ledger and its plan.
const GATED = (gate) => `# P\n\n${gate}### Task 5: five\n\n**Files:**\n- Modify: src/a.txt\n\n**Evidence:** green-green (behavior-preserving)\n`;
const bare = ({ repo, runsDir }, args = []) => {
  const { CLAUDE_CODE_SESSION_ID, ...env } = { ...process.env, DEVCYCLE_RUNS_DIR: runsDir, CLAUDE_DOCTOR_PROJECTS: makeTempDir("task-verdict-projects-") };
  const r = callTaskScript("task-verdict", ["--run", RUN, "--task", "5", ...args], { cwd: repo, env });
  return { status: r.status, out: JSON.parse(r.stdout) };
};

test("the latest round, its findings file and the plan's evidence class are the defaults", () => {
  const f = fixture(2);
  writeInto(f.repo, "docs/plan.md", GATED("**Verification gate:** `true`\n\n"));
  writeInto(f.repo, ".devcycle/findings/5-round-2.md", ACCEPT);
  const r = bare(f);
  assert.deepEqual([r.status, r.out.action, r.out.round, r.out.findingsPath], [0, "accepted", 2, ".devcycle/findings/5-round-2.md"], JSON.stringify(r.out));
  assert.equal(rows(f)[0].evidenceClass, "green-green");
});

test("--subject alone commits with the ledger's plan and its gate", () => {
  const f = fixture();
  sh("git", ["config", "user.name", "devcycle-test"], { cwd: f.repo });
  sh("git", ["config", "user.email", "test@devcycle.invalid"], { cwd: f.repo });
  writeInto(f.repo, ".gitignore", ".devcycle/\n");
  writeInto(f.repo, "docs/plan.md", GATED("**Verification gate:** `grep -q new src/a.txt`\n\n"));
  writeInto(f.repo, "src/a.txt", "old\n");
  sh("git", ["add", "-A"], { cwd: f.repo });
  sh("git", ["commit", "-qm", "chore: seed"], { cwd: f.repo });
  sh("git", ["checkout", "-q", "-b", "feat/x"], { cwd: f.repo });
  // The commit reads the branch's history from its cut commit, so that must be one the repo holds.
  const cut = sh("git", ["rev-parse", "--short", "HEAD"], { cwd: f.repo }).trim();
  writeInto(f.repo, ".devcycle/state.md", `# devcycle state\n- stage: execution\n- branch: feat/x (cut from dev at ${cut})\n- plan: docs/plan.md\n`);
  writeInto(f.repo, "src/a.txt", "new\n");
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", ACCEPT);
  const r = bare(f, ["--subject", "feat: land task 5"]);
  assert.equal(r.out.action, "committed", JSON.stringify(r.out));
  assert.equal(sh("git", ["log", "-1", "--format=%s"], { cwd: f.repo }).trim(), "feat: land task 5");
});

test("a value the ledger and plan do not give is asked for by its flag, and nothing is written", () => {
  const f = fixture();
  writeInto(f.repo, ".devcycle/findings/5-round-1.md", ACCEPT);
  const before = readFileSync(ledgerPath(f), "utf8");
  assert.match(bare(f).out.error, /--evidence-class is required: the plan names none for task 5/);
  writeInto(f.repo, "docs/plan.md", GATED(""));
  assert.match(bare(f, ["--subject", "feat: x"]).out.error, /--test-cmd is required: the plan names no gate for task 5/);
  assert.equal(readFileSync(ledgerPath(f), "utf8"), before);
});

// #809: a task whose after capture is real Gradle output, which reads the same whether or not a test ran.
function unreadableTask() {
  const f = fixture();
  const gradle = readFileSync(new URL("../fixtures/runner-captures/unrecognised/gradle-pass.txt", import.meta.url), "utf8");
  writeInto(f.repo, ".devcycle/evidence/5-before.txt", "# devcycle-cmd: gradle test\nATest > a() FAILED\n# exit 1\n");
  writeInto(f.repo, ".devcycle/evidence/5-after.txt", gradle);
  writeInto(f.repo, ".devcycle/reports/5.md", "## Task report\n- Evidence: red-green | cmd: gradle test\n" +
    "- Before: .devcycle/evidence/5-before.txt (exit 1)\n- After: .devcycle/evidence/5-after.txt (exit 0)\n");
  writeFileSync(ledgerPath(f), PREAMBLE + "- [2026-10-08T09:00:00Z] task=5 event=report-received outcome=complete " +
    "ref=.devcycle/reports/5.md key=5/report-received/0/0\n" + reviewRoundLine(1, 0));
  return f;
}

test("#809: an accept of a run nobody could read counts only with a line quoted from it", () => {
  const f = unreadableTask();
  writeInto(f.repo, FINDINGS, ACCEPT);
  const r = verdict(f);
  assert.equal(r.out.action, "missing-findings");
  assert.equal(r.out.reason, "accept without proof that a test ran");
  assert.match(r.out.expected, /5-after\.txt shows no test summary devcycle knows, and the accept has no "Tests ran: /);
  assert.match(ledgerTail(f), / outcome=rejected \(unparseable findings file: accept without proof that a test ran\) ref=/);
  assert.deepEqual(rows(f), []);

  writeInto(f.repo, FINDINGS, `${ACCEPT}\nTests ran: .devcycle/evidence/5-before.txt — BTest > b() FAILED\n`);
  assert.match(verdict(f).out.expected, /5-before\.txt holds no line "BTest > b\(\) FAILED"/);

  writeInto(f.repo, FINDINGS, `${ACCEPT}\nTests ran: .devcycle/evidence/5-before.txt — ATest > a() FAILED\n`);
  assert.equal(verdict(f).out.action, "accepted");
});

test("#809: an accept does not count once the report or its after capture is gone", () => {
  for (const [gone, why] of [[".devcycle/evidence/5-after.txt", /5-after\.txt cannot be read/], [".devcycle/reports/5.md", /reports\/5\.md cannot be read/]]) {
    const f = unreadableTask();
    rmSync(join(f.repo, gone));
    writeInto(f.repo, FINDINGS, ACCEPT);
    const r = verdict(f);
    assert.equal(r.out.reason, "accept without proof that a test ran", gone);
    assert.match(r.out.expected, why);
  }
});

test("#809: a needs-changes verdict on such a run needs no proof", () => {
  const f = unreadableTask();
  writeInto(f.repo, FINDINGS, REJECT);
  assert.equal(verdict(f).out.action, "rejected");
});
