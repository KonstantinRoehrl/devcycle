#!/usr/bin/env node
// Fails if scanned files carry machine identity or a deny-listed term.
//
// Division of labour with CI's secret scanner: gitleaks owns credentials and tokens — it is
// rule-maintained, and it reads history, which this script cannot. This script owns the
// privacy classes that are specific to how devcycle runs and that no generic scanner knows
// about: absolute home-directory paths, session ids, and the escaped project-directory form
// that binds a transcript path to one person's machine.
//
// Known limit, stated rather than implied: verbatim transcript *excerpts* are not detected.
// There is no reliable signature for "this prose was copied out of a session", so that class
// is held by review and by keeping excerpt-carrying artifacts out of the tracked tree.
//
// The deny-list stores sha256 hashes so the forbidden terms never appear in the public repo.
// No failure message ever reprints what it matched — a CI log is as public as the repo.
//
// A deny-list line tagged `identity` is a username. It is the one deny-listed term
// --advisory-identity downgrades, and only for a --dir corpus; it is never recorded as allowed. No
// other deny-listed term is downgraded, and an inline `redaction-allow` marker exempts none.
// For those other terms the one sanctioned exemption is the recorded per-destination
// allowance (--repo with --allow-found-terms), scoped to one --file and one --repo: a term that
// is the destination repo's own name, recorded by hash once the user has confirmed it. --own-repo
// reaches the same store from a --dir corpus, for the checkout's own repo only: the script derives
// that repo from the origin remote, so no caller can name another one.
//
// --source-repo <dir> adds a second, derived kind of deny term. The hashed deny-list cannot know a
// private repo's own names, so write-issue's screen passes the checkout an issue was found in
// whenever it differs from the repo the issue is posted to: that checkout's origin remote, owner,
// name, directory name and distinctive top-level entries are then denied in that one --file draft.
// Failures name the line and the class, never the term, and an inline `redaction-allow` marker
// does not exempt them.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { repoFromRemoteUrl } from "../src/core/git-identity.mjs";
import { gitOutput } from "../src/core/git.mjs";
import { escapeRegExp } from "../src/core/pure/regex.mjs";
import { readJson } from "../src/core/json-file.mjs";

