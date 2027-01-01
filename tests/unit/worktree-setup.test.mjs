import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { INCLUDE_FILE, SETUP_FILE, applySetup, checkSetup, readSetup, remoteOf, sourceCheckout, survey } from "../../src/worktree/worktree-setup.mjs";
import { main } from "../../scripts/open-worktree.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, gitInit, makeRepo, sh, writeInto } from "./helpers.mjs";

const DATED = "!graphify-out/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*";
const ANSWERS = { base: "dev", location: "../wt", install: [], copy: ["graphify-out/*", DATED] };
const folder = () => realpathSync(makeTempDir("devcycle-worktree-setup-"));

function repo() {
  const dir = realpathSync(makeRepo());
  writeInto(dir, ".gitignore", "graphify-out/\n*.local.txt\n.env\nnode_modules/\n");
  writeInto(dir, "docs/graph.md", "The graph is in graphify-out/.\n");
  writeInto(dir, "scripts/a.mjs", "a\n");
  commitAll(dir, "base");
  for (const file of ["graph.json", ".graphify_root", "2026-12-30/graph.json"]) writeInto(dir, `graphify-out/${file}`, "1234");
  writeInto(dir, "scripts/redaction-terms.local.txt", "private\n");
  writeInto(dir, ".env", "TOKEN=1\n");
  writeInto(dir, "node_modules/x/index.js", "x\n");
  writeInto(dir, "notes.md", "mine\n");
  return dir;
}
const candidate = (found, path) => found.candidates.find((c) => c.path === path);
const snapshot = (dir) => sh("git", ["status", "--porcelain", "--ignored", "-uall"], { cwd: dir });

test("survey lists what a fresh worktree lacks as facts and writes nothing", () => {
  const dir = repo();
  const before = snapshot(dir);
  const found = survey(dir);
  assert.equal(snapshot(dir), before);
  assert.equal(found.setup, null);
  const graph = candidate(found, "graphify-out");
  assert.deepEqual([graph.kind, graph.files, graph.bytes, graph.dated, graph.mentionedBy], ["ignored", 3, 12, ["2026-12-30"], ["docs/graph.md"]]);
  assert.deepEqual(graph.patterns, ["graphify-out/*", DATED]);
  assert.deepEqual(candidate(found, ".env").credentials, [".env"]);
  assert.equal(candidate(found, "notes.md").kind, "untracked");
  assert.deepEqual(candidate(found, "node_modules"), { path: "node_modules", kind: "ignored", toolState: true });
});

test("a private ignored file is listed with nobody reading it, and no candidate is marked as one to copy", () => {
  const found = survey(repo());
  assert.deepEqual(candidate(found, "scripts/redaction-terms.local.txt").mentionedBy, []);
  assert.deepEqual(found.candidates.filter((c) => "suggested" in c || "recommended" in c), []);
});

test("the suggested base is the integration branch, else the default one", () => {
  const dir = repo();
  assert.equal(survey(dir).suggest.base.value, "main");
  sh("git", ["branch", "develop"], { cwd: dir });
  assert.equal(survey(dir).suggest.base.value, "develop");
});

test("the suggested folder is where the repo's worktrees are, else one beside the repo", () => {
  const dir = repo();
  assert.equal(survey(dir).suggest.location.value, `../${basename(dir)}-worktrees`);
  const elsewhere = folder();
  sh("git", ["worktree", "add", "-q", "--detach", join(dir, ".claude/worktrees/agent")], { cwd: dir });
  assert.equal(survey(dir).suggest.location.value, `../${basename(dir)}-worktrees`, "a tool's own worktree says nothing");
  sh("git", ["worktree", "add", "-q", "--detach", join(elsewhere, "one")], { cwd: dir });
  assert.equal(survey(dir).suggest.location.value, `../${basename(elsewhere)}`);
});

test("an install command is suggested for a lockfile the repo has", () => {
  const dir = repo();
  assert.deepEqual(survey(dir).suggest.install, []);
  writeInto(dir, "package-lock.json", "{}");
  assert.deepEqual(survey(dir).suggest.install, [{ command: ["npm", "ci"], because: "package-lock.json" }]);
});

test("a dry run shows the real list and writes nothing", () => {
  const dir = repo();
  const before = snapshot(dir);
  const report = applySetup(dir, { ...ANSWERS, copy: [...ANSWERS.copy, ".env"] }, { dryRun: true });
  assert.equal(snapshot(dir), before);
  assert.deepEqual(report.files, [{ path: ".env", bytes: 8 }, { path: "graphify-out/.graphify_root", bytes: 4 }, { path: "graphify-out/graph.json", bytes: 4 }]);
  assert.deepEqual([report.needsApproval, report.written, report.defeated], [[".env"], [], []]);
});

