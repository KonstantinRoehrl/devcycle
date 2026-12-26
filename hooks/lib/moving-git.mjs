// Which git commands move a branch or destroy uncommitted work (#732), for hooks/block-destructive-git.mjs:
// the one set its cycle rule and its driver-lock rule share. Every word arrives free of quotes. git takes
// any unambiguous prefix of a long option, with or without a value behind `=`, so each is matched up to
// the `=` and from the shortest prefix git accepts.
export function isLongOption(arg, name, minLength = 1) {
  const [option] = arg.split("=", 1);
  return option.length >= 2 + minLength && `--${name}`.startsWith(option);
}

export function cleanIsDryRun(options) {
  let dryRun = false;
  for (let k = 0; k < options.length; k += 1) {
    const a = options[k];
    if (/^-[qifdxX]*e$/.test(a) || (isLongOption(a, "exclude") && !a.includes("="))) k += 1; // the pattern is the next word
    else if (/^-[qifdxX]*n/.test(a) || (isLongOption(a, "dry-run") && !a.includes("="))) dryRun = true; // git refuses it with a value
    else if (isLongOption(a, "no-dry-run", 4)) dryRun = false;
  }
  return dryRun;
}

const isOption = (word) => word.length > 1 && word.startsWith("-");
// `args` cut at the first `--`: the options and names in front of it, and the paths behind it.
function atDashDash(args) {
  const at = args.indexOf("--");
  const front = at === -1 ? args : args.slice(0, at);
  return { options: front.filter(isOption), names: front.filter((word) => !isOption(word)), paths: at === -1 ? [] : args.slice(at + 1), front };
}
const has = (options, short, ...longs) => options.some((option) => short?.test(option) || longs.some(([name, min]) => isLongOption(option, name, min)));

// A glob or a brace list. A ref name holds no `*?[` and starts with no `~`; a revision holds them only in a
// search, spelled with `^`, `:` or `@{`.
const GLOB = /[*?[]|\{[^}]*(?:,|\.\.)/;
const isNoCommit = (word) => word.startsWith("~") || (GLOB.test(word) && !/[\^:~]|@\{/.test(word));
// A word that is a path on disk, or one the shell or git matches against paths.
const namesAPath = (word, onDisk) => /^[:~]/.test(word) || GLOB.test(word) || onDisk(word);

// In a cluster the first letter that takes a value takes the rest of the word as it (`-minit`), so the
// next word is a value only where that letter ends the cluster.
const COMMIT_VALUE_NEXT = /^(?:-(?:(?![mFCctSu])[A-Za-z])*[mFCct]|--(?:message|file|author|date|template|reuse-message|reedit-message|fixup|squash|cleanup|trailer))$/;
function amends(front) {
  for (let k = 0; k < front.length; k += 1) {
    if (isLongOption(front[k], "amend", 2)) return true;
    if (COMMIT_VALUE_NEXT.test(front[k])) k += 1;
  }
  return false;
}

const autostashes = (minLength) => ({ options }) => has(options, null, ["autostash", minLength]);
const FORMS = {
  // Paths, or a second word, make a reset change the index only. A lone word that is a path does too: git
  // refuses one that is also a commit.
  reset({ options, names, paths }, onDisk) {
    if (has(options, null, ["hard", 1], ["merge", 2], ["keep", 1])) return true;
    // Patch mode changes only the index, from a commit too.
    if (has(options, /^-[A-Za-z]*p/, ["patch", 4]) && !has(options, null, ["no-patch", 4])) return false;
    const [first] = names;
    if (paths.length || names.length > 1 || first === undefined || first === "HEAD" || first === "@") return false;
    return has(options, null, ["soft", 1]) || !(onDisk(first) || isNoCommit(first));
  },
  // With -b or its kin the words name a branch and where it starts; without, a second word is a path.
  checkout({ options, names, paths }, onDisk) {
    // `--conflict` implies `--merge`.
    if (paths.length || has(options, /^-(?:(?!b)[A-Za-z])*[fBmp23]/, ["force", 1], ["merge", 1], ["conflict", 1], ["patch", 4], ["ours", 2], ["theirs", 2], ["pathspec-from-file", 5])) return true;
    if (has(options, /^-[A-Za-z]*[bdt]/, ["orphan", 2], ["detach", 1], ["track", 2])) return false;
    return names.length > 1 || (names.length === 1 && namesAPath(names[0], onDisk));
  },
  switch: ({ options }) => has(options, /^-(?:(?!c)[A-Za-z])*[fCm]/, ["force-create", 1], ["discard-changes", 2], ["merge", 1], ["conflict", 2]),
  restore: ({ options }) => !has(options, /^-(?:(?!s)[A-Za-z])*S/, ["staged", 2]) || has(options, /^-(?:(?!s)[A-Za-z])*W/, ["worktree", 1]),
  // `clean.requireForce` may be off in any config or through `-c`, so a missing `-f` proves nothing.
  clean: ({ front }) => !cleanIsDryRun(front),
  commit: ({ front }) => amends(front),
  branch: ({ options }) => has(options, /^-(?:(?!u)[A-Za-z])*[fDMC]/, ["force", 4]),
  rm: ({ options }) => !has(options, /^-[A-Za-z]*n/, ["cached", 1], ["dry-run", 1]) || has(options, null, ["no-cached", 4], ["no-dry-run", 4]),
  // Only rebase has `--autosquash` too, so the others take a shorter `--autostash`.
  rebase: autostashes(6),
  pull: autostashes(2),
  merge: autostashes(2),
  "update-ref": () => true,
  "read-tree": () => true,
  "checkout-index": () => true,
};

/** The subcommands whose options decide whether they are in the set, each with one that puts it there. */
export const DECIDING_OPTION = {
  reset: "--hard", checkout: "--force", switch: "--force", restore: "--worktree", clean: "--no-dry-run", commit: "--amend", branch: "-D", rm: "--no-cached",
  rebase: "--autostash", pull: "--autostash", merge: "--autostash",
};

/**
 * Whether `git <sub> <args>` moves a branch or destroys uncommitted work. Switching to or creating a
 * branch, rebasing and unstaging do not.
 * @param {string} sub
 * @param {string[]} args the words after the subcommand, redirections dropped
 * @param {(word: string) => boolean} onDisk whether a word names an existing path where the git runs
 */
export const movesOrDestroys = (sub, args, onDisk) => Object.hasOwn(FORMS, sub) && FORMS[sub](atDashDash(args), onDisk);

/** What a driver's lock forbids besides: switching, checking out and rebasing, a rebasing pull included. */
export function movesTheCheckout(sub, args) {
  if (sub === "switch" || sub === "checkout" || sub === "rebase") return true;
  return sub === "pull" && atDashDash(args).options.some((option) =>
    /^-(?:(?![sXS])[A-Za-z])*r/.test(option) || (isLongOption(option, "rebase", 3) && !/=(?:false|no|off|0)$/.test(option)));
}
