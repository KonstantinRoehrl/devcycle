# Executing Waves

## Engine

Read this stage's model setting, `subagentModel`, from the `knobs:` line as
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/config.md knob-channel` says; it
routes this stage's implementers and task reviewers per
`${CLAUDE_PLUGIN_ROOT}/references/model-routing.md`. Every agent this playbook
dispatches reports per `references/output.md`.
Read `${CLAUDE_PLUGIN_ROOT}/references/delegation.md` and follow it: it settles what the coordinator
does itself and what it delegates — including the stage budget, which binds this playbook hardest.

Read this stage's lessons: `node "${CLAUDE_PLUGIN_ROOT}/scripts/dream.mjs" --lessons execution`. No store, no output.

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
   `proceed` → wave 1. A killed call recorded nothing: run it again with `run_in_background` and
   `timeout: 7200000`, then the same call plus `--await`, repeated while it answers `wait`; never end
   your turn before it answers otherwise. `base-red` or `proof-unrunnable`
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
wave allows.

## In-session run

When wave setup prints `drive.walk: "session"` (the `drive:` row carries `walk=session`), read this section in
place of § Per-task cycle. This session does every task itself: it dispatches no subagent, neither an
implementer nor a task reviewer. Pre-flight, base proof included, stands. Waves are no boundary here.

An Other answer to any question in this section appends `user-correction-at-gate` (`references/ledger.md` owns
the condition).

Before the first task, one lessons lookup over every planned file, and one read of the evidence classes:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/dream.mjs" --match --stage execution --files "<every **Files:** path of the plan, comma-separated>"
node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/evidence.md the-three-evidence-classes
```

Take one task at a time, in `dispatchable` order; once that list is used up, the tasks whose dependencies are
now committed follow (§ Wave formation). A task whose `position` is `user-decision` has a decision to carry
out: read that ledger line first. One whose `next` is `needs-user` goes to the user as step 4 says.

1. **Before.** Read the task's block, with the plan's `## Global Constraints` and the quality constraints it
   names. `<cmd>` is a `convention` task's command from its `**Evidence:**` line, else its `testCmd`. Run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/capture-evidence.mjs" --task <n> --phase before --cmd "<cmd>"` on the
   untouched code; on `red-green`, with the failing test written and the code that passes it not yet. A resumed
   task keeps a finished before: rerun over edits already in the tree, it proves nothing.
2. **Change** only the task's `**Files:**`. Uncommitted edits already there are an earlier try's: keep them.
3. **After.** The same call with `--phase after`, until it is green.
4. **Commit**, at the Bash tool's maximum timeout:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/task-commit.mjs" --run <id> --task <n> --plan <plan> --test-cmd "<cmd>" --subject "<subject>"`,
   with `--trailers` as `references/commit-convention.md` § The task commit has it. It proves the commit with
   `<cmd>` alone, since the plan's gate runs once at the end. Then, by `action`:
   - `committed`, `already-committed`, `recorded`: the next task.
   - `own-tests-red`: fix, take the after capture again, make the same call.
   - `evidence-missing`: write the capture its `reason` names, make the same call.
   - `needs-user`: the user decides (AskUserQuestion). Once answered, append
     `task=<n> event=user-decision outcome=<answer> ref=none` to the ledger yourself, stamped as
     `references/ledger.md` § The event line says. No script writes it, and only that line resets the count of
     red tries.
   - anything else, exit 2 or 3 included: as § Per-task cycle's opening and its steps 6 and 7 say.