test("setup writes the two files, keeps the include file's own lines and adds none twice", () => {
  const dir = repo();
  writeInto(dir, INCLUDE_FILE, "# ours\nnotes.md");
  assert.deepEqual(applySetup(dir, ANSWERS).written, [INCLUDE_FILE, SETUP_FILE]);
  const text = `# ours\nnotes.md\ngraphify-out/*\n${DATED}\n`;
  assert.equal(readFileSync(join(dir, INCLUDE_FILE), "utf8"), text);
  assert.deepEqual(readSetup(dir).setup, { install: [], credentials: [], done: [], base: "dev", location: "../wt" });
  assert.deepEqual(applySetup(dir, { copy: ANSWERS.copy, credentials: [".env"] }).written, [SETUP_FILE]);
  assert.deepEqual(readSetup(dir).setup, { install: [], credentials: [".env"], done: [], base: "dev", location: "../wt" });
  assert.equal(readFileSync(join(dir, INCLUDE_FILE), "utf8"), text);
});

test("an exclusion that an earlier whole-folder line defeats is named with that line", () => {
  const dir = repo();
  writeInto(dir, INCLUDE_FILE, "graphify-out/\n");
  const { defeated } = applySetup(dir, { ...ANSWERS, copy: [DATED] }, { dryRun: true });
  assert.deepEqual(defeated, [{ exclusion: DATED, blockedBy: ["graphify-out/"], files: 1 }]);
});

test("the lines that let the setup file be committed fit how .claude is ignored", () => {
  const dir = repo();
  const lines = () => applySetup(dir, ANSWERS, { dryRun: true }).reinclude;
  assert.equal(lines(), null);
  const whole = ["!.claude/", ".claude/*", `!${SETUP_FILE}`];
  for (const [ignore, expected] of [[".claude/*", [`!${SETUP_FILE}`]], ["*.json", [`!${SETUP_FILE}`]], [".claude/", whole], [".claude", whole], [".*", whole]]) {
    writeInto(dir, ".gitignore", `${ignore}\n`);
    assert.deepEqual(lines(), expected, ignore);
    writeInto(dir, ".gitignore", `${[ignore, ...expected].join("\n")}\n`);
    assert.equal(lines(), null, `${ignore}: the named lines are enough`);
  }
});

test("a wrong setup value stops with its key, an unknown key is only noted", () => {
  const good = { base: "dev", location: "../wt" };
  for (const [key, value] of [["base", ""], ["location", 1], ["install", ["npm ci"]], ["install", [[]]], ["credentials", ".env"], ["done", "npm test"], ["done", [""]]])
    assert.throws(() => checkSetup({ ...good, [key]: value }), new RegExp(`"${key}" must be`));
  assert.throws(() => checkSetup({ location: "../wt" }), /"base" must be/);
  assert.deepEqual(checkSetup({ ...good, extra: 1 }).unknown, ["extra"]);
});

test("a linked worktree and a bare repo's worktree resolve the checkout that holds the repo's files", () => {
  const dir = repo();
  const linked = join(folder(), "linked");
  sh("git", ["worktree", "add", "-q", "--detach", linked], { cwd: dir });
  assert.equal(realpathSync(sourceCheckout(linked)), dir);
  const bare = join(folder(), "repo.git");
  sh("git", ["clone", "-q", "--bare", dir, bare]);
  const only = join(folder(), "only");
  sh("git", ["worktree", "add", "-q", "--detach", only], { cwd: bare });
  assert.equal(realpathSync(sourceCheckout(only)), realpathSync(only));
});

test("the command line answers in JSON and turns every failure into a reason", () => {
  const dir = repo();
  assert.equal(realpathSync(main(["survey"], dir).out.source), dir);
  writeInto(dir, "answers.json", JSON.stringify(ANSWERS));
  assert.deepEqual(main(["setup", "--file", "answers.json", "--dry-run"], dir).out.written, []);
  assert.equal(existsSync(join(dir, SETUP_FILE)), false);
  for (const args of [[], ["open"], ["setup"], ["survey", "--force"]]) {
    const { code, out } = main(args, dir);
    assert.deepEqual([code, out.ok, typeof out.reason], [1, false, "string"]);
  }
});

test("a rewrite of the setup file keeps a key this version does not know", () => {
  const dir = repo();
  writeInto(dir, SETUP_FILE, JSON.stringify({ base: "dev", location: "../wt", later: true }));
  applySetup(dir, { copy: [] });
  assert.equal(JSON.parse(readFileSync(join(dir, SETUP_FILE), "utf8")).later, true);
});

