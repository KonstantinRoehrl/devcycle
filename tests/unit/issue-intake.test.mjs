import { makeFakeBin } from "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { delimiter, dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { intake, isCulpritBracketTitle, GH_TIMEOUT_MS, GH_MAX_BUFFER, openIssueTotalArgs } from "../../scripts/issue-intake.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const fixture = (name) => JSON.parse(readFileSync(join(here, "..", "fixtures", "maintain", "issues", name), "utf8"));

// Answers the open-issue total query and the list call; `total` defaults to the list length.
const fakeGh = (issues, { total = issues.length } = {}) => (args) => {
  if (args[0] === "api" && args[1] === "graphql") return `${total}\n`;
  if (args[0] === "issue" && args[1] === "list") return JSON.stringify(issues);
  throw new Error(`unexpected gh call: ${args.join(" ")}`);
};
const noRedact = () => "";
// For the tests that are not about redaction: a fresh scratch folder and a redactor that changes nothing.
const screened = (options) => intake({ repo: "o/r", redactRunner: noRedact, scratchDir: makeTempDir("issue-intake-"), ...options });

test("culprit- and doctor-bracket issues are excluded before decomposition and counted", () => {
  const issues = [fixture("issue-culprit-bracket.json"), fixture("issue-doctor-bracket.json"), fixture("issue-44-multibug.json")];
  const r = screened({ ghRunner: fakeGh(issues) });
  assert.equal(r.available, true);
  assert.deepEqual(r.excludedCulprit.map((x) => x.number).sort((a, b) => a - b), [117, 200]);
  assert.deepEqual(r.issues.map((x) => x.number), [44]);
  assert.equal(r.counts.excludedCulprit, 2);
  assert.equal(r.counts.screened, 1);
  assert.equal(r.counts.fetched, 3);
});

test("isCulpritBracketTitle recognizes both prefixes and rejects ordinary titles", () => {
  assert.equal(isCulpritBracketTitle("[culprit:re-dispatch:execution] x"), true);
  assert.equal(isCulpritBracketTitle("[doctor:excess-cost:branch-review] x"), true);
  assert.equal(isCulpritBracketTitle("fix(pipeline): a real defect"), false);
  assert.equal(isCulpritBracketTitle("[wip] not a culprit issue"), false);
});

// FIX B: doctor now files [compliance:<slug>] issues into devcycle's own tracker, so intake must
// exclude those too — otherwise a /devcycle:maintain pass re-triages doctor's own drafts as
// external bugs (the self-triage loop the exclusion exists to prevent).
test("isCulpritBracketTitle also excludes doctor's own [compliance:…] issues", () => {
  assert.equal(isCulpritBracketTitle("[compliance:inherited-model] subagent dispatches inherit the model"), true);
  assert.equal(isCulpritBracketTitle("[compliance:missing-workload] a committing cycle recorded no workload"), true);
});

test("a [compliance:…] issue is placed in the excluded set, not kept", () => {
  const issues = [
    { number: 501, title: "[compliance:inherited-model] subagent dispatches inherit the model", body: "", url: "u" },
    { number: 502, title: "fix(pipeline): a real external defect", body: "", url: "u" },
  ];
  const r = screened({ ghRunner: fakeGh(issues) });
  assert.deepEqual(r.excludedCulprit.map((x) => x.number), [501]);
  assert.deepEqual(r.issues.map((x) => x.number), [502]);
  assert.equal(r.counts.excludedCulprit, 1);
});

test("a throwing gh runner degrades to available:false with a reason, never throwing", () => {
  const throwing = () => { throw new Error("gh: command not found"); };
  const r = screened({ ghRunner: throwing });
  assert.equal(r.available, false);
  assert.match(r.reason, /gh/);
  assert.deepEqual(r.issues, []);
  assert.equal(r.counts.screened, 0);
});

test("the recorded live backlog snapshot screens to 8 ordinary issues + 4 excluded culprits", () => {
  const r = screened({ ghRunner: fakeGh(fixture("backlog-snapshot.json")) });
  assert.equal(r.counts.fetched, 12);
  assert.equal(r.counts.excludedCulprit, 4);
  assert.equal(r.counts.screened, 8);
});

test("redaction is invoked on the kept bodies when a scratch dir is given", () => {
  let called = null;
  const spyRedact = (dir) => { called = dir; return ""; };
  const scratch = join(root, ".devcycle", "issue-intake", "test-scratch");
  intake({ repo: "o/r", ghRunner: fakeGh([fixture("issue-44-multibug.json")]), redactRunner: spyRedact, scratchDir: scratch });
  assert.equal(called, scratch);
});

test("the script issues no gh mutation CALL (matches an arg-array, not prose)", () => {
  const src = readFileSync(join(root, "scripts/issue-intake.mjs"), "utf8");
  assert.doesNotMatch(src, /"issue"\s*,\s*"(close|comment|edit|label|delete|reopen|transfer|pin|lock|unlock)"/);
});