5. **Depth.** Read `depthReset` after every `task-commit.mjs`. A `reset` by a rule that
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md the-ceiling-overrides-the-table`
   names, or two `unknown` in a row, is a hard limit: start no further task and end the session with the
   boundary call's `--next execution --mid-wave <k>/<n>`. A `cost` reset or `reset-at-boundary` waits for the
   stage's end.

With every task committed, once each, in this order:

1. The on-device checklist, once for the whole run (§ UI and on-device outcomes).
2. The exit check and report, with `run_in_background` and `timeout: 7200000`:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/fast-path.mjs" review --lens-review --class convention`, adding
   `--on-device "<items>"` for checklist items and `--deviations "<departures from the plan>"` for any. It runs
   the plan's gate and each touched package's tests on HEAD; wait for its answer. Exit 3 prints an `ask:` line,
   a check red only where the base is red too: the user decides to close or to fix first. Exit 1 says why on
   stderr. A red goes back to the task that caused it: fix it in that task's files and take its after capture
   again. `task-commit.mjs` commits nothing for a committed task, so commit the fix yourself, as its own commit:
   - Check `git rev-parse --abbrev-ref HEAD` against the recorded `branch:` line.
   - Commit under the `Commit-convention:` line, scoped as `references/commit-convention.md` § Scoping the commit
     says, keeping the task's trailer: `--trailer "Devcycle-Task: <run-id>/<n>"`, after any others it carries.
   - Append `task=<n> event=committed outcome=exit fix <r> ref=<sha>` to the ledger (`<r>`: the red run's
     round, counted below), in the shape of `references/ledger.md` § The event line. Then run `review` again.

   This loop runs at most 3 `review` runs; one round is one run whose checks come back red, not a refusal
   that ran none. After each, append `task=exit event=gate outcome=round <r> red at <sha> ref=<capture>` to the
   ledger: those lines are the count a session resuming after a clear reads. Write the loop's status, in the shape
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/loops.md where-the-status-lives` prints, to
   `.devcycle/findings/exit-check-status.md`: `resolved` on a green run, `exhausted-with-residue` when the user
   closes over reds, `exhausted-unresolved` on the third red. From then on run `review` only on the user's answer
   (AskUserQuestion), appended first as `task=exit event=user-decision outcome=<answer> ref=none`.
3. `node "${CLAUDE_PLUGIN_ROOT}/scripts/fast-path.mjs" close --status resolved --rounds 1 --lens-review`.
4. The boundary call its `next:` line prints, completed as § Wave boundaries and handoff says.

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
   (create/modify/test) and any `- Test-file override:` line; `**Interfaces:**` (consumes/produces, exact
   signatures); `**Dependencies:**`; the `**Evidence:**` class from the plan; an `**Evidence tail:** <N>` line, `<N>`
   as `references/evidence.md` § Preloading a class into a brief pins it; the
   task's steps; its `**Lessons:**` line, which `task-dispatch.mjs` fills with the matched lessons, and
   the `**Gate command:**` line it appends, neither sliced by hand; the global constraints and pinned
   interfaces that apply; the task's quality constraints
   resolved; the claim-marker sentence below; and one read,
   `node "{{devcycle-root}}/scripts/read-section.mjs" references/delegation.md read-discipline`.
   Nothing else, and nothing restated that a named reference owns —
   `references/evidence.md` owns the evidence classes, the evidence file paths (keyed
   on the task id, hence in every brief), and the report shape the implementer must produce.
   One exception: the claim-marker sentence is restated, because the implementer needs it where it
   writes the report and a brief does not preload `references/evidence.md`.
   - **Carry the claim-marker sentence verbatim:** "Every `path.ext:line` reference and every count
     in your report carries `(verified: <command>)` or `(assumption)` on the same line or an adjacent
     one — that is what `authored-claims-check.mjs` flags."
   - **Resolve the quality constraints:** splice in verbatim, ids included, the lines of the plan's
     `## Quality Constraints` section that the task's `**Quality constraints:**` ids name — a bare `QC3`
     is unreadable to an implementer — **never the whole criteria catalog or the whole section**
     (`references/quality-criteria.md`'s cost rule); `none`, or no such section, adds nothing.
   - **Preload what the evidence class needs:** splice exactly what the output of
     `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/evidence.md preloading-a-class-into-a-brief`
     names.
   - **Name plugin scripts by the root placeholder, quoted:** a brief writes a plugin script as
     `"{{devcycle-root}}/scripts/<name>.mjs"`, which `task-dispatch.mjs` replaces with the plugin's
     root (quoted: it may contain a space) — never as a literal `${CLAUDE_PLUGIN_ROOT}` path, which
     expands to nothing in the implementer's shell. No check covers
     either: a sliced brief is run scratch, so both are yours to get right here.
   - **Prescribe only what a guarded dispatch may run:** a deletion is plain `rm` and a rename plain
     `mv`, with both paths under `**Files:**` — `scripts/task-commit.mjs` stages a deleted or
     renamed-away Files path itself. Any other git write, `git rm --cached` included, is never a brief
     command, and a git a brief nests in `$(…)` or backticks is read-only: `hooks/block-destructive-git.mjs`
     denies any other. A brief never suggests a way round the guard (`playbooks/reviewing-code.md` § 3).
3. **Dispatch devcycle:implementer** with that brief only, never session history or other tasks'
   reports, on the `dispatchModel` `task-dispatch.mjs` prints (no override when `null`) and, unless its
   `effort` is `inherit`, with that as the Agent tool's `effort` (`agent-effort-parameter` row;
   `references/model-routing.md` § Roles), in a `Bash`-free response (`references/delegation.md`
   § One Bash call per response). The dispatch prompt never
   instructs the implementer to commit, stage, or push. Immediately before it, give the brief to
   `task-dispatch.mjs --role implementer` (a fix pass adds
   `--round <n>`; add `--steps-unspecified` when a step fails to name its file and expected behavior) on stdin as a quoted heredoc (`<<'EOF'`) — one `node` call, nothing chained to it,
   no `$(…)` in its flags: the one form the git guard reads as data. Dispatch the file at its
   `briefPath`, never the piped text. Its prompt names that
   path verbatim: `dispatch-health.mjs` binds the agent to its dispatch by it. Add `--capture-cmd "<testCmd>"` whenever the wave setup gives the task a `testCmd` (none when it is null): the implementer captures its own tests,
   and the whole gate is the commit's proof, not the implementer's (`references/ledger.md` § Task scripts). The
   implementer returns the envelope `references/delegation.md` defines, never the report body; its
   on-device count triggers the checklist below.
