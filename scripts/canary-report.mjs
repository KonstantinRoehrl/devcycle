#!/usr/bin/env node
// The canary's verdict, and the bump PR it opens when a Claude Code release breaks devcycle, or passes while
// dev still tests an older version. Which step failed does not say why: a flaky mod test or a broken
// superpowers release fails there too. So a failure on latest is re-run on the pin, and only a failure the
// pin does not share is called a Claude Code break.
// The canary runs from main, so it tests main's code, but its PR goes to dev, where the fix lands. It
// therefore bumps dev's pin, read from the fetched dev branch, and not the pin of the main it tested.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import platform from "../workflows/lib/platform.js";
import { dirname, join } from "node:path";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { isMain } from "./is-main.mjs";
import { SEMVER_RE, cmpSemver } from "../src/core/pure/versions.mjs";
import { OWNER_FILE, PACKAGE, bumpCurrent, parseVersions } from "./claude-code-versions.mjs";
import { gitOutput } from "../src/core/git.mjs";

const LABEL = "canary";
const BASE = "dev";
const CANARY_BRANCH = "canary/claude-code-";
const SUSPECT_STEPS = { validate_marketplace: "the marketplace validator", validate_manifest: "the manifest validator", hooks_tests: "the hooks module's tests", driver_flags: "the unattended driver's command-line flags", plugin_install: "the real plugin install", load_check: "the installed plugin's load" };
const INFRASTRUCTURE_STEPS = ["install", "marketplace_add"];

// A fetch can fail without Claude Code being at fault. The pin's marketplace outage and an install that
// failed on latest but passes once tried again there both read as infrastructure, never as a break.
export function computeVerdict(steps) {
  const failed = (name) => steps[name]?.outcome === "failure";
  if (INFRASTRUCTURE_STEPS.some(failed)) return { verdict: "infrastructure", step: null };
  const suspects = Object.keys(SUSPECT_STEPS).filter(failed);
  if (!suspects.length) return { verdict: "pass", step: null };
  const pin = steps.pin?.outputs ?? {};
  if (pin.install !== "success" || pin.marketplace_add === "failure") return { verdict: "infrastructure", step: null };
  const confirmed = (name) => name !== "plugin_install" || failed("plugin_install_confirm");
  const breaks = suspects.filter((name) => pin[name] === "success" && confirmed(name));
  if (breaks.length) return { verdict: "break", step: breaks[0] };
  const blamable = suspects.filter((name) => pin[name] !== "success");
  return blamable.length ? { verdict: "repo-side", step: blamable[0] } : { verdict: "infrastructure", step: null };
}

export const bumpSubject = (from, to) => `ci(deps): bump ${PACKAGE} from ${from} to ${to}`;
const OWN_COMMIT_PREFIX = `ci(deps): bump ${PACKAGE} from `;

const atOrPast = (to, version) => to !== null && cmpSemver(to, version) >= 0;

// A Canary PR with a commit besides its own bump (ownOnly false) is one someone pushed a fix to, so it is never closed.
export function decideAction({ verdict, version, step, devPin, prs }) {
  const owned = prs.filter((candidate) => candidate.ownOnly);
  if (verdict === "pass") {
    // Nothing is known about an unreadable version, so a PR is not "no longer needed" either.
    if (!SEMVER_RE.test(version) || !devPin) return { kind: "none", target: null, close: [] };
    if (cmpSemver(devPin, version) >= 0) return { kind: "none", target: null, close: owned.map((candidate) => candidate.number) };
    const bump = prs.find((candidate) => atOrPast(candidate.to, version)) ?? null;
    const close = owned.filter((candidate) => candidate !== bump).map((candidate) => candidate.number);
    return { kind: bump ? "none" : "open", target: bump?.number ?? null, close };
  }
  if (verdict !== "break" || !SEMVER_RE.test(version)) return { kind: "none", target: null, close: [] };
  if (devPin && cmpSemver(devPin, version) >= 0) return { kind: "dev-ahead", target: null, close: [] };
  const target = prs.find((candidate) => atOrPast(candidate.to, version)) ?? prs.find((candidate) => !candidate.ownOnly) ?? null;
  const close = owned.filter((candidate) => candidate !== target).map((candidate) => candidate.number);
  if (!target) return { kind: "open", target: null, close };
  const seen = target.marker?.version === version && target.marker?.step === step;
  return { kind: seen ? "none" : "comment", target: target.number, close };
}

