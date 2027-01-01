// The fixtures drive-execution.test.mjs and drive-execution-sessions.test.mjs share: a cycle repo, an
// isolated world whose `claude` is the stub, and the ways of running the driver against them.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { readDriveResult } from "../../src/execute/drive-result.mjs";
import { commitAll, makeFakeBin, makeRepo, NO_MANAGED_SETTINGS, repoTemplate, setOriginHead, sh, writeInto } from "./helpers.mjs";
import platform from "../../workflows/lib/platform.js";

export const DRIVER = fileURLToPath(new URL("../../src/execute/drive-execution.mjs", import.meta.url));
const STUB_URL = new URL("../fixtures/stub-claude.mjs", import.meta.url).href;
export const RUN = "0123456789abcdef";
export const MODEL = "claude-sonnet-5-5";
export const PLAN = [
  "# Fixture plan", "",
  "### Task 1: first", "", "**Files:**", "- Modify: src/a.txt", "",
  "**Dependencies:** none (completely independent)", "",
  "### Task 2: second", "", "**Files:**", "- Modify: src/b.txt", "",
  "**Dependencies:** Tasks 1 committed", "",
  "## Dispatch Map", "",
  "- Wave 1: Task 1 (no dependencies)",
  "- Wave 2: Task 2 (needs Task 1 committed)", "",
].join("\n");

export const line = (task, event, ref = "none") => `task=${task} event=${event} outcome=ok ref=${ref}`;
export const DONE = [line(1, "committed", "abc1234"), line(2, "committed", "def5678")];

// One template for each combination of what a cycle repo's commit and branch are made from.
const committedRepos = new Map();
function committedRepo(branch, plan, files) {
  const key = JSON.stringify([branch, plan, files]);
  if (!committedRepos.has(key))
    committedRepos.set(key, repoTemplate((dir) => {
      cpSync(makeRepo(), dir, { recursive: true });
      if (branch !== "main") sh("git", ["checkout", "-q", "-b", branch], { cwd: dir });
      for (const path of ["src/a.txt", "src/b.txt", "other.txt", ...files]) writeInto(dir, path, "seed\n");
      writeInto(dir, "docs/plan.md", plan);
      commitAll(dir, "chore: fixture");
      setOriginHead(dir);
    }));
  return committedRepos.get(key)();
}

// A git repo on a topic branch holding a two-wave plan, a state file at execution and an empty ledger,
// with `origin/HEAD` set. `state` holds extra state rows, written after the `drive:` row.
export function makeCycle({ branch = "feat/drive", stage = "execution", drive = `- drive: auto model=${MODEL} opted=2026-10-08T00:00:00Z via=answer`, plan = PLAN, files = [], state = [] } = {}) {
  const root = committedRepo(branch, plan, files);
  writeInto(root, ".devcycle/state.md", [
    "# devcycle state", `- stage: ${stage}`, `- root: ${root}`, `- branch: ${branch} (cut from main at 0000000)`,
    "- request: fixture", "- kind: feature", "- plan: docs/plan.md", "- plan-counts: planned=2 waves=2",
    "- ledger: .devcycle/ledger.md", `- run: ${RUN}`, ...(drive ? [drive] : []), ...state, "- updated: 2026-10-08T00:00:00Z", "",
  ].join("\n"));
  writeInto(root, ".devcycle/ledger.md",
    "Plan: `docs/plan.md`\nBranch: `" + branch + "` (cut from `main` at `0000000`)\nProfile: `standard` (evidence tail 40 lines)\n\n");
  return root;
}

