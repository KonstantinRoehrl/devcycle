// Structural, deterministic checks against the two release workflows that had no suite,
// back-merge.yml and bump-version.yml, and against validate.yml's PR-only report steps (validate.yml's
// `CI passed` gate is pinned in ci-gate.test.mjs). Raw text plus regex, no YAML parser, no workflow
// execution (workflow-yaml.mjs). For the release workflows, what these pin is the contract: back-merge
// goes through one PR that merges itself and is red only on a genuine conflict; Release refuses to
// re-tag.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { read, parseJobs } from "./workflow-yaml.mjs";

const BACK_MERGE = ".github/workflows/back-merge.yml";
const RELEASE = ".github/workflows/bump-version.yml";
const VALIDATE = ".github/workflows/validate.yml";

test("back-merge: a conflict aborts the half-done merge before escalating", () => {
  // The conflict path is what follows the trial merge's `if` block; the success path aborts too.
  const conflict = read(BACK_MERGE).split(/^( +)if git merge [^\n]*\n[\s\S]*?^\1fi$/m)[2];
  assert.ok(conflict, "no `if git merge … fi` block — the conflict path cannot be located");
  const abortAt = conflict.indexOf("git merge --abort");
  const errorAt = conflict.indexOf("::error::");
  assert.ok(abortAt !== -1, "no `git merge --abort` — a conflicted merge would be left in the tree");
  assert.ok(errorAt !== -1, "no `::error::` escalation on the conflict path");
  assert.ok(abortAt < errorAt, "`git merge --abort` must run before the escalation, not after");
});

test("back-merge: a clean run exits 0 without touching anything when dev already has main", () => {
  const yaml = read(BACK_MERGE);
  assert.match(
    yaml,
    /behind=\$\(git rev-list --count origin\/dev\.\.origin\/main\)/,
    "no behind-count — the workflow cannot tell an already-merged dev from a stale one"
  );
  assert.match(yaml, /if \[ "\$behind" -eq 0 \]; then[\s\S]{0,200}?exit 0/, "no early exit 0 on behind=0");
});

test("back-merge: permissions are least-privilege — read at the top, elevated only on the job", () => {
  const yaml = read(BACK_MERGE);
  assert.match(yaml, /^permissions:\n {2}contents: read$/m, "top-level permissions are not `contents: read`");
  const job = parseJobs(yaml)["back-merge"];
  assert.ok(job, "no `back-merge` job found");
  const body = job.join("\n");
  assert.match(body, /^ {6}contents: write/m, "the job does not elevate to `contents: write`, which enabling auto-merge needs");
  assert.match(body, /^ {6}pull-requests: write/m, "the job cannot open the back-merge PR or enable auto-merge on it");
});

test("back-merge: concurrent runs queue rather than cancel each other", () => {
  const yaml = read(BACK_MERGE);
  assert.match(yaml, /^concurrency:\n {2}group: back-merge\n {2}cancel-in-progress: false$/m,
    "back-merge has no serialized concurrency group — a cancelled merge could leave dev behind");
});