const marker = (version, step) => `<!-- canary version=${version} step=${step} -->`;

function readMarker(item) {
  const texts = [item.body ?? "", ...(item.comments ?? []).map((comment) => comment.body ?? "")];
  const found = texts.flatMap((text) => [...text.matchAll(/<!-- canary version=(\S+) step=(\S+) -->/g)]).at(-1);
  return found ? { version: found[1], step: found[2] } : null;
}

// The version a PR bumps to comes from the owner file at its head, not from its title.
function versionAtHead(gh, repo, head) {
  try {
    const text = gh(["api", "-H", "Accept: application/vnd.github.raw", `repos/${repo ?? "{owner}/{repo}"}/contents/${OWNER_FILE}?ref=${encodeURIComponent(head)}`]);
    return parseVersions(text, `${OWNER_FILE} at ${head}`).current;
  } catch {
    return null;
  }
}

// One list query that also asks for every PR's comments and commits multiplies out past GitHub's GraphQL node limit
// once enough PRs are open, so the list names only the PRs and each bump PR is read on its own.
function listBumpPrs(gh, repo) {
  const listed = JSON.parse(gh(["pr", "list", "--base", BASE, "--state", "open", "--limit", "100", "--json", "number,headRefName"]) || "[]");
  return listed.flatMap((entry) => {
    if (!entry.headRefName.startsWith(CANARY_BRANCH)) return [];
    const item = JSON.parse(gh(["pr", "view", String(entry.number), "--json", "body,comments,commits"]));
    const ownOnly = item.commits.length === 1 && item.commits[0].messageHeadline.startsWith(OWN_COMMIT_PREFIX);
    const to = versionAtHead(gh, repo, entry.headRefName);
    return [{ number: entry.number, kind: "canary", to, ownOnly, marker: readMarker(item) }];
  });
}

// A branch left behind with no open PR (closed in the UI, a failed `gh pr create`, a cancelled run) is reused as it
// is, never overwritten: it may hold someone's fix, and a plain push onto it would be rejected every day.
function branchOnRemote(git, branch) {
  try {
    git(["ls-remote", "--exit-code", "--heads", "origin", `refs/heads/${branch}`]);
    return true;
  } catch (error) {
    if (error.status === 2) return false; // --exit-code's "no matching ref"
    throw error;
  }
}

// A PR on the branch that was closed and never merged means a person declined this version.
function declinedOnBranch(gh, branch) {
  const closed = JSON.parse(gh(["pr", "list", "--base", BASE, "--head", branch, "--state", "closed", "--limit", "100", "--json", "number,mergedAt"]) || "[]");
  return closed.some((entry) => !entry.mergedAt);
}

// Returns false, having changed nothing, when the version's PR was closed without merging.
function openBumpPr({ version, step, text, purpose, devPin, devText, gh, git, root }) {
  const branch = `${CANARY_BRANCH}${version}`;
  const subject = bumpSubject(devPin, version);
  const reused = branchOnRemote(git, branch);
  if (reused && declinedOnBranch(gh, branch)) return false;
  if (!reused) {
    git(["checkout", "-B", branch, `origin/${BASE}`]);
    const path = join(root, OWNER_FILE);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bumpCurrent(devText, version));
    git(["add", OWNER_FILE]);
    git(["-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com", "commit", "-m", subject]);
    git(["push", "origin", `HEAD:refs/heads/${branch}`]);
  }
  try {
    gh(["label", "create", LABEL, "--force", "--color", "D93F0B", "--description", "Opened by the daily Claude Code canary to move CI's Claude Code version"]);
  } catch {
    // The label usually exists already, and the job's token may not be allowed to create one.
  }
  const body = [
    text,
    `This PR moves CI's Claude Code version from ${devPin} to ${version}, ${purpose}.`,
    "Canary dispatched validate.yml on this branch, because a PR opened by a workflow does not start its own checks. If no checks show on this PR, the run linked above is the evidence.",
    "Canary replaces this PR with a newer bump once a later Claude Code release passes, unless someone has pushed a commit to it.",
    "No issue",
    marker(version, step),
  ].join("\n\n");
  gh(["pr", "create", "--base", BASE, "--head", branch, "--title", subject, "--label", LABEL, "--body", body]);
  gh(["workflow", "run", "validate.yml", "--ref", branch]);
  return true;
}

