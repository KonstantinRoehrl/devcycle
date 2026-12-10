// scripts/always-on-cost.mjs: the plugin's always-on token figure from `claude plugin details`, and
// its change against a git ref, against a stubbed claude that refuses to answer unless isolated.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, delimiter } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeRepo, commitAll, writeInto, makeFakeBin, sh } from "./helpers.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { parseDetails } from "../../scripts/always-on-cost.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/always-on-cost.mjs", import.meta.url));

const DETAILS = [
  "devcycle 0.40.1",
  "  Source: devcycle@inline",
  "",
  "Projected token cost",
  "  Always-on:   ~TOTAL tok   added to every session",
  "",
  "Per-component (rounded)",
  "  component          always-on  on-invoke",
  "  write-issue             ~110       ~120",
  "  implementer             < 20      ~1.7k",
  "",
  "  On-invoke cost is paid each time a skill or agent fires.",
].join("\n");

// Answers only when run the way the script must run it: an empty CLAUDE_CONFIG_DIR and CI=true.
// Its figure comes from the plugin dir's `fake-always-on` file: a number, `garbage` or `exit`.
const FAKE = `
const fs = require("node:fs");
const path = require("node:path");
const cfg = process.env.CLAUDE_CONFIG_DIR;
if (!cfg || !fs.existsSync(cfg) || fs.readdirSync(cfg).length || process.env.CI !== "true") {
  console.error("not isolated");
  process.exit(3);
}
const a = process.argv.slice(2);
const dir = a[a.indexOf("--plugin-dir") + 1];
const v = fs.readFileSync(path.join(dir, "fake-always-on"), "utf8").trim();
if (v === "exit") { console.error("boom"); process.exit(1); }
if (v === "garbage") { console.log("nothing useful"); process.exit(0); }
console.log(${JSON.stringify(DETAILS)}.replace("TOTAL", v));
`;

const bin = () => makeFakeBin("claude", FAKE);

const run = (cwd, binDir, ...args) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, PATH: [binDir, process.env.PATH].join(delimiter) },
  });

// A plugin repo whose HEAD~1 reports `base` and whose HEAD reports `head`.
const repo = (base, head) => {
  const dir = makeRepo();
  writeInto(dir, ".claude-plugin/plugin.json", '{ "name": "devcycle" }\n');
  writeInto(dir, "fake-always-on", `${base}\n`);
  commitAll(dir, "base");
  writeInto(dir, "fake-always-on", `${head}\n`);
  writeInto(dir, "head.txt", "head\n"); // keeps the head commit non-empty when base and head agree
  commitAll(dir, "head");
  return dir;
};

const warnings = (stdout) => stdout.split("\n").filter((l) => l.startsWith("::warning"));

test("parseDetails reads the always-on total, thousands separator included, and every component row", () => {
  const parsed = parseDetails(DETAILS.replace("TOTAL", "1,367"));
  assert.equal(parsed.alwaysOn, 1367);
  assert.deepEqual(parsed.components, [
    { name: "write-issue", alwaysOn: "~110", onInvoke: "~120" },
    { name: "implementer", alwaysOn: "< 20", onInvoke: "~1.7k" },
  ]);
});

test("parseDetails gives null when the output has no Always-on line", () => {
  assert.deepEqual(parseDetails("nothing useful\n"), { alwaysOn: null, components: [] });
});

test("without --diff it prints the checkout's figure, measured with an isolated config dir", () => {
  const dir = repo(991, 991);
  const r = run(dir, bin());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^always-on: 991 tok \(claude plugin details, offline estimate\)$/m);
  assert.match(r.stdout, /^write-issue\s+~110\s+~120$/m);
});

test("--diff warns exactly once, on stdout, when the head grew, and exits 0", () => {
  const dir = repo(991, 1002);
  const r = run(dir, bin(), "--diff", "HEAD~1");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(warnings(r.stdout), [
    "::warning title=Always-on token cost grew::Always-on token cost grew from 991 to 1002 tok (+11) against HEAD~1.",
  ]);
  assert.match(r.stdout, /^delta: \+11 tok$/m);
});

test("--diff prints no warning when the head is equal or lower", () => {
  for (const [base, head] of [[991, 991], [991, 980]]) {
    const r = run(repo(base, head), bin(), "--diff", "HEAD~1");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(warnings(r.stdout), [], `base ${base}, head ${head}`);
  }
});

test("--summary writes the table to its file and keeps the warning on stdout only", () => {
  const dir = repo(991, 1002);
  const summary = join(makeTempDir("always-on-summary-"), "summary.md");
  writeFileSync(summary, "");
  const r = run(dir, bin(), "--diff", "HEAD~1", "--summary", summary);
  assert.equal(r.status, 0, r.stderr);
  const md = readFileSync(summary, "utf8");
  assert.match(md, /^### Always-on token cost$/m);
  assert.match(md, /^\| base \(HEAD~1\) \| 991 \|$/m);
  assert.match(md, /^\| head \| 1002 \|$/m);
  assert.match(md, /^\| delta \| \+11 \|$/m);
  assert.doesNotMatch(md, /::warning/);
  assert.equal(warnings(r.stdout).length, 1);
  assert.deepEqual(r.stdout.split("\n").filter((l) => l && !l.startsWith("::warning")), []);
});

test("an unreadable figure on either side warns that it was not measured, and still exits 0", () => {
  for (const [base, head, side] of [["991", "garbage", "the head"], ["exit", "991", "base HEAD~1"]]) {
    const r = run(repo(base, head), bin(), "--diff", "HEAD~1");
    assert.equal(r.status, 0, r.stderr);
    const w = warnings(r.stdout);
    assert.equal(w.length, 1, r.stdout);
    assert.ok(w[0].startsWith(`::warning title=Always-on token cost not measured::${side} could not be measured: `), w[0]);
  }
});

test("--diff removes the base worktree it made", () => {
  const dir = repo(991, 1002);
  run(dir, bin(), "--diff", "HEAD~1");
  const listed = sh("git", ["worktree", "list", "--porcelain"], { cwd: dir });
  assert.equal(listed.split("\n").filter((l) => l.startsWith("worktree ")).length, 1, listed);
});

test("usage errors exit 2: an unknown flag, --diff without a ref, --summary without --diff, an unknown ref", () => {
  const dir = repo(991, 991);
  for (const args of [["--bogus"], ["--diff"], ["--summary", "x.md"], ["--diff", "no-such-ref"]]) {
    const r = run(dir, bin(), ...args);
    assert.equal(r.status, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
  }
});
