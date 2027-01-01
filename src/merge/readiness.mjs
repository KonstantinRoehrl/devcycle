// What GitHub says about an open pull request, and every reason it is not ready to merge. An answer that
// cannot be read, or a value this file does not know, is a reason and never ready.
import { sleepSync } from "../../scripts/sleep.mjs";
import { ghJson, repoOf } from "./pull-request.mjs";

const PAGE = "pageInfo { hasNextPage endCursor }";
// One line: cmd.exe, which starts a .cmd gh on Windows, ends a command line at its first newline.
const QUERY = `query($owner: String!, $name: String!, $number: Int!, $checks: String, $reviews: String) {
  repository(owner: $owner, name: $name) {
    viewerPermission squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed
    pullRequest(number: $number) {
      number title url state isDraft baseRefName headRefName headRefOid isCrossRepository changedFiles
      mergeable mergeStateStatus reviewDecision isMergeQueueEnabled
      latestOpinionatedReviews(first: 100, after: $reviews, writersOnly: true) { ${PAGE} nodes { state author { login } } }
      commits(last: 1) { totalCount nodes { commit { oid statusCheckRollup { contexts(first: 100, after: $checks) { ${PAGE} nodes {
        __typename
        ... on CheckRun { name status conclusion detailsUrl startedAt isRequired(pullRequestNumber: $number)
          checkSuite { app { name } workflowRun { databaseId event workflow { id name } } } }
        ... on StatusContext { context state targetUrl isRequired(pullRequestNumber: $number) }
      } } } } } }
    }
  }
}`.replace(/\s+/g, " ");

// GitHub names no time it needs to work out a merge state, so these two are fixed: long enough for the
// usual delay, short enough to answer "unknown" while the user still waits.
const ASKS = 5;
const PAUSE_MS = 2000;

const METHODS = ["squash", "merge", "rebase"];
const WRITERS = new Set(["ADMIN", "MAINTAIN", "WRITE"]);
const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const FAILED = new Set(["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"]);
const CONTEXT_RESULTS = { SUCCESS: "passed", PENDING: "running", EXPECTED: "running", FAILURE: "failed", ERROR: "failed" };
const MERGE_STATES = new Set(["CLEAN", "HAS_HOOKS", "UNSTABLE", "BLOCKED", "BEHIND", "DIRTY", "DRAFT", "UNKNOWN"]);
const MERGEABLE = new Set(["MERGEABLE", "CONFLICTING", "UNKNOWN"]);
const REVIEW_DECISIONS = new Set([null, "APPROVED", "REVIEW_REQUIRED", "CHANGES_REQUESTED"]);

function checkFrom(node) {
  const required = node.isRequired === true;
  if (node.__typename === "StatusContext") {
    const { context: name, state: outcome, targetUrl: url } = node;
    return { name, workflow: null, event: null, result: CONTEXT_RESULTS[outcome] ?? "unknown", outcome, url, required, run: null };
  }
  const run = node.checkSuite?.workflowRun;
  let result = "running";
  if (node.status === "COMPLETED") result = PASSED.has(node.conclusion) ? "passed" : FAILED.has(node.conclusion) ? "failed" : "unknown";
  return {
    name: node.name,
    workflow: run?.workflow?.name ?? node.checkSuite?.app?.name ?? null,
    workflowId: run?.workflow?.id ?? null,
    event: run?.event ?? null,
    result,
    outcome: node.status === "COMPLETED" ? node.conclusion : node.status,
    url: node.detailsUrl,
    required,
    // A check that has not started yet is the newest there is.
    run: run?.databaseId ?? (Date.parse(node.startedAt ?? "") || Infinity),
  };
}

// A workflow run again leaves the older run's checks listed under the same names. Two workflow files
// may share a name, so only the id tells them apart.
function withSuperseded(checks) {
  const key = (check) => JSON.stringify([check.name, check.workflow, check.workflowId, check.event]);
  const newest = new Map();
  for (const check of checks) newest.set(key(check), Math.max(check.run ?? 0, newest.get(key(check)) ?? 0));
  return checks.map((check) => {
    const { run, workflowId, ...rest } = check;
    return { ...rest, superseded: run !== null && run < newest.get(key(check)) };
  });
}

