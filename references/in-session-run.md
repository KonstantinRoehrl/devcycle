# In-session run

How the execution stage runs under a `walk=session` drive row (`drive.walk: "session"`), in place of
`playbooks/executing-waves.md` § Per-task cycle. This session does every task itself: it dispatches no subagent,
neither an implementer nor a task reviewer. That playbook's pre-flight, base proof included, stands. Waves are no
boundary here.

An Other answer to any question here appends `user-correction-at-gate` (`references/ledger.md` owns the
condition).

Before the first ledger line you write by hand, read its shape:
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/ledger.md the-event-line`.

Before the first task, one lessons lookup over every planned file, and one read of the evidence classes:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/dream.mjs" --match --stage execution --files "<every **Files:** path of the plan, comma-separated>"
node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/evidence.md the-three-evidence-classes
```

## Each task

Take one task at a time, in `dispatchable` order; once that list is used up, the tasks whose dependencies are
now committed follow (`playbooks/executing-waves.md` § Wave formation). A task whose `position` is
`user-decision` has a decision to carry out: read that ledger line first. One whose `next` is `needs-user` goes
to the user as step 4 says.

1. **Before.** Read the task's block, with the plan's `## Global Constraints` and the quality constraints it
   names. `<cmd>` is a `convention` task's command from its `**Evidence:**` line, else its `testCmd`. Run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/capture-evidence.mjs" --task <n> --phase before --cmd "<cmd>"` on the
   untouched code; on `red-green`, with the failing test written and the code that passes it not yet. A resumed
   task keeps a finished before: rerun over edits already in the tree, it proves nothing.
2. **Change** only the task's `**Files:**`. Uncommitted edits already there are an earlier try's: keep them.
3. **After.** The same call with `--phase after`. Red or green, go on to step 4: `task-commit.mjs` is what
   counts a red try, so after a red capture make step 4's call before changing anything more.
4. **Commit**, at the Bash tool's maximum timeout:
   `node "${CLAUDE_PLUGIN_ROOT}/src/execute/task-commit.mjs" --run <id> --task <n> --plan <plan> --test-cmd "<cmd>" --subject "<subject>"`,
   with `--trailers` as `references/commit-convention.md` § The task commit has it. It proves the commit with
   `<cmd>` alone, since the plan's gate runs once at the end. Then, by `action`:
   - `committed`, `already-committed`, `recorded`: the next task.
   - `own-tests-red`: fix, or with `reason: no test ran` make `<cmd>` run the task's test; take the after capture
     again and make the same call, whatever the capture shows.
   - `evidence-missing`: write the capture its `reason` names, make the same call.
   - `needs-user`: the user decides (AskUserQuestion). Once answered, append
     `task=<n> event=user-decision outcome=<answer> ref=none` to the ledger yourself. No script writes it. Until it is on the ledger
     `task-commit.mjs` commits nothing for the task, and only that line resets the count of red tries.
   - anything else, exit 2 or 3 included: as
     `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/per-task-cycle.md commit-answers` prints.
5. **Depth.** Read `depthReset` after every `task-commit.mjs`. On `reset` or `reset-at-boundary`, whatever its
   rule, or two `unknown` in a row, start no further task and end the session with the boundary call's
   `--next execution --mid-wave <k>/<n>`, `<k>` the committed tasks of `<n>`: a fresh session continues with the
   next one.

## With every task committed

Once each, in this order:

1. The on-device checklist, once for the whole run (`playbooks/executing-waves.md` § UI and on-device outcomes).
2. The exit check and report, with `run_in_background` and `timeout: 7200000`:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/fast-path.mjs" review --lens-review --class convention`, adding
   `--on-device "<items>"` for checklist items and `--deviations "<departures from the plan>"` for any. It runs
   the plan's gate and each touched package's tests on HEAD; wait for its answer. Then:
   - Exit 1 says why on stderr. A red, a package that ran no test included, goes back to the task that caused it: fix it in that task's files and take
     its after capture again. `task-commit.mjs` commits nothing for a committed task, so commit the fix yourself,
     as its own commit:
     - Check `git rev-parse --abbrev-ref HEAD` against the recorded `branch:` line.
     - Commit under the `Commit-convention:` line, scoped as `references/commit-convention.md` § Scoping the
       commit says, keeping the task's trailer: `--trailer "Devcycle-Task: <run-id>/<n>"`, after any others it
       carries.
     - Append `task=<n> event=committed outcome=exit fix <r> ref=<sha>` to the ledger (`<r>`: the red run's
       round, counted below). Then run `review` again.
   - Exit 3 prints an `ask:` line: every red check failed on the base too (a package that ran no test on either
     counts), where only exit statuses are compared, so the branch may have added failures to them. The user decides (AskUserQuestion), with the captures the
     line names to compare, whether to close over them or fix them first; a fix goes the way of an exit 1 red. Append the answer as
     `task=exit event=user-decision outcome=<answer> ref=none` before acting on it.

   This loop runs at most 3 `review` runs; one round is one run whose checks come back red, not a refusal
   that ran none. After each, append `task=exit event=gate outcome=round <r> red at <sha> ref=<capture>` to the
   ledger: those lines are the count a session resuming after a clear reads. Write the loop's status, in the shape
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/loops.md where-the-status-lives` prints, to
   `.devcycle/findings/exit-check-status.md`: `resolved` on a green run, `exhausted-with-residue` when the user
   closes over reds the base has too, `exhausted-unresolved` on the third red. A red of the branch's own is never
   closed over. From then on run `review` only on the user's answer (AskUserQuestion), appended first as
   `task=exit event=user-decision outcome=<answer> ref=none`.
3. After a green `review`,
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/fast-path.mjs" close --status resolved --rounds 1 --lens-review`. After
   an exit 3 the user chose to close over, `<reds>` the number of checks its `ask:` line names:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/fast-path.mjs" close --status exhausted-with-residue --residue <reds> --carried-to branch-review --rounds 1 --lens-review`.
4. The boundary call its `next:` line prints, with any `--carry-over` it holds, completed as
   `playbooks/executing-waves.md` § Wave boundaries and handoff says. The call refuses a move to branch review
   until `close` has answered for the exit check of `HEAD`.
