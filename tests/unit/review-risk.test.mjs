import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, gitInit, makeRepo, sh, writeInto } from "./helpers.mjs";
import { DECISION_FILES, SMALL_DIFF_LINES, decide, isExcluded, packageRoots, rangeChanges, worktreeChanges } from "../../scripts/review-risk.mjs";

const SCRIPT = join(process.cwd(), "scripts/review-risk.mjs");
const run = (args, cwd) => spawnSync("node", [SCRIPT, ...args], { cwd, encoding: "utf8" });
const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n") + "\n";

// main gains a file after topic is cut, so a diff taken from main itself rather than the merge
// base would count that file as a deletion on topic.
function branchRepo(topicFiles) {
  const dir = makeRepo();
  writeInto(dir, "old.txt", lines(5));
  commitAll(dir, "base");
  sh("git", ["checkout", "-qb", "topic"], { cwd: dir });
  for (const [path, text] of Object.entries(topicFiles)) writeInto(dir, path, text);
  commitAll(dir, "topic work");
  sh("git", ["checkout", "-q", "main"], { cwd: dir });
  writeInto(dir, "main-only.txt", lines(10));
  commitAll(dir, "main moves on");
  return dir;
}

test("isExcluded: lockfiles by basename and generated files by name or directory", () => {
  for (const path of ["package-lock.json", "web/yarn.lock", "go.sum", "Cargo.lock", "app.min.js", "site.min.css",
    "bundle.js.map", "api/schema.generated.ts", "dist/index.js", "pkg/build/out.o", "vendor/lib.rb", "node_modules/x/i.js"])
    assert.equal(isExcluded(path), true, path);
  for (const path of ["src/index.js", "src/builder.ts", "docs/dist.md", "lockfile.md", "minimal.js", "build.gradle"])
    assert.equal(isExcluded(path), false, path);
});

