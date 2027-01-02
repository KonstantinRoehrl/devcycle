// src/merge/readiness.mjs and findAnyPull: which pull request a merge is about, and everything it still needs.
import test from "node:test";
import assert from "node:assert/strict";
import { findAnyPull } from "../../src/merge/pull-request.mjs";
import { allowedMethods, judge, readFacts } from "../../src/merge/readiness.mjs";
import { commitAll, writeInto } from "./helpers.mjs";
import { aCheck, git, github, openFixture, openPull, pullOf } from "./after-merge-fixture.mjs";

const check = (change = {}) => ({ name: "test", workflow: "CI", event: "pull_request", result: "passed", outcome: "SUCCESS", url: "https://ci/1", required: false, superseded: false, ...change });
const facts = (change = {}) => ({
  number: 7, title: "feat: a", url: "https://github.com/o/r/pull/7", state: "OPEN", draft: false, base: "dev", head: "feat/x", headOid: "a".repeat(40),
  crossRepository: false, commitCount: 1, changedFiles: 1, mergeable: "MERGEABLE", mergeState: "CLEAN", reviewDecision: null, approvedBy: [], rejectedBy: [],
  mergeQueue: false, mayMerge: true, repoMethods: ["squash", "merge", "rebase"], rules: [], checks: [check()], ...change,
});
const pullRule = (parameters) => ({ type: "pull_request", parameters });
const requires = (...names) => ({ type: "required_status_checks", parameters: { required_status_checks: names.map((context) => ({ context })) } });
const kinds = (change) => judge(facts(change)).map(({ kind }) => kind);

for (const [what, change] of [
  ["everything passed", {}],
  ["no check ran and nobody reviewed it", { checks: [] }],
  ["the repo has receive hooks", { mergeState: "HAS_HOOKS" }],
  ["an optional check was skipped", { checks: [check(), check({ name: "docs", outcome: "SKIPPED" })] }],
  ["an older run failed and a newer one passed", { mergeState: "UNSTABLE", checks: [check({ result: "failed", outcome: "CANCELLED", superseded: true }), check()] }],
  ["the rules cannot be read and GitHub calls it clean", { rules: null }],
  ["a required check has reported", { rules: [requires("test")], checks: [check({ required: true })] }],
]) test(`ready: ${what}`, () => assert.deepEqual(judge(facts(change)), []));

for (const [what, change, kind, text] of [
  ["a draft", { draft: true, mergeState: "BLOCKED" }, "draft", /draft/],
  ["a conflict", { mergeable: "CONFLICTING", mergeState: "DIRTY" }, "conflict", /dev/],
  ["an outdated branch", { mergeState: "BEHIND" }, "behind", /dev/],
  ["a failed optional check", { mergeState: "UNSTABLE", checks: [check({ result: "failed", outcome: "FAILURE" })] }, "check-failed", /test/],
  ["a running check", { mergeState: "UNSTABLE", checks: [check({ result: "running", outcome: "IN_PROGRESS" })] }, "check-running", /test/],
  ["a check result this script does not know", { checks: [check({ result: "unknown", outcome: "ODD" })] }, "check-unknown", /ODD/],
  ["a required check that has not reported", { mergeState: "BLOCKED", rules: [requires("CI passed")] }, "check-missing", /CI passed/],
  ["a missing approval", { mergeState: "BLOCKED", reviewDecision: "REVIEW_REQUIRED" }, "review-missing", /approv/],
  ["a requested change where no review is required", { rejectedBy: ["bob"] }, "changes-requested", /bob/],
  ["no right to merge", { mayMerge: false }, "permission", /write access/],
  ["no method left", { repoMethods: ["merge"], rules: [pullRule({ allowed_merge_methods: ["squash"] })] }, "method", /method/],
  ["a merge queue", { mergeQueue: true }, "merge-queue", /queue/],
  ["a block GitHub gives no reason for", { mergeState: "BLOCKED", rules: [{ type: "required_signatures" }] }, "blocked", /required_signatures/],
  ["a block with rules that cannot be read", { mergeState: "BLOCKED", rules: null }, "blocked", /cannot be read/],
  ["a block only an optional check could explain", { mergeState: "BLOCKED", checks: [check({ result: "failed", outcome: "FAILURE" })] }, "blocked", /block/],
  ["a state GitHub is still working out", { mergeState: "UNKNOWN" }, "unknown", /again/],
  ["a mergeability it is still working out", { mergeable: "UNKNOWN" }, "unknown", /again/],
  ["a state this script does not know", { mergeState: "ODD" }, "unknown", /ODD/],
  ["an unstable state nothing listed explains", { mergeState: "UNSTABLE" }, "unknown", /not passing/],
]) test(`not ready: ${what}`, () => {
  const found = judge(facts(change)).find((each) => each.kind === kind);
  assert.ok(found, `${kind} is missing from ${kinds(change)}`);
  assert.match(found.text, text);
});

