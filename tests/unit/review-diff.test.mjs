import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { DIFF_FILE, PAGE_BYTES, PAGE_LINES, proveDiff, receiptProblem, renderDiff, unpaged, writeDiff } from "../../scripts/review-diff.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, gitInit, makeRepo, receiptOf, sh } from "./helpers.mjs";

const put = (repo, path, content) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
};
const head = (repo, rev = "HEAD") => sh("git", ["rev-parse", rev], { cwd: repo }).trim();

// One commit holding `files` past the root commit, as the range a review reads.
function branchWith(files) {
  const repo = makeRepo();
  for (const [path, content] of Object.entries(files)) put(repo, path, content);
  commitAll(repo, "feature");
  return { repo, dir: join(repo, ".devcycle", "review", "round-1"), range: { base: head(repo, "HEAD~1"), branch: head(repo), cwd: repo } };
}

const numbered = (n, tail = "") => Array.from({ length: n }, (_, i) => `const value${i} = compute(${i}, "some argument");`).join("\n") + `\n${tail}`;
const DEFECT = "module.exports = dividesByZero;\n";

// Each page as Read would return it for the offset and limit its marker names.
function pagesByRange(file, firstLimit) {
  const lines = readFileSync(file, "utf8").split("\n");
  const pages = [];
  let range = { offset: 1, limit: firstLimit };
  while (range) {
    const page = lines.slice(range.offset - 1, range.offset - 1 + range.limit);
    pages.push(page);
    const next = /next: Read offset (\d+) limit (\d+) ===$/.exec(page.at(-1));
    range = next && { offset: Number(next[1]), limit: Number(next[2]) };
  }
  return pages;
}

test("a diff over 30,000 characters is paged, every page under both limits and reachable from the first", () => {
  const { dir, range } = branchWith({ "src/a.js": numbered(900, DEFECT) });
  const out = writeDiff(dir, range);
  assert.ok(out.bytes > 30_000, `the fixture diff is only ${out.bytes} bytes`);
  const pages = pagesByRange(out.file, out.firstLimit);
  assert.equal(pages.length, out.pages);
  assert.ok(pages.length > 1);
  for (const [i, page] of pages.entries()) {
    assert.ok(Buffer.byteLength(page.join("\n") + "\n") <= PAGE_BYTES, `page ${i + 1} is over the byte limit`);
    assert.ok(page.length <= PAGE_LINES, `page ${i + 1} is over the line limit`);
    assert.match(page.at(-1), new RegExp(`^=== page ${i + 1} of ${pages.length} \\| code [0-9a-f]{8} \\| `));
  }
  assert.ok(pages.at(-1).includes("+module.exports = dividesByZero;"), "the defect sits on the last page");
  assert.ok(!pages[0].join("\n").includes("dividesByZero"));
});

test("many short lines are paged by the line limit", () => {
  const { dir, range } = branchWith({ "src/short.txt": "x\n".repeat(PAGE_LINES * 2) });
  const out = writeDiff(dir, range);
  assert.deepEqual(pagesByRange(out.file, out.firstLimit).map((p) => p.length <= PAGE_LINES), Array(out.pages).fill(true));
  assert.equal(out.pages, 3);
});

test("the header names both commits, and an excluded file only by its counts", () => {
  const { dir, range } = branchWith({ "src/a.js": "export {};\n", "package-lock.json": "{\n}\n", "logo.png": Buffer.from([0, 1, 2, 0]) });
  const out = writeDiff(dir, range);
  const text = readFileSync(out.file, "utf8");
  assert.deepEqual([out.files, out.leftOut], [2, ["package-lock.json"]]);
  assert.ok(text.includes(`merge base: ${range.base}\nbranch: ${range.branch}\nfiles: 2 shown, 1 left out\n`));
  assert.match(text, /^left out \(.*\): package-lock\.json \+2 -0$/m);
  assert.match(text, /^binary, no lines to show: logo\.png$/m);
  assert.ok(!text.includes("diff --git a/package-lock.json"));
});

