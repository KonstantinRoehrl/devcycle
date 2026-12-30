// Proves one commit green where no sibling's uncommitted edit can reach it (#324, #336): the gate
// command runs in a scratch worktree detached at the commit, so a red there is the commit's own and
// a green is a green of the commit that landed. It owns too when a red is proven again and the lines a
// proof capture ends with. scripts/task-commit.mjs proves a task's commit with it, scripts/early-proof.mjs a
// snapshot of it and scripts/base-proof.mjs the untouched base (gate-resolve-check.mjs borrows only the worktree), and running
// the gate, committing and the ledger are coordinator duties (references/delegation.md § Coordinator
// duties), never a dispatch's. A worktree a crash leaves registered names a directory makeTempDir's
// exit handler removes, and git's own gc prunes such registrations (gc.worktreePruneExpire).
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, rmdirSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import platform from "../workflows/lib/platform.js";
import { makeTempDir } from "./temp-dir.mjs";
import { runShell } from "./evidence-capture.mjs";

export const PROOF_PREFIX = "# devcycle-proof:";
// What a proof worktree's directory name opens with, under the temp root.
export const WORKTREE_PREFIX = "devcycle-proof-";
export const LIMIT_PREFIX = "# devcycle-proof-limit:";
const PROOF_PATHS_PREFIX = "# devcycle-proof-paths:";
const DEPENDENCY_DIRS = new Set(["node_modules", ".venv", "venv", "vendor"]);
const SUBMODULE_LIMIT = "submodules (.gitmodules) are not populated in the proof worktree";

const git = (cwd, args, env) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env });

export function gitOut(cwd, args, { env } = {}) {
  const r = git(cwd, args, env);
  if (r.error || r.status !== 0)
    throw new Error(`git ${args.find((a) => !a.startsWith("-"))} failed: ${(r.stderr ?? "").trim() || r.error?.message || `exit ${r.status}`}`);
  return r.stdout;
}

export const proofLine = ({ sha, tree, parent }) => `${PROOF_PREFIX} sha=${sha} tree=${tree} parent=${parent}`;

// The lines a proof capture ends with: the tree proven, the caller's own `notes`, the plan's proof
// paths and the proof's known limits.
export const proofFooter = ({ proof, limits, proofPaths, notes = [] }) => [
  proofLine(proof),
  ...notes,
  ...(proofPaths.length ? [`${PROOF_PATHS_PREFIX} ${proofPaths.map(({ mode, glob }) => `${mode} ${glob}`).join("; ")}`] : []),
  ...limits.map((l) => `${LIMIT_PREFIX} ${l}`),
];

// A gate capture proves `sha` green when its proof line names that sha and the run's own exit line,
// the one right before it, reads 0. The gate's output may print an exit line of its own.
export function provesGreen(captureText, sha) {
  const lines = captureText.split("\n");
  const at = lines.findIndex((l) => l.startsWith(`${PROOF_PREFIX} sha=${sha} `));
  return at > 0 && lines[at - 1] === "# exit 0";
}

// The path inside the shared checkout a symlink resolves to, or null when it resolves outside it or
// nowhere.
function checkoutRelative(realRoot, link) {
  let real;
  try {
    real = realpathSync(link);
  } catch {
    return null;
  }
  const rel = relative(realRoot, real);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : null;
}

// npm, yarn and pnpm link workspace packages from node_modules back into the checkout's own sources,
// at its top level and under @scope/. Keyed by the entry's path inside node_modules.
function workspaceLinks(realRoot, nodeModules) {
  const links = new Map();
  const visit = (rel) => {
    for (const entry of readdirSync(join(nodeModules, rel), { withFileTypes: true })) {
      const entryRel = platform.toPosixPath(join(rel, entry.name));
      if (!rel && entry.isDirectory() && entry.name.startsWith("@")) visit(entryRel);
      else if (entry.isSymbolicLink()) {
        const inside = checkoutRelative(realRoot, join(nodeModules, entryRel));
        if (inside !== null) links.set(entryRel, inside);
      }
    }
  };
  visit("");
  return links;
}