test("every reason is listed at once, a failed check with its link, and a superseded one not at all", () => {
  const all = judge(facts({ draft: true, mergeState: "BLOCKED", rejectedBy: ["bob"], checks: [
    check({ result: "failed", outcome: "FAILURE" }), check({ name: "old", result: "failed", outcome: "FAILURE", superseded: true })] }));
  assert.deepEqual(all.map(({ kind }) => kind).sort(), ["changes-requested", "check-failed", "draft"]);
  assert.equal(all.find(({ kind }) => kind === "check-failed").url, "https://ci/1");
});

test("the methods are what the repo and every rule on the branch allow", () => {
  const of = (change) => allowedMethods(facts(change));
  assert.deepEqual(of({}), ["squash", "merge", "rebase"]);
  assert.deepEqual(of({ rules: [pullRule({ allowed_merge_methods: ["squash", "merge"] }), pullRule({ allowed_merge_methods: ["merge", "rebase"] })] }), ["merge"]);
  assert.deepEqual(of({ rules: [{ type: "required_linear_history" }] }), ["squash", "rebase"]);
  assert.deepEqual(of({ rules: [pullRule({})], repoMethods: ["rebase"] }), ["rebase"]);
});

const read = (f, wait = () => {}) => readFacts({ checkout: f.clone, number: 7, wait });

test("the facts come from every page, and each check's newest run is told from older ones", () => {
  const f = openFixture();
  const gh = github(f, { rules: [requires("CI passed")], pulls: [openPull(f, {
    reviews: [{ state: "APPROVED", author: { login: "ann" } }, { state: "DISMISSED", author: { login: "cy" } }, { state: "CHANGES_REQUESTED", author: { login: "bob" } }],
    checks: [aCheck({ run: 1, conclusion: "CANCELLED" }), aCheck({ run: 2 }), aCheck({ run: 2, name: "lint", status: "IN_PROGRESS", conclusion: null }),
      aCheck({ run: 1, event: "push", conclusion: "FAILURE" }), { __typename: "StatusContext", context: "deploy", state: "PENDING", targetUrl: "https://d/1", isRequired: true }],
  })] });
  const { facts: got } = read(f);
  assert.deepEqual([got.approvedBy, got.rejectedBy, got.headOid, got.base, got.head, got.mayMerge], [["ann"], ["bob"], f.headOid, "dev", "feat/x", true]);
  assert.deepEqual(got.checks.map((c) => [c.name, c.event, c.result, c.superseded]), [
    ["test", "pull_request", "failed", true], ["test", "pull_request", "passed", false], ["lint", "pull_request", "running", false],
    ["test", "push", "failed", false], ["deploy", null, "running", false]]);
  assert.equal(got.rules.length, 1);
  for (const args of gh.calls().filter(([area]) => area === "api")) assert.equal(args[args.indexOf("--hostname") + 1], "github.com");
  assert.match(gh.calls().find((args) => args[1] === "graphql").join(" "), /writersOnly:\s*true/, "GitHub leaves out reviews by people without write access");
});

test("a failed run is not superseded by another workflow file that has the same name and job", () => {
  const f = openFixture();
  github(f, { pulls: [openPull(f, { mergeStateStatus: "UNSTABLE", checks: [aCheck({ run: 1, file: "a.yml", conclusion: "FAILURE" }), aCheck({ run: 2, file: "b.yml" })] })] });
  const { facts: got } = read(f);
  assert.deepEqual(got.checks.map((c) => [c.result, c.superseded]), [["failed", false], ["passed", false]]);
  assert.deepEqual(judge(got).map(({ kind }) => kind), ["check-failed"]);
});

test("checks of another commit than the latest one are never judged", () => {
  const f = openFixture();
  github(f, { pulls: [openPull(f, { lastCommit: "b".repeat(40) })] });
  const got = read(f);
  assert.equal(got.facts, undefined);
  assert.match(got.reason, /latest commit/);
});

test("no check at all, and rules that cannot be read, are facts and no failure", () => {
  const f = openFixture();
  github(f, { rules: null, pulls: [openPull(f, { checks: null })] });
  const { facts: got } = read(f);
  assert.deepEqual([got.checks, got.rules], [[], null]);
});

test("a state GitHub is still working out is asked for again, and stays unknown when it does not settle", () => {
  const f = openFixture();
  const gh = github(f, { pulls: [openPull(f, { settles: ["UNKNOWN", "UNKNOWN"] })] });
  let waits = 0;
  assert.equal(read(f, () => { waits += 1; }).facts.mergeState, "CLEAN");
  assert.equal(waits, 2);
  gh.set({ pulls: [openPull(f, { mergeStateStatus: "UNKNOWN" })] });
  assert.equal(read(f).facts.mergeState, "UNKNOWN");
});

test("a gh that cannot answer, and a user without write access, are told apart", () => {
  const f = openFixture();
  const gh = github(f, { pulls: [openPull(f)], repo: { viewerPermission: "READ", squashMergeAllowed: null, mergeCommitAllowed: null, rebaseMergeAllowed: null } });
  assert.deepEqual(judge(read(f).facts).map(({ kind }) => kind), ["permission"]);
  gh.set({ down: true });
  assert.match(read(f).reason, /not logged in/);
});

