import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TIER_RANK, isDocsOnly, decideTier, reuseKey, parseShardName, findReusableRun } from "../../scripts/ci-changes.mjs";
import { PREPARE_SUBJECT } from "../../scripts/release-closing-refs.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { cleanEnv, commitAll, makeFakeBin, makeRepo, sh, writeInto } from "./helpers.mjs";
import { read, parseJobs } from "./workflow-yaml.mjs";

const TREE = "1f4d5d3c".padEnd(40, "0");
const OTHER = "2e394b0b".padEnd(40, "0");
const base = { event: "pull_request", ref: "refs/pull/9/merge", baseRef: "dev", headSubject: "feat: x", changedPaths: ["scripts/a.mjs"] };

test("the tiers rank full above pr", () => {
  assert.deepEqual({ ...TIER_RANK }, { pr: 1, full: 2 });
  assert.ok(Object.isFrozen(TIER_RANK));
});

// release-pr.yml's job condition cannot import the owner, so its literal is held to it here.
test("release-pr.yml starts on the subject the release scripts look for", () => {
  const literal = read(".github/workflows/release-pr.yml").match(/startsWith\(github\.event\.head_commit\.message, '([^']+)'\)/)?.[1];
  assert.equal(literal, PREPARE_SUBJECT);
});

test("only Markdown outside tests/ counts as docs-only", () => {
  assert.equal(isDocsOnly(["README.md", "docs/decisions/README.md", ".claude/skills/release/SKILL.md"]), true);
  assert.equal(isDocsOnly(["README.md", "scripts/a.mjs"]), false);
  assert.equal(isDocsOnly(["tests/fixtures/x.md"]), false);
  assert.equal(isDocsOnly(["docs/img.png"]), false);
  assert.equal(isDocsOnly([]), false, "an empty diff is not proof that nothing Windows-relevant changed");
});

test("schedule, dispatch, a PR into main, a push to main and a prepare subject run the full tier", () => {
  for (const over of [
    { event: "schedule", changedPaths: null },
    { event: "workflow_dispatch", changedPaths: null },
    { baseRef: "main" },
    { event: "push", ref: "refs/heads/main", baseRef: "", changedPaths: ["README.md"] },
    { headSubject: "chore(release): prepare v0.42.0", changedPaths: ["CHANGELOG.md"] },
    { event: "push", ref: "refs/heads/dev", baseRef: "", headSubject: "chore(release): prepare v0.42.0 (#580)", changedPaths: ["CHANGELOG.md"] },
  ]) assert.equal(decideTier({ ...base, ...over }), "full", JSON.stringify(over));
});

test("a code change runs the pr tier, a docs-only change skips, and an unknown diff base runs", () => {
  assert.equal(decideTier(base), "pr");
  assert.equal(decideTier({ ...base, changedPaths: ["workflows/lib/platform.js"] }), "pr");
  assert.equal(decideTier({ ...base, changedPaths: ["tests/unit/x.test.mjs"] }), "pr");
  assert.equal(decideTier({ ...base, changedPaths: [".nvmrc"] }), "pr");
  assert.equal(decideTier({ ...base, changedPaths: ["README.md", "docs/a.md"] }), "skip");
  assert.equal(decideTier({ ...base, event: "push", ref: "refs/heads/dev", baseRef: "", changedPaths: null }), "pr");
});

test("a run vouches for its tree only when it ran the tree's own workflow file", () => {
  assert.equal(reuseKey({ treeSha: TREE, workflowBlobRun: "abc", workflowBlobTree: "abc" }), TREE);
  assert.equal(reuseKey({ treeSha: TREE, workflowBlobRun: "abc", workflowBlobTree: "def" }), "no-reuse");
  assert.equal(reuseKey({ treeSha: TREE, workflowBlobRun: "", workflowBlobTree: "" }), "no-reuse");
});

test("a shard name parses with or without the caller job's prefix, and nothing else parses", () => {
  const want = { tier: "full", index: 2, total: 3, key: TREE };
  assert.deepEqual(parseShardName(`Windows unit tests (full, 2/3, tree ${TREE})`), want);
  assert.deepEqual(parseShardName(`validate / Windows unit tests (full, 2/3, tree ${TREE})`), want);
  assert.deepEqual(parseShardName("Windows unit tests (pr, 1/3, tree no-reuse)"), { tier: "pr", index: 1, total: 3, key: "no-reuse" });
  assert.equal(parseShardName("Unit tests pass on Windows"), null);
  assert.equal(parseShardName(`Windows unit tests (slow, 1/3, tree ${TREE})`), null);
});

