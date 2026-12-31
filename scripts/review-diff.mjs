// The branch diff every lens of a review reads, as one file of numbered pages. git is run here, not
// through a shell, so neither the Bash output limit nor a hook that rewrites `git diff` can cut it, and
// away from the reviewed repository's settings, so none of them can take lines out of it.
// Each page ends in a marker line with a code taken from the page's content; a lens repeats every
// code as its receipt, and `receiptProblem` compares them with a fresh render of the same commits.
// scripts/lens-results.mjs is the CLI; playbooks/reviewing-code.md § 3 owns when it runs.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { atomicWrite } from "./atomic-write.mjs";
import { isExcluded } from "./generated-paths.mjs";
import { makeTempDir } from "./temp-dir.mjs";
import { gitOutput } from "../src/core/git.mjs";
import { isPlainObject } from "../src/core/pure/plain-object.mjs";

export const DIFF_FILE = "_diff.txt";

// Read refuses a range over its token limit (row `read-output-limits` of references/platform-sources.md
// § Facts). A token is at least one byte, so a page of this many bytes, plus the line numbers Read adds
// to this many lines, stays under the default limit whatever the content is.
export const PAGE_BYTES = 20_000;
export const PAGE_LINES = 600;

// Longer than any marker line, and kept free on every page for it.
const MARKER_ROOM = 160;
const MARKER = /^=== page \d+ of \d+ \| code [0-9a-f]{8} \| .+ ===$/;
// git starts no diff line with this, so the pieces of a split line can be joined again.
const CONTINUED = "\\ (line continues) ";
// After a newline only: a carriage return inside a changed line starts no new section.
const SECTION = /(?<![^\n])(?=diff --git )/;

// diff-tree is plumbing: it ignores the user's color, prefix, context and rename settings. Text is
// handled as latin1, one character per byte, so any encoding survives and a length is a byte count.
const DIFF_TREE = ["diff-tree", "-r", "-M", "--no-ext-diff", "--no-textconv", "--no-color"];

function git(args, cwd, env = process.env) {
  return gitOutput(args, { cwd, env, encoding: "latin1", maxBuffer: 2 ** 30, stdio: ["ignore", "pipe", "pipe"] });
}

const revParsed = (flags, cwd) => Buffer.from(git(["rev-parse", ...flags], cwd), "latin1").toString("utf8").trimEnd();