const args = process.argv.slice(2);
// --auto-redact, --advisory-identity and --allow-found-terms are the valueless flags here; --hashes
// names a deny-list file and takes one, as --repo takes a destination. Declaring that arity is what
// stops `--dir <clean> --auto-redact <leaky>` from scanning only the clean corpus and printing
// `redaction: ok` over a leaky one it never opened.
const KNOWN_FLAGS = {
  "--file": "value", "--dir": "value", "--hashes": "value", "--auto-redact": "none",
  "--advisory-identity": "none", "--repo": "value", "--allow-found-terms": "none", "--own-repo": "none",
  "--source-repo": "value",
};
// Flag parsing lives in cli-flags.mjs, which owns it for every script here. This script keeps its
// own message prefix and exit code by catching what that module throws: an unknown flag (a typo
// such as `--fil`) and a flag whose value is missing or blank are both hard errors rather
// than silent pass-throughs — `--dir .devcycle` is this script's privacy gate over files
// `git ls-files` cannot see, and a caller whose flag was never read still gets `redaction: ok`
// against the wrong corpus. A dropped flag name is the same false green: this script takes no
// positional, so cli-flags.mjs refuses the bare token in `redaction-check.mjs .devcycle` rather
// than falling back to `git ls-files` and reporting a corpus it never opened clean.
let flags;
try {
  ({ flags } = parseFlags(args, KNOWN_FLAGS));
} catch (err) {
  console.error(`redaction-check: ${err.message}`);
  process.exit(1);
}
const read = (name) => {
  try {
    return requireValue(flags, name);
  } catch (err) {
    console.error(`redaction-check: ${err.message}`);
    process.exit(1);
  }
};
const dir = read("--dir");
// A second caller for the same engine: `--dir` and `git ls-files` both scan a corpus, and an
// issue draft is neither — it is one untracked file that must be screened before it is shown
// to the user. Takes precedence over --dir so a caller passing both gets the narrower scan
// rather than a silently widened one.
const file = read("--file");
// The playbook invokes this script by its absolute ${CLAUDE_PLUGIN_ROOT} path from inside the
// *user's own repo*, so cwd is never this repo. The default must resolve against this script's
// own directory, not cwd, or the deny-list is unreadable on every such invocation. An explicit
// --hashes keeps its current (cwd-relative or absolute) meaning.
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const hashesPath = read("--hashes") ?? join(SCRIPT_DIR, "redaction-hashes.txt");
// Declared valueless above, so presence in argv is the whole meaning: "rewrite in place before
// scanning". A token following it is not its value and is refused as an unexpected argument.
const autoRedact = "--auto-redact" in flags;
// Downgrades the three machine-identity classes to advisory (reported, exit 0) — for a
// gitignored local-only corpus (`.devcycle/`) where those forms are the expected shape, not a
// leak. A username term is downgraded with them only for a --dir corpus with no --file; every other
// deny-listed term is a leak in any corpus.
const advisoryIdentity = "--advisory-identity" in flags;
// The destination a --file draft will be posted to, as `owner/name`. Its recorded allowance is
// subtracted from the deny-list for this one scan; without --repo the store is never read.
const repo = read("--repo");
// Records every deny-listed term found in the --file draft (or the --dir corpus, under --own-repo),
// usernames excepted, as allowed for that destination. Callers pass it only after the user has confirmed the term is the
// destination repo's own name.
const allowFoundTerms = "--allow-found-terms" in flags;
// The --dir corpus's own repo, resolved from its origin remote rather than named by the caller.
const ownRepo = "--own-repo" in flags;
// The private checkout a --file draft was written from; its identity becomes extra deny terms.
const sourceRepo = read("--source-repo");

if (ownRepo && (dir === undefined || file !== undefined || repo !== undefined)) {
  console.error("redaction-check: --own-repo applies only to a --dir corpus, never with --file or --repo");
  process.exit(1);
}

// An allowance is for one draft bound for one destination, never a corpus: --repo with --dir or
// the tracked tree would exempt a term from every file in it.
if (repo !== undefined && (!file || dir !== undefined)) {
  console.error("redaction-check: --repo applies only to a single --file draft, never with --dir");
  process.exit(1);
}
// Derived terms are one draft's screen, never a corpus's: a --dir scan would deny them in every file.
if (sourceRepo !== undefined && (!file || dir !== undefined)) {
  console.error("redaction-check: --source-repo applies only to a single --file draft, never with --dir");
  process.exit(1);
}
if (repo !== undefined && !/^[^/]+\/[^/]+$/.test(repo)) {
  console.error("redaction-check: --repo must be owner/name");
  process.exit(1);
}
if (allowFoundTerms && !ownRepo && (!file || repo === undefined)) {
  console.error("redaction-check: --allow-found-terms requires --file with --repo, or --dir with --own-repo");
  process.exit(1);
}

// --auto-redact rewrites files in place, and a scan pattern has known false positives (a public
// UUID, a URL containing "/Users/"). Without an explicit corpus, listFiles() falls back to
// `git ls-files` — so an unscoped --auto-redact could silently mutate committed source on a
// false-positive match. Require the caller to name the corpus it may rewrite.
if (autoRedact && !dir && !file) {
  console.error(
    "redaction-check: --auto-redact requires an explicit --dir or --file (refusing to rewrite the whole tracked tree in place)"
  );
  process.exit(1);
}

