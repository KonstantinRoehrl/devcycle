import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { sh, makeRepo, commitAll, writeInto } from "./helpers.mjs";
import { scanIssues } from "../../scripts/issue-triage.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/issue-triage.mjs", import.meta.url));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
const run = (cwd, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8", env: cleanEnv() });
function behindClone() {
  const origin = makeRepo();
  writeInto(origin, "scripts/a.mjs", "a\n");
  commitAll(origin, "feat: add a (#7)");
  const clone = join(realpathSync(makeTempDir("triage-clone-")), "c");
  sh("git", ["clone", "-q", origin, clone], { env: cleanEnv() });
  writeInto(origin, "scripts/b.mjs", "b\n");
  commitAll(origin, "fix: add b (#8)");
  sh("git", ["-C", clone, "fetch", "-q"], { env: cleanEnv() });
  return { origin, clone };
}
const intakeFile = (issues) => {
  const path = join(makeTempDir("triage-intake-"), "intake.json");
  writeFileSync(path, JSON.stringify({ available: true, target: "o/r", issues, counts: { total: issues.length, fetched: issues.length } }));
  return path;
};
const issue = (number, body) => ({ number, title: `t${number}`, url: "u", body, updatedAt: "2026-11-28T00:00:00Z", tracked: false });

test("scanIssues matches (#n) in every subject, for every issue, in input order", () => {
  const commits = [{ sha: "c3", subject: "fix: both (#8) (#9)" }, { sha: "c2", subject: "feat: a (#7)" }, { sha: "c1", subject: "chore: #7 without parens" }];
  const out = scanIssues([{ number: 9, body: "" }, { number: 7, body: null }, { number: 70, body: "" }], commits, null);
  assert.deepEqual(out, [
    { number: 9, subjects: [{ sha: "c3", subject: "fix: both (#8) (#9)" }], missingAnchors: [] },
    { number: 7, subjects: [{ sha: "c2", subject: "feat: a (#7)" }], missingAnchors: [] },
    { number: 70, subjects: [], missingAnchors: [] },
  ]);
});

test("missingAnchors lists backticked repo paths absent at the base, and nothing that is not a file path", () => {
  const body = "see `scripts/a.mjs:12`, `./scripts/c.mjs`, `scripts/c.mjs`, `docs/`, `foo.mjs`, `node scripts/x.mjs`, `${CLAUDE_PLUGIN_ROOT}/scripts/d.mjs` and `docs/new-page.md`";
  const [r] = scanIssues([{ number: 1, body }], [], new Set(["scripts/a.mjs"]));
  assert.deepEqual(r.missingAnchors, ["docs/new-page.md", "scripts/c.mjs"]);
  assert.deepEqual(scanIssues([{ number: 1, body }], [], null)[0].missingAnchors, []);
});

test("scan reads subjects and paths at the comparison base, not the behind checkout", () => {
  const { clone } = behindClone();
  const res = run(clone, "scan", "--intake", intakeFile([issue(7, "`scripts/a.mjs`"), issue(8, "x"), issue(9, "adds `scripts/c.mjs`")]));
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(out.base, "origin/main");
  assert.equal(out.pathsReason, null);
  assert.deepEqual(out.issues.map((r) => [r.number, r.subjects.map((s) => s.subject), r.missingAnchors]), [
    [7, ["feat: add a (#7)"], []],
    [8, ["fix: add b (#8)"], []],
    [9, [], ["scripts/c.mjs"]],
  ]);
});

test("scan takes --base, stops on an unavailable intake or a missing base, and is a listed verb", () => {
  const { clone } = behindClone();
  const head = JSON.parse(run(clone, "scan", "--intake", intakeFile([issue(8, "")]), "--base", "HEAD").stdout);
  assert.deepEqual([head.base, head.issues[0].subjects], ["HEAD", []]);
  const off = join(makeTempDir("triage-intake-"), "off.json");
  writeFileSync(off, JSON.stringify({ available: false, reason: "count-unavailable: x", issues: [] }));
  const down = run(clone, "scan", "--intake", off);
  assert.equal(down.status, 1);
  assert.match(down.stderr, /issue-triage: intake unavailable: count-unavailable: x/);
  const lone = run(makeRepo(), "scan", "--intake", intakeFile([]));
  assert.equal(lone.status, 1);
  assert.match(lone.stderr, /issue-triage: no comparison base: no origin\/main and no origin\/HEAD/);
  assert.match(run(clone, "close").stderr, /\| scan\b/);
});