// The repository as the first page describes it, with every check and review of all pages.
function readPull(checkout, number) {
  const { host, name } = repoOf(checkout);
  const [owner, repo] = name.split("/");
  const checks = { nodes: [], cursor: null, done: false };
  const reviews = { nodes: [], cursor: null, done: false };
  let first = null;
  do {
    const args = ["api", "graphql", "--hostname", host, "-f", `query=${QUERY}`, "-f", `owner=${owner}`, "-f", `name=${repo}`, "-F", `number=${number}`];
    if (checks.cursor) args.push("-f", `checks=${checks.cursor}`);
    if (reviews.cursor) args.push("-f", `reviews=${reviews.cursor}`);
    const answer = ghJson(checkout, args);
    if (!answer.ok) return { reason: answer.reason };
    const repository = answer.data.data?.repository;
    const pull = repository?.pullRequest;
    if (!pull) return { reason: `GitHub did not describe pull request #${number}` };
    first ??= repository;
    if (pull.headRefOid !== first.pullRequest.headRefOid) return { reason: `pull request #${number} got a new commit while it was read; run this again` };
    const commit = pull.commits.nodes[0]?.commit;
    if (commit?.oid !== pull.headRefOid) return { reason: `GitHub does not list the checks of the latest commit of pull request #${number} yet; run this again` };
    const contexts = commit.statusCheckRollup?.contexts;
    for (const [list, page] of [[checks, contexts], [reviews, pull.latestOpinionatedReviews]]) {
      if (list.done) continue;
      list.nodes.push(...(page?.nodes ?? []));
      list.done = !page?.pageInfo.hasNextPage;
      list.cursor = page?.pageInfo.endCursor ?? null;
    }
  } while (!checks.done || !reviews.done);
  return { repository: first, checks: checks.nodes, reviews: reviews.nodes };
}

// The rules GitHub applies to the branch, or null when they cannot be read.
function branchRules(checkout, branch) {
  const { host, name } = repoOf(checkout);
  const path = `repos/${name}/rules/branches/${encodeURIComponent(branch)}?per_page=100`;
  const answer = ghJson(checkout, ["api", path, "--paginate", "--hostname", host]);
  return answer.ok && Array.isArray(answer.data) ? answer.data : null;
}

export function readFacts({ checkout, number, wait = sleepSync }) {
  let read;
  for (let asked = 1; ; asked += 1) {
    read = readPull(checkout, number);
    if (read.reason) return read;
    const { state, mergeable, mergeStateStatus } = read.repository.pullRequest;
    if (asked === ASKS || state !== "OPEN" || (mergeable !== "UNKNOWN" && mergeStateStatus !== "UNKNOWN")) break;
    wait(PAUSE_MS);
  }
  const { repository, checks, reviews } = read;
  const pull = repository.pullRequest;
  const reviewers = (state) => reviews.filter((review) => review.state === state).map((review) => review.author?.login ?? "a deleted account");
  const methodAllowed = { squash: repository.squashMergeAllowed, merge: repository.mergeCommitAllowed, rebase: repository.rebaseMergeAllowed };
  return {
    facts: {
      number: pull.number,
      title: pull.title,
      url: pull.url,
      state: pull.state,
      draft: pull.isDraft,
      base: pull.baseRefName,
      head: pull.headRefName,
      headOid: pull.headRefOid,
      crossRepository: pull.isCrossRepository,
      commitCount: pull.commits.totalCount,
      changedFiles: pull.changedFiles,
      mergeable: pull.mergeable,
      mergeState: pull.mergeStateStatus,
      reviewDecision: pull.reviewDecision,
      approvedBy: reviewers("APPROVED"),
      rejectedBy: reviewers("CHANGES_REQUESTED"),
      mergeQueue: pull.isMergeQueueEnabled,
      mayMerge: WRITERS.has(repository.viewerPermission),
      repoMethods: METHODS.filter((method) => methodAllowed[method]),
      rules: branchRules(checkout, pull.baseRefName),
      checks: withSuperseded(checks.map(checkFrom)),
    },
  };
}

// The methods both the repository and every rule on the base branch allow.
export function allowedMethods({ repoMethods, rules }) {
  return METHODS.filter((method) => repoMethods.includes(method) && (rules ?? []).every(({ type, parameters }) => {
    if (type === "required_linear_history") return method !== "merge";
    const listed = type === "pull_request" ? parameters?.allowed_merge_methods : null;
    return !listed?.length || listed.includes(method);
  }));
}