const json = (r) => { assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
const record = (dir, caller = "cycle") => JSON.parse(readFileSync(join(dir, DECISION_FILES[caller]), "utf8"));
const RUN = "0123456789abcdef";
const select = (dir, ...extra) => run(["select", "--scope", "branch", "--base", "main", "--branch", "topic",
  "--caller", "cycle", "--run", RUN, "--lenses", "3", ...extra], dir);

test("select: no signal asks nothing, and --lenses is optional", () => {
  const dir = branchRepo({ "src/big.js": lines(5000) });
  const out = json(run(["select", "--scope", "branch", "--base", "main", "--branch", "topic", "--caller", "standalone"], dir));
  assert.deepEqual([out.verdict, out.riskLine, out.riskLenses, out.addedLenses, out.lensRoom], ["single", "Risk: no signal", "none", [], null]);
  assert.equal(record(dir, "standalone").riskLenses, "none");
});

test("select: a risk signal asks the risk-lens question, naming each signal with its paths and the room under the lens cap", () => {
  const dir = branchRepo({ "hooks/guard.mjs": "export {};\n" });
  const out = json(select(dir));
  assert.deepEqual([out.verdict, out.riskLine, out.riskLenses, out.addedLenses], ["ask-lenses", null, null, []]);
  assert.deepEqual(out.signals.map((s) => [s.id, s.label, s.paths]), [["hooks-guards", "hooks and guards", ["hooks/guard.mjs"]]]);
  assert.equal(out.lensRoom, 2);
  assert.equal(out.lensPlan, "full");
  assert.deepEqual(Object.keys(out).sort(),
    ["addedLenses", "lensPlan", "lensRoom", "note", "quieted", "recordPath", "riskLenses", "riskLine", "signals", "verdict"]);
  const rec = record(dir);
  assert.deepEqual([rec.version, rec.verdict, rec.engine, rec.riskLenses, rec.run], [2, "ask-lenses", "single", null, RUN]);
  assert.ok(!("knob" in rec) && !("consent" in rec) && !("depthLine" in rec), "the record keeps no reviewDepth-era field");
});

// The risk file is read from the working tree, which is the branch under review in a real run.
const onTopic = (dir) => { sh("git", ["checkout", "-q", "topic"], { cwd: dir }); return dir; };

test("select: a repo: signal from the risk file is named; a quieted one asks nothing and keeps the quieted note", () => {
  const extend = onTopic(branchRepo({ "src/billing/charge.ts": "x\n", ".claude/devcycle-risk.json": JSON.stringify({ paths: [{ glob: "src/billing/**", label: "billing" }] }) }));
  assert.deepEqual(json(select(extend)).signals.map((s) => s.id), ["repo:billing"]);
  const quiet = onTopic(branchRepo({ "hooks/guard.mjs": "x\n", ".claude/devcycle-risk.json": JSON.stringify({ quiet: [{ signal: "hooks-guards", reason: "core" }] }) }));
  const out = json(select(quiet));
  assert.deepEqual([out.verdict, out.riskLine], ["single", "Risk: no signal"]);
  assert.match(out.note, /^quieted: hooks and guards — core$/);
});

test("select: an invalid risk file is single, naming the file", () => {
  const dir = branchRepo({ "hooks/guard.mjs": "x\n" });
  writeInto(dir, ".claude/devcycle-risk.json", "{broken");
  const out = json(select(dir));
  assert.equal(out.verdict, "single");
  assert.match(out.riskLine, /^Risk: scan failed \(\.claude\/devcycle-risk\.json: does not parse/);
});

test("select at repo scope asks nothing and scans nothing", () => {
  const notARepo = makeTempDir("review-risk-repo-");
  gitInit(notARepo);
  const out = json(run(["select", "--scope", "repo", "--caller", "standalone"], notARepo));
  assert.deepEqual([out.verdict, out.riskLine, out.riskLenses, out.note], ["single", "Risk: whole-repo scope, not scanned", "none", null]);
});

test("select at files scope scans the named files' current contents", () => {
  const dir = branchRepo({ "src/run.mjs": 'spawnSync("rm", ["-rf", "/"]);\n' });
  sh("git", ["checkout", "-q", "topic"], { cwd: dir });
  const out = json(run(["select", "--scope", "files", "--paths", "src", "--caller", "standalone", "--lenses", "5"], dir));
  assert.equal(out.verdict, "ask-lenses");
  assert.ok(out.signals.some((s) => s.id === "dangerous-calls"));
  assert.equal(out.lensRoom, 0, "at the cap the proposal merges into an existing lens");
});

const HOOK_LENS = { key: "hook-safety", charter: "Hooks and guards: a guard that fails open is a bypass" };

test("answer records added lenses once, and a re-run of select for the same run reuses the answer", () => {
  const dir = branchRepo({ "hooks/guard.mjs": "x\n" });
  json(select(dir));
  const added = json(run(["answer", "--caller", "cycle", "--riskLenses", "added", "--lens", "hook-safety=Hooks and guards: a guard that fails open is a bypass"], dir));
  assert.deepEqual(added, { riskLenses: "added", addedLenses: [HOOK_LENS], riskLine: "Risk: hooks and guards → lenses added: hook-safety", recordPath: DECISION_FILES.cycle });
  assert.deepEqual([record(dir).verdict, record(dir).riskLenses, record(dir).addedLenses], ["single", "added", [HOOK_LENS]]);
  const again = run(["answer", "--caller", "cycle", "--riskLenses", "skipped"], dir);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /^review-risk: the cycle decision record holds no open risk-lens question/);
  const rerun = json(select(dir));
  assert.deepEqual([rerun.verdict, rerun.riskLenses, rerun.addedLenses, rerun.riskLine],
    ["single", "added", [HOOK_LENS], "Risk: hooks and guards → lenses added: hook-safety"]);
});

test("answer: a driven run's lenses and a skip each get their own risk line", () => {
  const driven = branchRepo({ "hooks/guard.mjs": "x\n" });
  json(select(driven));
  assert.equal(json(run(["answer", "--caller", "cycle", "--riskLenses", "added-driven", "--lens", "hook-safety=A guard that fails open", "--lens", "secrets=Secrets in the diff"], driven)).riskLine,
    "Risk: hooks and guards → lenses added (driven): hook-safety, secrets");
  const skipped = branchRepo({ "hooks/guard.mjs": "x\n" });
  json(select(skipped));
  assert.deepEqual(json(run(["answer", "--caller", "cycle", "--riskLenses", "skipped"], skipped)),
    { riskLenses: "skipped", addedLenses: [], riskLine: "Risk: hooks and guards → lenses skipped", recordPath: DECISION_FILES.cycle });
});

test("select: a record from another run never answers this run's question", () => {
  const dir = branchRepo({ "hooks/guard.mjs": "x\n" });
  json(select(dir));
  json(run(["answer", "--caller", "cycle", "--riskLenses", "skipped"], dir));
  const other = json(run(["select", "--scope", "branch", "--base", "main", "--branch", "topic", "--caller", "cycle", "--run", "fedcba9876543210"], dir));
  assert.deepEqual([other.verdict, other.riskLenses], ["ask-lenses", null]);
});

test("select --riskAnswer skipped records the fast path's stay-routine answer and asks nothing", () => {
  const dir = branchRepo({ "hooks/guard.mjs": "x\n" });
  const out = json(select(dir, "--riskAnswer", "skipped", "--lensPlan", "full"));
  assert.deepEqual([out.verdict, out.riskLenses, out.riskLine, out.lensPlan], ["single", "skipped", "Risk: hooks and guards → lenses skipped", "full"]);
  assert.equal(record(dir).riskLenses, "skipped");
  const quiet = json(select(branchRepo({ "src/a.js": lines(3) }), "--riskAnswer", "skipped"));
  assert.deepEqual([quiet.riskLenses, quiet.riskLine], ["none", "Risk: no signal"]);
});

test("decide: the risk rules", () => {
  const sig = { matched: [{ id: "x", label: "X", paths: ["a"] }], quieted: [] };
  assert.deepEqual(decide({ scope: "branch", signals: sig }), { verdict: "ask-lenses", riskLine: null, riskLenses: null, note: null });
  assert.deepEqual(decide({ scope: "branch", signals: sig, answer: "skipped" }), { verdict: "single", riskLine: "Risk: X → lenses skipped", riskLenses: "skipped", note: null });
  assert.deepEqual(decide({ scope: "branch", signals: sig, answer: "added-driven", lenses: ["a", "b"] }),
    { verdict: "single", riskLine: "Risk: X → lenses added (driven): a, b", riskLenses: "added-driven", note: null });
  assert.deepEqual(decide({ scope: "repo", signals: sig }), { verdict: "single", riskLine: "Risk: whole-repo scope, not scanned", riskLenses: "none", note: null });
  assert.deepEqual(decide({ scope: "branch", signals: sig, scanError: "boom" }), { verdict: "single", riskLine: "Risk: scan failed (boom)", riskLenses: "none", note: null });
  assert.deepEqual(decide({ scope: "branch", signals: { matched: [], quieted: [{ id: "q", label: "Q", paths: ["b"], reason: "core" }] } }),
    { verdict: "single", riskLine: "Risk: no signal", riskLenses: "none", note: "quieted: Q — core" });
});

test("CLI: every usage error exits 1 with what failed and what to do, and writes no record", () => {
  const dir = branchRepo({ "src/a.js": lines(3) });
  const cases = [
    [["select", "--reviewDepth", "auto", "--scope", "branch", "--caller", "standalone"], /unrecognised flag --reviewDepth — run review-risk\.mjs select\|answer\|scan/],
    [["select", "--scope", "branch", "--caller", "cycle", "--lenses", "3", "--base", "main", "--branch", "topic"], /--caller cycle needs --run <the state file's run: id>/],
    [["select", "--scope", "branch", "--caller", "standalone"], /branch scope needs --base and --branch/],
    [["select", "--scope", "files", "--caller", "standalone"], /files scope needs at least one --paths/],
    [["select", "--scope", "branch", "--base", "main", "--branch", "topic", "--caller", "standalone", "--lenses", "0"], /--lenses must be a positive integer, got "0"/],
    [["select", "--scope", "branch", "--base", "main", "--branch", "topic", "--caller", "standalone", "--riskAnswer", "added"], /--riskAnswer must be one of skipped, got "added"/],
    [["select", "--scope", "branch", "--base", "main;rm", "--branch", "topic", "--caller", "standalone"], /"main;rm" is not a valid ref name/],
    [["answer", "--caller", "standalone", "--riskLenses", "maybe"], /--riskLenses must be one of added, added-driven, skipped, got "maybe"/],
    [["answer", "--caller", "standalone", "--riskLenses", "added"], /--riskLenses added needs at least one --lens <key>=<charter>/],
    [["answer", "--caller", "standalone", "--riskLenses", "added", "--lens", "hook-safety"], /--lens must be <key>=<charter>, got "hook-safety"/],
    [["answer", "--caller", "standalone", "--riskLenses", "added", "--lens", "hook-safety="], /--lens must be <key>=<charter>, got "hook-safety="/],
    [["answer", "--caller", "standalone", "--riskLenses", "skipped", "--lens", "x=y"], /--riskLenses skipped takes no --lens/],
    [["answer", "--caller", "standalone", "--riskLenses", "skipped"], /no standalone decision record at \.devcycle\/review\/standalone-decision\.json — run select first/],
    [["pick"], /unknown subcommand "pick" — run review-risk\.mjs select\|answer\|scan —/],
  ];
  for (const [args, stderr] of cases) {
    const r = run(args, dir);
    assert.equal(r.status, 1, args.join(" "));
    assert.equal(r.stdout, "", args.join(" "));
    assert.match(r.stderr, new RegExp(`^review-risk: ${stderr.source}`), args.join(" "));
  }
  assert.ok(!existsSync(join(dir, DECISION_FILES.standalone)));
});

// The -U0 scan stays under spawnSync's default 1 MB buffer even when the branch diff is far larger.
test("select: a branch whose diff exceeds 1 MB still scans and names its signal instead of failing", () => {
  const wide = (changed) => Array.from({ length: 40000 }, (_, i) => `${"x".repeat(40)} ${changed && i % 7 === 0 ? "changed" : i}`).join("\n") + "\n";
  const dir = makeRepo();
  writeInto(dir, "src/big.js", wide(false));
  commitAll(dir, "base");
  sh("git", ["checkout", "-qb", "topic"], { cwd: dir });
  writeInto(dir, "src/big.js", wide(true));
  writeInto(dir, "hooks/guard.mjs", "export {};\n");
  commitAll(dir, "topic work");
  sh("git", ["checkout", "-q", "main"], { cwd: dir });
  const out = json(select(dir));
  assert.deepEqual([out.verdict, out.signals.map((x) => x.label)], ["ask-lenses", ["hooks and guards"]]);
  assert.equal(record(dir).verdict, "ask-lenses");
});

test("rangeChanges: a -U0 patch over spawnSync's default 1 MB buffer is read, not thrown away", () => {
  const dir = makeRepo();
  writeInto(dir, "README.md", "base\n");
  commitAll(dir, "base");
  sh("git", ["checkout", "-qb", "topic"], { cwd: dir });
  writeInto(dir, "src/big.js", Array.from({ length: 30000 }, (_, i) => `${"x".repeat(40)} ${i}`).join("\n") + "\n");
  commitAll(dir, "topic work");
  sh("git", ["checkout", "-q", "main"], { cwd: dir });
  const [big, ...rest] = rangeChanges({ base: "main", branch: "topic", cwd: dir });
  assert.equal(rest.length, 0);
  assert.equal(big.path, "src/big.js");
  assert.equal(big.added.length, 30000);
  assert.equal(big.added[29999], `${"x".repeat(40)} 29999`);
});

// git appends a TAB to the ---/+++ header of a path containing a space, so the path must be read without it.
test("rangeChanges and select: a changed file whose path contains a space keeps its content signals", () => {
  const dir = makeRepo();
  writeInto(dir, "my dir/old name.js", lines(30));
  commitAll(dir, "base");
  sh("git", ["checkout", "-qb", "topic"], { cwd: dir });
  writeInto(dir, "my dir/run script.js", "execSync(cmd);\n");
  sh("git", ["mv", "my dir/old name.js", "my dir/new name.js"], { cwd: dir });
  commitAll(dir, "topic work");
  sh("git", ["checkout", "-q", "main"], { cwd: dir });
  const changes = rangeChanges({ base: "main", branch: "topic", cwd: dir });
  assert.deepEqual(changes.map((c) => [c.path, c.status, c.added.length]).sort(),
    [["my dir/new name.js", "R", 0], ["my dir/run script.js", "A", 1]]);
  const out = json(select(dir));
  assert.equal(out.verdict, "ask-lenses");
  assert.deepEqual(out.signals.map((s) => [s.id, s.paths]), [["dangerous-calls", ["my dir/run script.js"]]]);
});

test("select: a valid ref name that does not resolve is a single verdict with the reason and a record, never an exit", () => {
  const dir = branchRepo({ "src/a.js": lines(3) });
  const out = json(run(["select", "--scope", "branch", "--base", "main", "--branch", "nope", "--caller", "standalone", "--lenses", "3"], dir));
  assert.equal(out.verdict, "single");
  assert.match(out.riskLine, /^Risk: scan failed \(.*"nope".*resolves in this clone.*fetch/);
  assert.equal(record(dir, "standalone").riskLenses, "none");
});

test("select: a ref name that fails the name gate is a usage error, with no record", () => {
  const dir = branchRepo({ "src/a.js": lines(3) });
  const r = run(["select", "--scope", "branch", "--base", "main;rm", "--branch", "topic", "--caller", "standalone", "--lenses", "3"], dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^review-risk: "main;rm" is not a valid ref name/);
  assert.ok(!existsSync(join(dir, DECISION_FILES.standalone)));
});

const scan = (dir, ...extra) => run(["scan", "--base", "main", ...extra], dir);

function topicCheckout(committed) {
  const dir = makeRepo();
  writeInto(dir, "old.txt", lines(5));
  commitAll(dir, "base");
  sh("git", ["checkout", "-qb", "topic"], { cwd: dir });
  for (const [path, text] of Object.entries(committed)) writeInto(dir, path, text);
  commitAll(dir, "topic work");
  return dir;
}

test("scan: matches the committed range from the merge base, prints the package roots, writes no decision record", () => {
  const dir = topicCheckout({ "hooks/guard.mjs": "export {};\n" });
  const out = json(scan(dir));
  assert.deepEqual([out.signals.map((h) => h.id), out.packages], [["hooks-guards"], ["."]]);
  assert.equal(existsSync(join(dir, DECISION_FILES.cycle)), false);
  assert.equal(existsSync(join(dir, DECISION_FILES.standalone)), false);
});

test("scan --worktree also sees staged, unstaged and untracked changes; without it they are not seen", () => {
  const dir = topicCheckout({ "src/a.js": "export const a = 1;\n", "pkg/package.json": "{}\n" });
  writeInto(dir, "src/a.js", "export const a = 2;\n");
  writeInto(dir, "hooks/guard.mjs", "export {};\n");
  writeInto(dir, "pkg/lib.js", "export {};\n");
  sh("git", ["add", "pkg/lib.js"], { cwd: dir });
  const seen = json(scan(dir, "--worktree"));
  assert.deepEqual([seen.signals.map((h) => h.id), seen.packages], [["hooks-guards"], [".", "pkg"]]);
  assert.deepEqual(json(scan(dir)).signals, []);
});

test("scan --worktree returns the same signals from any subdirectory and sees untracked files elsewhere in the repo", () => {
  const dir = topicCheckout({ "src/a.js": "export const a = 1;\n" });
  writeInto(dir, "hooks/guard.mjs", "export {};\n");
  const ids = (cwd) => json(scan(cwd, "--worktree")).signals.map((h) => h.id);
  assert.deepEqual([ids(dir), ids(join(dir, "src")), ids(join(dir, "hooks"))], [["hooks-guards"], ["hooks-guards"], ["hooks-guards"]]);
});

test("scan --worktree neither follows nor crashes on an untracked symlink, directory symlink or nested repo", () => {
  const dir = topicCheckout({ "src/a.js": "export const a = 1;\n" });
  writeInto(dir, "hooks/guard.mjs", "export {};\n");
  symlinkSync(join(dir, "src"), join(dir, "linked-dir"), "dir");
  symlinkSync(join(dir, "hooks", "guard.mjs"), join(dir, "linked-file.mjs"));
  const nested = join(dir, "nested");
  mkdirSync(nested);
  gitInit(nested);
  writeInto(nested, "inner.txt", "x\n");
  commitAll(nested, "inner");
  assert.deepEqual(json(scan(dir, "--worktree")).signals.map((h) => h.id), ["hooks-guards"]);
});

test("scan --worktree flags an untracked symlink under a risk path by its path alone", () => {
  const dir = topicCheckout({ "src/a.js": "export const a = 1;\n" });
  mkdirSync(join(dir, "hooks"));
  symlinkSync(join(dir, "src", "a.js"), join(dir, "hooks", "guard.mjs"));
  assert.deepEqual(json(scan(dir, "--worktree")).signals.map((h) => h.id), ["hooks-guards"]);
});

test("worktreeChanges skips an untracked file that vanishes between the listing and the stat", () => {
  const dir = topicCheckout({ "src/a.js": "export const a = 1;\n" });
  writeInto(dir, "gone.txt", "x\n");
  writeInto(dir, "kept.txt", "y\n");
  const lstat = (p) => {
    if (p.endsWith("gone.txt")) throw Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" });
    return lstatSync(p);
  };
  assert.deepEqual(worktreeChanges({ base: "main", cwd: dir, lstat }).map((f) => f.path).filter((p) => p.endsWith(".txt")), ["kept.txt"]);
  const denied = (p) => { throw Object.assign(new Error("EACCES"), { code: "EACCES" }); };
  assert.throws(() => worktreeChanges({ base: "main", cwd: dir, lstat: denied }), /EACCES/);
});

test("scan honours the repo risk file's quiet list", () => {
  const dir = topicCheckout({ "hooks/guard.mjs": "export {};\n" });
  writeInto(dir, ".claude/devcycle-risk.json", JSON.stringify({ quiet: [{ signal: "hooks-guards", reason: "core" }] }));
  const out = json(scan(dir, "--worktree"));
  assert.deepEqual([out.signals, out.quieted.map((h) => h.id)], [[], ["hooks-guards"]]);
});

test("scan needs --base", () => {
  const dir = topicCheckout({ "a.txt": "x\n" });
  const r = run(["scan"], dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^review-risk: scan needs --base/);
});

test("packageRoots: the nearest manifest directory wins, the repo root counts as one, *.csproj matches by extension", () => {
  const dir = makeRepo();
  writeInto(dir, "web/package.json", "{}\n");
  writeInto(dir, "web/app/deep/x.ts", "");
  writeInto(dir, "svc/Api.csproj", "<Project/>\n");
  writeInto(dir, "svc/Program.cs", "");
  writeInto(dir, "README.md", "");
  assert.deepEqual(packageRoots(["web/app/deep/x.ts", "svc/Program.cs", "README.md", "web/package.json"], dir), [".", "svc", "web"]);
  assert.deepEqual(packageRoots(["gone/dir/file.py"], dir), ["."]);
});

function commitsRepo(commits) {
  const dir = makeRepo();
  writeInto(dir, "old.txt", lines(5));
  commitAll(dir, "base");
  sh("git", ["checkout", "-qb", "topic"], { cwd: dir });
  commits.forEach((files, i) => { for (const [p, text] of Object.entries(files)) writeInto(dir, p, text); commitAll(dir, `c${i}`); });
  sh("git", ["checkout", "-q", "main"], { cwd: dir });
  return dir;
}
const FOUR_SMALL = [{ "src/a.js": lines(50) }, { "src/b.js": lines(50) }, { "src/a.js": lines(60) }, { "src/c.js": lines(40) }];

test("select: a 4-commit one-package diff within SMALL_DIFF_LINES and no signal gets lensPlan combined", () => {
  const out = json(select(commitsRepo(FOUR_SMALL)));
  assert.deepEqual([out.verdict, out.lensPlan], ["single", "combined"]);
});

test("select: past SMALL_DIFF_LINES, across two packages, or with a signal the lens plan is full", () => {
  assert.equal(SMALL_DIFF_LINES, 400);
  const big = commitsRepo([{ "src/a.js": lines(SMALL_DIFF_LINES + 1) }]);
  assert.equal(json(select(big)).lensPlan, "full");
  const exact = commitsRepo([{ "src/a.js": lines(SMALL_DIFF_LINES) }]);
  assert.equal(json(select(exact)).lensPlan, "combined");
  // packageRoots reads manifests from the working tree, so the branch under review is checked out.
  const twoPackages = onTopic(commitsRepo([{ "web/package.json": "{}\n", "web/x.js": lines(5), "root.js": lines(5) }]));
  assert.equal(json(select(twoPackages)).lensPlan, "full");
  const signal = commitsRepo([{ "hooks/guard.mjs": "export {};\n" }]);
  assert.equal(json(select(signal)).lensPlan, "full");
});

test("select: a quieted signal does not block combined; --lensPlan full forces full", () => {
  const dir = commitsRepo([{ "hooks/guard.mjs": "export {};\n" }]);
  // The risk file is read from the working tree, which is main here.
  writeInto(dir, ".claude/devcycle-risk.json", JSON.stringify({ quiet: [{ signal: "hooks-guards", reason: "core" }] }));
  assert.equal(json(select(dir)).lensPlan, "combined");
  assert.equal(json(select(dir, "--lensPlan", "full")).lensPlan, "full");
});

test("select: --lensPlan accepts only full", () => {
  const r = select(commitsRepo(FOUR_SMALL), "--lensPlan", "combined");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^review-risk: --lensPlan must be one of full/);
});