test("a folder is offered with a line that matches it only at the top, and its credentials are judged by their folder", () => {
  const dir = repo();
  writeInto(dir, ".gitignore", "secrets/\n");
  writeInto(dir, "secrets/token", "t\n");
  const found = candidate(survey(dir), "secrets");
  assert.deepEqual([found.patterns, found.credentials], [["/secrets/"], ["secrets/token"]]);
});

test("a candidate that is a checkout of its own is counted and never walked", () => {
  const dir = repo();
  gitInit(join(dir, "vendored-copy"));
  writeInto(dir, "vendored-copy/file", "x\n");
  const found = candidate(survey(dir), "vendored-copy");
  assert.deepEqual([found.files, found.checkouts], [0, 1]);
});

test("a bare repo stored inside another checkout is not resolved to that checkout", () => {
  const outer = repo();
  const bare = join(outer, "inner.git");
  sh("git", ["clone", "-q", "--bare", outer, bare]);
  const only = join(folder(), "only");
  sh("git", ["worktree", "add", "-q", "--detach", only], { cwd: bare });
  assert.equal(realpathSync(sourceCheckout(only)), realpathSync(only));
});

test("the dry run asks about a link that points at a credential file", process.platform === "win32" ? { skip: "a file link needs a privilege on Windows" } : {}, () => {
  const dir = repo();
  symlinkSync("../.env", join(dir, "graphify-out/settings"));
  assert.deepEqual(applySetup(dir, ANSWERS, { dryRun: true }).needsApproval, ["graphify-out/settings"]);
});

test("files that lie together beside tracked ones are reported with their readers, their include lines and their dated copies", () => {
  const dir = repo();
  writeInto(dir, "docs/x.md", "Read scripts/one.local.txt first.\n");
  writeInto(dir, "docs/y.md", "two.local.txt holds the rest.\n");
  sh("git", ["add", "docs"], { cwd: dir });
  for (const name of ["one", "two", "2026-12-30"]) writeInto(dir, `scripts/${name}.local.txt`, "x\n");
  const found = candidate(survey(dir), "scripts");
  assert.deepEqual([found.beside, found.files, found.dated], ["tracked files", 4, ["2026-12-30.local.txt"]]);
  assert.deepEqual(found.mentionedBy, ["docs/x.md", "docs/y.md"]);
  assert.deepEqual(found.patterns, ["scripts/one.local.txt", "scripts/redaction-terms.local.txt", "scripts/two.local.txt"]);
  assert.deepEqual(applySetup(dir, { ...ANSWERS, copy: found.patterns }, { dryRun: true }).files.map((f) => f.path), found.patterns);
});

const noDenial = process.platform === "win32" || process.getuid?.() === 0 ? { skip: "a folder cannot be made unreadable here" } : {};

test("a folder that cannot be read is named and the rest is still surveyed", noDenial, () => {
  const dir = repo();
  writeInto(dir, ".gitignore", "local/\nsealed/\n.env\n");
  for (const file of ["local/notes", "local/pg/data", "sealed/data"]) writeInto(dir, file, "1234");
  const closed = ["local/pg", "sealed"].map((folder) => join(dir, folder));
  closed.forEach((folder) => chmodSync(folder, 0o000));
  try {
    const found = survey(dir);
    const local = candidate(found, "local");
    assert.deepEqual([local.files, local.unreadable, local.patterns], [1, ["local/pg"], ["/local/"]]);
    assert.deepEqual(candidate(found, "sealed").unreadable, ["sealed"]);
    assert.ok(candidate(found, ".env"));
  } finally {
    closed.forEach((folder) => chmodSync(folder, 0o700));
  }
});

test("a dry run names a declared folder git cannot open beside what it would copy", noDenial, () => {
  const dir = repo();
  writeInto(dir, "pgdata/data", "1234");
  chmodSync(join(dir, "pgdata"), 0o000);
  try {
    const report = applySetup(dir, { ...ANSWERS, copy: [".env", "pgdata/"] }, { dryRun: true });
    assert.deepEqual(report.files.map((f) => f.path), [".env"]);
    assert.ok(report.unopened?.some((u) => u.path === "pgdata/" && u.reason), JSON.stringify(report));
  } finally {
    chmodSync(join(dir, "pgdata"), 0o700);
  }
});

test("the remote is origin, else the only one, and several without an origin are refused", () => {
  const dir = repo();
  const add = (name) => sh("git", ["remote", "add", name, dir], { cwd: dir });
  assert.equal(remoteOf(dir), null);
  add("upstream");
  assert.equal(remoteOf(dir), "upstream");
  add("fork");
  assert.throws(() => remoteOf(dir), /no remote is called origin and there are several: fork, upstream/);
  add("origin");
  assert.equal(remoteOf(dir), "origin");
});
