# Executing Waves

## Engine

Read `profile` first from the `knobs:` line per `${CLAUDE_PLUGIN_ROOT}/references/config.md`
§ Knob channel, and follow § The profile; this stage's two model knobs, `implementerModel` and
`taskReviewerModel`, come off the same line and route per
`${CLAUDE_PLUGIN_ROOT}/references/model-routing.md` (`walkthroughModel` and `branchReviewModel`
belong to later stages). Every agent this playbook dispatches reports per `references/output.md`.
Read `${CLAUDE_PLUGIN_ROOT}/references/delegation.md` and follow it: it settles what the coordinator
does itself and what it delegates — including the stage budget, which binds this playbook hardest.

Read this stage's lessons: `node "${CLAUDE_PLUGIN_ROOT}/scripts/dream.mjs" --lessons execution`. No store, no output.

At **`lean` / `standard`**, do not load **superpowers:subagent-driven-development** — the mechanics
below are self-contained. At **`thorough`**, load it, since it owns brief slicing and file
handoffs, the review/fix loop, implementer-status handling, reviewer-prompt construction, and
continuous execution, and these deltas are the only places devcycle differs from it.

- Its tail does not apply: its final-code-reviewer dispatch and its finishing-a-development-branch
  step are replaced by devcycle's reviewing-the-branch and finish stages.
- Its Pre-Flight Plan Review (the conflict scan before Task 1) runs ahead of the pre-flight below,
  but its table and rulings never enter the ledger: a conflict the spec does not settle goes to the
  user (driven: a `needs-user` stop).
- Its never-start-on-main rule is replaced by `references/branch.md`, which also forbids the
  integration branches that file names.
- Its file-handoff mechanics know of neither the quality-constraint ids, the task id, nor the
  `**Evidence tail:** <N>` line: add all three to the sliced brief exactly as step 2 defines them.
- Its reviewer-prompt rules govern the wording of the step 5 dispatch.
- Its `scripts/review-package` does not apply: devcycle implementers do not commit, so there is
  nothing to package; step 5's reviewer produces the diff itself.
- Its implementers-commit convention does not apply — the coordinator commits, at step 7.
- Its progress-file path is replaced by `.devcycle/ledger.md`, in `references/ledger.md`'s line
  format: no `Ruling:` line is ever written there.
- Its "Execute all tasks from the plan without stopping" yields to the wave boundary: a session
  ends at its wave's last commit, driven or not.
- Its "Rulings, not stalls" does not apply: an exhausted-unresolved task, a `status: blocked` report
  and every escalation it stops for become a user decision (driven: a `needs-user` stop).

## Pre-flight, before wave 1

1. **Ledger slot.** When `wave-setup.mjs` reported `ledgerSlot: "stale"`, run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger-slot.mjs" --state .devcycle/state.md --reset` before
   the ledger is created: it archives the previous cycle's ledger and per-task files, so no stale
   line, brief or report is read as this cycle's.
2. **Branch discipline.** Read `${CLAUDE_PLUGIN_ROOT}/references/branch.md` and follow it before
   dispatching anything — the coordinator commits from wave 1 onward, so the topic branch must exist
   and be recorded first.
3. **Commit convention.** Read `${CLAUDE_PLUGIN_ROOT}/references/commit-convention.md` and follow its
   derivation before wave 1's first commit, recording the result as the ledger's `Commit-convention:`
   preamble line.
4. **Plan hygiene.** A requirements block at the top of a plan that no task's steps implement is
   silently skipped. When the pre-dispatch read finds one, patch the owning task's steps explicitly
   and re-extract that task's brief before dispatching it.
