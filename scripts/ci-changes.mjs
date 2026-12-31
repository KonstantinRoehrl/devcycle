#!/usr/bin/env node
// validate.yml's `changes` job: decides which Windows test tier this run needs, and skips Windows
// when an earlier run already passed it on the same tree, or on a tree only Markdown has changed
// since. Reads the event from the environment and writes the job's outputs to $GITHUB_OUTPUT.
import { appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import platform from "../workflows/lib/platform.js";
import { isMain } from "./is-main.mjs";
import { PREPARE_SUBJECT } from "./release-closing-refs.mjs";
import { gitOutput } from "../src/core/git.mjs";

export const TIER_RANK = Object.freeze({ pr: 1, full: 2 });
const NO_REUSE = "no-reuse";
const WORKFLOW = ".github/workflows/validate.yml";
// The workflows whose runs hold Windows shards: Validate itself, and Release, which calls it.
const RUN_SOURCES = ["validate.yml", "bump-version.yml"];
const SHARD_NAME = /^(?:.+ \/ )?Windows unit tests \((pr|full), (\d+)\/(\d+), tree ([0-9a-f]{40}|no-reuse)\)$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** True when every changed path is Markdown outside `tests/`. */
export function isDocsOnly(paths) {
  return paths.length > 0 && paths.every((path) => path.endsWith(".md") && !path.startsWith("tests/"));
}

/** `changedPaths` is null when the event has no diff base. */
export function decideTier({ event, ref, baseRef, headSubject, changedPaths }) {
  if (event === "schedule" || event === "workflow_dispatch") return "full";
  if (event === "pull_request" && baseRef === "main") return "full";
  // A workflow_call from Release carries its caller's push event.
  if (event === "push" && ref === "refs/heads/main") return "full";
  if (headSubject.startsWith(PREPARE_SUBJECT)) return "full";
  if (changedPaths === null) return "pr";
  return isDocsOnly(changedPaths) ? "skip" : "pr";
}

/** A run vouches for a tree only when the workflow file it executed is the tree's own. */
export function reuseKey({ treeSha, workflowBlobRun, workflowBlobTree }) {
  return workflowBlobRun && workflowBlobRun === workflowBlobTree ? treeSha : NO_REUSE;
}

export function parseShardName(name) {
  const match = SHARD_NAME.exec(name);
  if (!match) return null;
  const [, tier, index, total, key] = match;
  return { tier, index: Number(index), total: Number(total), key };
}

function allShardsPassed(shards, treeSha) {
  const { total } = shards[0];
  return Array.from({ length: total }, (_, i) => i + 1).every((index) =>
    shards.some((shard) => shard.index === index && shard.total === total && shard.key === treeSha && shard.conclusion === "success"));
}

/** The first run, at most `maxAgeDays` old, whose every shard of one tier at or above `tier` passed on this tree. */
export function findReusableRun({ runs, tier, treeSha, now, maxAgeDays = 14 }) {
  for (const { url, createdAt, jobs } of runs) {
    if (now - new Date(createdAt) > maxAgeDays * DAY_MS) continue;
    const shards = jobs.flatMap(({ name, conclusion }) => {
      const shard = parseShardName(name);
      return shard ? [{ ...shard, conclusion }] : [];
    });
    const covered = Object.keys(TIER_RANK)
      .filter((ran) => TIER_RANK[ran] >= TIER_RANK[tier])
      .some((ran) => {
        const ofTier = shards.filter((shard) => shard.tier === ran);
        return ofTier.length > 0 && allShardsPassed(ofTier, treeSha);
      });
    if (covered) return { url };
  }
  return null;
}

const git = (...args) => gitOutput(args, { maxBuffer: 16 * 1024 * 1024 }).trim();

function tryGit(...args) {
  try {
    return git(...args);
  } catch {
    return null;
  }
}

function ghApi(path) {
  const spec = platform.spawnSpec("gh", ["api", path]);
  return JSON.parse(execFileSync(spec.file, spec.args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, ...spec.options, windowsHide: true }));
}