// Hands `body` a git that reads the repository's objects from an empty bare repository of its own. No
// attributes file (committed, local or the user's), config or GIT_ variable reaches it, and any of those
// can mark a text file as binary, hide a submodule or reshape the patch.
function withPlainGit(cwd, body) {
  const bare = makeTempDir("devcycle-review-diff-");
  try {
    const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_") || name === "GIT_EXEC_PATH" || name === "GIT_ALTERNATE_OBJECT_DIRECTORIES");
    const env = { ...Object.fromEntries(inherited), HOME: bare, XDG_CONFIG_HOME: bare, GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1" };
    // One call answers both: the format is the first line, and the path is everything after it, as a
    // path may hold a line break.
    const [, objectFormat, objectsPath] = /^([^\n]*)\n(.*)$/s.exec(revParsed(["--show-object-format", "--git-path", "objects"], cwd));
    const format = objectFormat === "sha256" ? ["--object-format=sha256"] : [];
    git(["init", "-q", "--bare", "--template=", ...format], bare, env);
    const objects = resolve(cwd ?? ".", objectsPath);
    return body((args) => git(args, bare, { ...env, GIT_DIR: bare, GIT_OBJECT_DIRECTORY: objects }));
  } finally {
    rmSync(bare, { recursive: true, force: true });
  }
}

function mergeBase(base, branch, cwd) {
  try {
    return git(["merge-base", base, branch], cwd).trim();
  } catch {
    throw new Error(`${base} and ${branch} share no history, so there is no branch diff`);
  }
}

// One entry per changed file, in the patch's own order. A rename's record holds both paths, and a path
// may itself hold a tab.
function changedFiles(numstat) {
  const fields = numstat.split("\0");
  const files = [];
  for (let i = 0; i < fields.length - 1; i += 1) {
    const [, added, removed, path] = /^([^\t]*)\t([^\t]*)\t(.*)$/s.exec(fields[i]);
    const renamed = path === "";
    files.push({ path: renamed ? fields[i + 2] : path, ...(renamed && { oldPath: fields[i + 1] }), binary: added === "-", added: Number(added) || 0, removed: Number(removed) || 0 });
    if (renamed) i += 2;
  }
  return files;
}

// The patch's sections file by file: two for a file whose type changed, one for any other.
function byFile(sections, files, holder) {
  let at = 0;
  const groups = files.map((f) => sections.slice(at, (at += f.typeChanged ? 2 : 1)));
  if (at !== sections.length) throw new Error(`${holder} holds ${sections.length - (at - files.length)} files, git reports ${files.length}`);
  return groups;
}

const patchSections = (patch) => (patch === "" ? [] : patch.split(SECTION));

// An argument is passed as UTF-8, so only a name that is UTF-8 can be named exactly. In any other, `?`
// stands for each byte that would be recoded or read as a pattern, and the exact path is picked from the
// matches. A match that is not asked for has its blob read too, which a partial clone may not hold.
function pathspec(path) {
  const name = Buffer.from(path, "latin1").toString("utf8");
  return Buffer.from(name, "utf8").toString("latin1") === path
    ? `:(top,literal)${name}`
    : `:(top,glob)${path.replace(/[^A-Za-z0-9 ._/-]/g, "?")}`;
}

// Windows refuses a command line over 32,767 characters; the rest is room for git's own arguments and
// for quoting.
const PATHSPEC_BYTES = 20_000;

function batches(specs) {
  const out = [];
  let bytes = Infinity;
  for (const spec of specs) {
    const size = Buffer.byteLength(spec) + 1;
    if (bytes + size > PATHSPEC_BYTES) {
      out.push([]);
      bytes = 0;
    }
    out.at(-1).push(spec);
    bytes += size;
  }
  return out;
}

// git's diff of some paths against the empty tree: every line of each file, as added or as removed.
function oneSide(run, a, b, paths) {
  // Or macOS composes the accents in an argument, and a name stored with separate ones is not found.
  const diffTree = ["-c", "core.precomposeunicode=false", ...DIFF_TREE];
  return new Map(batches(paths.map(pathspec)).flatMap((specs) => {
    const range = [a, b, "--", ...specs];
    const files = changedFiles(run([...diffTree, "--numstat", "-z", ...range]));
    const sections = byFile(patchSections(run([...diffTree, "-p", ...range])), files, "git's patch");
    return files.map((f, i) => [f.path, { ...f, sections: sections[i] }]);
  }));
}

// Every changed file with its counts and its sections of the patch.
function changes(run, from, branch) {
  const range = [from, branch];
  // Asked for only when a changed type or a move across the left-out paths needs it.
  let emptyId;
  const emptyTree = () => (emptyId ??= run(["hash-object", "-t", "tree", "--stdin"]).trim());
  let files = changedFiles(run([...DIFF_TREE, "--numstat", "-z", ...range]));
  // For a file whose type changed (into a symlink, or back), git's patch removes the old side and adds the
  // new one in two sections, but --numstat counts only the lines that differ between them. What each
  // section must hold is git's count of that side against the empty tree.
  const changed = new Set(run([...DIFF_TREE, "--diff-filter=T", "--name-only", "-z", ...range]).split("\0").slice(0, -1));
  if (changed.size) {
    const before = oneSide(run, from, emptyTree(), [...changed]);
    const after = oneSide(run, emptyTree(), branch, [...changed]);
    // One side is a symlink or a submodule, so there are lines to show even when the other is binary.
    files = files.map((f) => (changed.has(f.path)
      ? { ...f, typeChanged: true, binary: false, added: after.get(f.path).added, removed: before.get(f.path).removed }
      : f));
  }
  const sections = byFile(patchSections(run([...DIFF_TREE, "-p", ...range])), files, "git's patch");
  // A move between a left-out path and any other is listed as the removal of the old file and the addition
  // of the new one, so the side that is not left out keeps its lines.
  const crossing = (f) => f.oldPath !== undefined && isExcluded(f.oldPath) !== isExcluded(f.path);
  const moved = files.filter(crossing);
  const removed = moved.length ? oneSide(run, from, emptyTree(), moved.map((f) => f.oldPath)) : new Map();
  const added = moved.length ? oneSide(run, emptyTree(), branch, moved.map((f) => f.path)) : new Map();
  return files.flatMap((f, i) => (crossing(f) ? [removed.get(f.oldPath), added.get(f.path)] : [{ ...f, sections: sections[i] }]));
}

function headerOf(mergeBaseSha, branch, files, shown) {
  const left = files.filter((f) => !shown.includes(f));
  const name = (path) => (/[\0-\x1f]/.test(path) ? JSON.stringify(path) : path);
  return [
    "Branch diff under review",
    `merge base: ${mergeBaseSha}`,
    `branch: ${branch}`,
    `files: ${shown.length} shown, ${left.length} left out`,
    ...left.map((f) => `left out (lockfile, built or vendored; its lines are not here): ${name(f.path)} +${f.added} -${f.removed}`),
    ...shown.filter((f) => f.binary).map((f) => `binary, no lines to show: ${name(f.path)}`),
    "",
  ];
}

function splitLine(line, room) {
  const pieces = [];
  let rest = line;
  while (rest.length > room) {
    let cut = room;
    // Never inside a UTF-8 character: step back over its continuation bytes.
    while (cut > room - 4 && (rest.charCodeAt(cut) & 0xc0) === 0x80) cut -= 1;
    pieces.push(rest.slice(0, cut));
    rest = CONTINUED + rest.slice(cut);
  }
  return [...pieces, rest];
}

function paginate(lines) {
  const room = PAGE_BYTES - MARKER_ROOM;
  const pages = [];
  let page = [];
  let bytes = 0;
  for (const line of lines.flatMap((l) => splitLine(l, room - 1))) {
    if (page.length && (bytes + line.length + 1 > room || page.length === PAGE_LINES - 1)) {
      pages.push(page);
      page = [];
      bytes = 0;
    }
    page.push(line);
    bytes += line.length + 1;
  }
  return page.length ? [...pages, page] : pages;
}

const codeOf = (number, lines) =>
  createHash("sha256").update(`${number}\n${lines.join("\n")}`, "latin1").digest("hex").slice(0, 8);

/** The written file with its markers dropped and its split lines joined again. */
export function unpaged(text) {
  const lines = [];
  for (const line of text.split("\n")) {
    if (MARKER.test(line)) continue;
    if (line.startsWith(CONTINUED)) lines[lines.length - 1] += line.slice(CONTINUED.length);
    else lines.push(line);
  }
  return lines.join("\n");
}

function changedLines(sections) {
  const counts = { added: 0, removed: 0 };
  for (const section of sections) {
    // Each section starts outside a hunk, so its own ---/+++ header lines are never counted.
    let inHunk = false;
    for (const line of section.split("\n")) {
      if (line.startsWith("@@")) inHunk = true;
      else if (inHunk && line[0] === "+") counts.added += 1;
      else if (inHunk && line[0] === "-") counts.removed += 1;
    }
  }
  return counts;
}

/**
 * Throws unless `text` holds, for each file of `shown`, exactly the added and removed lines git counted.
 * @param {string} text the diff file's content
 * @param {Array<{ path: string, added: number, removed: number, typeChanged?: boolean }>} shown the files it must hold, in order
 */
export function proveDiff(text, shown) {
  const held = byFile(unpaged(text).split(SECTION).slice(1), shown, "the diff file");
  shown.forEach((file, i) => {
    const { added, removed } = changedLines(held[i]);
    if (added !== file.added || removed !== file.removed) {
      throw new Error(`the diff file holds +${added} -${removed} for ${file.path}, git reports +${file.added} -${file.removed}`);
    }
  });
}

/**
 * The paged diff from the merge base of two commits to `branch`.
 * @param {{ base: string, branch: string, cwd?: string }} range resolved commit ids
 * @returns {{ text: string, shown: object[], leftOut: string[], pages: Array<{ page: number, code: string, offset: number, limit: number }> }}
 */
export function renderDiff({ base, branch, cwd }) {
  const from = mergeBase(base, branch, cwd);
  // Only the repository itself can fetch the blobs a partial clone still lacks, so it diffs once first.
  git([...DIFF_TREE, "--numstat", from, branch], cwd);
  const files = withPlainGit(cwd, (run) => changes(run, from, branch));
  const shown = files.filter((f) => !isExcluded(f.path));
  const kept = shown.flatMap((f) => f.sections).join("");
  const lines = [...headerOf(from, branch, files, shown), ...kept.replace(/\n$/, "").split("\n")];
  const contents = paginate(lines);
  let offset = 1;
  const pages = contents.map((content, i) => {
    const page = { page: i + 1, code: codeOf(i + 1, content), offset, limit: content.length + 1 };
    offset += page.limit;
    return page;
  });
  const text = contents.map((content, i) => {
    const next = pages[i + 1];
    const tail = next ? `next: Read offset ${next.offset} limit ${next.limit}` : "last page";
    return `${content.join("\n")}\n=== page ${i + 1} of ${pages.length} | code ${pages[i].code} | ${tail} ===\n`;
  }).join("");
  return { text, shown, leftOut: files.filter((f) => !shown.includes(f)).map((f) => f.path), pages };
}

/**
 * Writes the diff file into `dir` and proves it from the bytes on disk.
 * @param {string} dir
 * @param {{ base: string, branch: string, cwd?: string }} range
 */
export function writeDiff(dir, range) {
  const { text, shown, leftOut, pages } = renderDiff(range);
  // Absolute: it goes into each lens prompt, and Read takes no relative path.
  const file = resolve(dir, DIFF_FILE);
  mkdirSync(dir, { recursive: true });
  atomicWrite(file, Buffer.from(text, "latin1"));
  const written = readFileSync(file, "latin1");
  if (written !== text) throw new Error(`${file} does not hold what was written`);
  proveDiff(written, shown);
  return { file, bytes: written.length, pages: pages.length, firstLimit: pages[0].limit, files: shown.length, leftOut };
}

/**
 * Why a lens's receipt does not prove it reached every page, or null when it does. The message names
 * pages and never a code, so a refused lens cannot copy one from it.
 * @param {string} dir
 * @param {{ base: string, branch: string, cwd?: string }} range
 * @param {Record<string, string>} receipt page number to code
 */
export function receiptProblem(dir, range, receipt) {
  const { text, pages } = renderDiff(range);
  const file = join(dir, DIFF_FILE);
  let written;
  try {
    written = readFileSync(file, "latin1");
  } catch {
    throw new Error(`no diff file at ${file}: run write-diff, then dispatch the lens`);
  }
  if (written !== text) throw new Error(`${file} is not the diff of this branch: run write-diff, then dispatch the lens again`);
  if (!isPlainObject(receipt)) return `receipt must map each of the ${pages.length} pages to its code`;
  const missed = pages.filter((p) => receipt[p.page] !== p.code).map((p) => p.page);
  return missed.length ? `receipt has no code or a wrong code for page ${missed.join(", ")} of ${pages.length}` : null;
}
