#!/usr/bin/env node
// The after-merge command line: every command prints JSON. It lists, records and prints what a repo
// declares; it never starts a declared command, which the session runs itself (declared-steps.mjs).
import { resolve } from "node:path";
import { parseFlags } from "../../scripts/cli-flags.mjs";
import { isMain } from "../../scripts/is-main.mjs";
import { now } from "../../scripts/stamp.mjs";
import { mainCheckout } from "../core/git-identity.mjs";
import { gitIn } from "../core/git.mjs";
import { approvalOf, changeRecord, keepAnswer, outcomeOf, readRecord, recordFile } from "./approvals.mjs";
import { commandLine, readDeclaration, shownText, staleFiles } from "./declared-steps.mjs";
import { comment, deleteBranch, switchToBase, updateBase } from "./merge-actions.mjs";
import { baseState, cycleState, localBranchState, remoteBranchState, tipOnOrigin } from "./merge-state.mjs";
import { defaultBranchOf, findPull, issueReport } from "./pull-request.mjs";
import { suggestions } from "./suggestions.mjs";

const MODES = ["show", "auto", "refuse"];
const STATUSES = ["done", "failed", "declined"];
const GENERIC_ID = /^generic:(comment-\d+|remote-branch|switch|setup)$/;
const STEP_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

class Refusal extends Error {
  constructor(reason, more = {}) {
    super(reason);
    this.more = more;
  }
}

// Git prints forward slashes on Windows too; the paths handed out are the platform's.
function checkoutOf(cwd) {
  const top = gitIn(cwd, ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0) throw new Refusal("this folder is not in a git checkout");
  return resolve(top.stdout.trim());
}

function need(flags, name) {
  if (flags[name] === undefined) throw new Refusal(`${name} is required`);
  return flags[name];
}

const optionalPr = (flags) => (flags["--pr"] === undefined ? null : prNumber(flags));

// The pull request, looked up afresh: an answer given minutes ago never acts on a changed one.
function mergedPull(checkout, number) {
  const found = findPull({ checkout, number });
  if (!found.pull) throw new Refusal(found.reason, found.candidates ? { candidates: found.candidates } : {});
  return found.pull;
}

