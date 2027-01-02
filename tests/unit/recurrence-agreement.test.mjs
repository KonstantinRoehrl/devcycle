// The doctor report and `dream.mjs --check-recurrence` score the same records over the same events (#897).
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { recordPromotion } from "../../scripts/promotions.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { repoSlug } from "../../src/core/run-store.mjs";

const script = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

// A repository with one promoted r2 lesson whose id came back once there and three times in another.
function twoRepos() {
  const root = realpathSync(makeTempDir("recurrence-repo-"));
  const runs = makeTempDir("recurrence-runs-");
  recordPromotion(root, {
    title: "A lesson", promotionType: "doc-edit", clusterSignature: "signature", filesTouched: [], commit: "abc1234",
    landed: "2026-08-01", culpritId: "friction:x", rung: "r2", verify: "journal-recurrence",
  });
  const journal = (slug, runId, days) => {
    mkdirSync(join(runs, slug), { recursive: true });
    writeFileSync(join(runs, slug, `${runId}.jsonl`), [
      { kind: "run", schemaVersion: 1, runId, pluginVersion: "0.20.0", profile: "thorough", knobs: {} },
      { kind: "session", sessionHash: runId },
      ...days.map((day) => ({ kind: "event", runId, event: "gate-fail", stage: "execution", culprit: "x", ts: `2026-09-${day}T00:00:00Z` })),
    ].map((row) => JSON.stringify(row)).join("\n") + "\n");
  };
  journal(repoSlug(root), "a".repeat(16), ["10"]);
  journal("another-repo", "b".repeat(16), ["11", "12", "13"]);
  return { root, runs };
}

function run({ root, runs }, name, args) {
  const home = makeTempDir("recurrence-home-");
  const env = { ...process.env, DEVCYCLE_RUNS_DIR: runs, DEVCYCLE_DOCTOR_DIR: join(home, "doctor"), HOME: home, USERPROFILE: home };
  return spawnSync(process.execPath, [script(name), ...args], { cwd: root, env, encoding: "utf8" });
}

// Doctor refuses a corpus with no readable session, so it gets one.
function doctor(repos, ...args) {
  const projects = makeTempDir("recurrence-projects-");
  mkdirSync(join(projects, "-a-project"));
  writeFileSync(join(projects, "-a-project", "session-one.jsonl"), `${JSON.stringify({
    type: "assistant", timestamp: "2026-09-10T00:00:00Z", attributionSkill: "devcycle:cycle",
    message: { id: "m1", model: "claude-opus-5-6", content: [], usage: { input_tokens: 1, output_tokens: 1 } },
  })}\n`);
  return run(repos, "src/measure/doctor.mjs", ["--dir", projects, ...args]);
}

test("events of two repositories: doctor and --check-recurrence give the same verdict and count", () => {
  const repos = twoRepos();
  const fromDoctor = doctor(repos, "--json");
  const fromDream = run(repos, "scripts/dream.mjs", ["--check-recurrence"]);
  assert.deepEqual([fromDoctor.status, fromDream.status], [0, 0], fromDoctor.stderr + fromDream.stderr);
  const { scoreboard, notScored, candidates } = JSON.parse(fromDoctor.stdout).verification;
  assert.deepEqual({ scoreboard, notScored, candidates }, JSON.parse(fromDream.stdout));
  assert.deepEqual(scoreboard.map((r) => [r.verdict, r.recurrences, r.runsObserved, r.lastRecurrence]), [["recurred", 1, 1, "2026-09-10"]],
    "only the lesson's own repository counts");
});

test("a damaged journal: doctor still reports, and says the lessons could not be scored", () => {
  const repos = twoRepos();
  writeFileSync(join(repos.runs, repoSlug(repos.root), `${"c".repeat(16)}.jsonl`), "{ half a line\n");
  const report = doctor(repos);
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /^_The promoted lessons could not be scored: malformed journal line c{16}\.jsonl:1: .+_$/m);
  assert.doesNotMatch(report.stdout, /No promoted lesson has been measured/);
});