4. **Intake.** One call follows each Agent call, made as **Waiting on dispatches** says:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/task-next.mjs" --run <id> --subject <n>="<subject>"`
   (`<subject>` matches the `Commit-convention:` line; add `--trailers "<lines>"` when it carries any).
   For a finished implementer it runs `task-intake.mjs` with `--compose-review`, which checks the report
   against its evidence class and lints it — the envelope's `report:` field is a claim, not proof.
   `envelope` holds the implementer's counts, `on-device items` among them. `review` →
   step 5. `bounce` or `missing-report` → back to the implementer with its `findings`, no reviewer
   dispatch. `need-status` → add `--status <n>=complete|blocked` from the envelope you received.
   `needs-user` → the user decides (driven: a `needs-user` stop).
   The coordinator neither produces nor reads the task diff; step 5 does both.
5. **Dispatch devcycle:task-reviewer** (read-only apart from its own findings file), on intake's
   `reviewDispatchModel`, no override when it is `null` (`references/model-routing.md` § Roles), with the brief, the report path, the task's file list, the
   two evidence-file paths the report names, and the task's constraints block, instructing it to
   produce the diff itself: `git add -N <new files>` first, or they are invisible to diff, then
   `git diff -U10 HEAD -- <files>`. A task with an `**Untracked output:**` line has no diff, so its
   reviewer reads the listed files. It returns the task-reviewer envelope `references/delegation.md`
   defines; the reviewer writes its verdict block to `.devcycle/findings/<task-id>-round-<n>.md`
   itself (the dispatch supplies the path and round n).
   Dispatch the file at intake's `reviewBriefPath` without opening it; when intake printed none (a
   `missing-findings` re-dispatch, the `dispatch-reviewer` resume position), give its brief to
   `task-dispatch.mjs --role reviewer --round <n>` the same way
   first (a `missing-findings` re-dispatch uses `--reattempt` in place of `--round` and the brief). The
   script resolves the reviewer (`references/model-routing.md` § Model tiers), resumed or not; dispatch on the `dispatchModel` it prints. Once it returns, step 4's call runs
   `task-verdict.mjs` on the round's findings in a process of its own, which commits an accepted task
   (step 6; `need-subject` → pass `--subject`). `rejected` → the findings path back to the implementer (step 3), then the
   next round's review. `missing-findings` (an absent or unparseable findings file, named by
   `reason`) → re-dispatch the reviewer for the same round with that `reason` (and `expected`, the
   verdict form, when the call returned it), no verdict acted on. `needs-user` → the user decides (driven: a `needs-user` stop).
   Cap: 3 rounds per task; one round is one reviewer dispatch plus the implementer's fix pass, and a
   failed green gate rejects its round too. A task that reaches round 3 without a commit exits
   `exhausted-unresolved` — `task-verdict.mjs` or `task-commit.mjs` writes that status — and is
   surfaced to the user as a decision, never committed as if it had passed.
