# Running execution unattended

Walking the waves yourself, a wave boundary stops for `/clear` and `/devcycle:continue` when the
reset rule ([`scripts/reset-rule.mjs`](../../../scripts/reset-rule.mjs)) says so, and otherwise goes
on in the same session. Unattended execution hands three boundaries — wave to wave, execution to
branch review, and branch review to finish when nothing renders — and no others to a driver,
`scripts/drive-execution.mjs`: it gives every wave, the branch review and finish the fresh session a
manual clear would, whatever the rule would say, and it stops at the first thing that needs you. The
decisions behind it are recorded in [`docs/decisions/`](../../decisions/README.md) (2026-10-13 —
Unattended execution: chosen at execution start, started by /devcycle:continue; 2026-12-27 — An
unattended run goes on through branch review and finish).

## Opting in, at execution start

The reset rule decides whether planning ends with `Continue` or `Clear + /devcycle:continue`. Either
way execution starts through `/devcycle:continue`'s execution resume — your next `/devcycle:continue`,
or the planning session going straight on into it — and that asks one question, how execution should run:

- **Start unattended** — the session records
  `- drive: auto model=<id> effort=<level|default> opted=<stamp> via=answer through=finish` in `.devcycle/state.md`
  (the model you opted in on, which becomes the cycle's ceiling, and the effort, as the depth probe reads them), starts the driver and watches it.
  The run covers the waves, then the branch review, then finish as `gitPolicy` says, and stops before
  an on-device check. `through=finish` records that reach. A cycle opted in before this version has
  a row without it and still stops at the branch review: nothing adds it, and nothing asks.
  A later `/effort` on its own does not reach the run. If you switch `/model` to another model
  family before a later start, the start asks whether to run under the new model or keep the
  recorded one. Running under the new model also records the effort the depth probe reads then,
  and drops any stronger-model answer, which is asked again where it still applies;
  keeping leaves the row as it is. A switch within one family asks nothing, and the run stays on
  the recorded model.
- **Walk the waves manually** — it records `- drive: manual chosen=<stamp> via=answer` and walks
  the waves in that session, as before.

The `executionMode` setting decides whether you are asked: `ask` (the default) asks; `unattended`
starts the driver with no question, recorded `via=knob` on the row and in the ledger's opt-in line;
`manual` walks every cycle without asking, recorded with `via=knob`. Under `unattended` a later
session resuming the run asks no confirm either; a run that stopped for you still asks its question.
Once a cycle has its `drive:` row, the row decides whether it runs unattended, and a changed setting
only decides whether a start is confirmed (a `via=one-wave` row is the exception, below). Only your answer or the `unattended` setting opts a cycle
in; no agent opts in, answers a gate for you, or starts a driver outside
`/devcycle:continue`. One exception, for one cycle: a request that
[delegates triage and the spec](../../pipeline/README.md#delegating-triage-and-the-spec) hands the
agent the triage confirmation and brainstorm, risky decisions aside. It never opts the cycle in.

**A plan with one wave starts no driver.** A driver exists to give each wave a fresh session, and a
plan with one wave has no boundary between waves, so a second session would only reload what this one
has already read. Under `ask` and `unattended` the session walks the wave itself: it asks nothing,
says in one line that no driver starts, and records `via=one-wave` on the `drive:` row, whatever model
it runs on. That walk goes without three things only the driver brings: a stronger model
you approve, auto permission mode and the wait through a usage limit. It can therefore stop at a
permission prompt while you are away. A cycle already opted in keeps its driver, and a run that
stopped for you still asks its question. A `via=one-wave` row holds only while the plan has one wave:
if the plan is later re-planned into several, the start goes as if there were no row, and writes the
new one in its place.

**A stronger model than yours.** No dispatch of an unattended run goes above the model you opted in
on unless a rule in [`references/model-policy.json`](../../../references/model-policy.json)'s
`qualifiedRules` lists the task and you allow it at the start, which lifts that task's implementer.
A round that then runs above your model is reviewed on the model it ran on, and a `subagentModel`
you set is held at or below it. The list is empty until a rule
passes the bar [`scripts/routing-bar.mjs`](../../../scripts/routing-bar.mjs) judges, so the
stronger-model question does not appear today. A task you did not allow is reported capped at the
end.

## What /devcycle:continue does

With a cycle opted in, every `/devcycle:continue` at execution start — and, on a row with
`through=finish`, at the branch review or finish — does one of these:

- **Start.** It settles the topic branch, archives a previous cycle's leftover ledger and per-task
  files (`.devcycle/archive-<date>-<branch>/`; a file already archived byte for byte is removed
  instead), starts the driver with `--detach`, and prints an overview — `<W> waves · <T> tasks ·
  <C> committed — next: wave <w>`, then each wave's tasks. Inside Claude Code's Bash sandbox the
  start runs outside it, through one permission prompt; refused, you get the command for a terminal
  that is not a Claude Code session, or the manual walk. In auto mode devcycle can approve this
  start itself (§ When devcycle approves its own start). Denied by a permission check, you get a `!`
  line to type, which runs the start as your own command. On a Windows
  machine whose PowerShell cannot read process start times the driver cannot take its lock, so
  before anything is written you are asked one question instead, **Walk the waves manually** or
  **Leave it stopped** (`unavailable` in `references/drive.md` § Drive actions).
- **Watch.** It waits for the end in a background task, and relays progress as the `driveWatch`
  setting says: `end` (the default) relays nothing before the end, since the band above the prompt
  shows the run (§ Watching and stopping it); `wave` relays session starts, finished waves, waits
  and stops; `all` adds one line per commit, such as `task 7 committed (2 review rounds)`, and one
  per rejection, user decision and intake bounce. The session edits nothing while the driver runs.
  Ask it where the run is and it summarises `--status`; ask it to stop the run and it runs `--stop`.
- **Attach.** Run `/devcycle:continue` while a driver is running and it attaches: overview and
  watch, nothing else — no other gate is acted on beside a running driver.
- **Restart.** A run that ended resumably — interrupted, crashed, a driver error, transient
  failures past `--max-backoff` — is restarted after the one start confirm (none under the `unattended`
  setting), which `references/drive.md` owns. Two such ends in a row with no
  progress become a question instead, so a run that fails the same way never loops.
- **Ask.** A run that stopped for you — a gate, a stall, an environment failure, or
  your own `--stop` — becomes one question, its first option the matching restart
  (**Restart unattended**, or **Resume unattended** after a `--stop`), and always **Walk the waves
  manually** and **Leave it stopped**. In branch review and finish a stop that asks you something
  offers **Try again** first, or **Grant one more round** when the review used up its rounds, and
  **Walk the waves manually** means taking that stage over in this session. A plan gate that was red before any task ran asks its own
  question instead, with four choices: **Fix the environment**, **Change the plan's gate**, **The red
  is expected** and **Leave it stopped**.
- **Hand off.** When the run ends it says where the cycle stands. Before an on-device check it emits
  the branch review's handoff into it; a finished cycle gets one line with the PR link, or the branch
  when there is no PR, where the archived review report is (its carry-overs and any lens added
  without asking), and that leftover files of earlier cycles stayed. A row without `through=` ends at
  branch review, with the execution → branch-review handoff, whose action `references/handoff.md`
  § Reset rule decides.

Every relayed line costs a turn on your account like any session, which is why `end` relays none.
If a usage limit leaves the watch unarmed, the driver runs on; your next `/devcycle:continue`
attaches or picks up the end.

## When devcycle approves its own start

In auto mode devcycle's hooks module approves the driver start, so auto mode's classifier does not
hold it up. It does so only for the session's own cycle, the nearest `.devcycle/state.md` at or above
the session's project root, once you opted that cycle in and while `/devcycle:stop` has not stopped
it. The project root is normally the folder the session started in. A shell `cd` leaves it there;
`/cd`, a host's directory change or a worktree move shift it, and the approval with it. A cycle in a
worktree that is not the project root gets auto mode's pause again.

It also does not approve while a stopped run is waiting for you: after `--stop`, or after a stop that
asks you something, until you answer that it should go on. After **Leave it stopped**, only a later
answer that it should go on lifts this. It reads your answer from the option you picked. Where a
stop's question has options of its own, any answer counts once the session has then written it to
the ledger for the stopped task; a decision recorded for another task or for a changed setting does
not. So you get the pause when you answer any other stop's question in your own words, and when a run that stopped at one of its
own checks (a changed setting, the wrong branch) is restarted without asking you anything. An
interrupted, failed or crashed run restarts as before.

Your own deny and ask rules and hooks still apply, and a start that has to leave Claude Code's Bash
sandbox still asks you. On Windows probably no start is approved, however it is written, if Claude
Code reports the project root with backslashes; this is untested. Team, Enterprise and
managed-settings logins, where Claude Code's built-in mod guard loads, were not measured. The exact
conditions are in [`docs/decisions/`](../../decisions/README.md) (2026-12-25 — The hooks module
approves the unattended driver's own start).

## What the driver does

1. **Pre-flight, fail closed** (exit 3 on any failure). It requires the `drive: auto` row, a stage
   the row lets it run — `execution`; with `through=finish` also `branch-review`, and `finish` when the
   review recorded that nothing renders — and a run id; it refuses a start from a driven session (`DEVCYCLE_DRIVE_TOKEN` set); it requires the
   checkout to be on the state's recorded branch, a resolvable default branch, and the recorded
   branch to be neither the default branch nor an integration branch; it refuses a ledger slot another
   plan or run left, naming the `scripts/ledger-slot.mjs --reset` command that archives it; it refuses a tracked change
   to a file a task neither in flight nor committed will write, listing every such path with its
   task (`commit, stash or revert it — task <n> writes this file`), and logs the tracked changes no
   remaining task writes as left alone (untracked files and `.devcycle/` are ignored, and a crashed
   session's edits in an in-flight task's files are admitted); it refuses a coordinator, then the ceiling it falls back to, whose context
   window is unknown or would put a fresh session (~55k tokens) in the over-budget band or past it;
   and it refuses to run inside a Claude Code Bash sandbox. Every refusal names its remedy. Only
   then does it take the lock `.devcycle/drive.lock` (pid, process start time, host, hashes of the
   machine's id and of its boot, on Linux the pid namespace and the start in clock ticks since boot,
   state path, and the hash of a token it makes for this run), reclaiming one whose process is gone
   or whose pid now belongs to a different process, and, holding it, rename an unhandled
   `.devcycle/drive-result.json` to `.devcycle/drive-result.handled.json` and remove a leftover stop
   request. A refused start, like `--dry-run`, leaves both where they are.
2. **One session per wave, then one per later stage.** While the state is at a stage the row lets it
   run it starts
   `claude -p "/devcycle:continue --drive .devcycle/state.md"` with `--model <coordinator>`, `--effort <level>`
   (left out at `default`),
   `--permission-mode auto`, `--output-format stream-json`, `--verbose` and the lean surface below,
   with `DEVCYCLE_NESTED_RUN`, `CLAUDECODE`,
   `CLAUDE_CODE_EFFORT_LEVEL` and the subagent model and effort overrides (`SCRUBBED_ENV` in
   [`scripts/drive-execution.mjs`](../../../scripts/drive-execution.mjs); what each does is the
   `subagent-model-precedence` row of
   [`references/platform-sources.md`](../../../references/platform-sources.md) § Facts) removed
   from the session's environment so devcycle's hooks module stays active, a dispatch can carry its
   own effort (the `agent-effort-parameter` row there) and no configured default
   reroutes a dispatch the scripts resolved, and this run's token in
   `DEVCYCLE_DRIVE_TOKEN`, and `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`, so headless mode never stops its
   running subagents 10 minutes after a turn ends. The session resumes from the files
   under `.devcycle/`, runs the wave or the stage, emits its handoff and ends — ending a print-mode
   session is the clear. The branch review's session runs the policy's `review-coordinator` role, the
   ceiling itself. A wave's session and finish's run its `coordinator` role under the `drive:` row's
   `model=`. On an Opus- or Fable-class ceiling that is the newest priced Sonnet, and on a Sonnet-class, Haiku-class or
   unrankable ceiling it is the ceiling itself. It is resolved at every start, never written to the
   row, and a coordinator the pre-flight refuses falls back to the ceiling. Why the coordinator takes
   the fast tier, and what it cost before, is measured in
   [the unattended-execution audit](../../audits/2026-11-26-unattended-execution.md).
3. **One record per session.** As each session ends the driver appends a `drive` row to the cycle's
   run record: ledger and commit counts before and after, cost, last context depth, guard denials,
   and why the session ended. `/devcycle:doctor` reports driven and manual runs as separate cohorts.
   A session that ends without reporting its cost — killed, or crashed — has it recorded as an
   estimate in `costUsdEstimated`: the requests it and its subagents made, read from the
   stream and from the transcripts Claude Code keeps under `~/.claude/projects/`
   (`$CLAUDE_CONFIG_DIR/projects/` when that is set), each request's output counted as no less than
   half the characters it streamed or wrote to its transcript — a subagent's transcript records its
   output count from before the request generated anything.
4. **The safety valve.** A session whose task scripts report a `reset` by the reset rule's `ceiling`
   rule, or by its `fallback` rule (the cost could not be computed and the fallback depth bands say
   stop now) — or whose depth probe loses the session for two task scripts in a row — finishes its
   in-flight tasks, dispatches nothing new, and ends with the handoff label
   `Session ended mid-wave: <k> of <n> tasks done (stage: execution)`; the driver starts the next
   session and the wave resumes where it stopped. A `reset` by the `cost` rule, or
   `reset-at-boundary`, lets the wave finish first.
5. **One result per run.** Holding the lock, the driver writes `.devcycle/drive-result.json` as a
   crash (`crashed`) when the run starts and again once it makes progress, and replaces it before it
   releases the lock with its exit code, the outcome (`complete`, `left-execution`, `failed`,
   `environment`, `gate-stop`, `stalled`, `budget`, `stopped`, `interrupted`), the stop's reason,
   task and detail, whether the run made progress, and how many resumable ends in a row made none.
   `/devcycle:continue` decides from it whether to restart, ask, or hand off. A driver killed
   outright leaves its `crashed` result, and a lock naming a dead pid with no result reads the same:
   a crash counts toward the no-progress bound like any resumable end.

## What a driven session loads

A driven session runs one wave or one stage, so it starts lean: no MCP servers (`--strict-mcp-config`
with an empty `--mcp-config`), and of the plugins `claude plugin list --json` reports enabled, only
devcycle, superpowers (devcycle's manifest depends on it) and those the `drivePlugins` setting
names, matched on the part of the plugin id before `@`. A `--settings` override switches the rest
off for that session alone. `drivePlugins: all` restores the full surface, MCP servers included.
When the plugin list cannot be read, the session keeps every plugin, still without MCP servers, and
the log says `plugin list unavailable — full plugin surface`; the run never refuses over it. Your
settings files, permissions and hooks stay as they are, and devcycle's hooks module stays loaded.
Each `session <n> starts` line names the coordinator and the ceiling it runs under, the effort, plugins and MCP servers it got: `session <n> starts — wave <w>, model <coordinator> (ceiling <ceiling>), effort <e>, plugins …`.

The effort is the `drive:` row's `effort=` (`references/drive.md` owns the row); a row written
before effort was recorded is resolved at each start from `CLAUDE_EFFORT`, else from your settings the
way Claude Code reads them (`scripts/claude-settings.mjs`; the `effort-resolution` row of
`references/platform-sources.md` § Facts). When no level is known the session gets no `--effort` and
Claude Code picks its own. A value in `CLAUDE_EFFORT` or your settings that is no effort level refuses the start (exit 3).

## Usage limits, failures and silent sessions

- **A usage limit with a known reset** (a rejected rate-limit event's reset time, the reset a request
  retry was waiting for when the session ended, or the reset in the result text) is waited out to that time plus a minute, however long, unless usage credits
  carry the session on. It is no stall and is not charged to `--max-backoff`. The session-end line
  names the signal and the limit's fields; a session that carried on logs
  `usage limit reached, continuing on usage credits`. The event's fields are the
  `rate-limit-event` row of `references/platform-sources.md` § Facts.
- **How a failure is read.** The status and reason Claude Code states in the result and its retry events
  come before the error's wording. The wording decides where they state nothing, and also names a low
  credit balance or billing problem (the `result-failure-fields` row of the same table).
- **A transient failure** — a usage limit with no reset time, an API error with a 5xx, 408 or 429
  status or none, an overload, connection or timeout error, or a session that ended with no result, no new ledger line and no other progress — backs off 1, 2,
  4, 8 and 16 minutes, then 30 per further attempt. It is no stall, and its waiting is charged to
  `--max-backoff`; the charge resets once a session makes progress. Running out ends the run
  (exit 6), and `/devcycle:continue` restarts it.
- **An authentication failure** (a result asking you to log in, an invalid key) ends the run at
  once (exit 3).
- **An API error every session would hit** — a low credit balance, an unknown model, a key without
  access (a 401, 403 or 404) — ends the run at once (exit 3), naming the error; retrying would fail
  the same way.
- **A request the API calls invalid** (a 400) ends the run at once (exit 3) and shows the message,
  whatever caused it; only a prompt grown too long is the exception (below). If it came from that session's own conversation, such as tool-use blocks out of
  step, restarting with `/devcycle:continue` is enough.
- **An API error one session's own conversation caused** — a prompt grown too long, or any other 4xx,
  such as a 413 for a request too large — ends only that session. The next starts
  at once, fresh, and the ended one counts as a stall unless it made progress.
- **A silent session.** A session that prints nothing for 30 minutes is stopped. If it had already
  printed its result, that is only a slow exit and the session is judged like any other. If not,
  the driver waits 5 minutes, charged to `--max-backoff` like a transient failure, and judges its
  progress as it would an ended session's — a subagent can work silently for longer than 30 minutes.
- **Stalls and churn.** A session that made no progress is a stall. One that made progress but
  reached no outcome is churn. `--max-stalls` stalls or `--max-churn` churning sessions in a row end
  the run (exit 5). A session that a usage limit or a transient failure held adds to neither count. A
  new stage is an outcome anywhere; what else counts depends on the stage:
  - **Execution**, read from the ledger: a report, verdict (a `gate` line counts as one here) or commit
    line is an outcome. Any other new line is churn, except a dispatch's start (an implementer's
    `dispatched`, a reviewer's `review-round`) or its recorded ending (`dispatch-ended`), which is no
    progress.
  - **Branch review:** the ledger lines count as in execution, a new git commit is an outcome too, and
    a new or rewritten result file under `.devcycle/review/` is churn.
  - **Finish:** only a new git commit is an outcome, and nothing else is progress, so there is no churn.
- **A dead dispatch.** On each 30 s heartbeat the driver checks the session's task dispatches, so only in execution. Once one
  has ended without its report or findings file (or gone quiet for 15 minutes), stayed so for 5
  minutes, and no dispatch is running and no main-thread tool call is pending, it records an ended one's death,
  logs `watchdog: …` and stops the session (`dead-dispatch`); the next session redispatches. A
  second death of the same role on a task stops for you (`needs-user`).

Every wait is a wall-clock deadline checked at least once a minute, so a machine that sleeps
through it starts the next session on waking.

## What it will not do

- **Answer anything for you.** Every question a session would ask becomes a stop: the session writes
  `.devcycle/drive-stop.json` (with the task, when one task is waiting on you) and the driver
  exits 4, printing the reason and a one-line detail.
  The reasons are `needs-user` (the catch-all: exhausted review rounds, a blocked implementer, a
  retry cap, any gate not named here), `knob-drift`, `foreign-state`, `resume-check`, `branch`,
  `depth-at-start`, `scope-change`, `no-driver`, `not-opted-in`, `cycle-format` and `plugin-updated`.
- **Run across a plugin update.** A running driver keeps its old code, so a session that starts on a newer plugin does no work and stops `plugin-updated`, telling you to restart Claude Code and run `/devcycle:continue`. A driver from before this check existed stops the same way under `needs-user`.
- **Go past finish, run an on-device check, or merge.** It ends before an on-device check (exit 0),
  and finish after one stays yours too. Finish never merges. On a row without `through=` it ends at
  the branch-review handoff.
- **Start itself from a driven session.** A session the driver started never starts another
  driver; only `/devcycle:continue`'s start path does.
- **Answer to a hand-typed `--drive`.** `/devcycle:continue --drive` acts only in a session that
  carries the running driver's token. Typed by hand it stops `no-driver` and changes nothing, even
  while a driver runs.
- **Share the checkout** — see the next section.
- **Run on a model whose window cannot hold a session start** — the pre-flight refuses it
  (§ What the driver does).

## Hands off the working tree while it runs

The driver commits as it goes, on the recorded topic branch. Do not switch branches, edit tracked
files or commit in that checkout until it exits. While its lock is live, devcycle's git guard
denies, on the main thread of every Claude Code session in that checkout: any `switch`, `checkout`
or `rebase` (`pull --rebase` included), and the commands of the set `hooks/lib/moving-git.mjs` owns
(a `reset` that does more than unstage, a `restore` of the working tree, a `clean` that is not a dry
run, `rm`, `commit --amend`, a forced `branch`, `update-ref` and the like). `merge`, `cherry-pick`,
`revert`, a plain `pull` and `commit` still move the branch (`docs/known-issues.md` § Git guard).
The guard follows a git sent back to the checkout with
`--git-dir`, `--work-tree`, `GIT_DIR` or `GIT_WORK_TREE`, and also denies any git whose subcommand
it cannot read (a substitution, a variable or `xargs git` supplies it) and a `reset` or `clean`
whose options it cannot read (`git reset $OPTS`). A `/devcycle:continue` attaches to the running
driver and changes nothing.
Your own terminal is not guarded. To work on something else meanwhile, use another worktree.

## Watching and stopping it

- **Watch:** during a run, and until `/devcycle:continue` handles its end, devcycle's hooks module
  draws a band above the prompt, at no model turn, of an interactive Claude Code session that joined
  the run: one that ran `/devcycle:cycle` or `/devcycle:continue` for it. Another session in the
  checkout draws none, and `/clear` starts a session that has not joined, so the band returns only
  once `/devcycle:continue` attaches it again. Its header names the driver session — the session whose `--wait` is live, which registers itself in `.devcycle/drive-watcher.json` — with its model, effort, context use (`ctx NN%`), the run's elapsed time and its tokens, or `no watcher` and the drive row's model when no live wait is registered; while a driven session runs, a `session <n>` row below it shows that session the same way, with its own elapsed time; a strip shows each wave's
  committed count (`✓` done, `●` current, `○` pending) and the total; one row per task of the
  current wave shows its step — pending, implementing, reviewing, fixing, committing or
  needs-user, with the review round and any rejections — or `✓ committed`. A running task's row adds the model its dispatch runs on, its effort and `ctx`, the routing outcome that picked the model (`fast`, `fast, effort <level>` after a failure raised its effort, `fast, at its limit`, `session`, `session, <why rung 2 was skipped>`, `start <rule>`, `approved` for a task you allowed a stronger model, `capped <family>` for one that would have used a family you did not allow, `ceiling`, `pinned`, `pinned, effort <level>` or `pinned, clamped`), its elapsed time, tool count and tokens; on a narrow terminal a row drops its tokens, then its `ctx`, before it cuts its step, round or rejection warning, and a band taller than the prompt area allows folds the wave's committed and pending rows into one; a quiet one shows `? … silent <m>` and one that ended without its output
  `↻ … ended before reporting — redispatching`, both in warning. A driven dispatch that names the
  cycle's ceiling reads with the same routing labels. A wait shows `⏸ <what> — resumes <time>`, a stop for you
  `✖ stopped for you — <detail>`, and the end `✓ cycle finished`, or `✓ run complete` or `✖ run ended: <outcome>`,
  those two pointing at `/devcycle:continue`. Once the waves are done its task rows give way to
  the stage, `branch review · round <n>` or `finish`, which `--status` reports too; a driver silent for two minutes shows
  `? drive silent since <time>`. The band reads only `.devcycle/drive-progress.json`, which the
  driver rewrites on every log line and every 30 seconds and `--mark-handled` removes. The
  `/devcycle:continue` session that started or attached to the driver relays what `driveWatch` asks
  for, and takes one short turn about once an hour on the `--wait`'s keep-alive, so the turn that handles the run's end reads a warm cache. From anywhere, `node <plugin root>/scripts/drive-execution.mjs --status --state
  .devcycle/state.md` prints whether it runs, how its last run ended and the log's last 40 lines;
  `--follow` streams the reported lines (`--level` picks which), and `tail -f .devcycle/drive.log`
  shows everything.
- **Stop:** ask the driver session to stop it, or run
  `node <plugin root>/scripts/drive-execution.mjs --stop --state .devcycle/state.md`. The driver
  stops the running session's whole process group, writes that session's record and its result
  (`stopped`), releases the lock and exits 130; `/devcycle:continue` asks before resuming it. A
  driver another user or a sandbox started may refuse the signal, and where `ps` cannot run to
  confirm the pid is still the driver's, `--stop` sends none: either way it leaves the request on
  disk and exits 1, and the driver stops before its next session or within a minute of a wait. On
  Windows `--stop` sends no signal at all: it writes the request and exits 0, and the driver stops
  its session within about a second, waiting up to 10 s for a running tool call or dispatch to
  finish; a bare `kill <PID>` there ends only the driver, so stop it with `--stop`
  ([`docs/known-issues.md`](../../known-issues.md) § Windows). Elsewhere a bare `kill <PID>` or
  Ctrl-C still works and records `interrupted`, which the next
  `/devcycle:continue` restarts after its start confirm. A `kill -9`, crash or reboot leaves the lock
  behind; it reads as a crash and is restarted, and the next driver on the same machine reclaims
  the lock, even when the host's name changed meanwhile. A lock the driver cannot check is never
  reclaimed — one written on another machine, in another container (another pid namespace), or by
  a cloned machine sharing this one's id whose driver started after this machine last booted: the
  refusal names its pid and `.devcycle/drive.lock`, which you remove once you know that driver is
  gone ([`docs/known-issues.md`](../../known-issues.md) has the cases this misjudges).

## Options

| Flag | Default | What it does |
| --- | --- | --- |
| `--state <path>` | required | The cycle's `.devcycle/state.md`. |
| `--model <id>` | the coordinator under the `drive:` row's model | Runs every session on this model instead, the branch review's included. The ceiling, which every dispatch the scripts resolve stays under, is still the `drive:` row's model. |
| `--effort <level>` | the `drive:` row's effort | Runs every session at another level instead, one of `EFFORT_LEVELS` in [`scripts/claude-settings.mjs`](../../../scripts/claude-settings.mjs); `default` passes no `--effort`. |
| `--plugins <names>` | `none` | The plugins a session keeps beside devcycle and superpowers: `none`, a comma-separated list of names, or `all` for the full surface with MCP servers. `/devcycle:continue` passes the `drivePlugins` setting. |
| `--max-stalls <n>` | 2 | Consecutive stalled sessions before the driver gives up (exit 5); § Usage limits, failures and silent sessions says what a stall is in each stage. |
| `--max-churn <n>` | 3 | Consecutive churning sessions before the driver gives up (exit 5); § Usage limits, failures and silent sessions says what churn is in each stage. |
| `--max-backoff <minutes>` | 360 | Total time it backs off from transient failures and silent sessions before giving up (exit 6). A usage limit with a known reset is not charged. |
| `--detach` | off | Runs the pre-flight, starts the driver as a new session's leader writing to `.devcycle/drive.log`, and returns once the driver holds its lock — however long that takes — printing `{"pid":<n>,"log":".devcycle/drive.log","logOffset":<n>}`; a driver that refuses instead has its message relayed and its exit code returned. Closing the terminal does not stop it. |
| `--stop` | off | With `--state`: asks the running driver to stop (exit 130, result `stopped`) and prints `{"stopped":true,"pid":<n>}`; exits 3 when no driver runs for that state, and 1 (POSIX only) when the driver cannot be signalled, leaving the request for it to find. |
| `--status` | off | With `--state`: prints the run's state as JSON — running, the last run's outcome and its next step — with the log's last 40 lines. |
| `--follow` | off | With `--state`: prints one line per reported event (session start, commit, rejected verdict, user decision, intake bounce, finished wave, wait, stop), each ending ` @<offset>`, and a `drive ended: …` line when the driver stops. `--since <bytes>` resumes from an offset. `--level <level>` (default `all`) picks the lines: `end` only driver errors and the end, `wave` adds session starts, finished waves, waits and stops, and `all` also adds user decisions, intake bounces, every review verdict line but an acceptance (a round's rejection once, a red green gate every time), and a task's accepted verdict and commit as one `task <id> committed (<n> review rounds)` line. |
| `--wait` | off | With `--state`: blocks until no driver runs, then prints `--status`; returns early with `{"keepalive":true,"running":true,"progress":…,"deadline":…}` when the watching session's 1-hour prompt cache would otherwise expire before the run ends (never under a 5-minute cache, after the cache already expired, or during a usage-limit wait), and the session relays one line and re-arms it. |
| `--mark-handled` | off | With `--state`: removes the drive band's `.devcycle/drive-progress.json`, renames `.devcycle/drive-result.json` to `.devcycle/drive-result.handled.json` and prints `{"handled":<true|false>}` — `/devcycle:continue` runs it once it has acted on a run's end without starting a driver, a completed run's handoff included. |
| `--dry-run` | off | Runs the pre-flight and prints the session command; starts nothing, takes no lock, and leaves the last run's result and any stop request as they are. |
| `--check-sandbox` | off | Prints `{"sandboxed":<true|false>}` and exits — `/devcycle:continue` asks this before starting the driver. |
| `--claude <bin>` | `claude` | The CLI to run; tests point it at a stub. |

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Done: the state reached `on-device` or `done` on a row with `through=finish`, or `branch-review` on a row without it. `/devcycle:continue` emits the handoff, or names the PR, or the branch when there is none. |
| 1 | Unexpected driver error, or the state moved to a stage the run does not drive and does not end at, such as back to planning, or to finish after an on-device check. `--stop` exits 1 (POSIX only) when the driver cannot be signalled, or `ps` cannot confirm the pid is still the driver's. |
| 2 | Usage error: an unknown flag or value, a missing `--state`, a malformed number. |
| 3 | Environment: a pre-flight check failed — among them no `drive: auto` row, no effort level to run at, a start from a driven session, the Bash sandbox, a ledger slot another plan or run left, or tracked changes a remaining task would overwrite —, another driver holds the lock, devcycle did not load in a session (another plugin's load errors do not count), authentication failed, or the API refused a request every session would make (a low credit balance, an unknown model, a key without access) or a request the API calls invalid (a 400). The message names the check and its remedy. `--stop` exits 3 when no driver runs. |
| 4 | Stopped for you: a session reached a gate. The reason and its detail are printed. |
| 5 | Stalled: `--max-stalls` stalls or `--max-churn` churning sessions in a row, whether each ended or went silent (§ Usage limits, failures and silent sessions defines both, by stage). The last session's final text is printed — usually the question it could not ask. |
| 6 | Budget: transient failures or silent sessions outlasted `--max-backoff`. |
| 130 | Stopped (`--stop`) or interrupted (a signal): the running session was stopped, its record and the result written and the lock released. |
