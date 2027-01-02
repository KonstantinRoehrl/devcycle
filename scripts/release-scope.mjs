#!/usr/bin/env node
// A read-only view of what the next release carries: the unreleased PRs on dev, the issues each one
// closes or only refs, the commits no PR could be found for, a changelog line per PR, and — with
// `--release-pr` — whether the release PR's `Closes #n` list matches the issues those PRs close.
// It exits 1 when the release PR's body forgot an issue, so run it before merging the release PR.
//
// PR discovery, the unreleased-range walk and closing-keyword parsing are owned by
// release-closing-refs.mjs; this script imports them and copies none of their patterns.
//
//   --version <X.Y.Z>    the release being prepared (no `v` prefix); its own prepare commit is not the lower bound.
//                        Required with --release-pr: without it the window would stop at the release's own prepare line
//   --ref <rev>          the revision whose log is walked; defaults to origin/dev. The script does not fetch, so
//                        fetch dev first
//   --repo <owner/name>  the repository whose PRs to read; defaults to $GITHUB_REPOSITORY, then to `gh repo view`
//   --release-pr <n>     also diff this release PR's closing list against the PRs' own
import { execFileSync } from "node:child_process";
import platform from "../workflows/lib/platform.js";
import { parseFlags } from "./cli-flags.mjs";
import { isMain } from "./is-main.mjs";
import { closingIssues, collectPulls, commitEntries, proseOf, readPull, unreleasedCommits } from "./release-closing-refs.mjs";
import { gitOutput } from "../src/core/git.mjs";
import { SEMVER_RE } from "../src/core/pure/versions.mjs";

// One keyword and the numbers listed behind it: `Refs #2, #3 and #4`.
const REFS_KEYWORD = /\brefs?:?\s+(#\d+\b(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+)#\d+\b)*)/gi;
const DEFAULT_REF = "origin/dev";
const GIT_LOG_BUFFER = 64 * 1024 * 1024;

const ascending = (numbers) => [...new Set(numbers)].sort((a, b) => a - b);
const issueList = (numbers) => numbers.map((n) => `#${n}`).join(", ");

/** Issue numbers a PR body names with `Refs #n`, ascending and deduplicated. */
export function refIssues(body) {
  return ascending([...proseOf(body).matchAll(REFS_KEYWORD)].flatMap((m) => [...m[1].matchAll(/\d+/g)].map(Number)));
}

/** `missing`: issues the PRs close that the release body does not; `extra`: the reverse. */
export function closingDiff(releaseBody, wanted) {
  const listed = new Set(closingIssues(releaseBody));
  const wantedSet = new Set(wanted);
  return {
    missing: ascending(wanted.filter((n) => !listed.has(n))),
    extra: ascending([...listed].filter((n) => !wantedSet.has(n))),
  };
}

/** The report text; an empty block is omitted. A row without a `title` is a PR the API could not find. */
export function renderScope({ scope, noPull, diff }) {
  const lines = [`unreleased: ${scope.length} PR(s)`];
  for (const { number, title, closes, refs } of scope) {
    lines.push(`#${number} ${title ?? "(no pull request found)"}`);
    if (closes.length) lines.push(`  closes: ${issueList(closes)}`);
    if (refs.length) lines.push(`  refs: ${issueList(refs)}`);
  }
  if (noPull.length) {
    lines.push("no PR:");
    for (const { sha, subject } of noPull) lines.push(`  ${sha.slice(0, 7)} ${subject}`);
  }
  const listed = scope.filter(({ title }) => title !== undefined);
  if (listed.length) {
    lines.push("changelog:");
    for (const { number, title } of listed) lines.push(`- ${title} (#${number})`);
  }
  if (diff) {
    const prefix = `release PR #${diff.number}:`;
    if (diff.missing.length) lines.push(`${prefix} missing: ${issueList(diff.missing)}`);
    if (diff.extra.length) lines.push(`${prefix} extra: ${issueList(diff.extra)}`);
    if (!diff.missing.length && !diff.extra.length) lines.push(`${prefix} closing list matches`);
  }
  return `${lines.join("\n")}\n`;
}

const FLAGS = { "--version": "value", "--repo": "value", "--release-pr": "value", "--ref": "value" };

function checkVersion({ "--version": version, "--release-pr": releasePr }) {
  if (version === undefined) {
    if (releasePr !== undefined) throw new Error("--release-pr needs --version <X.Y.Z>");
    return;
  }
  if (!SEMVER_RE.test(version)) throw new Error(`--version "${version}" must look like X.Y.Z, without a v prefix`);
}

function ghRepoView() {
  const spec = platform.spawnSpec("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
  return execFileSync(spec.file, spec.args, { encoding: "utf8", ...spec.options, windowsHide: true }).trim();
}

function resolveRepo(flagValue) {
  const repo = flagValue ?? process.env.GITHUB_REPOSITORY ?? ghRepoView();
  if (!repo) throw new Error("could not determine the repository; pass --repo");
  return repo;
}

function main() {
  const { flags } = parseFlags(process.argv.slice(2), FLAGS, { requireValues: "nonEmpty" });
  checkVersion(flags);
  const repo = resolveRepo(flags["--repo"]);
  const log = gitOutput(["log", "--format=%H %s", flags["--ref"] ?? DEFAULT_REF], { maxBuffer: GIT_LOG_BUFFER });
  const { pulls, noPull } = collectPulls(repo, unreleasedCommits(commitEntries(log), flags["--version"]));

  const scope = pulls.map(({ number }) => {
    const read = readPull(repo, number);
    if (read === null) return { number, closes: [], refs: [] };
    return { number, title: read.title, closes: ascending(closingIssues(read.body)), refs: refIssues(read.body) };
  });

  let diff;
  const releasePr = flags["--release-pr"];
  if (releasePr !== undefined) {
    const number = Number(releasePr);
    const release = readPull(repo, number);
    if (release === null) throw new Error(`release PR #${number} not found`);
    diff = { number, ...closingDiff(release.body, scope.flatMap(({ closes }) => closes)) };
  }

  process.stdout.write(renderScope({ scope, noPull, diff }));
  if (diff?.missing.length) process.exitCode = 1;
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    main();
  } catch (error) {
    console.error(`release-scope: ${error.message}`);
    process.exit(1);
  }
}