6. **Green gate (deterministic, always run).** On acceptance, that verdict has run `task-commit.mjs` on the main thread,
   never from a dispatch (a coordinator duty), with the task's gate (`testCmd` where the plan names none), and the call printed its result. It commits the task, then
   re-runs the test command itself and reads the exit status — never the implementer's word for it —
   in a scratch worktree detached at that commit, which no sibling's uncommitted edit reaches. That run may
   already have happened during the review, on identical content, which `task-commit.mjs` decides (`references/ledger.md` § Task scripts).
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
   `task-commit.mjs` alone (`references/commit-convention.md` § The task commit; `--test-cmd` is the wave setup's `gateCmd`, else `testCmd`); **narrow the gate** → the same flags plus
   `--narrow-test-cmd "<cmd>"`, `<cmd>` the answer's command; **the red is the task's own** → the same
   flags plus `--book-held`, whose `gate-fail` or `needs-user` is handled as any red gate's. What each line writes
   is `references/ledger.md` § Task scripts'. Calling again after `busy` or `proof-unrunnable`, or for a
   review loop the user decided, is that same lone call.
7. **Branch re-check, then commit.** The same call re-runs
   `git rev-parse --abbrev-ref HEAD` against the recorded `branch:` line immediately before
   committing — `branch-mismatch` stops the run rather than committing or undoing on the wrong
   branch — then, on acceptance: a local commit of the task's changed `**Files:**` with your
   subject, which matches the `Commit-convention:` line. `already-committed`: an interrupted run
   had committed, and only its missing lines were added once that commit was proven. `recorded`: the
   task's `**Untracked output:**` file passed its checks, so it is done without a commit or a gate run
   and counts as committed.
   `nothing-to-commit`, `output-check-failed`, `commit-failed` (a commit hook refused it) or `unproven-commit` (a red or
   unrunnable proof it could not undo, the branch having moved past the commit, or a red re-proof
   of a commit the ledger records) → the user decides (driven: a `needs-user` stop naming the
   action). An unproven commit stays on the branch and re-proves green only if the gate turns green
   (a flaky or environment-dependent gate). A deterministically red one under another commit stays
   `unproven-commit` even after a fix or revert on top: the user resets it off the branch by hand,
   then calls `task-commit` again. The `PostToolUse` commit-sensor records `workload` itself.

**Waiting on dispatches.** While a dispatch is in flight or an answer carries `running`, a walked
session waits on a notification (a verdict step sends none), a self-wake (`ScheduleWakeup`,
`Monitor`) within 5 minutes, and makes step 4's call on each wake. A driven session never ends its turn to wait (when it ends is `references/drive.md`
§ A driven session's): it adds `--wait 590000` and repeats the call. Either way the call runs at the
Bash tool's maximum timeout (the `bash-timeout-ceiling` row of `references/platform-sources.md`
§ Facts), since it stays for a running verdict. Act on `action` and each `inFlight` line's (`intake`
or `verdict`: call again), never on a missing report (`references/delegation.md` § Return envelopes): `wait` or `idle`
(no step to take); `redispatch-implementer` or `redispatch-reviewer` (re-attempt the
saved brief through `task-dispatch.mjs --reattempt`, `references/ledger.md` § Task scripts);
`step-died` (the verdict's process left no result, `stderr` says why: call again, a second time the
user decides); `needs-user` (driven: a `needs-user` stop with `--task`);
`stop-agent <agentId>`: stop it with `TaskStop` where the tool exists, then run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch-health.mjs" --record --stopped <task>` (without
`--stopped`, the check for a long non-task dispatch). With no working stop, never redispatch over it — walked, the user decides (stop it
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

## Ledger

Progress is written to `.devcycle/ledger.md`; the task scripts append every per-task line. Read
`${CLAUDE_PLUGIN_ROOT}/references/ledger.md` for the format of the rest — the preamble (its `Run:`
line is the state file's `run:` id; pre-flight steps 2–3 supply its `Branch:` and
`Commit-convention:` lines), `user-decision`.

## UI and on-device outcomes

Never claim a rendered or on-device outcome from a script, test, or report. **Trigger: the moment a
task produces rendered changes**, rendered as `${CLAUDE_PLUGIN_ROOT}/references/checklist.md` § Applicability
defines it — generate or update the on-device checklist in that same wave, never
deferred to the end of the wave or the branch. That trigger is this playbook's own; everything else about
a checklist — its path and state-file record, its header lines, its item shape and tiers, the dimensions
it covers, and the `(auto)` boundary that decides what may ever be checked off without a human — is
`${CLAUDE_PLUGIN_ROOT}/references/checklist.md`: read it and follow it. The later walkthrough of that
checklist is `playbooks/verifying-on-device.md`'s stage, on the same file.

An in-session run (§ In-session run) is the exception to the timing: it generates the checklist once at the end
of the run, from the whole branch's rendered changes, so a resumed session covers tasks committed before a clear.

## Wave boundaries and handoff

At every wave boundary and at stage end, run the boundary call of
`${CLAUDE_PLUGIN_ROOT}/references/handoff.md`: read it and follow it, including the context action and
the gate that stops the run until the user acts. Pass `--completed execution` and
`--next execution --wave <n>/<m>` while waves remain, or `--next branch-review`
at stage end; the safety valve's end inside a wave is `--next execution --mid-wave <k>/<n>`.
After the last wave's handoff this playbook ends; the next stage is
**`playbooks/reviewing-the-branch.md`** (the branch gate before
finishing).

## Resuming after /clear

`/devcycle:continue` resumes this stage through `scripts/wave-setup.mjs`: its JSON carries the
settled branch, each task's `next` action from the resume table `references/resume.md` owns, and
in `dispatchable` the ids of the tasks to dispatch, whose brief inputs are in `tasks`. `detail` names
the file with the full result; open it only when a field is missing from the print. Act on the JSON;
never re-derive position yourself.