test("a line longer than a page is split between characters and joins back unchanged", () => {
  const long = "é→".repeat(9000);
  const { dir, range } = branchWith({ "src/long.txt": `${long}\nafter\n` });
  const out = writeDiff(dir, range);
  const text = readFileSync(out.file, "utf8");
  assert.ok(out.pages > 1);
  assert.ok(!text.includes("\uFFFD"), "a character was cut in half");
  assert.ok(unpaged(text).split("\n").includes(`+${long}`));
});

test("a rename, a deletion, a mode change and a file with no final newline all pass the proof", () => {
  const repo = makeRepo();
  for (const [path, content] of [["old name.txt", numbered(20)], ["gone.txt", "a\nb\n"], ["run.sh", "echo\n"], ["-- odd.txt", "-- x\n++ y"]]) put(repo, path, content);
  commitAll(repo, "base");
  sh("git", ["mv", "old name.txt", "new name.txt"], { cwd: repo });
  sh("git", ["rm", "-q", "gone.txt"], { cwd: repo });
  put(repo, "-- odd.txt", "++ y\n-- z");
  sh("git", ["add", "-A"], { cwd: repo });
  sh("git", ["update-index", "--chmod=+x", "run.sh"], { cwd: repo });
  sh("git", ["-c", "user.name=t", "-c", "user.email=t@devcycle.invalid", "commit", "-qm", "change"], { cwd: repo });
  const out = writeDiff(join(repo, ".devcycle/review/round-1"), { base: head(repo, "HEAD~1"), branch: head(repo), cwd: repo });
  assert.equal(out.files, 4);
});

// Puts `content` in the index under a git file mode, so a symlink (120000) needs none on disk.
function stage(repo, mode, path, content) {
  const blob = sh("git", ["hash-object", "-w", "--stdin"], { cwd: repo, input: content }).trim();
  sh("git", ["update-index", "--add", "--cacheinfo", `${mode},${blob},${path}`], { cwd: repo });
}
// Not `commitAll`, which restages the working tree and so drops what `stage` put in the index.
const commitIndex = (repo, message) => sh("git", ["-c", "user.name=t", "-c", "user.email=t@devcycle.invalid", "commit", "-qm", message], { cwd: repo });

