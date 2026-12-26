import "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { closesLines, closingIssues, collectPulls, commitEntries, proseOf, pullNumbersSince, pullsOfCommit, unreleasedCommits } from "../../scripts/release-closing-refs.mjs";
import { runReleaseScript } from "./release-fixture.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/release-closing-refs.mjs", import.meta.url));

test("closingIssues: every GitHub closing keyword form closes, case-insensitively", () => {
  const body = "Closes #1\nfixes #2, Resolved: #3\nFIXED #4\nclose #5";
  assert.deepEqual(closingIssues(body), [1, 2, 3, 4, 5]);
});

test("closingIssues: Refs and bare mentions keep an issue open", () => {
  assert.deepEqual(closingIssues("Refs #395\nsee #12\nrelated to #7"), []);
});

test("closingIssues: a keyword inside a code span or fence is explanation, not a close", () => {
  const body = "Write `Closes #9` to close.\n```\nFixes #10\n```\nCloses #11";
  assert.deepEqual(closingIssues(body), [11]);
});

test("closingIssues: a cross-repo reference and an empty body close nothing here", () => {
  assert.deepEqual(closingIssues("Closes other/repo#3"), []);
  assert.deepEqual(closingIssues(null), []);
});

test("closesLines: ascending and deduplicated", () => {
  assert.deepEqual(closesLines([30, 4, 30, 12]), ["Closes #4", "Closes #12", "Closes #30"]);
});

test("pullNumbersSince: stops at the previous release's prepare line, not this release's own", () => {
  const subjects = [
    "ci: run the required checks on the v0.30.0 release PR",
    "chore(release): prepare v0.30.0",
    "fix(a): later fix (#402)",
    "feat(b): earlier feature (#397)",
    "chore(release): prepare v0.29.0",
    "fix(c): already released (#390)",
  ];
  assert.deepEqual(pullNumbersSince(subjects, "0.30.0"), [402, 397]);
});

test("pullNumbersSince: a subject citing several numbers yields only the trailing PR number", () => {
  assert.deepEqual(pullNumbersSince(["fix: stop bouncing (#384, #383) (#396)"], "0.30.0"), [396]);
});

test("pullNumbersSince: a repo with no earlier release walks the whole log", () => {
  assert.deepEqual(pullNumbersSince(["fix: a (#2)", "feat: b (#1)"], "0.1.0"), [2, 1]);
});


const collector = (opts) => runReleaseScript({ script: SCRIPT, args: ["--version", "0.30.0", "--repo", "o/r"], ...opts });

test("commitEntries: splits sha and subject at the first space and skips blank lines", () => {
  assert.deepEqual(commitEntries("aaa feat: x (#1)\n\nbbb fix: y z\n"), [
    { sha: "aaa", subject: "feat: x (#1)" },
    { sha: "bbb", subject: "fix: y z" },
  ]);
});

test("unreleasedCommits: stops at the previous release's prepare line and keeps this release's own", () => {
  const entries = [
    { sha: "1", subject: "fix: later (#402)" },
    { sha: "2", subject: "chore(release): prepare v0.30.0" },
    { sha: "3", subject: "feat: earlier (#397)" },
    { sha: "4", subject: "chore(release): prepare v0.29.0" },
    { sha: "5", subject: "fix: released (#390)" },
  ];
  assert.deepEqual(unreleasedCommits(entries, "0.30.0").map((e) => e.sha), ["1", "2", "3"]);
  assert.deepEqual(unreleasedCommits(entries, undefined).map((e) => e.sha), ["1"]);
});

test("pullsOfCommit: an associated dev PR wins over the subject's trailing number", () => {
  assert.deepEqual(pullsOfCommit([{ number: 514, base: "dev" }], "feat(triage): recall (#509)"), { numbers: [514], via: "associated" });
});

test("pullsOfCommit: a commit inside a release PR (base main) counts for nothing, subject number included", () => {
  assert.deepEqual(pullsOfCommit([{ number: 515, base: "main" }], "chore(release): v0.36.0 (#515)"), { numbers: [], via: "release-pr" });
});

test("pullsOfCommit: a commit with several dev PRs yields each, and a mixed commit keeps only the dev ones", () => {
  const associated = [{ number: 7, base: "dev" }, { number: 8, base: "main" }, { number: 9, base: "dev" }];
  assert.deepEqual(pullsOfCommit(associated, "fix: z"), { numbers: [7, 9], via: "associated" });
});

