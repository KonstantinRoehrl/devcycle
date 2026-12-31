#!/usr/bin/env node
// Lists the issues a release closes, as `Closes #n` lines for the release PR body.
//
// GitHub closes an issue only when a closing keyword reaches the default branch. Work lands on dev
// first, so a `Closes #n` in a feature PR closes nothing, and the release PR (main <- dev) is the one
// place the keyword can take effect. `release-pr.yml`, which opens the release PR, therefore collects
// the keywords from the PRs squashed into dev since the previous release and writes them into its
// body, so the issues close when the fix actually ships rather than when it merges to dev.
//
// A PR is found through the merged pull request GitHub associates with each commit on dev, so a squash
// subject that ends in an issue number (#509's did) still reaches the PR that closes it. GitHub also
// associates a PR that is still open when its branch contains the commit; unmerged PRs are ignored,
// because their fix is not on dev. A subject's trailing `(#n)` is the fallback when GitHub associates
// no merged PR, and a commit that arrived through a release PR (base main) counts for nothing.
//
// The walk runs dev's log from the tip down to the previous release's
// `chore(release): prepare vX.Y.Z` line — the only trustworthy lower bound, because no ref-range on
// dev separates released work from unreleased (see CONTRIBUTING.md § Releasing).
// `Refs #n` is not a closing keyword, so a partial fix keeps its issue open.
//
//   --version <X.Y.Z>   the release being prepared; its own prepare commit is not the lower bound
//   --repo <owner/name> the repository whose PRs to read; defaults to $GITHUB_REPOSITORY
import { execFileSync } from "node:child_process";
import platform from "../workflows/lib/platform.js";
import { parseFlags } from "./cli-flags.mjs";
import { isMain } from "./is-main.mjs";
import { gitOutput } from "../src/core/git.mjs";

/** What the subject of a release's prep commit starts with; the version follows. */
export const PREPARE_SUBJECT = "chore(release): prepare v";
// The optional `(#n)` is what GitHub appends when the prep PR is squash-merged.
const PREPARED_VERSION = /^(\S+)(?: \(#\d+\))?$/;
const SQUASHED_PR = /\(#(\d+)\)\s*$/;
// GitHub's own keyword list. The colon is optional; a cross-repo `owner/repo#n` is not matched,
// because this repository's release can only close this repository's issues.
const CLOSING_KEYWORD = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#(\d+)\b/gi;

/** Dev's `--format="%H %s"` log as entries, newest first. */
export function commitEntries(logText) {
  return logText
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const space = line.indexOf(" ");
      return space === -1 ? { sha: line, subject: "" } : { sha: line.slice(0, space), subject: line.slice(space + 1) };
    });
}

/** The commits squashed into dev since the previous release, newest first. The walk stops at the
 *  first prepare line for a version other than `version`; this release's own prepare line stays. */
export function unreleasedCommits(entries, version) {
  const window = [];
  for (const entry of entries) {
    const prepared = entry.subject.startsWith(PREPARE_SUBJECT)
      ? entry.subject.slice(PREPARE_SUBJECT.length).match(PREPARED_VERSION)?.[1]
      : undefined;
    if (prepared !== undefined && prepared !== version) break;
    window.push(entry);
  }
  return window;
}

/** PR numbers squashed into dev since the previous release, newest first, read off the subjects alone. */
export function pullNumbersSince(subjects, version) {
  const entries = subjects.map((subject) => ({ sha: "", subject }));
  return unreleasedCommits(entries, version).flatMap(({ subject }) => {
    const number = subject.match(SQUASHED_PR)?.[1];
    return number ? [Number(number)] : [];
  });
}

/** The PRs a commit reached dev through. `associated` is the merged PRs GitHub reports for the
 *  commit; none based on dev means the commit travelled in a release PR, which carries no list of
 *  its own. With no association at all the subject's trailing `(#n)` is the only pointer left. */
export function pullsOfCommit(associated, subject) {
  if (associated.length > 0) {
    const numbers = associated.filter((pull) => pull.base === "dev").map((pull) => pull.number);
    return numbers.length > 0 ? { numbers, via: "associated" } : { numbers: [], via: "release-pr" };
  }
  const number = subject.match(SQUASHED_PR)?.[1];
  return number ? { numbers: [Number(number)], via: "subject" } : { numbers: [], via: "none" };
}

/** `gh api` for a path, the parsed JSON; null when stderr matches `notFound`, a throw naming `what`
 *  for any other failure. */
function ghApi(path, what, notFound) {
  let stdout;
  try {
    const spec = platform.spawnSpec("gh", ["api", path]);
    stdout = execFileSync(spec.file, spec.args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
      ...spec.options,
      windowsHide: true,
    });
  } catch (error) {
    const stderr = String(error.stderr ?? "");
    if (notFound.test(stderr)) return null;
    throw new Error(`could not read ${what}: ${stderr.trim() || error.message}`);
  }
  return JSON.parse(stdout);
}