// Linked whole, a node_modules holding workspace links would hand the proof the shared checkout's
// uncommitted sources. Such a one is rebuilt as a real directory of per-entry links instead, each
// in-checkout link pointed at the same path inside the worktree. `.bin` is rebuilt too, its links
// copied verbatim: a relative one (`../<package>/cli.js`) then resolves through the worktree's
// retargeted package links rather than through the shared checkout's.
function linkNodeModules(realRoot, worktree, source, target) {
  const links = workspaceLinks(realRoot, source);
  if (!links.size) return linkPath(source, target);
  const scopes = new Set([...links.keys()].filter((k) => k.includes("/")).map((k) => k.split("/")[0]));
  const build = (rel) => {
    mkdirSync(join(target, rel), { recursive: true });
    const isBin = (entry) => !rel && entry.name === ".bin";
    // `.bin` last: on win32 a file link is a copy, read through the worktree's own package links.
    const entries = readdirSync(join(source, rel), { withFileTypes: true }).sort((a, b) => isBin(a) - isBin(b));
    for (const entry of entries) {
      const entryRel = platform.toPosixPath(join(rel, entry.name));
      if (links.has(entryRel)) linkPath(join(worktree, links.get(entryRel)), join(target, entryRel));
      else if (!rel && (scopes.has(entry.name) || (entry.name === ".bin" && entry.isDirectory()))) build(entryRel);
      else if (rel === ".bin" && entry.isSymbolicLink()) {
        const to = readlinkSync(join(source, entryRel));
        linkPath(to, join(target, entryRel), { resolved: resolve(dirname(join(target, entryRel)), to) });
      } else linkPath(join(source, entryRel), join(target, entryRel));
    }
  };
  build("");
}

// An editable install (`pip install -e`) points a venv back at the shared checkout's sources. It is
// reported as a known limit of the proof, never rewritten.
function editableInstalls(realRoot, root, venvRel) {
  const venv = join(root, venvRel);
  const sitePackages = [join(venv, "Lib", "site-packages")];
  if (existsSync(join(venv, "lib")))
    for (const python of readdirSync(join(venv, "lib"))) sitePackages.push(join(venv, "lib", python, "site-packages"));
  const limits = [];
  for (const dir of sitePackages.filter((d) => existsSync(d)))
    for (const name of readdirSync(dir)) {
      if (!/\.(pth|egg-link)$/.test(name) && !name.startsWith("__editable__")) continue;
      const file = join(dir, name);
      if (!lstatSync(file).isFile()) continue;
      const text = readFileSync(file, "utf8");
      if (text.includes(realRoot) || text.includes(root))
        limits.push(`editable install ${platform.repoPath(root, file)} points into the shared checkout`);
    }
  return limits;
}

