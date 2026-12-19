---
description: Resume an in-flight devcycle pipeline from .devcycle/state.md after /clear or a new session; --all lists every checkout's cycles.
disable-model-invocation: true
---

# /devcycle:continue

Resume a devcycle pipeline in this repo. This session may hold no memory of the
cycle — that is expected and fine: **files are the state; the conversation is a
cache.** Trust the files below over conversation memory and over anyone's
recollection, including the user's.

Every ask in this command is a gate on a live run record — the chosen state file's `run:` — and so
is every gate of the stage it resumes: an Other answer at any of them appends
`user-correction-at-gate` to that run; its fields are the `event` row of the run record
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/ledger.md the-run-record` prints.

## Drive mode

A trailing `ARGUMENTS: --drive <state-path>` line means a driver process started this session;
without that line, skip this section. In drive mode:

- The state file is `<state-path>`: no enumeration, no "which one" question. Take § Execution
  resume with `--drive` added to its `wave-setup.mjs` call; that call stops `no-driver` unless a
  live driver lock names this state file and this session carries that driver's token, and
  `not-opted-in` without its `drive: auto` row. On `no-driver`, report `stopDetail` and end the
  session without signalling: `drive-stop.json` belongs to a driver this session does not have.
- Every ask becomes a stop, never asked and never answered:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/drive-signal.mjs" <reason> --detail '<the question or failed check: one line, no ; & | $( or backtick>' [--task <n>] --state <state-path>`,
  then end the session. A `wave-setup.mjs` stop passes its `stopReason`, with `--task <stopTask>`
  when set. A later gate passes `branch`, `scope-change`, `sweep-fallback` or `needs-user` (an
  `exhausted-unresolved` loop, a blocked implementer, a retry cap, a refused commit — `task-commit.mjs`
  `nothing-to-commit`, `commit-failed` or `unproven-commit` —, a human-required step a `note:` names,
  an upstream escalation at `thorough`), with `--task` when the gate is one task's; any other gate, `needs-user`.
- In the first driven session, the one whose `drive.optInLogged` is false, append
  `- [<stamp>] task=drive event=user-decision outcome=unattended (model=<drive.model>, via=<drive.via>[, escalate=<drive.escalate>]) ref=.devcycle/state.md`
  to the ledger right after executing-waves' pre-flight writes its preamble, before any dispatch.
- At a wave boundary, or at the stage end (`stage: branch-review`), once the handoff block is
  emitted, end the session and never enter the next stage: in headless mode, ending it is the clear.

## Re-derive position from files

1. Enumerate the resumable cycles by running `node ${CLAUDE_PLUGIN_ROOT}/scripts/find-state-files.mjs`, adding `--all` when
   this command's arguments carry it — never a `find` or `rg` search: `.devcycle/` is gitignored and a gitignore-aware
   tool silently drops it. On a `resume:` line, name that cycle in one line (request, branch, stage) and take it as the
   chosen file, no question. Otherwise **ask which one** — never pick; a `checkout:` label names another worktree's
   cycle. With exactly one candidate, still name it before resuming. If the script reports none, say so plainly ("no
   devcycle state file found in this repo — there is no in-flight cycle to resume") and offer `/devcycle:cycle
   <description>` to start one. Stop there. A chosen file at `stage: execution` resumes through
   § Execution resume below, in place of steps 2–4 and § Resume's depth check.
2. Run the ownership check on the chosen file before trusting anything in it, per
   `${CLAUDE_PLUGIN_ROOT}/references/resume.md`. A `root:` mismatch stops the
   resume and goes to the user; it is never resolved silently. Once it passes, append this
   session's line to the run record the state file's `run:` row names — `node
   ${CLAUDE_PLUGIN_ROOT}/scripts/run-record.mjs append --run <that id>
   --kind session --sessionId "$CLAUDE_CODE_SESSION_ID" --stage <the state file's stage:>` — one
   append per real session, never a merge or update of a prior line.
2a. Validate the state file against on-disk reality before trusting it — `node
   ${CLAUDE_PLUGIN_ROOT}/scripts/resume-check.mjs --state <the chosen state file>`. A non-zero exit
   means `state.md` is stale or its format can't be settled (a recorded spec/plan/checklist artifact is gone, the recorded branch no
   longer exists — a leftover from a completed or abandoned cycle — or the stage is not a real enum
   value), or the cycle's branch already landed, or it belongs to another checkout (those two are gates, per
   `${CLAUDE_PLUGIN_ROOT}/references/resume.md` § When git disagrees with the state file): surface the
   specific finding and ask the user how to proceed rather than continuing on the stale record. On success it
   also prints the stage's `entry:` and `note:` lines; when the `note:` names a human-required step, re-walk
   that step on resume rather than assuming a stale `state.md` already cleared it.
   On its last line, `handoff: pending`, ask the not-ready question `${CLAUDE_PLUGIN_ROOT}/references/resume.md`
   § The state file holds — its recovery gate after an `uncontrolled:` line — unless it printed `stopped:`.
   A `format-question:` or `format-report:` line → `${CLAUDE_PLUGIN_ROOT}/references/resume.md` § The format row.
