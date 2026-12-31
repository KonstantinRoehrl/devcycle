// scripts/pr-findings.mjs: a reconcile's checked comments, recorded on the run that made the branch (#691).
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { recordPath } from "../../src/core/run-store.mjs";
import { commitAll, makeRepo, sh, writeInto } from "./helpers.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/pr-findings.mjs", import.meta.url));
const RUN = "0123456789abcdef";
const OTHER = "fedcba9876543210";
const DIR = ".devcycle/review/reconcile-7-x";
const found = (ref, severity, outcome) => ({ refs: [ref], severity, outcome, claim: `comment ${ref} says the export leaks` });
const COMMENTS = [found("check#1", "high", "verified"), found("check#2", "medium", "verified"), found("check#3", "low", "refuted"), found("check#4", "medium", "unverified"), found("check#5", "low", "verified")];

// A topic branch with one commit, a runs directory of its own and the reconcile's result directory.
function pullRequest({ findings = COMMENTS, state } = {}) {
  const repo = makeRepo();
  const base = sh("git", ["rev-parse", "HEAD"], { cwd: repo }).trim();
  sh("git", ["switch", "-qc", "fix/x"], { cwd: repo });
  writeInto(repo, ".gitignore", ".devcycle/\n");
  commitAll(repo, "fix: x");
  const root = sh("git", ["rev-parse", "--show-toplevel"], { cwd: repo }).trim();
  if (findings) writeInto(repo, `${DIR}/_refutation.json`, JSON.stringify({ reviewed: null, findings }));
  if (state) writeInto(repo, ".devcycle/state.md", ["# devcycle state", "- stage: done", `- root: ${root}`, `- branch: ${state.branch} (cut from main at abc1234)`, `- run: ${state.run}`, ""].join("\n"));
  const runs = makeTempDir("pr-findings-runs-");
  const recordOf = (run) => {
    process.env.DEVCYCLE_RUNS_DIR = runs;
    return recordPath(gitToplevel(repo), run);
  };
  return {
    head: () => sh("git", ["rev-parse", "HEAD"], { cwd: repo }).trim(),
    commitRow: (run, sha) => {
      mkdirSync(dirname(recordOf(run)), { recursive: true });
      appendFileSync(recordOf(run), `${JSON.stringify({ kind: "commit", runId: run, taskId: "1", sha })}\n`);
    },
    call: (...args) => {
      const r = spawnSync(process.execPath, [SCRIPT, "--dir", DIR, "--reconcile", "reconcile-7-x", "--base", base, "--branch", "fix/x", ...args],
        { cwd: repo, encoding: "utf8", env: { ...process.env, DEVCYCLE_RUNS_DIR: runs, CLAUDE_DOCTOR_PROJECTS: makeTempDir("pr-findings-projects-") } });
      return { exit: r.status, out: JSON.parse(r.stdout) };
    },
    rows: (run) => (existsSync(recordOf(run)) ? readFileSync(recordOf(run), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []).filter((r) => r.kind === "findings"),
  };
}

test("each checked comment keeps its severity and gets what became of it, on the run its state file names", () => {
  const pr = pullRequest({ state: { branch: "fix/x", run: RUN } });
  const counts = { "high-fixed": 1, "medium-deferred": 1, "medium-unverified": 1, "low-deferred": 1, "low-refuted": 1 };
  const { exit, out } = pr.call("--fixed", "check#1", "--deferred", "check#2");
  assert.deepEqual([exit, out.recorded, out.run, out.counts], [0, true, RUN, counts]);
  const [{ ts, pass, ...row }] = pr.rows(RUN);
  assert.deepEqual(row, { kind: "findings", runId: RUN, caughtAt: "pull-request", round: 1, counts });
  assert.match(pass, /^[0-9a-f]{12}$/);
  assert.doesNotMatch(JSON.stringify(pr.rows(RUN)), /leaks|check#|reconcile-7/, "no comment text, reference or reconcile id is stored");
});

test("a comment the reader refuted counts as fixed once the user had it fixed", () => {
  const pr = pullRequest({ findings: [found("check#1", "low", "refuted")], state: { branch: "fix/x", run: RUN } });
  assert.deepEqual(pr.call("--fixed", "check#1").out.counts, { "low-fixed": 1 });
});

test("calling it again adds nothing, and another reconcile of the same pull request is a pass of its own", () => {
  const pr = pullRequest({ state: { branch: "fix/x", run: RUN } });
  pr.call();
  pr.call();
  assert.equal(pr.rows(RUN).length, 1);
  pr.call("--reconcile", "reconcile-7-y");
  assert.equal(new Set(pr.rows(RUN).map((r) => r.pass)).size, 2);
});

test("once the state file belongs to another branch, the run is the one that recorded a commit of this one", () => {
  const pr = pullRequest({ state: { branch: "fix/next", run: OTHER } });
  pr.commitRow(OTHER, "1".repeat(40));
  pr.commitRow(RUN, pr.head());
  assert.equal(pr.call().out.run, RUN);
  assert.deepEqual([pr.rows(RUN).length, pr.rows(OTHER).length], [1, 0]);
});

test("no run, or more than one, records nothing and says why", () => {
  const pr = pullRequest();
  const none = pr.call();
  assert.deepEqual([none.exit, none.out.recorded, none.out.reason], [0, false, "no run record holds a commit of fix/x"]);
  pr.commitRow(RUN, pr.head());
  pr.commitRow(OTHER, pr.head());
  assert.equal(pr.call().out.reason, "2 runs made commits on fix/x");
  assert.deepEqual([pr.rows(RUN), pr.rows(OTHER)], [[], []]);
  const unknown = pr.call("--base", "no-such-ref");
  assert.deepEqual([unknown.exit, unknown.out.recorded, unknown.out.reason], [0, false, '"no-such-ref" does not resolve to a commit']);
});

test("a check that judged no comment records nothing, and a reference it does not hold is refused", () => {
  assert.deepEqual(pullRequest({ findings: null }).call().out.reason, "the check judged no comment");
  assert.match(pullRequest({ findings: "cut off" }).call().out.reason, /_refutation\.json holds no readable findings$/);
  const { exit, out } = pullRequest().call("--fixed", "check#9");
  assert.equal(exit, 2);
  assert.match(out.error, /"check#9" is no reference in .*the references are check#1, check#2/);
});