const NOW = new Date("2026-12-12T12:00:00Z");
const shards = (tier, key, conclusions) => conclusions.map((conclusion, i) => ({ name: `Windows unit tests (${tier}, ${i + 1}/${conclusions.length}, tree ${key})`, conclusion }));
const run = (jobs, createdAt = "2026-12-11T12:00:00Z", url = "https://x/runs/1") => ({ url, createdAt, jobs });

test("a run is reused only when every shard of one tier at or above the needed one passed on this tree", () => {
  const green = run(shards("full", TREE, ["success", "success", "success"]));
  assert.deepEqual(findReusableRun({ runs: [green], tier: "pr", treeSha: TREE, now: NOW }), { url: "https://x/runs/1" });
  assert.deepEqual(findReusableRun({ runs: [green], tier: "full", treeSha: TREE, now: NOW }), { url: "https://x/runs/1" });
  const prOnly = run(shards("pr", TREE, ["success", "success", "success"]));
  assert.equal(findReusableRun({ runs: [prOnly], tier: "full", treeSha: TREE, now: NOW }), null, "a pr-tier run vouched for the full tier");
  assert.equal(findReusableRun({ runs: [run(shards("full", OTHER, ["success", "success", "success"]))], tier: "pr", treeSha: TREE, now: NOW }), null);
  assert.equal(findReusableRun({ runs: [run(shards("full", TREE, ["success", "failure", "success"]))], tier: "pr", treeSha: TREE, now: NOW }), null);
  assert.equal(findReusableRun({ runs: [run(shards("full", TREE, ["success", "success", "success"]).slice(0, 2))], tier: "pr", treeSha: TREE, now: NOW }), null, "a run missing a shard vouched for the tree");
  assert.equal(findReusableRun({ runs: [run(shards("full", "no-reuse", ["success", "success", "success"]))], tier: "pr", treeSha: TREE, now: NOW }), null);
});

test("a run older than 14 days is never reused", () => {
  const old = run(shards("full", TREE, ["success", "success", "success"]), "2026-11-27T11:59:59Z");
  assert.equal(findReusableRun({ runs: [old], tier: "pr", treeSha: TREE, now: NOW }), null);
  assert.ok(findReusableRun({ runs: [old], tier: "pr", treeSha: TREE, now: NOW, maxAgeDays: 20 }));
});

const CLI = fileURLToPath(new URL("../../scripts/ci-changes.mjs", import.meta.url));
const OWN = { full_name: "o/r" };
const FORK = { full_name: "fork/r" };

// Run 7 is the run asking, listed first and green, so a lookup that does not drop it reuses itself.
// FAKE_RUNS lists the others, under the FAKE_SOURCE workflow; asking for FAKE_NO_JOBS_FOR's jobs fails
// the whole lookup.
const FAKE_GH = makeFakeBin("gh", `
if (process.env.FAKE_GH_DOWN) process.exit(1);
const path = process.argv[3];
if (path.includes("/runs/" + process.env.FAKE_NO_JOBS_FOR + "/")) process.exit(1);
const listed = (run) => ({ ...run, html_url: "https://x/runs/" + run.id, created_at: new Date().toISOString() });
const runs = [{ id: 7, head_repository: ${JSON.stringify(OWN)} }, ...JSON.parse(process.env.FAKE_RUNS)];
process.stdout.write(JSON.stringify(path.includes("/attempts/1/jobs")
  ? { jobs: JSON.parse(process.env.FAKE_JOBS) }
  : { workflow_runs: path.includes("/" + (process.env.FAKE_SOURCE || "validate.yml") + "/") ? runs.map(listed) : [] }));
`);

const revParse = (dir, rev) => sh("git", ["rev-parse", rev], { cwd: dir, env: cleanEnv() }).trim();

// The jobs of a green full-tier run for the tree of each rev.
const greenTrees = (dir, ...revs) => JSON.stringify(revs.flatMap((rev) => shards("full", revParse(dir, `${rev}^{tree}`), ["success"])));

// One push: a commit adding `path`, with the shas before and after it.
function push(dir, path, subject = "feat: x") {
  const before = revParse(dir, "HEAD");
  writeInto(dir, path, "x\n");
  commitAll(dir, subject);
  return { dir, before, after: revParse(dir, "HEAD") };
}