5. **Base proof.** Last, once the ledger holds its preamble (and a driven run's opt-in line), run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/base-proof.mjs" --run <id> --plan <plan>` as its own Bash call
   at that tool's maximum timeout: it proves the plan's gate on the untouched base, twice when red.
   `proceed` → wave 1. A killed call recorded nothing: run it again with `run_in_background`, then
   the same call plus `--await`, repeated while it answers `wait`; never end your turn before it
   answers otherwise. `base-red` or `proof-unrunnable`
   → driven, a `needs-user` stop with its `detail` and no `--task`; walked, ask what
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/drive.md the-base-gate-question` prints.

**Your own commands.** Before running a command of your own that starts background work, read
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/evidence.md background-processes`.

## Wave formation

Tasks come from the plan's `## Dispatch Map` and per-task `Dependencies` declarations. A wave = every
task whose declared dependencies are already committed AND whose file set overlaps no other candidate
or running task. Execute by readiness, never by written order. `wave-setup.mjs`'s `dispatchable`
list is this rule applied: every task of any Dispatch-Map wave whose dependencies are committed, in
Map order, less any not yet dispatched whose files overlap a task in flight or one listed before it;
its `wave` stays the lowest Map wave with an uncommitted task. Invariants: never advance a dependent
task before its dependency's commit lands; never place two tasks touching the same file in one wave,
even if both are declared independent; and keep as many file-disjoint implementers concurrent as the
wave allows. (That last one refines upstream's no-parallel-implementers rule, which guards against
file conflicts these invariants already preserve.)

## Per-task cycle

Four task scripts keep every task's books, run from the repo root with `--run <id> --task <id>` as
`references/ledger.md` § Task scripts and `references/commit-convention.md` § The task commit invoke
them. Each writes its own ledger lines and run-record rows and prints one JSON object: `action` says
what comes next, `depthBand` is this session's band and `depthReset` the reset rule's
`{ action, rule }` for it; a red gate, a bounce or a cap is an `action`, exit 2 or 3 a stop.

1. **Position first.** The wave setup `/devcycle:continue` ran gives each task its `next` action; a
   committed task is done — never re-dispatch it. An old ledger's `reset-implementer` or `reset-reviewer` re-dispatches
   from the saved brief, as `dispatched` does.
2. **Slice the brief**, carrying exactly: the task's id (the plan's task number); `**Files:**`
   (create/modify/test); `**Interfaces:**` (consumes/produces, exact signatures); `**Dependencies:**`; the
   `**Evidence:**` class from the plan; an `**Evidence tail:** <N>` line, `<N>` from the profile; the
   task's steps; its `**Lessons:**` line, which `task-dispatch.mjs` fills with the matched lessons, and
   the `**Gate command:**` line it appends, neither sliced by hand; the global constraints and pinned
   interfaces that apply; the task's quality constraints
   resolved; the claim-marker sentence below; and one read,
   `"{{devcycle-root}}/references/delegation.md"` § Read discipline.
   Nothing else, and nothing restated that a named reference owns —
   `references/evidence.md` owns the evidence classes, the evidence file paths (keyed
   on the task id, which is why every brief carries it), and the report shape the implementer must produce.
   One exception: the claim-marker sentence is restated, because the implementer needs it where it
   writes the report and a brief does not preload `references/evidence.md`.
   - **Carry the claim-marker sentence verbatim:** "Every `path.ext:line` reference and every count
     in your report carries `(verified: <command>)` or `(assumption)` on the same line or an adjacent
     one — that is what `authored-claims-check.mjs` flags."
   - **Resolve the quality constraints:** splice in verbatim, ids included, the lines of the plan's
     `## Quality Constraints` section that the task's `**Quality constraints:**` ids name — a bare `QC3`
     is unreadable to an implementer — **never the whole criteria catalog or the whole section**
     (`references/quality-criteria.md`'s cost rule); `none`, or no such section, adds nothing.
   - **Preload what the evidence class needs:** splice exactly what
     `${CLAUDE_PLUGIN_ROOT}/references/evidence.md` § Preloading a class into a brief names.
   - **Name plugin scripts by the root placeholder, quoted:** a brief writes a plugin script as
     `"{{devcycle-root}}/scripts/<name>.mjs"`, which `task-dispatch.mjs` replaces with the plugin's
     root (quoted: it may contain a space) — never as a literal `${CLAUDE_PLUGIN_ROOT}` path, which
     expands to nothing in the implementer's shell. No check covers
     either: a sliced brief is run scratch, so both are yours to get right here.
   - **Prescribe only what a guarded dispatch may run:** a deletion is plain `rm` and a rename plain
     `mv`, with both paths under `**Files:**` — `scripts/task-commit.mjs` stages a deleted or
     renamed-away Files path itself. Any other git write, `git rm --cached` included, is never a brief
     command, and a git a brief nests in `$(…)` or backticks is read-only: `hooks/block-destructive-git.mjs`
     denies any other.
3. **Dispatch devcycle:implementer** with that brief only, never session history or other tasks'
   reports, on the `dispatchModel` `task-dispatch.mjs` prints (no override when `null`) and, unless its
   `effort` is `inherit`, with that as the Agent tool's `effort` (`agent-effort-parameter` row;
   `references/model-routing.md` § Roles), in a `Bash`-free response if `references/delegation.md`
   § One Bash call per response binds. The dispatch prompt never
   instructs the implementer to commit, stage, or push. Immediately before it, give the brief to
   `task-dispatch.mjs --role implementer` (a fix pass adds
   `--round <n>`; add `--steps-unspecified` when a step fails to name its file and expected behavior) on stdin as a quoted heredoc (`<<'EOF'`) — one `node` call, nothing chained to it,
   no `$(…)` in its flags: the one form the git guard reads as data. Dispatch the file at its
   `briefPath`, never the piped text. Its prompt names that
   path verbatim: `dispatch-health.mjs` binds the agent to its dispatch by it. Add `--capture-cmd "<testCmd>"` whenever the wave setup gives the task a `testCmd` (none when it is null): the implementer captures its own tests,
   and the whole gate runs at commit (`references/evidence.md` § File-backed evidence). The
   implementer returns the envelope `references/delegation.md` defines, never the report body; its
   on-device count triggers the checklist below.
