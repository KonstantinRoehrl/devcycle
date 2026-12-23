// The branch diff every lens of a review reads, as one file of numbered pages. git is run here, not
// through a shell, so neither the Bash output limit nor a hook that rewrites `git diff` can cut it.
// Each page ends in a marker line with a code taken from the page's content; a lens repeats every
// code as its receipt, and `receiptProblem` compares them with a fresh render of the same commits.
// scripts/lens-results.mjs is the CLI; playbooks/reviewing-code.md § 3 owns when it runs.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "./atomic-write.mjs";
import { isExcluded } from "./generated-paths.mjs";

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
const SECTION = /^(?=diff --git )/m;

// diff-tree is plumbing: it ignores the user's color, prefix, context and rename settings. Text is
// handled as latin1, one character per byte, so any encoding survives and a length is a byte count.
const DIFF_TREE = ["-c", "diff.suppressBlankEmpty=false", "diff-tree", "-r", "-M", "--no-ext-diff", "--no-textconv", "--no-color"];

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "latin1", maxBuffer: 2 ** 30, stdio: ["ignore", "pipe", "pipe"] });
}

function mergeBase(base, branch, cwd) {
  try {
    return git(["merge-base", base, branch], cwd).trim();
  } catch {
    throw new Error(`${base} and ${branch} share no history, so there is no branch diff`);
  }
}

// One entry per changed file, in the patch's own order. A rename's record holds both paths.
function changedFiles(numstat) {
  const fields = numstat.split("\0");
  const files = [];
  for (let i = 0; i < fields.length - 1; i += 1) {
    const [added, removed, path] = fields[i].split("\t");
    const renamed = path === "";
    files.push({ path: renamed ? fields[i + 2] : path, binary: added === "-", added: Number(added) || 0, removed: Number(removed) || 0 });
    if (renamed) i += 2;
  }
  return files;
}

// For a file whose type changed (into a symlink, or back), git's patch removes the old side and adds the
// new one in two sections, but --numstat counts only the lines that differ between them. What each
// section must hold is git's count of that side against the empty tree.
function countBothSides(files, from, branch, cwd) {
  const changed = new Set(git([...DIFF_TREE, "--diff-filter=T", "--name-only", "-z", from, branch], cwd).split("\0").slice(0, -1));
  if (!changed.size) return files;
  // git would read some characters of a path as a pattern, and a byte outside ASCII does not survive
  // being passed back as an argument. `?` stands for each of those; the exact path is picked from the
  // matches.
  const specs = [...changed].map((path) => `:(top,glob)${path.replace(/[^A-Za-z0-9 ._/-]/g, "?")}`);
  const empty = git(["hash-object", "-t", "tree", "--stdin"], cwd).trim();
  const side = (a, b) => new Map(changedFiles(git([...DIFF_TREE, "--numstat", "-z", a, b, "--", ...specs], cwd)).map((f) => [f.path, f]));
  const before = side(from, empty);
  const after = side(empty, branch);
  // One side is a symlink or a submodule, so there are lines to show even when the other is binary.
  return files.map((f) => (changed.has(f.path)
    ? { ...f, typeChanged: true, binary: false, added: after.get(f.path).added, removed: before.get(f.path).removed }
    : f));
}

// The patch's sections file by file: two for a file whose type changed, one for any other.
function byFile(sections, files, holder) {
  let at = 0;
  const groups = files.map((f) => sections.slice(at, (at += f.typeChanged ? 2 : 1)));
  if (at !== sections.length) throw new Error(`${holder} holds ${sections.length - (at - files.length)} files, git reports ${files.length}`);
  return groups;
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
  const files = countBothSides(changedFiles(git([...DIFF_TREE, "--numstat", "-z", from, branch], cwd)), from, branch, cwd);
  const patch = git([...DIFF_TREE, "-p", from, branch], cwd);
  const sections = byFile(patch === "" ? [] : patch.split(SECTION), files, "git's patch");
  const shown = files.filter((f) => !isExcluded(f.path));
  const kept = sections.filter((_, i) => shown.includes(files[i])).flat().join("");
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
  const file = join(dir, DIFF_FILE);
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
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) return `receipt must map each of the ${pages.length} pages to its code`;
  const missed = pages.filter((p) => receipt[p.page] !== p.code).map((p) => p.page);
  return missed.length ? `receipt has no code or a wrong code for page ${missed.join(", ")} of ${pages.length}` : null;
}