// A missing login fails a fetch instead of waiting for someone to type one.
const fetchOrigin = (checkout, refspecs) =>
  gitIn(checkout, ["fetch", "--quiet", "origin", ...refspecs], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

// For a commit no fetched branch holds: a deleted branch's head stays under refs/pull, and a merge commit is
// handed out by its id. Where this fails, the state that needs the commit says so.
function fetchMissing(checkout, oid, ref) {
  if (gitIn(checkout, ["cat-file", "-e", `${oid}^{commit}`]).status !== 0) fetchOrigin(checkout, [ref]);
}

function fetchBranches(checkout, base, defaultBranch) {
  const refspec = (name) => `+refs/heads/${name}:refs/remotes/origin/${name}`;
  let fetched = fetchOrigin(checkout, [...new Set([base, defaultBranch])].map(refspec));
  if (fetched.status !== 0 && base !== defaultBranch && tipOnOrigin(checkout, base) === "") {
    // The last copy of a deleted base would otherwise still count, as the branch and as its declaration.
    gitIn(checkout, ["update-ref", "-d", `refs/remotes/origin/${base}`]);
    fetched = fetchOrigin(checkout, [refspec(defaultBranch)]);
  }
  if (fetched.status !== 0) throw new Refusal(`git fetch failed: ${fetched.stderr.trim().split(/\r?\n/).pop()}`);
}

function declaredStatus(checkout, record, pr, step) {
  const outcome = outcomeOf(record, pr, step.id);
  const approval = approvalOf(record, step);
  const row = { id: step.id, title: step.title, kind: step.kind, mode: approval.mode, ...(outcome?.detail ? { detail: outcome.detail } : {}) };
  if (outcome?.status === "done" || outcome?.status === "declined") return { ...row, status: outcome.status };
  if (outcome?.status === "started") return { ...row, status: "interrupted" };
  if (approval.state === "new" || approval.state === "changed") return { ...row, status: "needs-approval" };
  if (approval.state === "refused") return { ...row, status: "declined" };
  const stale = staleFiles(step, checkout);
  return { ...row, status: "todo", ...(stale.length ? { stale } : {}) };
}

const OPEN = ["todo", "ask", "needs-approval", "interrupted"];

function plan(checkout, flags) {
  const record = readRecord(checkout);
  const pull = mergedPull(checkout, optionalPr(flags));
  const named = defaultBranchOf(checkout);
  if (!named.name) throw new Refusal(named.reason);
  fetchBranches(checkout, pull.base, named.name);
  fetchMissing(checkout, pull.headOid, `refs/pull/${pull.number}/head`);
  fetchMissing(checkout, pull.mergeCommit, pull.mergeCommit);
  const generic = {
    base: baseState(checkout, pull),
    cycle: cycleState(checkout, pull),
    local: localBranchState(checkout, pull),
    remote: remoteBranchState(checkout, pull, { gitPolicy: flags["--git-policy"] }),
  };
  const said = (id) => outcomeOf(record, pull.number, id)?.status ?? null;
  for (const [part, id] of [["local", "generic:switch"], ["remote", "generic:remote-branch"]])
    if (generic[part].status === "ask" && said(id) === "declined") generic[part] = { ...generic[part], status: "declined" };
  const { source, unknown, error, steps: found } = readDeclaration({ checkout, base: pull.base });
  const declared = { source, unknown, error, steps: found.map((step) => declaredStatus(checkout, record, pull.number, step)) };
  const issues = issueReport({ checkout, pull, defaultBranch: named.name })
    .map((issue) => ({ ...issue, answer: said(`generic:comment-${issue.number}`) }));
  const setup = source === null && record.setup !== "never" && said("generic:setup") === null ? "offer" : null;
  // Later work on the base is no open step of this pull request.
  const parts = [generic.base.holdsMerge ? null : generic.base, generic.cycle, generic.local, generic.remote, ...declared.steps];
  const complete = setup === null && !parts.some((part) => OPEN.includes(part?.status));
  return { pull, defaultBranch: named.name, generic, declared, issues, setup, complete };
}

function numbered(flags, name) {
  const value = need(flags, name);
  if (!/^[1-9]\d*$/.test(value)) throw new Refusal(`${name} must be a number, not ${value}`);
  return Number(value);
}

const prNumber = (flags) => numbered(flags, "--pr");

function declaredStep(checkout, flags) {
  const declared = readDeclaration({ checkout, base: need(flags, "--base") });
  if (declared.error) throw new Refusal(declared.error);
  const step = declared.steps.find(({ id }) => id === need(flags, "--id"));
  if (!step) throw new Refusal(`no step ${flags["--id"]} is declared`);
  return step;
}

function steps(checkout, flags) {
  const record = readRecord(checkout);
  const pr = optionalPr(flags);
  const { source, steps: declared, unknown, error } = readDeclaration({ checkout, base: need(flags, "--base") });
  return {
    source, unknown, error, record: recordFile(checkout),
    steps: declared.map((step) => ({
      id: step.id, title: step.title, kind: step.kind, hash: step.hash,
      approval: approvalOf(record, step),
      outcome: pr === null ? null : outcomeOf(record, pr, step.id),
      text: shownText(step),
    })),
  };
}

function approve(checkout, flags) {
  const mode = need(flags, "--mode");
  if (!MODES.includes(mode)) throw new Refusal(`--mode must be one of ${MODES.join(", ")}`);
  const step = declaredStep(checkout, flags);
  if (step.hash !== need(flags, "--hash")) throw new Refusal(`step ${step.id} is not the text that was shown; list the steps again`);
  changeRecord(checkout, (record) => keepAnswer(record, step, mode));
  return { id: step.id, mode };
}

const setOutcome = (record, pr, id, status, detail) => {
  record.merges[pr] = { ...record.merges[pr], [id]: { status, at: now(), detail: detail ?? null } };
};

function start(checkout, flags) {
  const pr = prNumber(flags);
  const facts = { pr, base: need(flags, "--base"), mergeCommit: need(flags, "--merge-commit"), mainCheckout: resolve(mainCheckout(checkout)) };
  const step = declaredStep(checkout, flags);
  let answer;
  changeRecord(checkout, (record) => {
    const outcome = outcomeOf(record, pr, step.id)?.status;
    if (!flags["--again"]) {
      if (outcome === "done" || outcome === "declined") answer = { skip: outcome };
      else if (outcome === "started") answer = { ask: "interrupted" };
      if (answer) return false;
    }
    const approval = approvalOf(record, step);
    if (approval.state !== "approved")
      throw new Refusal(`step ${step.id} is not approved for its current text`, { approval: approval.state });
    const stale = staleFiles(step, checkout);
    if (stale.length)
      throw new Refusal(`this checkout's copy of ${stale.join(", ")} is not the approved one; bring it up to the base`, { stale });
    setOutcome(record, pr, step.id, "started");
    const carried = step.kind === "run" ? { command: commandLine(step, facts) } : { text: step.text };
    answer = { mode: approval.mode, kind: step.kind, ...carried, facts };
    return true;
  });
  return answer;
}

function finish(checkout, flags) {
  const pr = prNumber(flags);
  const id = need(flags, "--id");
  const status = need(flags, "--status");
  if (!STATUSES.includes(status)) throw new Refusal(`--status must be one of ${STATUSES.join(", ")}`);
  const generic = GENERIC_ID.test(id);
  if (!generic && !STEP_ID.test(id)) throw new Refusal(`${id} is no step id`);
  changeRecord(checkout, (record) => {
    const stored = outcomeOf(record, pr, id)?.status;
    if (stored === status) return false;
    if (!generic && status !== "declined" && stored !== "started") throw new Refusal(`step ${id} has not been started for this merge`);
    setOutcome(record, pr, id, status, flags["--detail"]);
    return true;
  });
  return { id, status };
}

const neverOffer = (checkout) => {
  changeRecord(checkout, (record) => {
    if (record.setup === "never") return false;
    record.setup = "never";
    return true;
  });
  return {};
};

// A write the script makes itself: the pull request is looked up again, then the action decides.
const action = (act, inputs = () => ({})) => (checkout, flags) => {
  const more = inputs(flags);
  const { ok, reason, ...result } = act({ checkout, pull: mergedPull(checkout, prNumber(flags)), ...more });
  if (!ok) throw new Refusal(reason);
  return result;
};

export const COMMANDS = {
  "update-base": [action(updateBase), { "--pr": "value" }],
  "switch-to-base": [action(switchToBase), { "--pr": "value" }],
  "delete-branch": [
    action(deleteBranch, (flags) => ({ where: need(flags, "--where"), gitPolicy: flags["--git-policy"] })),
    { "--pr": "value", "--where": "value", "--git-policy": "value" },
  ],
  comment: [
    action(comment, (flags) => ({ issue: numbered(flags, "--issue"), bodyFile: need(flags, "--body-file") })),
    { "--pr": "value", "--issue": "value", "--body-file": "value" },
  ],
  suggest: [suggestions, {}],
  plan: [plan, { "--pr": "value", "--git-policy": "value" }],
  steps: [steps, { "--base": "value", "--pr": "value" }],
  approve: [approve, { "--base": "value", "--id": "value", "--hash": "value", "--mode": "value" }],
  start: [start, { "--base": "value", "--pr": "value", "--merge-commit": "value", "--id": "value", "--again": "none" }],
  finish: [finish, { "--pr": "value", "--id": "value", "--status": "value", "--detail": "value" }],
  "never-offer": [neverOffer, {}],
};

export function main([command, ...argv], cwd = process.cwd()) {
  const known = Object.hasOwn(COMMANDS, command ?? "") ? COMMANDS[command] : null;
  if (!known) return { code: 2, out: { ok: false, reason: `the commands are: ${Object.keys(COMMANDS).join(", ")}` } };
  const [run, knownFlags] = known;
  try {
    const { flags } = parseFlags(argv, knownFlags, { requireValues: "nonEmpty" });
    return { code: 0, out: { ok: true, ...run(checkoutOf(cwd), flags) } };
  } catch (error) {
    return { code: 1, out: { ok: false, reason: error.message, ...error.more } };
  }
}

if (isMain(import.meta.url, process.argv[1])) {
  const { code, out } = main(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  process.exitCode = code;
}