4. **Intake.** `task-intake.mjs`, given the envelope's `report:` path and `status:` and the task
   notification's agent id as `--agent-id`, and as `--model` the dispatch's model id (the `model` task-dispatch printed, or
   this session's own id when it printed `null`), checks the report against its evidence class and lints
   it — the envelope's `report:` field is a claim, not proof. At `lean` / `standard` add
   `--compose-review`: a `review` result then also writes step 5's reviewer brief and its
   `review-round` line, and prints `reviewBriefPath`, `findingsPath` and `reviewRound`. `review` →
   step 5. `bounce` or `missing-report` → back to the implementer with its `findings`, no reviewer
   dispatch. `needs-user` → the user decides (driven: a `needs-user` stop).
   The coordinator neither produces nor reads the task diff; step 5 does both.
5. **Dispatch devcycle:task-reviewer** (read-only apart from its own findings file), on intake's
   `reviewDispatchModel`, no override when it is `null` (`references/model-routing.md` § Roles), with the brief, the report path, the task's file list, the
   two evidence-file paths the report names, and the task's constraints block, instructing it to
   produce the diff itself: `git add -N <new files>` first, or they are invisible to diff, then
   `git diff -U10 HEAD -- <files>`. It returns the task-reviewer envelope `references/delegation.md`
   defines; the reviewer writes its verdict block to `.devcycle/findings/<task-id>-round-<n>.md`
   itself (the dispatch supplies the path and round n).
   Dispatch the file at intake's `reviewBriefPath`; when intake printed none (at `thorough`, a
   `missing-findings` re-dispatch, the `dispatch-reviewer` resume position), give its brief to
   `task-dispatch.mjs --role reviewer --round <n>` the same way
   first (a `missing-findings` re-dispatch uses `--reattempt` in place of `--round` and the brief). The
   script resolves the reviewer (`references/model-routing.md` § Model tiers), resumed or not; dispatch on the `dispatchModel` it prints. Read the verdict with
   `task-verdict.mjs --round <n> --findings <that path> --evidence-class <evidenceClass> --plan <plan> --test-cmd "<gateCmd>" --subject "<subject>"`
   (plus `--trailers` when the convention carries any), which commits an accepted task in-process.
   The wave setup's `tasks[]` gives each uncommitted task its `reviewRound`, `evidenceClass`, `testCmd`
   and `gateCmd`.
   `accepted` → step 6. `rejected` → the findings path back to the implementer (step 3), then the
   next round's review. `missing-findings` (an absent or unparseable findings file, named by
   `reason`) → re-dispatch the reviewer for the same round with that `reason` (and `expected`, the
   verdict form, when `task-verdict.mjs` returned it), no verdict acted on. `needs-user` → the user decides (driven: a `needs-user` stop).
   Cap: 3 rounds per task; one round is one reviewer dispatch plus the implementer's fix pass, and a
   failed green gate rejects its round too. A task that reaches round 3 without a commit exits
   `exhausted-unresolved` — `task-verdict.mjs` or `task-commit.mjs` writes that status — and is
   surfaced to the user as a decision, never committed as if it had passed.
