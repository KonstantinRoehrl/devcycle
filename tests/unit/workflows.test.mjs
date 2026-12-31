// Structural, deterministic checks against the two release workflows that had no suite,
// back-merge.yml and bump-version.yml, and against validate.yml's PR-only report steps (validate.yml's
// `CI passed` gate is pinned in ci-gate.test.mjs). Raw text plus regex, no YAML parser, no workflow
// execution (workflow-yaml.mjs), except the release step, whose shell runs with stubbed commands. For
// the release workflows, what these pin is the contract: back-merge goes through one PR that merges
// itself and is red only on a genuine conflict; Release never re-tags, and a re-run publishes a release
// an earlier run left missing.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { releasingSubjects } from "../../scripts/bump-version.mjs";
import { read, parseJobs, stepScript } from "./workflow-yaml.mjs";
import "./helpers.mjs";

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

test("release: the in-line validate call passes the pushed commit, and the changes job checks it out", () => {
  const yaml = read(VALIDATE);
  assert.match(yaml, /^ {2}workflow_call:\n {4}inputs:\n {6}commit:\n(?: {8}.+\n)*? {8}type: string$/m, "validate.yml takes no commit input");
  assert.match(parseJobs(read(RELEASE)).validate.join("\n"), /^ {4}with:\n {6}commit: \$\{\{ github\.sha \}\}$/m,
    "Release does not say which commit it is about to tag");
  assert.match(parseJobs(yaml).changes.join("\n"),
    /^ {10}ref: \$\{\{ inputs\.commit \|\| github\.event_name == 'schedule' && 'dev' \|\| github\.ref \}\}$/m,
    "the changes job checks out the branch tip instead of the commit Release passed");
});

// One stub for git, gh and node. Every call is appended to $STUB_DIR/calls. The tag lookup answers from
// TAG_EXISTS, `gh release view` from RELEASE_EXISTS, `gh release create` fails when CREATE_FAILS is 1, and
// the notes generator prints a line.
const RELEASE_STUB = `#!/bin/sh
echo "$(basename "$0") $*" >> "$STUB_DIR/calls"
case "$(basename "$0") $1 $2" in
  "git rev-parse -q") [ "$TAG_EXISTS" = 1 ]; exit $?;;
  "gh release view") [ "$RELEASE_EXISTS" = 1 ]; exit $?;;
  "gh release create") [ "$CREATE_FAILS" = 1 ] && exit 1; exit 0;;
  "node scripts/bump-version.mjs --notes-for") echo "- notes";;
esac
exit 0
`;

// Runs the real "Tag and publish" step for version 1.2.3 with the given tag and release state.
function runReleaseStep({ tag, release, createFails = false }) {
  const dir = makeTempDir("release-step-");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  for (const name of ["git", "gh", "node"]) {
    writeFileSync(join(bin, name), RELEASE_STUB);
    chmodSync(join(bin, name), 0o755);
  }
  const result = spawnSync("bash", ["-eo", "pipefail", "-c", stepScript(read(RELEASE), "Tag and publish")], {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: dir,
      STUB_DIR: dir,
      V: "1.2.3",
      REPO: "o/r",
      GH_TOKEN: "t0ken",
      TAG_EXISTS: tag ? "1" : "0",
      RELEASE_EXISTS: release ? "1" : "0",
      CREATE_FAILS: createFails ? "1" : "0",
    },
  });
  const log = join(dir, "calls");
  return { ...result, calls: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
}
const called = (calls, prefix) => calls.some((call) => call.startsWith(prefix));

test("release: a tag whose release is missing gets the release, from that tag, on a re-run", () => {
  const run = runReleaseStep({ tag: true, release: false });
  assert.equal(run.status, 0, run.stderr);
  const create = run.calls.find((call) => call.startsWith("gh release create"));
  assert.ok(create, "no `gh release create`: a re-run after a failed publish leaves the release missing");
  assert.match(create, /^gh release create devcycle--v1\.2\.3 .*--verify-tag/, "the release must come from the existing tag, never a new one");
  assert.ok(called(run.calls, "node scripts/bump-version.mjs --notes-for 1.2.3"), "the release body is not generated");
  assert.ok(!called(run.calls, "git tag") && !called(run.calls, "git push"), "the existing tag is re-tagged or re-pushed");
});

test("release: a tag and its release both existing is nothing to release, and exits 0 without a change", () => {
  const run = runReleaseStep({ tag: true, release: true });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /nothing to release/);
  assert.ok(!called(run.calls, "gh release create") && !called(run.calls, "git tag") && !called(run.calls, "git push"));
});

