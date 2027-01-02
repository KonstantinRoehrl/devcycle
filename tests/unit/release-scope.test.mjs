import "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { closingDiff, refIssues, renderScope } from "../../scripts/release-scope.mjs";
import { runReleaseScript } from "./release-fixture.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/release-scope.mjs", import.meta.url));

test("refIssues: Refs forms count, closing keywords, code spans and bare mentions do not", () => {
  assert.deepEqual(refIssues("Refs #5\nref: #3, refs #5\nCloses #9\nsee #12\n`Refs #77`"), [3, 5]);
  assert.deepEqual(refIssues(null), []);
});

test("closingDiff: missing is what a PR closes and the release does not; extra is the reverse", () => {
  assert.deepEqual(closingDiff("Closes #1\nCloses #4", [1, 2, 2, 3]), { missing: [2, 3], extra: [4] });
  assert.deepEqual(closingDiff("Closes #1", [1]), { missing: [], extra: [] });
  assert.deepEqual(closingDiff(null, [7]), { missing: [7], extra: [] });
});

test("renderScope: the report layout, empty blocks omitted", () => {
  const text = renderScope({
    scope: [
      { number: 514, title: "feat(triage): recall", closes: [509], refs: [] },
      { number: 513, title: "fix(x): y", closes: [], refs: [2, 3] },
    ],
    noPull: [{ sha: "abcdef0123", subject: "chore: merge the release back into dev" }],
  });
  assert.equal(
    text,
    [
      "unreleased: 2 PR(s)",
      "#514 feat(triage): recall",
      "  closes: #509",
      "#513 fix(x): y",
      "  refs: #2, #3",
      "no PR:",
      "  abcdef0 chore: merge the release back into dev",
      "changelog:",
      "- feat(triage): recall (#514)",
      "- fix(x): y (#513)",
      "",
    ].join("\n"),
  );
});

test("renderScope: a release-PR diff prints missing, extra or a match", () => {
  const base = { scope: [], noPull: [] };
  assert.match(renderScope({ ...base, diff: { number: 515, missing: [509], extra: [] } }), /release PR #515: missing: #509\n/);
  assert.match(renderScope({ ...base, diff: { number: 515, missing: [], extra: [1, 2] } }), /release PR #515: extra: #1, #2\n/);
  assert.match(renderScope({ ...base, diff: { number: 515, missing: [], extra: [] } }), /release PR #515: closing list matches\n/);
});

// The fixture repo has no `origin/dev`, so the CLI tests read its own HEAD.
const scope = ({ args = [], ...opts }) =>
  runReleaseScript({ ...opts, script: SCRIPT, args: ["--repo", "o/r", "--version", "0.37.0", "--ref", "HEAD", ...args] });
const LOG = [
  "chore: merge the release back into dev",
  "feat(triage): recall (#509)",
  "chore(release): prepare v0.36.0",
  "feat: shipped before (#400)",
];
const ASSOCIATED = { "feat(triage): recall (#509)": [{ number: 514, base: "dev" }] };
const BODIES = { 514: { title: "feat(triage): recall", body: "Closes #509\nRefs #4" } };

test("CLI: prints the unreleased PRs found through association, stops at the previous prepare line", () => {
  const result = scope({ log: LOG, associated: ASSOCIATED, bodies: BODIES });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    "unreleased: 1 PR(s)\n#514 feat(triage): recall\n  closes: #509\n  refs: #4\nno PR:\n  " +
      result.stdout.match(/ {2}([0-9a-f]{7}) chore: merge/)[1] +
      " chore: merge the release back into dev\nchangelog:\n- feat(triage): recall (#514)\n",
  );
});

test("CLI: a commit linked only to unmerged PRs is listed under no PR, and those PRs are not unreleased work", () => {
  const result = scope({
    log: LOG,
    associated: {
      ...ASSOCIATED,
      "chore: merge the release back into dev": [{ number: 783, base: "dev", merged: false }, { number: 790, base: "main", merged: false }],
    },
    bodies: { ...BODIES, 783: { title: "fix: still open", body: "Closes #734" } },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^unreleased: 1 PR\(s\)\n#514 /);
  assert.match(result.stdout, /no PR:\n {2}[0-9a-f]{7} chore: merge the release back into dev\n/);
  assert.doesNotMatch(result.stdout, /#783|#734/);
});

test("CLI: --release-pr exits 1 and names the issue the release PR's body forgot", () => {
  const result = scope({
    args: ["--release-pr", "515"],
    log: LOG,
    associated: ASSOCIATED,
    bodies: { ...BODIES, 515: { title: "feat: release", body: "Closes #481", base: "main" } },
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /release PR #515: missing: #509\n/);
  assert.match(result.stdout, /release PR #515: extra: #481\n/);
});

test("CLI: --release-pr exits 0 when the release PR lists every issue the PRs close", () => {
  const result = scope({
    args: ["--release-pr", "515"],
    log: LOG,
    associated: ASSOCIATED,
    bodies: { ...BODIES, 515: { title: "feat: release", body: "Closes #509", base: "main" } },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /release PR #515: closing list matches\n/);
});

test("CLI: a --release-pr that does not exist is an error, not a pass", () => {
  const result = scope({ args: ["--release-pr", "999"], log: LOG, associated: ASSOCIATED, bodies: BODIES });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /release-scope: .*#999/);
});

test("CLI: --release-pr without --version is an error, not an empty window that passes", () => {
  const result = runReleaseScript({ script: SCRIPT, args: ["--repo", "o/r", "--release-pr", "7"], log: LOG });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /release-scope: --release-pr needs --version <X\.Y\.Z>/);
});

test("CLI: a --version with a v prefix is an error naming the value and the expected form", () => {
  const result = runReleaseScript({ script: SCRIPT, args: ["--repo", "o/r", "--version", "v0.36.0", "--ref", "HEAD"], log: LOG });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /release-scope: --version "v0\.36\.0" must look like X\.Y\.Z/);
});

test("CLI: the log reads origin/dev by default and the --ref value when given", () => {
  const byDefault = runReleaseScript({ script: SCRIPT, args: ["--repo", "o/r"], log: LOG });
  assert.equal(byDefault.status, 1);
  assert.match(byDefault.stderr, /release-scope: .*origin\/dev/);

  const overridden = runReleaseScript({ script: SCRIPT, args: ["--repo", "o/r", "--ref", "no-such-rev"], log: LOG });
  assert.equal(overridden.status, 1);
  assert.match(overridden.stderr, /release-scope: .*no-such-rev/);
  assert.doesNotMatch(overridden.stderr, /origin\/dev/);
});

test("refIssues: one keyword covers a list, and the list ends where the numbers do", () => {
  assert.deepEqual(refIssues("Refs #2, #3 and #4, and #6; see #9"), [2, 3, 4, 6]);
  assert.deepEqual(refIssues("Refs #2. Closes #3, #4"), [2]);
});
