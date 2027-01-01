// The pull request a merge or an after-merge run is about, and what GitHub says around it: the default
// branch, the issues it names and the comments under them. Every question names the host and repo of
// this checkout's origin, so a clone with a second remote cannot answer for another one.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { contentLanded } from "../../scripts/branch-landed.mjs";
import { isProtectedBranch } from "../../scripts/branch-names.mjs";
import { closingIssues } from "../../scripts/release-closing-refs.mjs";
import { refIssues } from "../../scripts/release-scope.mjs";
import { gitIn } from "../core/git.mjs";
import { STATE_FILE } from "../core/pure/devcycle-paths.mjs";
import { recordedValue } from "../core/pure/state-field.mjs";
import { readRecord } from "./approvals.mjs";
import { fetchMissing, fetchOrigin } from "./command-line.mjs";
import { addressOf, gh } from "./github.mjs";

const PULL_FIELDS = "number,title,url,state,mergedAt,mergedBy,mergeCommit,baseRefName,headRefName,headRefOid,isCrossRepository,body,closingIssuesReferences";

export function ghJson(checkout, args) {
  const answer = gh(checkout, args);
  if (!answer.ok) return answer;
  try {
    return { ok: true, data: JSON.parse(answer.text) };
  } catch {
    return { ok: false, reason: `gh ${args.slice(0, 2).join(" ")} did not answer with JSON` };
  }
}

export const repoOf = (checkout) => addressOf(readRecord(checkout).repo);

function pullFrom(data, repo) {
  const { number, title, url, state, mergedAt, body } = data;
  return {
    number, title, url, state, mergedAt, body,
    mergedBy: data.mergedBy?.login ?? null,
    mergeCommit: data.mergeCommit?.oid ?? null,
    base: data.baseRefName,
    head: data.headRefName,
    headOid: data.headRefOid,
    crossRepository: data.isCrossRepository,
    linkedIssues: (data.closingIssuesReferences ?? [])
      .filter(({ repository }) => `${repository?.owner?.login}/${repository?.name}`.toLowerCase() === repo)
      .map((issue) => issue.number),
  };
}

function viewPull(checkout, number) {
  const repo = repoOf(checkout);
  const answer = ghJson(checkout, ["pr", "view", String(number), "--json", PULL_FIELDS, "--repo", repo.full]);
  if (!answer.ok) return { reason: answer.reason };
  const pull = pullFrom(answer.data, repo.name);
  if (pull.state !== "MERGED") return { reason: `pull request #${number} is ${pull.state.toLowerCase()}, not merged` };
  return { pull };
}

// The branches a pull request may be looked up by: the cycle's, and the one checked out.
function candidateBranches(checkout) {
  const state = join(checkout, ".devcycle", STATE_FILE);
  const recorded = existsSync(state) ? recordedValue(readFileSync(state, "utf8"), "branch") : null;
  const current = gitIn(checkout, ["branch", "--show-current"]).stdout.trim();
  return [...new Set([recorded, current])].filter((name) => name && !isProtectedBranch(checkout, name));
}

// A head that moved on GitHub leaves the tip here behind it. A name used again does not hold the tip, and one
// the base already had is not the pull request's. Git answers, as GitHub lists only part of a long one.
function movedPast(checkout, row, tip) {
  const ancestorOf = (commit) => gitIn(checkout, ["merge-base", "--is-ancestor", tip, commit]).status;
  fetchMissing(checkout, row.headRefOid, `refs/pull/${row.number}/head`);
  if (ancestorOf(row.headRefOid) !== 0) return false;
  const merged = row.mergeCommit?.oid;
  if (merged) fetchMissing(checkout, merged, merged);
  else fetchOrigin(checkout, [`+refs/heads/${row.baseRefName}:refs/remotes/origin/${row.baseRefName}`]);
  // Only a definite "no" (1) counts: a base git cannot read shows nothing.
  return ancestorOf(merged ? `${merged}^` : `origin/${row.baseRefName}`) === 1;
}

// The pull requests of one branch: every one seen, and of those in `states` the ones that are this branch's.
function pullsOfBranch(checkout, repo, branch, states) {
  const fields = "number,title,state,headRefOid,isCrossRepository,baseRefName,mergeCommit";
  const answer = ghJson(checkout, ["pr", "list", "--state", "all", "--head", branch, "--limit", "30", "--json", fields, "--repo", repo.full]);
  if (!answer.ok) return { reason: answer.reason };
  const tip = gitIn(checkout, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).stdout.trim();
  const seen = [];
  const ours = [];
  for (const row of answer.data) {
    const candidate = { number: row.number, title: row.title, state: row.state };
    seen.push(candidate);
    if (!states.includes(row.state)) continue;
    const open = row.state === "OPEN";
    // An open one may be behind this branch. With no branch here, nothing shows that an open one, or a fork's, is its own.
    const matches = tip
      ? tip === row.headRefOid || (open && gitIn(checkout, ["merge-base", "--is-ancestor", row.headRefOid, tip]).status === 0)
        || movedPast(checkout, row, tip)
      : !open && !row.isCrossRepository;
    if (matches) ours.push(candidate);
  }
  return { seen, ours };
}

