#!/usr/bin/env node
// Read-only PR-review intake for the reconcile flow. This is the DETERMINISTIC data plane: fetch a
// pull request's review comments (inline, review summaries, PR-level) READ-ONLY, drop threads
// GitHub already marks resolved before anything downstream sees them, redact untrusted third-party
// body text, dedupe against prior intake runs, and emit a normalized envelope. It NEVER mutates PR
// state: no thread-resolving, merging, closing, editing, or comment-writing subcommand appears
// anywhere here, by design, and pr-review-intake.test.mjs greps the source for exactly that. gh is
// wrapped like issue-intake.mjs's defaultGhRunner: short timeout, and a failed read degrades to
// { available: false, reason } rather than failing the run. Redaction runs
// scripts/redaction-check.mjs (--auto-redact --dir); unlike a gh read, its failure fails the run.
import { execFileSync } from "node:child_process";
import platform from "../workflows/lib/platform.js";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";
import { join, dirname } from "node:path";
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, rmSync } from "node:fs";
import { parseFlags, requireValue } from "./cli-flags.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

// A tiny deterministic string hash (Bernstein djb2), base-36, so the dedup key is stable across
// runs without pulling in a crypto dependency. Unsigned via >>>0 so the result never carries a sign.
export function djb2(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

// The canonical body form the dedup hash keys on: CRLF collapsed to LF, trimmed, and every internal
// whitespace run (spaces, tabs, newlines) collapsed to a single space, so the same comment reworded
// only by whitespace hashes identically.
export function normalizeBody(body) {
  return String(body ?? "")
    .replace(/\r\n/g, "\n")
    .trim()
    .replace(/\s+/g, " ");
}

export function commentKey({ path, line, body } = {}) {
  return `${path ?? ""}:${line ?? ""}:${djb2(normalizeBody(body))}`;
}

// Maps the three raw gh shapes onto the uniform Comment shape and drops any thread GitHub reports
// resolved. Resolution is per-THREAD, not per-review, and GitHub only exposes it over GraphQL; the
// runner correlates it back to REST ids via each resolved thread's comments' databaseId. So despite
// the pinned param name, `resolvedThreadIds` holds the REST inline-comment ids (== databaseId) of
// comments in resolved threads — an inline comment is dropped when its own id is in that set. (The
// old pull_request_review_id heuristic was wrong: a review can span both resolved and open threads.)
export function normalizeComments({ inline = [], reviews = [], prLevel = [], resolvedThreadIds = [], threadByComment = {} } = {}) {
  const resolved = new Set(resolvedThreadIds);
  const isResolved = (...ids) => ids.some((x) => x != null && resolved.has(x));
  const out = [];

  for (const c of inline) {
    if (isResolved(c.id)) continue;
    out.push({
      id: c.id ?? null,
      kind: "inline",
      author: c.user?.login ?? null,
      body: c.body ?? null,
      path: c.path ?? null,
      line: c.line ?? null,
      diff_hunk: c.diff_hunk ?? null,
      in_reply_to: c.in_reply_to_id ?? null,
      resolved: false,
      thread_id: threadByComment[c.id] ?? null,
    });
  }

  for (const r of reviews) {
    if (isResolved(r.id)) continue;
    out.push({
      id: r.id ?? null,
      kind: "review-summary",
      author: r.user?.login ?? null,
      body: r.body ?? null,
      path: null,
      line: null,
      diff_hunk: null,
      in_reply_to: null,
      resolved: false,
      thread_id: null,
    });
  }

  for (const p of prLevel) {
    if (isResolved(p.id)) continue;
    out.push({
      id: p.id ?? null,
      kind: "pr-level",
      author: p.user?.login ?? null,
      body: p.body ?? null,
      path: null,
      line: null,
      diff_hunk: null,
      in_reply_to: null,
      resolved: false,
      thread_id: null,
    });
  }

  return out;
}

// Pasted free text: one pr-level Comment per blank-line-delimited paragraph, authored "(pasted)".
export function wrapPaste(text) {
  return String(text ?? "")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .map((body) => ({
      id: null,
      kind: "pr-level",
      author: "(pasted)",
      body,
      path: null,
      line: null,
      diff_hunk: null,
      in_reply_to: null,
      resolved: false,
      thread_id: null,
    }));
}

export function dedupeAgainst(comments, priorKeys) {
  const kept = [];
  const dropped = [];
  for (const c of comments) {
    if (priorKeys.has(commentKey(c))) dropped.push(c);
    else kept.push(c);
  }
  return { kept, dropped };
}

// Pure: takes already-read envelope JSON strings (not a directory) so it is unit-testable without
// touching disk. Collects the commentKey of every comment across every prior envelope.
export function priorKeysFrom(dirEntries) {
  const keys = new Set();
  for (const entry of dirEntries ?? []) {
    let env;
    try { env = JSON.parse(entry); } catch { continue; }
    const comments = Array.isArray(env?.comments) ? env.comments : [];
    for (const c of comments) keys.add(commentKey(c));
  }
  return keys;
}

// The default launcher resolves `gh` through the layer; an injected `exec` still receives `("gh", args, …)`.
export const execViaLayer = (cmd, args, options) => {
  const spec = platform.spawnSpec(cmd, args);
  return execFileSync(spec.file, spec.args, { ...options, ...spec.options, windowsHide: true });
};

export const defaultGhRunner = (repo, pr, exec = execViaLayer) => {
  const [owner, name] = String(repo ?? "").split("/");
  // No inner catch: a failed read (gh missing / unauthenticated / rate-limited / offline) must THROW
  // so intake degrades to { available:false, reason }. Swallowing it to null/[] would fabricate a
  // truthy empty result indistinguishable from "the PR genuinely has no comments" — the fail-open
  // QC7's `available` flag exists to prevent. This mirrors issue-intake.mjs, which likewise lets its
  // runner's throw propagate and degrades at the intake level rather than inside the runner.
  const api = (args) =>
    JSON.parse(exec("gh", args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }) || "null");
  const asArray = (v) => (Array.isArray(v) ? v : []);
  const inline = asArray(api(["api", `repos/${repo}/pulls/${pr}/comments`, "--paginate"]));
  const reviews = asArray(api(["api", `repos/${repo}/pulls/${pr}/reviews`, "--paginate"]));
  const prLevel = asArray(api(["api", `repos/${repo}/issues/${pr}/comments`, "--paginate"]));
  // The thread's own GraphQL node id (PRRT_…) is a disjoint id space from the REST comment ids, so
  // fetch each thread's comments' databaseId — those numeric ids DO match the REST inline comment
  // `id`, and are what normalizeComments drops on. Both first:100 caps are unpaginated: a PR with
  // >100 review threads, or a resolved thread with >100 comments, leaves the overflow un-dropped —
  // it surfaces resolved noise rather than dropping live feedback, so the failure direction is safe.
  const threadQuery =
    "query($owner:String!,$name:String!,$pr:Int!){repository(owner:$owner,name:$name){" +
    "pullRequest(number:$pr){reviewThreads(first:100){nodes{id isResolved comments(first:100){nodes{databaseId}}}}}}}";
  const threads = api([
    "api", "graphql",
    "-f", `query=${threadQuery}`,
    "-F", `owner=${owner}`,
    "-F", `name=${name}`,
    "-F", `pr=${pr}`,
  ]);
  let resolvedThreadIds = [];
  try {
    const root = threads?.data?.repository ?? threads?.repository;
    const nodes = root?.pullRequest?.reviewThreads?.nodes ?? [];
    resolvedThreadIds = nodes
      .filter((n) => n?.isResolved)
      .flatMap((n) => (n?.comments?.nodes ?? []).map((c) => c?.databaseId).filter((id) => id != null));
  } catch {
    resolvedThreadIds = [];
  }
  let threadByComment = {};
  try {
    const root = threads?.data?.repository ?? threads?.repository;
    const nodes = root?.pullRequest?.reviewThreads?.nodes ?? [];
    for (const n of nodes) {
      if (!n?.id) continue;
      for (const c of n?.comments?.nodes ?? []) {
        if (c?.databaseId != null) threadByComment[c.databaseId] = n.id;
      }
    }
  } catch {
    threadByComment = {};
  }
  return { inline, reviews, prLevel, resolvedThreadIds, threadByComment };
};

