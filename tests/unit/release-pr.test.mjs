import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { read, parseJobs } from "./workflow-yaml.mjs";
import { commitEntries, unreleasedCommits } from "../../scripts/release-closing-refs.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import "./helpers.mjs";

const RELEASE_PR = ".github/workflows/release-pr.yml";
const RUNBOOK = ".claude/skills/release/SKILL.md";

/**
 * What the release-PR lookup written in `path` prints when `listed` PRs match its `--base` and `--head`:
 * the list is cut to `--limit` (30 when unset) and each PR to the `--json` fields, as `gh` does, and the
 * real `--jq` expression runs over what is left.
 */
function releasePrFound(path, listed) {
  const lookups = read(path).match(/gh pr list --base main --head dev\b[^\n]*/g) ?? [];
  assert.equal(lookups.length, 1, `${path}: expected one release PR lookup`);
  const [, fields, filter] = lookups[0].match(/--json (\S+) --jq '([^']+)'/) ?? [];
  assert.ok(filter, `${path}: the lookup has no --json and --jq filter: ${lookups[0]}`);
  const limit = Number(lookups[0].match(/--limit (\d+)/)?.[1] ?? 30);
  const answer = listed.slice(0, limit).map((pr) => Object.fromEntries(fields.split(",").map((field) => [field, pr[field]])));
  return execFileSync("jq", ["-r", filter], { input: JSON.stringify(answer), encoding: "utf8" }).trim();
}

/** Every `run:` script in a job, `run: |` block bodies included: the lines indented past the key. */
const runScripts = (job) => job.replace(/^( *)- /gm, "$1  ").match(/^( *)run:.*(?:\n(?:\1 .*|))*/gm) ?? [];

// The prep PR is squash-merged, so GitHub appends its number to the prepare subject.
test("unreleasedCommits: a squash-merged prepare commit still bounds the release by its version", () => {
  const log = [
    "a1 chore(release): prepare v0.43.0 (#20)",
    "b2 fix: newer (#19)",
    "c3 chore(release): prepare v0.42.0 (#12)",
    "d4 fix: already released (#11)",
  ].join("\n");
  assert.deepEqual(unreleasedCommits(commitEntries(log), "0.43.0").map((e) => e.sha), ["a1", "b2"]);
});

test("release-pr: runs on a push to dev and opens the PR only for a prepare commit", () => {
  const yaml = read(RELEASE_PR);
  assert.match(yaml, /^on:\n {2}push:\n {4}branches: \[dev\]$/m);
  const job = parseJobs(yaml)["open-pr"]?.join("\n");
  assert.ok(job, "no open-pr job");
  // Quoted: the `: ` in the prepare subject ends an unquoted YAML value, and GitHub rejects the file.
  assert.match(job, /^ {4}if: "startsWith\(github\.event\.head_commit\.message, 'chore\(release\): prepare v'\)"$/m);
  assert.match(job, /^ {6}pull-requests: write$/m);
  assert.match(yaml, /^permissions:\n {2}contents: read$/m);
});

test("release-pr: the closing-issue walk checks out dev's full history at the pushed commit", () => {
  const job = parseJobs(read(RELEASE_PR))["open-pr"].join("\n");
  assert.match(job, /^ {10}fetch-depth: 0$/m);
  assert.match(job, /^ {10}persist-credentials: false$/m);
  assert.match(job, /node scripts\/release-closing-refs\.mjs --version "\$V"/);
});

test("release-pr: setup-node matches validate.yml's pin and reads .nvmrc", () => {
  const pin = (y) => y.match(/uses: actions\/setup-node@([0-9a-f]{40})/)?.[1];
  assert.ok(pin(read(RELEASE_PR)));
  assert.equal(pin(read(RELEASE_PR)), pin(read(".github/workflows/validate.yml")));
  assert.match(read(RELEASE_PR), /node-version-file: "\.nvmrc"/);
});