// A --dir that names nothing, or names a file, must fail with this script's own diagnostic — not a
// raw ENOENT/ENOTDIR thrown out of readdirSync inside walk(). --file keeps its own read-time guard
// in the scan loop below; this guards the directory walk's entry.
if (dir !== undefined && (!existsSync(dir) || !statSync(dir).isDirectory())) {
  console.error(`redaction-check: --dir ${dir} is not a directory`);
  process.exit(1);
}

const SELF_EXEMPT = ["scripts/redaction-check.mjs", "scripts/redaction-hashes.txt"];
// A line is `<sha256>` or `<sha256> identity`. Any other second word leaves an ordinary deny term,
// never a line that matches nothing.
const denyLines = readFileSync(hashesPath, "utf8")
  .split("\n")
  .map((l) => l.trim().split(/\s+/))
  .filter(([hash]) => hash);
const hashes = new Set(denyLines.map(([hash]) => hash));
const identity = new Set(denyLines.filter(([, tag]) => tag === "identity").map(([hash]) => hash));
// A local-only corpus is expected to hold absolute home paths, and so the username inside them.
const reportOnly = advisoryIdentity && dir !== undefined && file === undefined ? identity : new Set();
const sha = (s) => createHash("sha256").update(s).digest("hex");
// The one tokenizer every deny-list lookup uses — scan, rewrite and allowance recording — so a
// term recorded as allowed is exactly a term the scan would have flagged.
const TOKEN_RE = /[a-z][a-z0-9_-]{3,}/gi;
const tokensOf = (text) => new Set(text.toLowerCase().match(TOKEN_RE) ?? []);

// The per-destination allowance store: lower-cased `owner/name` -> sorted deny-list hashes allowed
// in drafts posted there. Hashes only, never a term, and outside every repo, so it is never
// published. Overridable for tests, as DEVCYCLE_RUNS_DIR is in src/core/run-store.mjs.
const ALLOW_FILE =
  process.env.DEVCYCLE_REDACTION_ALLOW_FILE ?? join(homedir(), ".claude", "devcycle", "redaction-allow.json");
