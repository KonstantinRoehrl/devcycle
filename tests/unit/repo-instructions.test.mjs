import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv, makeRepo, writeInto } from "./helpers.mjs";
import { spawnFor } from "../../scripts/repo-instructions.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";

const SCRIPT = resolve("scripts/repo-instructions.mjs");
const CONFIG = ".claude/devcycle-instructions.json";
const OUT = ".devcycle/instructions.md";
const ECHO = "console.log(JSON.stringify(process.argv.slice(2)))";

function repo(config) {
  const dir = makeRepo();
  writeInto(dir, "tools/echo.mjs", ECHO);
  writeInto(dir, "packages/a/package.json", "{}");
  if (config !== undefined) writeInto(dir, CONFIG, typeof config === "string" ? config : JSON.stringify(config));
  return dir;
}
const run = (cwd, paths, env = {}) =>
  spawnSync(process.execPath, [SCRIPT, "--paths", paths], { cwd, encoding: "utf8", env: { ...cleanEnv(), ...env } });
const node = (...args) => ({ command: [process.execPath, ...args] });

test("no declared command: one line, exit 0, and a stale output file is removed", () => {
  const dir = repo();
  writeInto(dir, OUT, "stale");
  const r = run(dir, "packages/a/x.js");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no .*devcycle-instructions\.json/);
  assert.equal(existsSync(join(dir, OUT)), false);
});

test("{package} becomes the touched packages, one argument each, and the output is kept", () => {
  const dir = repo(node("tools/echo.mjs", "{package}", "$(touch pwned); *"));
  const r = run(dir, `packages/a/x.js,README.md,${join(dir, "packages/a/y.js")}`);
  assert.equal(r.status, 0, r.stderr);
  const args = JSON.parse(readFileSync(join(dir, OUT), "utf8"));
  assert.deepEqual(args, [".", "packages/a", "$(touch pwned); *"], "shell characters reach the command literally");
  assert.ok(r.stdout.includes(JSON.stringify(args)));
  assert.equal(existsSync(join(dir, "pwned")), false);
});

test("a directory resolves to its own package, or the nearest one above it", () => {
  const dir = repo(node("tools/echo.mjs", "{package}"));
  writeInto(dir, "packages/a/src/x.js", "");
  for (const [paths, packages] of [
    ["packages/a", ["packages/a"]],
    ["packages/a/", ["packages/a"]],
    [join(dir, "packages/a"), ["packages/a"]],
    ["packages/a/src", ["packages/a"]],
    ["packages", ["."]],
    [".", ["."]],
    [dir, ["."]],
  ]) {
    const r = run(dir, paths);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, OUT), "utf8")), packages, paths);
  }
});

test("a path outside the repo is refused", () => {
  const r = run(repo(node("tools/echo.mjs")), "../outside.js");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /outside the repo/);
});

test("an absolute path through a symlink to the repo is inside it, even for a file that does not exist yet", () => {
  const dir = repo(node("tools/echo.mjs", "{package}"));
  const link = join(makeTempDir("devcycle-link-"), "repo");
  symlinkSync(dir, link, "junction");
  const r = run(dir, join(link, "packages/a/new/x.js"));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, OUT), "utf8")), ["packages/a"]);
});

test("a repo-relative command is looked up from the toplevel, not from where the script started", () => {
  const dir = repo();
  writeInto(dir, "tools/hello.cmd", "");
  const spec = spawnFor(["tools/hello"], dir, { platform: "win32", env: { PATHEXT: ".cmd" } });
  assert.match([spec.file, ...spec.args].join(" "), /hello\.cmd/);
});

test("a malformed file names the file and the reason", () => {
  for (const [config, why] of [
    ["{", /does not parse/],
    [{ command: "node x" }, /non-empty array of strings/],
    [{ command: [] }, /non-empty array of strings/],
    [{ command: ["node", "--p={package}"] }, /whole element/],
  ]) {
    const r = run(repo(config), "README.md");
    assert.equal(r.status, 1);
    assert.match(r.stderr, why);
    assert.match(r.stderr, /devcycle-instructions\.json/);
  }
});

test("an unknown key is a notice, never a failure", () => {
  const r = run(repo({ ...node("tools/echo.mjs"), later: 1 }), "README.md");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ignored unknown key "later"/);
});

test("a failing command and a timeout exit 1 with the reason and leave no output file", () => {
  const failing = repo(node("-e", "console.error('boom'); process.exit(3)"));
  const f = run(failing, "README.md");
  assert.equal(f.status, 1);
  assert.match(f.stderr, /exit 3/);
  assert.match(f.stderr, /boom/);
  assert.equal(existsSync(join(failing, OUT)), false);
  const slow = run(repo(node("-e", "setTimeout(() => {}, 60000)")), "README.md", { DEVCYCLE_INSTRUCTIONS_TIMEOUT_MS: "300" });
  assert.equal(slow.status, 1);
  assert.match(slow.stderr, /timed out/);
});

test("long output is cut on screen, kept whole on disk, and the cut names the file", () => {
  const dir = repo(node("-e", "process.stdout.write('x'.repeat(30000))"));
  const r = run(dir, "README.md");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(dir, OUT), "utf8").length, 30000);
  assert.ok(r.stdout.length < 24500, `${r.stdout.length} characters printed`);
  assert.ok(r.stdout.includes(OUT));
});

test("this repo names a command that parses", () => {
  const { command } = JSON.parse(readFileSync(CONFIG, "utf8"));
  assert.ok(Array.isArray(command) && command.every((c) => typeof c === "string"));
});
