import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { sh, writeInto, cleanEnv, worktreeFixture } from "./helpers.mjs";
import { readTriageData, renderDelta } from "../../scripts/issue-triage.mjs";

const SCRIPT = join(process.cwd(), "scripts/issue-triage.mjs");
const run = (cwd, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8", env: cleanEnv() });
const NO_BASE = { base: null, reason: "no origin/HEAD" };
const block = (data) => "# Triage\n\nprose\n\n```issue-triage-data\n" + JSON.stringify(data, null, 2) + "\n```\n";
const issue = (number, impact, severity, extra = {}) => ({ number, title: `t${number}`, impact, severity, cluster: null, fixedBy: null, ...extra });
const data = (issues, clusters = []) => ({ version: 1, repo: "o/r", branch: "dev", commit: "abc", total: issues.length, fetched: issues.length, roadmap: "none", issues, clusters });

test("previous with no config and no docs/audits reports nothing recorded", () => {
  const dir = makeTempDir("triage-");
  const r = run(dir, "previous");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { reportDir: null, roadmap: null, previous: null, source: "none", checkout: NO_BASE });
});

test("previous falls back to docs/audits and picks the newest triage report by name", () => {
  const dir = makeTempDir("triage-");
  mkdirSync(join(dir, "docs/audits"), { recursive: true });
  for (const f of ["2026-11-01-issue-triage.md", "2026-11-20-issue-triage.md", "2026-11-25-repo-maintenance.md"])
    writeFileSync(join(dir, "docs/audits", f), "x\n");
  const r = run(dir, "previous");
  assert.deepEqual(JSON.parse(r.stdout), { reportDir: "docs/audits", roadmap: null, previous: "docs/audits/2026-11-20-issue-triage.md", source: "scan", checkout: NO_BASE });
});

test("previous orders same-day reports by their numeric suffix, not by file name", () => {
  const dir = makeTempDir("triage-");
  mkdirSync(join(dir, "docs/audits"), { recursive: true });
  for (const f of ["2026-11-22-issue-triage.md", "2026-11-22-issue-triage-2.md", "2026-11-22-issue-triage-10.md", "2026-11-21-issue-triage-3.md"])
    writeFileSync(join(dir, "docs/audits", f), "x\n");
  assert.equal(JSON.parse(run(dir, "previous").stdout).previous, "docs/audits/2026-11-22-issue-triage-10.md");
});

test("next hands out the date-named file, then -2, -3 once a same-day report exists", () => {
  const dir = makeTempDir("triage-");
  const reports = join(dir, "reports");
  const next = () => run(dir, "next", "--dir", "reports", "--date", "2026-11-22");
  assert.equal(next().stdout, join("reports", "2026-11-22-issue-triage.md") + "\n", "a missing directory still names the first file");
  mkdirSync(reports);
  assert.equal(next().stdout, join("reports", "2026-11-22-issue-triage.md") + "\n");
  writeFileSync(join(reports, "2026-11-22-issue-triage.md"), "x\n");
  assert.equal(next().stdout, join("reports", "2026-11-22-issue-triage-2.md") + "\n");
  writeFileSync(join(reports, "2026-11-22-issue-triage-2.md"), "x\n");
  assert.equal(next().stdout, join("reports", "2026-11-22-issue-triage-3.md") + "\n");
  writeFileSync(join(reports, "2026-11-23-issue-triage.md"), "x\n");
  assert.equal(next().stdout, join("reports", "2026-11-22-issue-triage-3.md") + "\n", "another day's report does not move today's name");
});

test("next without --date uses today's UTC date, and a malformed --date is refused", () => {
  const dir = makeTempDir("triage-");
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(run(dir, "next", "--dir", "r").stdout, join("r", `${today}-issue-triage.md`) + "\n");
  const bad = run(dir, "next", "--dir", "r", "--date", "yesterday");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /issue-triage: --date must be YYYY-MM-DD/);
});

