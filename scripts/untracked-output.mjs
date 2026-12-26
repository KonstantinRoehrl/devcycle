// A plan task whose only output git ignores (a verdict, a note): no commit can carry it, so the plan
// has to say which file proves the task.
import { spawnSync } from "node:child_process";
import { isAbsolute, posix } from "node:path";
import { extractFiles, fieldValue, filesFieldValue, taskBlocks, UNTRACKED_LABEL, untrackedOutput } from "./task-files.mjs";

export function ignoredByGit(root, paths) {
  const git = (args, input) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8", input });
  const inside = git(["rev-parse", "--is-inside-work-tree"]);
  if (inside.status !== 0 || inside.stdout.trim() !== "true") return null;
  // Never --no-index: it reports a tracked file an ignore rule matches, which a commit does carry.
  const r = git(["check-ignore", "-z", "--stdin"], paths.map((path) => `${path}\0`).join(""));
  // 1 is "none ignored". Anything higher is about a path, since the work tree was checked above.
  if (r.status !== 0 && r.status !== 1)
    throw new Error(`git check-ignore failed: ${(r.stderr ?? "").trim() || r.error?.message || `exit ${r.status}`}`);
  return new Set(r.stdout.split("\0").filter(Boolean));
}

// git fails the whole call on a path outside the repository, so none is ever passed to it.
const outsideRepo = (path) => isAbsolute(path) || /^\.\.(\/|$)/.test(posix.normalize(path));

export function untrackedOutputLeg(planText, { repoRoot }) {
  const tasks = taskBlocks(planText, { stopAtPlanSection: true }).map(({ num, text }) =>
    ({ num, text, declared: untrackedOutput(text), files: [...extractFiles(filesFieldValue(text) ?? "")] }));
  const ignored = ignoredByGit(repoRoot, tasks.flatMap((t) => t.files.filter((f) => !outsideRepo(f))));
  const findings = [];
  for (const { num, text, declared, files } of tasks) {
    const find = (message) => findings.push(`Task ${num}: ${message}`);
    if (!declared) {
      if (files.length && files.every((f) => ignored?.has(f)))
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
      else if (ignored && !ignored.has(file)) find(`${file} is not ignored by git, so the task has something to commit`);
    }
  }
  return { findings };
}
