import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, makeRepo, sh } from "./helpers.mjs";

const SCRIPT = join(process.cwd(), "scripts/redaction-check.mjs");
const HASHES = join(process.cwd(), "scripts/redaction-hashes.txt");

// Every leaky fixture below is assembled from fragments so this file — which is itself
// tracked and scanned by the real run — never carries a literal a pattern would match.
const SLASH = "/";
const MAC_HOME = `${SLASH}Users${SLASH}someone`;
const LINUX_HOME = `${SLASH}home${SLASH}someone`;
const WINDOWS_HOME = "C:\\Users\\someone";
const SESSION_ID = ["0f9a1b2c", "3d4e", "5f60", "7a8b", "9c0d1e2f3a4b"].join("-");
const TRANSCRIPT_SLUG = `projects${SLASH}-Users-someone-Programming-thing`;

function makeFixture(files) {
  const dir = makeTempDir("redaction-check-");
  for (const [rel, content] of Object.entries(files)) writeFileSync(join(dir, rel), content, "utf8");
  return dir;
}

function run(dir, extra = []) {
  return execFileSync("node", [SCRIPT, "--dir", dir, ...extra], { encoding: "utf8" });
}

function assertFlags(files, expected, extra = []) {
  const dir = makeFixture(files);
  try {
    let stderr = "";
    assert.throws(
      () => run(dir, extra),
      (err) => {
        stderr = err.stderr ?? "";
        return true;
      },
    );
    assert.match(stderr, expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function assertPasses(files, extra = []) {
  const dir = makeFixture(files);
  try {
    assert.match(run(dir, extra), /redaction: ok/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("flags an absolute macOS home path", () => {
  assertFlags({ "a.md": `See ${MAC_HOME}/Programming/thing for details.\n` }, /home-directory path/);
});

test("flags an absolute Linux home path", () => {
  assertFlags({ "a.md": `Ran from ${LINUX_HOME}/work/thing last night.\n` }, /home-directory path/);
});

test("flags an absolute Windows home path", () => {
  assertFlags({ "a.md": `Ran from ${WINDOWS_HOME}\\work\\thing last night.\n` }, /home-directory path/);
});

test("flags a session id", () => {
  assertFlags({ "a.md": `Session ${SESSION_ID} carried the run.\n` }, /session id/);
});

test("flags a transcript path carrying an escaped project directory", () => {
  assertFlags({ "a.md": `Mined .claude/${TRANSCRIPT_SLUG}/x.jsonl\n` }, /local project directory/);
});

test("names the file and the class but never echoes the matched text", () => {
  const dir = makeFixture({ "leaky.md": `Session ${SESSION_ID}\n` });
  try {
    let stderr = "";
    assert.throws(
      () => run(dir),
      (err) => {
        stderr = err.stderr ?? "";
        return true;
      },
    );
    assert.match(stderr, /leaky\.md/);
    assert.ok(!stderr.includes(SESSION_ID), "the failure message must not reprint the leaked value");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("passes placeholder forms that carry no machine identity", () => {
  assertPasses({
    "a.md": "Run it from ~/.claude/plugins and set $HOME/.config as the target.\n",
    "b.md": "The transcript lives under .claude/projects/<escaped-cwd>/<session-id>.jsonl\n",
  });
});

test("passes hex strings that are not session ids", () => {
  assertPasses({
    "a.md": "Pinned to 3d3c42e5aac5ba805825da76410c181273ba90b1 (v7.0.1), released 2026-08-06.\n",
    "b.md": "Version 0.11.1 shipped; the tag is devcycle--v0.11.1.\n",
  });
});

// The no-argument path: a `git archive` extraction or an unpacked tarball is not a git
// checkout, and the gate has to keep working there rather than dying on `git ls-files`.
const runInCwd = (cwd) =>
  spawnSync(process.execPath, [SCRIPT, "--hashes", HASHES], { encoding: "utf8", cwd });

test("scans the working tree when run outside a git checkout, and still catches a leak", () => {
  const dir = makeFixture({ "a.md": `See ${MAC_HOME}/Programming/thing for details.\n` });
  try {
    const res = runInCwd(dir);
    assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
    assert.doesNotMatch(res.stderr, /not a git repository/);
    assert.match(res.stderr, /home-directory path/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("outside a git checkout it discloses the fallback and still skips node_modules", () => {
  const dir = makeFixture({ "a.md": "Run it from ~/.claude/plugins.\n" });
  mkdirSync(join(dir, "node_modules"));
  writeFileSync(join(dir, "node_modules", "leaky.md"), `Session ${SESSION_ID}\n`, "utf8");
  try {
    const res = runInCwd(dir);
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /redaction: ok/);
    assert.match(res.stderr, /not a git checkout/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inside a git checkout it still scans git's file list, not the whole tree", () => {
  const repo = makeRepo();
  writeFileSync(join(repo, "tracked.md"), "Nothing sensitive here at all.\n", "utf8");
  sh("git", ["add", "tracked.md"], { cwd: repo });
  // Untracked, so git's own file list excludes it: a tree walk would flag it.
  writeFileSync(join(repo, "untracked.md"), `Session ${SESSION_ID}\n`, "utf8");
  try {
    const res = runInCwd(repo);
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /redaction: ok/);
    assert.doesNotMatch(res.stderr, /not a git checkout/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a run that scanned no file at all fails instead of reporting ok", () => {
  const dir = makeFixture({});
  try {
    const res = spawnSync(process.execPath, [SCRIPT, "--dir", dir, "--hashes", HASHES], {
      encoding: "utf8",
      cwd: dir,
    });
    assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
    assert.match(res.stderr, /no files to scan/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --file: the same engine, one more caller. An untracked draft has no place in `git ls-files`
// and is not under any --dir, so without this flag the issue-draft screen could not run at all.
function runFile(path) {
  return execFileSync("node", [SCRIPT, "--file", path], { encoding: "utf8" });
}

test("--file flags a single file carrying a home-directory path", () => {
  const dir = makeFixture({ "draft.md": `body\n${MAC_HOME}${SLASH}notes\n` });
  try {
    let stderr = "";
    assert.throws(
      () => runFile(join(dir, "draft.md")),
      (err) => { stderr = err.stderr ?? ""; return true; },
    );
    assert.match(stderr, /contains an absolute home-directory path/);
    // The failure names the class and never reprints what it matched.
    assert.ok(!stderr.includes("someone"), "the failure message reprinted the match");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--file passes a clean file", () => {
  const dir = makeFixture({ "draft.md": "plugin version 0.12.0, profile thorough, 4 events\n" });
  try {
    assert.match(runFile(join(dir, "draft.md")), /redaction: ok/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--file on a missing path fails rather than reporting a clean scan", () => {
  const dir = makeFixture({});
  try {
    let stderr = "";
    assert.throws(
      () => runFile(join(dir, "does-not-exist.md")),
      (err) => { stderr = err.stderr ?? ""; return true; },
    );
    assert.match(stderr, /no files to scan|cannot read/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--file takes precedence over --dir rather than silently scanning both", () => {
  const dir = makeFixture({ "clean.md": "nothing here\n", "dirty.md": `${MAC_HOME}${SLASH}x\n` });
  try {
    assert.match(
      execFileSync("node", [SCRIPT, "--file", join(dir, "clean.md"), "--dir", dir], { encoding: "utf8" }),
      /redaction: ok/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The playbook invokes this script by an absolute ${CLAUDE_PLUGIN_ROOT} path from inside the
// *user's own repo*, so cwd is never this repo's root. The default deny-list path must resolve
// against the script's own location, not cwd, or every such invocation dies on ENOENT.
test("--file works when the caller's cwd is not this repo (default --hashes path)", () => {
  const dir = makeFixture({ "draft.md": "plugin version 0.12.0, profile thorough, 4 events\n" });
  try {
    const res = spawnSync(process.execPath, [SCRIPT, "--file", join(dir, "draft.md")], {
      encoding: "utf8",
      cwd: dir,
    });
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /redaction: ok/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A valueless --file (it was the last token on the command line) must not silently widen the
// scan to the whole git corpus and report a clean draft that was never actually read.
test("--file with no value fails naming the missing argument, rather than scanning the whole corpus", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--file"], { encoding: "utf8", cwd: process.cwd() });
  assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
  assert.match(res.stderr, /--file/);
});

// --dir is the playbook's privacy gate over gitignored files that `git ls-files` cannot see
// (playbooks/finishing-the-cycle.md uses `--dir .devcycle`). A silent fallback to the whole
// git corpus there would report success over a file set that structurally excludes the very
// files the gate exists to screen.
test("--dir with no value fails naming the missing argument, rather than scanning the whole corpus", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--dir"], { encoding: "utf8", cwd: process.cwd() });
  assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
  assert.match(res.stderr, /--dir/);
});

test("--dir immediately followed by another flag fails naming the missing argument", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--dir", "--hashes", HASHES], {
    encoding: "utf8",
    cwd: process.cwd(),
  });
  assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
  assert.match(res.stderr, /--dir/);
});

// --auto-redact takes no value, but while the parser treated every flag as value-taking it
// swallowed whatever followed. `--dir <clean> --auto-redact <leaky>` therefore scanned only the
// clean dir and printed `redaction: ok` while the named leaky corpus was never opened -- a false
// green on the privacy gate itself. The token must fall through to the positional refusal.
test("a valueless flag never swallows a corpus, leaving it unscanned under a green report", () => {
  const clean = makeFixture({ "a.md": "Nothing sensitive here at all.\n" });
  const leaky = makeFixture({ "b.md": `Session ${SESSION_ID} carried the run.\n` });
  try {
    const res = spawnSync(
      process.execPath,
      [SCRIPT, "--dir", clean, "--hashes", HASHES, "--auto-redact", leaky],
      { encoding: "utf8", cwd: process.cwd() },
    );
    assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
    assert.doesNotMatch(res.stdout, /redaction: ok/);
    assert.match(res.stderr, /unexpected argument/);
  } finally {
    rmSync(clean, { recursive: true, force: true });
    rmSync(leaky, { recursive: true, force: true });
  }
});

// --hashes with no value falls back to the shipped deny-list today, which is benign, but it is
// the same silent widening as --file/--dir and must fail the same way for consistency.
test("--hashes with no value fails naming the missing argument, rather than falling back silently", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--dir", process.cwd(), "--hashes"], {
    encoding: "utf8",
    cwd: process.cwd(),
  });
  assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
  assert.match(res.stderr, /--hashes/);
});

// `--file "$draft"` for an unset shell variable expands to `--file ""` — an empty string, not a
// missing argument — and must fail the same way a missing value does rather than falling through
// to the whole-corpus scan.
test("--file with an empty-string value fails the same way a missing value does", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--file", ""], { encoding: "utf8", cwd: process.cwd() });
  assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
  assert.match(res.stderr, /--file/);
});

test("--file with a whitespace-only value fails the same way a missing value does", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--file", "   "], { encoding: "utf8", cwd: process.cwd() });
  assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
  assert.match(res.stderr, /--file/);
});

test("--dir with an empty-string value fails the same way a missing value does", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--dir", ""], { encoding: "utf8", cwd: process.cwd() });
  assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
  assert.match(res.stderr, /--dir/);
});

test("--hashes with an empty-string value fails the same way a missing value does", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--dir", process.cwd(), "--hashes", ""], {
    encoding: "utf8",
    cwd: process.cwd(),
  });
  assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
  assert.match(res.stderr, /--hashes/);
});

test("--file=<path> (equals form) is recognised and flags a leak", () => {
  const dir = makeFixture({ "draft.md": `body\n${MAC_HOME}${SLASH}notes\n` });
  try {
    const res = spawnSync(process.execPath, [SCRIPT, `--file=${join(dir, "draft.md")}`], { encoding: "utf8" });
    assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
    assert.match(res.stderr, /contains an absolute home-directory path/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--hashes=<path> (equals form) is recognised and uses the named deny-list", () => {
  const term = "forbiddenword";
  const dir = makeFixture({
    "a.md": `This mentions ${term} once.\n`,
    "hashes.txt": `${createHash("sha256").update(term).digest("hex")}\n`,
  });
  try {
    const res = spawnSync(process.execPath, [SCRIPT, "--dir", dir, `--hashes=${join(dir, "hashes.txt")}`], {
      encoding: "utf8",
    });
    assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
    assert.match(res.stderr, /deny-listed term/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--file= with an empty value (equals form) fails naming --file, rather than scanning the whole corpus", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--file="], { encoding: "utf8", cwd: process.cwd() });
  assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
  assert.match(res.stderr, /--file/);
});

test("--file=<whitespace> (equals form) fails naming --file", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--file=   "], { encoding: "utf8", cwd: process.cwd() });
  assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
  assert.match(res.stderr, /--file/);
});

test("--dir= with an empty value (equals form) fails naming --dir", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--dir="], { encoding: "utf8", cwd: process.cwd() });
  assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
  assert.match(res.stderr, /--dir/);
});

test("--hashes= with an empty value (equals form) fails naming --hashes", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--dir", process.cwd(), "--hashes="], {
    encoding: "utf8",
    cwd: process.cwd(),
  });
  assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
  assert.match(res.stderr, /--hashes/);
});

// An unrecognised flag (a typo such as `--fil` for `--file`) must not fall through to scanning
// the whole git corpus and reporting a false green — the same silent-widening class the guard
// above fixes, reached by a different mistake. See the task report for why this is a hard error.
test("an unrecognised flag fails naming the flag, rather than falling through to the whole corpus", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--fil", "x"], { encoding: "utf8", cwd: process.cwd() });
  assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
  assert.match(res.stderr, /unrecognised flag --fil$/m,
    "the message must name the flag the caller actually typed — /--fil/ alone is satisfied by --file");
});

test("an unrecognised flag in equals form fails naming the flag", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--fil=x"], { encoding: "utf8", cwd: process.cwd() });
  assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
  assert.match(res.stderr, /unrecognised flag --fil$/m,
    "the message must name the flag the caller actually typed — /--fil/ alone is satisfied by --file");
});

// Dropping the flag name entirely is the same false green with nothing misspelled to notice:
// `redaction-check.mjs .devcycle` is the natural slip for `--dir .devcycle`, and this is the
// privacy gate — the bare token used to be discarded, so the run silently scanned `git ls-files`
// (which cannot see gitignored `.devcycle/`) and printed `redaction: ok` about a corpus it never
// opened.
test("a bare path fails naming the token, rather than scanning git ls-files and printing ok", () => {
  const dir = makeFixture({ "leaky.md": `path ${MAC_HOME}/secret/notes.md\n` });
  try {
    const res = spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8", cwd: process.cwd() });
    assert.notEqual(res.status, 0, `stdout: ${res.stdout}`);
    assert.doesNotMatch(res.stdout, /redaction: ok/);
    assert.ok(
      res.stderr.includes(`redaction-check: unexpected argument "${dir}"`),
      `stderr must name the token it refused, got: ${res.stderr}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --auto-redact: the same scan engine, but it first rewrites every detected class in place,
// then re-scans so the run's exit code proves the POST-rewrite state is clean.
test("--auto-redact rewrites every detected class in place, then the dir scans clean", () => {
  const dir = makeTempDir("redact-");
  const f = join(dir, "artifact.md");
  // Fixtures assembled from the fragment constants above, never literal patterns, so this test
  // file does not itself trip the tracked-tree redaction screen CI runs.
  writeFileSync(f, [
    `path ${MAC_HOME}/secret/notes.md`,
    `session ${SESSION_ID}`,
    `dir ${TRANSCRIPT_SLUG}`,
    "",
  ].join("\n"));
  const runCP = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
  const red = runCP(["--auto-redact", "--dir", dir]);
  assert.equal(red.status, 0, red.stderr);
  const after = readFileSync(f, "utf8");
  assert.ok(!after.includes(MAC_HOME));
  assert.ok(!after.includes(SESSION_ID));
  assert.ok(!after.includes(TRANSCRIPT_SLUG));
  assert.match(after, /<redacted-path>/);
  assert.match(after, /<redacted-session>/);
  assert.match(after, /<redacted-project>/);
  const rescan = runCP(["--dir", dir]);
  assert.equal(rescan.status, 0, rescan.stdout + rescan.stderr);
  rmSync(dir, { recursive: true, force: true });
});

test("--auto-redact leaves a clean file byte-identical (no gratuitous rewrites)", () => {
  const dir = makeTempDir("redact-");
  const f = join(dir, "clean.md");
  const original = "plugin version 0.12.0, profile thorough, 4 events\n";
  writeFileSync(f, original);
  try {
    const res = spawnSync(process.execPath, [SCRIPT, "--auto-redact", "--dir", dir], { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(readFileSync(f, "utf8"), original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--auto-redact redacts a deny-listed term in place without ever printing it, then scans clean", () => {
  const term = "forbiddenword";
  const dir = makeFixture({
    "a.md": `This mentions ${term} once.\n`,
    "hashes.txt": `${createHash("sha256").update(term).digest("hex")}\n`,
  });
  try {
    const hashes = join(dir, "hashes.txt");
    const red = spawnSync(process.execPath, [SCRIPT, "--auto-redact", "--dir", dir, "--hashes", hashes], { encoding: "utf8" });
    assert.equal(red.status, 0, red.stderr);
    const after = readFileSync(join(dir, "a.md"), "utf8");
    assert.ok(!after.includes(term), "the deny-listed term must be rewritten out of the file");
    assert.match(after, /<redacted-term>/);
    assert.ok(!red.stderr.includes(term), "the summary must never reprint the deny-listed term");
    const rescan = spawnSync(process.execPath, [SCRIPT, "--dir", dir, "--hashes", hashes], { encoding: "utf8" });
    assert.equal(rescan.status, 0, rescan.stdout + rescan.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--auto-redact without --dir or --file is refused (never rewrites the whole tracked tree)", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--auto-redact"], { encoding: "utf8" });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /--auto-redact requires an explicit --dir or --file/);
});

test("--auto-redact reports the spans it rewrote, per file, so a false-positive rewrite is visible", () => {
  const dir = makeTempDir("redact-");
  writeFileSync(join(dir, "artifact.md"), `path ${MAC_HOME}/x and session ${SESSION_ID}\n`);
  try {
    const res = spawnSync(process.execPath, [SCRIPT, "--auto-redact", "--dir", dir], { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /auto-redacted \d+ span\(s\) across 1 file\(s\)/);
    assert.match(res.stderr, /artifact\.md \(\d+\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A --dir that names nothing, or names a file rather than a directory, must fail with this
// script's own diagnostic — not a raw ENOENT/ENOTDIR stack thrown out of readdirSync in walk().
test("redaction-check: --dir on a nonexistent path prints a named diagnostic, not a stack", () => {
  const res = spawnSync(
    process.execPath,
    [SCRIPT, "--dir", join(tmpdir(), "c9-redaction-does-not-exist-xyz"), "--hashes", HASHES],
    { encoding: "utf8", cwd: process.cwd() },
  );
  assert.equal(res.status, 1);
  assert.match(res.stderr, /redaction-check: --dir .* is not a directory/);
  assert.doesNotMatch(res.stderr, /at \w+.*\(.*:\d+:\d+\)/); // no Node stack frame
});

test("redaction-check: --dir naming a file (not a directory) prints the named diagnostic", () => {
  const base = makeTempDir("c9-redaction-");
  const f = join(base, "afile.txt");
  writeFileSync(f, "hello\n");
  try {
    const res = spawnSync(process.execPath, [SCRIPT, "--dir", f, "--hashes", HASHES], {
      encoding: "utf8",
      cwd: process.cwd(),
    });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /redaction-check: --dir .* is not a directory/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("--advisory-identity: machine identity is reported to stderr but does not fail", () => {
  const dir = makeFixture({ "ev.txt": `ran in ${MAC_HOME}/proj\n` });
  try {
    const out = spawnSync("node", [SCRIPT, "--dir", dir, "--advisory-identity"], { encoding: "utf8" });
    assert.equal(out.status, 0, "advisory machine identity must not fail the gate");
    assert.match(out.stderr, /advisory/i);
    assert.match(out.stderr, /absolute home-directory path/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--advisory-identity does NOT downgrade a deny-listed term", () => {
  const token = "denyword";
  const hdir = makeTempDir("rh-");
  const hashesFile = join(hdir, "h.txt");
  writeFileSync(hashesFile, createHash("sha256").update(token).digest("hex") + "\n");
  const dir = makeFixture({ "a.md": `contains ${token} here\n` });
  try {
    const out = spawnSync("node", [SCRIPT, "--dir", dir, "--hashes", hashesFile, "--advisory-identity"], { encoding: "utf8" });
    assert.equal(out.status, 1, "a deny-listed term must hard-fail even under --advisory-identity");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(hdir, { recursive: true, force: true });
  }
});

test("inline `redaction-allow` exempts a single line from machine-identity classes", () => {
  const dir = makeFixture({ "doc.md": `example ${MAC_HOME}/x <!-- redaction-allow -->\nreal ${MAC_HOME}/y\n` });
  try {
    const out = spawnSync("node", [SCRIPT, "--dir", dir], { encoding: "utf8" });
    assert.equal(out.status, 1, "the un-marked second line must still flag");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const clean = makeFixture({ "doc.md": `example ${MAC_HOME}/x <!-- redaction-allow -->\n` });
  try {
    const out2 = spawnSync("node", [SCRIPT, "--dir", clean], { encoding: "utf8" });
    assert.equal(out2.status, 0, "a lone allow-marked line must pass");
  } finally {
    rmSync(clean, { recursive: true, force: true });
  }
});

test("inline `redaction-allow` never exempts a deny-listed term", () => {
  const term = "quarantineword";
  const hdir = makeTempDir("rh-");
  const hashesFile = join(hdir, "h.txt");
  writeFileSync(hashesFile, createHash("sha256").update(term).digest("hex") + "\n");
  const dir = makeFixture({ "a.md": `contains ${term} here <!-- redaction-allow -->\n` });
  try {
    const out = spawnSync("node", [SCRIPT, "--dir", dir, "--hashes", hashesFile], { encoding: "utf8" });
    assert.equal(out.status, 1, "a deny-listed term must still fail even on a redaction-allow-marked line");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(hdir, { recursive: true, force: true });
  }
});

test("still flags a deny-listed term, read from the hashes file", () => {
  const term = "forbiddenword";
  const dir = makeFixture({
    "a.md": `This mentions ${term} once.\n`,
    "hashes.txt": `${createHash("sha256").update(term).digest("hex")}\n`,
  });
  try {
    let stderr = "";
    assert.throws(
      () => execFileSync("node", [SCRIPT, "--dir", dir, "--hashes", join(dir, "hashes.txt")], {
        encoding: "utf8",
      }),
      (err) => {
        stderr = err.stderr ?? "";
        return true;
      },
    );
    assert.match(stderr, /deny-listed term/);
    assert.ok(!stderr.includes(term), "the failure message must not reprint the deny-listed term");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The per-destination allowance. Every case runs against a fixture deny-list and a temp allowance
// store, so neither the real deny-list nor the real home directory is read or written.
const ALLOWED_TERM = "destinationword";
const OTHER_TERM = "unrecordedword";

function allowanceFixture(draft, denyList) {
  const dir = makeTempDir("redaction-allow-");
  const hashes = join(dir, "hashes.txt");
  writeFileSync(hashes, denyList ?? [ALLOWED_TERM, OTHER_TERM].map((t) => createHash("sha256").update(t).digest("hex")).join("\n") + "\n");
  const draftFile = join(dir, "draft.md");
  writeFileSync(draftFile, draft);
  const store = join(dir, "state", "redaction-allow.json");
  const screen = (extra) =>
    spawnSync(process.execPath, [SCRIPT, "--file", draftFile, "--hashes", hashes, ...extra], {
      encoding: "utf8",
      env: { ...process.env, DEVCYCLE_REDACTION_ALLOW_FILE: store },
    });
  return { dir, draftFile, store, screen };
}

test("--repo: a deny-listed term fails while nothing is recorded for the destination", () => {
  const { dir, store, screen } = allowanceFixture(`Thanks from ${ALLOWED_TERM}.\n`);
  try {
    const res = screen(["--repo", "a/b"]);
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, /deny-listed term/);
    assert.throws(() => readFileSync(store, "utf8"), { code: "ENOENT" }, "a plain screen never writes the store");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--allow-found-terms records the term's hash only, never the term", () => {
  const { dir, store, screen } = allowanceFixture(`Thanks from ${ALLOWED_TERM}.\n`);
  try {
    const res = screen(["--repo", "a/b", "--allow-found-terms"]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /recorded 1 deny-listed term/);
    assert.ok(!res.stderr.includes(ALLOWED_TERM), "the record summary must never print the term");
    const text = readFileSync(store, "utf8");
    assert.ok(!text.includes(ALLOWED_TERM), "the store must never hold the term");
    assert.deepEqual(JSON.parse(text), { "a/b": [createHash("sha256").update(ALLOWED_TERM).digest("hex")] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a recorded allowance passes for its destination only, with the destination matched case-insensitively", () => {
  const { dir, screen } = allowanceFixture(`Thanks from ${ALLOWED_TERM}.\n`);
  try {
    assert.equal(screen(["--repo", "a/b", "--allow-found-terms"]).status, 0);
    assert.equal(screen(["--repo", "a/b"]).status, 0, "the recorded destination passes");
    assert.equal(screen([]).status, 1, "without --repo the term still fails");
    assert.equal(screen(["--repo", "c/d"]).status, 1, "another destination still fails");
    assert.equal(screen(["--repo", "A/B"]).status, 0, "the destination key is lower-cased");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a second, unrecorded deny-listed term in the same draft still fails", () => {
  const { dir, draftFile, screen } = allowanceFixture(`Thanks from ${ALLOWED_TERM}.\n`);
  try {
    assert.equal(screen(["--repo", "a/b", "--allow-found-terms"]).status, 0);
    writeFileSync(draftFile, `Thanks from ${ALLOWED_TERM} and ${OTHER_TERM}.\n`);
    const res = screen(["--repo", "a/b"]);
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, /deny-listed term \("u…"/);
    assert.doesNotMatch(res.stderr, /deny-listed term \("d…"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--repo never exempts a machine-identity class", () => {
  const { dir, draftFile, screen } = allowanceFixture(`Thanks from ${ALLOWED_TERM}.\n`);
  try {
    assert.equal(screen(["--repo", "a/b", "--allow-found-terms"]).status, 0);
    writeFileSync(draftFile, `Thanks from ${ALLOWED_TERM}, see ${MAC_HOME}/x.\n`);
    const res = screen(["--repo", "a/b"]);
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, /home-directory path/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--repo over --dir, a malformed --repo, and --allow-found-terms without --repo are each refused", () => {
  const { dir, store, screen } = allowanceFixture(`Thanks from ${ALLOWED_TERM}.\n`);
  try {
    const overDir = spawnSync(process.execPath, [SCRIPT, "--dir", dir, "--repo", "a/b"], {
      encoding: "utf8",
      env: { ...process.env, DEVCYCLE_REDACTION_ALLOW_FILE: store },
    });
    assert.equal(overDir.status, 1);
    assert.match(overDir.stderr, /redaction-check: --repo applies only to a single --file/);
    const fileAndDir = screen(["--dir", dir, "--repo", "a/b"]);
    assert.equal(fileAndDir.status, 1, "--file does not license --repo alongside --dir");
    assert.match(fileAndDir.stderr, /redaction-check: --repo applies only to a single --file/);
    for (const malformed of ["ab", "a/b/c", "/b", "a/"]) {
      const res = screen(["--repo", malformed]);
      assert.equal(res.status, 1, malformed);
      assert.match(res.stderr, /redaction-check: --repo must be owner\/name/);
    }
    const noRepo = screen(["--allow-found-terms"]);
    assert.equal(noRepo.status, 1);
    assert.match(noRepo.stderr, /redaction-check: --allow-found-terms requires --file with --repo, or --dir with --own-repo/);
    assert.throws(() => readFileSync(store, "utf8"), { code: "ENOENT" }, "a refused run records nothing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--auto-redact with --repo leaves an allowed term in place", () => {
  const { dir, draftFile, screen } = allowanceFixture(`Thanks from ${ALLOWED_TERM}.\n`);
  try {
    assert.equal(screen(["--repo", "a/b", "--allow-found-terms"]).status, 0);
    writeFileSync(draftFile, `Thanks from ${ALLOWED_TERM} and ${OTHER_TERM}.\n`);
    const res = screen(["--repo", "a/b", "--auto-redact"]);
    assert.equal(res.status, 0, res.stderr);
    const after = readFileSync(draftFile, "utf8");
    assert.ok(after.includes(ALLOWED_TERM), "the allowed term stays");
    assert.ok(!after.includes(OTHER_TERM), "an unallowed term is still rewritten");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --own-repo: the same allowance store, reached from a --dir corpus inside a git checkout whose
// origin remote names the repo. The fixture repo carries the deny-list outside the corpus.
const hashOf = (term) => createHash("sha256").update(term).digest("hex");

function ownRepoFixture(origin, corpus, denyList) {
  const repoDir = makeRepo();
  if (origin) sh("git", ["remote", "add", "origin", origin], { cwd: repoDir });
  const hashes = join(repoDir, "hashes.txt");
  writeFileSync(hashes, denyList ?? [ALLOWED_TERM, OTHER_TERM].map(hashOf).join("\n") + "\n");
  const corpusDir = join(repoDir, ".devcycle");
  mkdirSync(corpusDir);
  writeFileSync(join(corpusDir, "notes.md"), corpus);
  const store = join(repoDir, "state", "redaction-allow.json");
  const screen = (extra) =>
    spawnSync(process.execPath, [SCRIPT, "--dir", corpusDir, "--hashes", hashes, ...extra], {
      encoding: "utf8",
      env: { ...process.env, DEVCYCLE_REDACTION_ALLOW_FILE: store },
    });
  return { repoDir, corpusDir, store, screen };
}

test("--own-repo records the checkout's own name from the corpus, then passes it", () => {
  const { repoDir, store, screen } = ownRepoFixture("git@github.com:Owner/Name.git", `From ${ALLOWED_TERM}.\n`);
  try {
    const strict = screen(["--own-repo"]);
    assert.equal(strict.status, 1, strict.stdout);
    assert.match(strict.stderr, /deny-listed term/);
    const record = screen(["--own-repo", "--allow-found-terms"]);
    assert.equal(record.status, 0, record.stderr);
    assert.match(record.stderr, /recorded 1 deny-listed term/);
    assert.ok(!record.stderr.includes(ALLOWED_TERM), "the record summary must never print the term");
    assert.deepEqual(JSON.parse(readFileSync(store, "utf8")), { "owner/name": [hashOf(ALLOWED_TERM)] });
    assert.equal(screen(["--own-repo"]).status, 0, "the recorded own name passes");
    assert.equal(screen([]).status, 1, "without --own-repo the term still fails");
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test("--own-repo reads the --repo store key from scp, https and ssh origins alike", () => {
  for (const origin of ["git@github.com:Owner/Name.git", "https://github.com/owner/name.git", "ssh://git@github.com/owner/name"]) {
    const { repoDir, store, screen } = ownRepoFixture(origin, `From ${ALLOWED_TERM}.\n`);
    try {
      mkdirSync(join(repoDir, "state"));
      writeFileSync(store, JSON.stringify({ "owner/name": [hashOf(ALLOWED_TERM)] }));
      const res = screen(["--own-repo"]);
      assert.equal(res.status, 0, `${origin}: ${res.stderr}`);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  }
});

test("--own-repo with no origin, or an unparseable one, screens strictly and says so", () => {
  for (const origin of [null, "../upstream.git"]) {
    const { repoDir, store, screen } = ownRepoFixture(origin, `From ${ALLOWED_TERM}.\n`);
    try {
      mkdirSync(join(repoDir, "state"));
      writeFileSync(store, JSON.stringify({ "owner/name": [hashOf(ALLOWED_TERM)] }));
      const res = screen(["--own-repo"]);
      assert.equal(res.status, 1, `${origin}: ${res.stdout}`);
      assert.match(res.stderr, /--own-repo found no parseable origin remote — no allowance applied/);
      assert.match(res.stderr, /deny-listed term/);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  }
});

test("--own-repo --allow-found-terms with no resolvable origin exits 1 saying nothing was recorded", () => {
  for (const origin of [null, "../upstream.git", "git@gitlab.com:group/sub/project.git"]) {
    const { repoDir, store, screen } = ownRepoFixture(origin, `From ${ALLOWED_TERM}.\n`);
    try {
      const res = screen(["--own-repo", "--allow-found-terms"]);
      assert.equal(res.status, 1, `${origin}: ${res.stdout}`);
      assert.match(res.stderr, /--own-repo found no parseable origin remote — no allowance applied/);
      assert.match(res.stderr, /--allow-found-terms recorded nothing — --own-repo has no origin remote to record against/);
      assert.ok(!res.stderr.includes(ALLOWED_TERM), "the diagnostic must never print the term");
      assert.throws(() => readFileSync(store, "utf8"), { code: "ENOENT" }, `${origin}: a refused record writes nothing`);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  }
});

test("--own-repo records nothing when the corpus holds more than one distinct deny-listed term", () => {
  const { repoDir, store, screen } = ownRepoFixture("git@github.com:owner/name.git", `From ${ALLOWED_TERM} and ${OTHER_TERM}.\n`);
  try {
    const res = screen(["--own-repo", "--allow-found-terms"]);
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, /records only a single deny-listed term, and this corpus holds 2 — nothing recorded/);
    assert.ok(!res.stderr.includes(ALLOWED_TERM) && !res.stderr.includes(OTHER_TERM), "no term is printed");
    assert.throws(() => readFileSync(store, "utf8"), { code: "ENOENT" }, "a refused record writes nothing");
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test("the single-term refusal names the files holding an unrecorded term, or every holder when none is", () => {
  const { repoDir, corpusDir, store, screen } = ownRepoFixture("git@github.com:owner/name.git", `From ${ALLOWED_TERM}.\n`);
  try {
    writeFileSync(join(corpusDir, "other.md"), `Also ${OTHER_TERM}.\n`);
    mkdirSync(join(repoDir, "state"));
    writeFileSync(store, JSON.stringify({ "owner/name": [hashOf(ALLOWED_TERM)] }));
    const oneRecorded = screen(["--own-repo", "--allow-found-terms"]);
    assert.equal(oneRecorded.status, 1, oneRecorded.stdout);
    assert.match(oneRecorded.stderr, /nothing recorded; found in other\.md$/m);
    writeFileSync(store, JSON.stringify({ "owner/name": [hashOf(ALLOWED_TERM), hashOf(OTHER_TERM)] }));
    const bothRecorded = screen(["--own-repo", "--allow-found-terms"]);
    assert.equal(bothRecorded.status, 1, bothRecorded.stdout);
    assert.match(bothRecorded.stderr, /found in (notes\.md, other\.md|other\.md, notes\.md)$/m);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test("--own-repo never exempts machine identity, and the finish rerun records under --advisory-identity", () => {
  const { repoDir, screen } = ownRepoFixture("git@github.com:owner/name.git", `From ${ALLOWED_TERM}, see ${MAC_HOME}/x.\n`);
  try {
    const rerun = screen(["--advisory-identity", "--own-repo", "--allow-found-terms"]);
    assert.equal(rerun.status, 0, rerun.stderr);
    assert.match(rerun.stderr, /recorded 1 deny-listed term/);
    assert.match(rerun.stderr, /advisory \(machine identity/);
    const strict = screen(["--own-repo"]);
    assert.equal(strict.status, 1, strict.stdout);
    assert.match(strict.stderr, /home-directory path/);
    assert.doesNotMatch(strict.stderr, /deny-listed term/);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test("--own-repo with --file, with --repo, without --dir, and --allow-found-terms over a bare --dir are each refused", () => {
  const { repoDir, corpusDir, store, screen } = ownRepoFixture("git@github.com:owner/name.git", `From ${ALLOWED_TERM}.\n`);
  try {
    const run = (args) =>
      spawnSync(process.execPath, [SCRIPT, ...args], {
        cwd: repoDir,
        encoding: "utf8",
        env: { ...process.env, DEVCYCLE_REDACTION_ALLOW_FILE: store },
      });
    for (const args of [
      ["--own-repo", "--file", join(corpusDir, "notes.md")],
      ["--own-repo", "--dir", corpusDir, "--repo", "owner/name"],
      ["--own-repo"],
    ]) {
      const res = run(args);
      assert.equal(res.status, 1, args.join(" "));
      assert.match(res.stderr, /redaction-check: --own-repo applies only to a --dir corpus, never with --file or --repo/);
    }
    const bareDir = screen(["--allow-found-terms"]);
    assert.equal(bareDir.status, 1);
    assert.match(bareDir.stderr, /--allow-found-terms requires --file with --repo, or --dir with --own-repo/);
    assert.throws(() => readFileSync(store, "utf8"), { code: "ENOENT" }, "a refused run records nothing");
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

// A private source checkout: an origin remote, one distinctive top-level directory, and generic files.
function makeSourceRepo() {
  const dir = makeRepo();
  sh("git", ["remote", "add", "origin", "git@github.com:acme-corp/secret-ledger.git"], { cwd: dir });
  mkdirSync(join(dir, "payroll-engine"));
  writeFileSync(join(dir, "payroll-engine", "main.txt"), "x\n");
  writeFileSync(join(dir, "README.md"), "# r\n");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.txt"), "x\n");
  commitAll(dir, "files");
  return dir;
}

function screenDraft(text, extra = []) {
  const draftDir = makeTempDir("redaction-draft-");
  const draft = join(draftDir, "draft.md");
  writeFileSync(draft, text, "utf8");
  // The allowance store --repo reads is pointed at the draft's own temp dir, never the real home.
  const env = { ...process.env, DEVCYCLE_REDACTION_ALLOW_FILE: join(draftDir, "allow.json") };
  return spawnSync("node", [SCRIPT, "--file", draft, ...extra], { encoding: "utf8", env });
}

test("--source-repo fails a draft naming the source's top-level directory, by line, never echoing the term", () => {
  const src = makeSourceRepo();
  const r = screenDraft("# Bug\n\nIt breaks in payroll-engine/main.txt.\n", ["--source-repo", src]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /REDACTION CHECK FAILED/);
  assert.match(r.stderr, /draft\.md:3: contains a source-repo identity term/);
  assert.doesNotMatch(r.stdout + r.stderr, /payroll-engine/);
});

test("--source-repo fails a draft naming the source's owner, name, remote or directory basename", () => {
  const src = makeSourceRepo();
  const base = src.split("/").pop();
  for (const leak of ["ACME-CORP", "secret-ledger", "git@github.com:acme-corp/secret-ledger.git", base]) {
    const r = screenDraft(`Seen in ${leak} today.\n`, ["--source-repo", src]);
    assert.equal(r.status, 1, `${leak} passed`);
    assert.match(r.stderr, /source-repo identity/);
  }
});

test("--source-repo passes generic and short top-level names and a word that only contains a term", () => {
  const src = makeSourceRepo();
  const r = screenDraft("See README.md and src/ for the layout; the payroll-engines are fine.\n", ["--source-repo", src]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /redaction: ok/);
});

test("--source-repo catches a term inside a hyphen- or underscore-joined compound name", () => {
  const src = makeSourceRepo();
  for (const leak of ["secret-ledger-api", "acme-secret-ledger", "payroll-engine_v2", "v2_secret-ledger", "payroll-engine-2"]) {
    const r = screenDraft(`Seen in ${leak} today.\n`, ["--source-repo", src]);
    assert.equal(r.status, 1, `${leak} passed`);
    assert.match(r.stderr, /source-repo identity/);
  }
});

test("--source-repo still lets a term that a letter or digit runs into pass", () => {
  const src = makeSourceRepo();
  for (const fine of ["payroll-engines", "xpayroll-engine", "payroll-engine2"]) {
    const r = screenDraft(`Seen in ${fine} today.\n`, ["--source-repo", src]);
    assert.equal(r.status, 0, `${fine}: ${r.stderr}`);
  }
});

test("--source-repo with --repo drops the destination's own owner from the derived terms", () => {
  const src = makeSourceRepo();
  const r = screenDraft("Filed against acme-corp/devcycle.\n", ["--source-repo", src, "--repo", "acme-corp/devcycle"]);
  assert.equal(r.status, 0, r.stderr);
});

test("--source-repo is rejected with --dir, and a non-checkout fails closed", () => {
  const src = makeSourceRepo();
  const dir = makeFixture({ "a.md": "clean\n" });
  const withDir = spawnSync("node", [SCRIPT, "--dir", dir, "--source-repo", src], { encoding: "utf8" });
  assert.equal(withDir.status, 1);
  assert.match(withDir.stderr, /--source-repo applies only to a single --file draft/);
  const notRepo = screenDraft("clean\n", ["--source-repo", makeTempDir("not-a-repo-")]);
  assert.equal(notRepo.status, 1);
  assert.match(notRepo.stderr, /is not a git checkout with a commit/);
});

test("a source with no origin remote still screens its basename and top-level entries", () => {
  const src = makeSourceRepo();
  sh("git", ["remote", "remove", "origin"], { cwd: src });
  assert.equal(screenDraft("Mentions acme-corp only.\n", ["--source-repo", src]).status, 0);
  assert.equal(screenDraft("Mentions payroll-engine.\n", ["--source-repo", src]).status, 1);
});

// The scan's tokenizer starts a word at its first letter, so a term after a digit or an underscore is
// found; a rewrite that asks for a word boundary there leaves it and the re-scan fails.
test("--auto-redact rewrites a deny-listed term that follows a digit or an underscore", () => {
  const term = "forbiddenword";
  const dir = makeFixture({
    "digit.md": `see 1${term} here\n`,
    "underscore.md": `see _${term} here\n`,
    "hashes.txt": `${createHash("sha256").update(term).digest("hex")}\n`,
  });
  try {
    const res = spawnSync(process.execPath, [SCRIPT, "--auto-redact", "--dir", dir, "--hashes", join(dir, "hashes.txt")], { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(readFileSync(join(dir, "digit.md"), "utf8"), "see 1<redacted-term> here\n");
    assert.equal(readFileSync(join(dir, "underscore.md"), "utf8"), "see _<redacted-term> here\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Runs --auto-redact over one file with the given terms deny-listed.
function autoRedactDoc(terms, content) {
  const dir = makeFixture({
    "doc.md": content,
    "hashes.txt": terms.map((t) => createHash("sha256").update(t).digest("hex")).join("\n") + "\n",
  });
  try {
    const res = spawnSync(process.execPath, [SCRIPT, "--auto-redact", "--dir", dir, "--hashes", join(dir, "hashes.txt")], { encoding: "utf8" });
    return { status: res.status, stderr: res.stderr, after: readFileSync(join(dir, "doc.md"), "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("--auto-redact leaves a longer word that only ends in a deny-listed term", () => {
  const term = "forbiddenword";
  const res = autoRedactDoc([term], `${term} here; call release_${term}() and v2${term} and x-${term}\n`);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.after, `<redacted-term> here; call release_${term}() and v2${term} and x-${term}\n`);
  assert.match(res.stderr, /auto-redacted 1 span\(s\)/);
});

test("--auto-redact redacts a deny-listed term that contains another one in full", () => {
  const res = autoRedactDoc(["payroll", "acme_payroll"], "Payroll first, then ACME_Payroll\n");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.after, "<redacted-term> first, then <redacted-term>\n");
  assert.match(res.stderr, /auto-redacted 2 span\(s\)/);
});

// An `identity` line is a username: advisory in a local-only corpus, a failure everywhere else,
// and never recordable.
const IDENTITY_TERM = "examplelogin";
const IDENTITY_LIST = [hashOf(ALLOWED_TERM), `${hashOf(IDENTITY_TERM)} identity`, hashOf(OTHER_TERM)].join("\n") + "\n";
const LOCAL_ONLY = ["--advisory-identity", "--own-repo"];
const ORIGIN = "git@github.com:owner/name.git";

const assertNoTerm = (text) => {
  for (const term of [ALLOWED_TERM, IDENTITY_TERM, OTHER_TERM]) assert.ok(!text.includes(term), "no term is printed");
};

test("a local-only corpus holding the own name and a username records the name alone, then passes", () => {
  const { repoDir, store, screen } = ownRepoFixture(ORIGIN, `The ${ALLOWED_TERM} repo, run by ${IDENTITY_TERM}.\n`, IDENTITY_LIST);
  try {
    const record = screen([...LOCAL_ONLY, "--allow-found-terms"]);
    assert.equal(record.status, 0, record.stderr);
    assert.match(record.stderr, /recorded 1 deny-listed term/);
    assert.deepEqual(JSON.parse(readFileSync(store, "utf8")), { "owner/name": [hashOf(ALLOWED_TERM)] });
    const plain = screen(LOCAL_ONLY);
    assert.equal(plain.status, 0, plain.stderr);
    assert.match(plain.stderr, /advisory \(machine identity[\s\S]*notes\.md: contains a deny-listed term \(a username\)/);
    assertNoTerm(record.stderr + plain.stderr);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test("a username term still fails a --file draft, with or without --dir, and a --dir screen without --advisory-identity", () => {
  const { dir, screen } = allowanceFixture(`Signed, ${IDENTITY_TERM}.\n`, IDENTITY_LIST);
  try {
    const results = [
      [], ["--repo", "a/b"], ["--advisory-identity"], ["--repo", "a/b", "--advisory-identity"], ["--dir", dir, "--advisory-identity"],
    ].map(screen);
    results.push(spawnSync(process.execPath, [SCRIPT, "--dir", dir, "--hashes", join(dir, "hashes.txt")], { encoding: "utf8" }));
    for (const res of results) {
      assert.equal(res.status, 1, res.stdout);
      assert.match(res.stderr, /draft\.md: contains a deny-listed term \("e…", a username — redact it\)/);
      assertNoTerm(res.stderr);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a username term still fails the tracked-tree scan under --advisory-identity", () => {
  const repo = makeRepo();
  const hashes = join(repo, "hashes.txt");
  writeFileSync(hashes, IDENTITY_LIST);
  writeFileSync(join(repo, "notes.md"), `by ${IDENTITY_TERM}\n`);
  sh("git", ["add", "notes.md"], { cwd: repo });
  try {
    const res = spawnSync(process.execPath, [SCRIPT, "--hashes", hashes, "--advisory-identity"], { encoding: "utf8", cwd: repo });
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, /notes\.md: contains a deny-listed term \("e…", a username — redact it\)/);
    assertNoTerm(res.stderr);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("--allow-found-terms never records a username, and an already stored one is ignored", () => {
  const { dir, store, screen } = allowanceFixture(`${ALLOWED_TERM} thanks ${IDENTITY_TERM}.\n`, IDENTITY_LIST);
  try {
    const record = screen(["--repo", "a/b", "--allow-found-terms"]);
    assert.equal(record.status, 1, record.stdout);
    assert.match(record.stderr, /recorded 1 deny-listed term/);
    assert.deepEqual(JSON.parse(readFileSync(store, "utf8")), { "a/b": [hashOf(ALLOWED_TERM)] });
    writeFileSync(store, JSON.stringify({ "a/b": [hashOf(ALLOWED_TERM), hashOf(IDENTITY_TERM)] }));
    const stored = screen(["--repo", "a/b"]);
    assert.equal(stored.status, 1, stored.stdout);
    assert.match(stored.stderr, /a username — redact it/);
    assert.doesNotMatch(stored.stderr, /"d…"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a third term still fails a local-only corpus, and both failures name its file", () => {
  const { repoDir, corpusDir, store, screen } = ownRepoFixture(ORIGIN, `${ALLOWED_TERM} ${IDENTITY_TERM} ${OTHER_TERM}\n`, IDENTITY_LIST);
  try {
    writeFileSync(join(corpusDir, "other.md"), `by ${IDENTITY_TERM}\n`);
    const record = screen([...LOCAL_ONLY, "--allow-found-terms"]);
    assert.equal(record.status, 1, record.stdout);
    assert.match(record.stderr, /this corpus holds 2 — nothing recorded; found in notes\.md$/m);
    assert.throws(() => readFileSync(store, "utf8"), { code: "ENOENT" });
    const plain = screen(LOCAL_ONLY);
    assert.equal(plain.status, 1, plain.stdout);
    assert.match(plain.stderr, /notes\.md: contains a deny-listed term \("u…", redact it\)/);
    assert.doesNotMatch(plain.stderr, /other\.md: contains a deny-listed term \("/);
    assertNoTerm(record.stderr + plain.stderr);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test("--auto-redact still rewrites a username in a local-only corpus", () => {
  const { repoDir, corpusDir, screen } = ownRepoFixture(ORIGIN, `by ${IDENTITY_TERM}\n`, IDENTITY_LIST);
  try {
    const res = screen(["--advisory-identity", "--auto-redact"]);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(!readFileSync(join(corpusDir, "notes.md"), "utf8").includes(IDENTITY_TERM));
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test("a misspelled tag leaves its line an ordinary deny term", () => {
  const { repoDir, screen } = ownRepoFixture(ORIGIN, `by ${IDENTITY_TERM}\n`, `${hashOf(IDENTITY_TERM)} identiy\n`);
  try {
    const res = screen(LOCAL_ONLY);
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, /\("e…", redact it\)/);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test("the shipped deny-list tags its username line, and no other", () => {
  const tagged = readFileSync(HASHES, "utf8").split("\n").filter((line) => line.endsWith(" identity"));
  assert.deepEqual(tagged.map((line) => line.slice(0, 8)), ["7b444594"]);
});
