// What a repo declares for after a merge: where the file is read from, what makes a step valid, the exact
// text a step stands for and its hash, and the shell line of a command. Nothing here, or anywhere in
// src/merge/, starts a declared command: the session runs the printed line itself, so that Claude Code's
// permissions and hooks/block-destructive-git.mjs see it.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, posix, relative, sep } from "node:path";
import { sectionText } from "../../scripts/md-sections.mjs";
import { githubRepoOf } from "../core/git-identity.mjs";
import { gitIn } from "../core/git.mjs";
import { isPlainObject } from "../core/pure/plain-object.mjs";

export const DECLARATION = ".claude/devcycle-after-merge.json";
const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SYMLINK_MODE = "120000";
const GIT_OUTPUT = { maxBuffer: 64 * 1024 * 1024 };
const ABSOLUTE = /^(\/|\\\\|[a-z]:[\\/]|file:)/i;
// Node's guesses at a name without an ending, and the files a program takes from a folder it is given.
const ENDINGS = [".js", ".json", ".node"];
const ENTRY_POINTS = ["index.js", "index.json", "index.node", "package.json", "__main__.py", "Makefile", "makefile", "GNUmakefile"];

const lf = (text) => text.replace(/\r\n/g, "\n");
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

// Text is compared with LF line ends. Anything else keeps its exact bytes, shown as their digest: decoded,
// two different files can read the same.
function contentOf(bytes) {
  const text = bytes.toString("utf8");
  if (!bytes.includes(0) && Buffer.from(text).equals(bytes)) return { text: lf(text) };
  return { binary: true, text: `(not UTF-8 text: ${bytes.length} bytes, sha256 ${sha256(bytes)})` };
}

export function repoNameOf(checkout) {
  const url = gitIn(checkout, ["config", "--get", "remote.origin.url"]);
  return url.status === 0 ? githubRepoOf(url.stdout) : null;
}

const climbsOut = (path) => posix.normalize(path.replaceAll("\\", "/")).split("/")[0] === "..";

// A reader of one source of files: the base's commit, or the checkout. `read` gives `{ text, binary }`,
// `{ link: true }` for what may not be followed, or null where there is no such file.
function baseSource(checkout, base) {
  const ref = `origin/${base}`;
  let tree;
  const listTree = () => {
    const listed = gitIn(checkout, ["ls-tree", "-r", "-t", "-z", ref], GIT_OUTPUT);
    // A listing too large to read must not pass for a base without the file.
    if (listed.error) throw listed.error;
    const rows = listed.status === 0 ? listed.stdout.split("\0").filter(Boolean) : [];
    return new Map(rows.map((row) => [row.slice(row.indexOf("\t") + 1), row.split(" ", 2)]));
  };
  return {
    name: "base",
    read(path) {
      tree ??= listTree();
      const parts = posix.normalize(path).split("/");
      // git lists nothing below a link, so each folder on the way is asked for itself.
      if (parts.some((_, at) => tree.get(parts.slice(0, at + 1).join("/"))?.[0] === SYMLINK_MODE)) return { link: true };
      const wanted = parts.join("/");
      if (tree.get(wanted)?.[1] !== "blob") return null;
      const shown = gitIn(checkout, ["show", `${ref}:${wanted}`], { ...GIT_OUTPUT, encoding: "buffer" });
      if (shown.status !== 0) throw new Error(`git could not read ${wanted} from ${ref}`);
      return contentOf(shown.stdout);
    },
  };
}

function checkoutSource(checkout) {
  return {
    name: "checkout",
    read(path) {
      const full = join(checkout, path);
      if (!existsSync(full)) return null;
      const within = relative(realpathSync(checkout), realpathSync(full));
      if (isAbsolute(within) || within === ".." || within.startsWith(`..${sep}`)) return { link: true };
      return statSync(full).isFile() ? contentOf(readFileSync(full)) : null;
    },
  };
}

// What a program may take for a path in one word of `run`: the word, what follows an `=`, what is joined to a
// short flag, each without a leading `@`.
function pathsIn(word) {
  const found = word.startsWith("-") ? [] : [word];
  for (let at = word.indexOf("="); at !== -1; at = word.indexOf("=", at + 1)) found.push(word.slice(at + 1));
  if (/^-[^-]/.test(word)) found.push(word.slice(2));
  return found.map((path) => path.replace(/^@/, "")).filter(Boolean);
}

const mainOf = (manifest) => {
  try {
    const { main } = JSON.parse(manifest.text);
    return typeof main === "string" ? main : null;
  } catch {
    return null;
  }
};

// Every repo file the words of `run` stand for, read from the declaration's source, else from the checkout,
// which is where the command finds it.
function namedFiles(run, source, checkout) {
  const here = checkoutSource(checkout);
  const files = new Map();
  const cover = (path, followMain = true) => {
    if (ABSOLUTE.test(path) || climbsOut(path)) return `run points outside the repo: ${path}`;
    const variants = [path, ...ENDINGS.map((ending) => path + ending), ...ENTRY_POINTS.map((name) => posix.join(path, name))];
    for (const variant of variants) {
      const file = source.read(variant) ?? here.read(variant);
      if (file?.link) return `${variant} is a link that may not be followed`;
      if (!file) continue;
      const name = posix.normalize(variant);
      // A disk that ignores case finds one Makefile under both spellings.
      const twin = [...files].some(([other, seen]) => other.toLowerCase() === name.toLowerCase() && seen.text === file.text);
      if (!twin) files.set(name, file);
    }
    const manifest = followMain ? files.get(posix.join(path, "package.json")) : undefined;
    const main = manifest && mainOf(manifest);
    return main ? cover(ABSOLUTE.test(main) ? main : posix.join(path, main), false) : null;
  };
  for (const [at, word] of run.entries()) {
    // The program may live anywhere on the machine; what it is given stays in the repo.
    if (/^\{\w+\}$/.test(word) || (at === 0 && ABSOLUTE.test(word))) continue;
    for (const path of pathsIn(word)) {
      const broken = cover(path);
      if (broken) return { broken };
    }
  }
  return { files: [...files].map(([path, file]) => ({ path, ...file })) };
}