export function report({ verdict, version, step, runUrl, gh, git, root = ".", token, repo }) {
  const isBreak = verdict === "break" && SEMVER_RE.test(version);
  if (verdict !== "pass" && !isBreak) return { kind: "none", target: null, close: [], devPin: null };
  const prs = listBumpPrs(gh, repo);
  // The checkout's persist-credentials: false dropped the push credential, so it is set again for the push.
  git(["remote", "set-url", "origin", `https://x-access-token:${token}@github.com/${repo}.git`]);
  git(["fetch", "--no-tags", "--depth=1", "origin", `+refs/heads/${BASE}:refs/remotes/origin/${BASE}`]);
  const devText = git(["show", `origin/${BASE}:${OWNER_FILE}`]);
  const devPin = parseVersions(devText, `${OWNER_FILE} on ${BASE}`).current;
  const action = decideAction({ verdict, version, step, devPin, prs });
  const text = isBreak
    ? `Claude Code ${version} fails ${SUSPECT_STEPS[step] ?? step}, and the pinned version passes the same check.\n\nRun: ${runUrl}`
    : `Claude Code ${version} passes every canary check, and CI on dev still tests ${devPin}.\n\nRun: ${runUrl}`;
  const closeText = isBreak
    ? `Claude Code ${version} is the newer break, so this older bump is closed.\n\nRun: ${runUrl}`
    : `Claude Code ${version} passes the canary, so this older bump is no longer needed.\n\nRun: ${runUrl}`;
  for (const number of action.close) gh(["pr", "close", String(number), "--delete-branch", "--comment", closeText]);
  if (action.kind === "comment") gh(["pr", "comment", String(action.target), "--body", `${text}\n\n${marker(version, step)}`]);
  if (action.kind === "open") {
    const purpose = isBreak ? "so the fix for the break lands here" : "so CI tests the release users install";
    const opened = openBumpPr({ version, step: isBreak ? step : "pass", text, purpose, devPin, devText, gh, git, root });
    if (!opened) return { ...action, kind: "declined", devPin };
  }
  return { ...action, devPin };
}

function main([command, ...rest]) {
  if (command === "verdict") {
    const { verdict, step } = computeVerdict(JSON.parse(process.env.STEPS));
    appendFileSync(process.env.GITHUB_OUTPUT, `verdict=${verdict}\nstep=${step ?? ""}\n`);
    return console.log(`verdict: ${verdict}${step ? ` (${step})` : ""}`);
  }
  if (command === "report") {
    const { flags } = parseFlags(rest, { "--verdict": "value", "--version": "value", "--step": "value", "--run-url": "value" });
    const gh = (args) => {
      const spec = platform.spawnSpec("gh", args);
      return execFileSync(spec.file, spec.args, { encoding: "utf8", ...spec.options, windowsHide: true });
    };
    const version = requireValue(flags, "--version");
    const action = report({ verdict: requireValue(flags, "--verdict"), version, step: flags["--step"] ?? "", runUrl: requireValue(flags, "--run-url"), gh, git: gitOutput, token: process.env.GH_TOKEN, repo: process.env.GH_REPO });
    if (action.kind === "dev-ahead" && process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Claude Code ${version} breaks main's code, but dev already tests ${action.devPin}; dev's own check is the evidence.\n`);
    }
    return console.log(`canary action: ${action.kind}`);
  }
  console.error("canary-report: usage: canary-report.mjs verdict | report --verdict <v> --version <v> [--step <s>] --run-url <url>");
  process.exit(2);
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
