// A repo whose pull request #7 (`feat/x` into `dev`) was squash-merged, as the after-merge tests need it:
// a clone that still holds the topic branch, and its origin under a GitHub address git maps to the folder.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { main } from "../../src/merge/after-merge.mjs";
import { DECLARATION } from "../../src/merge/declared-steps.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, makeFakeBin, makeRepo, NO_MANAGED_SETTINGS, NO_SETTINGS_DIR, sh, writeInto } from "./helpers.mjs";

process.env.DEVCYCLE_AFTER_MERGE_DIR = makeTempDir("after-merge-store-");
Object.assign(process.env, NO_MANAGED_SETTINGS, { CLAUDE_CONFIG_DIR: NO_SETTINGS_DIR });

export const git = (dir, ...args) => sh("git", ["-C", dir, ...args], { stdio: ["ignore", "pipe", "pipe"] }).trim();
export const call = (cwd, ...args) => main(args, cwd).out;
export const declare = (dir, steps) => writeInto(dir, DECLARATION, JSON.stringify({ steps }));

// Commits on the origin's dev and fetches it into the clone.
export function onDev({ origin, clone }, write) {
  git(origin, "checkout", "-q", "dev");
  write(origin);
  commitAll(origin, "chore: later work");
  git(origin, "checkout", "-q", "main");
  git(clone, "fetch", "-q");
}

export function cloneOf(origin, name = "clone") {
  const clone = join(realpathSync(makeTempDir("after-merge-")), name);
  sh("git", ["clone", "-q", origin, clone]);
  for (const [key, value] of [["core.autocrlf", "false"], ["user.name", "t"], ["user.email", "t@t.invalid"],
    ["remote.origin.url", "https://github.com/o/r.git"], [`url.${origin}.insteadOf`, "https://github.com/o/r.git"]])
    git(clone, "config", key, value);
  return clone;
}

// Points the clone's origin at another address, which git still reads from the same folder.
export function moveTo({ origin, clone }, url) {
  git(clone, "config", "remote.origin.url", url);
  git(clone, "config", "--add", `url.${origin}.insteadOf`, url);
}

export function mergedFixture({ steps, files = {} } = {}) {
  const origin = realpathSync(makeRepo());
  for (const [rel, text] of Object.entries({ "README.md": "x\n", ...files })) writeInto(origin, rel, text);
  if (steps) declare(origin, steps);
  commitAll(origin, "chore: files");
  git(origin, "branch", "dev");
  const clone = cloneOf(origin);
  git(clone, "checkout", "-q", "--no-track", "-b", "feat/x", "origin/dev");
  writeInto(clone, "a.txt", "a\n");
  commitAll(clone, "feat: a");
  git(clone, "push", "-q", "origin", "feat/x");
  onDev({ origin, clone }, () => git(origin, "merge", "--squash", "-q", "feat/x"));
  return { origin, clone, headOid: git(clone, "rev-parse", "feat/x"), mergeCommit: git(clone, "rev-parse", "origin/dev") };
}

// Every file of the store, so a test can show that a second run changed none.
export const storeText = (clone) => readFileSync(call(clone, "steps", "--base", "dev").record, "utf8");

// A gh that answers from the gh.json beside it, lists its calls, and returns only the fields it was asked for.
const GH = String.raw`const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
appendFileSync(join(__dirname, "calls"), JSON.stringify(args) + "\n");
const file = join(__dirname, "gh.json");
const data = JSON.parse(readFileSync(file, "utf8"));
const flag = (name) => args[args.indexOf(name) + 1];
const asked = (row) => Object.fromEntries(flag("--json").split(",").map((key) => [key, row[key]]));
const print = (value) => { writeFileSync(1, typeof value === "string" ? value : JSON.stringify(value)); process.exit(0); };
const fail = (text) => { writeFileSync(2, text + "\n"); process.exit(1); };
if (data.down) fail("gh: not logged in");
const [area, verb, third] = args;
const call = area + " " + verb;
const ofState = (p) => flag("--state") === "all" || p.state.toLowerCase() === flag("--state");
if (call === "pr view") { const pull = data.pulls.find((p) => p.number === Number(third)); pull ? print(asked(pull)) : fail("no pull request " + third); }
if (call === "pr list") print(data.pulls.filter((p) => ofState(p) && (args.includes("--head") ? p.headRefName === flag("--head") : p.baseRefName === flag("--base"))).map(asked));
if (call === "repo view") print(asked({ defaultBranchRef: { name: "main" } }));
if (call === "issue view") data.issues[third] ? print(asked({ number: Number(third), url: "https://github.com/o/r/issues/" + third, ...data.issues[third] })) : fail("no issue " + third);
if (call === "auth status") (data.signedIn ?? []).includes(flag("--hostname")) ? print("") : fail("You are not logged into any accounts on " + flag("--hostname"));
if (call.startsWith("api ") && args.includes("user")) print("me");
if (area === "api") { const [, issue, since] = /issues\/(\d+)\/comments\?since=(.+)$/.exec(verb); print((data.comments[issue] ?? []).filter((c) => c.updated_at >= since)); }
if (call === "issue comment") {
  if (data.locked?.includes(Number(third))) fail("HTTP 403: issue is locked");
  const at = "2027-01-01T12:00:00Z";
  const comment = { body: readFileSync(flag("--body-file"), "utf8"), created_at: at, updated_at: at, html_url: "https://github.com/o/r/issues/" + third + "#new" };
  data.comments[third] = [...(data.comments[third] ?? []), comment];
  writeFileSync(file, JSON.stringify(data));
  print(comment.html_url);
}
fail("unexpected gh call: " + args.join(" "));
`;

export const pullOf = ({ headOid, mergeCommit }, change = {}) => ({
  number: 7, title: "feat: a", url: "https://github.com/o/r/pull/7", state: "MERGED", mergedAt: "2027-01-01T10:00:00Z",
  mergedBy: { login: "ann" }, mergeCommit: { oid: mergeCommit }, baseRefName: "dev", headRefName: "feat/x", headRefOid: headOid,
  isCrossRepository: false, body: "", closingIssuesReferences: [], commits: [{ oid: headOid }], ...change,
});

export function github(f, data = {}) {
  const bin = makeFakeBin("gh", GH);
  process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
  const file = join(bin, "gh.json");
  writeFileSync(file, JSON.stringify({ pulls: [pullOf(f)], issues: {}, comments: {}, ...data }));
  return {
    set: (change) => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...change })),
    calls: () => readFileSync(join(bin, "calls"), "utf8").trim().split("\n").map((line) => JSON.parse(line)),
    text: () => readFileSync(file, "utf8"),
  };
}