// The same over several branches. A branch's open pull requests go before its merged ones.
function pullsOfBranches(checkout, branches, states) {
  const repo = repoOf(checkout);
  const seen = new Map();
  const found = new Map();
  for (const branch of branches) {
    const answer = pullsOfBranch(checkout, repo, branch, states);
    if (answer.reason) return answer;
    for (const pull of answer.seen) seen.set(pull.number, pull);
    const open = answer.ours.filter((pull) => pull.state === "OPEN");
    for (const pull of open.length ? open : answer.ours) found.set(pull.number, pull);
  }
  return { seen: [...seen.values()], found: [...found.values()] };
}

// Why no single pull request could be told, with those the user can choose from.
function notOne({ seen, found }, kind, where) {
  const candidates = found.length ? found : seen;
  const listed = candidates.map((c) => `#${c.number} is ${c.state.toLowerCase()}`).join(", ");
  const reason = found.length
    ? `more than one ${kind}pull request matches ${where}; give the number`
    : `no ${kind}pull request matches ${where}${listed ? ` (${listed})` : ""}; give the number`;
  return { reason, candidates };
}

export function findPull({ checkout, number }) {
  if (number !== undefined && number !== null) return viewPull(checkout, number);
  const answer = pullsOfBranches(checkout, candidateBranches(checkout), ["MERGED"]);
  if (answer.reason) return answer;
  return answer.found.length === 1 ? viewPull(checkout, answer.found[0].number) : notOne(answer, "merged ", "this checkout");
}

// The open or merged pull request, or the closed one the number names. A given branch counts alone.
export function findAnyPull({ checkout, number, branch }) {
  if (number !== undefined && number !== null) {
    const answer = ghJson(checkout, ["pr", "view", String(number), "--json", "number,state", "--repo", repoOf(checkout).full]);
    return answer.ok ? { number: answer.data.number, state: answer.data.state } : { reason: answer.reason };
  }
  if (branch && isProtectedBranch(checkout, branch))
    return { reason: `${branch} is a protected branch, which no pull request is looked up by; give the number` };
  const answer = pullsOfBranches(checkout, branch ? [branch] : candidateBranches(checkout), ["OPEN", "MERGED"]);
  if (answer.reason) return answer;
  if (answer.found.length !== 1) return notOne(answer, "open or merged ", branch ? `branch ${branch}` : "this checkout");
  const [{ number: found, state }] = answer.found;
  return { number: found, state };
}

export function defaultBranchOf(checkout) {
  const answer = ghJson(checkout, ["repo", "view", repoOf(checkout).full, "--json", "defaultBranchRef"]);
  if (!answer.ok) return { reason: answer.reason };
  const name = answer.data.defaultBranchRef?.name;
  return name ? { name } : { reason: "GitHub names no default branch" };
}

// `#7` or `/pull/7` as a whole number: neither `#70` nor another repo's `name#7`.
export const namesPull = (text, number) => new RegExp(`(?:(?<![\\w/])#|/pull/)${number}(?!\\w)`).test(text ?? "");

export function commentNaming({ checkout, pull, issue }) {
  const { host, name } = repoOf(checkout);
  const path = `repos/${name}/issues/${issue}/comments?since=${pull.mergedAt}`;
  const answer = ghJson(checkout, ["api", path, "--paginate", "--hostname", host]);
  if (!answer.ok) return { reason: answer.reason };
  // `since` goes by the last edit, so an older comment that was edited later is told apart here.
  const found = answer.data.find((c) => c.created_at >= pull.mergedAt && namesPull(c.body, pull.number));
  return { url: found?.html_url ?? null };
}

function onDefault(checkout, pull, defaultBranch) {
  if (pull.base === defaultBranch) return true;
  const ref = `origin/${defaultBranch}`;
  if (gitIn(checkout, ["merge-base", "--is-ancestor", pull.mergeCommit, ref]).status === 0) return true;
  // A release that squashes leaves no ancestry link, only the content.
  return contentLanded({ root: checkout, mergeBase: `${pull.mergeCommit}^`, base: ref, ref: pull.mergeCommit }) === true;
}

export function issueReport({ checkout, pull, defaultBranch }) {
  const repo = repoOf(checkout);
  const closes = new Set([...closingIssues(pull.body), ...pull.linkedIssues]);
  const numbers = [...new Set([...closes, ...refIssues(pull.body)])].sort((a, b) => a - b);
  return numbers.flatMap((number) => {
    const relation = closes.has(number) ? "closes" : "refs";
    const answer = ghJson(checkout, ["issue", "view", String(number), "--json", "number,title,state,url", "--repo", repo.full]);
    if (!answer.ok) return [{ number, title: null, state: null, relation, standing: "unknown", commented: null, reason: answer.reason }];
    const { title, state, url } = answer.data;
    if (url.includes("/pull/")) return [];
    let standing = "closed";
    if (state === "OPEN") standing = relation === "refs" ? "referenced" : onDefault(checkout, pull, defaultBranch) ? "open-on-default" : "waits-for-default";
    const comment = commentNaming({ checkout, pull, issue: number });
    const unread = comment.reason ? { reason: comment.reason } : {};
    return [{ number, title, state, relation, standing, commented: comment.url ?? null, ...unread }];
  });
}
