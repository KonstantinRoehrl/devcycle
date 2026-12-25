#!/usr/bin/env node
// Says which commit a review of someone else's branch reads its conventions from, and which convention
// files the branch itself changes. playbooks/reviewing-code.md § Whose branch it is owns when it runs.
import { spawnSync } from "node:child_process";
import { posix } from "node:path";
import { gitOut } from "./commit-proof.mjs";
import { isMain } from "./is-main.mjs";
import { resolveRef, SHELL_UNSAFE } from "./review-risk.mjs";
import { runTaskScript, taskFlags, UsageError } from "./task-ledger.mjs";

// The categories of references/quality-criteria.md § Precedence item 1. Paths are matched lower-cased
// with each segment's leading dot dropped, because `**` never crosses a dot directory.
const CONVENTION_PATTERNS = Object.freeze([
  // contributor and architecture documents
  "**/{contributing,architecture}{,.md,.mdx,.rst,.adoc,.txt}",
  "**/contributing/**/*.{md,mdx,rst,adoc,txt}",
  // agent instructions
  "**/{claude,claude.local,agents,gemini,copilot-instructions}.md",
  "**/cursorrules",
  // decision records
  "**/{adr,adrs,decisions}/**/*.{md,mdx,rst,adoc,txt}",
  // style guides, coding standards and conventions
  "**/*{styleguide,style-guide,style_guide}*.{md,mdx,rst,adoc,txt}",
  "**/{styleguide,style-guide,style_guide}/**/*.{md,mdx,rst,adoc,txt}",
  "**/{code,coding}{-,_}{standards,style,guidelines,conventions}.{md,mdx,rst,adoc,txt}",
  "**/conventions.{md,mdx,rst,adoc,txt}",
  // linters and formatters
  "**/{eslintrc,eslintignore,prettierrc,prettierignore,stylelintrc,editorconfig,flake8,pylintrc,rubocop,clang-format,clang-tidy,swiftlint,swiftformat,markdownlint,yamllint,shellcheckrc}*",
  "**/{eslint,prettier,stylelint}.config.*",
  "**/{biome.json,biome.jsonc,ruff.toml,pyproject.toml,setup.cfg,tox.ini,rustfmt.toml,clippy.toml,golangci.yml,golangci.yaml,golangci.toml,analysis_options.yaml}",
  "**/{mypy.ini,pre-commit-config.yaml,checkstyle.xml,phpstan.neon}",
  // CI configuration
  "github/{workflows,actions}/**",
  "{circleci,buildkite}/**",
  "**/{gitlab-ci.yml,travis.yml,azure-pipelines.yml,bitbucket-pipelines.yml,jenkinsfile}",
]);

/** Whether a repo-relative path is one of the repo's convention files, or anything under a `.claude` directory. */
export function isConventionFile(path) {
  const segments = path.toLowerCase().split("/");
  const folded = segments.map((s) => s.replace(/^\./, "")).join("/");
  return segments.includes(".claude") || CONVENTION_PATTERNS.some((pattern) => posix.matchesGlob(folded, pattern));
}

// The branch chooses its paths, and a reviewer may splice a listed one into a command line or a charter.
const isUnsafePath = (path) => /\p{Cc}/u.test(path) || SHELL_UNSAFE.test(path);

// For the git queries that say "no" with exit 1: trimmed stdout, or null for that answer.
const gitAnswer = (cwd, args) => {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status === 0) return r.stdout.trim();
  if (r.status === 1) return null;
  throw new Error(`git ${args.join(" ")} failed: ${(r.stderr ?? "").trim() || r.error?.message || `exit ${r.status}`}`);
};

const isAncestor = (cwd, ancestor, descendant) => gitAnswer(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]) !== null;

const commitOf = (name, cwd) => {
  let spelling;
  try {
    spelling = resolveRef(name, cwd);
  } catch (error) {
    throw new UsageError(error.message);
  }
  return { spelling, sha: gitOut(cwd, ["rev-parse", "--verify", `${spelling}^{commit}`]).trim() };
};

// A local or remote-tracking branch's name without its namespace and remote; nothing for any other ref.
const branchName = (ref) => /^refs\/(?:heads|remotes\/[^/]+)\/(.+)$/.exec(ref)?.[1];

// The name test is for a rewritten branch: the checkout still holds its old commits, which the new tip no longer shares.
function holdsBranch(cwd, baseTip, branch) {
  const head = gitOut(cwd, ["rev-parse", "--verify", "HEAD"]).trim();
  if (isAncestor(cwd, head, baseTip)) return false;
  const shared = gitAnswer(cwd, ["merge-base", "--all", head, branch.sha])?.split("\n") ?? [];
  if (shared.some((commit) => !isAncestor(cwd, commit, baseTip))) return true;
  const current = gitAnswer(cwd, ["symbolic-ref", "-q", "HEAD"]);
  const reviewed = branchName(gitOut(cwd, ["rev-parse", "--symbolic-full-name", branch.spelling]).trim());
  if (!current || !reviewed) return false;
  const upstream = gitOut(cwd, ["for-each-ref", "--format=%(upstream)", current]).trim();
  return [current, upstream].some((ref) => branchName(ref) === reviewed);
}

const STATUS = Object.freeze({ A: "added", D: "deleted" });

/** The base's convention files, the ones the branch changes, and whether this checkout holds the branch's work. */
export function reviewConventions({ base, branch, cwd = process.cwd() }) {
  const baseTip = commitOf(base, cwd).sha;
  const reviewed = commitOf(branch, cwd);
  let mergeBase;
  try {
    mergeBase = gitOut(cwd, ["merge-base", baseTip, reviewed.sha]).trim();
  } catch (error) {
    throw new Error(`no merge base between "${base}" and "${branch}": unrelated histories, or a shallow clone (${error.message})`);
  }
  const atBase = gitOut(cwd, ["ls-tree", "-r", "--full-tree", "--name-only", "-z", baseTip])
    .split("\0").filter((path) => path && isConventionFile(path));
  // -z output alternates a status letter and its path.
  const fields = gitOut(cwd, ["diff", "--name-status", "-z", "--no-renames", "--no-relative", mergeBase, reviewed.sha]).split("\0");
  const changed = [];
  for (let i = 0; i + 1 < fields.length; i += 2)
    if (isConventionFile(fields[i + 1])) changed.push({ path: fields[i + 1], status: STATUS[fields[i]] ?? "changed" });
  changed.sort((a, b) => (a.path < b.path ? -1 : 1));
  const unsafe = [...new Set([...atBase, ...changed.map((c) => c.path)].filter(isUnsafePath))].sort();
  return {
    ref: baseTip,
    files: atBase.filter((path) => !isUnsafePath(path)).sort(),
    changed: changed.filter((c) => !isUnsafePath(c.path)),
    unsafe,
    checkedOut: holdsBranch(cwd, baseTip, reviewed),
  };
}

if (isMain(import.meta.url, process.argv[1])) {
  runTaskScript("review-conventions", () => {
    const flags = taskFlags(process.argv.slice(2), { "--base": "value", "--branch": "value" }, ["--base", "--branch"]);
    return reviewConventions({ base: flags["--base"], branch: flags["--branch"] });
  });
}