function changedPaths(range) {
  if (!range) return null;
  // Without --no-renames a code file renamed to Markdown lists only its new name.
  const diff = tryGit("diff", "--name-only", "--no-renames", range);
  return diff === null ? null : diff.split("\n").filter(Boolean);
}

/** This repository's earlier runs with their jobs; none when the lookup fails, which never fails the job. */
function listRuns({ repo, currentRunId }) {
  try {
    return RUN_SOURCES
      .flatMap((file) => ghApi(`repos/${repo}/actions/workflows/${file}/runs?per_page=20`).workflow_runs)
      // A fork's run executes the fork's own validate.yml, so its job names prove nothing.
      .filter((run) => String(run.id) !== currentRunId && run.head_repository?.full_name === repo)
      .map((run) => ({ url: run.html_url, createdAt: run.created_at, jobs: ghApi(`repos/${repo}/actions/runs/${run.id}/attempts/1/jobs?per_page=100`).jobs }));
  } catch (error) {
    console.log(`no reuse: the run lookup failed: ${error.message}`);
    return [];
  }
}

/** The newest first-parent ancestor of HEAD whose tree passed Windows, with the run that passed it. */
function newestGreenAncestor(runs, now) {
  for (const line of git("log", "--first-parent", "--skip=1", "--format=%H %T", "HEAD").split("\n").filter(Boolean)) {
    const [sha, treeSha] = line.split(" ");
    const run = findReusableRun({ runs, tier: "pr", treeSha, now });
    if (run) return { sha, url: run.url };
  }
  return null;
}

function main(env) {
  const { EVENT, REF, BASE_REF, BASE_SHA, HEAD_SHA, WORKFLOW_SHA } = env;
  const treeSha = git("rev-parse", "HEAD^{tree}");
  const key = reuseKey({
    treeSha,
    // An empty sha would make this `:<path>`, the index's copy, which always matches the tree's.
    workflowBlobRun: WORKFLOW_SHA ? tryGit("rev-parse", `${WORKFLOW_SHA}:${WORKFLOW}`) : null,
    workflowBlobTree: tryGit("rev-parse", `HEAD:${WORKFLOW}`),
  });
  const now = new Date();
  let listed;
  const runs = () => (listed ??= key === NO_REUSE ? [] : listRuns({ repo: env.GH_REPO, currentRunId: env.GITHUB_RUN_ID }));
  // A push is not diffed from the previous push: cancel-in-progress cancels that push's run, so what
  // it brought may never have passed Windows.
  const green = EVENT === "push" ? newestGreenAncestor(runs(), now) : null;
  let range = null;
  if (EVENT === "pull_request") range = `${BASE_SHA}...${HEAD_SHA}`;
  else if (green) range = `${green.sha}..HEAD`;
  const tier = decideTier({ event: EVENT, ref: REF, baseRef: BASE_REF, headSubject: git("log", "-1", "--format=%s", HEAD_SHA), changedPaths: changedPaths(range) });
  const reused = tier === "skip" ? null : findReusableRun({ runs: runs(), tier, treeSha, now });
  const windows = tier === "skip" || reused ? "skip" : "run";
  appendFileSync(env.GITHUB_OUTPUT, `tier=${tier}\nwindows=${windows}\nreuse-key=${key}\n`);
  if (reused) appendFileSync(env.GITHUB_STEP_SUMMARY, `Windows tests skipped: this tree already passed them in ${reused.url}\n`);
  else if (tier === "skip" && green) appendFileSync(env.GITHUB_STEP_SUMMARY, `Windows tests skipped: only Markdown changed since a tree that passed them in ${green.url}\n`);
  console.log(`Windows tier: ${tier}; Windows tests: ${windows}${reused ? ` (passed in ${reused.url})` : ""}`);
}

if (isMain(import.meta.url, process.argv[1])) main(process.env);