const insideOf = (base, path) => {
  const rel = relative(base, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

// Recreates the shared checkout's `rel` under the worktree without ever following a link (`cpSync` would
// recreate links untyped, which win32 refuses). A link into the checkout is retargeted into the worktree
// when its target was absolute and kept verbatim when relative, which then resolves inside the worktree;
// a link out of the checkout keeps its target, made absolute so it still resolves from the worktree's own depth. Returns whether any link was of that last kind.
function copyProofPath(root, realRoot, worktree, rel) {
  let keepsOutside = false;
  const visit = (src, dst) => {
    const stat = lstatSync(src);
    if (stat.isSymbolicLink()) {
      const link = readlinkSync(src);
      const target = resolve(dirname(src), link);
      const base = [root, realRoot].find((b) => insideOf(b, target));
      if (!base) keepsOutside = true;
      linkPath(base ? (isAbsolute(link) ? join(worktree, relative(base, target)) : link) : target, dst, { resolved: src });
    } else if (stat.isDirectory()) {
      mkdirSync(dst);
      for (const name of readdirSync(src)) visit(join(src, name), join(dst, name));
    } else if (stat.isFile()) copyFileSync(src, dst, constants.COPYFILE_FICLONE);
  };
  visit(join(root, rel), join(worktree, rel));
  return keepsOutside;
}

// Ignored paths, listed once by git: --directory collapses an ignored directory to one entry, so nothing
// inside one is walked. Each dependency directory at any depth is linked into the worktree at the same
// path, unless that path exists there already or its parent does not. A link is a symlink, which a `dir/`
// ignore pattern does not match, so the worktree's own `git status` lists it as untracked. A node_modules
// linked whole or rebuilt per entry still resolves outside the worktree, which is a limit.
// `proofPaths` are the plan's `**Proof paths:**` entries, each a glob over those ignored paths: `copy`
// entries run first and materialise their matches inside the worktree (a dependency directory they
// match is copied, not linked), a `link` entry links any match that is not a dependency directory. Each
// entry's limits follow the default ones, in entry order; a glob matching nothing is a limit, never an error.
export function linkDependencyDirs(root, worktree, { proofPaths = [] } = {}) {
  const realRoot = realpathSync(root);
  const listed = gitOut(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]).split("\0").filter(Boolean);
  const directories = new Set(listed.filter((p) => p.endsWith("/")).map((p) => p.slice(0, -1)));
  const paths = listed.map((p) => (p.endsWith("/") ? p.slice(0, -1) : p));
  const matches = proofPaths.map(({ glob }) => paths.filter((p) => posix.matchesGlob(p, glob)));
  const copied = new Set(proofPaths.flatMap(({ mode }, i) => (mode === "copy" ? matches[i] : [])));
  const free = (rel) => !existsSync(join(worktree, rel)) && existsSync(dirname(join(worktree, rel)));
  const entryLimits = proofPaths.map(({ glob }, i) => (matches[i].length ? [] : [`${glob} matched no ignored path`]));
  proofPaths.forEach(({ mode }, i) => {
    if (mode !== "copy") return;
    for (const rel of matches[i].filter(free)) {
      entryLimits[i].push(`${rel} is copied from the shared checkout`);
      if (copyProofPath(root, realRoot, worktree, rel)) entryLimits[i].push(`${rel} keeps links that resolve outside the shared checkout`);
    }
  });
  const limits = [];
  for (const rel of [...directories].filter((p) => DEPENDENCY_DIRS.has(basename(p)) && !copied.has(p) && free(p))) {
    const target = join(worktree, rel);
    if (basename(rel) === "node_modules") {
      linkNodeModules(realRoot, worktree, join(root, rel), target);
      limits.push(`${rel} dependency links resolve outside the worktree`);
    } else {
      linkPath(join(root, rel), target);
      if (basename(rel) === "vendor") limits.push(`${rel} is linked whole: a Composer path repository in it can read the shared checkout`);
      else limits.push(...editableInstalls(realRoot, root, rel));
    }
  }
  proofPaths.forEach(({ mode }, i) => {
    if (mode !== "link") return;
    const dependencyDir = (rel) => directories.has(rel) && DEPENDENCY_DIRS.has(basename(rel));
    for (const rel of matches[i].filter((p) => !dependencyDir(p) && free(p))) {
      linkPath(join(root, rel), join(worktree, rel));
      entryLimits[i].push(`${rel} is linked from the shared checkout: it can hold output built from uncommitted sources`);
    }
  });
  return [...limits, ...entryLimits.flat()];
}

// One link of the proof worktree. Everywhere but win32 it is a plain symlink to `target`. A win32
// symlink needs a privilege a developer account often lacks, so there a directory becomes a junction
// (absolute target, which need not exist yet) and a file a copy of what `resolved` leads to; `resolved`
// is `target` unless `target` is relative to somewhere the link is not. `os` names a platform for a test;
// left out, the platform layer reads the real one.
export function linkPath(target, path, { os, symlink = symlinkSync, resolved = target } = {}) {
  if (!platform.isWindows({ platform: os })) return symlink(target, path);
  const resolvedStat = statSync(resolved, { throwIfNoEntry: false });
  if (!resolvedStat || resolvedStat.isDirectory()) symlink(resolve(dirname(path), target), path, "junction");
  else copyFileSync(realpathSync(resolved), path);
}

// Removes every symlink or junction in the worktree's untracked and ignored paths and returns their
// worktree-relative POSIX paths, sorted. Nothing is read through a link, so a link's target keeps its
// files: a recursive removal that followed a junction would delete the shared checkout's dependencies.
export function removeProofLinks(worktree) {
  const removed = [];
  const visit = (rel) => {
    const path = join(worktree, rel);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      try {
        unlinkSync(path);
      } catch (err) {
        if (err.code !== "EPERM" && err.code !== "EISDIR") throw err;
        rmdirSync(path);
      }
      removed.push(rel);
    } else if (stat.isDirectory()) for (const name of readdirSync(path)) visit(`${rel}/${name}`);
  };
  for (const entry of gitOut(worktree, ["ls-files", "-z", "--others", "--directory"]).split("\0").filter(Boolean))
    visit(platform.toPosixPath(entry.replace(/\/$/, "")));
  return removed.sort();
}

