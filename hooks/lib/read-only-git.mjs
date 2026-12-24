// Which git subcommands, with which options, only read (#165, #677), for hooks/block-destructive-git.mjs,
// which adds its own rules for `add -N`, `config`, `remote`, `reflog` and `--output`. A subcommand that
// reads in one form and writes in another is matched against the options that keep it reading, so an
// unknown or abbreviated option is never read-only.
const ALWAYS = new Set([
  "diff", "log", "show", "status", "blame", "rev-parse", "ls-files", "ls-tree", "cat-file",
  "describe", "grep", "shortlog", "merge-base", "rev-list", "name-rev", "for-each-ref",
  "diff-tree", "diff-index", "symbolic-ref", "whatchanged", "check-ignore", "show-ref",
]);

// A name after one of these selects what to list; without one, `git branch x` and `git tag x` create x.
const SELECTS = new Set(["--list", "--contains", "--no-contains", "--merged", "--no-merged", "--points-at"]);
const LISTS = new Set([
  "--sort", "--format", "--column", "--no-column", "--color", "--no-color", "--ignore-case", "--omit-empty",
]);
const TAKES_A_VALUE = new Set(["--sort", "--format"]);
const LISTINGS = {
  branch: { options: new Set([...LISTS, "--all", "--remotes", "--verbose", "--abbrev", "--no-abbrev"]), short: /^-[arvil]+$/ },
  tag: { options: LISTS, short: /^-(?:[il]+|n\d*)$/ },
};
function onlyLists(sub, args) {
  if (sub === "branch" && args.length === 1 && args[0] === "--show-current") return true;
  const { options, short } = LISTINGS[sub];
  let selects = false;
  let names = 0;
  for (let k = 0; k < args.length; k += 1) {
    const name = args[k].split("=")[0];
    if (!args[k].startsWith("-")) names += 1;
    else if (SELECTS.has(name)) selects = true;
    else if (short.test(args[k])) selects ||= args[k].includes("l");
    else if (!options.has(name)) return false;
    else if (TAKES_A_VALUE.has(args[k])) k += 1;
  }
  return names === 0 || selects;
}

const onlyListsWorktrees = ([verb, ...options]) =>
  verb === "list" && options.every((option) => ["-v", "--verbose", "--porcelain", "-z"].includes(option));

// `tar.<format>.command` runs through the shell, so only git's own formats and no `-c` override pass.
// Its zip is left out: `unzip` unpacks into the current directory unless told otherwise, and the git
// guard watches only `tar` for that.
const ARCHIVE_FORMATS = new Set(["tar", "tgz", "tar.gz"]);
const CONFIGURES = /^(?:-c|--config-env|--exec-path)/;
function archivesToStdout(args, globals) {
  if (globals.some((option) => CONFIGURES.test(option))) return false;
  for (let k = 0; k < args.length; k += 1) {
    if (!args[k].startsWith("-") || args[k] === "--") continue;
    if (args[k].startsWith("--format")) {
      if (!ARCHIVE_FORMATS.has(args[k] === "--format" ? args[k += 1] : args[k].slice("--format=".length))) return false;
    } else if (args[k] === "--prefix") k += 1;
    else if (!/^(?:--prefix=.*|--verbose|-v|--list|-l|--worktree-attributes|-\d)$/.test(args[k])) return false;
  }
  return true;
}

/**
 * Whether `git <globals> <sub> <args>` only reads, every word already free of quotes.
 * @param {string|undefined} sub
 * @param {string[]} args the words after the subcommand, redirections dropped
 * @param {string[]} [globals] the words between `git` and the subcommand
 */
export function onlyReads(sub, args, globals = []) {
  if (ALWAYS.has(sub)) return true;
  if (sub === "branch" || sub === "tag") return onlyLists(sub, args);
  if (sub === "worktree") return onlyListsWorktrees(args);
  return sub === "archive" && archivesToStdout(args, globals);
}

// Every other git command an agent might name in code. A word after `git` that is neither one of these
// nor read-only is prose or a variable, not a command the guard can judge.
const WRITES = new Set([
  "add", "am", "apply", "archive", "bisect", "branch", "checkout", "checkout-index", "cherry-pick", "clean", "clone",
  "commit", "commit-tree", "config", "fetch", "filter-branch", "gc", "init", "merge", "mv", "notes", "prune", "pull",
  "push", "read-tree", "rebase", "reflog", "remote", "replace", "reset", "restore", "revert", "rm", "sparse-checkout",
  "stash", "submodule", "switch", "tag", "update-index", "update-ref", "worktree", "write-tree",
]);
export const isGitCommand = (word) => ALWAYS.has(word) || WRITES.has(word);