test("back-merge: opens one main-into-dev PR and enables auto-merge with a merge commit, never pushing", () => {
  const yaml = read(BACK_MERGE);
  assert.doesNotMatch(yaml, /git push/, "back-merge still pushes to dev");
  assert.equal((yaml.match(/gh pr create --base dev --head main/g) ?? []).length, 1);
  assert.match(yaml, /OPEN=\$\(gh pr list --base dev --head main --state open/, "a second run would open a second PR");
  assert.match(yaml, /gh pr merge "\$PR" --auto --merge/);
});

// Replays the lookup: gh lists the newest PRs first, cuts them to `--limit` (30 by default), keeps
// only the `--json` fields and applies `--jq`.
function pickBackMergePr(openPrs) {
  const lookup = read(BACK_MERGE).match(/OPEN=\$\(gh pr list ([^\n]*?) --json (\S+) --jq '([^']*)'\)/);
  assert.ok(lookup, "no `OPEN=$(gh pr list … --json … --jq '…')` lookup found");
  const [, flags, fields, expression] = lookup;
  const limit = Number(flags.match(/--limit (\d+)/)?.[1] ?? 30);
  const listed = openPrs.slice(0, limit)
    .map((pr) => Object.fromEntries(fields.split(",").map((field) => [field, pr[field]])));
  return execFileSync("jq", ["-r", expression], { input: JSON.stringify(listed), encoding: "utf8" }).trim();
}

const OWN_PR = { number: 7, isCrossRepository: false };
const forkPr = (number) => ({ number, isCrossRepository: true });

test("back-merge: a fork's PR from its own main is never taken for the back-merge PR", () => {
  assert.equal(pickBackMergePr([forkPr(9), OWN_PR]), "7");
  assert.equal(pickBackMergePr([forkPr(9), forkPr(8)]), "", "with only fork PRs open, the job must open its own");
});

test("back-merge: newer fork PRs cannot push the real back-merge PR out of the lookup", () => {
  const forks = Array.from({ length: 40 }, (_, i) => forkPr(100 + i));
  assert.equal(pickBackMergePr([...forks, OWN_PR]), "7");
});

test("release: the in-line validate call grants the tree lookup actions: read", () => {
  const job = parseJobs(read(RELEASE)).validate.join("\n");
  assert.match(job, /^ {6}actions: read$/m);
  assert.match(job, /^ {6}contents: read$/m);
});

test("validate: no workflow_call input remains once Prepare release is gone", () => {
  const yaml = read(VALIDATE);
  assert.match(yaml, /^ {2}workflow_call:$/m);
  assert.doesNotMatch(yaml, /inputs\.ref/);
});

test("release: an existing tag means nothing to release, and exits 0 rather than failing", () => {
  const yaml = read(RELEASE);
  const guard = yaml.match(
    /if git rev-parse -q --verify "refs\/tags\/devcycle--v\$V" >\/dev\/null; then\n([\s\S]*?)\n\s*fi\n/
  );
  assert.ok(guard, "no `refs/tags/devcycle--v$V` existence guard — every push to main would try to tag");
  assert.match(guard[1], /exit 0/, "the tag guard does not exit 0 — a non-release push to main would go red");
});

test("release: tagging and publishing never runs unless validate passed", () => {
  const yaml = read(RELEASE);
  const jobs = parseJobs(yaml);
  assert.ok(jobs.release, "no `release` job found");
  assert.match(
    jobs.release.join("\n"),
    /^ {4}needs: validate$/m,
    "the release job has no `needs: validate` — a commit that reached main unchecked would be published"
  );
  assert.match(
    yaml,
    /^ {4}uses: \.\/\.github\/workflows\/validate\.yml$/m,
    "no job-level call to validate.yml — the suite does not run in-line before the release"
  );
});

test("release: permissions are least-privilege — read at the top, write only on the release job", () => {
  const yaml = read(RELEASE);
  assert.match(yaml, /^permissions:\n {2}contents: read$/m, "top-level permissions are not `contents: read`");
  assert.match(
    parseJobs(yaml).release.join("\n"),
    /^ {6}contents: write$/m,
    "the release job does not elevate to `contents: write` to push the tag"
  );
});

test("release: the checkout is pinned to a full commit sha and stores no push credential", () => {
  const yaml = read(RELEASE);
  assert.match(
    yaml,
    /uses: actions\/checkout@[0-9a-f]{40} #/,
    "actions/checkout is not pinned to a full 40-character commit sha with a version comment"
  );
  assert.match(yaml, /persist-credentials: false/,
    "the checkout leaves a push credential in .git/config for later steps to read");
});

test("validate: the closure-delta report runs on a pull request even after an earlier step failed", () => {
  const steps = parseJobs(read(VALIDATE)).validate.join("\n");
  const step = steps.match(/- name: Report each entry point's context closure change against the PR base\n((?: {8}.*\n)+)/);
  assert.ok(step, "no closure-delta report step in the validate job");
  assert.match(
    step[1],
    /^ {8}if: \$\{\{ !cancelled\(\) && github\.event_name == 'pull_request' \}\}$/m,
    "the report step keeps the implicit success() — an over-budget closure fails Validate and hides the table that explains it"
  );
});

test("validate: the always-on token cost report warns on the current version's leg of a pull request only", () => {
  const jobs = parseJobs(read(VALIDATE));
  const versions = jobs.versions.join("\n");
  assert.match(versions, /^ {6}current: \$\{\{ steps\.read\.outputs\.current \}\}$/m, "the versions job does not output the current version");
  assert.match(versions, /echo "current=\$\(node scripts\/claude-code-versions\.mjs current\)" >> "\$GITHUB_OUTPUT"/);
  const load = jobs["plugin-load"].join("\n") + "\n";
  assert.match(load, /^ {10}fetch-depth: 2$/m, "a shallow checkout has no HEAD^1 to measure the PR base from");
  const step = load.match(/- name: Report the plugin's always-on token cost against the PR base \(warning only\)\n((?: {8}.*\n)+)/);
  assert.ok(step, "no always-on cost report step in the plugin-load job");
  assert.match(
    step[1],
    /^ {8}if: \$\{\{ !cancelled\(\) && github\.event_name == 'pull_request' && matrix\.cli == needs\.versions\.outputs\.current \}\}$/m,
    "the report runs on more than the current version's leg of a pull request"
  );
  assert.match(
    step[1],
    /^ {8}run: node scripts\/always-on-cost\.mjs --diff HEAD\^1 --summary "\$GITHUB_STEP_SUMMARY"$/m,
    "stdout must stay unredirected, or the warning lands in the summary as text"
  );
});

test("validate: the Windows job runs as file shards whose names carry the tier and the checked-out tree", () => {
  const windows = parseJobs(read(VALIDATE)).windows.join("\n");
  assert.match(windows, /^ {4}name: Windows unit tests \(\$\{\{ needs\.changes\.outputs\.tier \}\}, \$\{\{ matrix\.shard \}\}\/(\d+), tree \$\{\{ needs\.changes\.outputs\.reuse-key \}\}\)$/m);
  const total = Number(windows.match(/\}\}\/(\d+), tree/)[1]);
  const shards = windows.match(/^ {8}shard: \[([\d, ]+)\]$/m)?.[1].split(",").map(Number);
  assert.deepEqual(shards, Array.from({ length: total }, (_, i) => i + 1), "the matrix and the name disagree on the shard count");
  assert.match(windows, /^ {6}fail-fast: false$/m, "one failing shard cancels the others and hides their results");
  assert.match(windows, new RegExp(`node --test --test-shard="\\$SHARD/${total}" tests/unit/\\*\\.test\\.mjs`));
  assert.match(windows, /SHARD: \$\{\{ matrix\.shard \}\}/);
  assert.match(windows, /DEVCYCLE_TEST_TIER: \$\{\{ needs\.changes\.outputs\.tier \}\}/);
});

test("validate: each shard checks out the commit whose tree the changes job read", () => {
  const jobs = parseJobs(read(VALIDATE));
  const changes = jobs.changes.join("\n");
  const step = changes.match(/^ {6}commit: \$\{\{ steps\.(\w+)\.outputs\.commit \}\}$/m)?.[1];
  assert.ok(step, "the changes job does not output the commit it checked out, so a moved ref is tested under the old tree's name");
  assert.match(changes, new RegExp(`id: ${step}\\n {8}run: echo "commit=\\$\\(git rev-parse HEAD\\)" >> "\\$GITHUB_OUTPUT"`));
  assert.match(jobs.windows.join("\n"), /^ {10}ref: \$\{\{ needs\.changes\.outputs\.commit \|\| /m);
});

test("validate: a weekly run validates dev at the full tier, and its concurrency group is its own", () => {
  const yaml = read(VALIDATE);
  assert.match(yaml, /^ {2}schedule:\n {4}- cron: "[^"]+"$/m, "no weekly schedule");
  assert.match(yaml, /^ {2}group: validate-\$\{\{ github\.event_name \}\}-\$\{\{ github\.ref \}\}$/m,
    "a scheduled run and Release's in-line call would share validate-refs/heads/main and cancel each other");
  const jobs = parseJobs(yaml);
  for (const [id, body] of Object.entries(jobs)) {
    for (const ref of body.join("\n").matchAll(/^ {10}ref: (.+)$/gm)) {
      assert.match(ref[1], /github\.event_name == 'schedule' && 'dev'/, `${id} checks out main's tree on the weekly run`);
    }
  }
});

test("validate: the cross-reference check runs in the validate job", () => {
  assert.match(parseJobs(read(VALIDATE)).validate.join("\n"), /^ {8}run: node scripts\/xref-check\.mjs --strict$/m);
});