// A checkout as the changes job sees it: validate.yml committed, then one push adding `path`.
function checkout(path, subject) {
  const dir = makeRepo();
  writeInto(dir, ".github/workflows/validate.yml", "name: Validate\n");
  commitAll(dir, "ci: add validate");
  return push(dir, path, subject);
}

// Runs the CLI as a push to dev, with a green full-tier run of the checked-out tree on offer.
function changes({ dir, after }, over = {}) {
  const scratch = makeTempDir("devcycle-ci-changes-");
  const output = join(scratch, "output");
  const summary = join(scratch, "summary");
  writeFileSync(output, "");
  writeFileSync(summary, "");
  const result = spawnSync(process.execPath, [CLI], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...cleanEnv(), PATH: `${FAKE_GH}${delimiter}${process.env.PATH}`, FAKE_JOBS: greenTrees(dir, "HEAD"),
      FAKE_RUNS: JSON.stringify([{ id: 1, head_repository: OWN }]),
      EVENT: "push", REF: "refs/heads/dev", BASE_REF: "", BASE_SHA: "", HEAD_SHA: after, WORKFLOW_SHA: after,
      GH_REPO: "o/r", GITHUB_RUN_ID: "7", GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, ...over,
    },
  });
  assert.equal(result.status, 0, result.stderr);
  const outputs = Object.fromEntries(readFileSync(output, "utf8").split("\n").filter(Boolean).map((line) => line.split("=")));
  return { outputs, summary: readFileSync(summary, "utf8") };
}

test("the CLI skips Windows and links the other run that already passed this tree", () => {
  const repo = checkout("scripts/a.mjs");
  const { outputs, summary } = changes(repo);
  assert.deepEqual(outputs, { tier: "pr", windows: "skip", "reuse-key": revParse(repo.dir, "HEAD^{tree}") });
  assert.match(summary, /already passed them in https:\/\/x\/runs\/1/);
});

// A fork's run executes the fork's own validate.yml, so it can name a passing shard after any tree.
test("the CLI reuses only this repository's runs, and never asks for another's jobs", () => {
  const repo = checkout("scripts/a.mjs");
  // A deleted fork lists as a null head repository.
  for (const head of [FORK, null, undefined]) {
    const { outputs, summary } = changes(repo, { FAKE_RUNS: JSON.stringify([{ id: 2, head_repository: head }]) });
    assert.deepEqual([outputs.windows, summary], ["run", ""], `head_repository: ${JSON.stringify(head)}`);
  }
  const both = changes(repo, { FAKE_RUNS: JSON.stringify([{ id: 2, head_repository: FORK }, { id: 1, head_repository: OWN }]), FAKE_NO_JOBS_FOR: "2" });
  assert.equal(both.outputs.windows, "skip");
  assert.match(both.summary, /https:\/\/x\/runs\/1\n/);
});

// Release calls validate.yml, so a release's Windows shards are listed under Release's own file.
test("the CLI reuses a run of the Release workflow", () => {
  assert.equal(changes(checkout("scripts/a.mjs"), { FAKE_SOURCE: "bump-version.yml" }).outputs.windows, "skip");
});

test("the CLI does not let a pr-tier run vouch for a full-tier event", () => {
  const repo = checkout("scripts/a.mjs");
  const tree = revParse(repo.dir, "HEAD^{tree}");
  const dispatch = (ran) => changes(repo, { EVENT: "workflow_dispatch", FAKE_JOBS: JSON.stringify(shards(ran, tree, ["success"])) }).outputs.windows;
  assert.equal(dispatch("pr"), "run");
  assert.equal(dispatch("full"), "skip");
});

test("the CLI runs the full tier for a prepare subject, a push to main and a PR into main", () => {
  const release = checkout("CHANGELOG.md", "chore(release): prepare v0.1.0");
  assert.equal(changes(release, { EVENT: "pull_request", BASE_REF: "dev", BASE_SHA: release.before }).outputs.tier, "full", "head subject");
  const docs = checkout("docs/a.md");
  assert.equal(changes(docs, { REF: "refs/heads/main" }).outputs.tier, "full", "ref");
  assert.equal(changes(docs, { EVENT: "pull_request", BASE_REF: "main", BASE_SHA: docs.before }).outputs.tier, "full", "base ref");
});