// One step's text and files, or the rule it breaks.
function resolveStep(entry, source, checkout) {
  const { id, title, follow, run } = entry;
  if (typeof id !== "string" || !ID.test(id)) return { broken: `its id ${JSON.stringify(id)} must be lower-case letters, digits and hyphens` };
  if (typeof title !== "string" || !title.trim() || title.includes("\n")) return { broken: "its title must be one line of text" };
  if ((follow === undefined) === (run === undefined)) return { broken: "it needs exactly one of follow and run" };
  if (follow !== undefined) {
    if (typeof follow !== "string") return { broken: "follow must be a path" };
    const [path, ...anchor] = follow.split("#");
    if (isAbsolute(path) || climbsOut(path)) return { broken: `follow points outside the repo: ${path}` };
    if (!path.endsWith(".md")) return { broken: `follow must name a .md file, not ${path}` };
    const file = source.read(path);
    if (file?.link) return { broken: `${path} is a link that may not be followed` };
    if (!file) return { broken: `${path} is not there` };
    if (file.binary) return { broken: `${path} is not UTF-8 text` };
    const slug = anchor.join("#");
    const text = slug ? sectionText(file.text, slug) : file.text;
    if (text === null) return { broken: `${path} has no section ${slug}` };
    return { kind: "follow", text: text.trimEnd(), files: [] };
  }
  if (!Array.isArray(run) || run.length === 0 || run.some((part) => typeof part !== "string" || !part))
    return { broken: "run must be a non-empty list of strings" };
  const named = namedFiles(run, source, checkout);
  return named.broken ? named : { kind: "run", text: null, files: named.files };
}

function parseDeclaration(raw, source, checkout) {
  const refuse = (reason) => ({ steps: [], unknown: [], error: `${DECLARATION}: ${reason}` });
  let declared;
  try {
    declared = JSON.parse(raw);
  } catch (error) {
    return refuse(`it does not parse (${error.message})`);
  }
  if (!Array.isArray(declared?.steps) || declared.steps.length === 0) return refuse("it needs a non-empty steps list");
  const unknown = Object.keys(declared).filter((key) => key !== "steps");
  const repo = repoNameOf(checkout);
  const steps = [];
  for (const [at, entry] of declared.steps.entries()) {
    const name = `step ${typeof entry?.id === "string" ? entry.id : at + 1}`;
    if (!isPlainObject(entry)) return refuse(`${name} must be an object`);
    const resolved = resolveStep(entry, source, checkout);
    if (resolved.broken) return refuse(`${name}: ${resolved.broken}`);
    if (steps.some((step) => step.id === entry.id)) return refuse(`the id ${entry.id} is used twice`);
    unknown.push(...Object.keys(entry).filter((key) => !["id", "title", "follow", "run"].includes(key)).map((key) => `${entry.id}.${key}`));
    const stands = resolved.kind === "follow" ? resolved.text : resolved.files.map(({ path, text, binary }) => (binary ? [path, text, "bytes"] : [path, text]));
    const hash = sha256(JSON.stringify([repo, entry, stands]));
    steps.push({ id: entry.id, title: entry.title, kind: resolved.kind, entry, text: resolved.text, files: resolved.files, hash });
  }
  return { steps, unknown, error: null };
}

export function readDeclaration({ checkout, base }) {
  const sources = [...(base ? [baseSource(checkout, base)] : []), checkoutSource(checkout)];
  for (const source of sources) {
    const file = source.read(DECLARATION);
    if (!file) continue;
    const parsed = file.link
      ? { steps: [], unknown: [], error: `${DECLARATION}: it is a link that may not be followed` }
      : parseDeclaration(file.text, source, checkout);
    return { source: source.name, ...parsed };
  }
  return { source: null, steps: [], unknown: [], error: null };
}

// A word the shell would change is quoted. A leading `=` is zsh's command lookup.
const quoted = (word) => (/^(?!=)[A-Za-z0-9_\-./:=@%+,]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);

export function commandLine(step, facts) {
  return step.entry.run
    .map((part) => {
      const name = /^\{(pr|base|mergeCommit|mainCheckout)\}$/.exec(part)?.[1];
      return quoted(name ? String(facts[name]) : part);
    })
    .join(" ");
}

export function staleFiles(step, checkout) {
  const source = checkoutSource(checkout);
  const differs = ({ path, text, binary }) => {
    const found = source.read(path);
    return found?.text !== text || found.binary !== binary;
  };
  return step.files.filter(differs).map(({ path }) => path);
}

// What the user is shown, and what is kept to show how a changed step differs.
export function shownText(step) {
  if (step.kind === "follow") return step.text;
  return [`command: ${JSON.stringify(step.entry.run)}`, ...step.files.map(({ path, text }) => `--- ${path}\n${text}`)].join("\n");
}