test("a file turned into a symlink, and a symlink into a file, keep every line of both halves", () => {
  const repo = makeRepo();
  // A symlink's content is its target with no final newline, so a file ending in that line shares it.
  // The brackets and the accent are there because git reads the one as a pattern and may recode the other.
  const file = "app/[id]/café.txt";
  stage(repo, "100644", file, "-- old\nshared/target");
  stage(repo, "120000", "link.txt", "shared/target");
  stage(repo, "100644", "z.txt", "one\n");
  commitIndex(repo, "base");
  stage(repo, "120000", file, "shared/target");
  stage(repo, "100644", "link.txt", "++ new\nshared/target");
  stage(repo, "100644", "z.txt", "two\n");
  commitIndex(repo, "change both types");
  const dir = join(repo, ".devcycle/review/round-1");
  const range = { base: head(repo, "HEAD~1"), branch: head(repo), cwd: repo };

  const out = writeDiff(dir, range);
  assert.equal(out.files, 3);
  const text = readFileSync(out.file, "latin1");
  const changed = unpaged(text).split("\n").filter((l) => /^[-+]/.test(l) && !/^(---|\+\+\+) ("?[ab]\/|\/dev\/null)/.test(l));
  assert.deepEqual(changed, ["--- old", "-shared/target", "+shared/target", "-shared/target", "+++ new", "+shared/target", "-one", "+two"]);
  const { shown } = renderDiff(range);
  assert.throws(() => proveDiff(text.replace("--- old\n", ""), shown), /holds \+1 -1 for app\/\[id\]\/caf.*\.txt, git reports \+1 -2/);
  assert.throws(() => proveDiff(text.replace("+++ new\n", ""), shown), /holds \+1 -1 for link\.txt, git reports \+2 -1/);
  assert.equal(receiptProblem(dir, range, receiptOf(out.file)), null);
});

test("a binary file, a left-out file and a moved file can each be replaced by a symlink", () => {
  const repo = makeRepo();
  stage(repo, "100644", "logo.png", Buffer.from([0, 1, 2, 0]));
  stage(repo, "100644", "package-lock.json", "{\n}\n");
  stage(repo, "100644", "run.sh", "echo one\necho two\n");
  commitIndex(repo, "base");
  stage(repo, "120000", "logo.png", "assets/logo.png");
  stage(repo, "120000", "package-lock.json", "locks/package-lock.json");
  stage(repo, "100644", "bin/run.sh", "echo one\necho two\n");
  stage(repo, "120000", "run.sh", "bin/run.sh");
  commitIndex(repo, "replace by links");

  const out = writeDiff(join(repo, ".devcycle/review/round-1"), { base: head(repo, "HEAD~1"), branch: head(repo), cwd: repo });
  assert.deepEqual([out.files, out.leftOut], [3, ["package-lock.json"]]);
  const text = readFileSync(out.file, "latin1");
  assert.match(text, /^left out \(.*\): package-lock\.json \+1 -2$/m);
  assert.ok(!text.includes("diff --git a/package-lock.json"));
  assert.ok(!text.includes("no lines to show"), "the symlink that replaced the binary file has a line");
  for (const line of ["Binary files a/logo.png and /dev/null differ", "+assets/logo.png", "+echo one", "-echo two", "+bin/run.sh"]) {
    assert.ok(text.includes(`\n${line}\n`), `${line} is missing`);
  }
});

test("the user's git settings do not change the file", () => {
  const repo = makeRepo();
  stage(repo, "100644", "src/a.js", numbered(12));
  stage(repo, "100644", "src/kind.txt", "was a file\n");
  commitIndex(repo, "base");
  put(repo, ".gitattributes", "*.js diff=upper\n");
  sh("git", ["add", ".gitattributes"], { cwd: repo });
  stage(repo, "100644", "src/a.js", numbered(12).replace("value6 ", "changed "));
  stage(repo, "120000", "src/kind.txt", "a.js");
  commitIndex(repo, "change");
  const range = { base: head(repo, "HEAD~1"), branch: head(repo), cwd: repo };
  const before = renderDiff(range).text;
  for (const [key, value] of [["color.ui", "always"], ["diff.noprefix", "true"], ["diff.context", "0"], ["diff.external", "false"],
    ["diff.suppressBlankEmpty", "true"], ["diff.upper.textconv", "tr a-z A-Z <"]]) sh("git", ["config", key, value], { cwd: repo });
  assert.equal(renderDiff(range).text, before);
  config(repo, "core.abbrev", "40");
  // One at a time: where it reaches git, each changes or stops the diff by itself.
  for (const vars of [{ GIT_DIFF_OPTS: "--unified=0" }, { GIT_LITERAL_PATHSPECS: "1" }]) {
    withEnv(vars, () => assert.equal(renderDiff(range).text, before));
  }
});

test("the user's own attributes file and git config take no line out of the diff", () => {
  const { dir, range } = branchWith({ "src/a.js": "added js\n", "src/b.ts": "added ts\n" });
  const home = makeTempDir("devcycle-home-");
  put(home, ".config/git/attributes", "*.js -diff\n");
  put(home, "ts-attributes", "*.ts -diff\n");
  put(home, ".gitconfig", `[core]\n\tattributesFile = ${join(home, "ts-attributes").replaceAll("\\", "/")}\n`);
  const out = withEnv({ HOME: home, XDG_CONFIG_HOME: join(home, ".config") }, () => writeDiff(dir, range));
  const text = readFileSync(out.file, "utf8");
  assert.ok(hasLine(text, "+added js"), "the attributes under XDG_CONFIG_HOME reached the diff");
  assert.ok(hasLine(text, "+added ts"), "the attributes file named in ~/.gitconfig reached the diff");
});

test("the diff starts at the merge base, not at the base's tip", () => {
  const { repo, range } = branchWith({ "src/a.js": "export {};\n" });
  sh("git", ["checkout", "-q", "-b", "other", "HEAD~1"], { cwd: repo });
  put(repo, "src/other.js", "export {};\n");
  commitAll(repo, "other");
  const { text, shown } = renderDiff({ ...range, base: head(repo) });
  assert.deepEqual(shown.map((f) => f.path), ["src/a.js"]);
  assert.ok(text.includes(`merge base: ${range.base}\n`));
});

test("proveDiff refuses a file with a changed line missing, or a whole file missing", () => {
  const { range } = branchWith({ "src/a.js": "one\ntwo\n", "src/b.js": "three\n" });
  const { text, shown } = renderDiff(range);
  proveDiff(text, shown);
  assert.throws(() => proveDiff(text.replace("+two\n", ""), shown), /holds \+1 -0 for src\/a\.js, git reports \+2 -0/);
  assert.throws(() => proveDiff(text, [...shown, { path: "src/c.js", added: 1, removed: 0 }]), /holds 2 files, git reports 3/);
});

test("a receipt passes only with every page's code, and a refusal names the pages but no code", () => {
  const { dir, range } = branchWith({ "src/a.js": numbered(900, DEFECT) });
  const { file, pages } = writeDiff(dir, range);
  const full = receiptOf(file);
  assert.equal(receiptProblem(dir, range, full), null);
  const firstOnly = receiptProblem(dir, range, { 1: full[1] });
  assert.match(firstOnly, new RegExp(`for page 2(, \\d+)* of ${pages}$`));
  assert.ok(Object.values(full).every((code) => !firstOnly.includes(code)));
  assert.match(receiptProblem(dir, range, { ...full, [pages]: "00000000" }), new RegExp(`for page ${pages} of ${pages}$`));
  for (const bad of [undefined, null, "all pages", Object.values(full)]) assert.match(receiptProblem(dir, range, bad), /must map each of the/);
});

test("rewriting the file for the same commits keeps its codes; an altered or outdated file is refused", () => {
  const { repo, dir, range } = branchWith({ "src/a.js": "one\n" });
  const { file } = writeDiff(dir, range);
  const receipt = receiptOf(file);
  writeDiff(dir, range);
  assert.deepEqual(receiptOf(file), receipt);

  writeFileSync(file, readFileSync(file, "utf8").replace("+one", "+two"));
  assert.throws(() => receiptProblem(dir, range, receipt), /is not the diff of this branch: run write-diff/);

  writeDiff(dir, range);
  put(repo, "src/a.js", "moved\n");
  commitAll(repo, "move the branch");
  assert.throws(() => receiptProblem(dir, { ...range, branch: head(repo) }, receipt), /is not the diff of this branch/);
});

test("no diff file, and two commits with no shared history, are errors", () => {
  const { repo, dir, range } = branchWith({ "src/a.js": "one\n" });
  assert.throws(() => receiptProblem(dir, range, {}), /no diff file at .*_diff\.txt: run write-diff/);
  sh("git", ["checkout", "-q", "--orphan", "alone"], { cwd: repo });
  commitAll(repo, "alone");
  assert.throws(() => writeDiff(dir, { ...range, base: head(repo) }), /share no history/);
  assert.equal(existsSync(join(dir, DIFF_FILE)), false);
});

// Sets process.env entries for one call, and puts the old values back.
function withEnv(vars, body) {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try {
    return body();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const config = (repo, key, value) => sh("git", ["config", key, value], { cwd: repo });
const hasLine = (text, line) => text.split("\n").includes(line);
const reviewDir = (repo) => join(repo, ".devcycle", "review", "round-1");

test("no attribute and no setting takes a text file's changed lines out of the diff", () => {
  const texts = ["src/branch-attr.js", "src/branch-macro.ts", "src/info.py", "src/core-file.rb", "src/driver.go"];
  const { repo, dir, range } = branchWith({
    ...Object.fromEntries(texts.map((path) => [path, `added in ${path}\n`])),
    "logo.png": Buffer.from([0, 1, 2, 0]),
    ".gitattributes": "*.js -diff\n*.ts binary\n*.go diff=opaque\n",
  });
  put(repo, ".git/info/attributes", "*.py -diff\n");
  const elsewhere = join(makeTempDir("devcycle-attributes-"), "attributes");
  writeFileSync(elsewhere, "*.rb -diff\n");
  config(repo, "core.attributesFile", elsewhere);
  config(repo, "diff.opaque.binary", "true");

  const check = (cwd, out) => {
    const text = readFileSync(out.file, "utf8");
    for (const path of texts) assert.ok(hasLine(text, `+added in ${path}`), `${path} lost its line`);
    assert.deepEqual(text.match(/^binary, no lines to show: .*$/gm), ["binary, no lines to show: logo.png"]);
    assert.equal(receiptProblem(dirname(out.file), { ...range, cwd }, receiptOf(out.file)), null);
  };
  check(repo, writeDiff(dir, range));

  config(repo, "core.bigFileThreshold", "1");
  check(repo, writeDiff(dir, range));

  const tree = join(makeTempDir("devcycle-linked-"), "tree");
  sh("git", ["worktree", "add", "-q", "--detach", tree], { cwd: repo });
  check(tree, writeDiff(reviewDir(tree), { ...range, cwd: tree }));
});

test("a partial clone and a SHA-256 repository are diffed like any other", () => {
  const source = branchWith({ "src/a.js": "one\n" });
  config(source.repo, "uploadpack.allowFilter", "true");
  const clone = join(makeTempDir("devcycle-partial-"), "clone");
  sh("git", ["clone", "-q", "--no-checkout", "--filter=blob:none", pathToFileURL(source.repo).href, clone]);
  const partial = writeDiff(reviewDir(clone), { ...source.range, cwd: clone });
  assert.ok(hasLine(readFileSync(partial.file, "utf8"), "+one"));

  const repo = makeTempDir("devcycle-sha256-");
  gitInit(repo, ["--object-format=sha256"]);
  const commit = () => sh("git", ["-c", "user.name=t", "-c", "user.email=t@devcycle.invalid", "commit", "-q", "--allow-empty", "-m", "c"], { cwd: repo });
  commit();
  put(repo, "a.js", "two\n");
  sh("git", ["add", "a.js"], { cwd: repo });
  commit();
  const out = writeDiff(reviewDir(repo), { base: head(repo, "HEAD~1"), branch: head(repo), cwd: repo });
  assert.ok(hasLine(readFileSync(out.file, "utf8"), "+two"));
});

test("a move into or out of an excluded path keeps the lines of the side that is not excluded", () => {
  const repo = makeRepo();
  const moves = [["src/to-build.js", "build/to-build.js"], ["src/to-dist.js", "dist/to-dist.js"], ["src/to-vendor.js", "vendor/to-vendor.js"],
    ["build/out-of-build.js", "src/out-of-build.js"], ["src/stays.js", "lib/stays.js"], ["vendor/kept.js", "dist/kept.js"]];
  for (const [from] of moves) put(repo, from, numbered(12, `// ${from}\n`));
  commitAll(repo, "base");
  for (const [from, to] of moves) {
    mkdirSync(dirname(join(repo, to)), { recursive: true });
    sh("git", ["mv", from, to], { cwd: repo });
  }
  commitAll(repo, "move");
  const range = { base: head(repo, "HEAD~1"), branch: head(repo), cwd: repo };
  const out = writeDiff(reviewDir(repo), range);
  const text = readFileSync(out.file, "utf8");

  for (const name of ["src/to-build.js", "src/to-dist.js", "src/to-vendor.js"]) {
    assert.ok(text.includes(`diff --git a/${name} b/${name}\ndeleted file mode`), `${name} is not shown as removed`);
    assert.ok(hasLine(text, `-// ${name}`), `the lines of ${name} are gone`);
  }
  assert.ok(text.includes("diff --git a/src/out-of-build.js b/src/out-of-build.js\nnew file mode"));
  assert.ok(hasLine(text, "+// build/out-of-build.js"));
  assert.ok(text.includes("rename from src/stays.js\nrename to lib/stays.js"), "a move between two shown paths stays a move");
  assert.deepEqual(out.leftOut.sort(), ["build/out-of-build.js", "build/to-build.js", "dist/kept.js", "dist/to-dist.js", "vendor/to-vendor.js"]);
  assert.match(text, /^left out \(.*\): build\/to-build\.js \+13 -0$/m);
  assert.equal(receiptProblem(reviewDir(repo), range, receiptOf(out.file)), null);
});

test("a submodule bump is shown even where git is told to ignore the submodule", () => {
  const repo = makeRepo();
  const [old, next] = ["1".repeat(40), "2".repeat(40)];
  const point = (sha) => sh("git", ["update-index", "--add", "--cacheinfo", `160000,${sha},lib`], { cwd: repo });
  point(old);
  commitIndex(repo, "base");
  put(repo, ".gitmodules", '[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n\tignore = all\n');
  sh("git", ["add", ".gitmodules"], { cwd: repo });
  point(next);
  commitIndex(repo, "bump");
  config(repo, "diff.ignoreSubmodules", "all");
  const out = writeDiff(reviewDir(repo), { base: head(repo, "HEAD~1"), branch: head(repo), cwd: repo });
  const text = readFileSync(out.file, "utf8");
  assert.ok(hasLine(text, `-Subproject commit ${old}`) && hasLine(text, `+Subproject commit ${next}`), "the bump is missing");
});

test("a carriage return before 'diff --git ' inside a line does not start a new file", () => {
  const line = "const s = 'x\rdiff --git a/b b/b';";
  const { dir, range } = branchWith({ "src/cr.js": `${line}\n` });
  const out = writeDiff(dir, range);
  assert.equal(out.files, 1);
  assert.ok(hasLine(readFileSync(out.file, "utf8"), `+${line}`));
});

test("a tab in a file name is part of the name", { skip: process.platform === "win32" }, () => {
  const repo = makeRepo();
  stage(repo, "100644", "kind\tchange", "old\n");
  commitIndex(repo, "base");
  stage(repo, "120000", "kind\tchange", "target");
  stage(repo, "100644", "src/yarn.lock\tevil.js", "hidden()\n");
  commitIndex(repo, "change");
  const out = writeDiff(reviewDir(repo), { base: head(repo, "HEAD~1"), branch: head(repo), cwd: repo });
  assert.deepEqual([out.files, out.leftOut], [2, []]);
  assert.ok(hasLine(readFileSync(out.file, "utf8"), "+hidden()"));
});

test("the written path is absolute when the directory is given relative", () => {
  const { dir, range } = branchWith({ "src/a.js": "one\n" });
  const out = writeDiff(relative(process.cwd(), dir), range);
  assert.ok(isAbsolute(out.file), out.file);
  assert.equal(out.file, join(dir, DIFF_FILE));
});

// Runs `body` with a `git` on PATH that runs `script`, which finds the arguments in `args` and the real
// git's path in `real`.
function withGitShim(script, body) {
  const real = process.env.PATH.split(delimiter).map((d) => join(d, "git")).find((path) => existsSync(path));
  const shim = makeTempDir("devcycle-git-shim-");
  writeFileSync(join(shim, "git"), `#!${process.execPath}
const { spawnSync } = require("node:child_process");
const real = ${JSON.stringify(real)};
const args = process.argv.slice(2);
${script}`);
  chmodSync(join(shim, "git"), 0o755);
  return withEnv({ PATH: `${shim}${delimiter}${process.env.PATH}` }, body);
}

// A `git` on PATH that reports one added line too many, so the patch and the count disagree.
test("writeDiff refuses the file it wrote when its lines do not match git's count", { skip: process.platform === "win32" }, () => {
  const { dir, range } = branchWith({ "src/a.js": "one\n" });
  const script = `const r = spawnSync(real, args, { stdio: ["inherit", "pipe", "inherit"] });
const out = r.stdout.toString("latin1");
process.stdout.write(args.includes("--numstat") ? out.replace("1\\t0\\t", "2\\t0\\t") : out, "latin1");
process.exitCode = r.status;
`;
  assert.throws(() => withGitShim(script, () => writeDiff(dir, range)), /holds \+1 -0 for src\/a\.js, git reports \+2 -0/);
});

// A branch that moves each named file across the excluded boundary: the first half into build/, the
// rest out of it.
function movesAcross(names) {
  const repo = makeRepo();
  const moves = names.map((name, i) => (i < names.length / 2 ? [`src/${name}`, `build/${name}`] : [`build/${name}`, `src/${name}`]));
  for (const [from] of moves) put(repo, from, numbered(3, `// ${from}\n`));
  commitAll(repo, "base");
  for (const [from, to] of moves) {
    mkdirSync(dirname(join(repo, to)), { recursive: true });
    renameSync(join(repo, from), join(repo, to));
  }
  commitAll(repo, "move");
  return { repo, moves, range: { base: head(repo, "HEAD~1"), branch: head(repo), cwd: repo } };
}

// writeDiff's output, and the command line of each git call it made.
function writeDiffCounted(repo, range) {
  const log = join(makeTempDir("devcycle-git-log-"), "calls");
  const script = `require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(args.join(" ")) + "\\n");
process.exitCode = spawnSync(real, args, { stdio: "inherit" }).status;
`;
  const out = withGitShim(script, () => writeDiff(reviewDir(repo), range));
  return { out, calls: readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) };
}

function assertSideShown(out, moves) {
  const text = readFileSync(out.file, "utf8");
  for (const [from, to] of moves) {
    assert.ok(hasLine(text, from.startsWith("src/") ? `-// ${from}` : `+// ${from}`), `the move to ${to} lost its lines`);
  }
}

test("the number of git calls does not grow with the number of moves", { skip: process.platform === "win32" }, () => {
  const [few, many] = [2, 12].map((count) => {
    const { repo, moves, range } = movesAcross(Array.from({ length: count }, (_, i) => `moved${i}.js`));
    const { out, calls } = writeDiffCounted(repo, range);
    assertSideShown(out, moves);
    return calls.length;
  });
  assert.equal(many, few);
});

test("thousands of characters of moved paths go on command lines Windows would take", { skip: process.platform === "win32" }, () => {
  const { repo, moves, range } = movesAcross(Array.from({ length: 400 }, (_, i) => `${"long-name-".repeat(18)}${i}.js`));
  const { out, calls } = writeDiffCounted(repo, range);
  assertSideShown(out, moves);
  const longest = Math.max(...calls.map((call) => call.length));
  assert.ok(longest < 32_767, `a git command line is ${longest} characters`);
});

test("a partial clone with a non-ASCII moved file needs no blob of an unchanged neighbour", () => {
  const repo = makeRepo();
  // Read as a pattern, the two bytes of "é" would also match "ab.js", whose blob the clone never fetches.
  put(repo, "build/é.js", "moved\n");
  put(repo, "ab.js", "never changed\n");
  commitAll(repo, "base");
  renameSync(join(repo, "build/é.js"), join(repo, "é.js"));
  commitAll(repo, "move");
  config(repo, "uploadpack.allowFilter", "true");
  const clone = join(makeTempDir("devcycle-partial-"), "clone");
  sh("git", ["clone", "-q", "--no-checkout", "--filter=blob:none", pathToFileURL(repo).href, clone]);
  const out = writeDiff(reviewDir(clone), { base: head(repo, "HEAD~1"), branch: head(repo), cwd: clone });
  assert.ok(hasLine(readFileSync(out.file, "utf8"), "+moved"));
});

test("a moved file whose name is stored with a combining accent keeps its lines", () => {
  const repo = makeRepo();
  const name = "e\u0301.js";
  // Or macOS would record the composed form of the name instead.
  config(repo, "core.precomposeunicode", "false");
  stage(repo, "100644", `build/${name}`, "moved\n");
  commitIndex(repo, "base");
  sh("git", ["update-index", "--force-remove", `build/${name}`], { cwd: repo });
  stage(repo, "100644", name, "moved\n");
  commitIndex(repo, "move");
  const out = writeDiff(reviewDir(repo), { base: head(repo, "HEAD~1"), branch: head(repo), cwd: repo });
  assert.ok(hasLine(readFileSync(out.file, "utf8"), "+moved"));
});

test("the page limits name the platform row they are derived from", () => {
  const facts = readFileSync(new URL("../../references/platform-sources.md", import.meta.url), "utf8");
  const row = facts.split("\n").find((line) => line.startsWith("| `read-output-limits` |")) ?? "";
  const limit = Number(/token limit, ([\d,]+) by default/.exec(row)?.[1].replace(",", ""));
  // Worst case: one token per byte, and three for each line number Read adds.
  assert.ok(PAGE_BYTES + 3 * PAGE_LINES < limit, `a page can hold more than ${limit} tokens`);
});