6. **Green gate (deterministic, always run).** On acceptance, step 5's verdict call has run `task-commit.mjs` on the main thread,
   never from a dispatch (a coordinator duty), with `--test-cmd "<gateCmd>"`
   from the wave setup (no `gateCmd`: `"<testCmd>"`), and printed its result. It commits the task, then
   re-runs the test command itself and reads the exit status — never the implementer's word for it —
   in a scratch worktree detached at that commit, which no sibling's uncommitted edit reaches.
   On failure, acceptance is blocked: no commit (it undoes its own), `gate-fail`, back to the
   implementer with the gate evidence its ledger line names, then the next round's review; after
   round 3, `needs-user`. `busy`: another call holds the gate; call again once it returns.
   `proof-unrunnable`: the proof could not run (its `reason` says why); the commit is undone,
   unless the ledger already records it, and no round is spent → the user decides (driven: a
   `needs-user` stop). A red is rerun once before anything is recorded. `gate-environmental`: the gate
   was red on the task commit and on its parent, the commit is undone, the accept stands and no round
   is spent → the user decides (driven: a `needs-user` stop) in one AskUserQuestion whose question names
   `task-<n>-review` and whose options are `Fix the environment`, `Narrow the gate: <cmd>` and `The red is
   the task's own`; `hooks/answer-recorder.mjs` records the answer and writes its `user-decision` line, so
   you append none. An Other answer appends `user-correction-at-gate` (`references/ledger.md` owns the condition). **Fix the environment** (a `**Proof paths:**` line can complete it) →
   `task-commit.mjs` alone with the same flags; **narrow the gate** → the same flags plus
   `--narrow-test-cmd "<cmd>"`, `<cmd>` the answer's command; **the red is the task's own** → the same
   flags plus `--book-held`, whose `gate-fail` or `needs-user` is handled as any red gate's. What each line writes
   is `references/ledger.md` § Task scripts'. Calling again after `busy` or `proof-unrunnable`, or for a
   review loop the user decided, runs `task-commit.mjs` alone with the same flags.
7. **Branch re-check, then commit.** The same call re-runs
   `git rev-parse --abbrev-ref HEAD` against the recorded `branch:` line immediately before
   committing — `branch-mismatch` stops the run rather than committing or undoing on the wrong
   branch — then, on acceptance: a local commit of the task's changed `**Files:**` with your
   subject, which matches the `Commit-convention:` line. `already-committed`: an interrupted run
   had committed, and only its missing lines were added once that commit was proven.
   `nothing-to-commit`, `commit-failed` (a commit hook refused it) or `unproven-commit` (a red or
   unrunnable proof it could not undo, the branch having moved past the commit, or a red re-proof
   of a commit the ledger records) → the user decides (driven: a `needs-user` stop naming the
   action). An unproven commit stays on the branch and re-proves green only if the gate turns green
   (a flaky or environment-dependent gate). A deterministically red one under another commit stays
   `unproven-commit` even after a fix or revert on top: the user resets it off the branch by hand,
   then calls `task-commit` again. The `PostToolUse` commit-sensor records `workload` itself.

