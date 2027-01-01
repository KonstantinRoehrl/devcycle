// The fixtures wave-setup.test.mjs and wave-setup-drive.test.mjs share: a throwaway cycle repo, the
// manual and driven ways of running wave-setup on it, and a live driver's lock.

import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostname } from "node:os";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { deadPid, makeRepo, repoTemplate, setOriginHead, sh, writeInto } from "./helpers.mjs";
import { waveSetup } from "../../src/execute/wave-setup.mjs";
import { installedVersion } from "../../scripts/verification.mjs";
import { DRIVE_LOCK_REL, acquireDriveLock, driveTokenHash, releaseDriveLock } from "../../src/execute/drive-lock.mjs";
import { RESULT_REL } from "../../src/execute/drive-result.mjs";
import { ROSTER, formatKnobsLine, resolveKnobs } from "../../scripts/resolve-knobs.mjs";
import platform from "../../workflows/lib/platform.js";

export const ROOT = process.cwd();
export const SCRIPT = join(ROOT, "src/execute/wave-setup.mjs");
export const UNSET = Object.fromEntries(ROSTER.map(({ key }) => [key, ""]));
export const KNOBS = formatKnobsLine(resolveKnobs(UNSET).knobs);
export const DRIFTED = KNOBS.replace("gitPolicy=local-commits-only", "gitPolicy=open-pr");
// The fresh knobs: line with only executionMode set.
export const knobsWith = (mode) => formatKnobsLine(resolveKnobs({ ...UNSET, executionMode: mode }).knobs);
export const DRIVE_ROW = "- drive: auto model=claude-haiku-4-5 opted=2026-10-08T10:00:00Z";
export const MANUAL_ROW = "- drive: manual chosen=2026-10-13T09:00:00Z via=answer";
// The token a driver hands the sessions it starts; withLock's lock holds its hash.
export const TOKEN = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";

export const PLAN = [
  "# Fixture plan", "",
  "### Task 1: First", "**Files:**", "- Create: src/a.mjs", "- Test: tests/a.test.mjs",
  "**Interfaces:** none", "**Dependencies:** none (completely independent)", "**Evidence:** red-green",
  "**Quality constraints:** none", "**Lessons:**", "",
  "- [ ] Run `node --test tests/a.test.mjs` — expect red.", "- [ ] Run `node --test tests/a.test.mjs` — expect green.", "",
  "### Task 2: Second", "**Files:**", "- Modify: src/b.mjs", "- Test: tests/b.test.mjs",
  "**Interfaces:** none", "**Dependencies:** none (completely independent)", "**Evidence:** green-green (behavior-preserving)",
  "**Quality constraints:** none", "**Lessons:**", "",
  "- [ ] Run `node --test tests/b.test.mjs` — expect green.", "",
  "### Task 3: Third", "**Files:**", "- Modify: src/a.mjs",
  "**Interfaces:** none", "**Dependencies:** Tasks 1+2 committed", "**Evidence:** convention (`node scripts/validate.mjs`)",
  "**Quality constraints:** none", "**Lessons:**", "",
  "- [ ] Run `node scripts/validate.mjs` — expect `validate: ok`.", "",
  "## Dispatch Map", "",
  "- Wave 1: Task 1, Task 2 (file-disjoint)", "- Wave 2: Task 3 (needs Tasks 1+2 committed)", "",
].join("\n");

export const entry = (task, event, outcome, ref = "none") => `- [2026-10-08T10:00:00Z] task=${task} event=${event} outcome=${outcome} ref=${ref}`;
export const committed = (task) => entry(task, "committed", "accepted", "abc1234");
// A line as the task scripts write it, with the idempotency key that carries its round.
export const keyed = (task, event, outcome, round, retry, ref = "none") => `${entry(task, event, outcome, ref)} key=${task}/${event}/${round}/${retry}`;
export const positionOf = ({ task, position, next }) => ({ task, position, next });

const topicRepo = repoTemplate((dir) => {
  cpSync(makeRepo(), dir, { recursive: true });
  sh("git", ["checkout", "-qb", "feat/x"], { cwd: dir });
  setOriginHead(dir);
});

export const sha8 = (text) => createHash("sha256").update(text).digest("hex").slice(0, 8);

