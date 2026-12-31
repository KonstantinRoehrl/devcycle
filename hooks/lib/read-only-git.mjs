// Which git subcommands, with which options, only read (#165, #677), for hooks/block-destructive-git.mjs,
// which adds its own rules for `add -N` and `git grep -O`; the forms of `config`, `remote` and `reflog`, the
// `--output` check, the assignments that make git run a command and the reading form a refusal names are here
// too. A subcommand that reads in one form and writes in another is matched against the options that keep it
// reading, so an unknown or abbreviated option is never read-only; `stash` reads behind `list` or `show` alone.
const ALWAYS = new Set([
  "diff", "log", "show", "status", "blame", "rev-parse", "ls-files", "ls-tree", "cat-file",
  "describe", "grep", "shortlog", "merge-base", "rev-list", "name-rev", "for-each-ref",
  "diff-tree", "diff-index", "whatchanged", "check-ignore", "show-ref",
  "version", "range-diff", "diff-files", "cherry", "show-branch", "count-objects", "verify-commit",
  "check-ref-format",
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
export const CONFIGURES = /^(?:-c|--config-env|--exec-path)/;
// `-o` picks the format by the file's name, so only a name that means one of those passes.
const ARCHIVE_FILE = /\.(?:tar|tgz|tar\.gz)$/;
function onlyPacks(args, globals) {
  if (globals.some((option) => CONFIGURES.test(option))) return false;
  for (let k = 0; k < args.length; k += 1) {
    if (!args[k].startsWith("-") || args[k] === "--") continue;
    if (args[k].startsWith("--format")) {
      if (!ARCHIVE_FORMATS.has(args[k] === "--format" ? args[k += 1] : args[k].slice("--format=".length))) return false;
    } else if (args[k] === "-o") {
      if (!ARCHIVE_FILE.test(args[k += 1] ?? "")) return false;
    } else if (args[k] === "--prefix") k += 1;
    else if (!/^(?:--prefix=.*|--verbose|-v|--list|-l|--worktree-attributes|-\d)$/.test(args[k])) return false;
  }
  return true;
}

// `--upload-pack`, `--exec` and any short form of them run a command, and so may an address (`ext::…`), so a remote is
// named plainly and each option is one of these.
const LS_REMOTE_READS = /^(?:-[hbtq]|--(?:heads|branches|tags|refs|quiet|exit-code|get-url|symref)|--sort=[\w:-]+)$/;
function onlyListsARemote(args) {
  const options = args.filter((arg) => arg.startsWith("-"));
  const [remote = "origin"] = args.filter((arg) => !arg.startsWith("-"));
  return options.every((option) => LS_REMOTE_READS.test(option)) && /^\w[\w.-]*$/.test(remote);
}

// One name is read; a second one, or -d, writes.
const SYMBOLIC_REF_READS = new Set(["-q", "--quiet", "--short", "--recurse", "--no-recurse"]);
const readsSymbolicRef = (args) =>
  args.filter((arg) => !arg.startsWith("-")).length === 1 && args.every((arg) => !arg.startsWith("-") || SYMBOLIC_REF_READS.has(arg));

// `git config` reads behind an action that reads, given before a name or `--` (`config -- a.b --list` sets
// a.b), or with no action and one name that is the last word: git reads no option behind a name, so whatever
// follows, `--global` too, is the value to set. That name holds a dot, which `edit` and `list`, commands to a
// newer git, do not, and no word there is filled in by the shell, which could add the value. Every other option
// must be one that picks the file, the type or the output.
const CONFIG_ACTIONS = new Set(["--get", "--get-all", "--get-regexp", "--list", "-l"]);
const CONFIG_PICKS = new Set(["--global", "--system", "--local", "--worktree", "--show-origin", "--show-scope", "--null", "-z", "--name-only",
  "--includes", "--no-includes", "--fixed-value", "--no-type", "--bool", "--int", "--bool-or-int", "--bool-or-str", "--path", "--expiry-date"]);
const CONFIG_PICKS_VALUE = new Set(["--file", "-f", "--blob", "--type", "--default"]);
function readsConfig(args) {
  let reads = false;
  const names = []; // where each positional word stands
  for (let k = 0; k < args.length; k += 1) {
    const [name, value] = args[k].split(/=(.*)/s);
    if (args[k] === "--") return reads;
    if (!args[k].startsWith("-")) names.push(k);
    else if (CONFIG_ACTIONS.has(args[k])) reads ||= !names.length;
    else if (CONFIG_PICKS_VALUE.has(name)) k += value === undefined ? 1 : 0;
    else if (!CONFIG_PICKS.has(args[k])) return false;
  }
  return reads || (names.length === 1 && names[0] === args.length - 1 && args[names[0]].includes(".") && !args.some((arg) => FILLED_IN.test(arg)));
}
const SETTINGS_READS = {
  config: readsConfig,
  remote: (args) => args.length === 0 || args[0] === "show" || args[0] === "get-url" || (args.length === 1 && args[0] === "-v"),
  // An option in front leaves git no subcommand to find: what follows is read as its log's.
  reflog: (args) => args.length === 0 || args[0] === "show" || args[0].startsWith("-"),
};
/** Whether a `config`, `remote` or `reflog` only reads, its words free of quotes. */
export const onlyReadsSettings = (sub, args) => Object.hasOwn(SETTINGS_READS, sub) && SETTINGS_READS[sub](args);

/** The forms that read, of a subcommand that also writes, as a refusal names them. */
export const READING_FORMS = {
  branch: "`git branch -a` and `git branch --list <pattern>` list",
  tag: "`git tag -l <pattern>` lists",
  worktree: "`git worktree list` reads",
  "symbolic-ref": "`git symbolic-ref <name>` reads",
  archive: "`git archive <tree>` to standard output reads, and `git archive -o <file>.tar <tree>` passes",
  "ls-remote": "`git ls-remote <remote>` reads, the remote named as in `git remote`",
  config: "`git config --get <name>` and `git config --list` read",
  remote: "`git remote`, `git remote -v` and `git remote show <name>` read",
  reflog: "`git reflog` and `git reflog show` read",
  stash: "`git stash list` and `git stash show` read",
};

/** What the shell fills in: an expansion, a substitution (the guard's `\u0001` stands for one), a glob, a leading `~` or a brace list. */
export const FILLED_IN = /[$`*?[\u0001]|^~|\{[^}]*(?:,|\.\.)/;

// Text in quotes or behind a backslash is fixed, so only its word characters, dashes and dots are kept.
const FIXED_TEXT = /\\([\s\S])|'([^']*)'|"((?:[^"\\$`]|\\[\s\S])*)"/g;
/**
 * Whether a word the shell fills in, as typed, can only be a path: a glob, brace list or `~` behind fixed text
 * that is no dash, or in front of an extension, which no option git takes ends in. A variable or a substitution
 * may be split into any word.
 */
