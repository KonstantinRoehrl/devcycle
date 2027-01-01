// What a repo declares for after a merge: where the file is read from, what makes a step valid, the exact
// text a step stands for and its hash, and the shell line of a command. Nothing here, or anywhere in
// src/merge/, starts a declared command: the session runs the printed line itself, so that Claude Code's
// permissions and hooks/block-destructive-git.mjs see it.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, posix, relative, sep } from "node:path";
import { sectionText } from "../../scripts/md-sections.mjs";
import { repoFromRemoteUrl } from "../core/git-identity.mjs";
import { gitIn } from "../core/git.mjs";
import { isPlainObject } from "../core/pure/plain-object.mjs";

export const DECLARATION = ".claude/devcycle-after-merge.json";
const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SYMLINK_MODE = "120000";

const lf = (text) => text.replace(/\r\n/g, "\n");

export function repoNameOf(checkout) {
  const url = gitIn(checkout, ["config", "--get", "remote.origin.url"]);
  return url.status === 0 ? repoFromRemoteUrl(url.stdout) : null;
}

const climbsOut = (path) => posix.normalize(path.replaceAll("\\", "/")).split("/")[0] === "..";

// A reader of one source of files: the base's commit, or the checkout. `read` gives `{ text }`, `{ link: true }`
// for what may not be followed, or null where there is no such file.
function baseSource(checkout, base) {
  const ref = `origin/${base}`;
  return {
    name: "base",
    read(path) {
      const wanted = posix.normalize(path);
      const listed = gitIn(checkout, ["ls-tree", "-z", ref, "--", wanted]);
      const entry = listed.status === 0 ? listed.stdout.split("\0").find((row) => row.split("\t")[1] === wanted) : undefined;
      if (!entry) return null;
      const [mode, type] = entry.split(" ");
      if (mode === SYMLINK_MODE) return { link: true };
      if (type !== "blob") return null;
      const shown = gitIn(checkout, ["show", `${ref}:${wanted}`], { maxBuffer: 64 * 1024 * 1024 });
      if (shown.status !== 0) throw new Error(`git could not read ${wanted} from ${ref}`);
      return { text: lf(shown.stdout) };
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
      return statSync(full).isFile() ? { text: lf(readFileSync(full, "utf8")) } : null;
    },
  };
}

// One step's text and files, or the rule it breaks.
function resolveStep(entry, source) {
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
    const slug = anchor.join("#");
    const text = slug ? sectionText(file.text, slug) : file.text;
    if (text === null) return { broken: `${path} has no section ${slug}` };
    return { kind: "follow", text: text.trimEnd(), files: [] };
  }
  if (!Array.isArray(run) || run.length === 0 || run.some((part) => typeof part !== "string" || !part))
    return { broken: "run must be a non-empty list of strings" };
  const files = [];
  for (const part of run) {
    if (climbsOut(part)) return { broken: `run points outside the repo: ${part}` };
    if (isAbsolute(part) || /^\{\w+\}$/.test(part) || part.startsWith("-")) continue;
    const file = source.read(part);
    if (file?.link) return { broken: `${part} is a link that may not be followed` };
    if (file) files.push({ path: posix.normalize(part), text: file.text });
  }
  return { kind: "run", text: null, files };
}

function parseDeclaration(raw, source, repo) {
  const refuse = (reason) => ({ steps: [], unknown: [], error: `${DECLARATION}: ${reason}` });
  let declared;
  try {
    declared = JSON.parse(raw);
  } catch (error) {
    return refuse(`it does not parse (${error.message})`);
  }
  if (!Array.isArray(declared?.steps) || declared.steps.length === 0) return refuse("it needs a non-empty steps list");
  const unknown = Object.keys(declared).filter((key) => key !== "steps");
  const steps = [];
  for (const [at, entry] of declared.steps.entries()) {
    const name = `step ${typeof entry?.id === "string" ? entry.id : at + 1}`;
    if (!isPlainObject(entry)) return refuse(`${name} must be an object`);
    const resolved = resolveStep(entry, source);
    if (resolved.broken) return refuse(`${name}: ${resolved.broken}`);
    if (steps.some((step) => step.id === entry.id)) return refuse(`the id ${entry.id} is used twice`);
    unknown.push(...Object.keys(entry).filter((key) => !["id", "title", "follow", "run"].includes(key)).map((key) => `${entry.id}.${key}`));
    const stands = resolved.kind === "follow" ? resolved.text : resolved.files.map(({ path, text }) => [path, text]);
    const hash = createHash("sha256").update(JSON.stringify([repo, entry, stands])).digest("hex");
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
      : parseDeclaration(file.text, source, repoNameOf(checkout));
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
  return step.files.filter(({ path, text }) => source.read(path)?.text !== text).map(({ path }) => path);
}

// What the user is shown, and what is kept to show how a changed step differs.
export function shownText(step) {
  if (step.kind === "follow") return step.text;
  return [`command: ${JSON.stringify(step.entry.run)}`, ...step.files.map(({ path, text }) => `--- ${path}\n${text}`)].join("\n");
}