// Takes a proof worktree away: its links, its registration, its directory, in that order. It never throws.
// A run killed while git was still adding one leaves the registration locked, which takes `--force`
// twice, or without a `.git` file, which git removes only once the directory is gone.
export function removeProofWorktree(root, dir) {
  try {
    removeProofLinks(dir);
  } catch {}
  const unregister = () => git(root, ["worktree", "remove", "--force", "--force", dir]).status === 0;
  const unregistered = unregister();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
  if (!unregistered) unregister();
}

// Runs `fn(dir, limits)` in a scratch worktree detached at `ref` and always removes it again. `limits`
// are the known gaps of that worktree (submodules, linked dependency directories). A worktree that
// cannot be added is `{ added: false, error }`; whatever the setup or `fn` throws propagates, the
// worktree removed first. `onWorktree(dir)` hears of the directory before git does, so a caller that can
// be killed has it on record.
export function withDetachedWorktree(root, ref, fn, { prefix = WORKTREE_PREFIX, proofPaths = [], onWorktree } = {}) {
  let dir = null;
  try {
    dir = makeTempDir(prefix);
    onWorktree?.(dir);
    const add = git(root, ["worktree", "add", "--quiet", "--detach", dir, ref]);
    if (add.status !== 0) return { added: false, error: (add.stderr ?? "").trim() };
    const limits = [...(existsSync(join(dir, ".gitmodules")) ? [SUBMODULE_LIMIT] : []), ...linkDependencyDirs(root, dir, { proofPaths })];
    return { added: true, value: fn(dir, limits) };
  } finally {
    if (dir) removeProofWorktree(root, dir);
  }
}

function proofOf(root, sha) {
  const [tree, parent = "none"] = gitOut(root, ["show", "-s", "--format=%T %P", sha]).trim().split(" ");
  return { sha, tree, parent };
}

// Runs `testCmd` in a scratch worktree detached at `sha`. A proof that cannot run — no worktree, temp
// dir, link or spawn — is a failed run carrying the reason and marked `unrunnable`, never a throw: the
// caller undoes the commit either way, but a gate that never ran says nothing about the task.
// `proof` is the tree and parent of `sha`, when an earlier run has already read them.
export function proveCommit(root, sha, testCmd, { proofPaths = [], onWorktree, proof = proofOf(root, sha) } = {}) {
  try {
    const proved = withDetachedWorktree(root, sha, (dir, limits) => ({ limits, unrunnable: false, run: runShell(dir, testCmd) }), { proofPaths, onWorktree });
    if (!proved.added)
      return { proof, limits: [], unrunnable: true, run: { cmd: testCmd, status: 1, output: `devcycle: the proof worktree could not be made: ${proved.error}\n` } };
    return { proof, ...proved.value };
  } catch (err) {
    return { proof, limits: [], unrunnable: true, run: { cmd: testCmd, status: 1, output: `devcycle: the proof could not run: ${err.message}\n` } };
  }
}

// `proveCommit`, a runnable red run once more: one the rerun turns green was the machine's, never the
// commit's. `runs` holds every run in order; the other fields are the deciding run's. `opts.first`, shaped
// like `proveCommit`'s result, is a first run already made and takes its place.
export function proveTwice(root, sha, testCmd, opts) {
  const first = opts?.first ?? proveCommit(root, sha, testCmd, opts);
  if (first.run.status === 0 || first.unrunnable) return { ...first, runs: [first.run] };
  // A commit's tree and parent never change, so the rerun takes them from the first run of this sha.
  const proof = first.proof.sha === sha ? first.proof : undefined;
  const rerun = proveCommit(root, sha, testCmd, { ...opts, proof });
  return { ...rerun, runs: [first.run, rerun.run] };
}
