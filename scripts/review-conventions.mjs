#!/usr/bin/env node
// Says which commit a review of someone else's branch reads its conventions from, and which convention
// files the branch itself changes. playbooks/reviewing-code.md § Whose branch it is owns when it runs.
import { spawnSync } from "node:child_process";
import { posix } from "node:path";
import { gitOut } from "./commit-proof.mjs";
import { isMain } from "./is-main.mjs";
import { resolveRef } from "./review-risk.mjs";
import { runTaskScript, taskFlags, UsageError } from "./task-ledger.mjs";

// The categories of references/quality-criteria.md § Precedence item 1. Paths are matched lower-cased
// with each segment's leading dot dropped, because `**` never crosses a dot directory.
const CONVENTION_PATTERNS = Object.freeze([
  // contributor and architecture documents
  "**/{contributing,architecture}{,.md,.mdx,.rst,.adoc,.txt}",
  // agent instructions
  "**/{claude,claude.local,agents}.md",
  // decision records
  "**/{adr,adrs,decisions}/**/*.{md,mdx,rst,adoc,txt}",
  // style guides
  "**/*{styleguide,style-guide,style_guide}*.{md,mdx,rst,adoc,txt}",
  "**/{styleguide,style-guide,style_guide}/**/*.{md,mdx,rst,adoc,txt}",
  // linters and formatters
  "**/{eslintrc,eslintignore,prettierrc,prettierignore,stylelintrc,editorconfig,flake8,pylintrc,rubocop,clang-format,clang-tidy,swiftlint,swiftformat,markdownlint}*",
  "**/{eslint,prettier,stylelint}.config.*",
  "**/{biome.json,biome.jsonc,ruff.toml,pyproject.toml,setup.cfg,tox.ini,rustfmt.toml,clippy.toml,golangci.yml,golangci.yaml,golangci.toml,analysis_options.yaml}",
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

const isAncestor = (cwd, ancestor, descendant) => {
  const r = spawnSync("git", ["-C", cwd, "merge-base", "--is-ancestor", ancestor, descendant], { encoding: "utf8" });
  if (r.status === 0) return true;
  if (r.status === 1) return false;
  throw new Error(`git merge-base --is-ancestor failed: ${(r.stderr ?? "").trim() || r.error?.message || `exit ${r.status}`}`);
};

const commitOf = (name, cwd) => {
  let ref;
  try {
    ref = resolveRef(name, cwd);
  } catch (error) {
    throw new UsageError(error.message);
  }
  return gitOut(cwd, ["rev-parse", "--verify", `${ref}^{commit}`]).trim();
};

const STATUS = Object.freeze({ A: "added", D: "deleted" });

/** The base's convention files, the ones the branch changes, and whether this checkout holds the branch's work. */
export function reviewConventions({ base, branch, cwd = process.cwd() }) {
  const baseTip = commitOf(base, cwd);
  const branchTip = commitOf(branch, cwd);
  let mergeBase;
  try {
    mergeBase = gitOut(cwd, ["merge-base", baseTip, branchTip]).trim();
  } catch (error) {
    throw new Error(`no merge base between "${base}" and "${branch}": unrelated histories, or a shallow clone (${error.message})`);
  }
  const files = gitOut(cwd, ["ls-tree", "-r", "--full-tree", "--name-only", "-z", baseTip])
    .split("\0").filter((path) => path && isConventionFile(path)).sort();
  // -z output alternates a status letter and its path.
  const fields = gitOut(cwd, ["diff", "--name-status", "-z", "--no-renames", "--no-relative", mergeBase, branchTip]).split("\0");
  const changed = [];
  for (let i = 0; i + 1 < fields.length; i += 2)
    if (isConventionFile(fields[i + 1])) changed.push({ path: fields[i + 1], status: STATUS[fields[i]] ?? "changed" });
  changed.sort((a, b) => (a.path < b.path ? -1 : 1));
  const head = gitOut(cwd, ["rev-parse", "--verify", "HEAD"]).trim();
  const checkedOut = !isAncestor(cwd, head, baseTip) && (isAncestor(cwd, head, branchTip) || isAncestor(cwd, branchTip, head));
  return { ref: baseTip, files, changed, checkedOut };
}

if (isMain(import.meta.url, process.argv[1])) {
  runTaskScript("review-conventions", () => {
    const flags = taskFlags(process.argv.slice(2), { "--base": "value", "--branch": "value" }, ["--base", "--branch"]);
    return reviewConventions({ base: flags["--base"], branch: flags["--branch"] });
  });
}