test("previous never returns the path next hands out, and a same-day pair shows a real delta", () => {
  const dir = makeTempDir("triage-");
  const reports = join(dir, "reports");
  mkdirSync(reports);
  writeFileSync(join(reports, "2026-11-22-issue-triage.md"), block(data([issue(1, "high", "low")])));
  assert.equal(run(dir, "remember", "--report-dir", "reports", "--roadmap", "none").status, 0);
  const earlier = JSON.parse(run(dir, "previous").stdout).previous;
  const fresh = run(dir, "next", "--dir", "reports", "--date", "2026-11-22").stdout.trim();
  assert.equal(earlier, join("reports", "2026-11-22-issue-triage.md"));
  assert.notEqual(fresh, earlier);
  writeFileSync(join(dir, fresh), block(data([issue(1, "high", "low"), issue(2, "low", "low")])));
  assert.equal(JSON.parse(run(dir, "previous").stdout).previous, fresh, "once written, the second run is the newest");
  const out = run(dir, "delta", "--previous", earlier, "--current", fresh).stdout;
  assert.match(out, /### New \(1\)\n- #2 t2\n/);
});

test("an issue entry's optional tracked flag is tolerated and never changes the delta", () => {
  const prev = data([issue(1, "high", "low", { tracked: true })]);
  const curr = data([issue(1, "high", "low", { tracked: false, extra: "ignored" })]);
  assert.equal(readTriageData(block(prev)).issues[0].tracked, true);
  assert.match(renderDelta("p.md", prev, curr), /### Re-ranked \(0\)\n- none\n/);
});

test("remember records the report dir and roadmap, and previous reads them back", () => {
  const dir = makeTempDir("triage-");
  mkdirSync(join(dir, "notes"));
  writeFileSync(join(dir, "notes/2026-10-02-issue-triage.md"), "x\n");
  assert.equal(run(dir, "remember", "--report-dir", "notes", "--roadmap", "none").status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, ".devcycle/issue-triage.json"), "utf8")), { reportDir: "notes", roadmap: "none" });
  assert.deepEqual(JSON.parse(run(dir, "previous").stdout), { reportDir: "notes", roadmap: "none", previous: "notes/2026-10-02-issue-triage.md", source: "pointer:main", checkout: NO_BASE });
});

test("--config points both verbs at another file", () => {
  const dir = makeTempDir("triage-");
  assert.equal(run(dir, "remember", "--report-dir", "r", "--roadmap", "ROADMAP.md", "--config", "c.json").status, 0);
  const out = JSON.parse(run(dir, "previous", "--config", "c.json").stdout);
  assert.equal(out.roadmap, "ROADMAP.md");
  assert.equal(out.source, "pointer:config");
});

test("readTriageData reads the fenced block and rejects a missing one or another version", () => {
  assert.equal(readTriageData(block(data([issue(1, "high", "low")]))).issues[0].number, 1);
  assert.equal(readTriageData("# no block\n"), null);
  assert.equal(readTriageData(block({ ...data([]), version: 2 })).version, 2);
  assert.equal(readTriageData(block({ ...data([]), version: 3 })), null);
});