test("redaction scrubs BOTH title and body, and body carries no injected header or title duplication", () => {
  const scratch = join(root, ".devcycle", "issue-intake", "test-fix-scratch");
  // fake redactRunner: scrub every home-directory path in every file in the dir (mirrors --auto-redact)
  const fakeRedact = (dir) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      writeFileSync(p, readFileSync(p, "utf8").replace(/\/Users\/\S+/g, "<redacted-path>"));
    }
    return "";
  };
  // Home paths are assembled from fragments so this test's own source never trips the redaction
  // guard (scripts/redaction-check.mjs uses the same self-exemption idiom on itself); the runtime
  // values are real home-directory paths, so redaction is genuinely exercised.
  const homePath = (rest) => "/" + "Users" + "/x/" + rest;
  const issues = [{ number: 7, title: `bug in ${homePath("secret")}`, url: "u", body: `home is ${homePath("private")}\nline two` }];
  const r = intake({ repo: "o/r", ghRunner: fakeGh(issues), redactRunner: fakeRedact, scratchDir: scratch });
  const it = r.issues[0];
  assert.doesNotMatch(it.title, /\/Users\//, "F1: title must be scrubbed");
  assert.doesNotMatch(it.body, /\/Users\//, "body must be scrubbed");
  assert.doesNotMatch(it.body, /^#\s/, "F2: body must not carry an injected markdown header");
  assert.ok(!it.body.includes("bug in"), "F2: title must not be duplicated into body");
  rmSync(scratch, { recursive: true, force: true });
});

// #148: scripts/issue-intake.mjs is read-only — its only gh call is `gh issue list`. The same
// field-flagged body= guard tests/unit/pr-review-intake.test.mjs pins for the PR intake is pinned
// here per script, so a reader of either test sees the rule; the repo-wide sweep lives in
// tests/unit/golden-path.test.mjs.
test("issue-intake never carries a field-flagged body= write", () => {
  const src = readFileSync(join(root, "scripts", "issue-intake.mjs"), "utf8");
  assert.doesNotMatch(src, /-(?:f|F|-field|-raw-field)\s+["']?body=/);
});

const plain = (number) => ({ number, title: `fix: thing ${number}`, body: "b", url: `u${number}` });

test("the list is fetched with --limit equal to GitHub's open-issue total", () => {
  const calls = [];
  const issues = [plain(1), plain(2), plain(3)];
  const gh = (args) => { calls.push(args); return fakeGh(issues)(args); };
  const r = screened({ ghRunner: gh });
  assert.equal(r.available, true);
  assert.deepEqual(calls[0], openIssueTotalArgs("o/r"));
  const list = calls.find((a) => a[0] === "issue");
  assert.equal(list[list.indexOf("--limit") + 1], "3");
  assert.equal(r.counts.total, 3);
  assert.equal(r.counts.fetched, 3);
});

test("a fetched count that differs from the total fails loudly, never a truncated list", () => {
  const r = screened({ ghRunner: fakeGh([plain(1), plain(2)], { total: 5 }) });
  assert.equal(r.available, false);
  assert.equal(r.reason, "count-mismatch: fetched 2 of 5 open issues");
  assert.deepEqual(r.issues, []);
});

test("an unreadable total degrades to available:false with a count-unavailable reason", () => {
  const gh = (args) => (args[0] === "api" ? "not a number" : "[]");
  const r = screened({ ghRunner: gh });
  assert.equal(r.available, false);
  assert.match(r.reason, /^count-unavailable: /);
});

test("a zero total returns an empty success without calling the list", () => {
  const gh = (args) => { if (args[0] === "issue") throw new Error("list must not run"); return "0"; };
  const r = screened({ ghRunner: gh });
  assert.equal(r.available, true);
  assert.equal(r.counts.total, 0);
  assert.deepEqual(r.issues, []);
});

test("includeTracked keeps devcycle's own bracket-titled issues, tagged tracked", () => {
  const issues = [fixture("issue-culprit-bracket.json"), fixture("issue-44-multibug.json")];
  const r = screened({ includeTracked: true, ghRunner: fakeGh(issues) });
  assert.equal(r.available, true);
  assert.deepEqual(r.excludedCulprit, []);
  assert.equal(r.counts.tracked, 1);
  assert.deepEqual(r.issues.map((i) => [i.number, i.tracked]).sort((a, b) => a[0] - b[0]), [[44, false], [117, true]]);
});

test("without includeTracked the tracked issues stay excluded and every kept issue says tracked:false", () => {
  const issues = [fixture("issue-culprit-bracket.json"), fixture("issue-44-multibug.json")];
  const r = screened({ ghRunner: fakeGh(issues) });
  assert.equal(r.counts.tracked, 0);
  assert.deepEqual(r.issues.map((i) => i.tracked), [false]);
});

test("the total query is the GraphQL open-issue count for owner and name", () => {
  const args = openIssueTotalArgs("octo/widgets");
  assert.equal(args[0], "api");
  assert.ok(args.includes("owner=octo") && args.includes("name=widgets"));
  assert.match(args.find((a) => a.startsWith("query=")), /issues\(states:OPEN\)\{totalCount\}/);
});

test("the gh runner is sized for a full fetch", () => {
  assert.equal(GH_TIMEOUT_MS, 30000);
  assert.equal(GH_MAX_BUFFER, 64 * 1024 * 1024);
});

test("--limit is no longer accepted by the CLI", () => {
  const r = spawnSync(process.execPath, [join(root, "scripts/issue-intake.mjs"), "--repo", "o/r", "--limit", "5"], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--limit/);
});

test("each kept issue carries GitHub's updatedAt, and the list call asks for it", () => {
  const calls = [];
  const issues = [{ ...fixture("issue-44-multibug.json"), updatedAt: "2026-11-27T10:00:00Z" }, { number: 45, title: "fix(x): y", body: "", url: "u" }];
  const gh = fakeGh(issues);
  const r = screened({ ghRunner: (args) => { calls.push(args); return gh(args); } });
  assert.equal(r.available, true);
  assert.deepEqual(r.issues.map((i) => i.updatedAt), ["2026-11-27T10:00:00Z", null]);
  const list = calls.find((a) => a[0] === "issue" && a[1] === "list");
  assert.equal(list[list.indexOf("--json") + 1], "number,title,body,url,updatedAt");
});

// --- redaction failures (#848) --------------------------------------------------------------------

// Assembled, so this file's own source never trips scripts/redaction-check.mjs.
const HOME_PATH = ["", "Users", "someone", "notes.md"].join("/");
const leaky = [{ number: 7, title: `crash in ${HOME_PATH}`, body: `see ${HOME_PATH}`, url: "u7" }, { number: 71, title: "plain", body: "b", url: "u71" }];
const leakyIntake = (extra) => intake({ repo: "o/r", ghRunner: fakeGh(leaky), ...extra });

test("a throwing redactor makes the intake unavailable, names the issue and deletes only its raw copies", () => {
  const scratchDir = makeTempDir("issue-intake-");
  writeFileSync(join(scratchDir, "intake.json"), "the caller's own");
  const redactRunner = () => {
    throw Object.assign(new Error("Command failed"), { stderr: "issue-7-body.md: contains a session id\nissue-71-title.txt: second\n" });
  };
  const r = leakyIntake({ scratchDir, redactRunner });
  assert.deepEqual([r.available, r.issues, r.counts.screened], [false, [], 0]);
  assert.equal(r.reason, "redaction-failed: issue #7 body: contains a session id\nissue #71 title: second");
  assert.equal(JSON.stringify(r).includes(HOME_PATH), false, "unredacted text was passed on");
  assert.deepEqual(readdirSync(scratchDir), ["intake.json"]);
});

test("an unwritable scratch folder makes the intake unavailable instead of passing the originals on (#184, changed by #848)", () => {
  const notADir = join(makeTempDir("issue-intake-"), "file");
  writeFileSync(notADir, "x");
  let ran = false;
  const r = leakyIntake({ scratchDir: join(notADir, "scratch"), redactRunner: () => { ran = true; } });
  assert.deepEqual([r.available, r.issues, ran], [false, [], false]);
  assert.match(r.reason, /^redaction-failed: /);
});

test("a copy the redactor removed is a failure, not a reason to keep the original", () => {
  const scratchDir = makeTempDir("issue-intake-");
  const r = leakyIntake({ scratchDir, redactRunner: (dir) => rmSync(join(dir, "issue-7-title.txt"), { force: true }) });
  assert.equal(r.available, false);
  assert.deepEqual(readdirSync(scratchDir), []);
});

test("an intake without a scratch folder is refused before anything is fetched", () => {
  assert.throws(() => intake({ repo: "o/r", ghRunner: () => assert.fail("gh ran"), redactRunner: noRedact }), /scratchDir is required/);
});

test("CLI: a failing redactor is reported as unavailable with its own words, and no issue text is printed", () => {
  const plugin = makeTempDir("issue-intake-broken-");
  for (const dir of ["scripts", "src", "workflows"]) cpSync(join(root, dir), join(plugin, dir), { recursive: true });
  writeFileSync(join(plugin, "scripts", "redaction-check.mjs"), 'console.error("deny-list unreadable"); process.exit(1);\n');
  const bin = makeFakeBin("gh", `process.stdout.write(process.argv[2] === "api" ? "2" : ${JSON.stringify(JSON.stringify(leaky))});`);
  const r = spawnSync(process.execPath, [join(plugin, "scripts", "issue-intake.mjs"), "--repo", "o/r"], {
    cwd: makeTempDir("issue-intake-cwd-"), encoding: "utf8", env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
  });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual([out.available, out.issues, out.reason], [false, [], "redaction-failed: deny-list unreadable"]);
});