const requiredChecks = (rules) => (rules ?? [])
  .filter(({ type }) => type === "required_status_checks")
  .flatMap(({ parameters }) => (parameters?.required_status_checks ?? []).map(({ context }) => context));

function blockedText({ base, rules }) {
  const start = "GitHub blocks the merge and gives no reason.";
  if (rules === null) return `${start} The rules of ${base} cannot be read; look at the pull request on GitHub.`;
  if (!rules.length) return `${start} Look at the pull request on GitHub.`;
  return `${start} The rules of ${base} are: ${[...new Set(rules.map(({ type }) => type))].join(", ")}.`;
}

export function judge(facts) {
  const { base, mergeable, mergeState, reviewDecision, rejectedBy, checks } = facts;
  const missing = [];
  const add = (kind, text, url) => missing.push({ kind, text, ...(url ? { url } : {}) });
  const draft = facts.draft || mergeState === "DRAFT";
  if (facts.state !== "OPEN") add("unknown", `The pull request is no longer open: GitHub reports ${facts.state}.`);
  if (draft) add("draft", "The pull request is a draft. Mark it ready for review.");
  if (mergeable === "CONFLICTING" || mergeState === "DIRTY") add("conflict", `The branch conflicts with ${base}. Resolve the conflicts and push.`);
  if (mergeState === "BEHIND") add("behind", `The branch is behind ${base}. Bring it up to date with ${base}.`);

  for (const { name, workflow, result, outcome, url, superseded } of checks) {
    if (superseded || result === "passed") continue;
    const check = workflow && workflow !== name ? `${workflow} / ${name}` : name;
    if (result === "failed") add("check-failed", `The check ${check} did not pass (${outcome}). Fix it or run it again.`, url);
    else if (result === "running") add("check-running", `The check ${check} has not finished. Wait for it.`, url);
    else add("check-unknown", `The check ${check} reports ${outcome}, which devcycle does not know.`, url);
  }
  const unreported = requiredChecks(facts.rules).filter((context) => !checks.some(({ name }) => name === context));
  for (const context of unreported) add("check-missing", `The required check ${context} has not reported for the latest commit.`);

  if (reviewDecision === "REVIEW_REQUIRED") add("review-missing", "A required approval is missing. Ask for a review.");
  if (rejectedBy.length || reviewDecision === "CHANGES_REQUESTED")
    add("changes-requested", `${rejectedBy.join(", ") || "A reviewer"} asked for changes. Address them and ask for another review.`);
  if (!facts.mayMerge) add("permission", "You cannot merge this: that needs write access to the repository.");
  // GitHub names the repository's methods only to those with write access.
  else if (!allowedMethods(facts).length) add("method", "No merge method is allowed by both the repository settings and the rules of the base branch.");
  if (facts.mergeQueue) add("merge-queue", `${base} uses a merge queue, which devcycle does not merge through. Merge it on GitHub.`);

  // A block is explained only by what GitHub itself enforces; an optional check is not such a thing.
  const explained = draft || unreported.length > 0 || reviewDecision === "REVIEW_REQUIRED" || reviewDecision === "CHANGES_REQUESTED"
    || checks.some((check) => check.required && !check.superseded && (check.result === "failed" || check.result === "running"));
  if (mergeState === "BLOCKED" && !explained) add("blocked", blockedText(facts));

  if (mergeable === "UNKNOWN" || mergeState === "UNKNOWN") add("unknown", "GitHub has not finished working out whether this can be merged. Run this again in a moment.");
  if (!MERGE_STATES.has(mergeState)) add("unknown", `GitHub reports the merge state ${mergeState}, which devcycle does not know.`);
  if (!MERGEABLE.has(mergeable)) add("unknown", `GitHub reports the mergeability ${mergeable}, which devcycle does not know.`);
  if (!REVIEW_DECISIONS.has(reviewDecision)) add("unknown", `GitHub reports the review decision ${reviewDecision}, which devcycle does not know.`);
  if (mergeState === "UNSTABLE" && checks.every(({ result }) => result === "passed")) add("unknown", "GitHub says a check or status is not passing, but lists none.");
  return missing;
}