test("release-pr: the title comes from the CHANGELOG subject, and the body carries the closing keywords", () => {
  const job = parseJobs(read(RELEASE_PR))["open-pr"].join("\n");
  assert.match(job, /node scripts\/bump-version\.mjs --subject-for "\$V"/);
  assert.match(job, /\$CLOSES/);
  const collectAt = job.indexOf("node scripts/release-closing-refs.mjs");
  const createAt = job.indexOf("gh pr create");
  assert.ok(collectAt !== -1 && collectAt < createAt, "the closing issues are not collected before the PR is opened");
  assert.match(job, /gh pr create [^\n]*--body "\$BODY"/, "the PR is not created from the body that holds the closing keywords");
  const scripts = runScripts(job);
  assert.ok(scripts.some((script) => script.includes("gh pr create")), "the `run: |` block bodies were not read");
  for (const script of scripts) assert.ok(!script.includes("${{"), `event text is interpolated into a shell command:\n${script}`);
});

// `--head` matches a branch name alone, so a fork's branch named `dev` is listed too, and newer PRs come first.
test("release-pr: a fork's PR from its own `dev` branch is never taken for the release PR", () => {
  const fork = { number: 9, isCrossRepository: true };
  const own = { number: 7, isCrossRepository: false };
  for (const path of [RELEASE_PR, RUNBOOK]) {
    assert.equal(releasePrFound(path, [fork, own]), "7", `${path}: the release PR was not the one picked beside a fork's`);
    assert.equal(releasePrFound(path, [fork]), "", `${path}: a fork's PR alone counted as the release PR`);
    assert.equal(releasePrFound(path, []), "", `${path}: an empty list did not come out empty`);
    assert.equal(releasePrFound(path, [...Array(40).fill(fork), own]), "7", `${path}: forks pushed the release PR off the list`);
  }
});

test("release-pr: an already-open release PR has its body refreshed, not left stale", () => {
  assert.match(parseJobs(read(RELEASE_PR))["open-pr"].join("\n"), /gh pr edit "\$OPEN" --body "\$BODY"/);
});

/**
 * Runs the real "Open the release PR" script against a CHANGELOG whose first bullet is `title`, with `gh`
 * stubbed to record what it is asked to do and to answer the lookup with `openPr`.
 */
function runOpenStep(title, openPr) {
  const dir = makeTempDir("release-pr-");
  for (const path of ["scripts", "src"]) cpSync(path, join(dir, path), { recursive: true });
  writeFileSync(join(dir, "CHANGELOG.md"), `# Changelog\n\n## 0.1.0 — 2026-01-01\n\n- ${title}\n`);
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "gh"), '#!/bin/sh\necho "$1 $2" >> gh-calls\n[ "$2" = list ] && echo "$OPEN_PR"\nexit 0\n');
  chmodSync(join(dir, "bin", "gh"), 0o755);
  const step = runScripts(parseJobs(read(RELEASE_PR))["open-pr"].join("\n")).find((script) => script.includes("gh pr create"));
  const [, ...lines] = step.split("\n");
  const indent = lines[0].search(/\S/);
  const result = spawnSync("bash", ["-e", "-c", lines.map((line) => line.slice(indent)).join("\n")], {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: `${join(dir, "bin")}:${process.env.PATH}`, HOME: dir, V: "0.1.0", CLOSES: "", OPEN_PR: openPr },
  });
  const log = join(dir, "gh-calls");
  return { ...result, calls: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
}

test("release-pr: a title that is not a Conventional Commit fails the step before a PR is opened or refreshed", () => {
  for (const [openPr, write] of [["", "pr create"], ["7", "pr edit"]]) {
    const good = runOpenStep("feat: support Windows", openPr);
    assert.equal(good.status, 0, good.stderr);
    assert.deepEqual(good.calls, ["pr list", write]);
    const bad = runOpenStep("Support Windows", openPr);
    assert.equal(bad.status, 1, bad.stderr);
    assert.match(bad.stderr, /release title "Support Windows" is not a Conventional Commit/);
    assert.deepEqual(bad.calls, []);
  }
});

test("the release runbook runs the staleness check first and stops on any non-zero exit", () => {
  const flow = read(RUNBOOK).split("## Release flow")[1].split("\n## ")[0];
  const first = flow.match(/^1\. .*$/m)[0];
  assert.match(first, /`node scripts\/platform-sources\.mjs staleness`\. Stop the release on any non-zero exit\./);
  assert.ok(first.indexOf("staleness") < first.indexOf("Then scope by"), "the check comes before the release is scoped");
});