/** The merged pull requests GitHub associates with a commit, as `{ number, base }`. Unmerged ones
 *  are dropped here, not later: `pullsOfCommit` reads a non-empty list with no dev PR as a commit
 *  that travelled in a release PR. */
export function associatedPulls(repo, sha) {
  const pulls = ghApi(`repos/${repo}/commits/${sha}/pulls`, `the pull requests of ${sha.slice(0, 7)}`, /HTTP (?:404|422)/);
  return (pulls ?? []).filter((pull) => pull.merged_at).map((pull) => ({ number: pull.number, base: pull.base.ref }));
}

/** The unreleased PRs, each once, in commit order, and the commits no PR could be found for.
 *  A commit inside a release PR is in neither. */
export function collectPulls(repo, entries, associatedFor = associatedPulls) {
  const pulls = [];
  const noPull = [];
  const seen = new Set();
  for (const { sha, subject } of entries) {
    const { numbers, via } = pullsOfCommit(associatedFor(repo, sha), subject);
    if (via === "none") noPull.push({ sha, subject });
    for (const number of numbers) {
      if (seen.has(number)) continue;
      seen.add(number);
      pulls.push({ number, sha, subject, via });
    }
  }
  return { pulls, noPull };
}

/** A PR's title, body and base branch, or null when GitHub has no such PR: a squash subject's `(#n)`
 *  can be an issue number — the release's own squash cites one — and the pulls endpoint answers 404. */
export function readPull(repo, number) {
  const pull = ghApi(`repos/${repo}/pulls/${number}`, `PR #${number}`, /HTTP 404|Not Found/);
  return pull && { title: pull.title, body: pull.body ?? "", base: pull.base.ref };
}

/** A body's prose: fenced blocks and inline code spans removed, so text that explains a keyword
 *  (`Closes #n`) cannot be read as one. */
export function proseOf(body) {
  return (body ?? "").replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
}

/** Issue numbers a PR body closes. */
export function closingIssues(body) {
  return [...proseOf(body).matchAll(CLOSING_KEYWORD)].map((m) => Number(m[1]));
}

/** The release PR body lines, ascending and deduplicated. */
export function closesLines(issueNumbers) {
  return [...new Set(issueNumbers)].sort((a, b) => a - b).map((n) => `Closes #${n}`);
}

const FLAGS = { "--version": "value", "--repo": "value" };

function main() {
  const { flags } = parseFlags(process.argv.slice(2), FLAGS, { requireValues: "nonEmpty" });
  const version = flags["--version"];
  if (!version) throw new Error("--version requires the release version");
  const repo = flags["--repo"] ?? process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error("--repo is required when GITHUB_REPOSITORY is unset");

  const log = gitOutput(["log", "--format=%H %s", "HEAD"], { maxBuffer: 64 * 1024 * 1024 });
  const { pulls } = collectPulls(repo, unreleasedCommits(commitEntries(log), version));
  const issues = [];
  for (const pull of pulls) {
    const read = readPull(repo, pull.number);
    if (read === null) {
      console.error(`release-closing-refs: no pull request #${pull.number} for "${pull.subject}"`);
      continue;
    }
    issues.push(...closingIssues(read.body));
  }
  const lines = closesLines(issues);
  if (lines.length) console.log(lines.join("\n"));
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    main();
  } catch (error) {
    console.error(`release-closing-refs: ${error.message}`);
    process.exit(1);
  }
}