test("renderDelta reports new, closed, re-ranked, finished clusters and newly fixed issues", () => {
  const prev = data([issue(1, "high", "high", { cluster: "C1" }), issue(2, "low", "low", { cluster: "C1" }), issue(3, "medium", "low"), issue(4, "low", "medium")], [{ id: "C1", title: "first", issues: [1, 2] }]);
  const curr = data([issue(3, "high", "low"), issue(4, "low", "medium", { fixedBy: "abc1234" }), issue(5, "medium", "medium")]);
  const out = renderDelta("2026-11-01-issue-triage.md", prev, curr);
  assert.match(out, /^## Delta since 2026-11-01-issue-triage\.md\n/);
  assert.match(out, /### New \(1\)\n- #5 t5\n/);
  assert.match(out, /### Closed \(2\)\n- #1 t1\n- #2 t2\n/);
  assert.match(out, /### Re-ranked \(1\)\n- #3 t3: impact medium → high, severity low → low\n/);
  assert.match(out, /### Clusters finished \(1\)\n- C1 first\n/);
  assert.match(out, /### Now fixed \(1\)\n- #4 t4 — fixed by abc1234\n/);
  const order = ["New", "Closed", "Re-ranked", "Clusters finished", "Now fixed"].map((s) => out.indexOf(`### ${s} (`));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});

test("an empty section says none", () => {
  const same = data([issue(1, "high", "low")]);
  const out = renderDelta("p.md", same, same);
  for (const s of ["New", "Closed", "Re-ranked", "Clusters finished", "Now fixed"]) assert.match(out, new RegExp(`### ${s} \\(0\\)\\n- none\\n`));
});

test("delta reads both files, and a report with no block fails loudly", () => {
  const dir = makeTempDir("triage-");
  writeFileSync(join(dir, "p.md"), block(data([issue(1, "high", "low")])));
  writeFileSync(join(dir, "c.md"), block(data([issue(2, "low", "low")])));
  writeFileSync(join(dir, "bad.md"), "# prose only\n");
  const ok = run(dir, "delta", "--previous", "p.md", "--current", "c.md");
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /### New \(1\)\n- #2 t2/);
  const bad = run(dir, "delta", "--previous", "bad.md", "--current", "c.md");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /issue-triage: bad\.md has no readable issue-triage-data block/);
});

test("an unknown subcommand is an error, and the script never calls gh", () => {
  const r = run(makeTempDir("triage-"), "close");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown subcommand close \(previous \| next \| remember \| delta(?: \| [a-z]+)*\)/);
  assert.match(r.stderr, /\| tree\b/);
  for (const script of ["issue-triage.mjs", "issue-triage-data.mjs", "issue-triage-git.mjs"]) {
    const src = readFileSync(join(process.cwd(), "scripts", script), "utf8");
    assert.doesNotMatch(src, /"issue"\s*,\s*"(close|comment|edit|label|delete|reopen|transfer|pin|lock|unlock)"/, `${script} never mutates an issue`);
  }
  assert.doesNotMatch(readFileSync(join(process.cwd(), "scripts/issue-triage-data.mjs"), "utf8"), /node:child_process/, "the data module spawns nothing");
});

test("previous from a linked worktree finds the main checkout's pointer and report", () => {
  const { clone, wt } = worktreeFixture();
  writeInto(clone, ".devcycle/issue-triage.json", JSON.stringify({ reportDir: "notes", roadmap: "R.md" }));
  writeInto(clone, "notes/2026-11-20-issue-triage.md", "x\n");
  const out = JSON.parse(run(wt, "previous").stdout);
  assert.deepEqual(out, { reportDir: join(clone, "notes"), roadmap: "R.md", previous: join(clone, "notes/2026-11-20-issue-triage.md"), source: "pointer:main", checkout: { base: "origin/main", behind: 1 } });
});

test("previous falls back to the checkout's own pointer, then to a scan of main then the checkout", () => {
  const { clone, wt } = worktreeFixture();
  writeInto(wt, ".devcycle/issue-triage.json", JSON.stringify({ reportDir: "r", roadmap: "none" }));
  writeInto(wt, "r/2026-11-21-issue-triage.md", "x\n");
  const local = JSON.parse(run(wt, "previous").stdout);
  assert.deepEqual([local.reportDir, local.previous, local.source], ["r", join("r", "2026-11-21-issue-triage.md"), "pointer:local"]);
  const { clone: c2, wt: w2 } = worktreeFixture();
  writeInto(w2, "reports/2026-11-18-issue-triage.md", "x\n");
  assert.deepEqual([JSON.parse(run(w2, "previous").stdout).source, JSON.parse(run(w2, "previous").stdout).reportDir], ["scan", "reports"]);
  writeInto(c2, "docs/triage/2026-11-19-issue-triage.md", "x\n");
  const scanned = JSON.parse(run(w2, "previous").stdout);
  assert.deepEqual([scanned.reportDir, scanned.source], [join(c2, "docs/triage"), "scan"], "the main checkout is scanned first");
  assert.ok(clone);
});

test("remember from a worktree writes the main checkout's pointer", () => {
  const { clone, wt } = worktreeFixture();
  assert.equal(run(wt, "remember", "--report-dir", "notes", "--roadmap", "none").status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(clone, ".devcycle/issue-triage.json"), "utf8")), { reportDir: join(wt, "notes"), roadmap: "none" });
});

test("tree add checks out the comparison base, tree remove cleans up, and no base is a stop", () => {
  const { clone } = worktreeFixture();
  const add = run(clone, "tree", "add");
  assert.equal(add.status, 0, add.stderr);
  assert.equal(add.stdout, join(clone, ".devcycle/issue-triage/base") + "\n");
  assert.equal(run(clone, "tree", "remove").stdout, `removed ${join(clone, ".devcycle/issue-triage/base")}\n`);
  assert.equal(run(clone, "tree", "remove").stdout, "nothing to remove\n");
  assert.match(run(clone, "tree").stderr, /issue-triage: tree needs add or remove/);
  const none = run(makeTempDir("triage-"), "tree", "add");
  assert.equal(none.status, 1);
  assert.match(none.stderr, /issue-triage: no comparison base: no origin\/HEAD/);
});

test("previous falls through a main pointer whose report directory is gone, to the local pointer and then the scan", () => {
  const { clone, wt } = worktreeFixture();
  assert.equal(run(wt, "remember", "--report-dir", "notes", "--roadmap", "R.md").status, 0);
  writeInto(wt, "notes/2026-11-20-issue-triage.md", "x\n");
  const other = join(realpathSync(makeTempDir("triage-wt-")), "w2");
  sh("git", ["-C", clone, "worktree", "add", "-q", "-b", "other", other], { env: cleanEnv() });
  writeInto(other, ".devcycle/issue-triage.json", JSON.stringify({ reportDir: "r", roadmap: "none" }));
  writeInto(other, "r/2026-11-21-issue-triage.md", "x\n");
  writeInto(clone, "docs/triage/2026-11-19-issue-triage.md", "x\n");
  assert.equal(JSON.parse(run(clone, "previous").stdout).source, "pointer:main", "the report directory exists for now");
  sh("git", ["-C", clone, "worktree", "remove", "--force", wt], { env: cleanEnv() });
  const scanned = JSON.parse(run(clone, "previous").stdout);
  assert.deepEqual([scanned.source, scanned.reportDir, scanned.previous], ["scan", "docs/triage", join("docs/triage", "2026-11-19-issue-triage.md")]);
  assert.equal(scanned.roadmap, "R.md", "the dangling pointer still names the roadmap");
  const local = JSON.parse(run(other, "previous").stdout);
  assert.deepEqual([local.source, local.reportDir, local.previous], ["pointer:local", "r", join("r", "2026-11-21-issue-triage.md")]);
});

test("previous keeps a pointer whose report directory exists but holds no report yet, or is not created yet", () => {
  const { clone } = worktreeFixture();
  writeInto(clone, ".devcycle/issue-triage.json", JSON.stringify({ reportDir: "notes", roadmap: "none" }));
  writeInto(clone, "notes/.keep", "");
  writeInto(clone, "docs/triage/2026-11-19-issue-triage.md", "x\n");
  const first = JSON.parse(run(clone, "previous").stdout);
  assert.deepEqual([first.source, first.reportDir, first.previous], ["pointer:main", "notes", null]);
  const lone = worktreeFixture().clone;
  writeInto(lone, ".devcycle/issue-triage.json", JSON.stringify({ reportDir: "not-yet", roadmap: "none" }));
  const pending = JSON.parse(run(lone, "previous").stdout);
  assert.deepEqual([pending.source, pending.reportDir, pending.previous], ["pointer:main", "not-yet", null], "nothing else to fall back to");
});
