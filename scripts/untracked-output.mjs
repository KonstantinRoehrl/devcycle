// A plan task whose only output git ignores (a verdict, a note): no commit can carry it, so the plan
// has to say which file proves the task.
import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { isAbsolute, join, posix } from "node:path";
import { normalizeScanPath } from "./blast-radius-check.mjs";
import { gitOut } from "./commit-proof.mjs";
import { withDirectories } from "./gate-paths.mjs";
import { extractFiles, fieldValue, filesFieldValue, taskBlocks, UNTRACKED_LABEL, untrackedOutput } from "./task-files.mjs";

// Which of `paths` git ignores, and which it cannot answer for (behind a symlinked directory, inside a
// submodule). Null outside a work tree.
export function ignoredByGit(root, paths) {
  const git = (args, input) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8", input });
  const inside = git(["rev-parse", "--is-inside-work-tree"]);
  if (inside.status !== 0 || inside.stdout.trim() !== "true") return null;
  // Never --no-index: it reports a tracked file an ignore rule matches, which a commit does carry.
  const check = (asked) => git(["check-ignore", "-z", "--stdin"], asked.map((path) => `${path}\0`).join(""));
  // 1 is "none ignored".
  const answered = (r) => r.status === 0 || r.status === 1;
  const failure = (r) =>
    new Error(`git check-ignore failed: ${(r.stderr ?? "").trim() || r.error?.message || `exit ${r.status}`}`);
  const ignored = new Set();
  const unchecked = new Set();
  const take = (r) => r.stdout.split("\0").filter(Boolean).forEach((path) => ignored.add(path));
  const all = check(paths);
  if (answered(all)) take(all);
  else {
    // One path git cannot follow fails the whole call, so each is then asked alone. A plain name at the
    // root is never such a path: git failing on that too is a failure of git itself.
    const probe = check(["devcycle-probe"]);
    if (!answered(probe)) throw failure(probe);
    for (const path of paths) {
      const r = check([path]);
      if (answered(r)) take(r);
      else if (r.status === 128) unchecked.add(path);
      else throw failure(r);
    }
  }
  return { ignored, unchecked };
}

// A deleted file has no ctime to date it by, so it always counts. So does a directory: git's diff names
// one only for a submodule, whose own ctime does not move with the files inside it.
function changedSince(root, path, since) {
  try {
    const stat = lstatSync(join(root, path));
    return stat.isDirectory() || stat.ctimeMs >= since;
  } catch {
    return true;
  }
}

// Why a declared output cannot be recorded as its task's proof, or null. `except` are the paths
// another task may still be editing, as its **Files:** spells them; a directory covers what is under it.
export function outputProblem(root, path, { since, except }) {
  const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
  if (!stat) return `the declared output ${path} does not exist`;
  if (!stat.isFile()) return `the declared output ${path} is not a regular file`;
  if (!stat.size) return `the declared output ${path} is empty`;
  const answer = ignoredByGit(root, [path]);
  if (answer?.unchecked.has(path)) return `git cannot check whether the declared output ${path} is ignored`;
  if (!answer?.ignored.has(path)) return `the declared output ${path} is not ignored by git`;
  const listed = new Set([...except].map((p) => normalizeScanPath(p, root)?.replace(/\/+$/, "")));
  // The repository's own settings can leave a changed submodule out of the diff.
  const raw = gitOut(root, ["diff", "--raw", "--no-renames", "--ignore-submodules=untracked", "-z", "HEAD"]).split("\0");
  const files = [];
  const submodules = [];
  // Each change is two fields: the old and new modes (160000 is a submodule) with the rest, then the path.
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [modes, changed] = [raw[i], raw[i + 1]];
    if (withDirectories(changed).some((d) => listed.has(d)) || !changedSince(root, changed, since)) continue;
    (/^:(\d+ )?160000 /.test(modes) ? submodules : files).push(changed);
  }
  // A submodule's change cannot be dated, so its reason claims no time.
  return [
    files.length && `tracked files changed since the task started: ${files.join(", ")}`,
    submodules.length && `submodules with uncommitted or out-of-date content, which must be clean: ${submodules.join(", ")}`,
  ].filter(Boolean).join("; ") || null;
}

// git fails the whole call on a path outside the repository, so none is ever passed to it.
const outsideRepo = (path) => isAbsolute(path) || /^\.\.(\/|$)/.test(posix.normalize(path));

export function untrackedOutputLeg(planText, { repoRoot }) {
  const tasks = taskBlocks(planText, { stopAtPlanSection: true }).map(({ num, text }) =>
    ({ num, text, declared: untrackedOutput(text), files: [...extractFiles(filesFieldValue(text) ?? "")] }));
  const answer = ignoredByGit(repoRoot, tasks.flatMap((t) => t.files.filter((f) => !outsideRepo(f))));
  const findings = [];
  for (const { num, text, declared, files } of tasks) {
    const find = (message) => findings.push(`Task ${num}: ${message}`);
    if (!declared) {
      if (files.length && files.every((f) => answer?.ignored.has(f)))
        find(`git ignores every file it lists, so it would have nothing to commit — add ${UNTRACKED_LABEL} \`${files[0]}\``);
      continue;
    }
    if (declared.path === null) {
      find(`malformed ${UNTRACKED_LABEL} value "${declared.value}" — write one code span holding one path`);
      continue;
    }
    if (!files.includes(declared.path))
      find(`${UNTRACKED_LABEL} names ${declared.path}, which its **Files:** block does not list`);
    const evidenceClass = (fieldValue(text, "Evidence") ?? "").split(/\s+/)[0] || "none";
    if (evidenceClass !== "convention")
      find(`${UNTRACKED_LABEL} needs evidence class convention, not ${evidenceClass}`);
    for (const file of files) {
      if (outsideRepo(file)) find(`${file} is outside the repository`);
      else if (answer?.unchecked.has(file))
        find(`git cannot check whether ${file} is ignored, as with a path behind a symlinked directory or inside a submodule`);
      else if (answer && !answer.ignored.has(file)) find(`${file} is not ignored by git, so the task has something to commit — ignore that path, or drop the ${UNTRACKED_LABEL} line and commit it`);
    }
  }
  return { findings };
}