export function isOnlyAPath(word) {
  const shape = word.replace(/\)+$/, "").replace(FIXED_TEXT, (_, escaped, single, double) => (escaped ?? single ?? double).replace(/[^\w.-]/g, "="));
  return !/[$`"'\u0001]/.test(shape) && (/^[^-*?[{]/.test(shape) || (!shape.startsWith("-") && /\.\w+$/.test(shape)));
}

/** An argument without its quotes and a glued closing group, its path kept: `--exclude=/-n` is not `-n`. */
export const normalizeArg = (token) => token.replace(/['"\\]/g, "").replace(/[)}]+$/, "");

// Asked of the word without the quotes (`$'…'` and `$"…"` too) and the closer the shell may drop, so a
// spelling can only add a refusal.
const namesOutput = (arg) => /^--output(?:=|$)/.test(normalizeArg(arg.replace(/\$(?=['"])/g, "")));
// `git grep` has no `--output`, so it writes nothing; the word still passes there only where it is surely
// the value of `-e` or `-f`, or a word behind `--`.
function grepMayReadOutput(args) {
  const filled = args.findIndex((arg) => FILLED_IN.test(arg));
  const end = args.indexOf("--");
  return args.some((arg, k) => namesOutput(arg) && ((filled !== -1 && filled < k) || (!["-e", "-f"].includes(args[k - 1]) && (end === -1 || k < end))));
}
// `--output` makes a git that prints a diff write a file. It is no option behind `--` or as the value of
// `-S`, `-G`, `--grep` or `--author`, and only `diff` and `log` are read that far. A word counts only when typed
// exactly so, for a quote, a backslash or a closer may be part of what git receives (`'-S)'`). Such a value
// counts only where every option in front is one of these or takes no word: `git log` removes `-L <range>`,
// `--decorate-refs <p>`, `-q`, `--source` and more before it parses the rest, so words that are not neighbours as
// typed can be neighbours for git. `--` needs no such limit, as git looks for it before it parses the rest, but
// behind an option it may be that option's value (`git log -L --`). A word the shell fills in may be empty or any
// option: behind one, nothing ends the reading.
const OUTPUT_PAST = new Set(["diff", "log"]);
export const TAKES_THE_NEXT_WORD = new Set(["--grep", "--author", "-S", "-G"]);
/** Flags that take no next word, none of them one that `git log` removes. */
export const TAKES_NO_WORD = new Set(["--oneline", "-p", "--patch", "--stat", "--numstat", "--shortstat", "--name-only", "--name-status",
  "--summary", "--raw", "--all", "--no-merges", "--merges", "--first-parent", "--reverse", "--graph", "--follow", "-i", "-E", "-F",
  "--regexp-ignore-case", "--extended-regexp", "--fixed-strings", "--pickaxe-all", "--pickaxe-regex", "--color", "--no-color", "--cached", "--staged"]);
const GLUED_VALUE = /^(?:--[a-z][\w-]*=|-n?\d|-U\d)/;
/** Whether a git may write a file for an `--output` among these words, each as typed. */
export function writesOutput(sub, args) {
  if (sub === "grep") return grepMayReadOutput(args);
  let unsure = !OUTPUT_PAST.has(sub);
  let neighbours = true; // whether git sees the words so far as typed
  for (let k = 0; k < args.length; k += 1) {
    if (namesOutput(args[k])) return true;
    unsure ||= FILLED_IN.test(args[k]);
    if (unsure) continue;
    if (args[k] === "--" && !normalizeArg(args[k - 1] ?? "").startsWith("-")) return false;
    if (neighbours && TAKES_THE_NEXT_WORD.has(args[k]) && !FILLED_IN.test(args[k + 1] ?? "")) {
      k += 1;
      neighbours = !normalizeArg(args[k] ?? "").startsWith("-");
    } else neighbours &&= !normalizeArg(args[k]).startsWith("-") || TAKES_NO_WORD.has(args[k]) || GLUED_VALUE.test(args[k]);
  }
  return false;
}

// The variables git reads that make it run nothing, whatever they hold; a pager runs unless it is `cat`.
const INERT_VARIABLES = new Set(["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_LITERAL_PATHSPECS", "GIT_CEILING_DIRECTORIES", "GIT_OPTIONAL_LOCKS",
  "GIT_TERMINAL_PROMPT"]);
/** An assignment word, an appending (`X+=`) or indexed (`X[a[0]]=`) one included: its name and value. */
export const ASSIGNMENT = /^([A-Za-z_]\w*)(?:\[.*?\](?=\+?=))?\+?=(.*)$/s;
/** Whether an assignment, free of quotes, may make a read-only git run a command. */
export function mayRunACommand(assignment) {
  const [, name, value] = ASSIGNMENT.exec(assignment) ?? [];
  if (name === "PAGER" || name === "GIT_PAGER") return value !== "" && value !== "cat";
  return name !== undefined && name.startsWith("GIT_") && !INERT_VARIABLES.has(name);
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
  if (sub === "symbolic-ref") return readsSymbolicRef(args);
  // `-?` is the guard's mark for words it cannot read.
  if (sub === "stash") return (args[0] === "list" || args[0] === "show") && !args.includes("-?");
  if (sub === "ls-remote") return onlyListsARemote(args);
  return sub === "archive" && onlyPacks(args, globals);
}

// Every other git command an agent might name in code. A word after `git` that is neither one of these
// nor read-only is prose or a variable, not a command the guard can judge.
const WRITES = new Set([
  "add", "am", "apply", "archive", "bisect", "branch", "checkout", "checkout-index", "cherry-pick", "clean", "clone",
  "commit", "commit-tree", "config", "fetch", "filter-branch", "gc", "init", "merge", "mv", "notes", "prune", "pull",
  "push", "read-tree", "rebase", "reflog", "remote", "replace", "reset", "restore", "revert", "rm", "sparse-checkout",
  "ls-remote", "stash", "submodule", "switch", "symbolic-ref", "tag", "update-index", "update-ref", "worktree", "write-tree",
]);
export const isGitCommand = (word) => ALWAYS.has(word) || WRITES.has(word);