test("the CLI runs Windows when the lookup fails or the executed workflow file is unknown", () => {
  const repo = checkout("scripts/a.mjs");
  const down = changes(repo, { FAKE_GH_DOWN: "1" });
  assert.deepEqual([down.outputs.windows, down.summary], ["run", ""]);
  // `git rev-parse :<path>` reads the index, so an empty sha would otherwise match the tree's own file.
  const unknown = changes(repo, { WORKFLOW_SHA: "" }).outputs;
  assert.deepEqual([unknown.windows, unknown["reuse-key"]], ["run", "no-reuse"]);
});

// validate.yml cancels the previous push's run, so what that push brought may never have passed Windows.
test("a docs-only push runs Windows when the code pushed before it never passed there", () => {
  const code = checkout("scripts/a.mjs");
  const docs = push(code.dir, "docs/a.md");
  const { outputs } = changes(docs, { FAKE_JOBS: greenTrees(code.dir, code.before) });
  assert.deepEqual([outputs.tier, outputs.windows], ["pr", "run"]);
});

test("consecutive docs-only pushes after a green code push start no Windows run", () => {
  const code = checkout("scripts/a.mjs");
  // The older tree is green too: a diff from it, rather than from the newest green one, counts the code.
  const FAKE_JOBS = greenTrees(code.dir, code.before, code.after);
  for (const path of ["docs/a.md", "docs/b.md"]) {
    const { outputs, summary } = changes(push(code.dir, path), { FAKE_JOBS });
    assert.deepEqual([outputs.tier, outputs.windows], ["skip", "skip"], path);
    assert.match(summary, /only Markdown changed since a tree that passed them in https:\/\/x\/runs\/1/);
  }
});

test("a docs-only push runs Windows when no earlier tree has a green result to diff from", () => {
  const docs = checkout("docs/a.md");
  for (const over of [{ FAKE_RUNS: "[]" }, { FAKE_GH_DOWN: "1" }]) {
    const { outputs } = changes(docs, over);
    assert.deepEqual([outputs.tier, outputs.windows], ["pr", "run"], JSON.stringify(over));
  }
});

test("the CLI diffs a PR from its base, and counts both sides of a rename", () => {
  const docs = checkout("docs/a.md");
  const pr = changes(docs, { EVENT: "pull_request", BASE_REF: "dev", BASE_SHA: docs.before }).outputs;
  assert.deepEqual([pr.tier, pr.windows], ["skip", "skip"]);

  const code = checkout("scripts/a.mjs");
  sh("git", ["mv", "scripts/a.mjs", "a.md"], { cwd: code.dir, env: cleanEnv() });
  commitAll(code.dir, "docs: move");
  const renamed = changes({ dir: code.dir, after: revParse(code.dir, "HEAD") }, { FAKE_JOBS: greenTrees(code.dir, code.after) }).outputs;
  assert.equal(renamed.tier, "pr", "a code file renamed to Markdown read as docs-only");
});

test("validate.yml: the changes job runs on every event with actions: read, and Windows runs only when it says so", () => {
  const jobs = parseJobs(read(".github/workflows/validate.yml"));
  const changesJob = jobs.changes?.join("\n");
  assert.ok(changesJob, "validate.yml has no changes job");
  assert.ok(!/^ {4}if:/m.test(changesJob), "the changes job is skipped on some event");
  assert.match(changesJob, /^ {6}actions: read$/m, "the tree lookup has no actions: read");
  assert.doesNotMatch(changesJob, /reused-run/, "an output no job reads");
  for (const out of ["tier", "windows", "reuse-key"]) assert.match(changesJob, new RegExp(`^ {6}${out}: \\$\\{\\{ steps\\.\\w+\\.outputs\\.${out} \\}\\}$`, "m"), out);
  assert.match(changesJob, /run: node scripts\/ci-changes\.mjs$/m);
  assert.ok(!/^ +(?:- )?run:.*\$\{\{/m.test(changesJob), "the changes job interpolates an expression into a shell command");
  const windows = jobs.windows.join("\n");
  assert.match(windows, /^ {4}needs: changes$/m);
  assert.match(windows, /^ {4}if: needs\.changes\.outputs\.windows == 'run'$/m);
  const gate = jobs["ci-passed"].join("\n");
  assert.match(gate, /WINDOWS_REQUIRED: \$\{\{ needs\.changes\.outputs\.windows == 'run' \}\}/);
});