test("release: a new version is tagged, pushed and then published", () => {
  const run = runReleaseStep({ tag: false, release: false });
  assert.equal(run.status, 0, run.stderr);
  const order = ["git tag devcycle--v1.2.3", "git push origin devcycle--v1.2.3", "gh release create devcycle--v1.2.3"]
    .map((prefix) => run.calls.findIndex((call) => call.startsWith(prefix)));
  assert.ok(order.every((i) => i !== -1), `a call is missing: ${run.calls.join(" | ")}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order, "tag, push and publish run in that order");
});

test("release: a failed publish on a re-run fails the step rather than reporting success over a missing release", () => {
  const run = runReleaseStep({ tag: true, release: false, createFails: true });
  assert.notEqual(run.status, 0, "the step exits 0 although the release is still missing");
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

test("validate runs the ceiling-raise check on pull requests only, against the PR base", () => {
  const steps = parseJobs(read(VALIDATE)).validate.join("\n");
  const step = steps.split(/\n(?= {6}- name: )/).find((s) => s.includes("- name: Ceiling raises carry a decision entry"));
  assert.ok(step, "no ceiling-raise step");
  assert.match(step, /if: \$\{\{ !cancelled\(\) && github\.event_name == 'pull_request' \}\}/);
  assert.match(step, /BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(step, /run: node scripts\/budget-decisions\.mjs --check-raises --base "\$BASE_SHA"/);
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

test("validate: every job after changes checks out the commit it recorded", () => {
  const jobs = parseJobs(read(VALIDATE));
  const changes = jobs.changes.join("\n");
  const step = changes.match(/^ {6}commit: \$\{\{ steps\.(\w+)\.outputs\.commit \}\}$/m)?.[1];
  assert.ok(step, "the changes job does not output the commit it checked out, so a moved ref is tested under the old tree's name");
  assert.match(changes, new RegExp(`id: ${step}\\n {8}run: echo "commit=\\$\\(git rev-parse HEAD\\)" >> "\\$GITHUB_OUTPUT"`));
  const checkouts = Object.entries(jobs).filter(([id, body]) => id !== "changes" && body.join("\n").includes("uses: actions/checkout@"));
  assert.ok(checkouts.length >= 5, "the job parser found too few checkouts to prove anything");
  for (const [id, body] of checkouts) {
    const job = body.join("\n");
    // A job that runs on pull requests only never sees a release or the weekly run, so it keeps the event's own commit.
    if (/^ {4}if: github\.event_name == 'pull_request'/m.test(job)) continue;
    // `ci-passed` runs even when `changes` failed and recorded nothing, so it also takes the commit Release passed.
    const passed = id === "ci-passed" ? "inputs\\.commit \\|\\| " : "";
    assert.match(job, new RegExp(`^ {10}ref: \\$\\{\\{ needs\\.changes\\.outputs\\.commit \\|\\| ${passed}github\\.event_name == 'schedule' && 'dev' \\|\\| github\\.ref \\}\\}$`, "m"),
      `${id} checks out the branch tip, which can be newer than the commit Release tags`);
    assert.match(job, /^ {4}needs: (?:changes|\[(?:[\w-]+, )*changes(?:, [\w-]+)*\])$/m, `${id} reads the recorded commit without needing the changes job`);
  }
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

test("validate: cross-references are checked by the validate step, with no separate xref step", () => {
  const job = parseJobs(read(VALIDATE)).validate.join("\n");
  assert.match(job, /^ {8}run: node scripts\/validate\.mjs$/m);
  assert.doesNotMatch(job, /xref-check/);
});

// The indented body of the step named `name` inside one job's lines.
const stepBlock = (jobLines, name) => {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return jobLines.join("\n").match(new RegExp(`- name: ${escaped}\\n((?: {8}.*\\n?)+)`))?.[1];
};

test("validate: every independent check in the validate job reports after an earlier step failed", () => {
  const job = parseJobs(read(VALIDATE)).validate;
  for (const name of [
    "Redaction guard (host paths, session ids, deny-listed terms)",
    "Check for duplicated prose across the runtime surface",
    "Check that temp directories are created through the self-cleaning helper",
    "Unit tests (node --test, stubbed CLIs — no model call, no API key)",
    "Secret scan — full history",
  ]) {
    const block = stepBlock(job, name);
    assert.ok(block, `no step "${name}" in the validate job`);
    assert.match(block, /^ {8}if: \$\{\{ !cancelled\(\) \}\}$/m, `"${name}" is skipped once an earlier check fails`);
  }
});

test("validate: the plugin-load checks report independently, but not after a failed CLI install", () => {
  const job = parseJobs(read(VALIDATE))["plugin-load"];
  assert.match(stepBlock(job, "Install the pinned Claude Code CLI") ?? "", /^ {8}id: install$/m, "the install step has no id to guard on");
  for (const name of ["Validate the plugin manifest against the real loader", "Run the hooks module's tests"]) {
    const block = stepBlock(job, name);
    assert.ok(block, `no step "${name}" in the plugin-load job`);
    assert.match(
      block,
      /^ {8}if: \$\{\{ !cancelled\(\) && steps\.install\.outcome == 'success' \}\}$/m,
      `"${name}" is skipped once the marketplace validation fails`
    );
  }
});

test("validate proves every promise guard on every trigger, after the unit tests", () => {
  const job = parseJobs(read(VALIDATE)).validate;
  const name = "Prove each promise's guard goes red without its rule";
  const block = stepBlock(job, name);
  assert.ok(block, `no step "${name}" in the validate job`);
  assert.match(block, /^ {8}if: \$\{\{ !cancelled\(\) \}\}$/m);
  assert.match(block, /^ {8}timeout-minutes: 5$/m);
  assert.match(block, /^ {8}run: node scripts\/ablate\.mjs --promises$/m);
  const text = job.join("\n");
  assert.ok(text.indexOf(`- name: ${name}`) > text.indexOf("- name: Unit tests (node --test"), "the proof runs after the unit tests");
});

test("the PR-title check, the commit-subject check and the release script share one commit grammar", () => {
  const GRAMMAR = /\^\(([a-z|]+)\)\(\\\(\[([^\]]+)\]\+\\\)\)\?/g;
  const copies = [VALIDATE, "scripts/bump-version.mjs"].flatMap((path) =>
    [...read(path).matchAll(GRAMMAR)].map(([, types, scope]) => ({ path, types, scope })));
  assert.deepEqual(copies.map((c) => c.path), [VALIDATE, VALIDATE, "scripts/bump-version.mjs"], "a copy moved or changed shape");
  for (const { path, types, scope } of copies)
    assert.deepEqual({ types, scope }, { types: copies[0].types, scope: "a-z0-9./-" }, path);
});

test("a subject whose scope is a path releases", () => {
  assert.deepEqual(releasingSubjects(["fix(hooks/lib): x", "fix(Hooks): x"]), ["fix(hooks/lib): x"]);
});