export const defaultRedactRunner = (dir) =>
  execFileSync("node", [join(SCRIPT_DIR, "redaction-check.mjs"), "--auto-redact", "--dir", dir], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

const commentLabel = (c, i) => {
  if (c.id == null) return `pasted comment ${i + 1}`;
  if (!c.path) return `comment ${c.id}`;
  return `comment ${c.id} (${c.line ? `${c.path}:${c.line}` : c.path})`;
};

// Removes this run's raw copies and builds the error that stops the intake.
function redactionFailure(err, comments, files) {
  const left = files.filter((file) => {
    try {
      rmSync(file, { force: true });
      return false;
    } catch {
      // Must not replace the redaction reason: a copy still there is named in the message instead.
      return existsSync(file);
    }
  });
  const reason = (String(err.stderr ?? "").trim() || err.message).replace(
    /comment-(\d+)\.md/g,
    (name, i) => (comments[i] ? commentLabel(comments[i], Number(i)) : name),
  );
  const manual = left.map((file) => `; delete ${file} yourself, it may hold raw comment text`).join("");
  return new Error(`redaction failed, so no comment was stored: ${reason}${manual}`);
}

// A comment body is untrusted external text, so redaction is a gate: each body is written to its own
// scratch file, the runner rewrites in place, and any failure stops the intake.
function redactComments(comments, scratchDir, redactRunner) {
  if (!comments.length) return comments;
  const files = scratchDir ? comments.map((_, i) => join(scratchDir, `comment-${i}.md`)) : [];
  try {
    if (!scratchDir) throw new Error("no scratch directory");
    mkdirSync(scratchDir, { recursive: true });
    comments.forEach((c, i) => writeFileSync(files[i], String(c.body ?? "")));
    redactRunner(scratchDir);
    comments.forEach((c, i) => { c.body = readFileSync(files[i], "utf8"); });
  } catch (err) {
    throw redactionFailure(err, comments, files);
  }
  return comments;
}

function degraded(repo, pr, mode, err) {
  return {
    available: false,
    target: repo,
    pr,
    mode,
    comments: [],
    counts: { fetched: 0, resolvedDropped: 0, deduped: 0, kept: 0 },
    reason: String(err?.message ?? err),
  };
}

export function intake({
  repo,
  pr,
  mode = "gh",
  pasteText = "",
  scratchDir,
  priorEnvelopes = [],
  ghRunner = defaultGhRunner,
  redactRunner = defaultRedactRunner,
} = {}) {
  const priorKeys = priorKeysFrom(priorEnvelopes);

  if (mode === "paste") {
    let comments = wrapPaste(pasteText);
    const fetched = comments.length;
    comments = redactComments(comments, scratchDir, redactRunner);
    const { kept, dropped } = dedupeAgainst(comments, priorKeys);
    return {
      available: true,
      target: repo,
      pr,
      mode,
      comments: kept,
      counts: { fetched, resolvedDropped: 0, deduped: dropped.length, kept: kept.length },
    };
  }

  let raw;
  try {
    raw = ghRunner(repo, pr);
  } catch (err) {
    return degraded(repo, pr, mode, err);
  }
  if (!raw) return degraded(repo, pr, mode, new Error("no data returned from gh"));

  const inline = raw.inline ?? [];
  const reviews = raw.reviews ?? [];
  const prLevel = raw.prLevel ?? [];
  const resolvedThreadIds = raw.resolvedThreadIds ?? [];
  const threadByComment = raw.threadByComment ?? {};
  const fetched = inline.length + reviews.length + prLevel.length;

  let comments = normalizeComments({ inline, reviews, prLevel, resolvedThreadIds, threadByComment });
  const resolvedDropped = fetched - comments.length;

  comments = redactComments(comments, scratchDir, redactRunner);

  const { kept, dropped } = dedupeAgainst(comments, priorKeys);

  return {
    available: true,
    target: repo,
    pr,
    mode,
    comments: kept,
    counts: { fetched, resolvedDropped, deduped: dropped.length, kept: kept.length },
  };
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    const { flags } = parseFlags(process.argv.slice(2), {
      "--repo": "value",
      "--pr": "value",
      "--from-paste": "none",
      "--paste-file": "value",
      "--run": "value",
      "--scratch": "value",
      "--prior": "value",
    });

    const run = requireValue(flags, "--run", "a run id");
    if (run === undefined) throw new Error("--run requires a run id");

    const fromPaste = "--from-paste" in flags;
    const mode = fromPaste ? "paste" : "gh";

    const repo = requireValue(flags, "--repo");
    if (mode === "gh" && repo === undefined) throw new Error("--repo requires an owner/name argument in gh mode");

    const prRaw = requireValue(flags, "--pr", "a number");
    const pr = prRaw === undefined ? undefined : Number(prRaw);

    let pasteText = "";
    if (fromPaste) {
      const pasteFile = requireValue(flags, "--paste-file");
      if (pasteFile) pasteText = readFileSync(pasteFile, "utf8");
    }

    const scratchDir = requireValue(flags, "--scratch") ?? join(".devcycle", "review-intake", run, "scratch");
    const priorDir = requireValue(flags, "--prior") ?? join(".devcycle", "review-intake");

    // priorKeysFrom is pure over already-read contents, so the disk read stays here in the CLI.
    let priorEnvelopes = [];
    try {
      if (existsSync(priorDir)) {
        priorEnvelopes = readdirSync(priorDir)
          .filter((f) => f.endsWith(".json"))
          .map((f) => { try { return readFileSync(join(priorDir, f), "utf8"); } catch { return null; } })
          .filter((s) => s != null);
      }
    } catch {
      priorEnvelopes = [];
    }

    const env = intake({ repo, pr, mode, pasteText, scratchDir, priorEnvelopes });

    const out = join(".devcycle", "review-intake", `${run}.json`);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(env, null, 2) + "\n");
    // Read discipline: print only the path; the coordinator hands the path onward, never contents.
    console.log(out);
  } catch (e) {
    console.error(`pr-review-intake: ${e.message}`);
    process.exit(1);
  }
}
