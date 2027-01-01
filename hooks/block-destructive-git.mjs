#!/usr/bin/env node
// PreToolUse Bash hook (#165): a guarded dispatch must never run a destructive git command
// against the shared checkout. Every devcycle agent is guarded unless exempt (#646); the agents
// carry a prose ban and references/evidence.md forbids `git stash`, but
// `tools:` still grants full Bash and nothing intercepts the call — prose is exactly what failed in
// the incident that destroyed an uncommitted round-2 diff. This is the structural backstop,
// mirroring hooks/block-main-thread-browser.mjs: origin is read from the hook input's agent_type
// (namespaced for a plugin agent, per docs/platform-notes.md § (e)); for a GUARDED dispatch origin
// a git invocation must reduce to an allowlisted read-only subcommand, or be `git --version` with no other
// word, or the call is denied. Of `worktree` only `list` is read-only, and no scratch checkout is an
// exception: the per-commit proof makes its own inside src/execute/task-commit.mjs, whose child processes a Bash-tool hook
// never sees. A dispatch that needs a clean tree unpacks `git archive` into a directory it names; a
// command that archives a commit and extracts a `tar` naming none is denied. One that tries a git behaviour does
// so in a throwaway repository a Node program makes, written outside the working tree (the system temp directory)
// by one Bash call and run by the next (`THROWAWAY`).
// Each denial is recorded as a guard-denial run-record row by hooks/lib/denial-row.mjs.
// `judgeCall` gives the verdict for one parsed hook input; run as the hook, `main` reads that input from
// stdin, prints the verdict and writes the row.
// Deny-on-ambiguity carries the safety within what the parser sees: a git it cannot confidently
// classify as read-only — a destructive subcommand,
// git behind a RECOGNIZED shell/exec wrapper (sh -c, xargs, eval, ssh, or a process/privilege/
// scheduling launcher in the bounded WRAPPERS set: setsid/sudo/exec/taskset/…), run by find's -exec
// or by an interpreter's -e/-c code, a `{ … }` group or `( … )` subshell, a substitution it cannot
// classify as read-only, an option that writes a file or chooses what git runs (`git diff
// --output=<file>`, `git -c`, `git grep -O`), or an assignment that can start a program
// (`GIT_EXTERNAL_DIFF=…`, `PAGER=…`, in front of it, or on a line that runs git in front of a command that
// runs others or exported, with its assignment or apart from it) — is denied,
// and so is any git in text the guard cannot parse. A command the guard cannot judge, because it fails on it or
// the text nests more than MAX_NESTING levels deep, is denied whether or not it names git (#731);
// `onFailure` in hooks/hooks.json covers a timeout or a guard that does not start. A substitution body is classified for a guarded dispatch
// (#276): `$(…)`, backticks, `<(…)`, `>(…)` and `=(…)` holding only read-only gits (and inert commands
// after one in a pipeline, or a `cd` before one) pass when their own text passes and their output is not run as code or
// made a git's command, subcommand or options (`$(git merge-base …)` as a read-only git's argument
// passes). The WRAPPERS
// set is a bounded launcher denylist: a git behind an UNLISTED head-position launcher is allowed, the
// accepted bound per the 2026-09-02 design spec's § Parser robustness. Shell reserved
// words and process substitution are NOT a bound: a head that is a reserved word (`if`, `!`,
// `for … do`, `while … do`, or the list of zsh's `for x (a b) cmd`) is stripped until the real command is
// reached, and `<(`/`>(` are denied
// like backticks and `$(` — that spec's rule is that a missed destructive command is not acceptable.
// Nor do `nocorrect`, `noglob`, `repeat <n>`, `coproc`, `X+=1` or `X[0]=1` in front of a command hide a
// git: a command is judged again with them dropped (#732, `stripLeading` owns how).
// A quoted heredoc body read by cat or tee, or that is the program of python or node, is text when
// nothing on its line could run it as shell (#677, `heredocText` owns the conditions, and what the
// guard cannot read there fails them). What cat or tee reads is never text beside a command that is not
// inert when one of its lines is itself a git that discards work, at its start or behind a separator, a
// reserved word, a launcher or an assignment; a guarded dispatch is denied that. Where two commands of a
// line or more run an interpreter or `npx`, program code (an interpreter's heredoc body, its `-c` or `-e`
// code, text handed to it by a pipe or a here-string, a heredoc that reaches a Python or JavaScript file)
// counts as starting processes whatever it says; otherwise a program starts them unless all it imports is
// on a short list of standard modules (hooks/lib/program-text.mjs). A Python or Node program that starts
// one running a git that discards work is denied, and so is a Perl or Ruby program naming such a git where
// a command starts (`qx{…}` and `%x{…}` are not seen), while a line that names Perl or Ruby is never text.
// Continued lines are joined before anything is read.
// No substitution and no backtick is a reason to refuse a line on which every git named anywhere, in quotes, comments and
// heredocs too, only reads and is read to its end (`namedGits`: its command is known to end where the reading stops, which
// none inside a quoted string is, bar one whose quote opens right in front of it), and no substitution's output may run
// as far as the guard reads the line (#865, `everyGitReads` owns the conditions, STATED BOUNDS names what gets past
// them): a command not known to run none of its words may run what it is handed, so one unknown to the guard keeps the
// line judged. Everywhere else both are judged as follows.
// A backtick the shell never runs (escaped, in single quotes, in a quoted heredoc's body) is text only on a plain
// line: no `$` the shell reads, no `(`, `)`, `{` or `}` outside quotes, and every command written as a name on
// `READS_AS_TEXT`, so no assignment, reserved word, redirection or path stands in front of one. The line also names
// no Perl, Ruby or PHP and writes no backtick behind `name[`, and the backtick is no argument of a script and is not
// piped into an interpreter (`inertBackticks`). Beside any git but a read-only one or `git add`, or a command with an
// option the guard does not know to run no text, the backtick stays judged. A line made only of commands that run no
// argument has its single-quoted text unread all the same, though zsh's `printf %d` evaluates a subscript there.
// `X=$(mktemp -d)` is read as the path it makes (#865), unless the line may make `mktemp` something else
// (`withNewDirectories`). A quoted heredoc is judged, whoever reads it, when another heredoc of its command holds a
// substitution, or any other one does and a pipe follows it (#807).
// Only what the shell can RUN is judged: on a line made entirely of commands that never run their
// arguments or input, a heredoc body fed to cat/tee (an unquoted one apart from a substitution
// naming git) and single-quoted text are data (#276, #284); quoted text a launcher, `.` or `source`
// runs as shell, what a pipeline prints into a bare shell, `.`, `source` or `xargs <shell>` (not a shell
// behind another launcher), and a value the line assigns and expands beside such a command, a `trap` or a
// variable as the command word, are judged as the commands they hold. On the main thread quoted text
// behind a launcher is judged only where the launcher reaches a shell (`reachesAShell` owns which do),
// and elsewhere the cycle, lock and push rules do not read a quoted message's words or a comment's as a
// git's arguments. On the main thread too, a heredoc that only becomes a commit, tag or note message, or a `gh`
// body, on standard input is text, quoted or not, what its substitutions run judged as commands; so is a
// quoted one a bare `cat` hands, inside `"$(…)"`, to the option that takes that text (`messageCommand` owns
// which commands take one). A launcher's own options and
// operands are read past to the command it runs, an interpreter's code included; a command word that is
// a substitution naming git (`$(which git)`) is read as git, and so is the variable `$GIT` as a command's first word (not behind a
// launcher); and `rtk` is a transparent launcher whose git is classified like any other, behind another
// launcher too.
// Scope is git, the `gh pr create` of the push policy below, plus two non-git rules: for the guarded origins
// below, no sleeping loop with nothing to bound it (hooks/lib/poll-guard.mjs owns which); and for those and the main thread of a
// cycle, no live `$(jobs -p)`, which is empty under zsh. Other non-git commands (tests, greps) are allowed.
// A cycle is active while a .devcycle/state.md above the call's cwd reports a stage other than done. Guarded by the allowlist: every
// devcycle agent (#646, below), and any other subagent (a call carrying `agent_id`) only while a cycle is active
// (#732). A call that is neither is the main thread, in a session started with `--agent` too. In a cycle
// it may not run `git stash`, push to a protected branch (or one the guard cannot resolve), or move a branch
// or destroy uncommitted work in the cycle's checkout (hooks/lib/moving-git.mjs owns that set; a git in
// another repository or in a worktree nested below the checkout is free). While a live driver lock sits
// beside the state file it may not do that to the checkout or a folder below it, nor switch, check out or
// rebase there. Under either, a git whose subcommand the guard cannot read is denied; so is a reset or
// clean whose options it cannot read, and in a cycle any other subcommand whose options decide (the same
// file lists them). A word the shell fills in counts as an option there unless it is double-quoted or can
// only be a path (`isOnlyAPath`), as what `xargs` reads straight from a git that prints file names can.
// What a substitution runs is judged there as the commands it holds, what it prints only where a shell runs
// it, and the line around it with the substitution as one word, so a commit message naming a hard reset
// passes.
// While the cycle's `gitPolicy` is `local-commits-only` (the state file's `knobs:` line, else the plugin
// option) devcycle pushes nothing on its own: the main thread's push or `gh pr create` of the cycle's checkout
// is put to the user (`permissionDecision: "ask"`) once nothing on the line is denied, each one named with its
// remote or repository and its branch as typed (`describePush`, `describePullRequest`), and a guarded
// dispatch's is denied.
// Under every `gitPolicy` the main thread of a cycle is asked the same way before a push that can destroy published
// work (#867): a plain force, a `+` refspec, a remote deletion (`--prune` too) and a tag that is moved or deleted,
// each named with what is lost (`pushLoss`). `--force-with-lease` to a topic branch is free. In a session the
// unattended driver started, which has nobody to ask, whatever would be asked is denied.
//
// STATED BOUNDS (deliberately not covered). This is a proportionate backstop against a cooperative
// dispatch running a plain destructive git, not a complete parser hardened against an adversary
// crafting evasions — the origins guarded here are Claude dispatches following a read-only contract,
// not a hostile shell. So the guard denies plain, quoted, wrapped, reserved-word and process-
// substitution spellings of a git it cannot classify as read-only — the process-substitution family
// is `<(`, `>(` and zsh's `=(` — and leaves these classes as ALLOW, each needing the shell itself to resolve: a shell EXPANSION
// that assembles the word `git` (`G=git; $G reset --hard`, `${x}git …`, `git${IFS}reset …`, zsh's
// `=git` EQUALS form), an ANSI-C `$'…'` body that spells it, the blank or separator in front of it or an
// option behind it with a numeric escape (`$'\x67it' …`), a script a variable or a positional parameter gets from `read`,
// `printf -v`, `set --` or a loop and the line then runs, a command kept in an array and run from it (`c=(git reset --hard); "${c[@]}"`),
// a `{ …; }` group, `if` or loop piped into a shell (`{ echo 'git reset --hard'; } | sh`), a pipe into a
// shell inside a heredoc that a shell runs, a shell FUNCTION or
// `case` label that hides it (`f(){ git reset; }; f`, `case x in *) git reset;; esac`, and so a `tar` in
// a `case` branch of the command itself), a
// metacharacter glued flush against a neighbour (`f(){`), and a git OBFUSCATED by a backslash or
// quote INSIDE a substitution (`` `gi\t reset` ``, `$(g\it reset)`) — the substitution detector is a
// raw-text `GIT_WORD` tripwire (git not glued to a word character, `-` or `.`), so it sees the plain spelling but not the broken-up one — and a script
// or git configuration that a heredoc writes and git itself then runs (an alias, `core.pager`), a
// script that `echo`/`printf` writes and a shell or an interpreter then runs (`echo 'git reset --hard' > s; sh s`),
// a read-only git's output being a writing option (trusted not to be, in the cooperative-dispatch
// model), repo content piped into a shell (`git show HEAD:x.sh | sh`, `| tee >(sh)`, already
// allowed), a heredoc with no line that is itself a discarding git which a script already on disk runs as
// shell (`cat > s <<'EOF' … node run-it.mjs s`) or which is written to a Python or JavaScript file, with
// that language's import in it, and then run by the line's only program, or which is run through a program
// whose generator is a file of another name, is read through `/dev/stdin` or is looped over with it under
// one command, a program that assembles a process call or a git
// command out of pieces, or a Node program that runs one through this project's own code imported by path,
// a variable the line does
// not assign in front of a script path (`node $S/x.mjs`, trusted to be a path), a named `npx` checker or
// test runner that loads the project's own code, zsh's short forms whose command stays part of the header (an
// arithmetic `for ((…))`, a loop list split over lines or holding `|` or `#` inside its parentheses, `if` or `while`
// with a `[[…]]` or `(…)` test), a glob
// qualifier held in a variable and run by `$~x` (only a driver's lock and a backtick read that), a variable or
// brace list that itself holds an
// option (`git archive "$F"`, `git diff {--output=x,HEAD}`), a `git grep -O` that the shell fills in through a glob or a variable
// (`git grep $X`; only the heredoc reading counts a variable that begins its word), a variable the session
// already exports that the line only reassigns (`PAGER=x; git log`), one that `read`, `printf -v` or a loop
// sets before an export, one that chooses which configuration
// git reads (`HOME`, `XDG_CONFIG_HOME`), a `tar -x -C` that names the checkout itself, a commit archive
// unpacked by another tool, from inside a program or by a later call,
// a substitution's output run as code by something the guard does not judge as a git —
// sent through a pipe (`echo $(git show HEAD:x.sh) | sh`), stored and run later
// (`X=$(git show HEAD:x.sh); eval "$X"`, `X=$(cat s); $X`), stored as a git's option
// (`O=$(cat s); git diff $O`, `set -- $(cat s); git diff "$@"`), written into a script the line then runs
// (`echo '$(cat s)' > t; sh t`), the whole of a script in quotes (`eval '$(cat s)'`), made by a Python or Node
// program in a heredoc, handed to a command in a script a heredoc writes to a file (only a command there is read), or
// run by an unlisted launcher or interpreter where it is what a reading git printed
// (`builtin eval $(git show HEAD:x.sh)`, `python3 <(git show HEAD:x.py)`), each allowed under
// the cooperative-dispatch model for the same reason as `git show HEAD:x.sh | sh` (#276), or
// devcycle's own task-dispatch.mjs rewritten before the call that feeds it a brief,
// which the Write tool or a second Bash call could write just as well. Closing any
// of these needs a shell-grade tokenizer, whose maintenance cost outweighs the evasion it stops for
// this threat model; if the origins ever stop being cooperative, that trade is what to revisit.
// Beside gits that only read, the condition above that drops the refusal for a substitution also misses these, accepted
// rather than closed, which cost most of what #865 set out to let through (docs/decisions/README.md, 2026-12-31): a git
// a substitution puts together in a heredoc whose shell the guard does not see (one behind a launcher other than `env`,
// `nice`, `time` or `timeout`, or named through `$SHELL`), in a quoted script for such a variable's shell, in front of
// further words of an `eval`, or in interpreter code on the command line; output a shell evaluates as arithmetic; a
// function that redefines a command known to run none of its words; an arithmetic shift taken for a heredoc; and
// `${!V:-git}` or `${=GIT:-git}` (docs/known-issues.md § Git guard).
// The main thread's rules leave more open than the allowlist does — an interpreter's code, a path or an
// option a quoted word holds in a variable, a file named like an option where only paths are expected, a
// relative or unreadable `cd` into the cycle's checkout (`cd ../..`), git settings that rebase or autostash, a pull
// request opened some way other than `gh pr create`: docs/known-issues.md § Git guard lists them.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { findStateFile } from "./lib/find-state-file.mjs";
import { cleanIsDryRun, DECIDING_OPTION, isLongOption, movesOrDestroys, movesTheCheckout } from "./lib/moving-git.mjs";
import { pollDenyTail, isPollLoop } from "./lib/poll-guard.mjs";
import { namedGits, processCause, SEPARATORS } from "./lib/program-text.mjs";
import { ASSIGNMENT, CONFIGURES, FILLED_IN, isGitCommand, isOnlyAPath, mayRunACommand, normalizeArg, onlyReads, onlyReadsSettings, READING_FORMS, writesOutput } from "./lib/read-only-git.mjs";
import { isProtectedBranch } from "../scripts/branch-names.mjs";
import { DRIVE_LOCK_REL, readLiveDriveLock } from "../src/execute/drive-lock.mjs";
import { isMain } from "../scripts/is-main.mjs";
import { gitIn } from "../src/core/git.mjs";
import { PLUGIN_ROOT } from "../src/core/plugin-root.mjs";
import { isPlainObject } from "../src/core/pure/plain-object.mjs";

// What one call is judged on. judgeCall sets each of these, and every other `let` of this module, before
// anything reads it, so one call leaves nothing behind for the next.
let input, agentType, cwd, stateFile, state, command;

// Guarded unless exempt (#646): every devcycle agent holds a read-only git contract, and three of them
// once held Bash outside a hand-kept list. An origin is devcycle's when it is `devcycle:<name>` — any name,
// so an agent added later arrives guarded — or the bare name of a file in this plugin's agents/
// directory, the spelling a session started with `--agent` carries (docs/platform-notes.md § (f)).
// Another plugin's `<plugin>:<name>` is never stripped to a bare name: that would guard an agent this
// plugin does not own. EXEMPT_AGENT_TYPES is the only way out, and it is empty: an entry needs a
// reason here and an edit to golden-path's every-Bash-agent test. Any other subagent is guarded only while
// a cycle is active, since it shares the checkout with the cycle's agents (#732).
const EXEMPT_AGENT_TYPES = [];
const PLUGIN_PREFIX = "devcycle:";
function devcycleAgentNames() {
  try {
    return readdirSync(join(PLUGIN_ROOT, "agents"))
      .filter((file) => file.endsWith(".md"))
      .map((file) => file.slice(0, -".md".length));
  } catch {
    return []; // no agents/ directory to read: only the namespaced spelling is recognised
  }
}
function isGuardedOrigin(origin) {
  if (origin === "") return false;
  const name = origin.startsWith(PLUGIN_PREFIX) ? origin.slice(PLUGIN_PREFIX.length) : devcycleAgentNames().includes(origin) ? origin : null;
  return name !== null && name !== "" && !EXEMPT_AGENT_TYPES.includes(name);
}
// The main thread keeps its git, since the coordinator legitimately commits, switches branches and merges.
// While a cycle is active it is refused a stash, which discards every in-flight implementer's uncommitted
// edits across the shared checkout (#235), a push to a protected branch, and whatever else moves a branch
// or destroys uncommitted work there (#732). The active cycle is read the way hooks/workload-sensor.mjs
// reads it: walk upward from the hook input's cwd for .devcycle/state.md and take its stage: line. No state
// file, a file without a stage row, or `stage: done` → not in a cycle. A row left empty counts as active,
// with its stage not recorded: a damaged state file must not switch the guard off (#763). A driver holding
// the checkout adds to what is refused (below).
let cycleStage, pushNeedsConsent, isSubagent, isDevcycleAgent, guarded, driveLock;
const cycleField = (pattern) => state.match(pattern)?.[1];
// While a driver runs unattended execution here, it holds .devcycle/drive.lock beside the state
// file, and the checkout is its: the main thread of every session in it — driven or the user's
// own — may not move the branch or destroy the tree. A lock whose holder is gone changes nothing.
// The holder comes back with `root`, the checkout it holds.
function liveDriveLock() {
  if (!stateFile) return null;
  const root = dirname(dirname(stateFile));
  try {
    const holder = readLiveDriveLock(root);
    return holder && { ...holder, root };
  } catch {
    return null;
  }
}

// A denial is `{ rule, subcommand, text }`: the row records the first two, the transcript shows the text.
// An agent's text forbids dressing the command up to get it past the guard (#716).
const NO_DISGUISE = "Do not split, encode or otherwise disguise the command to get past this guard: report the check as unverified and name the command.";
const denial = (text, { rule, subcommand = null }) =>
  ({ rule, subcommand, text: `${text}${guarded ? ` ${NO_DISGUISE}` : ""} command: ${command.slice(0, 200)}` });
// These agents have Bash and no Write tool (`tools:` in agents/).
const HAS_NO_WRITE_TOOL = /^(?:devcycle:)?(?:red-team-reviewer|spec-reviewer|on-device-driver)$/;
let dispatchName, subagentName;

// Every deny names its origin class and the offending spelling, so the transcript explains itself: a
// guarded dispatch is told what its allowlist forbids, the main thread which command tripped the
// cycle-scoped rule.
const denyReason = (guardedTail, mainThreadTail, mainThreadSubject = "git stash", which) =>
  denial(guarded
    ? isDevcycleAgent
      ? `devcycle: ${dispatchName} may not ${guardedTail}`
      : `devcycle: ${subagentName} may only read git while a devcycle cycle is active (stage: ${cycleStage}), so it may not ${guardedTail} Report what needs doing and leave the git work to the main session.`
    : `devcycle: main thread may not run ${mainThreadSubject} while a devcycle cycle is active (stage: ${cycleStage}) — ${mainThreadTail}`, which);

// The approved way to try a git behaviour (#742): the program's own git calls are out of a Bash hook's sight.
const THROWAWAY = "`git diff`, `git log` and `git show <commit>:<path>` read. Try a git behaviour in a throwaway repository: " +
  "a Node program that makes one with `mkdtempSync` and passes it as `cwd` to every git, written outside the working tree " +
  "(the system temp directory) by one Bash call holding only `cat > <file> <<'EOF'` and run by the next.";
// What gets past a refused wrapper or substitution is the git written without it, and only where that git
// passes on its own, so the text says which one does.
const droppedByAgent = (what) => `Write the command without the ${what}: a git that reads then passes. ${THROWAWAY}`;
const STASH_READS_ONLY = `of stash, only ${READING_FORMS.stash.replace(/ read$/, " pass")}.`;

