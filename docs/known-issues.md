# Known issues

Open defects in devcycle's own engines, recorded so they are not rediscovered from scratch. Each
entry names the code it lives in and what goes wrong if it is left alone. Not a backlog of ideas:
everything here is a confirmed defect with a located cause. `CONTRIBUTING.md` owns what fixing one
means for its entry, and how this file, the maintenance-findings store under
`docs/devcycle/maintenance-findings/`, and GitHub split defect state.

## Merging — `src/merge/merge-check.mjs`

### Deployments set up outside the workflow files are not named (medium)

The merge question lists the workflows under `.github/workflows/` that a merge into the base can start. A
deployment a host or an app starts on a push, set up outside the repo, is not among them, so the question
can put **Merge it** first for a merge that deploys.

### A stacked pull request and a branch with a merge queue are not merged (low)

Neither is built (#893). A base that is itself under review is named in the question, a merge queue ends
the run with what to do on GitHub.

### Auto mode's answer to the merge line is not proven (low)

The session runs the printed `gh pr merge` line itself. Whether auto mode accepts it after the question has
not been tried. When it is refused, the playbook gives the line to run with `!`.

## Learn engine — `scripts/dream.mjs`

Three limits left open by the 2026-09-09 corpus-memory hardening, recorded with why each was
left rather than fixed, and three from the removed-worktree fix (#890).

### The whole-root fallback still opens every transcript (medium)

When no project slug matches the repo, `resolveProjectFiles` falls through to scanning every
transcript under `~/.claude/projects` and asking `sessionRepoMatches` whether each belongs to
this repo. That scan now stops at each file's first record carrying a `cwd` instead of parsing
the file whole, and memoizes one `git` call per distinct cwd — but it still opens every
transcript on the machine, so the fallback's cost still scales with sessions ever created
rather than sessions mined. The hardening attacked the trigger (the primary slug lookup now
unions the literal and realpath-resolved roots, so the fallback fires less often); nothing in
it makes a fallback itself cheap. Making one cheap needs an index the engine does not have.

### `sessionRepoMatches` misses a session that changed repos mid-run (low)

The scan decides on the first record carrying a `cwd` and stops. A session that started in
another repo and `cd`'d into this one is therefore classified by where it started, and no
longer matches — where the previous full-file scan would have found the later `cwd`. This is
the deliberate price of bounding the scan: a session's cwd is fixed in practice, and the early
exit is the only thing that bounds the fallback path at all. It costs recall only on the
fallback path, and only for a session that moved between repos.

### A removed worktree that nothing recorded stays out (low)

A worktree that existed only between two learn runs, and in which no cycle ran, is named by neither the
worktree record nor a run record, so its sessions are left out. So are those of a removed worktree that left
a plain folder behind which the record does not hold, even when a cycle ran in it. A plan counts such folders in
`removedWorktrees.leftOut` when they sit where this repo's worktrees do; elsewhere they are not seen.
Taking a folder by its name alone could bring in another repo's sessions.

### Some folders of other work still enter the corpus (medium)

`scripts/removed-worktrees.mjs` cannot tell a deleted plain folder from a removed worktree: an ordinary
folder that a cycle of this repo ran from, and that is gone now, is taken whole and recorded. Once
recorded, it is still taken, later sessions included, if a plain folder appears at that path again. A
recorded folder that another repo used again is taken too when devcycle never ran in that repo, since none
of its records name it. Where only that repo's worktree record names the folder, it is still taken if this
repo's run records claim one of its sessions. A folder two repos' run records both name goes whole to the
one that claims more of its sessions, the other's included. And sibling submodules share one run-record
folder and one worktree record, so a sibling's deleted worktree is taken; the whole-root scan, which runs
when neither a submodule's checkout nor a linked worktree of it holds a session, takes the siblings'
sessions too. Repos that keep their git directories side by side in one folder (`--separate-git-dir`)
share both records the same way, so a plan from a linked worktree of one can take another's worktree
sessions.

### Sessions past the plan's limit are not kept for the next run (medium)

A plan takes the newest `CAP` sessions, and advancing the checkpoint passes over the rest for good.
`beyondCap` counts them and the playbook asks about them, but no backlog holds them.

### `--observations-deduped` still loads the whole observation corpus into memory (medium)

`readAllObservations` concatenates every mined slice's records into one array and dedupes it
there, so the reduce stage's memory scales with the observation store's total size. This is a
second memory path, independent of corpus planning, and the 2026-09-09 cycle did not address
it: its scope was which sessions a run reads, not how the mined output is later folded.

## Session profiler — `scripts/doctor.mjs`

### Memory is bounded by the largest session, not by the corpus (low)

`run()` summarizes the transcript corpus one session at a time (`summarizeCorpus`), so peak memory
tracks the largest single session — its main transcript plus its subagents' — plus one small summary
object per session, and no longer the whole corpus. A session's records are still held together
while it is summarized, because
membership (`isDevcycleSession`) and the session id are decided over every record of the session
before a window narrows what is measured. A single transcript larger than Node's default heap would
therefore still abort the run. It was left rather than fixed because streaming within one session
would need a two-pass read — membership first, then the window — for a case no corpus has produced.
If one does, `NODE_OPTIONS=--max-old-space-size=<MB>` is the stop-gap.

## Execution driver — `src/execute/drive-execution.mjs`

Limits of unattended execution, recorded with why each was left rather than fixed.

### Windows (low)

The driver runs on Windows with these limits beside macOS and Linux.

A session's process tree is ended with `taskkill /T`, which follows parent pids down from the
session (the native branch of `signalTree` in `workflows/lib/platform.js`), so it misses a grandchild whose own parent
already exited, such as a server backgrounded from the session's shell. Once the session has exited
its pid may be a stranger's, so the sweep of a survivor still holding the pipes does nothing on
Windows. A Job Object would close both; nothing in devcycle creates one.

The lock names the machine by its hostname alone: Windows has no machine id or boot id that the
lock reads (`readMachineId` and `readBootId` in `workflows/lib/platform.js`), the same as a Linux host without `/etc/machine-id`, so a
lock left behind across a rename of the host needs removing by hand.

Reading another process's start time launches PowerShell and costs ~300 ms, seconds on a loaded
machine (`processStartTime` in `workflows/lib/platform.js`). The git guard pays it on every main-thread Bash call while a lock
exists, and so do the watcher and a contended file-lock reclaim. A process's own start time is
cached; another's is read each time, since its pid may by then be a later process's.

A `--stop` sends no signal, since one would end the driver and leave its session running; it only
writes the request. The driver, polling for it, then waits up to 10 s (`SIGNAL_GRACE_MS` in
`src/execute/drive-execution.mjs`) for the session to have no tool call or dispatch running before it
ends the session's process tree.

### Haiku 5.5 is priced at its up-to-100K tier (low)

`scripts/pricing.mjs` holds one flat rate per model. `claude-haiku-5-5` is listed at $0.10 input and
$0.50 output per million tokens for prompts of 100K tokens or fewer and $0.50 / $2.50 beyond that,
and its row carries the first pair, so doctor under-prices a request whose prompt is longer than
100K tokens by up to 5x. Pricing it exactly needs a price schema that takes a prompt-length
threshold, which nothing in devcycle has. The row's arrival also stops every Haiku 4.x id other
than the exact snapshot `claude-haiku-4-5-20251001` (the undated `claude-haiku-4-5`, say) from
pricing provisionally as that snapshot: doctor now lists it as unpriced, although `windowFor` still
resolves a Haiku 4.5 id's 200k window through the snapshot branch.

### Other model-selecting variables reach a driven session (low)

`childEnv` in `src/execute/drive-execution.mjs` removes only the subagent model and effort overrides
`SCRUBBED_ENV` lists. Other model-selecting variables a user may set, such as
`ANTHROPIC_DEFAULT_OPUS_MODEL`, which picks the version the `opus` alias runs (the `model-config`
docs page says so, and the `sub-agents` page names it for choosing the Opus version), pass through,
and nobody has probed their effect on a driven run. It is left rather than fixed because what the
driver strips is not changed on an unprobed effect.

### A cut-off review round stays spent (low)

A review round that a crash or a usage limit cut off before its verdict still counts against the
round cap, so repeated limits can use up the cap and the review then stops to ask you. It is left
because the cap counts every round that started.

### Nothing announces the end when the watching session is gone (low)

The notification at a run's end comes from the session watching it. If that session is gone, the waves
still finish, but nothing says so. It is left because the driver is a script with no notification
channel of its own.

### A starter killed while reclaiming a stale lock blocks the next start (low)

A driver replaces a stale `.devcycle/drive.lock` only while it holds a second file,
`.devcycle/drive.lock.reclaim`, so two starters can never both take over the same dead lock. A
starter killed with `kill -9` in the few system calls between taking that file and removing it
leaves it behind, and every later start exits 1 with `drive-lock: a starter died while reclaiming …`
(a `--detach` start relays that message and exit code). It is
left rather than fixed because guessing that the reclaimer is gone could let two drivers share a
checkout. When no driver runs, remove both files by hand.

### Some dead drivers' locks need removing by hand, and a clone's can be reclaimed (low)

`src/execute/drive-lock.mjs` asks about a lock's process only from the same machine id, boot and pid
namespace; any other lock counts as live, except one from another boot of this machine id whose
process started before this boot, which is taken for a lock a reboot left. So a driver that died
inside a container that has since restarted (a new pid namespace) leaves a lock every later start
refuses, and the lock of a driver on a cloned VM that shares this machine's id and started before
this machine last booted is taken for a reboot's and reclaimed. It is left rather than fixed because nothing
cheap tells a reboot from a clone that booted earlier. When no driver runs, remove the lock by hand.

`/devcycle:continue` judges a lock without that machinery: a lock whose pid is gone, or whose pid
now belongs to a process started at another time than the lock records, reads as a crash and is
restarted, so a pid reused after a reboot never passes for the driver. Where `ps` cannot read a
process's start time — a sandbox that denies it — the pid's existence alone decides, and a reused
pid reads as a running driver: `/devcycle:continue` attaches to it and watches nothing. Running
`drive-execution.mjs --status --state .devcycle/state.md` outside the sandbox tells the two apart.

### An off-by-one review round stops a driven session (low)

`src/execute/task-dispatch.mjs --role reviewer` refuses any round but the task's next with exit 2, and
`playbooks/executing-waves.md` routes exit 2 to a stop, so a coordinator that passes the wrong
`--round` ends a driven session instead of dispatching again for the round the error names. The same
holds for `task-verdict.mjs` refusing a round whose verdict was already acted on, and for
`task-commit.mjs` refusing a task with no open accept (`references/commit-convention.md` § The task
commit). It fails safe:
`/devcycle:continue` resumes with `wave-setup.mjs`'s `reviewRound`. The fix is for `task-dispatch.mjs`
to return an exit-0 `wrong-round` action naming the expected round, which the playbook routes to
re-slicing the reviewer brief for that round.

### A crash between a round-3 rejection's status file and its ledger line re-reviews the round (low)

`src/execute/task-verdict.mjs` writes `task-<id>-review-status.md` and then the round-3 rejection's
ledger line. The status file counts only for a rejection this cycle's ledger holds, because task ids
restart every cycle and an earlier cycle's file must not block this one, so a crash between the two
writes resumes as an undecided round: the round-3 reviewer is dispatched again, or the gate re-runs
after a round-3 accept, instead of the decision going straight to the user. It fails safe. Nothing
on disk tells that crash from a stale file an earlier cycle left.

### A fence line with an info string closes a fence, so a quoted accept can read as the verdict (low)

`closesFence` in `src/execute/task-verdict.mjs` takes any fence line of the opener's character and at
least its length for a closer, info string or not, where CommonMark closes a fence only on a bare
marker. So a findings file that is one fenced block holding a `needs-changes` verdict and a quoted
```` ```text ```` block of the same fence length with `Verdict: accept` in it reads as accepted: the
```` ```text ```` line ends the outer block and leaves the quoted accept outside any fence. It was
found in the driver branch's last review round, where the shared fence rule could no longer be
re-reviewed. A reviewer that fences its whole file with a longer marker than any quote
inside it, or does not fence it, is read correctly; when a driven task is accepted against
expectation, read its findings file.

### The runtime resolves the default branch without `gh` (low)

`references/branch.md` asks `gh` for the default branch when `origin/HEAD` is unset; the scripts
that run during execution (`defaultBranches` in `scripts/branch-names.mjs`, used by the driver,
`src/execute/wave-setup.mjs` and `src/execute/task-commit.mjs`) skip that step and, without `origin/HEAD`,
treat every local branch among `git config init.defaultBranch`, `main` and `master` as the default,
so a resume never waits on the network. A repo with none of them gets no driver: its pre-flight
exits 3 and names the fix. `main` and `master` are protected from a push in every repository; this
list only decides which branch is the default.

### Dead-dispatch detection reads undocumented transcript files (low)

`src/execute/dispatch-health.mjs` recognises a subagent's end from its transcript's last message record
(`toolEndsTurn`, an interrupt marker, a final message) and from `agent-<id>.meta.json`'s `finished`,
all measured on Claude Code 2.1.288–2.1.311 and none documented. `SubagentStop` on an interrupted
agent is undocumented too, so the sensor's mark is best-effort. If a Claude Code release moves the
session's agent transcripts, its dispatches stay `unbound` and wait for the end notification, never
recorded dead, and so does a first dispatch that never started. If they stay readable but a shape
changes, a dispatch that ended reads `running` until it goes quiet (15 minutes), then is stopped
and redispatched.

## Profiling-cycle runner — `scripts/cycle-bench.mjs`

### A leg that goes on after its driver is held only by the cap it started with (medium)

A leg's `--max-budget-usd` is what was left of the pass budget when it started, and it cannot be
lowered while the leg runs. The watch beside it stops the driver once the driver and the leg together
reach that figure, but a leg that goes on spending afterwards is bounded only by its own cap, so a run
can pass the budget by up to what its driver spent. The watch also prices the running leg from its
transcript, which read 3 to 15% under each session's `cost-state` on the profiling runs, so the driver
is stopped that much late. It is left because stopping a running leg needs its process id, which the
runner does not have while it waits on `spawnSync`.

### Managed settings outrank the tracing variables a run sets (low)

A traced session gets its tracing variables in its `--settings`, which managed settings outrank
(`docs/platform-notes.md` § (k)). On a machine whose managed settings or admin console name a telemetry
destination, a benchmark session's spans would go there, and the run says only that none arrived. It is
left because the runner does not read managed settings and no such machine is available to test on.

## Platform layer — `workflows/lib/platform.js`

Limits of devcycle on Windows outside the driver, recorded with why each was left rather than fixed.

### On Windows, the on-device stop leaves a launch whose shell already exited (low)

A launcher that starts a server in the background and exits leaves a process group with no leader. On macOS and Linux the stop signals what remains, since the kernel never gives a live group's id to another process. Git for Windows gives no such guarantee: it hands out any pid no live process holds, the old group's id included. So on Windows `scripts/on-device-launch.mjs stop` signals nothing there: it keeps the entry, exits non-zero, and prints the `kill -- -<pgid>` to run from Git Bash once you have checked the group is your app's.

## Branch diff file — `scripts/review-diff.mjs`

### A branch that commits the review directory as a symlink moves the diff file outside it (low)

`lens-results.mjs` checks the spelling of `--dir`, not where it leads. When the reviewed branch commits
`.devcycle/review/<name>` (or a parent of it) as a symlink to a directory that exists, `write-diff`
follows it, and `_diff.txt` is written there, replacing any file of that name. The other result files of
that directory go the same way. Check a branch you do not trust for tracked paths under `.devcycle/`
before reviewing it.

## Git guard — `hooks/block-destructive-git.mjs`

### A session started with `--agent` is not always treated as the main thread (low)

The main thread of a session started with `--agent` carries that agent's `agent_type`
(`docs/platform-notes.md` § (f), measured with a plugin agent), and devcycle's hooks take a
non-empty one for another origin. Every devcycle agent is guarded by this hook, so a session started
with `--agent <devcycle agent>` has its main thread held to the dispatch's read-only allowlist, and
with `on-device-driver` `hooks/block-main-thread-browser.mjs` also lets it drive the browser. With an
`--agent` session of a non-devcycle agent this guard treats the main thread as any other, telling a
subagent by its `agent_id` (#732). For any `--agent` session, devcycle agent or
not, `hooks/workload-sensor.mjs` and `hooks/leftover-sensor.mjs` do nothing, so a commit made there
writes no workload record from the sensor. The guarded-agent and
browser cases were run on fixture hook inputs (2026-12-02); the sensor
cases were traced from the code, not run. It is left rather than fixed because the sensors and the
browser guard still read `agent_type` alone, and a devcycle agent's main thread is that agent.

### An assignment can make a read-only git run a command (low)

On the main thread, a `git stash` named in a variable that git runs as a command
(`GIT_EXTERNAL_DIFF='git stash' git diff`) is not seen. A guarded dispatch is refused such an
assignment, but not one of a variable its session already exports, reassigned on its own
(`PAGER=x; git log`), one that `read`, `printf -v` or a loop sets before an export, or one that chooses which
configuration git reads (`HOME`, `XDG_CONFIG_HOME`). It is left because seeing these means knowing the
session's environment or following a value across commands. Never set a variable that git runs as a
command.

### An option the shell assembles can write a file (low)

`git diff {--output=x,HEAD}`, or `git diff $F` where `$F` holds `--output=x`, is allowed for a
dispatch and writes the file: the guard reads options from the words as written. It is left because
refusing every word the shell fills in would refuse `git diff $(git merge-base HEAD main)`. Write
options out.

### The cycle and driver-lock rules leave some branch moves and overwrites open (low)

These hold on the main thread; a devcycle agent, and any subagent in a cycle, is held to the
read-only allowlist instead.

- Under a driver's lock `merge`, `cherry-pick`, `revert`, a plain `pull` and `commit` still move the
  branch, and `rebase.autoStash` and `pull.rebase` set in configuration or through `-c` are not read.
- A branch moved from another worktree of the same repository is not seen: the cycle rule does not judge a
  `git -C <dir>` written out to another checkout. So `git -C <worktree> branch -f <branch> <commit>` moves a
  branch that is not checked out, and `update-ref` or `branch -M` also moves or renames the one the cycle is on.
  Under the lock only a worktree nested below the checkout is judged. Behind a `cd`, or with the folder in a
  variable, all three are refused.
- A word in double quotes counts as one word and no option, so an option a variable holds there passes
  (`git commit "$X"`, `git branch "$X" topic`), as does, without a driver's lock, a `checkout` of one
  word the guard cannot find on disk: `git checkout "$FILE"`, or the path of a deleted file.
- A glob, brace list or `~` that can only be a path passes, as does what `xargs` reads straight from a
  git that prints file names, so a file named like an option there goes unjudged. The other way round, a
  word that may still be an option is refused even where it names files (`git clean -n *`, or
  `git diff --name-only | grep x | xargs git reset`): double-quote it or put the paths behind `--`
  (`xargs git reset --`).
- Some commands that move a branch or overwrite work are outside the set: `symbolic-ref HEAD`,
  `fetch` into a local branch (`git fetch . HEAD:main`), `am`, `bisect`, `mv -f`, `apply` and
  `submodule update --force`, and without a lock `switch --orphan`.
- Git run by an interpreter's code or by `trap` is not judged in a cycle
  (`python3 -c 'os.system("git reset --hard")'`); under the lock only `checkout`, `switch`, `reset`
  and `clean` are seen in interpreter code.
- `$(which git)` behind a launcher passes (`env $(which git) reset --hard`).
- A `cd` into the cycle's checkout is read only where it names its folder in full, or in a variable the
  line sets (#866). A relative one is not: from a worktree nested below the checkout
  `cd ../.. && git reset --hard` passes, and from the checkout so does `cd sub && git -C .. checkout -q .`.
  From a folder outside any cycle nothing is judged, `cd <checkout> && git reset --hard` included. The
  other way round, a `cd` out of the checkout is followed only as the line's first command, into an
  existing folder with no `..` in its path, written out in full or held in a variable the line sets, and
  with no other `cd` on the line. Otherwise name the folder with `git -C <dir>`.

An agent is judged by its `cwd`: one in a worktree nested below the checkout stays read-only, and one
whose `cwd` has left the checkout is not guarded unless it is a devcycle agent. The commands outside
the set are left because the pass that built it (#732) did not take them in; the rest need git's
configuration, its ref store or a shell's own reading of the line. Stop the driver before moving a
branch, and write git and its options plainly.

### A remote branch or tag can still be destroyed without the question (low)

The guard asks about a push that can destroy published work only when it is a `git push` it reads.
`gh` does the same without one (`gh pr merge --delete-branch`, `gh release delete --cleanup-tag`,
`gh api`), and so does a force set in git's configuration (`remote.<name>.push = +…`), which a plain
`git push` then obeys. It is left because the guard reads the command, not git's configuration or
GitHub's API. Delete a remote branch or tag with `git push origin :<name>`, which is asked about, and
keep `+` out of `remote.<name>.push`.

### Some pull requests are opened without the question (low)

Under `gitPolicy: local-commits-only` the guard sees a new pull request only as `gh pr create` or
`gh pr new`. `gh api`, a `gh` alias, `$(which gh)`, a subcommand a variable supplies (`gh pr $VERB`)
and `gh` run by an interpreter's code pass unasked, reviewers included. It is left because each needs
GitHub's API, the user's `gh` configuration or a shell's own reading of the line. The reverse also
happens: a line naming a push in a file a heredoc writes, beside a command that could run it
(`cat > msg <<'EOF'`, then `git commit -F msg`), shows the prompt although nothing is pushed.

### A push can go to a branch neither the guard nor its prompt names (low)

For a push that types no refspec the guard judges, and the permission prompt names, the current branch.
`push.default` set to `upstream` or `matching`, or a `remote.<name>.push` refspec, can send other
branches, a protected one included. It is left because the guard reads the command, not where git's
configuration sends it. Name the remote and the branch.

### Some spellings still hide a git or its subcommand (low)

Each of these is allowed where its plain spelling is denied:

- `$GIT` behind a launcher — `env $GIT stash`, `sudo $GIT reset --hard`, `echo stash | xargs $GIT`,
  reviewers included: `$GIT` counts as git only as a command's first word;
- launcher grammar the guard does not model — `xargs -I t git t` (the replace string sits inside the
  word `git`), `strace --output f git $SUB` (only `-o` is known to take a value) and `env -a x git $X`;
- a shell behind a recognised launcher at a pipe's end — `echo git stash | env sh`, `| sudo sh`,
  `| timeout 5 sh`, reviewers included: only a bare shell or `xargs <shell>` there is read as
  running its input;
- a closing `)` with a redirection glued to it, on the main thread — `(git stash)2>/dev/null`: the
  subcommand reads as `stash)2`, which a dispatch is refused;
- a negated subshell and a C-style loop with a brace body — `!(git stash)`,
  `for ((;;)) { git stash; }`, reviewers included;
- zsh's `-` in front of a command — `- git stash`, reviewers included;
- a command kept in an array and run from it — `c=(git stash); "${c[@]}"`, reviewers included: only a
  value stored as one word is read as a script;
- a `{ …; }` group, `if` or loop piped into a shell, and a pipe into a shell inside a heredoc that a shell
  runs — `{ echo 'git stash'; } | sh`, reviewers included: only the command next to the pipe is read, and
  only on the line itself; nor is a here-string that command reads (`cat <<< 'git stash' | sh`);
- redirections only zsh reads that way — `git {fd}>x stash`, `git >! x stash`, `git >>| x stash`,
  `git &>| x stash`: `{fd}` or the file's name is taken for the subcommand, which a dispatch is
  refused;
- `rtk` in front of another launcher — `rtk sh -c 'git stash'`, `rtk env git stash`,
  `rtk env git push origin main`, reviewers included.

The first three were found in the driver branch's last review round, the `-` one while #732 was
fixed and the others while #731 was reviewed. Each is rare and needs a grammar rule of its own, so
they are left for a change that can review those rules. Write git and its subcommand plainly, and
stop the driver before scripting git through a launcher.

### What a substitution or a backtick can still run on a line that passes (medium)

A substitution or a backtick is no reason to refuse a line on which every git named only reads (#865). The guard reads
the command line, not everything a shell does with it.

What a substitution prints, and what a variable holds, is not read. So these pass, for a dispatch too:

- output kept and run, or used as a git's option: `X=$(cat s); eval "$X"; git status`, `O=$(cat s); git diff $O`,
  `set -- $(cat s); git diff "$@"`, and a git's own variable, whatever filled it (`X=-Orm; git grep $X x`);
- a git or a substitution that the line prints or writes to a file for a shell to run: `echo "$(cat s)" | sh`,
  `echo '$(echo git branch) x' > s; sh s`, and a script put together a piece at a time
  (`printf '%s ' git grep x > s; printf %s $(…) >> s; sh s`);
- a substitution that is the whole of a script in quotes (`eval '$(cat s)'`), which is no more than `sh s`;
- a substitution that a Python or Node program in a heredoc hands a shell (`os.system("$(…)")`);
- a substitution handed to a command, not standing as one, in a script a heredoc writes to a file that the line then
  runs (`xcrun $(…)` in a file `sh s` runs).

The guard also misses the cases below, for a dispatch and, unless one says otherwise, under a driver's lock. Each needs
a git disguised on purpose (one a substitution puts together, written `$(…)` here) or an odd construction, and the
guard in v0.41.14 refused a dispatch each of them. Each was run against a throwaway repository and changed it, except the
`node -e` form, of which only the verdict was seen. They are accepted, not closed
(`docs/decisions/README.md`, 2026-12-31, #865). Write git plainly, never in any of these ways.

- A heredoc read by a shell the guard does not see as one: behind a launcher such as `nohup`, `command`, `exec` or
  `stdbuf` (only `env`, `nice`, `time` and `timeout` are read past), named through `$SHELL`, or at the end of a pipe
  with a launcher in front (`cat <<EOF | command sh`). Such a body is held only to a substitution that stands as a
  command, so one handed to `eval` or to a launcher inside it goes unseen.
- Output that a shell evaluates as arithmetic, which runs what a subscript in it holds: `[[ "$(…)" -eq 0 ]]`,
  `${y[$(…)]}`, `declare -i`, `OPTIND=$(…)`, and, for a dispatch only, `$(( $(…) ))`. bash does this; zsh did not.
- A script in quotes for a shell named through a variable (`$SHELL -c '…'`, `"$BASH" -c '…'`, `$SHELL <<< '…'`) is not
  read.
- `eval` with a backtick substitution alone in single quotes and further words behind it: `eval` joins them, so what the
  substitution prints becomes the command word. The `$(…)` spelling is still refused.
- A substitution inside interpreter code given on the command line (`python3 -c`, `perl -e`, `ruby -e`, `awk`,
  `node -e`) is not read.
- A function under the name of a command known to run none of its words (`cat () { "$@"; }`): the guard judges the
  command by its name.
- An arithmetic shift (`(( 1<<w ))`) is taken for a heredoc, and a quote opened behind it is forgotten at a line that
  reads like its delimiter. A git in a quoted value then counts as read to its end, and a later `eval` of the value can
  give it the words a substitution prints (bash).
- `${!V:-git}` (bash) and `${=GIT:-git}` (zsh) are not seen as a git, so beside gits that only read, what follows one is
  not judged.

### Harmless text that quotes a git command can be refused (low)

A value the line stores and expands is judged as a script when any command on the line runs text it is
handed (a launcher, `.`, `source`, `trap`, find's `-exec`, an interpreter given code, or a variable as the
command word), because the guard does not track which command receives it. A dispatch is therefore denied
`PATTERN='git (reset|stash)'; timeout 30 rg "$PATTERN" docs`, and the main thread of a cycle too when
the value itself reads as a git it refuses (`PATTERN='git stash'; rg "$PATTERN" docs | xargs wc`). Prose
with an apostrophe is refused there when it holds the word git, because its quotes do not close
(`MSG="docs: don't stash while git is shared"; timeout 60 git commit -m "$MSG"`): a second piece may close
them, so passing it let a real script through. Without such a command on the line all of these are
allowed. It is left because following only shells would miss `ssh host "echo x; $CMD"`. Write the pattern
or the message into the command itself, or give the message as a file.

A substitution or a backtick can still be refused on a line that names a git which does more than read, or one the guard
cannot read to its end, wherever on the line that git stands (#865). So a report written by a heredoc that quotes
`` `git commit` `` passes beside `cat` and `grep`, and is refused beside `make` or `pnpm test`. Write such a file in its
own call. A git is read to its end only where its command is known to end where the guard stops reading:

- Its words are plain characters, redirections, `$name` or `${name}`, `@{…}` or `^{…}`, and quoted strings. A brace
  list, a `(`, a `]`, a backslash outside quotes, an escaped quote, a lone quote inside quotes (`--grep="it's"`), a
  `$'…'` with an escape, a `${…}` with an operator (`${F%.js}`), and a separator, a `)` or a `]` inside quotes
  (`git log --grep="a;b"`) are not.
- The reading stops at the end of the line or of the text, at a `;`, `&&`, `||`, `|`, `&` or `)`, at a backtick that is
  open in front of the git, or at a quote that opens right in front of the git, where only a separator, a `)` or the end
  follows the one that closes it.
- The git stands, as far as the guard follows the quoting (an arithmetic shift misleads it, above), in no `${…}` or
  array, in no heredoc that a substitution reads, which it may print to be kept and run, and in no quoted string other
  than one whose quote opens right in front of it. Inside any other, a separator or a line break ends a command only
  where the string is run as a script, so a git in quoted text is not read to its end: `x='true; git log'`,
  `echo "ran git status; ok"`, or `node -e 'run(["git", "log"])'` written between shell quotes.
- A git behind a quote that starts no command (`grep "git status" notes.md`, `x='git log'`) is not read to its end,
  since it may be printed or kept and run with more words. An escaped separator and a closing backtick start none.

A backtick counts as open in front of a git only where every backtick before it pairs on its own line with nothing
escaped or left open inside, so a code fence earlier in the text keeps a later one judged. The guard takes every quote
in a script or a report for a quote, so an apostrophe there (`the brief's`) keeps the gits behind it in that heredoc
judged. A git written as the default of a variable (`${GIT:-git}`, but not the two forms above) is named like any other,
and its command is not one the guard knows to read, so beside a substitution it keeps the line judged. In a heredoc
that holds a backtick or `$(` (a quoted one, or an unquoted one that escapes it on a line where some command may run it), a git in the middle of a
sentence or behind a launcher keeps the line judged as well, because a script could print it and run it with more words
(`$(echo git branch) x`).

Beside gits that only read, a substitution is still refused where the guard sees that its output may run (the section
above names where it does not): as a command (behind a `case`
pattern, a function's name or zsh's `]]` too), as a word of a git, as the name of a variable `export` or `unset` takes,
as a word of a command the guard does not know to run none of its words, at any depth (`x=$(eval "$(cat s)")`), or on
standard input (a here-string, `<` or a heredoc body) on a line where some command may run what it is given. Such a
command is every one but the inert ones (`cat`, `echo`, `grep`, a reading git, …), the file tools, `sed`, `sort`,
`awk`, `rg`, `node`, `python` and `npx` under the options known to run nothing, `env`, `nice`, `time` and `timeout` in
front of one of those, `[`, `[[`, `test` and `case`: so a launcher, `trap`, `alias`, `gh`, `make` or `$cmd` taking
`$(…)` is refused, and so are `sed`, `node` or `sort` taking it unquoted. The same is read in a script in quotes that
`sh`, `bash`, `zsh` or `dash`, written by name, takes by `-c` or `<<<`, or that `eval`, `trap`, `alias` or `emulate`
takes, and, on a line where some command may run it, in a heredoc: all of it where the guard sees a shell read the
body, and otherwise only a substitution that is a command. So
`cat > n.md <<EOF` with a `$(date)` in the body passes beside `cat` and `grep`, and is refused beside `make`, `sh`, a
loop or a command the guard does not know. A guarded agent's substitution that holds only reading gits, and whose output is no command's name and goes to no
launcher, is not held to this. A `[[ … ]]` of several clauses that takes a substitution behind `&&` or `||` is refused,
since the guard reads each clause as a command of its own. Nor is what a reading git hands on through `< <(…)`, which is a pipe spelled differently.

A backtick that is only text (escaped, in single quotes or in a quoted heredoc) passes beside such a git where the line
is plain: no `$` outside single quotes and quoted heredocs, no `(`, `)`, `{` or `}` outside quotes, and every command
written as one of `git`, `grep`, `egrep`, `rg`, `cat`, `echo`, `head`, `tail`, `wc`, `ls`, `cd`, `pwd`, `true`, `sed`,
`awk`, `cut`, `tr`, `sort`, `uniq`, `diff`, `tee`, `mkdir`, `node`, `python` and `python3`. An assignment, a reserved
word, a redirection, `time`, `rtk` or a path in front of a command, or a `[`, makes it no plain line. A comment counts
as part of the line. On a plain line it is still refused beside an option that runs other text (`rg --pre`, `awk` with
`system`), beside Perl, Ruby or PHP, behind `name[`, as an argument of a script or in front of an interpreter it is
piped to, and in a Python or JavaScript program that names a git which discards work.

The plain line does not follow a file: what a listed command writes and a listed interpreter then runs on the same
line (``echo 'import{execSync}from"child_process";execSync("`git reset --hard`")' > s.mjs; node s.mjs``) passes,
for a dispatch too, and runs the reset, as the same line without the backticks does.

Under a driver's lock, and beside `stash` on the main thread, two older readings stay for a line that names a git which
does more than read (#865). `X=$(mktemp -d)`, with no template or an absolute one, is read as the path it makes. A
template that is relative or starts with a variable is refused, and so is every `mktemp` on a line that may redefine
it: one holding `()`, or, its quotes and backslashes removed, a word such as `function`, `alias`, `aliases`,
`functions`, `commands`, `hash` or `autoload`. Write the path out there. And a substitution that only reads stands
beside a word such as `clean` only in a `[` or `test`, in an `echo`, or in a variable that nothing but those reads. A
variable reaches a program without its name (`set -a`, a Makefile), so every other command beside such a variable is
one of those, prints what it reads (`cat`, `head`, `grep`, …) or is a git that only reads:
``H=$(git rev-parse HEAD); git fetch; echo "$H clean"`` is refused. So is every line that reads a value as arithmetic
(`$((…))`, `$[`, `$name[`) or globs it (`$~name`). That `[` or `test` holds no `-v` or `-t`, and whatever the shell
fills in there is one word right behind `-n`, `-z` or a file test, so a comparison such as
`[ "$(git rev-parse HEAD)" = x ]` is refused. An `echo` takes none on a line that writes a file, names `exec` or pipes
into anything but a command that only prints.

A line made only of commands that run none of their arguments (`cat`, `echo`, `printf`, a read-only git, …) is not
held to the plain line: its single-quoted text is never read, although zsh evaluates an array subscript in the
argument of `printf %d`: ``printf %d 'argv[`git reset --hard`]'`` passes, for a dispatch too, and runs the reset.
This is older than #865. So is ``export Q='*(e:git reset --hard:)'; echo $~Q``, where `$~` globs the value and the
qualifier in it runs.

A line with some thousands of substitutions is refused too: judging it takes longer than the hook's 5 s timeout, and
the hook's failure denies. Split such a line.

The main thread of a cycle is also refused a file written by a heredoc when one of its lines starts
with a git it refuses there and another command on the line could run the file (`cat > msg <<'EOF'`,
a line starting `git reset --hard`, then `git commit -F msg`). Write such a file with the Write tool.

A heredoc handed on standard input straight to `git commit`, `git tag` or `git notes` as the message, or to
`gh pr`, `gh issue` or `gh release` as the body, is text there, also through a bare `cat`. So is a quoted
heredoc that a bare `cat` hands, inside `"$(…)"`, to `git commit -m` (`tag` and `notes` too) or to a `gh`
title, body or notes option. Any other spelling keeps the reading above: an editor or a dry run asked for, a `-c` setting other than who commits,
a word the shell may split (`git -C $DIR commit`; quote it as `"$DIR"`), a launcher besides `env`, `nice`, `time`, `timeout` and `rtk`, or another program (`git merge -F -`,
`gh api --input -`, `mail`, `curl -d @-`), which the guard does not tell from one that runs what it reads
(`su`, `docker exec -i … sh`). Give such a program the text as a file. A message written this way, then read
back out of git and run (`git log -1 --format=%B | sh`), is not seen, like other repository content piped
into a shell.

Both forms have exceptions that stay judged. Inside `"$(…)"`, it is a body where a `)` might end the
substitution early, because bash 3.2 can end it there: a `)` with no `(` to pair with (a `1)` list item, a
`:)`), a `(` behind a `#` closed on a later line, or a quote, backtick or backslash between the pair.
`git commit -F - <<'EOF'` takes the same body. On standard input, it is a heredoc a substitution may run:
one in a redirection's target or in an assignment in front of the command, or anywhere on the line when the
text is piped in. In either form, and for any quoted heredoc `cat` or `tee` reads, it also stays judged when
another unquoted heredoc of the same command holds a substitution, or any other unquoted heredoc does and a
pipe follows the text. One that reads the text back from a file the first wrote (`cat <<'EOF' > s; cat < s
3<<E2`) is not seen.

A dispatch is also denied an `--output` that writes nothing, except where it plainly is a value or a
path. For `git diff` and `git log` that is as the value of `-S`, `-G`, `--grep` or `--author`, where
every option in front is a plain flag such as `-p`, `--stat` or `--oneline`
(`hooks/lib/read-only-git.mjs` lists them; `git log -q -S --output=x` is denied), or behind a `--` that
follows no option; for `git grep` it is behind `-e`, `-f` or `--`. No word the shell fills in may come
before it. A command holding `$`, a backtick, a redirection, a parenthesis, a brace, `!`, `#`, `^` or a
non-ASCII character gets no such reading (`git grep -e '--output' 2>/dev/null` is denied): the guard
does not track which word such a character removes. Put the searching option first and leave those
characters out.

A dispatch is denied a variable that could make git run a command in front of a launcher on any line
that names git, whether or not the launcher runs one (`PAGER=less timeout 60 rg git docs`). Set it
inside the command, or leave it out.

A dispatch is also denied a heredoc that writes a compact JSON array quoting a git in backticks
(``["see `git grep` now"]``) when an interpreter given code and another program follow on the line. A
JSON object on one line is allowed unless its first key is empty or holds a `$` or a backslash; the array
is left because an unquoted `[` starts a pattern the shell may expand into a command. Write the file with
the Write tool.

### A launcher the guard does not recognise runs any git it is handed (low)

The guard judges a git behind a launcher only when the launcher is in its `WRAPPERS` set, is find's
`-exec`, or is an interpreter given code with `-e`/`-c`. Any other launcher (`su -c`, `parallel`,
`trap`) passes its git through, spelled out (`su -c 'git checkout main' me`) or read from a file by a
substitution (`trap '$(cat s)' EXIT`), so on the main thread it can move the branch or destroy work
in a cycle or while a driver holds the checkout. It is left rather than fixed because the launcher list is a bounded denylist: no
finite list names every program that runs its arguments. Stop the driver before scripting git
through such a launcher.

### Some of zsh's short forms hide a git (low)

The command of `for x (a b) git …`, `select` and `foreach` is judged (#807). zsh has other short forms whose
command the guard does not see, for a dispatch too: an arithmetic loop
(`for ((i=0;i<1;i++)) git reset --hard`), a loop list split over lines or holding `|` or `#` inside its
parentheses (`for f (*.(x|y)) git reset --hard`, `for f ((#i)a) git reset --hard`), and `if` or `while` with a
`[[…]]` or `(…)` test (`if [[ -n x ]] git reset --hard`). All are older than #807. They are left because each needs more of
zsh's grammar than the guard parses. Write the long form (`do … done`, `then … fi`).

### A script that `echo` or `printf` writes and a shell then runs is not judged (low)

`echo 'git reset --hard' > s; sh s` is allowed in every origin: the guard has no detector for a script
that `echo` or `printf` writes to a file. So is `cat > s <<'EOF' … EOF; node run-it.mjs s`, where a
script already on disk runs the file, but only when no line of the body is itself a git which discards
work: a quoted heredoc is text when nothing on its own line could run it as shell, and such a line
makes it a script. A dispatch is also denied the spelling a shell on the line runs
(`cat <<'EOF' > s.sh … bash s.sh`). Both allowed forms are among the hook header's stated bounds — the
Write tool or a second Bash call could write the script just as well — so a cooperative dispatch is the
line of defence there. Allowed too, unless a line of the script is itself such a git, is a script run
through a program whose generator is a file not named `.py`, `.js`, `.mjs` or `.cjs`, is read through
`/dev/stdin` or is looped over with it under one command.

### Pointing `core.worktree` back at the locked checkout from another repo is allowed (low)

Under a driver's lock, `git -C OTHER -c core.worktree=ROOT checkout -f main` is allowed: the guard
judges which checkout a git touches by its `-C`/`--git-dir`/`--work-tree` options and does not read a
`core.worktree` set through `-c`, so this spelling can move the locked checkout's files while the
driver runs. It is unchanged since the lock rule landed. Stop the driver before running git against
another repository with a `core.worktree` override.

## Hold answers — `hooks/answer-recorder.mjs`

### Another plugin's PreToolUse hook can pre-answer the question (low)

A `PreToolUse` hook registered by another plugin can answer an `AskUserQuestion` call itself, and the
recorder then writes that answer as the user's. It is left because devcycle cannot see which hooks
other plugins register, and a user who installs such a hook has chosen to answer for themselves.

### A Bash write to the answers file is not stopped (low)

The hook denies a `Write` or `Edit` of `.devcycle/answers.jsonl`, not a deliberate shell redirect into
it, so an agent set on narrowing a gate can still forge an answer. It is left because the hook's
matcher does not cover `Bash`, and a check over every shell command would cost every Bash call to
stop a deliberate act; the cooperative-dispatch model already assumes agents do not act that way.

### A read-only agent's Bash redirect is not stopped (low)

The write limits of `hooks/lib/agent-write-limits.mjs` cover `Write` and `Edit`, not a shell redirect,
so a reviewer can still write any file through `Bash`. It is left for the reason the
entry above gives. Smaller limits of the same check: it matches the file name pattern, not the
dispatch, so a task reviewer can overwrite another task's or an earlier round's findings file; the `.devcycle` of any folder above the
agent's working folder counts, so from a worktree nested in the main checkout a same-named file in the
main checkout's `.devcycle` is allowed too; and links are resolved on the working folder only, so an
agent's own file spelled through a link while its working folder is the real one is refused.

## Proof worktree — `src/execute/commit-proof.mjs`

### Junction creation without Developer Mode, and teardown of a real junction, are unverified on Windows (low)

On win32 a directory link is a junction. Creating one without Developer Mode, and tearing down a
proof worktree that holds a real junction, are unverified on a stock (non-admin) Windows account:
the `windows-2025` CI leg runs as an admin. An `EPERM` still surfaces as `proof-unrunnable`. It is left
because no stock Windows account is available to run it.

## Plugin validation — `scripts/validate.mjs`

### Unknown frontmatter keys pass strict plugin validation (low)

`claude plugin validate <dir> --strict` exits 0 on a plugin whose command, agent and skill
frontmatter each carry an unknown key (`notARealKey: 1`), although the same key in `plugin.json`
fails it (probed on Claude Code 2.1.334, 2026-12-02). `scripts/validate.mjs` does not close this for
`commands/` or `agents/`: it reads particular keys there and rejects no others, so a misspelled
optional key is reported by neither. A skill, under `skills/` or tracked under `.claude/skills/`,
must carry exactly `name` and `description`, but its `frontmatter` function reads only keys made of
letters and hyphens, so an extra `not_a_real_key2: 1` line passes that rule too. It is left rather
than fixed because the pass that found it added no frontmatter key check.
