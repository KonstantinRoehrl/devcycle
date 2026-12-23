import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DIFF_FILE, PAGE_BYTES, PAGE_LINES, proveDiff, receiptProblem, renderDiff, unpaged, writeDiff } from "../../scripts/review-diff.mjs";
import { commitAll, makeRepo, receiptOf, sh } from "./helpers.mjs";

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
  const { repo, range } = branchWith({ "src/a.js": "one\n\ntwo\n", ".gitattributes": "*.js diff=upper\n" });
  const before = renderDiff(range).text;
  for (const [key, value] of [["color.ui", "always"], ["diff.noprefix", "true"], ["diff.context", "0"], ["diff.external", "false"],
    ["diff.suppressBlankEmpty", "true"], ["diff.upper.textconv", "tr a-z A-Z <"]]) sh("git", ["config", key, value], { cwd: repo });
  assert.equal(renderDiff(range).text, before);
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

test("the page limits name the platform row they are derived from", () => {
  const facts = readFileSync(new URL("../../references/platform-sources.md", import.meta.url), "utf8");
  const row = facts.split("\n").find((line) => line.startsWith("| `read-output-limits` |")) ?? "";
  const limit = Number(/token limit, ([\d,]+) by default/.exec(row)?.[1].replace(",", ""));
  // Worst case: one token per byte, and three for each line number Read adds.
  assert.ok(PAGE_BYTES + 3 * PAGE_LINES < limit, `a page can hold more than ${limit} tokens`);
});