2b. Resolve knobs per the knob channel
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/config.md knob-channel`
   prints — only now, once the ownership check and `resume-check` have passed:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/resolve-knobs.mjs" \
  --profile '${user_config.profile}' \
  --gitPolicy '${user_config.gitPolicy}' \
  --docTrackingPolicy '${user_config.docTrackingPolicy}' \
  --reviewDepth '${user_config.reviewDepth}' \
  --onDeviceGate '${user_config.onDeviceGate}' \
  --implementerModel '${user_config.implementerModel}' \
  --taskReviewerModel '${user_config.taskReviewerModel}' \
  --branchReviewModel '${user_config.branchReviewModel}' \
  --walkthroughModel '${user_config.walkthroughModel}' \
  --planningStrategy '${user_config.planningStrategy}' \
  --planningBudgetUSD '${user_config.planningBudgetUSD}' \
  --learnStalenessSessions '${user_config.learnStalenessSessions}' \
  --learnStalenessDays '${user_config.learnStalenessDays}' \
  --learnSessionCap '${user_config.learnSessionCap}' \
  --handoffNotification '${user_config.handoffNotification}' \
  --executionMode '${user_config.executionMode}' \
  --driveWatch '${user_config.driveWatch}' \
  --drivePlugins '${user_config.drivePlugins}'
```

   When the state file carries a `- knobs:` line, rerun that command with `--compare '<that
   line>'` appended. No output → proceed. Any output (`key: old → new` lines) → show it and ask
   ONE question, the knob-change question, unless a `- knobs-declined:` row skips it: **apply for
   the rest of this cycle**, rewriting `- knobs:` from the fresh line, or **keep this cycle's
   values**, leaving `- knobs:` as it is. The comparison never prints a live knob (§ Knob channel:
   `executionMode`, `driveWatch`, `drivePlugins`), so a keep could not hold it.
   Whatever the comparison printed, update the `knobs-declined:`/`knobs-changed:` rows and record
   an apply as `${CLAUDE_PLUGIN_ROOT}/references/resume.md` § The state file specifies. A state
   file with no `- knobs:` line gets one written from the fresh line without asking. Then the
   drift notice, per § Knob channel.
3. Read only what this stage's resume needs: the state file always and, beyond it —
   - `planning` with a plan awaiting approval: the plan;
   - `brainstorm`, or `planning` with a spec under approval: the spec;
   - `on-device`: the checklist;
   - any other stage: nothing further.

   Each is on `references/delegation.md`'s exempt list, which is why it is read directly. The
   entered stage's playbook still reads whatever its own steps require.
4. Settle the branch and derive position from git evidence per
   `${CLAUDE_PLUGIN_ROOT}/references/resume.md` — falling back to `${CLAUDE_PLUGIN_ROOT}/references/branch.md`
   only when no topic branch was ever recorded. **The mismatch rule that file defers to is this command's
   own:** when the current branch differs from the recorded one, tell the user and ask before switching;
   never switch branches silently. A branch another worktree holds is that section's gate, never a switch.

## Execution resume

