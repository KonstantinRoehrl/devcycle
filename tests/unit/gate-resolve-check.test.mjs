import { test } from "node:test";
import assert from "node:assert/strict";
import { commitAll, makeRepo, writeInto } from "./helpers.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commandExecutables, gateResolveLeg } from "../../src/plan/gate-resolve-check.mjs";

const plan = (gate, tasks = "") => `# P Implementation Plan\n\n**Verification gate:** \`${gate}\`\n\n${tasks}\n## Dispatch Map\n\n- Wave 1: Task 1\n`;
const task = (n, files, evidence = "red-green") => [`### Task ${n}: T${n}`, "", "**Files:**", ...files, "",
  `**Evidence:** ${evidence}`, "", "- [ ] step", ""].join("\n");
const MISSING = "devcycle-no-such-binary-4f1c";

function repo(files = {}) {
  const dir = makeRepo();
  for (const [p, text] of Object.entries(files)) writeInto(dir, p, text);
  commitAll(dir, "fixture");
  return dir;
}

test("commandExecutables: one token per segment, assignments skipped, quotes removed", () => {
  assert.deepEqual(commandExecutables("node scripts/a.mjs && FOO=1 BAR=2 npm test | tee out.txt; cd x || \"git\" status"),
    ["node", "npm", "tee", "cd", "git"]);
});

test("a gate running a binary missing on PATH fails, naming where it came from and the token", () => {
  const out = gateResolveLeg(plan(`git status && ${MISSING} --check`), { repoRoot: repo({ "a.txt": "x\n" }) });
  assert.equal(out.findings.length, 1);
  assert.match(out.findings[0], new RegExp(`^Verification gate: gate \`git status && ${MISSING} --check\` runs \`${MISSING}\``));
});

test("builtins, PATH binaries, worktree paths and node_modules/.bin resolve", () => {
  const dir = repo({ "tools/check.sh": "#!/bin/sh\n", "node_modules/.bin/localtool": "#!/bin/sh\n", "node_modules/.bin/localtool.cmd": "@echo off\r\n", ".gitignore": "" });
  assert.deepEqual(gateResolveLeg(plan("cd . && git --version && ./tools/check.sh && tools/check.sh && localtool"), { repoRoot: dir }).findings, []);
});

test("npm test resolves through package.json; a missing script is a finding, or a note when a task edits package.json", () => {
  const ok = repo({ "package.json": JSON.stringify({ scripts: { test: "git --version" } }) });
  assert.deepEqual(gateResolveLeg(plan("npm test"), { repoRoot: ok }).findings, []);
  const bad = repo({ "package.json": JSON.stringify({ scripts: { test: `${MISSING} run` } }) });
  assert.equal(gateResolveLeg(plan("npm test"), { repoRoot: bad }).findings.length, 1);
  const noScript = repo({ "package.json": JSON.stringify({ scripts: {} }) });
  const pending = gateResolveLeg(plan("npm run lint", task(1, ["- Modify: package.json"])), { repoRoot: noScript });
  assert.deepEqual([pending.findings.length, pending.notes.length >= 1], [0, true]);
});

test("a gate's own first token is a note when a task edits package.json, and still a finding when none does", () => {
  const dir = repo({ "package.json": JSON.stringify({ scripts: {} }) });
  const pending = gateResolveLeg(plan(`${MISSING} run`, task(1, ["- Modify: package.json"])), { repoRoot: dir });
  assert.deepEqual([pending.findings.length, pending.notes.some((n) => n.includes(`runs \`${MISSING}\``))], [0, true]);
  const bare = gateResolveLeg(plan(`${MISSING} run`, task(1, ["- Modify: a.txt"])), { repoRoot: dir });
  assert.equal(bare.findings.length, 1);
});

test("a tool some task creates resolves; a convention task's own gate is checked and named", () => {
  const dir = repo({ "a.txt": "x\n" });
  assert.deepEqual(gateResolveLeg(plan("./scripts/new-check.sh", task(1, ["- Create: scripts/new-check.sh"])), { repoRoot: dir }).findings, []);
  const conv = gateResolveLeg(plan("git --version", task(2, ["- Modify: a.txt"], `convention (\`${MISSING} lint\`)`)), { repoRoot: dir });
  assert.equal(conv.findings.length, 1);
  assert.match(conv.findings[0], /^Task 2: /);
});

test("no commit to build a worktree from is a note, never a finding; a draft checks nothing", () => {
  const out = gateResolveLeg(plan(`${MISSING}`), { repoRoot: makeTempDir("gate-resolve-bare-") });
  assert.deepEqual([out.findings, out.notes.length], [[], 1]);
  assert.match(out.notes[0], /^gates not pre-flighted: /);
  assert.deepEqual(gateResolveLeg(plan(`${MISSING}`), { repoRoot: repo({ "a.txt": "x\n" }), draft: true }), { findings: [], notes: [] });
});
