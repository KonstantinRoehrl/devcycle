# Per-task cycle

How an execution session that dispatches agents takes one task from its brief to its commit.
`playbooks/executing-waves.md` § Per-task cycle reads this file whole; a one-session run
(`references/in-session-run.md`) reads only § Commit answers.

Before a dispatch that is no task's, such as research or the triage of a failure, read
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/delegation.md research-dispatches`. Research and
exploration dispatches take the fast tier. One that judges
rather than searches runs at the session tier (`references/model-routing.md` § Model tiers).

## Steps

Four task scripts keep every task's books, run from the repo root with `--run <id> --task <id>` as
`references/ledger.md` § Task scripts and `references/commit-convention.md` § The task commit invoke
them. Each writes its own ledger lines and run-record rows and prints one JSON object: `action` says
what comes next, `depthBand` is this session's band and `depthReset` the reset rule's
`{ action, rule }` for it; a red gate, a bounce or a cap is an `action`, exit 2 or 3 a stop. `--help` prints a
script's flags.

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
   on-device count triggers the checklist (`playbooks/executing-waves.md` § UI and on-device outcomes).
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
   `reviewDispatchModel`, no override when it is `null`, and its `reviewEffort` as the `effort` unless
   `inherit`, with the file at intake's
   `reviewBriefPath` without opening it. When intake printed none (a `missing-findings` re-dispatch, the `dispatch-reviewer` resume
   position), give its brief to `task-dispatch.mjs --role reviewer --round <n>` as in step 3 first (a
   `missing-findings` re-dispatch uses `--reattempt` in place of `--round` and the brief), and dispatch on the
   `dispatchModel` and `effort` it prints, as step 3 does. A brief you write yourself carries the task's brief, the report path, the task's file list, the
   two evidence-file paths the report names, the task's constraints block, round `<n>` and the findings path
   `.devcycle/findings/<task-id>-round-<n>.md` the reviewer writes its verdict block to, and the instruction to
   produce the diff itself: `git add -N <new files>` first, or they are invisible to diff, then
   `git diff -U10 HEAD -- <files>`. A task with an `**Untracked output:**` line has no diff, so its
   reviewer reads the listed files. It returns the task-reviewer envelope `references/delegation.md` defines.

   Once it returns, step 4's call runs `task-verdict.mjs` on the round's findings in a process of its own,
   which commits an accepted task (step 6). By `action`:
   - `rejected`: the findings path back to the implementer (step 3), then the next round's review.
   - `missing-findings` (an absent or unparseable findings file, named by `reason`): re-dispatch the reviewer for
     the same round with that `reason` (and `expected`, the verdict form, when the call returned it); act on no verdict.
   - `need-subject`: pass `--subject`.
   - `needs-user`: the user decides (driven: a `needs-user` stop).
   - any other: a commit's, § Commit answers.

   Cap: 3 rounds per task; one round is one reviewer dispatch plus the implementer's fix pass, and a
   failed green gate rejects its round too. A task that reaches round 3 without a commit exits
   `exhausted-unresolved`, a status `task-verdict.mjs` or `task-commit.mjs` writes, and is
   surfaced to the user as a decision, never committed as if it had passed.
6. **Green gate (deterministic, always run).** On acceptance, that verdict has run `task-commit.mjs` on the main thread,
   never from a dispatch (a coordinator duty), with the task's gate (`testCmd` where the plan names none). It
   commits the task, then re-runs the test command itself and reads the exit status — never the implementer's word for it —
   in a scratch worktree detached at that commit, which no sibling's uncommitted edit reaches. An identical run
   made during the review may stand in for it; `task-commit.mjs` decides. A red is rerun once before anything is
   recorded.
7. **Branch re-check, then commit.** The same call re-runs `git rev-parse --abbrev-ref HEAD` against the recorded
   `branch:` line immediately before committing, then makes a local commit of the task's changed `**Files:**` with
   your subject, which matches the `Commit-convention:` line. Act on its `action` as § Commit answers says.
   The `PostToolUse` commit-sensor records `workload` itself.

## Commit answers

What `task-commit.mjs` answers, run by an accepted verdict or alone. "The user decides" is a question to the
user, and in a driven run a `needs-user` stop naming the action. Exit 2 or 3, a usage or environment error, stops the run.

| `action` | What happened | Next |
| --- | --- | --- |
| `committed` | The commit stands and is proven. | The task is done. |
| `already-committed` | An interrupted run had committed; only its missing lines were added, once that commit was proven. | The task is done. |
| `recorded` | The task's `**Untracked output:**` file passed its checks: no commit, no gate run. | The task is done and counts as committed. |
| `gate-fail` | The gate was red and the commit is undone. | Back to the implementer with the gate evidence its ledger line names, then the next round's review. |
| `needs-user` | A cap is reached: red in round 3, or a review loop that awaits the user. | The user decides. |
| `busy` | Another call holds the gate. | The lone call, once that one returns. |
| `proof-unrunnable` | The proof could not run (`reason` says why). The commit is undone, unless the ledger already records it, and no round is spent. | The user decides; then the lone call. |
| `gate-environmental` | The gate was red on the task commit and on its parent. The commit is undone, the accept stands and no round is spent. | The user decides, as a held gate below. |
| `branch-mismatch` | Nothing was committed or undone on the wrong branch. | Stop the run. |
| `nothing-to-commit`, `output-check-failed`, `commit-failed` (a commit hook refused it) | No commit. | The user decides. |
| `unproven-commit` | A red or unrunnable proof it could not undo, the branch having moved past the commit, or a red re-proof of a commit the ledger records. | The user decides, below. |

**The lone call** is `task-commit.mjs` by itself, for calling again and for a review loop the user decided:
`node "${CLAUDE_PLUGIN_ROOT}/scripts/task-commit.mjs" --run <id> --task <id> --plan <plan> --test-cmd "<cmd>" --subject "<subject>"`,
`<cmd>` the wave setup's `gateCmd`, else `testCmd` (in a one-session run, the `<cmd>` that
`references/in-session-run.md` § Each task defines, never `gateCmd`), with `--trailers` when the convention
carries any (`references/commit-convention.md` § The task commit).

**A held gate** is, where the user is there to ask, one AskUserQuestion whose question names `task-<n>-review`. `hooks/answer-recorder.mjs` records
the answer and writes its `user-decision` line, so you append none. An Other answer appends
`user-correction-at-gate` (`references/ledger.md` owns the condition). Its options:
- `Fix the environment` (a `**Proof paths:**` line can complete it): then the lone call.
- `Narrow the gate: <cmd>`: the lone call plus `--narrow-test-cmd "<cmd>"`, `<cmd>` the answer's command.
- `The red is the task's own`: the lone call plus `--book-held`, whose answer is handled as any red gate's.

**An unproven commit** stays on the branch and re-proves green only if the gate turns green (a flaky or
environment-dependent gate). A deterministically red one under another commit stays `unproven-commit` even after a
fix or revert on top: the user resets it off the branch by hand, then you make the lone call.

## While dispatches run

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
review, or uncommitted, stop here — before forming the next wave — and follow
`playbooks/executing-waves.md` § Wave boundaries and handoff.