test("pullsOfCommit: no association falls back to the subject's trailing number, or to nothing", () => {
  assert.deepEqual(pullsOfCommit([], "fix: a (#12)"), { numbers: [12], via: "subject" });
  assert.deepEqual(pullsOfCommit([], "chore: merge the release back into dev"), { numbers: [], via: "none" });
});

test("collectPulls: deduplicates by PR number in entry order, lists commits with no PR, drops release-PR commits", () => {
  const entries = [
    { sha: "a", subject: "feat: one (#1)" },
    { sha: "b", subject: "fix: one again" },
    { sha: "c", subject: "chore: merge the release back into dev" },
    { sha: "d", subject: "chore(release): prepare v0.30.0" },
  ];
  const table = { a: [{ number: 1, base: "dev" }], b: [{ number: 1, base: "dev" }, { number: 2, base: "dev" }], c: [], d: [{ number: 3, base: "main" }] };
  const { pulls, noPull } = collectPulls("o/r", entries, (_repo, sha) => table[sha]);
  assert.deepEqual(pulls.map((p) => [p.number, p.sha, p.via]), [[1, "a", "associated"], [2, "b", "associated"]]);
  assert.deepEqual(noPull, [{ sha: "c", subject: "chore: merge the release back into dev" }]);
});

test("proseOf: code spans and fences are removed", () => {
  assert.equal(proseOf("a `Closes #1` b\n```\nFixes #2\n```\nc"), "a  b\n\nc");
  assert.equal(proseOf(null), "");
});

test("CLI: a PR whose squash subject ends in an issue number is found through the commit's association", () => {
  const result = collector({
    log: ["chore(release): prepare v0.30.0", "feat(triage): recall (#509)", "chore(release): prepare v0.29.0"],
    associated: { "feat(triage): recall (#509)": [{ number: 514, base: "dev" }] },
    bodies: { 514: "Closes #509", 509: "Closes #1" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "Closes #509\n");
  assert.equal(result.stderr, "");
});

test("CLI: a commit carried in by the previous release PR does not re-read that PR's Closes list", () => {
  const result = collector({
    log: ["chore: merge the release back into dev", "feat: shipped last time (#515)", "chore(release): prepare v0.29.0"],
    associated: { "feat: shipped last time (#515)": [{ number: 515, base: "main" }] },
    bodies: { 515: "Closes #481" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
});

test("CLI: with no association the subject's number is read, and an issue number is named on stderr, not silent", () => {
  const result = collector({
    log: ["chore(release): prepare v0.30.0", "fix: newer (#402)", "feat: older (#397)", "feat: the last release itself (#395)", "chore(release): prepare v0.29.0", "fix: already shipped (#390)"],
    bodies: { 402: "Closes #395\nRefs #400", 397: "Fixes #380", 390: "Closes #1" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "Closes #380\nCloses #395\n");
  assert.match(result.stderr, /no pull request #395 for "feat: the last release itself \(#395\)"/);
});

test("CLI: a commit linked to a merged and an open PR yields only the merged PR's issues", () => {
  const result = collector({
    log: ["chore: merge the release back into dev", "chore(release): prepare v0.29.0"],
    associated: { "chore: merge the release back into dev": [{ number: 781, base: "dev" }, { number: 783, base: "dev", merged: false }] },
    bodies: { 781: "Closes #540", 783: "Closes #734" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "Closes #540\n");
});

test("CLI: a commit linked only to unmerged PRs falls back to its subject's number, an open release PR included", () => {
  const result = collector({
    log: ["fix: a (#12)", "fix: b (#13)", "chore(release): prepare v0.29.0"],
    associated: {
      "fix: a (#12)": [{ number: 783, base: "dev", merged: false }],
      "fix: b (#13)": [{ number: 790, base: "main", merged: false }],
    },
    bodies: { 12: "Closes #1", 13: "Closes #2", 783: "Closes #734", 790: "Closes #735" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "Closes #1\nCloses #2\n");
});

test("CLI: a PR that closes nothing prints nothing", () => {
  const result = collector({ log: ["fix: x (#5)", "chore(release): prepare v0.29.0"], bodies: { 5: "Refs #1" } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
});

test("CLI: a missing --version is refused", () => {
  const result = spawnSync("node", [SCRIPT, "--repo", "o/r"], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--version/);
});