const find = (f, more = {}) => findAnyPull({ checkout: f.clone, ...more });
const state = (f, branch) => writeInto(f.clone, ".devcycle/state.md", `# devcycle state\n- format: 3\n- stage: done\n- branch: ${branch} (cut from dev at abc1234)\n`);

test("an open pull request goes before a merged one of the same branch", () => {
  const f = openFixture();
  github(f, { pulls: [pullOf(f, { number: 5, mergeCommit: { oid: f.headOid } }), openPull(f)] });
  assert.deepEqual(find(f), { number: 7, state: "OPEN" });
  assert.deepEqual(find(f, { number: 5 }), { number: 5, state: "MERGED" });
});

test("two branches with a pull request each ask for the number, and a given branch counts alone", () => {
  const f = openFixture();
  git(f.clone, "branch", "feat/y", "origin/dev");
  const other = git(f.clone, "rev-parse", "feat/y");
  github(f, { pulls: [openPull(f), pullOf(f, { number: 5, headRefName: "feat/y", headRefOid: other, mergeCommit: { oid: other } })] });
  state(f, "feat/y");
  assert.deepEqual(find(f).candidates.map((c) => c.number).sort(), [5, 7]);
  assert.deepEqual(find(f, { branch: "feat/y" }), { number: 5, state: "MERGED" });
});

test("an open pull request counts with unpushed commits here or newer ones there, and not when a fork reuses the name", () => {
  const f = openFixture();
  const gh = github(f, { pulls: [openPull(f)] });
  const pushed = f.headOid;
  writeInto(f.clone, "b.txt", "b\n");
  commitAll(f.clone, "feat: b");
  assert.deepEqual(find(f), { number: 7, state: "OPEN" }, "a commit not pushed yet");
  const ahead = git(f.clone, "rev-parse", "feat/x");
  git(f.clone, "reset", "-q", "--hard", pushed);
  gh.set({ pulls: [openPull(f, { headRefOid: ahead, commits: [{ oid: pushed }, { oid: ahead }] })] });
  assert.deepEqual(find(f), { number: 7, state: "OPEN" }, "a commit not pulled yet");
  const foreign = "b".repeat(40);
  gh.set({ pulls: [openPull(f, { isCrossRepository: true, headRefOid: foreign, commits: [{ oid: foreign }] })] });
  assert.match(find(f).reason, /number/);
  git(f.clone, "switch", "-q", "--detach");
  git(f.clone, "branch", "-D", "feat/x");
  assert.match(find(f, { branch: "feat/x" }).reason, /number/, "no branch here to compare it with");
});

test("an open pull request whose head moved past the local tip counts, even when GitHub does not list that tip", () => {
  const f = openFixture();
  git(f.origin, "checkout", "-q", "feat/x");
  writeInto(f.origin, "c.txt", "c\n");
  commitAll(f.origin, "chore: applied suggestion");
  const headRefOid = git(f.origin, "rev-parse", "HEAD");
  git(f.origin, "checkout", "-q", "main");
  git(f.origin, "update-ref", "refs/pull/7/head", headRefOid);
  github(f, { pulls: [openPull(f, { headRefOid, commits: [{ oid: headRefOid }] })] });
  assert.deepEqual(find(f), { number: 7, state: "OPEN" });
});

test("a local tip the base already holds is not a commit of the pull request", () => {
  const f = openFixture();
  git(f.clone, "reset", "-q", "--hard", "origin/dev");
  github(f, { pulls: [openPull(f)] });
  assert.match(find(f).reason, /number/);
});

function withoutBranch() {
  const f = openFixture();
  git(f.clone, "switch", "-q", "--detach");
  git(f.clone, "branch", "-D", "feat/x");
  return f;
}
const unrelated = "b".repeat(40);

test("with no local branch, an open pull request of that name is not taken", () => {
  const f = withoutBranch();
  github(f, { pulls: [openPull(f, { headRefOid: unrelated })] });
  assert.match(find(f, { branch: "feat/x" }).reason, /number/);
});

test("with no local branch, a fork's merged pull request of that name is not taken", () => {
  const f = withoutBranch();
  github(f, { pulls: [pullOf(f, { isCrossRepository: true, headRefOid: unrelated })] });
  assert.match(find(f, { branch: "feat/x" }).reason, /number/);
});

test("with no local branch, the merged pull request is found beside an open one that reuses the name", () => {
  const f = withoutBranch();
  github(f, { pulls: [pullOf(f, { number: 5, mergeCommit: { oid: f.headOid } }), openPull(f, { headRefOid: unrelated })] });
  assert.deepEqual(find(f, { branch: "feat/x" }), { number: 5, state: "MERGED" });
});

test("nothing found, a protected branch and a closed pull request", () => {
  const f = openFixture();
  const gh = github(f, { pulls: [] });
  assert.match(find(f).reason, /number/);
  assert.match(find(f, { branch: "dev" }).reason, /dev/);
  gh.set({ pulls: [openPull(f, { state: "CLOSED" })] });
  assert.deepEqual(find(f, { number: 7 }), { number: 7, state: "CLOSED" });
});