**Waiting on dispatches.** While a dispatch is in flight, a walked session waits on its
notification, a self-wake (`ScheduleWakeup`, `Monitor`) within 5 minutes. A driven session never
ends its turn to wait (when it ends is `commands/continue.md` § Drive mode's): it adds `--wait 590000`
to the check below, a Bash call at the Bash tool's maximum timeout (the `bash-timeout-ceiling` row
of `references/platform-sources.md` § Facts), and repeats it. On every wake and before every wait,
first run `node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch-health.mjs" --record` and act on each line's
action, never on a missing report (`references/delegation.md` § Return envelopes): `wait`; `intake` or
`verdict` (its notification is due); `redispatch-implementer` or `redispatch-reviewer` (re-attempt the
saved brief through `task-dispatch.mjs --reattempt`, `references/ledger.md` § Task scripts); `needs-user` (driven: a `needs-user` stop with `--task`);
`stop-agent <agentId>`: stop it with `TaskStop` where the tool exists, then rerun with
`--stopped <task>`. With no working stop, never redispatch over it — walked, the user decides (stop it
from the task list, then redispatch, or wait); driven, let running siblings finish, then a
`needs-user` stop naming the task.

**Safety valve.** Learn which resets force a clear from
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md the-ceiling-overrides-the-table`.
Walked or driven, read `depthReset` after every task script: on a `reset`
that section names, dispatch no new task, finish the tasks in flight (no new review or fix
round), then end the session with a handoff whose first field is `Session ended mid-wave: <k> of <n> tasks done (stage: execution)`.
A `reset` by the `cost` rule, or `reset-at-boundary`, waits for the wave boundary, where
`references/handoff.md` asks the rule again. Two task scripts in a row reporting `unknown` count as a
`ceiling` reset: the probe has lost the session.
Every reviewer dispatch and fix pass starts from files — the previous step's ledger line, its brief
and findings paths — so a cut-off anywhere resumes from them.

**Trigger: this commit closes the wave.** When no task in the current wave remains undispatched, in
review, or uncommitted, stop here — before forming the next wave — and follow ## Wave boundaries and
handoff below.

### Sweep-executed tasks

A task whose plan entry carries `**Execution:** sweep` replaces steps 2–3 with one mechanical-sweep
run; steps 4–7 here then apply with six deltas, step 4 being the `report-received` line that file
names rather than `task-intake.mjs`. Read
`${CLAUDE_PLUGIN_ROOT}/references/sweep-execution.md` and apply its deltas to that task; for the
run itself, follow only the invocation contract it names from steps 2–4 of
`${CLAUDE_PLUGIN_ROOT}/playbooks/sweeping-mechanical-changes.md`, and wherever those steps and
the deltas disagree, the deltas win.

## Ledger

Progress is written to `.devcycle/ledger.md`; the task scripts append every per-task line. Read
`${CLAUDE_PLUGIN_ROOT}/references/ledger.md` for the format of the rest — the preamble (its `Run:`
line is the state file's `run:` id; pre-flight steps 2–3 supply its `Branch:` and
`Commit-convention:` lines), a sweep's own lines, `user-decision`.

## UI and on-device outcomes

Never claim a rendered or on-device outcome from a script, test, or report. **Trigger: the moment a
task produces rendered changes**, rendered as `${CLAUDE_PLUGIN_ROOT}/references/checklist.md` § Applicability
defines it — generate or update the on-device checklist in that same wave, never
deferred to the end of the wave or the branch. That trigger is this playbook's own; everything else about
a checklist — its path and state-file record, its header lines, its item shape and tiers, the dimensions
it covers, and the `(auto)` boundary that decides what may ever be checked off without a human — is
`${CLAUDE_PLUGIN_ROOT}/references/checklist.md`: read it and follow it. The later walkthrough of that
checklist is `playbooks/verifying-on-device.md`'s stage, on the same file.

## Wave boundaries and handoff

At every wave boundary and at stage end, update `.devcycle/state.md` (`stage:` = the stage the next
session should resume at — `execution` while waves remain, `branch-review` at stage end — plus branch,
artifact paths, timestamp), then emit the handoff block per
`${CLAUDE_PLUGIN_ROOT}/references/handoff.md`: read it and follow it, including which first-field
label the boundary takes, the context action, and the gate that stops the run until the user acts.
After the last wave's handoff this playbook ends; the next stage is
**`playbooks/reviewing-the-branch.md`** (the branch gate before
finishing).

## Resuming after /clear

`/devcycle:continue` resumes this stage through `scripts/wave-setup.mjs`: its JSON carries the
settled branch, each task's `next` action from the resume table `references/resume.md` owns, and
the `dispatchable` tasks with their brief inputs. Act on it; never re-derive position yourself.