At `stage: execution` one script does steps 2–4 and § Resume's depth check. Run step 2b's
resolver command first, unchanged (it reads no state file), then
`node "${CLAUDE_PLUGIN_ROOT}/scripts/wave-setup.mjs" --state <the chosen state file> --knobs '<the knobs: line it printed>'`.
It runs the ownership check, `resume-check`, the knob comparison, the branch check and the depth
probe, and prints one JSON object. Under `action: "drive"` the drive step decides and nothing is
walked from it. Every gate stays this command's, answered first; it reads their inputs there:

- `action: "stop"` → report `stopDetail` and stop; `foreign-state`, `resume-check` and `cycle-format` go to the
  user as steps 2 and 2a say.
- `formatQuestion` or `formatReport` → step 2a's format lines, first; an answer re-runs this script with `--format-answer`.
- Otherwise append this session's row as its own Bash call, never folded into another command —
  the hooks module joins a session to its run only on a main-loop call carrying `--kind session`:
  `node ${CLAUDE_PLUGIN_ROOT}/scripts/run-record.mjs append --run <state.run> --kind session --sessionId "$CLAUDE_CODE_SESSION_ID" --stage execution`.
- `knobDrift` lines with `state.knobsDeclined` false → step 2b's knob-change question;
  `state.knobsLine` null → write `- knobs:` from the fresh line, as step 2b says.
- `branch.verdict` `switch-needed`, `integration` or `elsewhere` → step 4's rules.
- `depth.reset.action` `reset` or `reset-at-boundary` → § Resume's depth rule; `unknown` → proceed.
- `pendingDecision`, unless `drive.gate` has it → that task's `exhausted-unresolved` loop is the user's decision.
- `handoff.ask` → step 2a's not-ready question, or its recovery gate when `handoff.uncontrolled` is set, before acting on `drive.action`.
- `state.stopped` → a recorded stop, announced below; at `manual` or `none` § Resume closes it, and the start path otherwise.

`drive.action` then decides, per `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/drive.md drive-actions`.
Only `action: "resume"` is walked: announce the position from `tasks` (each task's `position` and
`next`) and continue through `entryLines` as § Resume says, past its depth check; the entered
playbook takes the wave's positions and every uncommitted task's brief inputs from this object.

## Announce the derived position

Before doing anything else, tell the user where the cycle stands, from file evidence
only: the recorded `request:` (so a wrong-project state is spotted instantly), current
stage and branch, artifact paths, and — during execution — per-task status from the
ledger (committed / in review / not yet dispatched) plus the concrete next action. If
the user's recollection contradicts the files, follow the files and say so.
A `stopped:` line, or `state.stopped`, is a deliberate stop: say `stopped at <stamp> in <stage>: <position>`,
then name each process left running and each uncommitted path it lists, which stay on disk.

## Resume

**Depth check first.** Before resuming any stage, run

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/depth-probe.mjs"
```

If its `reset:` answer is `reset` or `reset-at-boundary`, say so and STOP: report the depth,
the rule and its figures, and tell the user this session is already too deep to resume into —
`/clear` first, then `/devcycle:continue` again. Resuming anyway is the user's explicit call, not yours.
If the probe exits non-zero or answers `unknown`, say the depth could not be measured, name its
one-line reason, and proceed — an unmeasurable depth is not a deep one.

If `resume-check.mjs` printed `closed:`, the cycle is done — say so and stop, marking nothing.
Otherwise **mark the stage in progress** before any work (no-op when driven):
`node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff-mark.mjs" --state <the chosen state file> --pending`.
When a stop is recorded, close it next: `node "${CLAUDE_PLUGIN_ROOT}/scripts/stop-cycle.mjs" resume --state <the chosen state file>`.

Continue at the recorded stage by following the `entry:` and `note:` lines `resume-check.mjs`
printed. If it printed `no entry line`, report its reason, then read
`${CLAUDE_PLUGIN_ROOT}/references/resume.md` § Resuming at the recorded stage, which names the
file that owns the dispatch.

From there the pipeline behaves as under `/devcycle:cycle`: state-file updates, and at
every stage boundary read `${CLAUDE_PLUGIN_ROOT}/references/handoff.md` and emit its block.

Report per `${CLAUDE_PLUGIN_ROOT}/references/output.md`.
