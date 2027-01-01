// The merged pull request an after-merge run is about, and what GitHub says around it: the default
// branch, the issues it names and the comments under them. Every question names the repo of this
// checkout's remote, so a clone with a second remote cannot answer for another one.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import platform from "../../workflows/lib/platform.js";
import { contentLanded } from "../../scripts/branch-landed.mjs";
import { isProtectedBranch } from "../../scripts/branch-names.mjs";
import { closingIssues } from "../../scripts/release-closing-refs.mjs";
import { refIssues } from "../../scripts/release-scope.mjs";
import { gitIn } from "../core/git.mjs";
import { STATE_FILE } from "../core/pure/devcycle-paths.mjs";
import { recordedValue } from "../core/pure/state-field.mjs";
import { readRecord } from "./approvals.mjs";

const PULL_FIELDS = "number,title,url,state,mergedAt,mergedBy,mergeCommit,baseRefName,headRefName,headRefOid,isCrossRepository,body,closingIssuesReferences";

// No time limit: a slow answer is still an answer, and the session's own tool call bounds the run.
export function gh(checkout, args) {
  const spec = platform.spawnSpec("gh", args, { env: process.env });
  const r = spawnSync(spec.file, spec.args, { cwd: checkout, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...spec.options, windowsHide: true });
  if (!r.error && r.status === 0) return { ok: true, text: r.stdout };
  const last = (r.stderr ?? "").trim().split(/\r?\n/).pop();
  return { ok: false, reason: r.error ? `gh could not start: ${r.error.message}` : last || `gh exited ${r.status}` };
}

function ghJson(checkout, args) {
  const answer = gh(checkout, args);
  if (!answer.ok) return answer;
  try {
    return { ok: true, data: JSON.parse(answer.text) };
  } catch {
    return { ok: false, reason: `gh ${args.slice(0, 2).join(" ")} did not answer with JSON` };
  }
}

const repoOf = (checkout) => readRecord(checkout).repo;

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
  const answer = ghJson(checkout, ["pr", "view", String(number), "--json", PULL_FIELDS, "--repo", repo]);
  if (!answer.ok) return { reason: answer.reason };
  const pull = pullFrom(answer.data, repo);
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

export function findPull({ checkout, number }) {
  if (number !== undefined && number !== null) return viewPull(checkout, number);
  const repo = repoOf(checkout);
  const seen = new Map();
  const merged = new Map();
  for (const branch of candidateBranches(checkout)) {
    const answer = ghJson(checkout, ["pr", "list", "--state", "all", "--head", branch, "--limit", "30", "--json", "number,title,state,headRefOid", "--repo", repo]);
    if (!answer.ok) return { reason: answer.reason };
    const tip = gitIn(checkout, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).stdout.trim();
    for (const row of answer.data) {
      const candidate = { number: row.number, title: row.title, state: row.state };
      seen.set(row.number, candidate);
      // A branch name used again holds other commits than the pull request that merged under it.
      if (row.state === "MERGED" && (!tip || tip === row.headRefOid)) merged.set(row.number, candidate);
    }
  }
  if (merged.size === 1) return viewPull(checkout, [...merged.keys()][0]);
  const candidates = [...(merged.size ? merged : seen).values()];
  const found = candidates.map((c) => `#${c.number} is ${c.state.toLowerCase()}`).join(", ");
  const reason = merged.size
    ? "more than one merged pull request matches this checkout; give the number"
    : `no merged pull request matches this checkout${found ? ` (${found})` : ""}; give the number`;
  return { reason, candidates };
}

export function defaultBranchOf(checkout) {
  const answer = ghJson(checkout, ["repo", "view", repoOf(checkout), "--json", "defaultBranchRef"]);
  if (!answer.ok) return { reason: answer.reason };
  const name = answer.data.defaultBranchRef?.name;
  return name ? { name } : { reason: "GitHub names no default branch" };
}

// `#7` or `/pull/7` as a whole number: neither `#70` nor another repo's `name#7`.
export const namesPull = (text, number) => new RegExp(`(?:(?<![\\w/])#|/pull/)${number}(?!\\w)`).test(text ?? "");

export function commentNaming({ checkout, pull, issue }) {
  const path = `repos/${repoOf(checkout)}/issues/${issue}/comments?since=${pull.mergedAt}`;
  const answer = ghJson(checkout, ["api", path, "--paginate"]);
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
    const answer = ghJson(checkout, ["issue", "view", String(number), "--json", "number,title,state,url", "--repo", repo]);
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