// Command-LAUNCHERS that run their trailing arguments as a command, so a git after one is EXECUTED
// → deny-on-ambiguity when git appears. This is a bounded denylist (per the design's § Parser
// robustness): a head-position launcher NOT in this set is allowed — that is the accepted bound, not
// a backstopped case. There is no fallback that catches an unlisted launcher: the git-behind-wrapper
// check below only runs for a head in this set, so completeness of the set is what keeps a launched
// git from slipping through. A recognized wrapper hiding git, by contrast, is denied. The set is
// deliberately launchers only: commands that take `git` as a DATA argument (grep/echo/cat/rg/find/
// awk/sed) never execute it and MUST stay allowed, so a blanket "any segment containing a git token"
// is wrong. Covered: shell interpreters and exec/eval helpers (including the `exec` builtin), plus
// the common process/privilege/scheduling/sandbox launchers (setsid/sudo/doas/taskset/chrt/ionice/
// stdbuf/unshare/unbuffer/caffeinate/flock/strace/ltrace/proxychains/firejail/arch/chroot/runcon/
// catchsegv), `script`, and `ssh`, whose remote command can be this checkout's, that otherwise
// pass a destructive git straight through.
const WRAPPERS = new Set([
  "sh", "bash", "zsh", "dash", "eval", "exec", "xargs", "env", "command", "nice", "nohup", "time",
  "timeout", "watch", "setsid", "sudo", "doas", "taskset", "chrt", "ionice", "stdbuf", "unshare",
  "unbuffer", "caffeinate", "flock", "strace", "ltrace", "proxychains", "proxychains4", "firejail",
  "arch", "chroot", "runcon", "catchsegv", "ssh", "script",
]);
// Two more launchers, recognized by an option rather than by name alone: find with -exec and its
// kin runs the command that follows up to its `;` or `{} +`, and an interpreter given code on the
// command line can run any shell command from it (`perl -e 'system("git …")'`). A version suffix
// (`python3`, `perl5.34`) names the same interpreter.
const FIND_EXECS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const CODE_OPTIONS = new Map([
  ["perl", /^-[A-Za-z]*[eE]/], ["ruby", /^-[A-Za-z]*e/], ["python", /^-[A-Za-z]*c/],
  ["node", /^(?:-[A-Za-z]*[ep][A-Za-z]*|--eval|--print)(?:=|$)/],
]);
// Their options in front of the script that take the next word as a value, which is then no script. A
// short one does so only behind flags: in `-MDBI` or `-rtmpdir` its letters are a value already.
const INTERPRETER_VALUE_NEXT = new Map([
  ["perl", /^-[acfghlnpsStTuUvwWX]*I$/], ["ruby", /^(?:-[acdhlnpsSvwy]*[IrCE]|--encoding|--external-encoding|--internal-encoding)$/],
  ["python", /^(?:-[bBdEhiIOPqRsSuvVx]*[WX]|--check-hash-based-pycs)$/],
  ["node", /^(?:-r|-C|--require|--import|--loader|--experimental-loader|--conditions|--env-file|--env-file-if-exists|--input-type|--title|--test-(?:reporter|reporter-destination|name-pattern|skip-pattern|concurrency|timeout|shard)|--max-old-space-size)$/],
]);
const unversioned = (word) => normalizeHead(word).replace(/[\d.]+$/, "");
const namesInterpreter = (word) => CODE_OPTIONS.has(unversioned(word));
function runsCode(tokens) {
  const language = unversioned(tokens[0] ?? "");
  const option = CODE_OPTIONS.get(language);
  if (!option) return false;
  for (let k = 1; k < tokens.length && normalizeArg(tokens[k]).startsWith("-"); k += 1) {
    if (option.test(normalizeArg(tokens[k]))) return true;
    // A word starting with `-` is read as an option even where it is a value: skipping it could skip the code.
    if (INTERPRETER_VALUE_NEXT.get(language).test(normalizeArg(tokens[k])) && !normalizeArg(tokens[k + 1] ?? "").startsWith("-")) k += 1;
  }
  return false;
}
// The commands a find runs, each up to its `;` or `{} +`; none for any other command.
function findCommands(tokens) {
  const commands = [];
  if (normalizeHead(tokens[0] ?? "") !== "find") return commands;
  for (let k = 1; k < tokens.length; k += 1) {
    if (!FIND_EXECS.has(normalizeArg(tokens[k]))) continue;
    let end = k + 1;
    while (end < tokens.length && normalizeArg(tokens[end]) !== ";" && !(tokens[end] === "+" && tokens[end - 1] === "{}")) end += 1;
    commands.push(tokens.slice(k + 1, end));
    k = end;
  }
  return commands;
}
const launchesCommand = (tokens) => findCommands(tokens).length > 0 || runsCode(tokens);
// The words of code an interpreter runs, cut at its punctuation: `system("git` holds the word git.
const codeWords = (tokens) => tokens.flatMap((t) => t.replace(/['"\\]/g, "").split(/[^\w./-]+/)).filter(Boolean);

// A word the shell passes on exactly as written: nothing filled in outside its single quotes, or its
// double quotes holding none. Anything else may become any word, so the guard cannot read it.
function readableWord(token) {
  return !FILLED_IN.test(token.replace(/'[^']*'/g, "").replace(/"(?:[^"\\$`]|\\.)*"/g, ""));
}
// A word the shell passes on as one word: what it fills in sits inside double quotes, and not as a list
// (`"$@"`, `"${a[@]}"`, zsh's `"$=a"`). Such a word cannot turn into several, though it may still hold an
// option of its own (a stated bound).
function staysOneWord(token) {
  const unquoted = token.replace(/'[^']*'/g, "").replace(/"(?:[^"\\]|\\.)*"/g, (quoted) => (/\$@|\$\{[(=@]|\$[\^~]*=|\[@\]/.test(quoted) ? "$" : ""));
  return !FILLED_IN.test(unquoted);
}

// Normalize a command head to the bare command name so alternate spellings of the same binary all
// reduce to one token before classification (deny-on-ambiguity depends on this being total). First
// drop every quote and backslash the shell resolves in-word BEFORE it runs the command — `"git"`,
// `g"i"t`, `g''it`, `\git`, `gi\t`, `\g\i\t` all name git — then strip a leading/trailing run of
// grouping tokens a word split leaves glued to a group's edge (`(git`, `{git`, `stash)`,
// `git}`), then take the path basename (`/usr/bin/git`, `./git`). Removing a quote or backslash only
// ever makes MORE tokens reduce to `git`, never fewer, so it can add a deny but never drop one — and
// a genuinely different binary keeps its own name (`gitleaks` stays `gitleaks`, not `git`). The `$` of
// `$'…'` or `$"…"` goes with its quote, so `$'git'` is git too. What this does NOT resolve is an escape in
// an ANSI-C `$'…'` body or a shell expansion (`$G`, `${x}git`, `git${IFS}reset`): those need the shell
// itself and are the guard's stated bound below, not a backstopped case.
function normalizeHead(token) {
  let t = token.replace(/\$(?=['"])/g, "").replace(/['"\\]/g, "");
  t = t.replace(/^[({]+/, "").replace(/[)}]+$/, "");
  const slash = t.lastIndexOf("/");
  return slash === -1 ? t : t.slice(slash + 1);
}

// git's global options that take the next word as their value (git.c's handle_options; each also
// has a `--opt=<value>` spelling, which is one word).
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--attr-source"]);
// Where a git segment's subcommand sits, past git's global options, and the options on the way that
// choose the repository: the `-C` dirs, and the last `--git-dir` and `--work-tree` (each as typed).
function gitSubcommand(tokens) {
  const repo = { dirs: [], gitDir: undefined, workTree: undefined };
  let i = 1;
  while (i < tokens.length && normalizeArg(tokens[i]).startsWith("-")) {
    const option = normalizeArg(tokens[i]);
    const [name, joined] = option.startsWith("--") && option.includes("=")
      ? [option.slice(0, option.indexOf("=")), tokens[i].slice(tokens[i].indexOf("=") + 1)]
      : [option, undefined];
    const value = joined ?? tokens[i + 1] ?? "";
    if (name === "-C") repo.dirs.push(value);
    else if (name === "--git-dir") repo.gitDir = value;
    else if (name === "--work-tree") repo.workTree = value;
    i += GIT_VALUE_OPTIONS.has(option) ? 2 : 1;
  }
  return { i, repo };
}

// The words of one command as the shell splits them, quotes and escapes left on: a run of `(` that starts a
// word and a redirection each start a word of their own (`(X=1` opens a subshell, `tar>log` and `tar&>log`
// run tar), `$$` is one expansion, so a quote behind it opens a plain string, and a `#` that starts a word
// drops the rest as a comment. A quote left open comes out as a word of its own.
const WORD_PART = /\$\$|\$'(?:[^'\\]|\\[\s\S])*'|'[^']*'|"[^"\\]*(?:\\[\s\S][^"\\]*)*"|\\[\s\S]|[^ \t\n'"\\<>$&]+|&(?!>)|\$(?!')/.source;
const SHELL_WORD = new RegExp(`\\(+|\\d*(?:&>>?|<<<|<<-?|<>|<&|>&|>>|>\\||<|>)(?!\\()(?:${WORD_PART})*|(?:${WORD_PART})+|['"\\\\<>$&]`, "g");
function wordsOf(line) {
  const words = [];
  for (const [word] of line.matchAll(SHELL_WORD)) {
    if (word.startsWith("#")) break;
    words.push(word);
  }
  return words;
}
// The same rule for a `(` in words split at blanks.
const GLUED_OPENING = /^\(+(?=[^(])/;
const openGroups = (words) => words.flatMap((word) => {
  const opening = GLUED_OPENING.exec(word)?.[0];
  return opening === undefined ? [word] : [opening, word.slice(opening.length)];
});
// The words of a text split at the shell's blanks, those in quotes aside, each redirection left glued to
// its word. A quote left open comes out as a word of its own.
const BLANK_WORD = /(?:\$\$|\$'(?:[^'\\]|\\[\s\S])*'|'[^']*'|"[^"\\]*(?:\\[\s\S][^"\\]*)*"|\\[\s\S]|[^ \t\n'"\\$]+|\$(?!'))+|['"\\$]/g;
const quotedBlankWords = (text) => openGroups(text.match(BLANK_WORD) ?? []);
// A `}` closes a group only where one was opened; elsewhere bash hands it to git as a word.
// Tested once per call: a scan of the whole command per git in it would grow with the square of its length.
let groupCloser;
// Even inside a group bash hands git a `}` that follows an argument, and these write a ref of that name (#807).
// `git branch -a` and `-r` refuse a name. Only flags may stand with them, since such a word may also be the value
// of another option (`--format -a`).
const WRITES_THE_REF_IT_NAMES = new Set(["branch", "tag", "symbolic-ref"]);
const LISTS_BRANCHES = /^(?:-[arvq]*[ar][arvq]*|--all|--remotes)$/;
// A long option with its value joined to it takes no other word.
const FLAG_OR_CLOSER = /^(?:-[arvq]+|--all|--remotes|--list|--verbose|--[\w-]+=.*|[)}]+)$/;
function closerBehind(sub, words) {
  const lists = sub === "branch" && words.some((word) => LISTS_BRANCHES.test(word)) && words.every((word) => FLAG_OR_CLOSER.test(word));
  const writes = WRITES_THE_REF_IT_NAMES.has(sub) && !lists;
  return writes ? /^\)+$/ : groupCloser;
}
// Whether the git at tokens[0] with its subcommand at tokens[i] only reads (hooks/lib/read-only-git.mjs).
// `typed`: the words are typed at a shell, not literals of a program's argument list. There a word the
// shell fills in may be any option, so a subcommand that reads only in some forms refuses it, and a `)`
// or `}` behind the last argument may close a group. Anywhere else either is a word.
function gitOnlyReads(tokens, i, typed = true) {
  const raw = withoutRedirections(wordsOf(tokens.slice(i + 1).join(" ")));
  const closer = closerBehind(normalizeHead(tokens[i] ?? ""), raw);
  while (typed && closer.test(raw.at(-1) ?? "")) raw.pop();
  const words = raw.map(normalizeArg);
  // Behind a quote left open the words cannot be read, so a word no list accepts is added.
  if (raw.includes('"') || raw.includes("'") || (typed && !raw.every(staysOneWord))) words.push("-?");
  return onlyReads(normalizeHead(tokens[i] ?? ""), words, tokens.slice(1, i).map(normalizeArg));
}

// Whether the words read for a git are the ones the shell passes it. A read-only substitution is cut out
// of the text before they are read, and a redirection, a zsh glob qualifier or a brace can take a word
// away, so only a command written without any of those may be read past an `--output`. Tested once, as
// `groupCloser` is.
let keepsEveryWord;

// What makes a git write a file or run a command whatever its subcommand, each with what to do instead.
function optionCauses(tokens, i, typed) {
  const rest = tokens.slice(i + 1);
  const name = normalizeHead(tokens[i] ?? "");
  const causes = [];
  // `-c`, `--config-env` and `--exec-path` choose what git runs, and so does `git grep -O`.
  if (tokens.slice(1, i).map(normalizeArg).some((option) => CONFIGURES.test(option)))
    causes.push("`-c`, `--config-env` and `--exec-path` choose what git runs: leave it out");
  // Words that may not be the shell's, a program's literals among them, follow one it fills in (`$`),
  // behind which nothing ends the reading.
  const asTyped = typed && keepsEveryWord ? rest : ["$", ...rest];
  if (writesOutput(name, asTyped))
    causes.push(name === "grep" ? "`--output` passes only as a pattern or a path: put it behind `-e` or `--`" : "`--output` makes git write a file: leave it out and read what git prints");
  if (name === "grep" && grepOpensFiles(rest)) causes.push("`-O` hands the files to a program: leave it out, `git grep -l` names them");
  return causes;
}

// The one git with no subcommand that only reads.
const onlyAsksTheVersion = (tokens) => tokens.length === 2 && normalizeArg(tokens[1]) === "--version";

function subcommandReads(tokens, i, typed) {
  const sub = tokens[i];
  const rest = tokens.slice(i + 1);
  if (sub === undefined) return onlyAsksTheVersion(tokens); // any other bare git is not classifiable → deny
  if (gitOnlyReads(tokens, i, typed)) return true;
  if (sub === "add") return rest.some((a) => a === "-N" || a === "--intent-to-add"); // the one carve-out
  return settingsOnlyRead(sub, rest);            // everything else (checkout/reset/clean/stash/…) → deny
}

// A git segment is read-only iff its subcommand is confidently inspection-only and nothing else makes it write.
const gitSegmentIsReadOnly = (tokens, i, typed = true) => subcommandReads(tokens, i, typed) && !optionCauses(tokens, i, typed).length;

// A reading form is refused too where the shell may split a word behind it into options. Quoting is advised
// only where the quoted call reads: `git branch -D "$B"` deletes as `git branch -D $B` does.
function readsOnceQuoted(tokens, i) {
  const quoted = shellWords(tokens.slice(i + 1)).map((word) => (staysOneWord(word) ? word : `"${word.replace(/['"\\]/g, "")}"`));
  return subcommandReads(["git", tokens[i], ...quoted], 1, true);
}

// What a dispatch is told about a git it may not run; null for one it may. An assignment or an option is named
// only where the git reads without it.
function dispatchRefusal(tokens, i, env) {
  const assigned = env.map(normalizeArg).filter(mayRunACommand)
    .map((assignment) => `\`${ASSIGNMENT.exec(assignment)[1]}=…\` in front may make git run a program: leave it out`);
  const causes = [...assigned, ...optionCauses(tokens, i, true)];
  // Asked without the options in front, `--version` among them.
  const reads = onlyAsksTheVersion(tokens) || subcommandReads(["git", ...tokens.slice(i)], 1, true);
  if (reads && !causes.length) return null;
  const sub = tokens[i] ?? "git";
  const name = normalizeHead(sub);
  const form = Object.hasOwn(READING_FORMS, name) ? READING_FORMS[name] : undefined;
  const quoting = () => (readsOnceQuoted(tokens, i) ? "; quote the pattern or the variable, which the shell may split" : "");
  const instead = reads ? causes.join("; ") : form && `${form}${quoting()}`;
  return instead === undefined
    ? `run destructive/ambiguous git — guarded dispatches are read-only apart from \`git add -N\` (${sub}). ${THROWAWAY}`
    : `run this git (${sub}): ${instead}. Guarded dispatches are read-only apart from \`git add -N\`.`;
}
// A `config`, `remote` or `reflog` has to read both as written and free of quotes, so a quoted verb or a
// glued `)` stays refused (`(git remote -v)` aside) and a quoted option still counts. A `)` standing behind
// an argument closes a group; a lone one stays, or `( git remote )` would pass. Behind a setting's name a `}` is
// not dropped: bash hands it to git as the value to set.
// The words do not show the `(` that closes on `-v)`, so the command does; tested once, as `groupCloser` is.
let listsRemotesInParentheses;
function settingsOnlyRead(sub, rest) {
  const written = sub === "remote" && listsRemotesInParentheses ? rest.map((word) => (word === "-v)" ? "-v" : word)) : [...rest];
  const closer = sub === "config" ? /^\)+$/ : groupCloser;
  while (written.length > 1 && closer.test(written.at(-1))) written.pop();
  return onlyReadsSettings(sub, written) && onlyReadsSettings(sub, written.map(normalizeArg));
}

// Main-thread classification: only a stash subcommand other than `list`/`show` is denied. Both
// tokens go through normalizeHead for the same reason heads do — a word keeps a glued grouping
// char and its quotes (`(git stash)` tokenizes as `stash)`, `git "stash"` as
// `"stash"`), and a raw comparison read those as "not stash" and allowed the one command this ban
// exists to stop (round-1 finding).
function stashIsDestructive(tokens, i) {
  if (normalizeHead(tokens[i] ?? "") !== "stash") return false;
  const op = normalizeHead(tokens[i + 1] ?? "");
  return !(op === "list" || op === "show");
}
// Promise P6 (docs/design/README.md § 19): while a cycle is active the main thread may push its topic
// branch but never a protected one. The reason a push is denied, or null when it passes: a destination
// that is protected, `--all`/`--mirror`/`--branches`, a word the shell fills in, a push with no refspec
// or a `HEAD` source whose current branch is protected or unreadable, and a repository the guard
// cannot place (`--git-dir`, `--work-tree`, GIT_DIR, GIT_WORK_TREE, an unreadable `-C`).
// Bound: a remote's `remote.<name>.push` and an upstream-tracking `push.default` can still send a bare
// push to another branch, and a push inside a substitution is not read.
const PUSH_SWEEPS = [["all", 1], ["mirror", 1], ["branches", 1]];
const PUSH_VALUE_OPTIONS = [["repo", 3], ["push-option", 2], ["receive-pack", 5], ["exec", 2]];
const isPushOption = (name, options) => options.some(([long, minLength]) => isLongOption(name, long, minLength));
// A push's arguments, free of quotes: its positional words, the first option that pushes every branch,
// `--repo`'s value, whether `--tags` is among them, and what lets it overwrite or delete. The last of an
// option and its `--no-` form counts.
function pushArguments(args) {
  const positional = [];
  let sweep, repo, tags = false, force = false, deletes = false, prunes = false, leases = false;
  for (let k = 0; k < args.length; k += 1) {
    const arg = args[k];
    if (arg === "--") { positional.push(...args.slice(k + 1)); break; }
    if (arg.startsWith("--")) {
      const [name, ...joined] = arg.split("=");
      if (isPushOption(name, PUSH_SWEEPS)) sweep ??= name;
      if (isLongOption(name, "tags", 2)) tags = true;
      if (isLongOption(name, "force") || name === "--no-force") force = name !== "--no-force";
      if (isLongOption(name, "delete") || name === "--no-delete") deletes = name !== "--no-delete";
      if (isLongOption(name, "prune", 2) || name === "--no-prune") prunes = name !== "--no-prune";
      if (isLongOption(name, "force-with-lease", 6) || name === "--no-force-with-lease") leases = name !== "--no-force-with-lease";
      if (!isPushOption(name, PUSH_VALUE_OPTIONS)) continue;
      const value = joined.length ? joined.join("=") : args[(k += 1)] ?? "";
      if (isLongOption(name, "repo", 3)) repo = value;
    } else if (arg.length > 1 && arg.startsWith("-")) {
      if (arg.indexOf("o", 1) === arg.length - 1) k += 1; // `-o <value>`; `-oVALUE` carries it in the word
      const [letters] = arg.split("o");
      force ||= letters.includes("f");
      deletes ||= letters.includes("d");
    } else positional.push(arg);
  }
  return { positional, sweep, repo, tags, force, deletes, prunes, leases };
}
// What a git prints in a directory; empty where it fails.
function gitPrints(dir, ...args) {
  const run = gitIn(dir, args);
  return run.status === 0 ? run.stdout.trim() : "";
}
// Empty for a detached HEAD or no repository.
function currentBranch(dir) {
  const name = gitPrints(dir, "rev-parse", "--abbrev-ref", "HEAD");
  return name === "HEAD" ? "" : name;
}
const NAME_THE_PUSH = "Name the remote and the topic branch.";
function pushRefusal(tokens, i, { dirs, gitDir, workTree }, env) {
  if (tokens.slice(i + 1).some((word) => !readableWord(word)))
    return `a word of it is filled in by the shell (a variable, substitution or glob), so the guard cannot read where it pushes. ${NAME_THE_PUSH}`;
  if (gitDir !== undefined || workTree !== undefined || dirs.some((dir) => !readableWord(dir)) || env.some((a) => /^GIT_(?:DIR|WORK_TREE)=/.test(a)))
    return `it runs in a repository the guard cannot place (--git-dir, --work-tree, GIT_DIR or an unreadable -C). ${NAME_THE_PUSH} Name the repository with \`git -C <dir>\`.`;
  const { positional, sweep, repo } = pushArguments(tokens.slice(i + 1).map(normalizeArg));
  if (sweep !== undefined) return `it pushes every branch (${sweep}), protected ones included. ${NAME_THE_PUSH}`;
  const repoDir = changedTo(cwd, dirs.map(normalizeArg));
  // With `--repo` every positional word is judged as a refspec, the one git takes for the remote too.
  const refspecs = positional.slice(repo === undefined ? 1 : 0);
  const wildcard = refspecs.find((spec) => spec.includes("*"));
  if (wildcard !== undefined) return `its refspec \`${wildcard}\` pushes every branch the wildcard matches, protected ones included. ${NAME_THE_PUSH}`;
  const destinations = [];
  for (const spec of refspecs.length ? refspecs : ["HEAD"]) {
    const refspec = spec.replace(/^\+/, "");
    const colon = refspec.indexOf(":");
    const destination = colon === -1 ? refspec : refspec.slice(colon + 1);
    if (destination === "" || (colon !== -1 && destination === "HEAD"))
      return `its refspec \`${spec}\` leaves the destination to git, so the guard cannot read it. ${NAME_THE_PUSH}`;
    if (destination === "HEAD" || destination === "@") {
      const branch = currentBranch(repoDir);
      if (!branch) return `it pushes HEAD and the current branch cannot be resolved (detached HEAD or not a repository). ${NAME_THE_PUSH}`;
      destinations.push(branch);
    } else if (!destination.startsWith("refs/") || destination.startsWith("refs/heads/")) destinations.push(destination.replace(/^refs\/heads\//, "").replace(/^heads\//, "")); // git resolves `heads/x` to `refs/heads/x`
  }
  const protectedBranch = destinations.find((name) => isProtectedBranch(repoDir, name));
  return protectedBranch === undefined ? null : `it pushes the protected branch \`${protectedBranch}\`; push the topic branch and open a pull request instead.`;
}
// Whether git takes a ref for a tag: spelled as one, or a name the repository has as a tag and not as a branch.
function namesATag(ref, repoDir) {
  if (/^(?:refs\/)?tags\//.test(ref)) return true;
  if (/^(?:refs|heads)\//.test(ref)) return false;
  return gitPrints(repoDir, "for-each-ref", "--format=%(refname)", `refs/tags/${ref}`, `refs/heads/${ref}`) === `refs/tags/${ref}`;
}
// What each refspec writes on the remote, `tag <name>` read as the one it stands for.
function pushedRefs(refspecs, repoDir) {
  const specs = [];
  for (let k = 0; k < refspecs.length; k += 1) specs.push(refspecs[k] === "tag" && k + 1 < refspecs.length ? `refs/tags/${refspecs[(k += 1)]}` : refspecs[k]);
  return specs.map((spec) => {
    const written = spec.replace(/^\+/, "");
    const ref = written.slice(written.indexOf(":") + 1);
    const name = /^(?:HEAD|@)$/.test(ref) ? currentBranch(repoDir) : ref.replace(/^(?:refs\/)?(?:heads|tags)\//, "");
    return { name, isTag: namesATag(ref, repoDir), forced: spec.startsWith("+"), removed: written.startsWith(":") };
  });
}
// What a push may destroy on the remote without git stopping it (#867), as the question says it, or null. A plain
// force wins over a lease beside it and a `+` overrides one, so either overwrites what others pushed; a deletion
// has no way back there; and a tag that moves takes a release along, under a lease too. Every other push is free:
// git refuses to overwrite a branch or a tag unforced, and `--force-with-lease` stops once someone else has pushed.
function pushLoss(tokens, i, { dirs }) {
  const { positional, repo, tags, force, deletes, prunes, leases } = pushArguments(shellWords(tokens.slice(i + 1)).map(normalizeArg).filter(Boolean));
  const refspecs = positional.slice(repo === undefined || positional.length > 1 ? 1 : 0);
  if (!force && !deletes && !prunes && !leases && !refspecs.some((spec) => /^\+|^:/.test(spec))) return null;
  const repoDir = changedTo(cwd, dirs.map(normalizeArg));
  const overwrites = (name) => `overwrites the branch \`${name}\` there, so commits others pushed to it are lost`;
  const losses = pushedRefs(refspecs, repoDir).map(({ name, isTag, forced, removed }) => {
    if (deletes || removed) return isTag ? `deletes the tag \`${name}\` there` : `deletes the branch \`${name}\` there, with every commit only it holds`;
    if (isTag) return force || forced || leases ? `moves the tag \`${name}\` if it is there already, so what it pointed at is lost` : null;
    return force || forced ? overwrites(name) : null;
  });
  if (tags && (force || leases)) losses.push("moves every tag there that differs, so what they pointed at is lost");
  if (force && !refspecs.length && !tags) losses.push(overwrites(currentBranch(repoDir)));
  if (prunes) losses.push("deletes every branch there that has no local counterpart");
  return losses.filter(Boolean).join("; ") || null;
}

// The push prompt names each push by the shell's words for it, so that every reading of one says the same:
// a split at blanks cuts a quoted word apart and keeps a comment.
const shellWords = (tokens) => withoutRedirections(wordsOf(tokens.join(" ")));
function describePush(tokens, i, { dirs }) {
  const words = shellWords(tokens.slice(i + 1));
  const { positional, repo, tags } = pushArguments(words.map(normalizeArg).filter(Boolean));
  // git takes a positional remote over `--repo`.
  const [remote = repo, ...refspecs] = positional;
  const repoDir = changedTo(cwd, dirs.map(normalizeArg));
  const branch = currentBranch(repoDir);
  const configured = remote === undefined ? gitPrints(repoDir, "for-each-ref", "--format=%(push:remotename)", `refs/heads/${branch}`) : "";
  const unnamed = configured ? `git uses \`${configured}\`` : "git picks its default";
  const to = remote === undefined ? `no remote typed: ${unnamed}` : `remote \`${remote}\``;
  const named = refspecs.map((spec) => (/^\+?(?:HEAD|@)$/.test(spec) ? `\`${spec}\`, the current one being \`${branch}\`` : `\`${spec}\``));
  const [one, several] = refspecs.length && pushedRefs(refspecs, repoDir).every(({ isTag }) => isTag) ? ["tag", "tags"] : ["branch", "branches"];
  const what = named.length
    ? `${named.length > 1 ? several : one} ${named.join(", ")}`
    : `no branch typed: ${tags ? "every tag, `--tags`" : `the current one is \`${branch}\``}`;
  const typed = ["git", ...tokens.slice(1, i + 1), ...words].join(" ").replace(/[\s)}]+$/, "");
  return `\`${typed}\` (${to}, ${what})`;
}

// Behind a wrapper or substitution the main thread cannot see the subcommand either; a `stash`
// token next to a git token is denied on ambiguity (`sh -c 'git stash list'` included — the
// coordinator can run that directly). Same normalizer, so a quoted or grouped spelling counts.
const mentionsStash = (tokens) => tokens.some((t) => normalizeHead(t) === "stash");

const subcommandOf = (tokens, i) => normalizeHead(tokens[i] ?? "").replace(/[;&|].*$/s, "");
// Where a word ends the command, with a separator outside its quotes and escapes; -1 where it does not.
const separatorAt = (word) => word.replace(/\\[\s\S]|'[^']*'|"(?:[^"\\]|\\[\s\S])*"/g, (quoted) => "_".repeat(quoted.length)).search(/[;&|]/);
// A script split at blanks runs on past the command's own end (`git checkout main; ls`).
function argumentsOf(tokens, i) {
  if (separatorAt(tokens[i] ?? "") !== -1) return [];
  const args = tokens.slice(i + 1);
  const end = args.findIndex((word) => separatorAt(word) !== -1);
  return (end === -1 ? args : [...args.slice(0, end), args[end].slice(0, separatorAt(args[end]))].filter(Boolean)).filter((word) => !/^\)+$/.test(word));
}
function movesHere(tokens, i, { dirs }, args = argumentsOf(tokens, i), from = cwd) {
  const base = dirs.every(readableWord) ? changedTo(from, dirs.map(normalizeArg)) : from;
  return movesOrDestroys(subcommandOf(tokens, i), args.map(normalizeArg), (word) => existsSync(resolve(base, word)));
}
// The folder a git works in behind these `-C` values, each step taken on disk as git takes it: behind a symlink `..`
// is the parent of its target, which the text does not tell. A folder that is not there is read from the text.
function changedTo(folder, dirs) {
  return dirs.reduce((at, dir) => {
    const path = isAbsolute(dir) ? dir : `${at}/${dir}`;
    try {
      return realpathSync.native(path);
    } catch {
      return resolve(path);
    }
  }, folder);
}
// A `$'…'` or `$"…"` text written out is one word too, also as a commit message's glued value. One that
// starts with `-`, an escape or a `$` may spell an option, so it stays unread.
const WRITTEN_DOLLAR_QUOTE = /^(?:-[A-Za-z]*m|--message=)?\$(?:'(?![-\\])(?:[^'\\]|\\[\s\S])*'|"(?![-\\$`])(?:[^"\\$`]|\\[\s\S])*")\)*$/;
const mayBecomeAnOption = (word) => !staysOneWord(word.replaceAll(SUBSTITUTED_PATH, "")) && !isOnlyAPath(word) && !WRITTEN_DOLLAR_QUOTE.test(word);
// In a cycle a word that may turn into an option counts as one where the option decides.
function mayDestroy(tokens, i) {
  if (!Object.hasOwn(DECIDING_OPTION, subcommandOf(tokens, i))) return false;
  const args = argumentsOf(tokens, i);
  const dashDash = args.map(normalizeArg).indexOf("--");
  // Joined and split again as the shell quotes them: a split at blanks cuts a quoted message into pieces.
  return quotedBlankWords((dashDash === -1 ? args : args.slice(0, dashDash)).join(" ")).some(mayBecomeAnOption);
}
// A git's arguments as typed: without the words in front of `--` that the shell fills in and that may be
// options, what a substitution holds among them.
function writtenArguments(tokens, i) {
  const line = argumentsOf(tokens, i).join(" ");
  const scan = scanShell(line);
  const words = quotedBlankWords(scan
    ? replaceSpans(line, scan.substitutions.filter((sub) => sub.top).map((sub) => [sub.start, sub.end, standsFor(line, sub)]))
    : line.replace(/(?:\$\(|`)[\s\S]*$/, "$x"));
  const dashDash = words.map(normalizeArg).indexOf("--");
  const end = dashDash === -1 ? words.length : dashDash;
  return [...words.slice(0, end).filter((word) => !mayBecomeAnOption(word)), ...words.slice(end)];
}
// The directory holding the `.git` above a path, or null.
function checkoutOf(path) {
  for (let dir = realPath(path); ; dir = dirname(dir)) {
    // Spelled by the disk here too: a path that does not exist kept the spelling it was written with.
    if (existsSync(join(dir, ".git"))) return realPath(dir);
    if (dirname(dir) === dir) return null;
  }
}
const isInside = (path, root) => path === root || path.startsWith(root + sep);
// Whether a git's work tree or git dir satisfies `holds`; true for one the guard cannot place.
// `-C <dir>` runs git in another directory, each relative to the one before. `--git-dir`/GIT_DIR and
// `--work-tree`/GIT_WORK_TREE (the option wins over the variable) can send it back, relative to
// where `-C` left it: without a work tree, that directory is the work tree; without a git dir, git
// finds the one above it. A path the guard cannot read, or GIT_DIR/GIT_WORK_TREE set anywhere but
// in front of this git, may be any checkout.
function reaches({ dirs, gitDir, workTree }, env, holds, from = cwd) {
  const fromEnv = (name) => env.findLast((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
  const repoDir = gitDir ?? fromEnv("GIT_DIR");
  const tree = workTree ?? fromEnv("GIT_WORK_TREE");
  const paths = [...dirs, repoDir, tree].filter((path) => path !== undefined);
  const ownVariables = env.filter((a) => /^GIT_(?:DIR|WORK_TREE)=/.test(a)).length;
  if (paths.some((path) => !readableWord(path)) || (command.match(GIT_REPO_VARIABLES) ?? []).length > ownVariables) return true;
  const base = changedTo(from, dirs.map(normalizeArg));
  return [tree ?? ".", repoDir ?? "."].some((path) => holds(changedTo(base, [normalizeArg(path)])));
}
// Whether a folder is in the cycle's own checkout, not in another repository or in a worktree nested below it. Where
// there is no `.git` to tell, the path decides.
function isTheCycle(folder) {
  const root = realPath(dirname(dirname(stateFile)));
  const path = realPath(folder);
  const checkout = checkoutOf(path);
  return checkout === null ? isInside(path, root) : checkout === checkoutOf(root);
}
// The cycle rule judges only a git that acts on the cycle's own checkout.
const actsOnTheCycle = (repo, env, from) => reaches(repo, env, isTheCycle, from);
// The folder a git works in when the line says so in front of it (#866): a `cd` as the first command behind plain
// assignments, or a variable one of those gives a written-out path (`S=/tmp/x; git -C $S/copy …`). Read only for
// a git the shell itself runs, never one behind a launcher or in a nested script, which may move or lose either.
const PLAIN_PATH = /^(["']?)((?:[A-Za-z]:)?\/[\w.@+\/-]*)\1$/;
const FROM_A_VARIABLE = /^"?\$(?:(\w+)|\{(\w+)\})"?((?:\/[\w.@+\/-]*)?)"?$/;
function folderNamed(word, variables) {
  const written = PLAIN_PATH.exec(word);
  if (written) return isAbsolute(written[2]) ? written[2] : undefined;
  const [, bare, braced, rest] = FROM_A_VARIABLE.exec(word) ?? [];
  const value = variables.get(bare ?? braced);
  return value === undefined ? undefined : value + rest;
}
// `cd` fails into a file and into a folder it may not search, and the git then runs where the line started. Listing
// it refuses a file on every system; `/.` behind it asks for the search permission.
function canEnter(folder) {
  try {
    readdirSync(folder);
  } catch {
    return false;
  }
  return existsSync(`${folder}/.`);
}
// What may move the shell or give a variable another value without naming either.
const RUNS_UNSEEN = /(?<![\w.\/-])(?:eval|source|trap|alias|emulate|functions)(?![\w-])|(?:^|[\s;&|({])\.[ \t]+(?![\s;&|)<>#]|\d?>)/;
// What may run a command a second time, after a `cd` that stands behind it.
const RUNS_AGAIN = /(?<![\w.\/-])(?:for|foreach|while|until|repeat|select|function)(?![\w-])|\(\s*\)/;
// A command the shell fills in, its word or the text a launcher is handed, may be any git on the line.
const runsWhatIsFilledIn = (words) => words.length > 0 && (words[0].includes("$") || (runsText(words) && words.some((word) => word.includes("$"))));
const MOVES_THE_SHELL = /(?<![\w.\/-])(?:cd|chdir|pushd|popd)(?![\w-])/;
const SET_BY_THE_SHELL = /^(?:REPLY|reply|PWD|OLDPWD|OPTARG|MATCH|match|_)$/;
const ENDS_A_COMMAND = new Set([";", "\n", "&&"]);
// A `..` in a `cd`'s path: the shell takes it from the text, or from the disk under `set -P` and zsh's `chaseLinks`.
const CLIMBS = /(?:^|\/)\.\.(?=\/|$)/;
// Every folder a `cd` or `pushd` on the line may leave the shell in, wherever it stands and whatever options and
// redirections stand beside the path. Behind a `..` both readings count.
const foldersReached = (commands, variables) => commands.flatMap(([head, ...words], at) => {
  const target = head === "cd" || head === "pushd" ? folderNamed(words.find((word) => !word.startsWith("-")) ?? "", variables) : undefined;
  if (target === undefined) return [];
  return (CLIMBS.test(target) ? [resolve(target), target] : [target]).map((folder) => ({ at, folder }));
});
let lineFolders;
// `folder` is where a git behind the leading `cd` is sure to run, or null. `reached` is where the shell may be, followed
// or not: the cycle rule reads a git from there too. `texts` holds each command as typed, to tell what stands in front
// of a git, and `again` says a command may run once more behind a later one.
function foldersOnTheLine() {
  if (lineFolders) return lineFolders;
  const text = joinLines(command);
  const scan = scanShell(text);
  const variables = new Map();
  lineFolders = { variables, folder: null, reached: [], texts: [], again: false };
  if (!scan) return lineFolders;
  // What the shell reads itself: a script in quotes and a heredoc's body are another program's.
  const blank = ([start, end]) => [start, end, " ".repeat(end - start)];
  const own = replaceSpans(text, [...scan.heredocs.map(({ start, end }) => blank([start, end])),
    ...scan.singleQuotes.filter(([start, end]) => /\s/.test(text.slice(start, end)) && !scan.heredocs.some((doc) => doc.start <= start && end <= doc.end)).map(blank)]);
  const bare = (part) => part.replace(/['"\\]/g, "");
  // A body that names git may be a script run elsewhere (`env -C <dir> bash <<E`).
  let sure = !RUNS_UNSEEN.test(bare(own)) && !scan.heredocs.some((doc) => GIT_WORD.test(text.slice(doc.start, doc.end)));
  // Its one assignment aside, a name may only be read, as `$S` or `${S}`: `read S`, `for S in`, `S+=x` and zsh's
  // `${S::=x}` all write it, the last from an unquoted heredoc's body too. A `-` in front makes an option or a part of
  // one (`ls -S`, `--git-dir`), except where an expansion or a value glued to an option writes the name (`${x:-S}`,
  // `printf -vS`).
  const expanded = [own, ...scan.heredocs.filter((doc) => !doc.quoted).map((doc) => text.slice(doc.start, doc.end))].join("\n");
  const onlyRead = (name) => expanded.replace(new RegExp(`\\$(?:${name}(?!\\w)|\\{${name}\\})`, "g"), " ")
    .match(new RegExp(`(?:(?<![\\w-])|(?<=\\$\\{[^{}]*-)|(?<=(?<!\\S)-[A-Za-z]*[Aapv]))${name}(?!\\w)`, "g"))?.length === 1;
  let plain = true; // whether the assignments so far run nothing
  const lines = segmentCommands(text, scan);
  for (const [k, { end, sep: ends }] of scan.segments.entries()) {
    const words = wordsOf(lines[k].line);
    if (!words.length && ends === "\n") continue;
    if (words[0] === "cd") {
      const folder = words.length === 2 ? folderNamed(words[1], variables) : undefined;
      // Behind `&&` a later `&` may send the `cd` itself to the background, which leaves the shell where it was.
      const stays = ENDS_A_COMMAND.has(ends) && (ends !== "&&" || !scan.segments.some((segment) => /^&(?!&)/.test(segment.sep)));
      if (sure && plain && folder !== undefined && !CLIMBS.test(folder) && stays && !MOVES_THE_SHELL.test(bare(own.slice(end))) && canEnter(folder)) lineFolders.folder = folder;
      break;
    }
    if (!ENDS_A_COMMAND.has(ends) || !words.length || !words.every((word) => PLAIN_ASSIGNMENT.test(word))) break;
    for (const word of words) {
      const name = word.slice(0, word.indexOf("="));
      const value = word.slice(name.length + 1);
      sure &&= !CHANGES_WHAT_RUNS.test(name);
      plain &&= !value.includes(SUBSTITUTED) && !SUBSTITUTION_TOKEN.test(value);
      const folder = folderNamed(value, variables);
      if (folder !== undefined && !INTEGER_PARAMETERS.test(name) && !SET_BY_THE_SHELL.test(name) && onlyRead(name)) variables.set(name, folder);
    }
  }
  const commands = lines.map(({ line }) => stripLeading(withoutRedirections(wordsOf(line))));
  lineFolders.reached = foldersReached(commands, variables);
  lineFolders.texts = scan.segments.map(({ start, end }) => bare(text.slice(start, end)));
  lineFolders.again = !sure || RUNS_AGAIN.test(bare(own)) || commands.some(runsWhatIsFilledIn);
  // Where the line may give a variable another value unseen, no git is freed by one.
  if (!sure) lineFolders.variables = new Map();
  return lineFolders;
}
// The git as it may run behind a `cd`: its `-C` variables filled in, once per place the shell may be in. A `cd` behind
// every command that may be this git has not moved it, unless the line may run one again.
function behindTheCd(repo, sub) {
  const { variables, reached, texts, again } = foldersOnTheLine();
  const last = again ? -1 : texts.findLastIndex((text) => GIT_WORD.test(text) && text.split(/[^\w-]+/).includes(sub));
  const there = { ...repo, dirs: repo.dirs.map((dir) => folderNamed(dir, variables) ?? dir) };
  return reached.filter(({ at }) => last === -1 || at < last).map(({ folder }) => ({ from: folder, there }));
}
// In a worktree of the cycle's repository a git may still move the cycle's branch, so only one that changes
// nothing but files there passes.
const QUIET = new Set(["-q", "--quiet"]);
const TOUCHES_ONLY_FILES = {
  restore: () => true, clean: () => true, rm: () => true,
  checkout: (args) => args.every((arg) => !arg.startsWith("-") || arg === "--" || QUIET.has(arg)),
  reset: (args) => args.includes("--hard") && args.every((arg) => arg === "--hard" || arg === "HEAD" || QUIET.has(arg)),
};
const commonGitDir = (dir) => gitPrints(dir, "rev-parse", "--path-format=absolute", "--git-common-dir");
// Where the line sends a git the cycle rule would refuse: null for the cycle's own checkout or a folder the guard
// cannot tell, else whether that is a worktree of the cycle's repository.
let atTheTop;
function scratchCopy(tokens, i, { dirs }, direct) {
  if (!direct || !atTheTop || (command.match(GIT_REPO_VARIABLES) ?? []).length || i !== 1 + 2 * dirs.length) return null;
  const { variables, folder } = foldersOnTheLine();
  const named = dirs.map((dir) => folderNamed(dir, variables) ?? (readableWord(dir) ? normalizeArg(dir) : undefined));
  if (named.includes(undefined)) return null;
  const at = changedTo(folder ?? cwd, named);
  if (isTheCycle(at)) return null;
  const theirs = commonGitDir(at);
  if (theirs === "") return null;
  const root = dirname(dirname(stateFile));
  return { shared: realPath(theirs) === realPath(commonGitDir(root)), holds: isInside(realPath(root), checkoutOf(at) ?? realPath(at)) };
}
// In front of `--` a word the shell fills in may be any option of `checkout`, `-B` among them, one a substitution
// prints too. Only there can an option of these commands move a branch.
function fillsNoOption(args) {
  const words = quotedBlankWords(args.join(" "));
  const dashDash = words.map(normalizeArg).indexOf("--");
  return words.slice(0, dashDash === -1 ? words.length : dashDash)
    .every((word) => !word.includes(SUBSTITUTED) && (readableWord(word) || isOnlyAPath(word)));
}
const touchesOnlyFiles = (sub, args) => Object.hasOwn(TOUCHES_ONLY_FILES, sub) && TOUCHES_ONLY_FILES[sub](args.map(normalizeArg))
  && (sub !== "checkout" || fillsNoOption(args));
// What reaches a checkout nested below the folder a git runs in: a `clean` with a second force, which a word the shell
// fills in may be, and `--recurse-submodules` where that checkout is a submodule.
function removesBelow(sub, args) {
  const words = args.map(normalizeArg);
  if (words.some((word) => isLongOption(word, "recurse-submodules", 3))) return true;
  const forces = words.reduce((count, word) => count + (isLongOption(word, "force") ? 1 : /^-[^-]*f/.test(word) ? word.match(/f/g).length : 0), 0);
  return sub === "clean" && (forces > 1 || !fillsNoOption(args));
}
const passesThere = (copy, sub, args, unread) =>
  copy !== null && !(copy.holds && removesBelow(sub, args)) && (!copy.shared || (!unread && touchesOnlyFiles(sub, args)));
// Deleting, renaming, copying and moving a branch each have their own harmless form.
function branchWayOut(args) {
  const asks = (letters, long) => args.some((arg) => new RegExp(`^-[A-Za-z]*[${letters}]`).test(arg) || isLongOption(arg, long, 3));
  if (asks("dD", "delete")) return "`git branch -d` still deletes a merged branch. ";
  if (asks("mM", "move")) return "`git branch -m` still renames a branch to a name not yet taken. ";
  if (asks("cC", "copy")) return "`git branch -c` still copies a branch to a name not yet taken. ";
  return "`git branch <name> <commit>` still creates a new branch. ";
}
const WAY_OUT = {
  reset: "Undo a commit with `git revert`; `git reset` and `git reset -- <paths>` still unstage. ",
  checkout: "To change branch, write `git switch <branch>`; edit a file to change its content. ",
  switch: "Switch without forcing it. ",
  restore: "`git restore --staged <paths>` still unstages; edit a file to change its content. ",
  clean: "`git clean -n` still lists what it would delete. ",
  commit: "Make a new commit instead of amending. ",
  branch: branchWayOut,
  rm: "`git rm --cached <paths>` keeps the files. ",
  rebase: "Rebase without --autostash. ",
  pull: "Pull without --autostash. ",
  merge: "Merge without --autostash. ",
  "update-ref": "`git branch <name> <commit>` still creates a branch. ",
  "read-tree": "`git show <commit>:<path>` still reads a file of a commit. ",
  "checkout-index": "`git show :<path>` still reads a staged file. ",
};
// A double-quoted commit is still a commit to reset to, so reset is not told to quote, and in a shared worktree a
// double-quoted word helps no command.
const writeItOut = (sub, shared) => `Write the options out${sub === "reset" || shared ? "" : ", double-quote what the shell fills in,"} or put paths behind \`--\`. `;
const CD_FIRST = "or make `cd <dir>`, written out in full, the line's first command and its only `cd`";
// What the refusal says first, and the spelling that passes. `copy` is what the guard established about the folder;
// without it the guard only reads the git in the shared checkout.
function whyAndWayOut(sub, unread, args, { dirs, gitDir, workTree }, copy, typed) {
  if (copy?.holds && removesBelow(sub, typed))
    return "it may remove this cycle's checkout, which lies below that folder's: `clean` passes there with one `-f` and its options written out, and nothing passes with `--recurse-submodules`";
  const wayOut = typeof WAY_OUT[sub] === "function" ? WAY_OUT[sub](args.map(normalizeArg)) : WAY_OUT[sub] ?? "";
  const why = unread ? `${unreadableOption(sub)}. ${writeItOut(sub, copy?.shared)}`
    : copy?.shared ? `it does more than change files there. ${wayOut}`
      : `it moves a branch or destroys uncommitted work, and as far as the guard can tell it does so in the checkout every agent shares. ${wayOut}`;
  if (copy?.shared)
    return `${why}That folder is a worktree of this repository and shares its branches, so only \`checkout <paths>\`, \`restore\`, \`clean\`, \`rm\` and \`reset --hard\` without a commit pass there, and a path the shell fills in goes behind \`--\``;
  const path = [...dirs, gitDir, workTree].find((dir) => dir !== undefined && !readableWord(dir));
  if (path !== undefined) return `${why}For another repository write its path out: the guard cannot read \`${path}\``;
  // `git -C` passes for a worktree of this repository too, so a git that may move a branch is not sent there by it.
  const another = !unread && touchesOnlyFiles(sub, typed) && !removesBelow(sub, typed) ? "For another checkout" : "For another repository, not a worktree of this one";
  return `${why}${another}, write \`git -C <dir>\`, ${CD_FIRST}`;
}
// `unread`: only a word the shell fills in stands in the way, so the way out is how to write it.
function cycleDenyReason(sub, unread, args, repo, copy, typed) {
  return denyReason("", `${whyAndWayOut(sub, unread, args, repo, copy, typed)}; if the user wants exactly this, they can run it in their own terminal.`, `git ${sub}`,
    { ...(unread ? { rule: "unreadable-options" } : { rule: "cycle-move" }), subcommand: sub });
}
// A reset or clean option the shell fills in may be `--hard` or `--no-dry-run`; a word `isPath` takes is none.
function fillsDestructiveOption(tokens, i, isPath = isOnlyAPath) {
  const sub = normalizeHead(tokens[i] ?? "");
  if (sub !== "reset" && sub !== "clean") return false;
  const raw = tokens.slice(i + 1);
  const dashDash = raw.map(normalizeArg).indexOf("--");
  return (dashDash === -1 ? raw : raw.slice(0, dashDash)).some((a) => !readableWord(a) && !isPath(a));
}
// `git stash list`, `stash show` and a dry-run `clean` discard nothing, so a line holding one makes no
// heredoc a script, though a dispatch may not run them itself. `--output` writes a file, and a `clean`
// option the shell fills in may undo the dry run.
function onlyLooks(tokens, i) {
  const rest = tokens.slice(i + 1).map(normalizeArg);
  if (rest.some((a) => a.startsWith("--output"))) return false;
  const sub = normalizeHead(tokens[i] ?? "");
  if (sub === "stash") return !stashIsDestructive(tokens, i);
  const dashDash = rest.indexOf("--");
  // A dispatch is judged by this too, so here any filled-in word counts.
  return sub === "clean" && !fillsDestructiveOption(tokens, i, () => false) && cleanIsDryRun(dashDash === -1 ? rest : rest.slice(0, dashDash));
}
const unreadableOption = (sub) =>
  `the guard cannot read git ${sub}'s options here (a substitution, a variable, a glob or xargs supplies one, and it may be \`${DECIDING_OPTION[sub]}\`)`;
const GIT_REPO_VARIABLES = /\bGIT_(?:DIR|WORK_TREE)\b/g;
function insideDriveRoot(repo, env) {
  const root = realPath(driveLock.root);
  return reaches(repo, env, (path) => isInside(path, root));
}
// Behind a wrapper or a substitution the subcommand is out of sight: any of these words in a command
// that runs git is denied, the way the stash rule reads the word `stash`.
const DRIVE_WORDS = new Set(["checkout", "switch", "reset", "clean"]);
const DRIVE_WORD = /\b(?:checkout|switch|reset|clean)\b/;
const mentionsDriveWord = (tokens) => tokens.some((t) => DRIVE_WORDS.has(normalizeHead(t)));
// A git whose subcommand the shell fills in, or one fed its whole argv, may run any subcommand.
const UNREADABLE_SUBCOMMAND = "the guard cannot read git's subcommand here (a substitution, a variable or xargs supplies it)";
const DRIVER = fileURLToPath(new URL("../src/execute/drive-execution.mjs", import.meta.url));
const driveDenyReason = (why = "") => denial(
  `devcycle: a driver (pid ${driveLock.pid}, log ${driveLock.log}) is running unattended execution in this checkout — ` +
  `the main thread may not move the branch or destroy the working tree while it runs${why && `, and ${why}`}. Stop the driver first ` +
  `(\`node "${DRIVER}" --stop --state "${resolve(driveLock.root, driveLock.state)}"\`, or ask the /devcycle:continue session ` +
  `watching it to stop it), or run git from your own terminal; if pid ${driveLock.pid} is no ` +
  `longer running (after a reboot, say), remove ${DRIVE_LOCK_REL}.`, { rule: "driver-lock" });

// A heredoc, a quote or a substitution decides whether a `git` in the text is RUN or only READ, and
// the substitution tripwire used to tell neither apart: "a substitution token anywhere plus the word
// git anywhere" also denied every note and findings file that merely NAMED a git command beside a
// backtick (#276, #284). scanShell parses just enough shell to separate the two. It tracks single
// quotes and ANSI-C `$'…'` (nothing is substituted inside them), double quotes, backslash escapes,
// `#` comments (only at the start of a word), every substitution form — `$(…)`, arithmetic `$((…))`
// and `$[…]`, backticks, `<(…)`, `>(…)` and zsh's `=(…)` at the start of a word — nested to any
// depth, `${…}` and `((…))` (inside which `<<` is a shift, never a heredoc), and heredocs: `<<WORD`
// and `<<-WORD`, a quoted WORD (`'EOF'`, `"EOF"`, `\EOF`) meaning the body is not expanded; `<<<` is
// a here-string. It returns null when the text does not parse — an unterminated quote, substitution,
// expansion or heredoc, a heredoc whose delimiter word does not decode to plain `[A-Za-z0-9_.-]`
// characters (`$'EOF'`, `${X Y}`, `"E\\OF"`, `EOF<U+00A0>X`) — and otherwise:
//   substitutions — every substitution at any depth, those an unquoted heredoc body expands included,
//                   as { start, end, inner, top, segment }: `top` when it sits in the command line
//                   itself (not inside another substitution or a heredoc body), `segment` then being
//                   the index of the command it belongs to;
//   heredocs      — { start, end, quoted, top, segment }, [start, end) spanning the body and its
//                   delimiter line;
//   singleQuotes  — the [start, end) spans of the command line's single-quoted text;
//   doubleQuotes  — the same for its double-quoted text;
//   continuations — where a backslash-newline outside a substitution joins two lines into one, in
//                   the command line or an unquoted heredoc body (the shell drops the pair; inside
//                   single quotes, a comment or a quoted heredoc body it joins nothing);
//   segments      — the command line's commands as { start, end, sep }, `sep` the operator that ends
//                   each (`|`, `&&`, `;`, a newline, …; "" for the last);
//   complex       — whether the text carries a `${…}` other than a plain `${NAME}`, a `((`, a `(`
//                   glued to a word, or a `)` no `(` opened: each can run code no command head shows
//                   (a zsh glob qualifier `*(e:…:)`, a function definition, `((…))` read as nested
//                   subshells), and a stray `)` is a `case` label that closed a substitution early.
const UNPARSABLE = Symbol("unparsable");
// Judging time grows with the cube of the nesting depth, and a few hundred levels outlast the 5 s
// hooks/hooks.json gives the guard. Not UNPARSABLE: that reads a text naming no git as harmless.
const MAX_NESTING = 100;
const PLAIN_PARAMETER = /\$\{[A-Za-z_][A-Za-z0-9_]*\}/y;
// The shells split words only on these blanks, and end one at an operator character.
const SHELL_BLANKS = /[ \t\n]+/;
const WORD_END = /[ \t\n;&|<>()]/;
const SEPARATOR_HERE = new RegExp(SEPARATORS.source, "y");
const SAFE_DELIMITER = /^[A-Za-z0-9_.-]+$/;
function scanShell(text) {
  const substitutions = [];
  const heredocs = [];
  const singleQuotes = [];
  const doubleQuotes = [];
  const continuations = [];
  const segments = [];
  let complex = false;
  let pending = [];
  let segmentStart = 0;
  let groups = 0;
  let nesting = 0;
  let frames = 0;
  let inBody = false;
  let i = 0;
  const fail = () => { throw UNPARSABLE; };
  const atTop = () => nesting === 0 && !inBody;

  function substitution(openLength, closer, kind) {
    const start = i;
    const top = atTop();
    const segment = segments.length;
    i += openLength;
    const innerStart = i;
    nesting += 1;
    walk(closer, kind);
    nesting -= 1;
    substitutions.push({ start, end: i, inner: text.slice(innerStart, i - 1), top, segment });
  }
  function parameter() {
    PLAIN_PARAMETER.lastIndex = i;
    if (!PLAIN_PARAMETER.test(text)) complex = true;
    i += 2;
    walk("}", "parameter");
  }
  function singleQuoted(ansiC) {
    const start = i;
    i += ansiC ? 2 : 1;
    while (i < text.length && text[i] !== "'") i += ansiC && text[i] === "\\" ? 2 : 1;
    if (i >= text.length) fail();
    i += 1;
    if (atTop()) singleQuotes.push([start, i]);
  }
  // The `$`-forms shared by every context that expands them: double quotes, an unquoted heredoc
  // body and a command line. Returns false when the text at i is none of them.
  function dollarForm() {
    if (text.startsWith("$((", i)) substitution(2, ")", "arithmetic");
    else if (text.startsWith("$(", i)) substitution(2, ")", "command");
    else if (text.startsWith("$[", i)) substitution(2, "]", "arithmetic");
    else if (text.startsWith("${", i)) parameter();
    else if (text[i] === "`") substitution(1, "`", "command");
    else return false;
    return true;
  }
  function escaped() {
    if (text[i + 1] === "\n" && nesting === 0) continuations.push(i);
    i += 2;
  }
  function doubleQuoted() {
    const start = i;
    i += 1;
    while (i < text.length) {
      if (text[i] === "\\") escaped();
      else if (text[i] === '"') {
        i += 1;
        if (atTop()) doubleQuotes.push([start, i]);
        return;
      }
      else if (!dollarForm()) i += 1;
    }
    fail();
  }
  // The delimiter word ends where the shell's does, at a blank (space, tab, newline — never another
  // Unicode space) or an operator, and is decoded by quote removal alone. Bash and zsh decode more in
  // places — `$'…'`, `$"…"`, `${X Y}` read as one word, a backslash inside double quotes — and could
  // then end the body at a line the scanner reads past, so a word that does not decode to
  // SAFE_DELIMITER's plain characters is unparsable.
  function heredocIntroducer() {
    const top = atTop();
    const segment = segments.length;
    i += 2;
    const stripTabs = text[i] === "-";
    if (stripTabs) i += 1;
    while (text[i] === " " || text[i] === "\t") i += 1;
    let delimiter = "";
    let quoted = false;
    while (i < text.length && !WORD_END.test(text[i])) {
      const c = text[i];
      if (c === "'" || c === '"') {
        const end = text.indexOf(c, i + 1);
        if (end === -1) fail();
        delimiter += text.slice(i + 1, end);
        quoted = true;
        i = end + 1;
      } else if (c === "\\") {
        delimiter += text[i + 1] ?? "";
        quoted = true;
        i += 2;
      } else {
        delimiter += c;
        i += 1;
      }
    }
    if (!SAFE_DELIMITER.test(delimiter)) fail();
    pending.push({ delimiter, stripTabs, quoted, top, segment });
  }
  // Inside an unquoted heredoc body only `\` and the `$`-forms are special: quotes are literal.
  function expandingBody(end) {
    inBody = true;
    while (i < end) {
      if (text[i] === "\\") escaped();
      else if (!dollarForm()) i += 1;
      if (i > end) fail();
    }
    inBody = false;
  }
  // At the newline ending a command line, each heredoc that line introduced takes the lines up to
  // its delimiter line as its body.
  function readBodies() {
    const queue = pending;
    pending = [];
    for (const doc of queue) {
      const start = i;
      for (;;) {
        if (i >= text.length) fail();
        const eol = text.indexOf("\n", i) === -1 ? text.length : text.indexOf("\n", i);
        const line = text.slice(i, eol);
        if ((doc.stripTabs ? line.replace(/^\t+/, "") : line) === doc.delimiter) {
          const bodyEnd = i;
          const end = Math.min(eol + 1, text.length);
          heredocs.push({ start, end, quoted: doc.quoted, top: doc.top, segment: doc.segment });
          if (!doc.quoted) {
            i = start;
            expandingBody(bodyEnd);
          }
          i = end;
          break;
        }
        i = eol + 1;
      }
    }
  }
  // The separator at i, or "" where the character there is part of a redirection.
  function separator() {
    SEPARATOR_HERE.lastIndex = i;
    if (!SEPARATOR_HERE.test(text)) return "";
    const two = text.slice(i, i + 2);
    return ["&&", "||", "|&", ";;", ";&"].includes(two) ? two : text[i];
  }
  // Walks to the end of the current frame: the whole text (closer null), the `)` closing a `$(`-style
  // substitution or `((`, the `]` closing `$[`, the `}` closing `${`, or the backtick closing a pair.
  // `kind` is "command" where commands run (comments and heredocs exist only there), "arithmetic" or
  // "parameter".
  function walk(closer, kind) {
    if (frames > MAX_NESTING) throw new Error(`it nests more than ${MAX_NESTING} levels deep`);
    frames += 1;
    walkFrame(closer, kind);
    frames -= 1;
  }
  function walkFrame(closer, kind) {
    const opener = { ")": "(", "]": "[", "}": "{" }[closer];
    let depth = 0;
    let wordStart = true;
    while (i < text.length) {
      const c = text[i];
      const word = wordStart;
      wordStart = false;
      if (c === "\\") { escaped(); continue; }
      if (closer === "`" && c === "`") { i += 1; return; }
      if (opener && c === opener) { depth += 1; i += 1; continue; }
      if (opener && c === closer) {
        i += 1;
        if (depth === 0) return;
        depth -= 1;
        continue;
      }
      if (kind === "command" && c === "#" && word) {
        const eol = text.indexOf("\n", i);
        i = eol === -1 ? text.length : eol;
        wordStart = true;
        continue;
      }
      if (c === "'") singleQuoted(false);
      else if (text.startsWith("$$", i)) i += 2; // the process id: a quote behind it opens a plain string
      else if (c === "$" && text[i + 1] === "'") singleQuoted(true);
      else if (c === '"') doubleQuoted();
      else if (dollarForm()) { /* consumed */ }
      else if (text.startsWith("<<<", i)) i += 3;
      else if (text.startsWith("<<", i)) {
        if (kind === "command") heredocIntroducer();
        else i += 2;
      } else if (text.startsWith("<(", i) || text.startsWith(">(", i)) substitution(2, ")", "command");
      else if (text.startsWith("=(", i) && word) substitution(2, ")", "command");
      else if (text.startsWith("((", i) && word && kind === "command") {
        complex = true;
        i += 1;
        walk(")", "arithmetic");
      } else if (c === "\n") {
        if (closer === null) segments.push({ start: segmentStart, end: i, sep: "\n" });
        i += 1;
        if (pending.length) readBodies();
        if (closer === null) segmentStart = i;
        wordStart = true;
      } else if (closer === null && (c === ";" || c === "&" || c === "|") && separator()) {
        const sep = separator();
        segments.push({ start: segmentStart, end: i, sep });
        i += sep.length;
        segmentStart = i;
        wordStart = true;
      } else {
        if (closer === null && c === "(") {
          if (!word) complex = true;
          groups += 1;
        } else if (closer === null && c === ")") {
          if (groups === 0) complex = true;
          else groups -= 1;
        }
        wordStart = WORD_END.test(c);
        i += 1;
      }
    }
    if (closer !== null) fail();
  }

  try {
    walk(null, "command");
    if (pending.length) fail();
  } catch (e) {
    if (e === UNPARSABLE) return null;
    throw e;
  }
  segments.push({ start: segmentStart, end: text.length, sep: "" });
  return { substitutions, heredocs, singleQuotes, doubleQuotes, continuations, segments, complex };
}

// Shell reserved words that may precede a command inside one segment. They are neither a command
// nor a wrapper, so a segment whose head is one of them was skipped and the git after it never
// classified (`for f in a b; do git checkout -- "$f"; done`, `! git reset --hard`,
// `if git reset --hard; then :; fi` — audit 2026-09-05 H1). They are stripped until the real head
// is reached. `for`, `select` and zsh's `foreach` are loop headers: everything up to and including the `do`
// of the same segment carries no command, and when the `do` sits after a `;` (the usual spelling) the header
// segment is simply empty — the body `git …` is then its own segment and classifies as git. zsh's short
// loop has no `do`, so there the command is what follows the list (`behindTheList`).
const RESERVED = new Set(["if", "then", "elif", "else", "fi", "do", "done", "while", "until", "!", "{", "(", "}", ")"]);
const LOOP_HEADS = new Set(["for", "select", "foreach"]);

// The words behind a loop's `(…)` list, which zsh runs (`for x (a b) cmd`); null for a header that has no
// such list in front of its `in` or `do`, or does not close it (#807).
const GROUPING = /\\.|'[^']*'|"(?:[^"\\]|\\.)*"|[()]/g;
function behindTheList(words) {
  let depth = 0;
  for (let k = 1; k < words.length; k += 1) {
    if (!depth && (words[k] === "in" || words[k] === "do")) return null;
    for (const { 0: mark, index } of words[k].matchAll(GROUPING)) {
      if (mark === "(") depth += 1;
      else if (mark === ")" && (depth -= 1) === 0) {
        const glued = words[k].slice(index + 1); // `for x (a)git …`
        return [...(glued ? [glued] : []), ...words.slice(k + 1)];
      }
    }
  }
  return null;
}

// A shell also reads these in front of a command (#732): zsh's `nocorrect`, `noglob` and `repeat <n>`,
// either shell's `coproc`, and an appending or indexed assignment. bash reads a name behind `coproc` only
// in front of a compound command, and takes blanks inside a subscript as part of it. A command is judged
// first as written and, where its text may hold one of these, again with them dropped: what either reading
// denies is denied, so dropping one never makes data of text that was not.
let dropsPrecommands;
const MAY_HOLD_A_PRECOMMAND = /nocorrect|noglob|repeat|coproc|\+=|\]=/;
const COMPOUND = new Set(["{", "if", "for", "while", "until", "case", "select", "[["]);
const OPENS_A_SUBSCRIPT = /^[A-Za-z_]\w*\[/;
// How many of the leading words the one at the head takes with it; 0 for a command's own name.
function precommandLength(words) {
  const [head, second = "", third = ""] = words;
  if (head === "nocorrect" || head === "noglob" || ASSIGNMENT.test(head)) return 1;
  if (head === "repeat") return 2;
  // In front of a `(…)` zsh reads no name and globs the group as git's argument, so a dispatch's git stays
  // the command, refused as `git (…)` is.
  if (head === "coproc" && third.startsWith("(")) return guarded && (normalizeHead(second) === "git" || gitStandIn([second])) ? 1 : 2;
  if (head === "coproc") return COMPOUND.has(third) ? 2 : 1;
  return OPENS_A_SUBSCRIPT.test(head) ? words.findIndex((word) => /\]\+?=/.test(word)) + 1 : 0;
}

// Drop leading env-assignments, grouping tokens, reserved words and loop headers so the head
// re-derives to the real command. Returns the remaining tokens (possibly none).
function stripLeading(tokens) {
  let t = tokens;
  for (;;) {
    if (!t.length) return t;
    const head = t[0];
    if (PLAIN_ASSIGNMENT.test(head) || RESERVED.has(head) || /^\(+$/.test(head)) { t = t.slice(1); continue; }
    if (LOOP_HEADS.has(head)) {
      const doAt = t.indexOf("do");
      t = behindTheList(t) ?? (doAt === -1 ? [] : t.slice(doAt + 1));
      continue;
    }
    const taken = dropsPrecommands ? precommandLength(t) : 0;
    if (!taken) return t;
    t = t.slice(taken);
  }
}

// RTK, the token-saving CLI proxy, rewrites `git status` to `rtk git status` in its own PreToolUse
// hook, and an agent may type that form itself, so `rtk` is a transparent launcher (per `rtk --help`):
// `rtk [opts] git …` runs that git; `bypass` (`proxy` before rtk 1.0, still accepted), `err`, `test` and
// `summary` run the command after their own options; `rtk run …` runs its arguments through `sh -c`.
// Every other rtk subcommand filters one named tool, so a `git` after it is data (`rtk grep git src`).
const RTK_RAW_RUNNERS = new Set(["bypass", "proxy"]);
const RTK_LAUNCHERS = new Set([...RTK_RAW_RUNNERS, "err", "test", "summary"]);
// The words behind a command's name and the options that follow it.
function pastOptions(words) {
  let i = 1;
  while (i < words.length && words[i].startsWith("-")) i += 1;
  return words.slice(i);
}
// An rtk command's subcommand, the words from it on, and those a launcher is handed; null for another command.
function rtkCall(tokens) {
  if (normalizeHead(tokens[0] ?? "") !== "rtk") return null;
  const words = pastOptions(tokens);
  const sub = normalizeHead(words[0] ?? "");
  return { sub, words, handed: RTK_LAUNCHERS.has(sub) ? pastOptions(words) : null };
}
function unwrapRtk(tokens) {
  const call = rtkCall(tokens);
  if (call === null) return tokens;
  if (call.handed) return unwrapRtk(call.handed);
  if (call.sub === "run") return ["sh", ...call.words.slice(1)];
  return call.sub === "git" || call.sub === "gh" || holdsBlank(call.words[0]) ? call.words : tokens;
}
// `err`, `test` and `summary` join their words into a script for a shell, and a raw runner splits a lone one, so
// a quoted blank or separator, an assignment and a reserved word count there as they do at a line's start:
// the script a command hands them, or null where it holds none of these.
function rtkScript(command) {
  const quotes = command.some((word) => unquoted(word) !== word);
  for (let call = rtkCall(command); call?.handed; call = rtkCall(call.handed)) {
    const { sub, handed } = call;
    if ((quotes || stripLeading(handed) !== handed) && (!RTK_RAW_RUNNERS.has(sub) || handed.length === 1)) return handed.map(unquoted).join(" ");
  }
  return null;
}

// A redirection is not an argument: `xargs git < s` hands git no word, and `git 2>/dev/null stash`
// runs stash. Each is dropped with its target, the next word unless glued on (`<s`, `2>/dev/null`); a
// process substitution (`<(…)`) is not one.
const REDIRECT_OPERATOR = /(?:&>>|&>|<<<|<<-|<<|<>|<&|>&|>>|>\||<|>)(?!\()/.source;
const REDIRECTION = new RegExp(`^\\d*${REDIRECT_OPERATOR}`);
function withoutRedirections(tokens) {
  const kept = [];
  for (let k = 0; k < tokens.length; k += 1) {
    const operator = REDIRECTION.exec(tokens[k])?.[0];
    if (operator === undefined) kept.push(tokens[k]);
    else if (operator === tokens[k]) k += 1;
  }
  return kept;
}
// Words split at blanks are read twice: as split, and with each also ended at a redirection glued to it
// (`stash>/dev/null` runs stash). A quoted script's first word looks like that (`'true>x;git`), so the
// cut reading only ever adds a denial. A cut word takes no next word: `a->` may be quoted text.
const GLUED_REDIRECTION = new RegExp(`^((?:\\\\[\\s\\S]|'[^']*'|"(?:[^"\\\\]|\\\\[\\s\\S])*"|'(?![^']*')|"(?![^"]*")|[^\\\\'"<>&])+)${REDIRECT_OPERATOR}`);
const cutAtRedirections = (words) =>
  withoutRedirections(words.map((word) => (REDIRECTION.test(word) ? word : GLUED_REDIRECTION.exec(word)?.[1] ?? word)));
const BLANK_READINGS = [withoutRedirections, cutAtRedirections];
const blankReadings = (words) => BLANK_READINGS.map((read) => read(words));
// stripLeading drops env-assignments, `{`/`(` grouping tokens and reserved words so the head is
// the real command — `{ git reset; }`, `( git reset )` and `do git reset` must not hide the git.
// (normalizeHead additionally strips a grouping char glued to the head, e.g. `(git`.)
// A command's words past its reserved words and `rtk`, and the assignments in front of it (`GIT_DIR=… git …`).
function commandIn(raw) {
  const tokens = stripLeading(raw);
  return { tokens: unwrapRtk(tokens), env: raw.slice(0, raw.length - tokens.length).filter((t) => ASSIGNMENT.test(t)) };
}
// The shell's own reading of a segment's words decides. The split at every blank, the wider one for
// finding a git, is judged first where a quote is open or a substitution is in the way. It is judged
// too, with the words cut into pieces, for a launcher, for a command word holding a blank, which `rtk`
// splits, and for a `-c` value holding one, which git may run as a command: a launcher may run a
// here-string, which the words drop as a redirection's target. On the main thread a `-c` value naming
// only who commits is no such command. Behind a launcher that reaches no shell those splits are `loose`:
// they cut a quoted message and a comment into words, so the cycle, lock and push rules do not judge them.
const splitAtBlanks = (text) => openGroups(text.split(/\s+/).filter(Boolean));
const IDENTITY_VALUE = /^(?:user|author|committer)\.(?:name|email)=/i;
const holdsBlank = (word = "") => /\s/.test(word);
const launches = (tokens) => tokens.length > 0 && (WRAPPERS.has(normalizeHead(tokens[0])) || launchesCommand(tokens));
// rtk splits a command word holding a blank (`env rtk 'git stash'`), so that word is no quoted data.
const rtkSplits = (tokens) => [pastLaunchers(tokens), ...findCommands(tokens)].some((run) => holdsBlank(rtkCall(run)?.words[0]));
const setsSpacedConfig = (tokens) => normalizeHead(tokens[0] ?? "") === "git" &&
  tokens.slice(1, gitSubcommand(tokens).i).some((token, k, options) =>
    normalizeArg(options[k - 1] ?? "") === "-c" && holdsBlank(token) && (guarded || !IDENTITY_VALUE.test(normalizeArg(token))));
function segmentReadings(segment) {
  const scan = scanShell(segment);
  const substitutions = (scan?.substitutions ?? []).filter((sub) => sub.top);
  const words = wordsOf(replaceSpans(segment, substitutions.map((sub) => [sub.start, sub.end, standsFor(segment, sub)])));
  const command = commandIn(withoutRedirections(words));
  const spaced = () => blankReadings(splitAtBlanks(segment)).map(commandIn);
  if (scan === null) return [...spaced(), command];
  const { tokens, env } = command;
  const loose = launches(tokens) && !reachesAShell(tokens) && !rtkSplits(tokens);
  const split = (more = []) => [...[...spaced(), ...more].map((reading) => ({ ...reading, loose })), command];
  if (substitutions.length) return split();
  const pieces = tokens.flatMap(splitAtBlanks);
  return launches(tokens) || launches(pieces) || holdsBlank(tokens[0]) || setsSpacedConfig(tokens) ? split([{ tokens: pieces, env }]) : [command];
}

// `${…}` and `NAME=(…)` are one word to the shell, whatever blanks and separators they hold.
const QUOTED_OR_ESCAPED = String.raw`\\[\s\S]|'[^']*'|"[^"\\]*(?:\\[\s\S][^"\\]*)*"`;
const PARAMETER_WORD = new RegExp(String.raw`\$\{(?:${QUOTED_OR_ESCAPED}|[^{}'"\\])*\}`, "g");
const ARRAY_WORD = new RegExp(String.raw`((?<![^\s;&|(])[A-Za-z_]\w*(?:\[\w*\])?\+?=)\((?:${QUOTED_OR_ESCAPED}|[^()'"\\])*\)`, "g");
// The text with each such word cut short, innermost first; `scanShell` bounds how deep they nest.
function withShortWords(text) {
  let short = text;
  for (let depth = 0; depth < MAX_NESTING; depth += 1) {
    const next = short.replace(PARAMETER_WORD, "$x");
    if (next === short) break;
    short = next;
  }
  return short.replace(ARRAY_WORD, "$1x");
}

// The text's commands, cut at every separator, and `whole`, those the shell ends elsewhere; each read as
// written and with its long words cut short.
// `moves`: whether the cycle rule judges these readings, which cut what a substitution holds into pieces.
function classifySegments(text, whole = [], moves = true) {
  const commands = [text, withShortWords(text)].flatMap((reading) => reading.split(SEPARATORS));
  for (const segment of new Set([...commands, ...whole, ...whole.map(withShortWords)])) {
    for (const { tokens, env, loose } of segmentReadings(segment)) {
      const reason = classifyCommand(tokens, env, moves && !loose, loose);
      if (reason) return reason;
    }
  }
  return null;
}

// Under a lock, and for stash during a cycle, a git whose subcommand the guard cannot read is denied.
function unreadableSubcommandReason() {
  if (guarded) return null; // a dispatch's allowlist already denies every subcommand it cannot read
  if (driveLock !== null) return driveDenyReason(UNREADABLE_SUBCOMMAND);
  if (cycleStage !== null)
    return denyReason("", `${UNREADABLE_SUBCOMMAND}, so it may be \`git stash\` (deny-on-ambiguity). Write the subcommand out.`, undefined,
      { rule: "unreadable-subcommand" });
  return null;
}

// What a launcher reads before the command it runs, per its man page: `values`, the short options
// taking the next word as their value unless it is glued on (`-u me`, `-ume`); `long`, the long
// options doing the same (`--signal KILL`; `--signal=KILL` is one word for any long option);
// `commands` and `longCommands`, the options whose value is the command itself (`env -S 'git …'`,
// `flock -c`); `optional`, short options whose value can only be glued on (xargs' `-i{}`);
// `operands`, the words before the command (`timeout 30`, `flock f`, `ssh host`); `assignments`,
// whether NAME=value words may come first. Every other option is a flag, as is every option of an
// unlisted launcher. `passes` marks a launcher that only runs the command after it, the kind a heredoc's
// line may use (#677): `flags` and `long` name the valueless options known to change neither which command
// that is nor where it is found, `moves` the options with a value that do, `operand` an operand's shape.
const SHELL_OPTIONS = { values: "oO", long: ["--rcfile", "--init-file"] };
const LAUNCHER_OPTIONS = new Map([
  ["sh", SHELL_OPTIONS], ["bash", SHELL_OPTIONS], ["zsh", SHELL_OPTIONS], ["dash", SHELL_OPTIONS],
  ["xargs", { values: "EILnPsadJRS", optional: "eil", long: ["--arg-file", "--delimiter", "--max-args", "--max-procs", "--max-chars", "--process-slot-var"] }],
  ["env", { values: "uCP", commands: "S", long: ["--unset", "--chdir"], longCommands: ["--split-string"], assignments: true,
    passes: { flags: "i0v", long: ["--ignore-environment", "--null", "--debug"], moves: ["-C", "-P", "--chdir"] } }],
  ["exec", { values: "a" }],
  ["nice", { values: "n", long: ["--adjustment"], passes: { flags: "0123456789" } }],
  ["time", { values: "of", long: ["--output", "--format"], passes: { flags: "plv" } }],
  ["timeout", { values: "sk", long: ["--signal", "--kill-after"], operands: 1,
    passes: { flags: "v", long: ["--verbose", "--preserve-status", "--foreground"], operand: /^\d+(?:\.\d+)?[smhd]?$/ } }],
  ["watch", { values: "nq", long: ["--interval", "--equexit"] }],
  ["sudo", { values: "aCcDghpRrTtUu", long: ["--user", "--group", "--host", "--prompt", "--close-from", "--chdir", "--chroot", "--role", "--type", "--command-timeout", "--other-user", "--login-class"], assignments: true }],
  ["doas", { values: "uC" }],
  ["chrt", { values: "TPD", long: ["--sched-runtime", "--sched-period", "--sched-deadline"], operands: 1 }],
  ["taskset", { operands: 1 }],
  ["ionice", { values: "cnpPu", long: ["--class", "--classdata", "--pid", "--pgid", "--uid"] }],
  ["stdbuf", { values: "ioe", long: ["--input", "--output", "--error"] }],
  ["unshare", { values: "RwSG", long: ["--root", "--wd", "--setuid", "--setgid", "--propagation", "--setgroups"] }],
  ["caffeinate", { values: "tw" }],
  ["flock", { values: "wE", commands: "c", long: ["--timeout", "--wait", "--conflict-exit-code"], longCommands: ["--command"], operands: 1 }],
  ["strace", { values: "abeEIoOpPsSuUX" }],
  ["ltrace", { values: "aADeFlnopsuwx" }],
  ["proxychains", { values: "f" }], ["proxychains4", { values: "f" }],
  ["arch", { values: "de", long: ["-arch"] }],
  ["chroot", { values: "gGu", operands: 1 }],
  ["runcon", { values: "urtl", operands: 1 }],
  ["ssh", { values: "BbcDEeFIiJLlmOoPpQRSWw", operands: 1 }],
  ["script", { values: "tEIOBTmo", commands: "c", operands: 1 }],
]);
// A word that can name a command; past the options, any other word (`'{`, a priority the grammar does
// not know) is passed over on the way to it.
const COMMAND_NAME = /^[A-Za-z_][\w.+-]*$/;
// The command a launcher runs — empty when it runs none — and the options it was given (name →
// value, "" for a flag), with the names assigned first and `end`, where both stop. Among the operands and
// the words passed over, a `git` is the command; past the operands, so is a word `mayBeCommand` takes.
function launchedCommand(head, words, mayBeCommand = () => false) {
  const { values = "", optional = "", commands = "", long = [], longCommands = [], operands = 0, assignments = false } = LAUNCHER_OPTIONS.get(head) ?? {};
  const options = new Map();
  const names = [];
  let k = 0;
  const assigns = () => assignments && PLAIN_ASSIGNMENT.test(normalizeArg(words[k] ?? ""));
  const assign = () => names.push(normalizeArg(words[k++]).split("=")[0]);
  const found = (command) => ({ command, options, names, end: k });
  nextWord: while (k < words.length) {
    const word = normalizeArg(words[k]);
    if (word === "--") {
      k += 1;
      while (assigns()) assign();
      break;
    }
    if (assigns()) { assign(); continue; }
    if (!/^[-+]/.test(word)) break;
    k += 1;
    if (word.startsWith("+")) options.set(word, "");
    if (word.startsWith("--") || long.includes(word)) {
      const eq = word.indexOf("=");
      const [name, glued] = eq === -1 ? [word, undefined] : [word.slice(0, eq), word.slice(eq + 1)];
      if (longCommands.includes(name)) {
        options.set(name, "");
        return found(glued === undefined ? words.slice(k) : [glued, ...words.slice(k)]);
      }
      options.set(name, glued ?? (long.includes(name) ? normalizeArg(words[k++] ?? "") : ""));
      continue;
    }
    for (let c = 1; c < word.length; c += 1) {
      const letter = word[c];
      const rest = word.slice(c + 1);
      if (commands.includes(letter)) {
        options.set(`-${letter}`, "");
        return found(rest ? [rest, ...words.slice(k)] : words.slice(k));
      }
      if (values.includes(letter) || optional.includes(letter)) {
        options.set(`-${letter}`, rest || (values.includes(letter) ? normalizeArg(words[k++] ?? "") : ""));
        continue nextWord;
      }
      options.set(`-${letter}`, "");
    }
  }
  let at = k;
  for (let operand = 0; at < words.length && normalizeHead(words[at]) !== "git"; at += 1) {
    if (operand < operands) operand += 1;
    else if (COMMAND_NAME.test(normalizeArg(words[at])) || mayBeCommand(words[at])) break;
  }
  return found(words.slice(at));
}
// xargs runs its command with the words it reads appended, or put in place of its -I/-J string (`-i`
// and `--replace` default to `{}`): each is `xargsInput`, a word the guard cannot read.
let xargsInput;
function xargsCommand({ command, options }) {
  const replace = options.get("-I") || options.get("-J") ||
    (options.has("-i") || options.has("--replace") ? options.get("-i") || options.get("--replace") || "{}" : "");
  return replace ? command.map((word) => (word.includes(replace) ? xargsInput : word)) : [...command, xargsInput];
}

// Where every `xargs` the main thread's command names reads a pipe straight from a git that prints file names,
// what it adds is paths, and is spelled as a glob of them. From any other source, a file named by -a or `<`
// included, it may be an option.
const NAMES_ONLY = { diff: /^--name-only$/, grep: /^(?:-l|--files-with-matches|--name-only)$/ };
function printsFileNames(words) {
  const { tokens } = commandIn(words);
  // A word closing a group means the pipe carries what the whole group prints.
  if (normalizeHead(tokens[0] ?? "") !== "git" || words.some((word) => word === "}" || word.endsWith(")"))) return false;
  const { i } = gitSubcommand(tokens);
  const sub = normalizeHead(tokens[i] ?? "");
  const args = tokens.slice(i + 1).map(normalizeArg);
  if (sub === "ls-files") return !args.some((arg) => isLongOption(arg, "format"));
  return Object.hasOwn(NAMES_ONLY, sub) && args.some((arg) => NAMES_ONLY[sub].test(arg));
}
function xargsReadsOnlyPaths(text) {
  const named = text.match(/\bxargs\b/g)?.length;
  const scan = named && scanShell(text);
  if (!scan) return false;
  const commands = segmentCommands(text, scan).map(({ line }, k) => ({ words: wordsOf(line), sep: scan.segments[k].sep }))
    .filter(({ words, sep }) => words.length || sep !== "\n"); // `… |⏎ xargs`
  const runs = commands.map(({ words }, k) => ({ words, tokens: commandIn(words).tokens, before: commands[k - 1] }))
    .filter(({ tokens }) => normalizeHead(tokens[0] ?? "") === "xargs");
  // One named elsewhere, in a quoted script or a substitution, has a source the guard does not see.
  return runs.length === named && runs.every(({ words, tokens, before }) => {
    const options = [...launchedCommand("xargs", tokens.slice(1)).options.keys()];
    return before?.sep === "|" && printsFileNames(before.words) &&
      !options.some((option) => option === "-a" || option.startsWith("--a")) && !words.some((word) => /^\d*<(?!\()/.test(word));
  });
}

// Under `local-commits-only` devcycle pushes nothing on its own, but the user may: what the main thread is
// about to push or open is put to them, unless something else on the line is denied; an agent's is denied.
// `gh` has no `-C`, so it acts where the call runs; a `--head` that names another branch than the cycle's is
// not the cycle's.
let toConfirm; // each push and pull request the user is asked about, as described, and whether the git policy asks
const HEAD_GLUED = /^(?:--head=|-H=?(?=.))/;
const REPO_GLUED = /^(?:--repo=|-R=?(?=.))/;
// gh's words apart from `--repo` and `--head`, and those two's values as typed.
function ghArguments(tokens) {
  const words = [];
  let head, repo;
  for (let k = 1; k < tokens.length; k += 1) {
    const word = normalizeArg(tokens[k]);
    if (/^(?:-R|--repo)$/.test(word)) repo = tokens[(k += 1)] ?? "";
    else if (REPO_GLUED.test(word)) repo = tokens[k];
    else if (/^(?:-H|--head)$/.test(word)) head = tokens[(k += 1)] ?? "";
    else if (HEAD_GLUED.test(word)) head = tokens[k];
    else if (!word.startsWith("-")) words.push(word);
  }
  return { words, head, repo };
}
function describePullRequest(tokens) {
  const { head, repo } = ghArguments(shellWords(tokens));
  const value = (typed, glued) => (/[$`\u0001]/.test(typed) ? "filled in by the shell" : `\`${normalizeArg(typed).replace(glued, "")}\``);
  const where = repo === undefined ? "no repository typed: gh picks it" : `repository ${value(repo, REPO_GLUED)}`;
  const what = head === undefined ? `no branch typed: the current one is \`${currentBranch(cwd)}\`` : `branch ${value(head, HEAD_GLUED)}`;
  return `\`gh pr create\` (${where}, ${what})`;
}
function opensAPullRequest(tokens) {
  const { words, head } = ghArguments(tokens); // a head the shell fills in may be the cycle's branch
  if (words[0] !== "pr" || !["create", "new"].includes(words[1])) return false;
  if (guarded) return true;
  const own = cycleField(/^- branch:[ \t]*(\S+)/m);
  const elsewhere = head !== undefined && own !== undefined && readableWord(head) &&
    normalizeArg(head).replace(HEAD_GLUED, "").replace(/^[^:]*:/, "") !== own;
  return !elsewhere && actsOnTheCycle({ dirs: [] }, []);
}

// A command word that is a substitution naming git (`$(which git)`, `` `command -v git` ``) or the
// variable $GIT, double-quoted or not, runs git as surely as the word git itself. A split at
// blanks leaves a substitution spread over several tokens; returns how many make up the word, or 0.
function gitStandIn(tokens) {
  if (/^\$\{?git\}?$/i.test(normalizeHead(tokens[0]))) return 1;
  const quote = tokens[0].startsWith('"') ? '"' : "";
  if (!/^(?:\$\(|`)/.test(tokens[0].slice(quote.length))) return 0;
  const line = tokens.join(" ");
  const sub = scanShell(line)?.substitutions.find((s) => s.top && s.start === quote.length);
  const end = sub && sub.end + quote.length;
  if (!sub || !GIT_WORD.test(sub.inner) || line.slice(sub.end, end) !== quote || (end < line.length && line[end] !== " ")) return 0;
  return line.slice(0, end).split(" ").length;
}

// The command behind a chain of launchers, followed no further than a person writes one.
function pastLaunchers(tokens) {
  let run = tokens;
  for (let depth = 0; depth < LAUNCHER_CHAIN && WRAPPERS.has(normalizeHead(run[0] ?? "")); depth += 1)
    run = launchedCommand(normalizeHead(run[0]), run.slice(1)).command;
  return run;
}

// What is judged behind a launcher chain that names no git: the interpreter it reaches, with the code it runs,
// or, where a pull request is put to the user, its `gh`; null for anything else. The first word naming an
// interpreter is taken from where the chain ends, so a long one is read once.
function judgedBehind(command) {
  const run = pastLaunchers(command);
  const reached = pushNeedsConsent ? unwrapRtk(run) : [];
  if (normalizeHead(reached[0] ?? "") === "gh") return reached;
  const at = run.findIndex(namesInterpreter);
  return at !== -1 && runsCode(run.slice(at)) ? run.slice(at) : null;
}

// The names the line assigns a value that may make git run a program, read once, for an export apart from it.
let runners;
const assignedRunners = () => (runners ??= new Set(command.split(SEPARATORS).flatMap(quotedBlankWords).map(normalizeArg)
  .filter(mayRunACommand).map((assignment) => ASSIGNMENT.exec(assignment)[1])));
// Whether a command exports such a variable, with its value, by its name alone or by exporting every one.
function exportsARunner(head, args) {
  if (EXPORTS.has(head)) return args.some((arg) => mayRunACommand(arg) || assignedRunners().has(arg));
  return (head === "set" || head === "setopt") && args.some((arg) => /^-[A-Za-z]*a/.test(arg) || /^all_?export$/i.test(arg)) && assignedRunners().size > 0;
}

// A quoted script split at blanks starts with its open quote. The cycle rule judges such a script as its own
// text (`shellRunSpans`), where its separators still end a command.
const OPENS_A_QUOTE = /^(['"])(?!.*\1)/s;
let namesGit;
// `moves`: whether the cycle rule judges this reading of the command. `loose`: the lock and push rules skip
// it too.
function classifyCommand(written, env, moves = true, loose = false, direct = true) {
  const tokens = unwrapRtk(written); // what a launcher or a find runs may start with `rtk`
  if (!tokens.length) return null;
  const standIn = gitStandIn(tokens);
  if (standIn) return classifyCommand(["git", ...tokens.slice(standIn)], env, moves, loose, direct);
  const head = normalizeHead(tokens[0]);
  // What is assigned in front of a command that runs others reaches the git it runs.
  if (guarded && env.some((a) => mayRunACommand(normalizeArg(a))) && (runsText(tokens) || launchesCommand(tokens)) && (namesGit ??= GIT_WORD.test(command)))
    return denyReason("set a variable that can make git run a command in front of a command that runs others, on a line that runs git. Leave it out.", "",
      undefined, { rule: "runner-variable" });
  if (head === "find") {
    for (const launched of findCommands(tokens)) {
      const reason = classifyCommand(launched, [], moves, loose, false);
      if (reason) return reason;
    }
    return null;
  }
  const code = runsCode(tokens);
  if (WRAPPERS.has(head) || code) {
    // A wrapper's argument is often a quoted script (`sh -c 'git checkout -- x'`): the reading that
    // splits it at blanks leaves a quote character glued to the word (`'git`, `"git`), and a wrapper may
    // also name git by path — normalizeHead reduces every such spelling to `git` before comparing.
    const words = code ? codeWords(tokens.slice(1)) : tokens.slice(1);
    const launch = code ? null : launchedCommand(head, words);
    if (!words.some((t) => normalizeHead(t) === "git")) { // e.g. `timeout 30 npm test` → allow; `timeout 30 node -e '…'` is read on
      const behind = launch && judgedBehind(launch.command);
      return behind && classifyCommand(behind, [], moves, loose, false);
    }
    // `command -v git` and `command -V git` say where git is and run nothing.
    if (head === "command" && (launch.options.has("-v") || launch.options.has("-V"))) return null;
    if (!guarded && driveLock !== null && mentionsDriveWord(words)) return driveDenyReason();
    if (guarded || mentionsStash(words)) // git behind a wrapper we cannot see into
      return denyReason(
        `run git behind a shell wrapper (deny-on-ambiguity). ${droppedByAgent("wrapper")}`,
        `a git behind a shell wrapper can hide one (deny-on-ambiguity). Write the command without the wrapper; ${STASH_READS_ONLY}`,
        undefined, { rule: "launched-git" }
      );
    return launch && classifyCommand(head === "xargs" ? xargsCommand(launch) : launch.command, [], moves && !OPENS_A_QUOTE.test(launch.command[0] ?? ""), loose, false);
  }
  if (head === "gh" && pushNeedsConsent && (guarded || moves) && opensAPullRequest(tokens)) {
    // Not `denyReason`: a subagent's refusal there is about reading git, and this one is not.
    if (guarded)
      return denial(`devcycle: ${isDevcycleAgent ? dispatchName : subagentName} may not open a pull request while the cycle's gitPolicy is ` +
        "local-commits-only; report that it needs opening and leave it to the main session.", { rule: "pull-request" });
    toConfirm.set(describePullRequest(tokens), true);
  }
  // Whether the command names git is tested once, as `groupCloser` is, however many exports it holds.
  if (guarded && exportsARunner(head, tokens.slice(1).map(normalizeArg)) && (namesGit ??= GIT_WORD.test(command)))
    return denyReason("export a variable that can make git run a command on a line that runs git. Leave the export out.", "",
      undefined, { rule: "runner-variable" });
  if (head !== "git") return null; // non-git command (basename never `git`) → allowed
  const { i, repo } = gitSubcommand(tokens);
  if (tokens[i] !== undefined && !readableWord(tokens[i])) {
    const reason = unreadableSubcommandReason();
    if (reason) return reason;
  }
  if (!guarded && !loose && driveLock !== null) {
    const moved = movesTheCheckout(subcommandOf(tokens, i), argumentsOf(tokens, i).map(normalizeArg)) || movesHere(tokens, i, repo);
    const why = fillsDestructiveOption(tokens, i) ? unreadableOption(subcommandOf(tokens, i)) : moved ? "" : null;
    if (why !== null && insideDriveRoot(repo, env)) return driveDenyReason(why);
  }
  if (!guarded && moves && cycleStage !== null) {
    const unread = mayDestroy(tokens, i);
    const behind = behindTheCd(repo, subcommandOf(tokens, i));
    const movesThere = () => behind.some(({ from, there }) => movesHere(tokens, i, there, undefined, from));
    const destroys = unread || movesHere(tokens, i, repo) || movesThere();
    // The call's folder is not the only one to read a git from: a `cd` moves the shell first.
    const into = destroys && behind.some(({ from, there }) => actsOnTheCycle(there, env, from));
    if (into || (destroys && actsOnTheCycle(repo, env))) {
      const copy = into ? null : scratchCopy(tokens, i, repo, direct);
      const written = writtenArguments(tokens, i);
      if (!passesThere(copy, subcommandOf(tokens, i), argumentsOf(tokens, i), unread))
        return cycleDenyReason(subcommandOf(tokens, i), unread && !movesHere(tokens, i, repo, written), written, repo, copy, argumentsOf(tokens, i));
    }
  }
  if (!guarded && !loose && cycleStage !== null && normalizeHead(tokens[i] ?? "") === "push") {
    const why = pushRefusal(tokens, i, repo, env);
    if (why !== null) return denyReason("", why, "this git push", { rule: "protected-push", subcommand: "push" });
    // A reading that cuts a substitution into pieces may meet a push a message only names; what it runs is read apart.
    const byPolicy = pushNeedsConsent && moves && actsOnTheCycle(repo, env);
    const loss = moves ? pushLoss(tokens, i, repo) : null;
    if (byPolicy || loss !== null) toConfirm.set(`${describePush(tokens, i, repo)}${loss === null ? "" : `, which ${loss}`}`, byPolicy);
  }
  if (guarded) {
    const refusal = dispatchRefusal(tokens, i, env);
    return refusal && denyReason(refusal, "", undefined, { rule: "read-only", subcommand: subcommandOf(tokens, i) });
  }
  return stashIsDestructive(tokens, i)
    ? denyReason("", `\`git ${normalizeHead(tokens[i] ?? "") || "stash"}\` discards every in-flight implementer's uncommitted edits ` +
      `across the shared checkout. ${READING_FORMS.stash}; commit the work instead.`, undefined, { rule: "stash", subcommand: "stash" })
    : null;
}

// What a command can do with text it carries as DATA — a quoted heredoc body, single-quoted text —
// is decided by every command on its line, not by the one that reads it: `cat <<'EOF' | sh`,
// `cat <<'EOF' > s.sh` + `bash s.sh`, `eval "$(cat <<'EOF' …)"` and `printf '…' | xargs git` all run
// the data. So data counts as data only on a line made entirely of INERT commands — commands that
// never execute an argument or their input — with no substitution (but one in a heredoc body that is
// data, below), no `${…}` beyond `${NAME}` and no `(` glued to a word (scanShell's `complex`), and
// no leading assignment (`GIT_*=`, `PAGER=`,
// `BASH_ENV=` change what a later command runs). git is inert only with a read-only subcommand or
// `add`, and without `-c`/`--config-env`/`--exec-path`, which make it run a command; printf only
// without `-v`, which assigns (and evaluates an array subscript); `test`/`[` never, for the same
// reason. Anything else is read exactly as before this parser existed, apart from single-quoted
// text held to the substitution standard below.
const INERT_COMMANDS = new Set(["cat", "tee", "echo", "printf", "mkdir", "touch", "ls", "wc", "head", "tail", "grep", "cd", "pwd", "true"]);
// The heredoc readers: they copy the body to a file or to the output and nothing else. devcycle's
// own task-dispatch.mjs is one too, run alone — it writes the brief it reads on stdin to .devcycle/briefs/.
const HEREDOC_READERS = new Set(["cat", "tee"]);
const PLAIN_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const EXPORTS = new Set(["export", "declare", "typeset"]);
const PIPES = new Set(["|", "|&"]);
// A command name with any redirection glued to it dropped (`cat>f`, `bash<<'EOF'`).
const commandName = (token) => normalizeHead(token.split(/[<>]/)[0]);
// Only devcycle's own script is that reader: named through the plugin-root variable, or by the
// absolute path the playbooks render that variable to — this hook's own plugin root — and run as the
// whole command with no redirection. Any other task-dispatch.mjs may be one the same command just
// wrote, and a command that also writes a file (`cat > …`, `tee`, a glob) may rewrite this one first.
// The scripts/ path is the stub older briefs name, kept until #608.
const TASK_DISPATCH = ["src/execute/task-dispatch.mjs", "scripts/task-dispatch.mjs"];
const PLUGIN_ROOT_TASK_DISPATCH = new Set(TASK_DISPATCH.flatMap((path) => [`\${CLAUDE_PLUGIN_ROOT}/${path}`, `$CLAUDE_PLUGIN_ROOT/${path}`]));
// The path as the disk spells it. Plain `realpathSync` keeps the letter case it was handed, so on a disk that
// ignores case one checkout would pass for two.
const realPath = (path) => { try { return realpathSync.native(path); } catch { return path; } };
const OWN_TASK_DISPATCH = new Set(TASK_DISPATCH.map((path) => realPath(join(PLUGIN_ROOT, path))));
function isTaskDispatch(tokens) {
  if (commandName(tokens[0]) !== "node") return false;
  const script = (tokens[1] ?? "").replace(/['"\\]/g, "");
  return PLUGIN_ROOT_TASK_DISPATCH.has(script) || (isAbsolute(script) && OWN_TASK_DISPATCH.has(realPath(script)));
}
// The segment running devcycle's task-dispatch.mjs when it is the command's only command and carries
// no redirection; null otherwise.
function loneTaskDispatch(text, scan) {
  const commands = scan.segments.filter((segment) => scannedTokens(text, segment).tokens.length);
  if (commands.length !== 1) return null;
  const [only] = commands;
  return !text.slice(only.start, only.end).includes(">") && isTaskDispatch(scannedTokens(text, only).tokens) ? only : null;
}
// `git grep -O` (`--open-files-in-pager`) hands the files it finds to a program, which may be a shell. In
// a group of short options, one before the `O` that takes a value makes the rest of the word that value.
const GREP_OPENS = /^(?:-(?:(?![ABCOefm])[A-Za-z0-9])*O|--op)/;
const GREP_VALUE_NEXT = /^-(?:(?![ABCOefm])[A-Za-z0-9])*[ABCefm]$/;
// An unquoted variable or brace list that begins a word may become any option.
const MAY_BECOME_AN_OPTION = /^(?:""|'')*(?:\$(?:[\w@*#?!$=~^+-]|\{)|\{[^}]*(?:,|\.\.))/;
// Read as whole words up to `--`, each substitution as one word, which may also come out empty: its
// words are not grep's, and one that is no read-only git is the tripwire's to deny. `filledIn` also
// counts a word that may become `-O`: only for reading a heredoc as text, since everywhere else a
// `git grep` is inert, and refusing there would deny lines that were never denied for it. A word takes the
// next one, or ends the options, only when typed exactly so (`'-e)'` is `-e` with its pattern), and after an
// option typed any other way none does.
function grepOpensFiles(args, { filledIn = false } = {}) {
  const line = args.join(" ");
  const substituted = (scanShell(line)?.substitutions ?? []).filter((sub) => sub.top).map((sub) => [sub.start, sub.end, SUBSTITUTED]);
  let isValue = false;
  let unsure = false;
  for (const word of withoutRedirections(wordsOf(replaceSpans(line, substituted)))) {
    if (filledIn && MAY_BECOME_AN_OPTION.test(word)) return true;
    const option = normalizeArg(word.replaceAll(SUBSTITUTED, "").replace(/^\$(?=['"])/, ""));
    if (!isValue) {
      if (word === "--" && !unsure) return false;
      if (GREP_OPENS.test(option)) return true;
      unsure ||= option !== word && option.startsWith("-");
    }
    isValue = !isValue && !unsure && GREP_VALUE_NEXT.test(word);
  }
  return false;
}
function gitIsInert(tokens) {
  const { i } = gitSubcommand(tokens);
  if (tokens.slice(1, i).map(normalizeArg).some((option) => CONFIGURES.test(option))) return false;
  const sub = normalizeHead(tokens[i] ?? "");
  if (sub === "grep" && grepOpensFiles(tokens.slice(i + 1))) return false;
  return gitOnlyReads(tokens, i) || sub === "add";
}
function isInert(tokens) {
  const name = commandName(tokens[0]);
  if (name === "git") return gitIsInert(tokens);
  if (name === "printf") return !tokens.includes("-v");
  return INERT_COMMANDS.has(name);
}
// The tokens of a scanned segment, split at the shell's own blanks, redirections kept, and whether an
// assignment was dropped on the way. (Unlike `splitAtBlanks`: here a word the shell keeps whole,
// `cat<U+00A0>x`, must not read as the inert `cat`.)
// Each segment is split once, however many of its quotes and substitutions ask.
const scanned = new WeakMap();
function scannedTokens(text, segment) {
  if (!scanned.has(segment)) {
    const { tokens, env } = commandIn(openGroups(text.slice(segment.start, segment.end).split(SHELL_BLANKS).filter(Boolean)));
    scanned.set(segment, { tokens, assigns: env.length > 0 });
  }
  return scanned.get(segment);
}
function lineIsInert(text, scan) {
  if (scan.complex || !scan.substitutions.every((sub) => expandsIntoData(text, scan, sub))) return false;
  const dispatch = loneTaskDispatch(text, scan);
  return scan.segments.every((segment) => {
    const { tokens, assigns } = scannedTokens(text, segment);
    return !assigns && (!tokens.length || segment === dispatch || isInert(tokens));
  });
}
// A heredoc's body is data when its reader is a heredoc reader and every command its output is piped
// into is one too (a pipe carries on past a line break: `cat <<'EOF' |` + body + `tee f`).
function readOnlyAsData(text, scan, k) {
  const isReader = (j) => {
    const { tokens } = scannedTokens(text, scan.segments[j]);
    return tokens.length > 0 && (HEREDOC_READERS.has(commandName(tokens[0])) || scan.segments[j] === loneTaskDispatch(text, scan));
  };
  if (!isReader(k)) return false;
  for (let j = k; PIPES.has(scan.segments[j].sep); ) {
    j += 1;
    while (scan.segments[j].sep === "\n" && !scannedTokens(text, scan.segments[j]).tokens.length) j += 1;
    if (!isReader(j)) return false;
  }
  return true;
}
// An unquoted heredoc body is data to the shell apart from its expansions, so one a heredoc reader
// takes is data when each substitution in it names no git: its output only becomes file content.
const expandsIntoData = (text, scan, sub) =>
  !GIT_WORD.test(sub.inner) &&
  scan.heredocs.some((doc) => doc.top && !doc.quoted && doc.start <= sub.start && sub.end <= doc.end && readOnlyAsData(text, scan, doc.segment));

// A substitution that names no git and whose output only becomes arguments of a command that is
// neither git nor a launcher cannot run or assemble a git that the same command with that output
// written out literally would not show the segment classifier — so it no longer trips the wire
// (#276: `git diff --stat -- f; echo "checked at $(date)"`), whatever else that command's words
// name: a driven session's `task-commit.mjs --test-cmd "TMPDIR=$(mktemp -d); node --test
// tests/unit/block-destructive-git.test.mjs" --subject "…checkout…"`, or the same flags on the
// task-verdict.mjs call that commits an accept, runs no git through it. Every
// other substitution keeps the wire over the whole command, where git and its subcommand may sit on
// opposite sides of it (`$(which git) stash`, `git $(echo stash)`). A `complex` line keeps it too:
// there the scanner's view of where a substitution ends may not be the shell's. So does a command
// that stores its arguments or input in a variable a later `git $x` would read.
const SETS_VARIABLES = new Set(["read", "mapfile", "readarray", "declare", "typeset", "local", "export", "readonly", "let", "getopts", "vared"]);
function feedsNoGit(text, segment) {
  const { tokens, assigns } = scannedTokens(text, segment);
  if (assigns || !tokens.length || /[$`]/.test(tokens[0])) return false;
  const name = normalizeHead(tokens[0]);
  if (SETS_VARIABLES.has(name) || (name === "printf" && tokens.includes("-v"))) return false;
  return /^[\w.+-]+$/.test(name) && name !== "git" && name !== "source" && name !== "." && !WRAPPERS.has(name) && !launchesCommand(tokens);
}
function harmlessSubstitution(text, scan, sub) {
  return !scan.complex && sub.top && !GIT_WORD.test(sub.inner) && feedsNoGit(text, scan.segments[sub.segment]);
}

// A substitution body's command, its words split where its quotes can be read: a substitution inside it
// is in the way of that.
function bodyCommand(inner, scan, j) {
  const segment = scan.segments[j];
  if (scan.substitutions.some((sub) => sub.top && sub.segment === j)) return scannedTokens(inner, segment);
  const { tokens, env } = commandIn(quotedBlankWords(inner.slice(segment.start, segment.end)));
  return { tokens, assigns: env.length > 0 };
}

// A dispatch's substitution that names git is classified instead of denied on sight (#276) when it
// only reads: its body is read-only gits, each pipeline led by one and continued by inert commands
// (`$(git diff --name-only | head -1)`), and its own text, nesting included, passes the guard.
function readOnlyBody(inner) {
  const scan = scanShell(inner);
  if (!scan || scan.complex || scan.heredocs.length) return false;
  return BLANK_READINGS.every((read) => {
    let fedByGit = false;
    return scan.segments.every((segment, j) => {
      const { tokens: words, assigns } = bodyCommand(inner, scan, j);
      const tokens = read(words);
      if (assigns) return false;
      if (!tokens.length || /^\(*cd$/.test(tokens[0])) return true; // the builtin, never a `./cd` script
      const continuesPipeline = j > 0 && PIPES.has(scan.segments[j - 1].sep);
      if (!continuesPipeline) fedByGit = false;
      if (normalizeHead(tokens[0]) !== "git") return continuesPipeline && fedByGit && isInert(tokens);
      fedByGit = gitOnlyReads(tokens, gitSubcommand(tokens).i) && gitIsInert(tokens);
      return fedByGit;
    });
  });
}
// Stands for the substitution in its segment, so the words around it can be read.
const SUBSTITUTED = "\u0001";
// A process substitution gives the path of one file, so it stands as one and is never an option.
const SUBSTITUTED_PATH = `/dev/fd/${SUBSTITUTED}`;
const standsFor = (text, sub) => ("<>=".includes(text[sub.start]) ? SUBSTITUTED_PATH : SUBSTITUTED);
// A command word that is a whole JSON object (`{"q":…}`) starts with its key, through a brace list too, so
// a substitution further on never names what runs.
const JSON_OBJECT = /^\{"[^"\\$`\u0001]+":[\s\S]*\},?$/;
// The command a substitution stands in, with it as one opaque word. Its neighbours stand as `$_`, so no quote of
// theirs hides where a word ends.
function commandAround(text, scan, sub) {
  const { start, end } = scan.segments[sub.segment];
  return replaceSpans(text.slice(start, end), scan.substitutions
    .filter((other) => other.top && other.segment === sub.segment)
    .map((other) => [other.start - start, other.end - start, other === sub ? SUBSTITUTED : "$_"]));
}
// A process substitution a redirect feeds: `> >(…)`, `< <(…)`.
const fedByARedirect = (text, scan, sub) =>
  /^[<>]\(/.test(text.slice(sub.start, sub.start + 2)) && /[<>]\s*$/.test(text.slice(scan.segments[sub.segment].start, sub.start));
// Whether the substitution's output is run as code or becomes a git's command, subcommand or options
// before the subcommand: the segment holding it, read with the substitution as one opaque word, must
// not be headed by it, by eval/source/./a launcher or an interpreter's code option, and a git
// holding it must have a read-only subcommand in front of it. One a redirect feeds is not read as one.
function outputStaysData(text, scan, sub) {
  const line = commandAround(text, scan, sub);
  if (fedByARedirect(text, scan, sub)) return false;
  return blankReadings(quotedBlankWords(line)).every((raw) => {
    const stripped = stripLeading(raw);
    const tokens = unwrapRtk(stripped);
    if (!tokens.length) return true;
    if (raw.slice(0, raw.length - stripped.length).some((word) => word.includes(SUBSTITUTED))) return false;
    const head = normalizeHead(tokens[0]);
    if ((tokens[0].includes(SUBSTITUTED) && !JSON_OBJECT.test(tokens[0])) || head === "eval" || head === "source" || head === "." || WRAPPERS.has(head) || launchesCommand(tokens)) return false;
    if (head !== "git") return true;
    const { i } = gitSubcommand(tokens);
    return !tokens.slice(0, i + 1).some((word) => word.includes(SUBSTITUTED)) && gitOnlyReads(tokens, i) && gitIsInert(tokens);
  });
}
function readOnlySubstitution(text, scan, sub) {
  return guarded && !scan.complex && sub.top && verdict(sub.inner) === null && readOnlyBody(sub.inner) && outputStaysData(text, scan, sub);
}

// The wire is dropped (#865) for a line on which every git the guard finds named, in quotes, comments and heredocs too,
// reads and was read to its end; and every substitution passes by itself, picks nothing that runs at any depth, and
// arrives on no command's standard input where the line may run it; a script in quotes or in a heredoc that the guard
// sees the line run is read for the same. `settled` are those proven already, `unproven` is the text without what is
// known to be data, and `isData` says which heredocs are no shell script.
// Not seen: what a value stored from one holds (`X=$(cat s); eval "$X"`), what a script in a file holds (`sh s`), and
// the accepted holes docs/known-issues.md § Git guard lists.
const GIT_PROGRAM = /\bgit-core\b/;
// A heredoc may be a script that holds substitutions `scanShell` does not report: all of a quoted body, and what an
// unquoted one escapes. There a git that starts no command may be printed or handed on and then run with more words:
// `$(echo git branch) x`, `$(echo x | xargs git branch)`.
const unexpanded = (text, scan, doc) => replaceSpans(text.slice(doc.start, doc.end),
  scan.substitutions.filter((sub) => doc.start <= sub.start && sub.end <= doc.end).map((sub) => [sub.start - doc.start, sub.end - doc.start, "$_"]));
const mayAssembleAGit = (body) => SUBSTITUTION_TOKEN.test(body) && namedGits(body).some((git) => !git.asCommand);
// A script in quotes that the guard sees a shell run is read as the line is. One that is a substitution and nothing else
// is taken to run what it prints as `sh s` runs a file, though `eval` joins further words to it.
const ONLY_A_SUBSTITUTION = /^\s*(?:`[^`]*`|\$\([^()]*\))\s*$/;
const quotedScriptPicks = (script) => SUBSTITUTION_TOKEN.test(script) && !ONLY_A_SUBSTITUTION.test(script) &&
  picksWhatRuns(script, scanShell(script), new Set());
// Beside those `shellRunSpans` finds, `trap`, `alias` and `emulate` run what is quoted for them, and so does a shell
// written by name that takes `-c` behind a command the guard does not know. One named through a variable is not seen.
const RUN_QUOTED_LATER = new Set(["trap", "alias", "emulate"]);
function quotedScripts(text, scan) {
  // Each segment is asked once: a line may hold thousands of quoted words.
  const taking = new Set(scan.segments.filter((segment) => {
    const { tokens } = scannedTokens(text, segment);
    return RUN_QUOTED_LATER.has(normalizeHead(tokens.find((word) => word !== "command" && word !== "builtin") ?? "")) || tokens.some(takesCode);
  }));
  const quoted = [...scan.singleQuotes, ...scan.doubleQuotes].filter(([start]) => taking.has(segmentAt(scan, start)));
  return [...shellRunSpans(text, scan, false), ...quoted].map((span) => quotedContent(text, span));
}
function everyGitReads(text, scan, unproven, settled, isData) {
  return !GIT_PROGRAM.test(unproven) &&
    namedGits(unproven).every((git) => git.whole && namedGitVerdict(git) === "reads") &&
    // A quoted body is a script whoever writes it; what an unquoted one escapes only where the line may run it.
    !scan.heredocs.some((doc) => mayAssembleAGit(unexpanded(text, scan, doc)) && (doc.quoted || mayRunWhatItIsGiven(text, scan))) &&
    !feedsWhatMayRun(text, scan, settled) && !picksWhatRuns(text, scan, settled) && !bodyPicksWhatRuns(text, scan, isData) &&
    !quotedScripts(text, scan).some(quotedScriptPicks) &&
    scan.substitutions.every((sub) => settled.has(sub) ||
      (sub.top ? verdict(sub.inner) === null : !GIT_WORD.test(sub.inner) || readOnlyBody(sub.inner)));
}
// Whether some command of the line may run what it is given: one beside which `heredocText` takes no body as text, or an
// interpreter reading its program from standard input. What one command writes another may run, so every one counts.
function mayRunWhatItIsGiven(text, scan, commands = allCommands(text, scan)) {
  if (!commands || scan.complex) return true; // null where a nested part cannot be read
  const unsafe = unsafeVariables(commands);
  return commands.some((command) => !cannotRunText(command, unsafe) || readsItsProgram(reachedInterpreter(command.tokens)));
}
// Standard input from a here-string or a file: `<<<`, `<`, `<>`. A heredoc is told by its body.
const STANDARD_INPUT = /^\d*(?:<<<|<>|<(?![<&(]))/;
// Whether what a substitution prints arrives on standard input, by one of those or in a heredoc's body, on a line that
// may run it. Not counted is what a reading git prints, which passes on as `git show HEAD:x.sh | sh` does: a proven
// substitution's, and that of a `< <(…)`, a pipe by another spelling.
function feedsWhatMayRun(text, scan, settled) {
  const piped = scan.substitutions.filter((sub) => sub.top && text[sub.start] === "<" && fedByARedirect(text, scan, sub) &&
    verdict(sub.inner) === null && readOnlyBody(sub.inner));
  const known = [...settled, ...piped];
  const rest = replaceSpans(text, known.map(({ start, end }) => [start, end, "$_"]));
  const open = known.length ? scanShell(rest) : scan;
  const inABody = open.heredocs.some((doc) => open.substitutions.some((sub) => doc.start <= sub.start && sub.end <= doc.end));
  if (!inABody && !rest.includes("<")) return false;
  const commands = allCommands(rest, open);
  const onStandardInput = ({ line }) => wordsOf(line).some((word, k, words) => {
    const operator = STANDARD_INPUT.exec(word)?.[0];
    return operator !== undefined && (word.slice(operator.length) || (words[k + 1] ?? "")).includes(SUBSTITUTED);
  });
  if (commands && !inABody && !commands.some(onStandardInput)) return false;
  return mayRunWhatItIsGiven(rest, open, commands);
}
// Whether the output may name the command, become a word of a git, name a variable that is set, or reach a command
// that may run it: any command but those `cannotRunText` knows, by name, so a function of that name is not seen, and
// those that compare their words (though `[[ … -eq … ]]` evaluates them as arithmetic) or head a definition. So a
// launcher, `trap`, `alias`, a variable used as the command and a name the guard does not know all count.
const ONLY_COMPARE = new Set(["[", "[[", "test", "case", "function"]);
const NAMES_VARIABLES = new Set([...EXPORTS, "readonly", "local", "unset"]);
// A word up to and with its first unquoted `)`, or the whole of it.
const TO_A_CLOSER = /(?:[^\\'")]+|\\[\s\S]|'[^']*'|"[^"\\]*(?:\\[\s\S][^"\\]*)*")+\)?|[\s\S]/g;
const HEADS_A_COMMAND = (word) => word === "{" || word === "]]" || word.endsWith(")");
// A segment's words with each `)` ending one. zsh glues a command to its `{`.
const splitAtClosers = (words) => words.flatMap((word) => word.match(TO_A_CLOSER) ?? [])
  .flatMap((part) => (part.startsWith(`{${SUBSTITUTED}`) ? ["{", part.slice(1)] : [part]));
// A segment's words from where the command holding the substitution may start: the segment's start, and behind the last
// `)` of a `case` pattern or a function's `()`, or `{` or zsh's `]]` standing as a word, in front of it.
function fromItsCommandStarts(words) {
  const split = splitAtClosers(words);
  const holder = split.findIndex((word) => word.includes(SUBSTITUTED));
  const head = split.findLastIndex((word, k) => k < holder && HEADS_A_COMMAND(word));
  return [split, ...(head === -1 ? [] : [split.slice(head + 1)])].map(stripLeading);
}
// bash 4.1 and zsh name a descriptor a redirection opens (`{fd}>log cmd`).
const NAMED_DESCRIPTOR = /^\{\w+\}(?=[<>])/;
const wordsAround = (line) => quotedBlankWords(line).map((word) => word.replace(NAMED_DESCRIPTOR, ""));
// A command's words past `rtk` and the launchers the guard can read.
function runBehind(run) {
  const written = unwrapRtk(run);
  return launchedBy(written) ?? written;
}
// Whether a substitution is a command word of a segment, each of them standing in its line: asked of the line once.
function namesACommand(line) {
  return blankReadings(wordsAround(line)).some((reading) => {
    const split = splitAtClosers(reading);
    return split.some((word, k) => (k === 0 || HEADS_A_COMMAND(split[k - 1])) &&
      Boolean(runBehind(stripLeading(split.slice(k)))[0]?.includes(SUBSTITUTED)));
  });
}
function mayPickWhatRuns(text, scan, sub) {
  const holdsIt = (word) => word.includes(SUBSTITUTED);
  const words = wordsAround(commandAround(text, scan, sub));
  return blankReadings(words).flatMap(fromItsCommandStarts).some((run) => {
    const [first = "", ...rest] = runBehind(run);
    if (holdsIt(first)) return true;
    if (!rest.some(holdsIt)) return false;
    const head = normalizeHead(first);
    if (NAMES_VARIABLES.has(head)) return rest.some((word) => holdsIt(word.split("=")[0]));
    // A `case` pattern or `f()` in front is no command: the one behind it is read as well.
    if (ONLY_COMPARE.has(head) || first.endsWith(")") || /^\( ?\)/.test(rest.join(" "))) return false;
    return head === "git" || launchesCommand([first, ...rest]) || !cannotRunText({ tokens: [first, ...rest], names: [] }, new Set());
  });
}
// `$((…))` and `$[…]` are arithmetic. Where the `(` behind `$(` closes in front of the end, or a comment may hide
// where it does, both shells may read a substitution that holds a subshell (`$((cmd) )`).
function isArithmetic(text, sub) {
  if (text.startsWith("$[", sub.start)) return true;
  if (!text.startsWith("$((", sub.start) || /(?:^|[\s;&|()])#/.test(sub.inner)) return false;
  let depth = 0;
  for (const { 0: mark, index } of sub.inner.matchAll(GROUPING)) {
    if (mark === "(") depth += 1;
    else if (mark === ")" && (depth -= 1) === 0) return index === sub.inner.length - 1;
  }
  return false;
}
// The same at every depth: a substitution inside another is read in the command that holds it there. What a substitution
// prints into arithmetic is not counted as picking a command, though bash runs what a subscript in it holds (accepted);
// the substitutions further in are read as any other.
function picksWhatRuns(text, scan, settled, { inArithmetic = false, commandWordOnly = false } = {}) {
  if (!scan) return true;
  if (commandWordOnly && !inArithmetic && segmentCommands(text, scan).some(({ line, subs }) => subs.length && namesACommand(line))) return true;
  return outermost(scan.substitutions).some((sub) => {
    if (settled.has(sub)) return false;
    if (sub.top && !inArithmetic && !commandWordOnly && mayPickWhatRuns(text, scan, sub)) return true;
    const inner = scanShell(sub.inner);
    return picksWhatRuns(sub.inner, inner, new Set(inner?.substitutions.filter((nested) => readOnlySubstitution(sub.inner, inner, nested))),
      { inArithmetic: isArithmetic(text, sub), commandWordOnly });
  });
}
// A heredoc that a command of the line may run is a script whose substitutions the line's reading does not report: one
// that is a command there picks what runs, and where the guard sees a shell read the body, so does each that
// `picksWhatRuns` counts. It sees one that reads its input behind the launchers `launchedBy` passes, or at the end of a
// pipe with none in front. A body that does not parse is read for a substitution that starts a command.
const SUBSTITUTED_COMMAND = /(?:^[ \t]*[({]*|[;&|]|\b(?:then|do|else)\b)[ \t]*(?:\$\(|`)/m;
function bodyPicksWhatRuns(text, scan, isData) {
  const docs = scan.heredocs.filter((doc) => !isData(doc));
  if (!docs.length || !mayRunWhatItIsGiven(text, scan)) return false;
  const { commands, feeders } = shellFeeders(text, scan);
  return docs.some((doc) => {
    const written = unexpanded(text, scan, doc);
    // Without the escapes the shell takes off an unquoted body, and with make's `$$` as the `$` it runs.
    const body = (doc.quoted ? written : written.replace(/\\([$`\\])/g, "$1")).replace(/\$\$\(/g, "$$(");
    const readers = (commands[doc.segment] ?? []).map((run) => launchedBy(run) ?? run);
    const byAShell = feeders.includes(doc.segment) || readers.some(runsItsInput);
    // A Python or Node program is no shell script: its backticks and `$(` are its own.
    if (!byAShell && readers.some((run) => INTERPRETER.test(commandName(run[0] ?? "")) && readsItsProgram(run))) return false;
    const inner = scanShell(body);
    if (!inner) return SUBSTITUTED_COMMAND.test(body);
    return picksWhatRuns(body, inner, new Set(), { commandWordOnly: !byAShell });
  });
}

// The segment holding a position: `segments` run in the order of the text.
function segmentAt({ segments }, position) {
  let low = 0;
  let high = segments.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (position < segments[middle].start) high = middle - 1;
    else if (position >= segments[middle].end) low = middle + 1;
    else return segments[middle];
  }
  return undefined;
}
// What a quoted span's command would receive: single-quoted text as written, double-quoted text with
// its backslash escapes resolved, and an ANSI-C `$'…'` body with its line, tab, quote and backslash
// escapes resolved; the numeric ones are left as written.
const ANSI_C_ESCAPES = { n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"' };
function quotedContent(text, [start, end]) {
  if (text[start] === "$") return text.slice(start + 2, end - 1).replace(/\\([ntr\\'"])/g, (_, c) => ANSI_C_ESCAPES[c]);
  const body = text.slice(start + 1, end - 1);
  return text[start] === '"' ? body.replace(/\\([\\"$`\n])/g, (_, c) => (c === "\n" ? "" : c)) : body;
}
// Whether a command may run text it is handed: a launcher, or `.` and `source`, which run what they read.
function runsText(tokens) {
  const head = normalizeHead(tokens[0] ?? "");
  return WRAPPERS.has(head) || head === "." || head === "source";
}
// Quoted text such a command runs as shell — `sh -c '…'`, `bash<<<'…'`, `ssh host "…"`, find's `-exec sh
// -c '…'` — is judged as the command it is, where a separator inside it ends a command again. The command
// is found in both splits of the words: at blanks, and as the shell does, redirections dropped. A dispatch
// is held to that for any launcher; on the main thread the launcher has to reach a shell, or a message or a
// search pattern behind it would be read as a command.
function shellRunSpans(text, scan, anyLauncher = guarded) {
  const commands = segmentCommands(text, scan);
  const running = new Set(scan.segments.filter((segment, k) => {
    const { tokens } = scannedTokens(text, segment);
    const { tokens: words } = commandOf(text.slice(segment.start, segment.end));
    const found = [...findCommands(tokens), ...findCommands(words)].map(unwrapRtk);
    const readings = [tokens, words, cutAtRedirections(tokens), commandOf(commands[k].line).tokens, ...found];
    return readings.some(runsText) &&
      (anyLauncher || wordsOf(commands[k].line).some(takesCode) || readings.some((reading) => runsText(reading) && reachesAShell(reading)));
  }));
  return [...scan.singleQuotes, ...scan.doubleQuotes].filter(([start]) => running.has(segmentAt(scan, start)));
}
// A shell, `.` or `source` at the end of a pipeline runs what the commands before it print, so their words
// are its script: each is judged as `sh` handed those words would be (`echo 'git stash' | sh`), and what
// they quote or escape as the script itself (`echo 'true;git stash' | sh`).
const SHELLS = new Set(["sh", "bash", "zsh", "dash", ".", "source"]);
function runsItsInput(tokens) {
  const head = normalizeHead(tokens[0] ?? "");
  return SHELLS.has(head) || (head === "xargs" && SHELLS.has(normalizeHead(launchedCommand(head, tokens.slice(1)).command[0] ?? "")));
}
// Every command of the text in both readings of its words, and which of them print what a shell further
// down their pipeline runs.
function shellFeeders(text, scan) {
  const commands = scan.segments.map((segment) => blankReadings(scannedTokens(text, segment).tokens));
  const feeders = [];
  let pipeline = [];
  for (let j = 0; j < scan.segments.length; j += 1) {
    if (!commands[j][0].length && scan.segments[j].sep === "\n" && pipeline.length) continue; // `… |⏎ sh`
    pipeline.push(j);
    if (PIPES.has(scan.segments[j].sep)) continue;
    const reader = pipeline.findLastIndex((k) => commands[k].some(runsItsInput));
    for (const k of pipeline.slice(0, Math.max(reader, 0))) feeders.push(k);
    pipeline = [];
  }
  return { commands, feeders };
}
function pipedIntoShell(text, scan) {
  const { commands, feeders } = shellFeeders(text, scan);
  for (const tokens of feeders.flatMap((k) => commands[k])) {
    const reason = classifyCommand(["sh", ...tokens.slice(1)], []);
    if (reason) return reason;
  }
  return firstVerdict(scriptsFedToShells(text, scan));
}
// The first denial among scripts the text runs, each judged once.
function firstVerdict(scripts) {
  for (const script of new Set(scripts)) {
    const reason = verdict(script);
    if (reason) return reason;
  }
  return null;
}
// A script's text without its substitutions: what they print is run only where the guard judges a git
// (a stated bound), and the tripwire judges the whole command for a git inside one.
const withoutSubstitutions = (script) =>
  replaceSpans(script, (scanShell(script)?.substitutions ?? []).filter((sub) => sub.top).map((sub) => [sub.start, sub.end, ""]));
// What a command prints, taken as its arguments past its options: each quoted or escaped one, and all of
// them where there is one.
function printedBy(words) {
  const args = pastOptions(commandIn(withoutRedirections(words)).tokens);
  const quoted = args.filter((word) => unquoted(word) !== word).map(unquoted);
  return quoted.length ? [...quoted, args.map(unquoted).join(" ")] : [args.join(" ")];
}
// Behind a launcher a path, `.` or a word the shell fills in may be the command, though it is no plain name.
const mayBeCommandPath = (word) => scriptIn(word) === null && /[/$`\u0001]|^\.$/.test(normalizeArg(word));
// Whether a command, its substitutions each one opaque word, hands what it is given to a shell, or runs what
// one prints: the command word is a substitution, or a shell, `eval`, `.`, `source`, `ssh`, `watch` or an
// option that takes a command (`env -S`, `flock -c`) is reached, behind launchers or not, and in what a
// `find` runs. Behind a launcher a command word the shell fills in may name a shell, and a launcher left
// with no command may open one (`sudo -s <<< …`). A shell named with its `-c` or a here-string anywhere
// behind a launcher counts too: an option the guard does not know may have left the walk at its value
// (`env -a x bash -c …`).
const takesCode = (word, k, words) => /^(?:sh|bash|zsh|dash)$/.test(normalizeHead(word)) && /^(?:-[A-Za-z]*c|<<<)/.test(normalizeArg(words[k + 1] ?? ""));
function reachesAShell(tokens, finds = 0) {
  if (finds === LAUNCHER_CHAIN || (WRAPPERS.has(normalizeHead(tokens[0] ?? "")) && tokens.some(takesCode))) return true;
  let run = tokens;
  for (let depth = 0; run.length && depth < LAUNCHER_CHAIN; depth += 1) {
    const head = normalizeHead(run[0]);
    if (run[0].includes(SUBSTITUTED) || SHELLS.has(head) || head === "eval" || head === "ssh" || head === "watch") return true;
    if (depth > 0 && /[$`]/.test(head)) return true;
    if (head === "find") return findCommands(run).some((found) => reachesAShell(found, finds + 1));
    if (!WRAPPERS.has(head)) return false;
    const { commands = "", longCommands = [] } = LAUNCHER_OPTIONS.get(head) ?? {};
    const { command, options } = launchedCommand(head, run.slice(1), mayBeCommandPath);
    if ([...commands].some((letter) => options.has(`-${letter}`)) || longCommands.some((name) => options.has(name))) return true;
    run = unwrapRtk(command);
  }
  return tokens.length > 0;
}
// The scripts such commands get from their substitutions: `eval "$(cat <<'EOF' …)"`, `sh -c "$(echo '…')"`.
function printedIntoCode(text, scan) {
  return segmentCommands(text, scan).filter(({ line, subs }) => subs.length && reachesAShell(commandOf(line).tokens)).flatMap(({ subs }) => subs.flatMap(({ inner }) => {
    const printed = scanShell(inner);
    if (!printed) return [];
    return [...printed.heredocs.map((doc) => inner.slice(doc.start, doc.end)), ...printed.segments.flatMap(({ start, end }) => printedBy(wordsOf(inner.slice(start, end))))];
  }));
}
// The scripts a pipe or a here-string hands a shell, each as the shell receives it: a tar may sit there.
function scriptsFedToShells(text, scan) {
  const { commands, feeders } = shellFeeders(text, scan);
  const words = (k) => wordsOf(text.slice(scan.segments[k].start, scan.segments[k].end));
  const scripts = feeders.flatMap((k) => printedBy(words(k)));
  for (const [k, readings] of commands.entries()) {
    if (!readings.some(runsItsInput)) continue;
    const written = words(k);
    for (const [j, word] of written.entries())
      if (word.startsWith("<<<")) scripts.push(unquoted(word.slice(3) || (written[j + 1] ?? "")));
  }
  return scripts.map((script) => withoutSubstitutions(script.replace(/\\n/g, "\n")));
}

// A quoted heredoc that cat or tee reads is a script, whoever runs it, when one of its lines is itself a
// git which discards work: at its start, behind a separator, a reserved word, a launcher or an
// assignment. A launcher chain longer than a person writes is taken as running one.
const LAUNCHER_CHAIN = 20;
// `env -S` hands on the whole command as one word when its value is glued on, its quotes already gone.
const gluedScript = (run) => (run.length && scriptIn(run[0]) === null && /\s/.test(unquoted(run[0])) ? run.map(unquoted).join(" ") : null);
function discardsWork(command, depth = 0) {
  if (depth > LAUNCHER_CHAIN) return true;
  let run = unwrapRtk(command);
  let launchers = depth;
  for (; run.length && (WRAPPERS.has(normalizeHead(run[0])) || RUNS_ITS_ARGUMENTS.has(normalizeHead(run[0]))); launchers += 1) {
    if (launchers === LAUNCHER_CHAIN) return true;
    run = unwrapRtk(launchedCommand(normalizeHead(run[0]), run.slice(1)).command);
  }
  // A command that starts with a backtick is prose here, not `$(which git)`.
  const standIn = run.length && !run[0].startsWith("`") ? gitStandIn(run) : 0;
  const words = standIn ? ["git", ...run.slice(standIn)] : run;
  if (words.length && normalizeHead(words[0]) === "git")
    return namedGitVerdict({ words: words.slice(1).map(normalizeArg), asCommand: true }) === "destroys" && !onlyLooks(words, gitSubcommand(words).i);
  if (findCommands(run).some((found) => discardsWork(found, launchers + 1))) return true;
  return launchers > depth && [...command.map(scriptIn), gluedScript(run)].some((script) => script !== null && discardingLine(script) !== undefined);
}
// A substitution as one word. One naming git may be the command word, so it stands as `$GIT`; `openers`
// says which spellings count.
const asOneWord = (text, sub, openers) => (openers.includes(text[sub.start]) && GIT_WORD.test(sub.inner) ? "$GIT" : standsFor(text, sub));
// The commands of a text that hold a substitution, each read with it as one word, so the words around it
// stay whole (`git -C $(…) reset`). A command starting with a backtick is prose here, so only `$(…)` counts.
function withOneWordEach(text, scan) {
  if (!scan) return [];
  return segmentCommands(text, scan, (sub) => asOneWord(text, sub, "$")).filter(({ subs }) => subs.length).map(({ line }) => line);
}
// Read as the shell splits it where the line parses, and at every separator where it does not; a command
// holding a substitution is read both as written and with each one as a word. A git in the middle of a
// sentence or in backticks is no command of the line. One in `$(…)` is, unless quotes that open no
// assigned value hold it, as in a program's list of command strings.
function lineDiscards(line) {
  if (!/git/i.test(line.replace(/['"\\]/g, ""))) return false;
  const scan = scanShell(line);
  const written = scan ? scan.segments.map(({ start, end }) => line.slice(start, end)) : line.split(SEPARATORS);
  const parts = [...written, ...withOneWordEach(line, scan)];
  let quote = 0; // both lists run in the order of the line
  for (const sub of scan?.substitutions ?? []) {
    if (!sub.top || line[sub.start] === "`") continue;
    while (quote < scan.doubleQuotes.length && scan.doubleQuotes[quote][1] < sub.end) quote += 1;
    const [opened] = scan.doubleQuotes[quote] ?? [];
    if (opened < sub.start && !/[A-Za-z_]\w*=$/.test(line.slice(Math.max(0, opened - 80), opened))) continue;
    for (const part of sub.inner.split(SEPARATORS)) parts.push(part);
    for (const part of withOneWordEach(sub.inner, scanShell(sub.inner))) parts.push(part);
  }
  return parts.some((part) => discardsWork(commandOf(part).tokens));
}
// The first such line, read as written and with its continued lines joined; undefined when there is none.
function discardingLine(script) {
  const readings = script.includes("\\\n") ? [script, script.replace(/\\\n/g, "")] : [script];
  for (const reading of readings) {
    const line = reading.split("\n").find(lineDiscards);
    if (line !== undefined) return line;
  }
  return undefined;
}

// Single-quoted text substitutes nothing where it sits. On the main thread, handed to a command that
// is neither git nor a launcher, it is held to the standard of the substitution it would become if
// that command ran it: one naming no git there, inside text that is itself allowed as a command, is
// data — its substitution tokens no longer trip the wire, but its words still count, since a later
// command may read them back (`echo '… reset --hard' > s; $(which git) $(cat s)`). A guarded dispatch
// keeps the wire over it: `trap '$(cat s)' EXIT` runs whatever s holds.
function singleQuotedIsData(text, scan, span) {
  if (guarded || scan.complex || text[span[0]] === "$") return false;
  const content = quotedContent(text, span);
  if (!SUBSTITUTION_TOKEN.test(content)) return false;
  const segment = segmentAt(scan, span[0]);
  if (!segment || !feedsNoGit(text, segment)) return false;
  const inner = scanShell(content);
  const asked = [...toConfirm]; // reading the text as a command asks nothing: it is data here
  const passes = inner !== null && !inner.substitutions.some((sub) => GIT_WORD.test(sub.inner)) && verdict(content) === null;
  keepToConfirm(asked);
  return passes;
}

// Text with each [start, end) span replaced (spans may nest; an inner one is dropped with its outer).
function replaceSpans(text, spans) {
  let out = "";
  let from = 0;
  for (const [start, end, replacement] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (start < from) continue;
    out += text.slice(from, start) + replacement;
    from = end;
  }
  return out + text.slice(from);
}

// One command read word by word, redirections dropped, and the names assigned in front.
function commandOf(line) {
  const { tokens, env } = commandIn(withoutRedirections(wordsOf(line)));
  return { tokens, names: env.map((t) => t.split("=")[0]) };
}
// The shell drops a backslash-newline before it reads words, so the guard does too: `tar \⏎ xf -` is a
// tar. Text that does not parse keeps its lines.
function joinLines(text) {
  const scan = scanShell(text);
  return scan ? replaceSpans(text, scan.continuations.map((k) => [k, k + 2, ""])) : text;
}

// Each segment of a parsed text, with every substitution in it as one word, so the words around it are
// read whole. `wordFor` names that word.
function segmentCommands(text, scan, wordFor = () => SUBSTITUTED) {
  const inside = scan.segments.map(() => []);
  for (const sub of scan.substitutions) if (sub.top) inside[sub.segment].push(sub);
  return scan.segments.map(({ start, end }, k) => ({
    line: replaceSpans(text.slice(start, end), inside[k].map((sub) => [sub.start - start, sub.end - start, wordFor(sub)])),
    subs: inside[k],
  }));
}

// Every command a text runs, substitutions included (those an unquoted heredoc expands too), with each
// one in a command read as one opaque word; null when a part does not parse. `segment` is the command's
// index on the line itself, null for a substituted one.
function allCommands(text, scan) {
  const commands = [];
  const addSubstituted = (sub) => {
    const body = joinLines(sub.inner);
    const inner = scanShell(body);
    const nested = inner && !inner.complex && allCommands(body, inner);
    for (const command of nested || []) commands.push({ ...command, segment: null });
    return Boolean(nested);
  };
  for (const [index, { line, subs }] of segmentCommands(text, scan).entries()) {
    commands.push({ segment: index, line, ...commandOf(line) });
    if (!subs.every(addSubstituted)) return null;
  }
  const expanded = scan.substitutions.filter((sub) => scan.heredocs.some((doc) => !doc.quoted && doc.start <= sub.start && sub.end <= doc.end));
  return expanded.every(addSubstituted) ? commands : null;
}

// A quoted heredoc body is TEXT, whatever git it names, when nothing on its line could run it as shell
// (#677). It is read by cat or tee, or is the program of python or node; every other command is one
// that never runs its input or arguments as shell; no assignment changes what a command runs; and no
// program on the line starts processes (where two commands or more run one, program code counts as
// doing so, whatever it says), unless every git command its bodies name only reads and every body that
// is no program passes as a shell script. The bodies are judged together because one can
// write a file another runs. Whatever fails a test keeps the reading below, and so does whatever the
// guard cannot read: a command it cannot name, a launcher option it does not know, an option or a
// module that may run a program. On the main thread a program that starts processes and names git does
// too. And what cat or tee reads is no text when a line of it is itself a git that discards work.
const INTERPRETER = /^(?:python|node)[\d.]*$/;
// A Perl or Ruby line is never text, but a git that discards work, named in their program where a command
// starts, is still denied; `qx{…}` and `%x{…}` are not seen.
const ANY_INTERPRETER = /^(?:python|node|perl|ruby)[\d.]*$/;
const languageNamed = (name) => (/^python[\d.]*$/.test(name) ? "python" : /^node[\d.]*$/.test(name) ? "node" : undefined);
// The `python -m` modules that run nothing a command line names but the tests and files in the tree.
const PYTHON_MODULES_RUN = new Set(["json.tool", "py_compile", "pytest", "unittest"]);
function runsAKnownModule(args) {
  for (let k = 0; k < args.length; k += 1) {
    const word = normalizeArg(args[k]);
    if (!word.startsWith("-") || word === "-" || word === "--") break;
    const [, option, glued] = /^-[A-Za-z]*?([cmWX])(.*)$/.exec(word) ?? [];
    if (option === "c") break;
    if (option === undefined) continue;
    const value = glued || normalizeArg(args[(k += 1)] ?? "");
    if (option === "m") return PYTHON_MODULES_RUN.has(value);
  }
  return true;
}
// Tools none of whose options runs a program; one with such an option is in NARROWED instead.
const FILE_TOOLS = new Set([
  "cut", "uniq", "tr", "diff", "cmp", "cp", "mv", "rm", "chmod", "sleep", "basename", "dirname", "date",
  "stat", "du", "mktemp", "jq", "egrep", "unset", "exit", ":",
]);
const CHANGES_WHAT_RUNS = /^(?:(?:GIT|PYTHON|NODE|PERL|RUBY|LD|DYLD|BASH)\w*|PATH|PAGER|ENV|SHELL|IFS|EDITOR|VISUAL|CDPATH|ZDOTDIR|PS4|RIPGREP_CONFIG_PATH)$/;
// A command named by path is known by its base name only from a system directory: a file a heredoc has
// just written may be called anything.
const COMMAND_WORD = /^(?:(?:\/usr(?:\/local)?)?\/s?bin\/|\/opt\/homebrew\/bin\/)?[\w.+:-]+$/;
// The command a launcher that `passes` runs and the names it assigns first, or null where the guard
// cannot read that: an option it does not know, or a word it skips that the shell may split.
const passesOn = (head) => LAUNCHER_OPTIONS.get(head)?.passes !== undefined;
function passedOn(head, words) {
  const { values = "", long = [], operands = 0, passes } = LAUNCHER_OPTIONS.get(head);
  const { options, names, end } = launchedCommand(head, words);
  const known = (name) => !passes.moves?.includes(name) && (name.startsWith("--")
    ? long.includes(name) || passes.long?.includes(name)
    : /^-.$/.test(name) && `${values}${passes.flags}`.includes(name[1]));
  if (![...options.keys()].every(known)) return null;
  // Past its first assignment `env` reads an option as the command's name.
  const assigned = words.slice(0, end).map((word) => PLAIN_ASSIGNMENT.test(normalizeArg(word)));
  if (assigned.includes(true) && assigned.slice(assigned.indexOf(true)).includes(false)) return null;
  if (passes.operand && end < words.length && !passes.operand.test(normalizeArg(words[end]))) return null;
  const at = end + operands;
  return words.slice(0, at).every(staysOneWord) ? { command: words.slice(at), names } : null;
}
// The command behind those launchers; null where one of them cannot be read.
function launchedBy(tokens) {
  const head = commandName(tokens[0] ?? "");
  if (!passesOn(head)) return tokens;
  const launched = passedOn(head, tokens.slice(1));
  return launched && launchedBy(launched.command);
}
// For the denial below, a launcher's interpreter is its first word naming one, however the launcher is
// read: a path or an option that leaves the command unread there must not hide a program that runs.
function reachedInterpreter(tokens) {
  const at = WRAPPERS.has(commandName(tokens[0] ?? "")) ? tokens.findIndex((word) => ANY_INTERPRETER.test(commandName(word))) : 0;
  return tokens.slice(Math.max(at, 0));
}
// An interpreter whose program is its standard input: no script, module or code before a lone `-`.
function readsItsProgram(tokens) {
  if (!tokens.length || !ANY_INTERPRETER.test(commandName(tokens[0])) || runsCode(tokens)) return false;
  for (const token of tokens.slice(1).map(normalizeArg)) {
    if (token === "-") return true;
    if (!token.startsWith("-") || /^-[A-Za-z]*m$/.test(token)) return false;
  }
  return true;
}
// An `export` word the guard can read as a name, or name=value, that changes nothing about what runs.
const exportsHarmlessly = (word) => /^[A-Za-z_]\w*(?:=|$)/.test(word) && !CHANGES_WHAT_RUNS.test(word.split("=")[0]);
// One sed command that prints, deletes, quits or substitutes, with its addresses: none runs a shell (`e`,
// `s///e`) or writes a second file (`w`, `s///w`), and any other command is not on this list.
const SED_ADDRESS = String.raw`(?:\d+|\$|\/(?:[^\/\\\n]|\\.)*\/)`;
const SED_SUBSTITUTE = String.raw`s([^\\\n\w\s])(?:(?!\1)[^\\\n]|\\.)*\1(?:(?!\1)[^\\\n]|\\.)*\1[gpiImM0-9]*`;
const SED_COMMAND = new RegExp(String.raw`(?:${SED_ADDRESS}(?:,${SED_ADDRESS})?)?[ \t]*!?(?:[pdq=]|${SED_SUBSTITUTE})[ \t]*(?:;[ \t]*|$)`, "y");
function isSedEdit(script) {
  SED_COMMAND.lastIndex = 0;
  do if (!SED_COMMAND.test(script)) return false;
  while (SED_COMMAND.lastIndex < script.length);
  return true;
}
// A script is judged only as sed receives it: written out, and one single-quoted word or free of
// backslashes, which the shell would otherwise drop before sed counts the delimiters.
const isAsSedReadsIt = (word) => readableWord(word) && (/^'[^']*'$/.test(word) || !word.includes("\\"));
// sed passes when every script it is given is made of those commands, under options that choose no other
// script: `-i` with its suffix edits the files, `-f` would read the script from one.
function onlyEditsText(args) {
  if (!args.every(staysOneWord)) return false;
  const scripts = [];
  const operands = [];
  for (let k = 0; k < args.length; k += 1) {
    const word = normalizeArg(args[k]);
    if (word === "-e") scripts.push(args[(k += 1)] ?? "");
    else if (/^-i[\w.~]*$/.test(word)) k += normalizeArg(args[k + 1] ?? "-") === "" ? 1 : 0; // BSD's `-i ''`
    else if (!word.startsWith("-")) operands.push(args[k]);
    else if (!/^-[nErs]+$/.test(word)) return false;
  }
  return (scripts.length ? scripts : operands.slice(0, 1))
    .every((script) => isAsSedReadsIt(script) && isSedEdit(script.replace(/^(['"])([\s\S]*)\1$/, "$2")));
}
// The options of Node known to run no other program: `--run` runs a package script, `--env-file` may set
// NODE_OPTIONS. What follows the script is the script's own.
const NODE_OPTION = /^(?:-|--|-c|--check|-v|--version|--no-warnings|--enable-source-maps|--trace-warnings|--max-old-space-size=\d+|--experimental-[\w-]+(?:=.*)?|--input-type(?:=.*)?|--test(?:-[\w-]+)*(?:=.*)?|-e|-p|-pe|--eval|--print)$/;
const NODE_TAKES_NEXT = /^(?:-e|-p|-pe|--eval|--print|--input-type|--test-reporter|--test-reporter-destination|--test-name-pattern|--test-concurrency|--test-timeout)$/;
// A word that starts with a variable and goes on as a literal path to a script file is that script
// (`$S/check.mjs`), unless the line may give the variable a value that is an option or several words.
const VARIABLE_SCRIPT = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})(?:\/[\w.@+-]+)+$/;
function isVariableScript(word, unsafe) {
  const [, name, braced] = VARIABLE_SCRIPT.exec(word) ?? [];
  return /\.[cm]?js$/.test(word) && (name ?? braced) !== undefined && !unsafe.has(name ?? braced);
}
// The variables the line may give such a value, by an assignment or as a loop's: one starting with `-`,
// holding a blank or a glob, filled in by a substitution, or taken from another such variable.
function unsafeVariables(commands) {
  const unsafe = new Set();
  const isUnsafe = (word) => {
    const value = unquoted(word);
    return value.startsWith("-") || /[\s*?[\u0001]/.test(value) || word.includes("$'") ||
      [...value.matchAll(/\$\{?([A-Za-z_]\w*)/g)].some(([, name]) => unsafe.has(name));
  };
  for (const { line } of commands) {
    const words = wordsOf(line);
    for (const word of words) if (PLAIN_ASSIGNMENT.test(word) && isUnsafe(word.slice(word.indexOf("=") + 1))) unsafe.add(word.split("=")[0]);
    const loop = words.findIndex((word) => LOOP_HEADS.has(word));
    // With no `in` list the loop runs over the shell's own arguments.
    if (loop !== -1 && (words[loop + 2] !== "in" || words.slice(loop + 3).some(isUnsafe))) unsafe.add(words[loop + 1]);
  }
  return unsafe;
}
function knowsNodeOptions(args, unsafe) {
  for (let k = 0; k < args.length; k += 1) {
    if (!staysOneWord(args[k])) return isVariableScript(args[k], unsafe);
    const word = normalizeArg(args[k]);
    if (!word.startsWith("-")) return true;
    if (!NODE_OPTION.test(word)) return false;
    if (NODE_TAKES_NEXT.test(word) && !staysOneWord(args[(k += 1)] ?? "")) return false;
  }
  return true;
}
// An interpreter's words up to its script stay one word each: one the shell fills in there may be an
// option that brings a program of its own (`python3 $OPTS x.py`). What follows the script is its own.
function writesItsOptions(args) {
  for (let k = 0; k < args.length; k += 1) {
    if (!staysOneWord(args[k])) return false;
    const word = normalizeArg(args[k]);
    if (word === "-" || word === "--" || !word.startsWith("-")) return true;
    if (/^-[A-Za-z]*[ceEmWXIMr]$/.test(word) && !staysOneWord(args[(k += 1)] ?? "")) return false; // its value
  }
  return true;
}
// npx runs whatever it is handed: only a named checker or test runner passes, past npx's own options.
const NPX_OPTION = /^(?:-y|--yes|--no|--no-install|--prefix(?:=.*)?)$/;
const CHECKER = /^(?:prettier|eslint|tsc|markdownlint(?:-cli2)?|vitest|jest|ng)$/;
// tsx is judged as Node is, and passes only running a script it names, with no program of its own.
const OWN_PROGRAM = /^(?:-|-e|-p|-pe|(?:--eval|--print)(?:=.*)?)$/;
function runsAScript(args, unsafe) {
  const at = args.findIndex((word) => !normalizeArg(word).startsWith("-"));
  return at !== -1 && /\.[cm]?[jt]sx?$/.test(normalizeArg(args[at])) &&
    !args.slice(0, at).some((word) => OWN_PROGRAM.test(normalizeArg(word))) && knowsNodeOptions(args, unsafe);
}
function runsAChecker(args, unsafe) {
  let k = 0;
  while (k < args.length && NPX_OPTION.test(normalizeArg(args[k]))) {
    const taken = normalizeArg(args[k]) === "--prefix" ? 2 : 1;
    if (!args.slice(k, k + taken).every(staysOneWord)) return false;
    k += taken;
  }
  const tool = normalizeArg(args[k] ?? "");
  return tool === "tsx" ? runsAScript(args.slice(k + 1), unsafe) : CHECKER.test(tool);
}
// awk runs a shell through `system`, a pipe or `getline`, loads code with `@`, and takes its program from a file with
// `-f`: it passes behind `-F` and `-v` alone, with one single-quoted program that holds none of those and, its
// quotes removed, is no option (`'-f'`).
function onlyReadsRecords(args) {
  let k = 0;
  while (/^-[Fv]/.test(normalizeArg(args[k] ?? ""))) k += /^-[Fv]$/.test(normalizeArg(args[k])) ? 2 : 1;
  return args.every(staysOneWord) && /^'[^']*'$/.test(args[k] ?? "") && !normalizeArg(args[k]).startsWith("-") &&
    !/\bsystem\b|\bgetline\b|[|@]/.test(args[k]);
}
// Commands that run a program only under some options or words: each passes with those known not to.
const NARROWED = new Map([
  ["export", (args) => args.map(normalizeArg).every(exportsHarmlessly)],
  ["sed", onlyEditsText],
  // `--compress-program` runs a program, in any abbreviation; no short option of sort does.
  ["sort", (args) => args.every((word) => staysOneWord(word) && !/^--./.test(normalizeArg(word)))],
  ["npx", runsAChecker],
  ["node", knowsNodeOptions],
  ["awk", onlyReadsRecords],
  // `--pre` and `--hostname-bin` run a program.
  ["rg", (args) => args.every((word) => staysOneWord(word) && !/^--(?:pre|hostname-bin)/.test(normalizeArg(word)))],
]);
function cannotRunText({ tokens, names }, unsafe) {
  if (names.some((name) => CHANGES_WHAT_RUNS.test(name))) return false;
  if (!tokens.length) return true;
  if (!COMMAND_WORD.test(tokens[0].replace(/['"\\]/g, "").replace(/^[({]+/, ""))) return false;
  // `cp () { sh s; }` defines a function under a tool's name.
  if (tokens.slice(1).some((word) => word.startsWith("("))) return false;
  const name = commandName(tokens[0]);
  if (passesOn(name)) {
    const launched = passedOn(name, tokens.slice(1));
    return launched !== null && cannotRunText({ tokens: launched.command, names: launched.names }, unsafe);
  }
  const narrowed = NARROWED.get(/^node[\d.]+$/.test(name) ? "node" : name);
  if (narrowed) return narrowed(tokens.slice(1), unsafe);
  const { i } = gitSubcommand(tokens);
  if (name === "git" && normalizeHead(tokens[i] ?? "") === "grep" && grepOpensFiles(tokens.slice(i + 1), { filledIn: true })) return false;
  return isInert(tokens) || FILE_TOOLS.has(name) ||
    (INTERPRETER.test(name) && writesItsOptions(tokens.slice(1)) && (languageNamed(name) !== "python" || runsAKnownModule(tokens.slice(1))));
}
// The gits that discard work. Code also builds scratch repositories (`init`, `commit`, `push` to a
// temporary remote), so any other writing git keeps the reading below instead of a denial.
const DESTROYS = new Set(["reset", "clean", "checkout", "checkout-index", "read-tree", "restore", "switch", "stash", "rm", "branch", "worktree"]);
function namedGitVerdict({ words, asCommand }) {
  const tokens = ["git", ...withoutRedirections(words)];
  const { i } = gitSubcommand(tokens);
  if (!isGitCommand(tokens[i])) return "unread"; // a variable or prose
  if (gitSegmentIsReadOnly(tokens, i, false)) return "reads";
  // `tag` only discards a tag it deletes or moves; a probe's scratch repository creates them.
  const discards = DESTROYS.has(tokens[i]) || (tokens[i] === "tag" && tokens.slice(i + 1).some((word) => /^(?:-[A-Za-z]*[df]|--(?:delete|force)$)/.test(word)));
  return asCommand && discards ? "destroys" : "unread";
}
// An interpreter's option whose value is its program; python's may be glued on, node's after `=`.
const CODE_VALUE = { python: /^-[A-Za-z]*?c([\s\S]*)$/, node: /^(?:-[ep]{1,2}|--eval|--print)(?:=([\s\S]*))?$/ };
const NEXT_IS_A_VALUE = { python: /^-[A-Za-z]*[WX]$/, node: NODE_TAKES_NEXT };
const SEARCHES = new Set(["grep", "egrep"]);
// A redirection that sends standard output into a file.
const TO_A_FILE = /^(?:1?>[>|]?(?![&(])|1?>&(?![\d-])|&>>?)/;
// The files a command's redirections send its standard output into.
const redirectedTo = (words) => words.flatMap((word, k) => {
  const operator = TO_A_FILE.exec(word)?.[0];
  return operator === undefined ? [] : [unquoted(word.slice(operator.length) || (words[k + 1] ?? ""))];
});
const writesAFile = (words) => redirectedTo(words).some((file) => !/^\/dev\/(?:null|stdout|stderr|tty)$/.test(file));
// What a command may write its input or output to: those files and, for `tee`, its other words.
function writtenTo(line) {
  const words = wordsOf(line);
  const tee = words.findIndex((word) => commandName(word) === "tee");
  return [...redirectedTo(words), ...(tee === -1 ? [] : withoutRedirections(words.slice(tee + 1)).map(unquoted))];
}
// The commands that only print what a pipe hands them; any other reader may keep it or run it.
const PRINTS_ONLY = new Set(["cat", "head", "tail", "grep", "egrep", "wc", "cut", "tr", "sed"]);
// A group's redirection takes what every command in it prints.
const OPENS_A_GROUP = /^\s*(?:[({]|(?:if|for|while|until|case|select)\b)/;
// Whether what each of the line's commands prints may become a file or a program's input.
function printsOnwards(scan, own) {
  const files = own.map(({ line }) => writesAFile(wordsOf(line)));
  if (files.includes(true) && own.some(({ line }) => OPENS_A_GROUP.test(line))) return own.map(() => true);
  const onwards = [];
  let kept = false; // whether the command a pipe feeds keeps or runs what it is handed
  for (let k = own.length - 1; k >= 0; k -= 1) {
    const piped = PIPES.has(scan.segments[k].sep);
    onwards[k] = files[k] || (piped && kept);
    if (!own[k].tokens.length && scan.segments[k].sep === "\n") continue; // `… |⏎ python3`
    kept = onwards[k] || !PRINTS_ONLY.has(commandName(reachedInterpreter(own[k].tokens)[0] ?? ""));
  }
  return onwards;
}
// What a command of the line holds that could become a program (#677): an interpreter's code, a
// here-string, an assigned value, and the text another command prints into a file or an interpreter. A
// script's path, its arguments, a search pattern and what is only printed are none. `code` is null where
// the shell fills an interpreter's program in.
function programsOnLine({ line, tokens }, onwards) {
  const words = wordsOf(line);
  const name = commandName((launchedBy(tokens) ?? tokens)[0] ?? "");
  const language = languageNamed(name);
  const fragment = (value) => ({ code: value, fragment: true });
  const program = (word, value = unquoted(word)) => ({ code: readableWord(word) ? value : null, language });
  const found = [];
  let k = 0;
  while (PLAIN_ASSIGNMENT.test(words[k] ?? "")) k += 1;
  // In front of the command, or handed to `export` or `env`.
  for (const word of words.map(unquoted)) if (PLAIN_ASSIGNMENT.test(word)) found.push(fragment(word.slice(word.indexOf("=") + 1)));
  for (let j = k; j < words.length; j += 1) {
    if (!words[j].startsWith("<<<")) continue;
    const word = words[j].slice(3) || (words[j + 1] ?? "");
    found.push(language ? program(word) : fragment(unquoted(word)));
  }
  const args = withoutRedirections(words.slice(k));
  const at = args.findIndex((word) => commandName(word) === name);
  const rest = args.slice(at + 1);
  if (language) {
    for (let j = 0; j < rest.length; j += 1) {
      const word = unquoted(rest[j]);
      if (!word.startsWith("-") || (language === "python" && /^-[A-Za-z]*?([cmWX])/.exec(word)?.[1] === "m")) break;
      const option = CODE_VALUE[language].exec(word);
      if (!option) j += NEXT_IS_A_VALUE[language].test(word) ? 1 : 0;
      else if (option[1]) found.push(program(rest[j], option[1]));
      else found.push(program(rest[(j += 1)] ?? ""));
    }
  } else if (onwards && (name === "echo" || name === "printf")) {
    const text = rest.map(unquoted);
    found.push(fragment(text.join(" ")));
    // `printf` reuses its format for each argument, so a line break may stand between any two.
    if (name === "printf" && text.length > 1) found.push(fragment(text.join("\n")));
  } else if (onwards && !SEARCHES.has(name) && !(name === "git" && rest.includes("grep"))) {
    for (const word of rest) if (unquoted(word) !== word) found.push(fragment(unquoted(word)));
  }
  return found;
}
// Whether each of the line's commands pipes, directly or on through others, into one `picks` takes.
function pipesInto(scan, own, picks) {
  const into = [];
  let picked = false; // whether the command a pipe feeds is one, or pipes into one
  for (let k = own.length - 1; k >= 0; k -= 1) {
    into[k] = PIPES.has(scan.segments[k].sep) && picked;
    if (!own[k].tokens.length && scan.segments[k].sep === "\n") continue; // `… |⏎ python3`
    picked = into[k] || picks(own[k]);
  }
  return into;
}
// A heredoc written to a file is a Python or Node program when the file's name says so and the body
// imports as one does.
const PROGRAM_FILES = [
  [/\.py$/, /^[ \t]*(?:import|from[ \t]+[\w.]+[ \t]+import)[ \t]/m],
  [/\.[cm]?js$/, /^[ \t]*(?:import\b[^\n]*["'{*]|\}[ \t]*from[ \t]*["'])|\brequire\(["']/m],
];
const isProgramFile = (file) => PROGRAM_FILES.some(([name]) => name.test(file));
function writesAProgram(line, body) {
  const words = wordsOf(line);
  const at = words.findIndex((word) => /^1?>[>|]?(?![&(])/.test(word) || commandName(word) === "tee");
  if (at === -1) return false;
  const target = unquoted(words[at].replace(/^(?:1?>[>|]?|.*\btee$)/, "") || (words[at + 1] ?? ""));
  return PROGRAM_FILES.some(([name, imports]) => name.test(target) && imports.test(body));
}
// Words of the command as a denial quotes them.
const shown = (words) => `\`${words.replaceAll(SUBSTITUTED, "$(…)").trim().slice(0, 80)}\``;
// What a command of the line is called in a denial, with the word the shell may split when it has one.
function namedCommand({ line, tokens }) {
  const filled = tokens.slice(1).find((word) => !staysOneWord(word));
  return `${shown(line)}, which may run the body${filled ? ` (the shell may split ${shown(filled)} into options)` : ""}`;
}
// A denial that comes only from reading a body meant as text names what kept it from being text. A
// program that is the whole call has no other part to move out of it.
function unreadHeredocReason({ cause, alone }) {
  const why = `a heredoc here is not read as text because of ${cause}, so the guard reads its body as commands. ` +
    (alone ? "Take the git command out of the heredoc, or what starts a process out of the program"
      : `Write the file with ${HAS_NO_WRITE_TOOL.test(agentType) ? "a Bash call that holds only the heredoc" : "the Write tool"}, or run that part in its own call` +
        (guarded ? ", which splits no command" : ""));
  if (!guarded && driveLock !== null) return driveDenyReason(why);
  return denyReason(`run this: ${why}.`, `${why}.`, "this command", { rule: "unread-heredoc" });
}
function heredocText(text, scan) {
  const none = { bodies: [], shell: [], programs: [], reason: null, unread: null };
  const docs = scan.heredocs.filter((doc) => doc.top);
  if (!docs.length) return none;
  const bodyOf = (doc) => text.slice(doc.start, doc.end);
  // A command of the line past its launchers, and those its output is piped into. Read from the line
  // alone, so the denial below also covers a line whose other parts the guard cannot take apart.
  const commandAt = (k) => reachedInterpreter(commandOf(text.slice(scan.segments[k].start, scan.segments[k].end)).tokens);
  const pipedInto = (k) => {
    const readers = [];
    for (let j = k; PIPES.has(scan.segments[j].sep); ) {
      j += 1;
      while (scan.segments[j].sep === "\n" && !commandAt(j).length) j += 1; // `… |⏎ python3 x.py`
      readers.push(commandAt(j));
    }
    return readers;
  };
  const readersOf = (doc) => [commandAt(doc.segment), ...pipedInto(doc.segment)].filter(readsItsProgram);
  const languageOf = (doc) => (doc.top ? languageNamed(commandName(readersOf(doc)[0]?.[0] ?? "")) : undefined);
  const commands = scan.complex ? null : allCommands(text, scan);
  // A string is data only where nothing else on the line can run what the program writes.
  const runsAProgram = ({ tokens }) => {
    const name = commandName(reachedInterpreter(tokens)[0] ?? "");
    return ANY_INTERPRETER.test(name) || name === "npx";
  };
  const programsRun = commands?.filter(runsAProgram).length;
  const stringsAreData = programsRun === 1;
  const causeIn = ({ code, language, fragment }) =>
    (code === null ? "code the shell fills in" : processCause(code, { language, stringsAreData, fragment }));
  // What may start a process in a heredoc's program, and the git it names that discards work, or null. A
  // Perl or Ruby program cannot be told to start nothing.
  const destroys = (doc) => {
    for (const [interpreter] of readersOf(doc)) {
      const language = languageNamed(commandName(interpreter));
      const cause = language === undefined ? "a Perl or Ruby program" : causeIn({ code: bodyOf(doc), language });
      const git = cause !== null && namedGits(bodyOf(doc)).find((named) => namedGitVerdict(named) === "destroys");
      if (git) return { cause, git: shown(["git", ...git.words].join(" ")) };
    }
    return null;
  };
  for (const doc of guarded ? docs : []) {
    const found = destroys(doc);
    if (!found) continue;
    const why = `the program in a heredoc may start processes (${found.cause}) and names ${found.git}, a git a dispatch may not run`;
    return { ...none, reason: denyReason(`run this: ${why} — guarded dispatches are read-only apart from \`git add -N\`. ${THROWAWAY}`, "",
      undefined, { rule: "heredoc-program" }) };
  }
  const quoted = docs.filter((doc) => doc.quoted);
  if (!quoted.length) return none;
  // The bodies that are a Python or JavaScript program and name no git that discards work.
  none.programs = quoted.filter((doc) =>
    (languageOf(doc) || writesAProgram(text.slice(scan.segments[doc.segment].start, scan.segments[doc.segment].end), bodyOf(doc))) &&
    !namedGits(bodyOf(doc)).some((git) => namedGitVerdict(git) === "destroys"));
  const readByCat = (doc) => HEREDOC_READERS.has(commandName(commandAt(doc.segment)[0] ?? ""));
  // The bodies meant as text: cat's and tee's, and a Python or Node program's.
  const meant = quoted.filter((doc) => readByCat(doc) || readersOf(doc).some(([interpreter]) => INTERPRETER.test(commandName(interpreter))));
  // Those of cat and tee that are scripts whoever runs them, each with the line that makes it one.
  const scripts = new Map();
  for (const doc of quoted.filter(readByCat)) {
    const line = discardingLine(bodyOf(doc));
    if (line !== undefined) scripts.set(doc, line);
  }
  const unreadBecause = (cause, docs = meant, alone = false) =>
    ({ ...none, script: scripts.size > 0, unread: docs.length ? { cause, docs, alone } : null });
  if (!commands) return unreadBecause("a `${…}`, `((` or `(` on the line, which can run code the guard cannot see");
  const unsafe = unsafeVariables(commands);
  const spoiler = commands.find((command) => !cannotRunText(command, unsafe));
  if (spoiler) return unreadBecause(namedCommand(spoiler));
  const onLine = (k) => commands.find((command) => command.segment === k);
  // A program is a heredoc's body, or what the line itself hands an interpreter or writes as text.
  const own = commands.filter((command) => command.segment !== null);
  const onwards = printsOnwards(scan, own);
  const piped = pipesInto(scan, own, ({ tokens }) => readsItsProgram(reachedInterpreter(tokens)));
  // A heredoc that reaches a Python or JavaScript file is program code, whether or not this line visibly
  // runs the file. A group's redirection takes what every command in it prints.
  const toProgramFile = own.map(({ line }) => writtenTo(line).some(isProgramFile));
  const pipedToProgramFile = pipesInto(scan, own, ({ segment }) => toProgramFile[segment]);
  const groupedToProgramFile = toProgramFile.includes(true) && own.some(({ line }) => OPENS_A_GROUP.test(line));
  const written = (k) => groupedToProgramFile || toProgramFile[k] || pipedToProgramFile[k];
  // `handed`: text a program on the line, or a later one, is given to run.
  const programs = [
    ...scan.heredocs.map((doc) => ({ code: bodyOf(doc), language: languageOf(doc), by: onLine(doc.segment).line, handed: written(doc.segment) })),
    ...commands.flatMap((command) => {
      // A substitution's output goes into the command around it.
      const keeps = command.segment === null || onwards[command.segment];
      return programsOnLine(command, keeps).map((program) => ({ ...program, by: command.line, handed: piped[command.segment] }));
    }),
  ];
  // Beside a program that starts processes, a body that is no program may be the script it runs. What a
  // program writes, another one on the line may run: where the line runs two or more, program code (an
  // interpreter's, or text handed to one) counts as starting processes whatever it says.
  let shell = [];
  let cause = null;
  const starter = programs.find((program) => (cause = causeIn(program)) !== null) ??
    (programsRun < 2 ? undefined : programs.find(({ language, handed }) => language !== undefined || handed));
  if (starter) {
    cause ??= "another program runs beside it";
    const named = `${shown(starter.by)}, which may start processes (${cause}), while a heredoc names ` +
      (guarded ? "a git it cannot tell only reads" : "git");
    const beside = () => unreadBecause(named, meant, own.filter((command) => command.tokens.length).length === 1);
    if (!guarded && scan.heredocs.some((doc) => GIT_WORD.test(bodyOf(doc)))) return beside();
    if (scan.heredocs.some((doc) => namedGits(bodyOf(doc)).some((git) => namedGitVerdict(git) !== "reads"))) return beside();
    shell = quoted.filter((doc) => !languageOf(doc) && !writesAProgram(onLine(doc.segment).line, bodyOf(doc)));
    if (shell.some((doc) => verdict(bodyOf(doc)) !== null)) return beside();
  }
  const isText = (doc) => {
    const reader = onLine(doc.segment);
    if (expandsAnother(scan, doc)) return false;
    if (reader.names.some((name) => name !== "TMPDIR") || !reader.tokens.length) return false;
    if (!HEREDOC_READERS.has(commandName(reader.tokens[0])) && !readsItsProgram(launchedBy(reader.tokens))) return false;
    return pipedInto(doc.segment).every((tokens) => !tokens.length || !INTERPRETER.test(commandName(tokens[0])) || readsItsProgram(tokens));
  };
  const bodies = quoted.filter((doc) => isText(doc) && !scripts.has(doc));
  const spoilt = meant.filter((doc) => !bodies.includes(doc));
  if (!spoilt.length) return { ...none, bodies, shell };
  const held = spoilt.find((doc) => scripts.has(doc));
  // Only a dispatch is refused every git the line rule finds.
  const described = guarded ? "a git a dispatch may not run, which" : "a git command that";
  if (held) return { ...unreadBecause(`its line ${shown(scripts.get(held))}, ${described} makes it a script`, spoilt), bodies, shell };
  // Its own reader has a word in front, or its output goes on into a script.
  const script = pipedInto(spoilt[0].segment).find((tokens) => tokens.length && INTERPRETER.test(commandName(tokens[0])) && !readsItsProgram(tokens));
  const reader = script ? { line: script.join(" "), tokens: script } : onLine(spoilt[0].segment);
  return { ...unreadBecause(namedCommand(reader), spoilt), bodies, shell };
}

// The message of a commit, tag or note and the body of a pull request, issue or release, read from standard
// input, are text on the main thread. Another program fed a heredoc may run it, so only these are known.
const GIT_TAKES_A_MESSAGE = new Set(["commit", "tag", "notes"]);
const GH_TAKES_A_BODY = new Set(["pr", "issue", "release"]);
// The option that names standard input, its `-` glued on or the next word.
const GIT_MESSAGE_FILE = /^(?:-[afinopqsvz]*F|--file)$/;
const GIT_MESSAGE_ON_STDIN = /^(?:-[afinopqsvz]*F|--file=)-$/;
const GH_BODY_FILE = /^(?:-F|--(?:body|notes)-file)$/;
const GH_BODY_ON_STDIN = /^(?:-F=?|--(?:body|notes)-file=)-$/;
// With these the text reaches an editor, which may be any program, or is printed back.
const HANDS_ON_THE_TEXT = /^(?:-[A-Za-z]*e[A-Za-z]*|--e(?:d|di|dit|ditor)?|--dry-run)$/;
const readsStdin = (args, option, glued) => args.some((word, k) => glued.test(word) || (option.test(word) && args[k + 1] === "-"));
// A command, its substitutions each one word, that is a git or gh which only keeps a message it is given:
// its name and the words behind it (a git's behind the subcommand); null for any other command.
function messageCommand(line) {
  const { tokens, names } = commandOf(line);
  const run = tokens.length ? launchedBy(tokens) : null;
  if (!run?.length || !COMMAND_WORD.test(run[0].replace(/['"\\]/g, "").replace(/^[({]+/, ""))) return null;
  const launched = tokens.slice(0, -run.length).map(normalizeArg).filter((word) => PLAIN_ASSIGNMENT.test(word)).map((word) => word.split("=")[0]);
  if ([...names, ...launched].some((name) => CHANGES_WHAT_RUNS.test(name))) return null;
  if (!run.every(staysOneWord)) return null; // a word the shell splits may be one of those options
  const args = run.slice(1).map(normalizeArg);
  if (args.some((word) => HANDS_ON_THE_TEXT.test(word))) return null;
  const name = commandName(run[0]);
  if (name === "gh") {
    const sub = args.find((word, k) => !word.startsWith("-") && !/^(?:-R|--repo)$/.test(args[k - 1] ?? ""));
    return GH_TAKES_A_BODY.has(sub) ? { name, args } : null;
  }
  if (name !== "git") return null;
  const { i } = gitSubcommand(run);
  const settings = run.slice(1, i).map(normalizeArg);
  const keeps = settings.every((word, k) => !CONFIGURES.test(word) || (word === "-c" && IDENTITY_VALUE.test(settings[k + 1] ?? ""))) &&
    GIT_TAKES_A_MESSAGE.has(normalizeArg(run[i] ?? ""));
  return keeps ? { name, args: run.slice(i + 1).map(normalizeArg) } : null;
}
// Whether that command reads the message from standard input.
function takesAMessage(line) {
  const command = messageCommand(line);
  if (!command) return false;
  return command.name === "gh" ? readsStdin(command.args, GH_BODY_FILE, GH_BODY_ON_STDIN) : readsStdin(command.args, GIT_MESSAGE_FILE, GIT_MESSAGE_ON_STDIN);
}
// The options that take the text itself, as the word in front of it or glued to it.
const GIT_MESSAGE_OPTION = { next: /^(?:-[afinopqsvz]*m|--message)$/, glued: /^(?:-[afinopqsvz]*m|--message=)/ };
const GH_TEXT_OPTION = { next: /^(?:-[tbn]|--(?:title|body|notes))$/, glued: /^(?:-[tbn]|--(?:title|body|notes)=)/ };
// Whether the word holding `mark` is such an option's value.
function takesAsAValue(line, mark) {
  const command = messageCommand(line);
  if (!command) return false;
  const { next, glued } = command.name === "gh" ? GH_TEXT_OPTION : GIT_MESSAGE_OPTION;
  return command.args.some((word, k) => word.includes(mark) && (next.test(command.args[k - 1] ?? "") || glued.test(word)));
}
// The opening of a substitution that runs a bare `cat` on one quoted heredoc, up to the body.
const CATS_A_QUOTED_HEREDOC = /\$\([ \t\n]*cat(?: -)?[ \t]*<<-?[ \t]*(?:'[\w.-]+'|"[\w.-]+"|\\[\w.-]+)[ \t]*\n/y;
// bash 3.2, the /bin/bash and /bin/sh of macOS, counts parentheses and quotes through such a body, so a `)`
// there may end the substitution and the rest of the body then runs. One that closes a `(` the shell counted
// too cannot: with no quote or backslash between the two, on any line. It counts none in a comment, so a `(`
// behind a `#` pairs only on its own line, which a backslash at its end continues.
function closesOnlyItsOwn(body) {
  let open = 0;
  let commented = null; // the `(` behind a `#` on this line; null before one
  for (let k = 0; k < body.length; k += 1) {
    const char = body[k];
    if (/['"`\\]/.test(char)) {
      open = 0;
      commented &&= 0;
    } else if (char === "#") commented ??= 0;
    else if (char === "\n" && body[k - 1] !== "\\") commented = null;
    else if (char === "(" && body[k - 1] !== "\\") {
      if (commented === null) open += 1;
      else commented += 1;
    } else if (char === ")") {
      if (commented) commented -= 1;
      else if ((open -= 1) < 0) return false;
    }
  }
  return true;
}
// The heredoc that is all a substitution in double quotes holds, so its body is one word of the line as
// written: nothing piped, redirected or run behind the `cat`. Undefined for any other substitution.
function quotedCatHeredoc(text, scan, sub) {
  CATS_A_QUOTED_HEREDOC.lastIndex = sub.start;
  if (!CATS_A_QUOTED_HEREDOC.test(text)) return undefined;
  const body = CATS_A_QUOTED_HEREDOC.lastIndex;
  const doc = scan.heredocs.find(({ start }) => start === body);
  // The body slice ends with the delimiter's line, which holds neither parenthesis.
  if (!doc || !closesOnlyItsOwn(text.slice(body, doc.end)) || !/^[ \t\n]*\)$/.test(text.slice(doc.end, sub.end))) return undefined;
  return scan.doubleQuotes.some(([start, end]) => start < sub.start && sub.end < end) ? doc : undefined;
}
// Whether another heredoc of the command holds a substitution, which the shell may expand once this one is standard
// input, and so run it (#807). Where a pipe follows, the text reaches later commands and theirs count too.
const expandsAnother = (scan, doc) => scan.heredocs.some((other) => other !== doc && other.top && !other.quoted &&
  (other.segment === doc.segment || scan.segments.slice(doc.segment).some(({ sep }) => PIPES.has(sep))) &&
  scan.substitutions.some((sub) => other.start <= sub.start && sub.end <= other.end));
// The heredocs that only ever become such a message: read by that git or gh, handed to it by a bare
// `cat` through a pipe, or by `"$(cat <<'EOF' …)"` as the value of an option that takes the text, in each
// case with nothing piped behind it but commands that print. Those of a substitution count too (`url=$(gh …)`):
// its commands are judged apart, and its text again where its output reaches a shell.
function messageHeredocs(text, scan) {
  if (scan.complex || !scan.heredocs.length) return []; // `heredocs` holds those inside substitutions too
  const nested = outermost(scan.substitutions).flatMap((sub) => {
    const inner = scanShell(sub.inner);
    const from = sub.end - 1 - sub.inner.length;
    return inner ? messageHeredocs(sub.inner, inner).map(({ start, end }) => ({ start: from + start, end: from + end })) : [];
  });
  // Each substitution stands as a word of its own, so the option in front of one can be told. The mark holds no
  // shell metacharacter, which unquoted would read as a redirection and take the next word with it.
  const marks = new Map(scan.substitutions.map((sub, n) => [sub, `${SUBSTITUTED}${n}${SUBSTITUTED}`]));
  const commands = segmentCommands(text, scan, (sub) => marks.get(sub));
  // A substitution the shell expands once the text is standard input may run it: behind a pipe any on the line
  // (a group's redirection too), else one in a redirection's target, in another heredoc of the command or,
  // under zsh, in an assignment in front.
  const marked = (words) => words.filter((word) => word.includes(SUBSTITUTED)).length;
  const mayRunTheText = (k, doc) => (k !== doc.segment
    ? scan.substitutions.length > 0
    : marked(commandOf(commands[k].line).tokens) < marked(wordsOf(commands[k].line)) || expandsAnother(scan, doc));
  const tokensOf = (k) => commandOf(commands[k].line).tokens;
  const pipedTo = (k) => {
    let next = k + 1;
    while (scan.segments[next].sep === "\n" && !tokensOf(next).length) next += 1; // `… |⏎ git commit -F -`
    return next;
  };
  const isBareCat = (k) => !commands[k].subs.length && !writesAFile(wordsOf(commands[k].line)) && /^cat( -)?$/.test(tokensOf(k).join(" "));
  const onlyPrintedOn = (k) => {
    while (PIPES.has(scan.segments[k].sep)) {
      k = pipedTo(k);
      if (!PRINTS_ONLY.has(commandName(tokensOf(k)[0] ?? ""))) return false;
    }
    return true;
  };
  const passed = scan.substitutions.filter((sub) => sub.top).flatMap((sub) => {
    const doc = quotedCatHeredoc(text, scan, sub);
    return doc && takesAsAValue(commands[sub.segment].line, marks.get(sub)) && onlyPrintedOn(sub.segment) ? [doc] : [];
  });
  return [...nested, ...passed, ...scan.heredocs.filter((doc) => {
    if (!doc.top) return false;
    let k = doc.segment;
    if (isBareCat(k) && PIPES.has(scan.segments[k].sep)) k = pipedTo(k);
    return takesAMessage(commands[k].line) && !mayRunTheText(k, doc) && onlyPrintedOn(k);
  })];
}

// `git archive … | tar -x` without `-C` overwrites the working tree, uncommitted edits included, so a
// command that runs both is denied unless every extracting tar names its directory. What the shell fills
// in may be the tar or the option that extracts. A `-C` that points back at the checkout is a stated bound.
const TARS = new Set(["tar", "bsdtar", "gtar"]);
// These run the tar after them too; in WRAPPERS they would also hide a git.
const RUNS_ITS_ARGUMENTS = new Set(["rtk", "noglob"]);
// The word after one of these is its value, so a `-C` there is a pattern or a file name.
const TAR_VALUE_NEXT = /^(?:-[XT]|--exclude(?:-from)?)$/;
// Whether a tar at a word `startsATar` takes extracts without naming a directory, judged with the words
// after it. Read from the last word back, so a line of many tars is read once.
function extractsInPlace(tokens, startsATar = (word, k) => k === 0) {
  let filledIn = false;
  let extracts = false;
  let directory = false;
  for (let k = tokens.length - 1; k >= 0; k -= 1) {
    if (startsATar(tokens[k], k)) {
      // `tar xf -` bundles its options without a dash. After a dashed `f`, the rest of the word is the
      // file's name, so a `C` there names no directory.
      const first = normalizeArg(tokens[k + 1] ?? "");
      const dashless = /^[A-Za-z]+$/.test(first) ? first : "";
      if ((filledIn || extracts || dashless.includes("x")) && !dashless.includes("C") && !directory) return true;
    }
    const word = normalizeArg(tokens[k]);
    filledIn ||= !staysOneWord(tokens[k]);
    extracts ||= /^-[A-Za-z]*x/.test(word) || word === "--get" || isLongOption(word, "extract", 3);
    directory ||= /^(?:-[A-Za-eg-z]*C|--directory|--cd)/.test(word) && !TAR_VALUE_NEXT.test(normalizeArg(tokens[k - 1] ?? ""));
  }
  return false;
}
const isTar = (word) => TARS.has(normalizeHead(word));
// A word's quoted and escaped parts, and the word as the command receives it.
const QUOTED_PART = /\$\$|\$'(?:[^'\\]|\\[\s\S])*'|'[^']*'|"[^"\\]*(?:\\[\s\S][^"\\]*)*"|\\[\s\S]/g;
const unquoted = (word) => word.replace(QUOTED_PART, (part) => {
  if (part === "$$") return part;
  return part[0] === "\\" ? part[1] : quotedContent(part, [0, part.length]);
});
// The script a launcher may run from one of its words: more than one word, held together by quoting.
function scriptIn(word) {
  const script = unquoted(word);
  return script !== word && WORD_END.test(script) ? script : null;
}
// A command word the shell fills in may name the tar; an assignment and a script are no command word.
const mayBeTar = (word) => isTar(word) || (/[$`\u0001]/.test(normalizeHead(word)) && !PLAIN_ASSIGNMENT.test(word) && scriptIn(word) === null);
// The command at the end of a chain of launchers (`env X=1 timeout 5 $TAR` runs $TAR).
function commandRunBy(tokens) {
  const head = normalizeHead(tokens[0] ?? "");
  if (!WRAPPERS.has(head) && !RUNS_ITS_ARGUMENTS.has(head)) return tokens;
  return commandRunBy(launchedCommand(head, tokens.slice(1), mayBeTar).command);
}
// Whether these words unpack over the tree: by the command they run, and, under a launcher, by any tar
// they name, each with the arguments after it, or by any command of a script among them.
function unpacksInPlace(tokens, underLauncher = false) {
  const run = commandRunBy(tokens);
  if (run.length && mayBeTar(run[0]) && extractsInPlace(run)) return true;
  if (!underLauncher && run === tokens) return false;
  return extractsInPlace(tokens, isTar) || [...tokens.map(scriptIn), gluedScript(run)].some((script) =>
    script !== null && commandsRun(script, scanShell(script), () => false).some((command) => unpacksInPlace(command, true)));
}
function archivesACommit(tokens) {
  const standIn = gitStandIn(tokens);
  const words = standIn ? ["git", ...tokens.slice(standIn)] : tokens;
  return normalizeHead(words[0]) === "git" && normalizeHead(words[gitSubcommand(words).i] ?? "") === "archive";
}
// A script's commands, and those of every heredoc in it that a shell may yet run. A part the guard cannot
// take apart is split the way the classifier splits text that does not parse, its lines both as written
// and joined.
function scriptCommands(text, scan, isData) {
  const rough = () => [text, text.replace(/\\\n/g, "")].flatMap((lines) => lines.split(SEPARATORS)).map(commandOf);
  const own = (scan && allCommands(text, scan)) ?? rough();
  const scripts = (scan?.heredocs ?? []).filter((doc) => doc.top && !isData(doc)).map((doc) => joinLines(text.slice(doc.start, doc.end)));
  return [...own, ...scripts.flatMap((script) => scriptCommands(script, scanShell(script), () => false))];
}
// The commands a text runs, those its finds run judged beside them.
const commandsRun = (text, scan, isData) =>
  scriptCommands(text, scan, isData).flatMap(({ tokens }) => [tokens, ...findCommands(tokens)]).filter((tokens) => tokens.length);
function unpacksOverTheTree(text, scan, isData) {
  const commands = commandsRun(text, scan, isData);
  if (!commands.some(archivesACommit)) return false;
  // A shell fed by a pipe or a here-string may find its tar anywhere in what it is handed.
  const fed = (scan ? scriptsFedToShells(text, scan) : []).flatMap((script) => commandsRun(script, scanShell(script), () => false));
  return commands.some((command) => unpacksInPlace(command)) || fed.some((command) => unpacksInPlace(command, true));
}

// The line, and every heredoc body in it that a shell may yet run, each scanned.
function shellTexts(text, scan, isData) {
  const bodies = scan.heredocs.filter((doc) => doc.top && !isData(doc)).map((doc) => joinLines(text.slice(doc.start, doc.end)));
  return [{ text, scan }, ...bodies.flatMap((body) => {
    const inner = scanShell(body);
    return inner ? shellTexts(body, inner, () => false) : [];
  })];
}
// The commands as the shell ends them, which the split at every separator may not: it cuts at an escaped
// one, one inside `${…}` or one in a `((…))` header, and `shellJoinSpans` rewrites a quoted `&` or `>` that
// may be part of a path. Each text's own scan gives them, for every command holding such a character.
const wholeCommands = (texts, wordFor) => texts.flatMap(({ text, scan }) =>
  segmentCommands(text, scan, (sub) => wordFor(text, sub)).map(({ line }) => line).filter((line) => /[;&|<>\n]/.test(line)));

// A value the line assigns and expands, where a command of it runs text it is handed, is a script of the
// line: `CMD='true; git stash'; eval "$CMD"`. A `trap` and a command word that is a variable run it too.
const STORED = /^[A-Za-z_]\w*\+?=/;
const EXPANDED = /\$(?:\{(?:\([^)]*\))?)?[=~^!#]*([A-Za-z_]\w*)/g;
function runsStoredText(tokens) {
  const head = normalizeHead(tokens[0] ?? "");
  return runsText(tokens) || head === "trap" || head.startsWith("$") || launchesCommand(tokens);
}
function storedScripts(text, scan, texts) {
  const expanded = new Set(Array.from(text.matchAll(EXPANDED), (match) => match[1]));
  if (!expanded.size) return [];
  const scripts = texts.flatMap(({ text: own, scan: { segments } }) => segments.flatMap(({ start, end }) => wordsOf(own.slice(start, end))))
    .filter((word) => STORED.test(word) && expanded.has(/^\w+/.exec(word)[0]))
    .map((word) => scriptIn(word.replace(STORED, "")))
    .filter((script) => script !== null)
    .map(withoutSubstitutions);
  if (!scripts.length) return [];
  const parts = [text, ...scan.substitutions.map((sub) => sub.inner)].flatMap((part) => part.split(SEPARATORS));
  return parts.some((part) => runsStoredText(commandOf(part).tokens)) ? scripts : [];
}

// `[[` is none: it evaluates an array subscript. `[` and `test` do so behind `-v` and `-t`.
const TESTS = new Set(["[", "test"]);
const SUBSCRIPT_OPERATOR = /^-[vt]$/;
// An array subscript read as arithmetic runs the substitutions inside it, however they are quoted. Where a line
// reads a value so, its `[` need not show (`$'argv\x5b…]'`), and zsh's integer parameters read what they are given
// so. zsh also globs the value of `$~x`, and a glob qualifier in it runs the code it holds.
const ARITHMETIC = /\$\(\(|\$\[|\$[#=~^+]*[\w@*#?!-]+\[|\$[\^=#+]*~/;
const INTEGER_PARAMETERS = /^(?:SECONDS|RANDOM|OPTIND|SHLVL|LINES|COLUMNS|HISTSIZE|SAVEHIST|HISTCMD|LINENO|LISTMAX|MAILCHECK|KEYTIMEOUT|FUNCNEST|ERRNO|TRY_BLOCK_(?:ERROR|INTERRUPT)|E?[UG]ID)$/;
const SUBSCRIPTED_BACKTICK = /(?:\w|\$[@*#?])["'\\]*\[(?:[^[\]]|\[[^[\]]*\])*`/;

// A backtick the shell never runs (#865) is escaped, in single quotes or in a quoted heredoc's body. It is text only
// on a plain line, where nothing could hand it to a shell or evaluate it: no `$` the shell reads, no `(`, `)`, `{`
// or `}` outside quotes, and every command, substituted ones too, written as one of these names. A list of what may
// evaluate it always missed a builtin or a form of one; a reading of the line by the shells' own parser would
// retire this list.
const READS_AS_TEXT = new Set(("git grep egrep rg cat echo head tail wc ls cd pwd true sed awk cut tr sort uniq diff tee mkdir " +
  "node python python3").split(" "));
function isPlain(text, scan, commands) {
  const bodies = scan.heredocs.filter((doc) => doc.quoted).map((doc) => [doc.start, doc.end, ""]);
  // The `$` of `$'…'` is the shell's, not the string's.
  const singles = scan.singleQuotes.map(([start, end]) => [start, end, text[start] === "$" ? "$" : ""]);
  const doubles = scan.doubleQuotes.map(([start, end]) => [start, end, ""]);
  const outside = (quotes) => replaceSpans(text, [...bodies, ...quotes]).replace(/\\[\s\S]/g, "");
  return !outside(singles).includes("$") && !/[(){}]/.test(outside([...singles, ...doubles])) &&
    commands.every(({ line }) => {
      const [first] = wordsOf(line);
      return first === undefined || READS_AS_TEXT.has(first);
    });
}
// Of those, a command may still write what another runs, or run it under an option (`cannotRunText`). None may be
// Perl, Ruby or PHP, whose own backticks run a command. The command a backtick is an argument of may not be a
// script, which could evaluate it, nor pipe into an interpreter. A quoted `$(…)` keeps the wire.
// `programs`: the heredocs whose body is a Python or JavaScript program, where a backtick is that language's.
const RUNS_BACKTICKS = /(?<![\w.-])(?:perl|ruby|php)[\d.]*(?![\w-])/;
const takesTextAsData = (tokens) => tokens.length > 0 && (!ANY_INTERPRETER.test(commandName(tokens[0])) || runsCode(tokens));
function inertBackticks(text, scan, programs) {
  if (!text.includes("`") || RUNS_BACKTICKS.test(text) || SUBSCRIPTED_BACKTICK.test(text)) return [];
  const commands = allCommands(text, scan);
  // With no `$` on the line, no script path is a variable's.
  if (!commands || !isPlain(text, scan, commands) || !commands.every((command) => cannotRunText(command, new Set()))) return [];
  const own = commands.filter((command) => command.segment !== null);
  const intoAnInterpreter = pipesInto(scan, own, ({ tokens }) => ANY_INTERPRETER.test(commandName(tokens[0] ?? "")));
  const live = outermost(scan.substitutions);
  const isLive = (position) => live.some(({ start, end }) => start <= position && position < end);
  const read = [...scan.segments.filter((_, k) => !intoAnInterpreter[k] && takesTextAsData(own[k].tokens)), ...programs];
  return read.flatMap(({ start, end }) =>
    Array.from(text.slice(start, end).matchAll(/`/g), ({ index }) => start + index).filter((position) => !isLive(position)).map((position) => [position, position + 1, " "]));
}

// `X=$(mktemp -d)` makes a new, empty directory, so it is read as a path like one written out (#865), with a template
// only where that is absolute and written out. Put in before anything reads the text, so it gets that path's verdict.
const MAKES_A_DIRECTORY = /^[ \t]*mktemp[ \t]+-d(?:[ \t]+(["']?)\/[\w.@+\/-]*X{3}\1)?[ \t]*$/;
const NEW_DIRECTORY = "/tmp/new-directory";
// Not where the line may make `mktemp` something else: a `()` definition, or a word naming a shell's table of
// functions, aliases or command paths, read with quotes and backslashes removed, which do not change a name.
const MAY_REDEFINE = /\(\s*\)|\b(?:\w*(?:alias(?:es)?|functions?|ALIASES)|commands|BASH_CMDS|hash|autoload)\b/;
function withNewDirectories(text) {
  if (!text.includes("mktemp") || MAY_REDEFINE.test(text.replace(/['"\\]/g, ""))) return text;
  const scan = scanShell(text);
  if (!scan || scan.complex) return text;
  const isTheValue = (sub) => {
    const quote = text[sub.start - 1] === '"' ? '"' : "";
    return /(?:^|[\s;&|(])[A-Za-z_]\w*=$/.test(text.slice(0, sub.start - quote.length)) &&
      text.startsWith(quote, sub.end) && /^(?:$|[\s;&|)])/.test(text.slice(sub.end + quote.length));
  };
  return replaceSpans(text, scan.substitutions.filter((sub) => sub.top && text[sub.start] === "$" && MAKES_A_DIRECTORY.test(sub.inner) && isTheValue(sub))
    .map((sub) => [sub.start, sub.end, NEW_DIRECTORY]));
}

// Whether what the line's commands print stays where the shell shows it: no file, no `exec`, and no pipe into a
// command that may keep or run it. A group's or a loop's pipe or redirection carries an echo's words with it, so
// every command of the line counts.
function printsStayPut(scan, commands) {
  const keepsOrRuns = ({ line, tokens }) => {
    const name = commandName(tokens[0] ?? "");
    return OPENS_A_GROUP.test(line) || !PRINTS_ONLY.has(name) || (name === "sed" && !onlyEditsText(tokens.slice(1)));
  };
  const redirects = ({ line }) => {
    const words = wordsOf(line);
    // Any descriptor's file counts: `3>s` is one `>&3` writes to.
    return words.map(normalizeArg).includes("exec") || writesAFile(words.map((word) => word.replace(/^\d*<?(?=>)/, "")));
  };
  return !commands.some(redirects) && !pipesInto(scan, commands, keepsOrRuns).some(Boolean);
}
// Under a lock a test only looks where it evaluates no subscript: it holds no `-v` or `-t`, and each word the shell
// may fill in stays one word right behind `-n`, `-z` or a file test, so it cannot be the operator.
const TAKES_AN_OPERAND = /^-[nzdefLrswx]$/;
const testOnlyLooks = (args) => args.every((word, k) => !SUBSCRIPT_OPERATOR.test(normalizeArg(word)) &&
  (!FILLED_IN.test(word) || (staysOneWord(word) && TAKES_AN_OPERAND.test(normalizeArg(args[k - 1] ?? "")))));

// Whether a command only shows things: a git that only reads, or one that prints what it reads.
function onlyShows(tokens) {
  const name = commandName(tokens[0]);
  if (name === "git") return gitSegmentIsReadOnly(tokens, gitSubcommand(tokens).i);
  return PRINTS_ONLY.has(name) && (name !== "sed" || onlyEditsText(tokens.slice(1)));
}

// Under a driver's lock the commands a main thread's substitution holds, and the line around it, are judged apart
// (`verdictOn`). What is left for the word search is output that may become a git, its subcommand or a script. That of
// a git that only reads, or of a command naming no git, does not where a test or an echo takes it, or a variable
// does that nothing but those reads. A variable can reach a program without its name on the line (`set -a`, a
// Makefile), so every other command there looks, echoes or shows. Nothing is settled on a line that reads a value
// as arithmetic or globs it.
function settledUnderTheLock(text, scan, sub) {
  if (guarded || driveLock === null || scan.complex || !sub.top || ARITHMETIC.test(text) ||
    (GIT_WORD.test(sub.inner) && !readOnlyBody(sub.inner))) return false;
  const commands = segmentCommands(text, scan).map(({ line }) => ({ line, ...commandOf(line) }));
  const staysPut = printsStayPut(scan, commands);
  const onlyLooks = ({ tokens }) => {
    const name = commandName(tokens[0] ?? "");
    return (TESTS.has(name) && testOnlyLooks(tokens.slice(1))) || (name === "echo" && staysPut);
  };
  const { tokens, names } = commands[sub.segment];
  if (!names.length) return onlyLooks(commands[sub.segment]);
  const assigned = names.map((name) => /^\w+/.exec(name)[0]);
  if (tokens.length || assigned.some((name) => INTEGER_PARAMETERS.test(name) || CHANGES_WHAT_RUNS.test(name))) return false;
  const mentions = new RegExp(`(?<!\\w)(?:${assigned.join("|")})(?!\\w)`);
  // A segment with no command word still runs one where it redirects (zsh's `< file`).
  const leavesTheValue = ({ line, tokens: run }) => (run.length ? onlyShows(run) : !wordsOf(line).some((word) => REDIRECTION.test(word)));
  return !scan.substitutions.some((other) => other !== sub && mentions.test(other.inner)) &&
    !scan.heredocs.some((doc) => !doc.quoted && mentions.test(text.slice(doc.start, doc.end))) &&
    scan.segments.every(({ start, end }, k) => k === sub.segment || onlyLooks(commands[k]) ||
      (!mentions.test(text.slice(start, end)) && leavesTheValue(commands[k])));
}

// The substitution tripwire, unchanged in what it matches: a substitution token plus the word git
// (and, on the main thread, the word stash, or under a driver's lock a word that moves the checkout) — but over the
// text minus what is proven data or
// harmless, not over the raw command. It is a raw-text `GIT_WORD` match, not a normalized-token scan,
// so a git OBFUSCATED inside a substitution (`` `gi\t reset` ``, `$(g\it reset)`) is a stated bound
// above, not caught.
// git as a word not glued to a word character, `-` or `.`: a file name such as
// `block-destructive-git.mjs` or `.git/` is not read as the command, while `/usr/bin/git`, `\git`
// and `"git"` still are (A43, #646).
const GIT_WORD = /(?<![\w.-])git\b/;
const SUBSTITUTION_TOKEN = /`|\$\(|<\(|>\(|(?:^|\s)=\(/;
const SUBSTITUTION_TOKENS = /`|[$<>=]\(/g;
function substitutionTripwire(text) {
  if (!SUBSTITUTION_TOKEN.test(text) || !GIT_WORD.test(text)) return null;
  if (!guarded && driveLock !== null && DRIVE_WORD.test(text))
    return driveDenyReason("this command names `checkout`, `switch`, `reset` or `clean` beside a command substitution that may run git or fill in its arguments (deny-on-ambiguity)");
  if (!guarded && !/\bstash\b/.test(text)) return null;
  return denyReason(
    `run git inside a command substitution (deny-on-ambiguity). ${droppedByAgent("substitution")}`,
    "this command names `stash` and runs git inside a command substitution, which can hide one (deny-on-ambiguity). " +
    `Write that git as a command of its own, without the substitution; ${STASH_READS_ONLY} ` +
    "For a message in a heredoc, pass it on standard input with a quoted delimiter and no `$(…)`: " +
    "`git commit -F - <<'EOF'` (gh: `--body-file -`, or `--notes-file -` for a release).",
    undefined, { rule: "substitution" }
  );
}

// The verdict on one command text, its continued lines joined: a deny reason, or null to allow. Text
// that does not parse is denied when it names git (on the main thread: git and stash) and otherwise
// classified as raw text, so every spelling the normalizer already denies (`g"i"t reset`, `\git …`)
// stays denied.
// Each text is judged once, what it asks kept with its reason: a script inside a substitution is reached both
// ways at every level it nests.
let verdicts;
function keepToConfirm(pushes) {
  toConfirm.clear();
  for (const [push, byPolicy] of pushes) toConfirm.set(push, byPolicy);
}
function verdict(written) {
  if (!verdicts.has(written)) {
    const asked = [...toConfirm];
    toConfirm.clear();
    const outer = atTheTop;
    atTheTop = written === command;
    verdicts.set(written, { reason: verdictOn(written), asks: [...toConfirm] });
    atTheTop = outer;
    keepToConfirm(asked);
  }
  const { reason, asks } = verdicts.get(written);
  for (const [push, byPolicy] of asks) toConfirm.set(push, byPolicy);
  return reason;
}
function verdictOn(written) {
  const text = withNewDirectories(joinLines(written));
  const scan = scanShell(text);
  if (!scan) {
    if (!guarded && driveLock !== null && GIT_WORD.test(text) && DRIVE_WORD.test(text)) return driveDenyReason();
    if (GIT_WORD.test(text) && (guarded || /\bstash\b/.test(text)))
      return denyReason(
        "run git in a command the guard cannot parse — an unterminated quote, substitution or heredoc (deny-on-ambiguity). Close it, or run each command in its own call, which splits none.",
        "this command names `stash` and git in text the guard cannot parse — an unterminated quote, substitution or heredoc (deny-on-ambiguity). Close it, or split the command into calls.",
        undefined, { rule: "unparsable" }
      );
    return classifySegments(text);
  }
  const run = firstVerdict(shellRunSpans(text, scan).map((span) => quotedContent(text, span)));
  if (run) return run;
  // On the main thread what a substitution runs is judged as the commands it holds, and the line around it
  // (further down) with each one as a word: its text may be a message that only names a git.
  const substituted = guarded ? [] : outermost(scan.substitutions);
  // The tripwire watches for git alone, so an agent's `$(gh pr create)` is judged as the main thread's is.
  const judged = guarded && pushNeedsConsent ? outermost(scan.substitutions).filter((sub) => /\bgh\b/.test(sub.inner)) : substituted;
  if (judged.length) {
    const reason = firstVerdict([...judged.map((sub) => sub.inner), ...printedIntoCode(text, scan)]);
    if (reason) return reason;
  }
  for (const { start, end } of scan.segments) {
    const words = stripLeading(withoutRedirections(wordsOf(text.slice(start, end))));
    const scripts = [words, ...findCommands(words)].map((run) => rtkScript(pastLaunchers(run)));
    const reason = firstVerdict(scripts.filter((script) => script !== null));
    if (reason) return reason;
  }
  const piped = pipedIntoShell(text, scan);
  if (piped) return piped;
  const heredocs = heredocText(text, scan);
  if (heredocs.reason) return heredocs.reason;
  const inert = lineIsInert(text, scan);
  const fileData = inert
    ? scan.heredocs.filter((doc) => (doc.quoted || doc.top) && readOnlyAsData(text, scan, doc.segment) && !expandsAnother(scan, doc))
    : heredocs.bodies;
  // What an unquoted message's substitutions run is judged above, with every other substitution's.
  const dataDocs = guarded ? fileData : [...fileData, ...messageHeredocs(text, scan)];
  // A body a program may run as a script is read for its unpack with the rest of the command.
  if (guarded && unpacksOverTheTree(text, scan, (doc) => dataDocs.includes(doc) && !heredocs.shell.includes(doc)))
    return denyReason("unpack a git archive over the working tree — name the directory with `tar -x -C <dir>`.", "", undefined, { rule: "archive-unpack" });
  const texts = shellTexts(text, scan, (doc) => dataDocs.includes(doc));
  const stored = firstVerdict(storedScripts(text, scan, texts));
  if (stored) return stored;
  const dataBodies = dataDocs.map((doc) => [doc.start, doc.end, ""]);
  const readOnly = new Set(inert ? [] : scan.substitutions.filter((sub) => readOnlySubstitution(text, scan, sub)));
  const readOnlySubs = [...readOnly].map((sub) => [sub.start, sub.end, ""]);
  const wordFor = (own, sub) => (readOnly.has(sub) ? "" : own.slice(sub.start, sub.end));
  const backticks = inertBackticks(text, scan, heredocs.programs.filter((doc) => !dataDocs.includes(doc)));
  const ignored = inert
    ? [...dataBodies, ...scan.singleQuotes.map(([start, end]) => [start, end, "''"])]
    : [...dataBodies, ...scan.substitutions.filter((sub) => harmlessSubstitution(text, scan, sub)).map((sub) => [sub.start, sub.end, ""]),
      ...scan.substitutions.filter((sub) => settledUnderTheLock(text, scan, sub)).map((sub) => [sub.start, sub.end, ""]),
      ...readOnlySubs,
      ...scan.singleQuotes.filter((span) => singleQuotedIsData(text, scan, span))
        .map(([start, end]) => [start, end, text.slice(start, end).replace(SUBSTITUTION_TOKENS, " ")])];
  const shellJoins = shellJoinSpans(text, scan, 0, (doc) => dataDocs.includes(doc));
  const aroundSubstitutions = () => classifySegments(
    replaceSpans(text, [...dataBodies, ...shellJoins, ...substituted.map((sub) => [sub.start, sub.end, asOneWord(text, sub, "$`")])]),
    wholeCommands(texts, (own, sub) => asOneWord(own, sub, "$`")));
  const unproven = replaceSpans(text, [...ignored, ...backticks]);
  const isNoScript = (doc) => dataDocs.includes(doc) || heredocs.programs.includes(doc);
  const wired = everyGitReads(text, scan, unproven, readOnly, isNoScript) ? null : substitutionTripwire(unproven);
  // A dispatch is told of a git it may not run rather than of the substitution beside it, without which that git is
  // refused all the same. Only the wording turns on this.
  const beside = wired && guarded ? classifySegments(replaceSpans(text,
    [...dataBodies, ...shellJoins, ...outermost(scan.substitutions).map((sub) => [sub.start, sub.end, SUBSTITUTED])])) : null;
  const reason = beside ?? wired ??
    classifySegments(replaceSpans(text, [...dataBodies, ...shellJoins, ...readOnlySubs]), wholeCommands(texts, wordFor), substituted.length === 0) ??
    (substituted.length ? aroundSubstitutions() : null);
  if (heredocs.unread === null) return reason;
  // A dispatch may not write a script with such a line beside a command that could run it, even where the
  // classifier reads the line itself past (`env -S'git …'`).
  if (reason === null) return guarded && !inert && heredocs.script ? unreadHeredocReason(heredocs.unread) : null;
  // The cause is named only where those bodies are what is denied: read as text, the line passes.
  const { docs } = heredocs.unread;
  const meant = docs.map((doc) => [doc.start, doc.end, ""]);
  const joins = shellJoinSpans(text, scan, 0, (doc) => dataDocs.includes(doc) || docs.includes(doc));
  const otherwise = substitutionTripwire(replaceSpans(text, [...ignored, ...backticks, ...meant])) ??
    classifySegments(replaceSpans(text, [...dataBodies, ...meant, ...joins, ...readOnlySubs]),
      wholeCommands(shellTexts(text, scan, (doc) => dataDocs.includes(doc) || docs.includes(doc)), wordFor));
  return otherwise === null ? unreadHeredocReason(heredocs.unread) : reason;
}

// The substitutions that sit in no other one.
function outermost(substitutions) {
  let end = -1;
  return [...substitutions].sort((a, b) => a.start - b.start).filter((sub) => sub.start >= end && ((end = sub.end), true));
}

// The segment classifier splits on raw separators; these spans make it end a command only where the
// shell does: each line continuation joined, each separator inside quotes blanked (a substitution
// in double quotes is the tripwire's to judge) and each `<` or `>` inside quotes replaced, so it is
// read as no redirection that takes the words after it along — in the command line and in every heredoc
// body not proven data, which a shell may yet run as a script.
function shellJoinSpans(text, scan, offset, isData) {
  const spans = scan.continuations.map((k) => [offset + k, offset + k + 2, ""]);
  for (const [start, end] of [...scan.singleQuotes, ...scan.doubleQuotes])
    for (let k = start; k < end; k += 1) {
      if (/[;&|\n]/.test(text[k])) spans.push([offset + k, offset + k + 1, " "]);
      else if (text[k] === "<" || text[k] === ">") spans.push([offset + k, offset + k + 1, "_"]);
    }
  for (const doc of scan.heredocs) {
    if (!doc.top || isData(doc)) continue;
    const bodyText = text.slice(doc.start, doc.end);
    const body = scanShell(bodyText);
    if (body) for (const span of shellJoinSpans(bodyText, body, offset + doc.start, () => false)) spans.push(span);
  }
  return spans;
}

// The second non-git rule (#395): under zsh `$(jobs -p)` is empty, so `kill $(jobs -p)` kills nothing
// and the helpers run on. A substitution is live wherever scanShell reports one, and the quoted first
// argument of a `trap` runs later as a script. `zsh -c '…'` strings, a script file and other spellings
// pass: scripts/leftover-processes.mjs is the backstop for those.
const JOBS_PIDS = /^\s*jobs\s+-[a-z]*p/;
const jobsPidsDenial = () => denial(`devcycle: \`$(jobs -p)\` is empty under zsh, so this cleanup would kill nothing and every background helper would keep running (#395). ` +
  `Bound helpers like this, one command per helper: set --; work & set -- "$@" $!; trap 'kill "$@" 2>/dev/null' EXIT` +
  " — references/evidence.md § Background processes.", { rule: "jobs-pids" });
function trapBodies(text, scan) {
  const quoted = [...scan.singleQuotes, ...scan.doubleQuotes].filter(([start]) => text[start] !== "$").sort((a, b) => a[0] - b[0]);
  return scan.segments.flatMap((segment) => {
    if (normalizeHead(scannedTokens(text, segment).tokens[0] ?? "") !== "trap") return [];
    const body = quoted.find(([start, end]) => start >= segment.start && end <= segment.end);
    return body ? [quotedContent(text, body)] : [];
  });
}
function runsJobsPids(text) {
  const scan = scanShell(text);
  return scan !== null && (scan.substitutions.some((sub) => JOBS_PIDS.test(sub.inner)) || trapBodies(text, scan).some(runsJobsPids));
}
function judge() {
  try {
    if ((guarded || cycleStage !== null) && runsJobsPids(command)) return jobsPidsDenial();
    if (!guarded && xargsReadsOnlyPaths(joinLines(command))) xargsInput = "./*xargs_input";
    const reason = verdict(command);
    if (reason || !MAY_HOLD_A_PRECOMMAND.test(command.replace(/\\\n/g, ""))) return reason;
    dropsPrecommands = true;
    verdicts.clear(); // they were reached with those words kept
    return verdict(command);
  } catch (error) {
    return denial(`devcycle: the git guard could not judge this command (${error.message}), so it is denied. Write it as one plain command per call.`,
      { rule: "unjudged" });
  }
}
const denied = ({ rule, subcommand, text }) => ({ decision: "deny", reason: text, rule, subcommand });

// The verdict on one call: `given` is the parsed hook input, and `reason` is empty for an allow. It writes
// nothing and never exits.
export function judgeCall(given, env = process.env) {
  input = given;
  agentType = typeof input.agent_type === "string" ? input.agent_type.trim() : "";
  cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  stateFile = findStateFile(cwd);
  state = "";
  try { if (stateFile) state = readFileSync(stateFile, "utf8"); } catch { /* unreadable state file → not in a cycle */ }
  const stage = cycleField(/^- stage:[ \t]*(\S*)/m);
  cycleStage = stage === undefined || stage === "done" ? null : stage || "not recorded";
  // `gitPolicy` as the finish stage reads it, from the cycle's own `knobs:` line; the plugin option stands in
  // for a line without it.
  pushNeedsConsent = cycleStage !== null &&
    (cycleField(/^- knobs:.*?\bgitPolicy=(\S+)/m) ?? env.CLAUDE_PLUGIN_OPTION_GITPOLICY) === "local-commits-only";
  // Only a subagent's or a teammate's call carries `agent_id`; the main thread of a session started with
  // `--agent` carries `agent_type` alone (docs/platform-notes.md § (f)).
  isSubagent = typeof input.agent_id === "string" && input.agent_id.trim() !== "";
  isDevcycleAgent = isGuardedOrigin(agentType);
  guarded = isDevcycleAgent || (isSubagent && cycleStage !== null);
  driveLock = guarded || isSubagent ? null : liveDriveLock();
  if (!guarded && cycleStage === null && driveLock === null) return { decision: "allow", reason: "" };

  command = typeof input.tool_input?.command === "string" ? input.tool_input.command : "";
  dispatchName = `reviewer/implementer dispatch (${agentType})`;
  subagentName = `a subagent (${agentType || "unnamed"})`;
  groupCloser = /(?:^|[\s;&|()])\{\s/.test(command) ? /^[)}]+$/ : /^\)+$/;
  keepsEveryWord = /^[\w \t\n.,:/=@%+'"\\;&|*?[\]~-]*$/.test(command);
  listsRemotesInParentheses = /\(git remote -v\)/.test(command);
  dropsPrecommands = false;
  xargsInput = "$xargs_input";
  toConfirm = new Map();
  runners = undefined;
  lineFolders = undefined;
  atTheTop = false;
  namesGit = undefined;
  verdicts = new Map();

  // The first non-git rule: a guarded dispatch may not wait in a loop that sleeps (hooks/lib/poll-guard.mjs).
  // An error inside that guard reads as "not a poll loop", so it can never crash the hook.
  let pollLoop = false;
  try { pollLoop = guarded && isPollLoop(command); } catch { /* not a poll loop */ }
  // Not `denyReason`: a subagent's refusal there is about reading git, and this one is not.
  if (pollLoop) {
    const who = isDevcycleAgent ? `${dispatchName} may not` : `while a devcycle cycle is active (stage: ${cycleStage}), ${subagentName} may not`;
    return denied(denial(`devcycle: ${who} ${pollDenyTail(agentType)}.`, { rule: "poll-loop" }));
  }
  const reason = judge();
  if (reason) return denied(reason);
  if (toConfirm.size) {
    const why = [...toConfirm.values()].includes(true)
      ? "this cycle's gitPolicy is local-commits-only, so devcycle does not push on its own."
      : "a push here can destroy published work that the remote does not keep.";
    const pushes = [...toConfirm.keys()].join(" and ");
    // Nobody can answer in a session the driver started, so what would be asked is refused there.
    if (env.DEVCYCLE_DRIVE_TOKEN)
      return denied(denial(`devcycle: ${why} An unattended session has nobody to ask, so it may not run ${pushes}. ` +
        "Leave it undone and report it: the user can run it.", { rule: "unattended-push", subcommand: "push" }));
    return { decision: "ask", reason: `devcycle: ${why} Confirm to run ${pushes}. command: ${command.slice(0, 200)}` };
  }
  return { decision: "allow", reason: "" };
}

async function main() {
  let given = {};
  try {
    const parsed = JSON.parse(readFileSync(0, "utf8") || "{}");
    if (isPlainObject(parsed)) given = parsed;
  } catch { /* malformed stdin → no origin → not a guarded dispatch → allow */ }
  const { decision, reason, rule, subcommand } = judgeCall(given);
  // No output = defer to the normal permission flow.
  if (decision !== "allow")
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason } }));
  // The verdict is out before the row is written, so no failure there can change it. The writer is imported
  // only here: an allowed call does not pay for it.
  if (decision === "deny") {
    try {
      const { recordDenial } = await import("./lib/denial-row.mjs");
      recordDenial({ rule, subcommand, agentType, sessionId: given.session_id, cwd });
    } catch { /* the row is lost, the denial stands */ }
  }
  process.exit(0);
}

if (isMain(import.meta.url, process.argv[1])) await main();