function originUrl(corpusDir) {
  try {
    return gitOutput(["-C", corpusDir, "remote", "get-url", "origin"], { stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}
function ownRepoKey(corpusDir) {
  const url = originUrl(corpusDir);
  return url === null ? null : repoFromRemoteUrl(url);
}

// Top-level entries that name no one in particular: a source's `docs` or `LICENSE` says nothing
// about which repo it is, and denying them would fail nearly every draft. Compared lower-cased.
const GENERIC_TOP_LEVEL = new Set([
  ".claude", ".claude-plugin", ".editorconfig", ".gitattributes", ".github", ".gitignore", ".nvmrc",
  ".prettierrc", ".vscode", "assets", "bench", "build", "changelog.md", "claude.md",
  "code_of_conduct.md", "config", "contributing.md", "dockerfile", "docs", "examples", "hooks",
  "license", "license.md", "makefile", "package.json", "package-lock.json", "pnpm-lock.yaml",
  "public", "readme.md", "scripts", "security.md", "test", "tests", "tools", "tsconfig.json",
  "vendor", "yarn.lock",
]);

// The lower-cased, de-duplicated terms that name `sourceDir`'s repo: its origin remote, that
// remote's owner and name, the directory name, and each distinctive top-level tracked entry.
// A missing origin only drops the remote terms; a checkout with no commit has no listing to
// derive from and fails closed, because an empty term list would read as a screen that ran.
function sourceRepoTerms(sourceDir, destination) {
  const terms = new Set();
  const url = originUrl(sourceDir);
  if (url) {
    terms.add(url);
    const key = repoFromRemoteUrl(url);
    if (key) for (const part of key.split("/")) terms.add(part);
  }
  terms.add(basename(resolve(sourceDir)));
  let listing;
  try {
    listing = gitOutput(["-C", sourceDir, "ls-tree", "--name-only", "HEAD"], { stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    console.error("redaction-check: --source-repo <dir> is not a git checkout with a commit");
    process.exit(1);
  }
  for (const entry of listing.split("\n").filter(Boolean))
    if (entry.length >= 4 && !GENERIC_TOP_LEVEL.has(entry.toLowerCase())) terms.add(entry);
  const own = new Set((destination ?? "").toLowerCase().split("/").filter(Boolean));
  return [...new Set([...terms].map((t) => t.toLowerCase()))].filter((t) => !own.has(t));
}
// Only a letter or digit runs a term into a longer word, so `payroll-engines` is not
// `payroll-engine`; a hyphen or underscore joins a compound name, so `payroll-engine-api` is.
const sourceTermRes = (sourceRepo === undefined ? [] : sourceRepoTerms(sourceRepo, repo)).map(
  (t) => new RegExp("(?<![A-Za-z0-9])" + escapeRegExp(t) + "(?![A-Za-z0-9])", "i")
);
let ownKey;
if (ownRepo) {
  ownKey = ownRepoKey(dir);
  // Strict, and said so: a missing allowance must never read as a screen that applied one.
  if (ownKey === null) {
    process.stderr.write("redaction-check: --own-repo found no parseable origin remote — no allowance applied\n");
    // Recording needs a key; without one the rerun would fail on the screen alone and read as if
    // the answer had been recorded.
    if (allowFoundTerms) {
      console.error("redaction-check: --allow-found-terms recorded nothing — --own-repo has no origin remote to record against");
      process.exit(1);
    }
  }
}
const repoKey = repo?.toLowerCase() ?? ownKey ?? undefined;
let allowed = new Set();
if (repoKey !== undefined) {
  let store = {};
  if (existsSync(ALLOW_FILE)) {
    try {
      store = readJson(ALLOW_FILE);
    } catch (err) {
      console.error(`redaction-check: cannot read the allowance store ${ALLOW_FILE} (${err.message})`);
      process.exit(1);
    }
  }
  allowed = new Set(store[repoKey] ?? []);
  if (allowFoundTerms) {
    const found = new Set();
    const holders = new Set();
    const unrecordedHolders = new Set();
    for (const { name, text } of corpusTexts())
      for (const hash of [...tokensOf(text)].map(sha))
        if (hashes.has(hash) && !identity.has(hash)) {
          found.add(hash);
          holders.add(name);
          if (!allowed.has(hash)) unrecordedHolders.add(name);
        }
    // The user confirmed one term as the repo's own name; a corpus can hide a second, genuine one.
    if (ownRepo && found.size > 1) {
      // With every term already recorded, all holders are named so the list is never empty.
      const named = unrecordedHolders.size ? unrecordedHolders : holders;
      console.error(
        `redaction-check: --own-repo records only a single deny-listed term, and this corpus holds ${found.size} — nothing recorded; found in ${[...named].join(", ")}`
      );
      process.exit(1);
    }
    const before = allowed.size;
    for (const hash of found) allowed.add(hash);
    store[repoKey] = [...allowed].sort();
    mkdirSync(dirname(ALLOW_FILE), { recursive: true });
    writeFileSync(ALLOW_FILE, JSON.stringify(store, null, 2) + "\n");
    // A count only: the term is what this script never prints, and its hash would name it to
    // anyone holding the deny-list.
    process.stderr.write(
      `redaction-check: recorded ${allowed.size - before} deny-listed term(s) as allowed for this destination\n`
    );
  }
}
// A stored allowance never reaches a username term, however it got into the store.
const denied = new Set([...hashes].filter((h) => !reportOnly.has(h) && (identity.has(h) || !allowed.has(h))));

// Patterns are assembled from fragments so this file never matches itself — the self-exemption
// above is a second line of defence, not the only one.
const U = "Users";
const H = "home";
const PATTERNS = [
  { class: "an absolute home-directory path", re: new RegExp("/" + U + "/" + "[A-Za-z0-9_.-]+") },
  { class: "an absolute home-directory path", re: new RegExp("/" + H + "/" + "[a-z_][a-z0-9_.-]*") },
  { class: "an absolute home-directory path", re: new RegExp("[A-Za-z]:\\\\" + U + "\\\\") },
  {
    class: "a session id",
    re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
  },
  {
    // The form Claude Code gives a transcript directory: the project's absolute path with
    // every separator turned into a dash. It survives every slash-shaped pattern above.
    class: "a local project directory",
    re: new RegExp("projects/-(?:" + U + "|" + H + ")-[A-Za-z0-9_.-]+"),
  },
];

// Ordered rewrite table for --auto-redact. The project-directory form is redacted BEFORE the
// generic home-directory path, because the project form embeds a path-like span and must be
// collapsed as one unit before the narrower path patterns can bite into it. Each pattern is the
// global-flag twin of its detector in PATTERNS, so what the scan flags is exactly what a rewrite
// removes — auto-redact then re-scan cannot disagree on any class.
const REDACTIONS = [
  { re: new RegExp("projects/-(?:" + U + "|" + H + ")-[A-Za-z0-9_.-]+", "g"), to: "<redacted-project>" },
  { re: new RegExp("/" + U + "/" + "[A-Za-z0-9_.-]+", "g"), to: "<redacted-path>" },
  { re: new RegExp("/" + H + "/" + "[a-z_][a-z0-9_.-]*", "g"), to: "<redacted-path>" },
  { re: new RegExp("[A-Za-z]:\\\\" + U + "\\\\[A-Za-z0-9_.-]*", "g"), to: "<redacted-path>" },
  { re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, to: "<redacted-session>" },
];

// Applies every REDACTIONS substitution then the deny-term replacement, using the same tokenizer
// and hash source the scan does, so a rewritten file re-scans clean. Returns the rewritten text
// and how many spans it replaced, so the caller can report each mutation rather than making it
// silently — a false-positive rewrite must be visible, not invisible.
function redactText(text) {
  let out = text;
  let count = 0;
  for (const { re, to } of REDACTIONS) out = out.replace(re, () => { count++; return to; });
  out = out.replace(TOKEN_RE, (word) => {
    const hash = sha(word.toLowerCase());
    if (!denied.has(hash) && !reportOnly.has(hash)) return word;
    count++;
    return "<redacted-term>";
  });
  return { out, count };
}

// What --allow-found-terms records from: the one --file draft, or every readable file of the --dir.
function corpusTexts() {
  if (file) {
    try {
      return [{ name: basename(file), text: readFileSync(file, "utf8") }];
    } catch (err) {
      console.error(`redaction-check: cannot read ${basename(file)} (${err.code ?? err.message})`);
      process.exit(1);
    }
  }
  return walk(dir).flatMap((f) => {
    try {
      return [{ name: f, text: readFileSync(join(dir, f), "utf8") }];
    } catch {
      return [];
    }
  });
}

function walk(root, base = root) {
  const out = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const full = join(root, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else if (entry.isFile()) out.push(relative(base, full));
  }
  return out;
}

// Git's own file list is the right corpus in a checkout: it respects .gitignore, so the scan
// stays on what the repo actually publishes. Outside one — a `git archive` extraction, an
// unpacked release tarball — there is no such list and `git ls-files` dies, so the working
// tree stands in, minus the two directories a checkout would never publish anyway.
function listFiles() {
  if (file) return [basename(file)];
  if (dir) return walk(dir);
  try {
    return gitOutput(["ls-files"], { stdio: ["ignore", "pipe", "pipe"] })
      .split("\n")
      .filter(Boolean);
  } catch {
    process.stderr.write(
      "redaction-check: not a git checkout — scanning the working tree instead (.git and node_modules excluded)\n"
    );
    return walk(process.cwd());
  }
}

// Entries are always relative to `root`, so a --file path is split into the two: an absolute
// path joined onto cwd resolves to a file that does not exist, and the scan would read as clean.
const root = file ? dirname(file) : (dir ?? process.cwd());
const files = listFiles();
// Scanning nothing is not a pass: an empty corpus would report the same `redaction: ok`
// as a clean one.
if (files.length === 0) {
  console.error(`redaction-check: no files to scan under ${root}`);
  process.exit(1);
}

const errors = [];
const advisories = [];
const rewritten = []; // {f, count} per file --auto-redact actually changed, for the visible summary
for (const f of files) {
  if (SELF_EXEMPT.includes(f)) continue;
  let text;
  try {
    text = readFileSync(join(root, f), "utf8");
  } catch (err) {
    // A file the caller named explicitly must not read as clean when it cannot be read; a
    // member of a scanned corpus that is binary still legitimately skips.
    if (file) {
      console.error(`redaction-check: cannot read ${f} (${err.code ?? err.message})`);
      process.exit(1);
    }
    continue; // binary
  }
  // Rewrite in place first, then fall through to the normal scan so the exit code reflects the
  // POST-rewrite state. SELF_EXEMPT files are skipped above and so are never rewritten.
  if (autoRedact) {
    const { out: redacted, count } = redactText(text);
    if (redacted !== text) {
      writeFileSync(join(root, f), redacted);
      text = redacted;
      rewritten.push({ f, count });
    }
  }
  // Line-anchored so an inline `redaction-allow` marker can exempt one line from the
  // machine-identity classes (never from a deny-listed term, a username included). Every PATTERNS
  // class is a machine-identity form, so under --advisory-identity every class match is advisory.
  const firedClasses = new Set();
  for (const line of text.split("\n")) {
    if (line.includes("redaction-allow")) continue;
    for (const p of PATTERNS) if (p.re.test(line)) firedClasses.add(p.class);
  }
  for (const cls of firedClasses) {
    const msg = `${f}: contains ${cls} (redact it)`;
    (advisoryIdentity ? advisories : errors).push(msg);
  }
  // Not gated on `redaction-allow`: that marker exempts machine-identity forms, and a source-repo
  // term is a deny term. One failure per line, naming the line and never the term.
  if (sourceTermRes.length)
    text.split("\n").forEach((line, i) => {
      if (sourceTermRes.some((re) => re.test(line)))
        errors.push(`${f}:${i + 1}: contains a source-repo identity term (redact it)`);
    });
  for (const token of tokensOf(text))
    if (denied.has(sha(token))) errors.push(`${f}: contains a deny-listed term ("${token[0]}…", ${identity.has(sha(token)) ? "a username — " : ""}redact it)`);
  if ([...tokensOf(text)].some((token) => reportOnly.has(sha(token)))) advisories.push(`${f}: contains a deny-listed term (a username)`);
}

// Report every in-place mutation by file and span count (never the redacted text — a log is as
// public as the repo), so a false-positive rewrite of legitimate content is visible rather than
// silent. Named after the scan so the summary sits with the classes that survived, if any.
if (autoRedact) {
  const total = rewritten.reduce((n, r) => n + r.count, 0);
  process.stderr.write(
    rewritten.length
      ? `redaction-check: auto-redacted ${total} span(s) across ${rewritten.length} file(s): ` +
          rewritten.map((r) => `${r.f} (${r.count})`).join(", ") + "\n"
      : "redaction-check: auto-redact made no changes\n"
  );
}

// Advisory machine-identity findings never set the exit code — they are reported so the
// operator can still choose to --auto-redact a local-only corpus, not blocked. Never the
// matched text (a log is as public as the repo), only the class and file.
if (advisories.length)
  process.stderr.write(
    "redaction-check: advisory (machine identity in local-only corpus, not blocking):\n" +
      advisories.map((a) => " - " + a).join("\n") + "\n"
  );

if (errors.length) {
  console.error("REDACTION CHECK FAILED:\n" + errors.map((e) => " - " + e).join("\n"));
  process.exit(1);
}
console.log("redaction: ok");