// By default the cycle's plan is one the user approved; `approved: null` leaves the row out.
export function cycle({ ledger = null, state = [], branch = "feat/x", root = null, planHeader = "docs/plan.md", runHeader = null, plan = PLAN, approved = sha8(plan) } = {}) {
  const repo = realpathSync(topicRepo());
  writeInto(repo, "docs/plan.md", plan);
  const statePath = writeInto(repo, ".devcycle/state.md", [
    "# devcycle state", "- stage: execution", `- root: ${root ?? repo}`, `- branch: ${branch} (cut from main at 0000000)`,
    "- request: fixture cycle", "- plan: docs/plan.md", "- ledger: .devcycle/ledger.md", "- run: 00000000000000a1", ...(approved ? [`- plan-approved: ${approved}`] : []), ...state,
  ].join("\n") + "\n");
  const ledgerPath = join(repo, ".devcycle", "ledger.md");
  if (ledger)
    writeFileSync(ledgerPath, [`Plan: \`${planHeader}\``, ...(runHeader ? [`Run: \`${runHeader}\``] : []), "Branch: `feat/x` (cut from `main` at `0000000`)",
      "Profile: `standard` (evidence tail 40 lines)", "", ...ledger, ""].join("\n"));
  return { repo, statePath, ledgerPath };
}
// Under the manual knob by default, so a test reads the walk fields only a manual walk carries.
export const WALK = knobsWith("manual");
export const setup = (c, opts = {}) => waveSetup({ statePath: c.statePath, cwd: c.repo, env: {}, knobsLine: WALK, ...opts });
// A driven session: --drive, with the token the lock's driver handed it.
export const driven = (c, opts = {}) => setup(c, { drive: true, ...opts, env: { DEVCYCLE_DRIVE_TOKEN: TOKEN, DEVCYCLE_DRIVER_PLUGIN_VERSION: installedVersion(), ...opts.env } });
export function withLock(c, fn, statePath = c.statePath) {
  const { lock } = acquireDriveLock(c.repo, { statePath, logPath: join(c.repo, ".devcycle", "drive.log"), tokenHash: driveTokenHash(TOKEN) });
  try {
    return fn(lock);
  } finally {
    releaseDriveLock(c.repo, lock);
  }
}
// A transcript root whose one session for `repo` ran on `model`, standing at input + cacheRead tokens on a 1M window.
export function sessionEnv(repo, model, { input = 1000, cacheRead = 0 } = {}) {
  const projects = makeTempDir("wave-setup-projects-");
  // A Windows path's drive colon and backslashes cannot stand in a directory name; Claude Code's slug
  // there replaces every character that is not a letter or digit.
  const dir = join(projects, platform.projectSlug(repo));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sess-1.jsonl"), JSON.stringify({ type: "assistant", timestamp: "2026-10-08T10:00:00Z", message: {
    model, content: [],
    usage: { input_tokens: input, cache_creation_input_tokens: 0, cache_read_input_tokens: cacheRead, output_tokens: 9 } } }) + "\n");
  return { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_DOCTOR_PROJECTS: projects };
}
// 152340 tokens on a 1M window: over budget.
export const overBudget = (repo) => sessionEnv(repo, "claude-opus-5", { input: 52340, cacheRead: 100000 });
// 360000 tokens on a 1M window: past the ceiling.
export const pastCeiling = (repo) => sessionEnv(repo, "claude-opus-5", { input: 10000, cacheRead: 350000 });
// Reset figures come from the repository's run records; an empty store keeps them at the labelled fallback.
export function withEmptyRuns(fn) {
  const before = process.env.DEVCYCLE_RUNS_DIR;
  process.env.DEVCYCLE_RUNS_DIR = makeTempDir("wave-setup-runs-");
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env.DEVCYCLE_RUNS_DIR;
    else process.env.DEVCYCLE_RUNS_DIR = before;
  }
}
// The result file a driver's end leaves beside the state file.
export const runEnd = (outcome, fields = {}) => ({ code: 1, outcome, reason: null, task: null, detail: `the run ended: ${outcome}`,
  startedAt: "2026-10-13T09:00:00Z", endedAt: "2026-10-13T09:30:00Z", progressed: true, noProgressEnds: 0, ...fields });
export function ended(c, end) {
  writeInto(c.repo, RESULT_REL, JSON.stringify(end) + "\n");
  return c;
}
// A lock naming this state file whose process is gone: a driver killed outright, or one a reboot ended.
export function deadLock(c) {
  writeInto(c.repo, DRIVE_LOCK_REL, JSON.stringify({ pid: deadPid(), startTime: "Tue Oct 13 09:00:00 2026", hostname: hostname(), state: c.statePath,
    log: join(c.repo, ".devcycle", "drive.log"), tokenHash: null }) + "\n");
  return c;
}

export const stateOf = (c) => readFileSync(c.statePath, "utf8");