// One isolated world per scenario: its own HOME (the sandbox probe writes under ~/.claude), runs dir,
// scenario and call log, and a `claude` on PATH that is the stub. DEVCYCLE_NESTED_RUN is set on
// purpose — the driver must strip it from every session it starts. CLAUDECODE, CLAUDE_EFFORT,
// CLAUDE_CODE_EFFORT_LEVEL and a DEVCYCLE_DRIVE_TOKEN, which a suite run inside Claude Code or a
// driven session inherits, and CLAUDE_CONFIG_DIR, which would point the driver at the real transcripts
// and settings, are dropped: only the tests that are about them set them. The managed settings directory
// is an empty one. `prelude` runs in the fake `claude` before the stub does.
const { CLAUDECODE: _claudeCode, CLAUDE_CONFIG_DIR: _configDir, CLAUDE_EFFORT: _effort, CLAUDE_CODE_EFFORT_LEVEL: _effortLevel, DEVCYCLE_DRIVE_TOKEN: _driveToken, ...BASE_ENV } = process.env;
export function harness(scenario = [], env = {}, { prelude = "" } = {}) {
  const dir = makeTempDir("devcycle-drive-test-");
  const home = join(dir, "home");
  mkdirSync(home);
  writeFileSync(join(dir, "scenario.json"), JSON.stringify(scenario));
  const bin = join(makeFakeBin("claude", `${prelude}import(${JSON.stringify(STUB_URL)});\n`), "claude");
  return {
    bin,
    runsDir: join(dir, "runs"),
    callsPath: join(dir, "calls.jsonl"),
    env: {
      ...BASE_ENV,
      PATH: [dirname(process.execPath), process.env.PATH].join(delimiter),
      HOME: home,
      // os.homedir() reads USERPROFILE, not HOME, on Windows.
      ...(process.platform === "win32" ? { USERPROFILE: home } : {}),
      DEVCYCLE_RUNS_DIR: join(dir, "runs"),
      STUB_CLAUDE_SCENARIO: join(dir, "scenario.json"),
      STUB_CLAUDE_CALLS: join(dir, "calls.jsonl"),
      DEVCYCLE_NESTED_RUN: "1",
      ...NO_MANAGED_SETTINGS,
      ...env,
    },
  };
}

export const calls = (h) => (existsSync(h.callsPath) ? readFileSync(h.callsPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

export function rowsOf(h, kind) {
  if (!existsSync(h.runsDir)) return [];
  return readdirSync(h.runsDir).flatMap((slug) => {
    const p = join(h.runsDir, slug, `${RUN}.jsonl`);
    return existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind === kind) : [];
  });
}
export const records = (h) => rowsOf(h, "drive");

export function startDriver(root, h, flags = []) {
  const child = spawn(process.execPath, [DRIVER, "--state", join(root, ".devcycle", "state.md"), "--claude", h.bin, ...flags], { cwd: root, env: h.env });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const closed = new Promise((res) => child.on("close", (code) => res(code)));
  return { child, result: async () => ({ code: await closed, out }) };
}

// `beforeStart(h)` runs once the harness exists and before the driver starts, to seed files under its HOME.
export async function drive(root, scenario, { flags = [], env = {}, beforeStart = null } = {}) {
  const h = harness(scenario, env);
  beforeStart?.(h);
  const r = await startDriver(root, h, flags).result();
  return { ...r, calls: calls(h), records: records(h) };
}

export const effortRow = (effort) => `- drive: auto model=${MODEL} effort=${effort} opted=2026-10-08T00:00:00Z via=answer`;
export const statePathOf = (root) => join(root, ".devcycle", "state.md");
export function resultOf(root) {
  const r = readDriveResult(root);
  assert.ok(r, "the driver wrote no .devcycle/drive-result.json");
  return r;
}
export const driveLogOf = (root) => (existsSync(join(root, ".devcycle", "drive.log")) ? readFileSync(join(root, ".devcycle", "drive.log"), "utf8") : "");
export const HEALTH_FIX = (name) => fileURLToPath(new URL(`../fixtures/dispatch-health/${name}.jsonl`, import.meta.url));
// Session 1's task 1 dispatch and its agent's transcript: `fixture` names the transcript's shape. The
// fixture's prompt names task 5's brief, rewritten to task 1's.
export function seedDispatch(root, home, fixture) {
  writeFileSync(join(root, ".devcycle/dispatch/1-implementer-0-0.json"), JSON.stringify({ startedAt: "2026-10-28T08:00:00Z", sessionId: "stub-session-1" }) + "\n");
  const slug = join(home, ".claude", "projects", platform.projectSlug(root));
  mkdirSync(join(slug, "stub-session-1", "subagents"), { recursive: true });
  writeFileSync(join(slug, "stub-session-1.jsonl"), "");
  writeFileSync(join(slug, "stub-session-1", "subagents", "agent-a1.jsonl"),
    readFileSync(HEALTH_FIX(fixture), "utf8").replaceAll("5-implementer.md", "1-implementer.md"));
}
