# Executing Waves

## Engine

The dispatch scripts route every implementer and task reviewer, the `subagentModel` setting included. Every agent
this playbook dispatches reports per `references/output.md`. Read, in one Bash call:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/delegation.md read-discipline
node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/delegation.md one-bash-call-per-response
```

Unless wave setup prints `drive.walk: "session"`, read as well what the coordinator does itself and what it
delegates, when the session resets, and what a dispatch hands back:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/delegation.md coordinator-duties
node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/delegation.md the-stage-budget
node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/delegation.md return-envelopes
```

Read this stage's lessons: `node "${CLAUDE_PLUGIN_ROOT}/scripts/dream.mjs" --lessons execution`. No store, no output.

## Pre-flight, before wave 1

1. **Ledger slot.** When `wave-setup.mjs` reported `ledgerSlot: "stale"`, run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger-slot.mjs" --state .devcycle/state.md --reset` before
   the ledger is created: it archives the previous cycle's ledger and per-task files, so no stale
   line, brief or report is read as this cycle's.
2. **Branch discipline.** Read `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/branch.md committing` and follow it before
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

When wave setup prints `drive.walk: "session"` (the `drive:` row carries `walk=session`), read
`${CLAUDE_PLUGIN_ROOT}/references/in-session-run.md` and follow it in place of § Per-task cycle: the session
implements every task itself and dispatches no subagent.

## Per-task cycle

A run that dispatches agents reads `${CLAUDE_PLUGIN_ROOT}/references/per-task-cycle.md` and follows it: steps 1
to 7 of a task, the answers a commit gives, the wait on dispatches and the safety valve. A one-session run does not.

## Ledger

Progress is written to `.devcycle/ledger.md`; the task scripts append every per-task line. After any compaction or
resume, trust the ledger and `git log` over conversation memory. Create it in pre-flight,
with the preamble `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/ledger.md the-preamble`
prints (its `Run:` line is the state file's `run:` id; pre-flight steps 2–3 supply its `Branch:` and
`Commit-convention:` lines). Before a line you append yourself, a `user-decision` no hook wrote above all, read
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/ledger.md the-event-line`.

## UI and on-device outcomes

Never claim a rendered or on-device outcome from a script, test, or report. **Trigger: the moment a
task produces rendered changes**, rendered as
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/checklist.md applicability` defines it — generate or update the on-device checklist in that same wave, never
deferred to the end of the wave or the branch. That trigger is this playbook's own; everything else about
a checklist — its path and state-file record, its header lines, its item shape and tiers, the dimensions
it covers, and the `(auto)` boundary that decides what may ever be checked off without a human — is
`${CLAUDE_PLUGIN_ROOT}/references/checklist.md`: once something rendered, read it and follow it. The later walkthrough of that
checklist is `playbooks/verifying-on-device.md`'s stage, on the same file.

An in-session run (§ In-session run) is the exception to the timing: it generates the checklist once at the end
of the run, from the whole branch's rendered changes, so a resumed session covers tasks committed before a clear.

## Wave boundaries and handoff

At every wave boundary and at stage end, run the boundary call
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md at-a-boundary && node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md await-the-context-action-never-run-past-a-recommended-compact-or-clear`
print: read them and follow them, including the context action and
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
