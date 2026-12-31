# Resuming a run (`/devcycle:continue`)

How any stage re-enters itself after an interruption. Skills name this file; none of
them restate it.

Every ask this file names sits on the run record a resume already carries: an Other answer at one
appends `user-correction-at-gate` to that run, whose rule `references/ledger.md` owns.

## The state file

A cycle's file lives at `<repo root>/.devcycle/state.md`, where repo root is
`git rev-parse --show-toplevel` of the working directory: never adopt one found in a
parent directory or another project's checkout. `commands/continue.md` enumerates every
`.devcycle/state.md` under this repo root, since a nested checkout or subproject may hold
one of its own. It resumes the caller's checkout's one open cycle directly and asks only between several;
other checkouts' cycles appear only when the caller's has none, or with `--all`.
`/devcycle:cycle` writes it first and every stage rewrites it at every transition, in this shape:

```markdown
# devcycle state
- format: 3
- stage: <the stage to RESUME at; the enum lives in commands/cycle.md>
- root: <absolute repo toplevel this cycle belongs to>
- branch: <git branch> (cut from <base> at <sha>)
- request: <one line: what this cycle is building/fixing>
- kind: <feature|bug|refactor|audit|docs|chore>
- size: <trivial|routine|none — triage's confirmed short path>
- scope: <path or none>
- audit: <path or none>
- diagnosis: <path or none>
- spec: <path or none> [(spec review: clean|findings|ticket) — only once brainstorm's review ran; `ticket` — the spec is a ticket copy (`references/brainstorm-ticket.md`)] [(spec approved <sha8>) — written on the user's approval (`references/brainstorm-notes.md`); trusted only while the spec's sha256 still starts with `<sha8>`, which `scripts/resume-check.mjs` reports as `spec: approved` or `spec: approval stale`; a delegated cycle also writes `(spec approved <sha8> by agent)`, for the agent's approval (`references/delegated-approval.md`)]
- plan: <path or none>
- plan-counts: planned=<n> waves=<n>
- ledger: .devcycle/ledger.md
- checklist: <path or none>
- run: <run id from scripts/run-record.mjs, or none>
- configured: <no | defaults | date [+ KEY=VALUE list]>
- knobs: <the resolver's knobs: line, verbatim after "knobs: ">
- updated: <ISO-8601 UTC>
```

`stage:` names the stage the NEXT session resumes at, never the one just completed.
`run:` is the run record's id, minted once per cycle and carried across `/clear` so a resumed
cycle appends to the same record. `knobs:` is the persisted copy of the resolved knob values —
`references/config.md` § Reading a knob in a stage owns who reads it. Only `/devcycle:cycle`,
`/devcycle:continue`'s knob-change question, and `/devcycle:continue` on a state file with no
`knobs:` line yet write it; every other stage rewrite carries it forward unchanged, like `kind:`,
`size:` and `plan-counts:`. `configured:` is carried forward the same way; § The state file's
`configured:` line owns its forms.
Eight optional rows sit outside the template. Only `/devcycle:continue`'s knob comparison and the
knob-change question it gates write or drop the two `knobs-` rows, only `/devcycle:continue` at
execution start writes or rewrites `drive:`, only `scripts/handoff-mark.mjs` writes `handoff:`,
only `scripts/stop-cycle.mjs` writes or drops `stopped:`, only the merged gate writes `merged-ack:`,
only `/devcycle:cycle` and a withdrawal write `delegated:`, and only `spec-claims.mjs approve-plan`
writes `plan-approved:`; every other rewrite carries all eight forward, and `/devcycle:cycle`'s
`stage: done` reuse resets them with the rest.
§ The optional rows describes each one, and § The not-ready question holds what a pending handoff asks.

`updated:` is `node "${CLAUDE_PLUGIN_ROOT}/scripts/stamp.mjs" now` taken when the field is written, never a narrated or estimated time.
`kind:` records the confirmed triage request kind and `plan-counts:` the plan's Dispatch-Map
totals, both read by the `hooks/workload-sensor.mjs` commit-sensor so a cycle's workload is
captured progressively; both are carried forward on rewrite like the other lines.
`branch:` carries a `(cut from <base> at <sha>)` annotation that `hooks/workload-sensor.mjs` parses;
`references/branch.md` § Committing owns what it measures from it. A bare branch line does not blind
the sensor, but keep writing the annotation: a branch cut from another topic branch is measured from
its parent only because the annotation names it.

**The ownership check, run before trusting anything else in the file.** `root:` and
`request:` pin it to one project and one goal, so every reader asks whether the file belongs to the checkout it sits in: verify `root:` against `git rev-parse --show-toplevel`
of the state file's OWN directory, not the caller's cwd — worktrees and nested checkouts
have a toplevel of their own. A differing `root:` means the file was copied from another
checkout or leaked from another project: never resume it and never silently reset it —
report what its `root:` and `request:` say versus where you are,
and let the user choose between adopting it (the repo genuinely moved: rewrite `root:`,
keep everything else) and leaving it alone. The adopt-or-leave answer is the user's to
give. A file with no `root:` line predates this format and is not foreign: adopt it by writing
`root:` and `request:` at the next rewrite. A file whose checkout is not the caller's, or whose
branch is checked out in another worktree, is the next question, answered in § When git
disagrees with the state file.

## The optional rows

- `- knobs-declined: <a fresh knobs: line's values>` — global values the user chose not to apply.
  **Keep this cycle's values** writes it, replacing any earlier row. While a comparison's fresh
  line still equals the row (a retired value in the row read as its fallback), the question is
  skipped and this cycle's values are kept. **Apply** drops it, and so does a comparison that
  prints nothing — the global values match the cycle's own `knobs:` line again, though they now
  differ from the row — so a later change asks afresh.
- `- knobs-changed: <stamp> <the compare lines joined by "; ">` — the first **apply** made before
  this cycle's ledger exists, so the run record's minted knobs are known superseded from that
  stamp; a second such apply leaves that row alone. This cycle's ledger exists once
  `.devcycle/ledger.md`'s `Plan:` header names the state file's `plan:` path and its `Run:` header,
  when it has one, the state file's `run:` id (a ledger without `Run:` predates it and is judged by
  `Plan:` alone). A ledger file whose header names another plan or run is a previous cycle's slot,
  which `scripts/ledger-slot.mjs` archives before execution writes a new one, and a `plan: none` cycle (fast path)
  never has one: neither is appended to. Once it exists, an apply instead appends a
  `task=config event=user-decision` line in the shape
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/ledger.md the-event-line`
  prints, outcome `knobs changed mid-cycle: <the compare lines joined by "; ">`, ref
  `.devcycle/state.md`.
- `- drive: …` — how this cycle's waves run, unattended or walked in an interactive session.
  `references/drive.md` owns its two forms and who writes them (`docs/decisions/README.md`,
  2026-10-13 — Unattended execution).
- `- stopped: <stamp> <record path>` — `/devcycle:stop` stopped this cycle on purpose; the row names
  its record, `.devcycle/stop.json`. `finalize` writes it. `/devcycle:continue` closes it as work
  resumes, after every gate that can end the session, so **Leave it stopped** and a depth stop keep
  it: `resume` drops the row and moves the record to `.devcycle/stop-history/`. The record is a
  pointer and a report, never an authority: position is still derived as this file says. It is a
  row, not a third `handoff:` value, because `parseHandoff` reads an unknown value as `ready`.
- `- delegated: triage, brainstorm — "<words>"` or `- delegated: withdrawn <stamp>` — the request
  handed triage and brainstorm to the agent for this cycle, or the user took that back
  (`references/delegated-approval.md`). Any other value delegates nothing and still bars the short path.
- `- plan-approved: <sha8>` — the user's approval of the plan, without which execution does not start
  (`references/plan-approval.md`).
- `- merged-ack: <tip sha>` — the user chose "resume anyway" on a branch that had already landed;
  `resume-check` stays silent while the branch tip equals it.
- `- handoff: pending <stamp>` or `- handoff: ready <stamp>` — whether it is safe to clear.
  `pending`: a session is working this stage and has not reached its boundary. `/devcycle:cycle`
  writes it after its first state write, `/devcycle:continue` once its gates pass, and a session
  that goes on past a boundary without a clear (`references/handoff.md` § Await the context action).
  `ready`: the last boundary completed (`references/handoff.md`), `--detach` handed the work in
  flight to the driver, the watcher found the run stopped for a person (both
  `references/drive.md`), or `/devcycle:stop` finalized. No row reads as ready, and a driven session never writes one.

## The not-ready question

When `scripts/resume-check.mjs` prints `handoff: pending`, or `scripts/wave-setup.mjs` reports
`handoff.ask`, `/devcycle:continue` asks the not-ready question, ONE AskUserQuestion: "The
previous session's <stage> never reached its handoff — dispatched work may still be running, or
that session ended mid-stage." — **Resume anyway** · **Stop**. **Stop** ends the session with
nothing written. It is never asked in drive mode, beside a running driver, over a `stopped:` row, or
where a recorded driver end or stop asks its own question: `wave-setup.mjs` leaves `handoff.ask` false for each.

**The recovery gate.** When `resume-check.mjs` also prints `uncontrolled: <stage> since <stamp> (<label>)`,
or `wave-setup.mjs` sets `handoff.uncontrolled`, that session ended uncontrolled, and the gate replaces
the not-ready question. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/recovery-inventory.mjs" --state <the chosen state file>`
and ask ONE AskUserQuestion: "The previous session's <stage> ended uncontrolled (<label>) at <since>.
Recovered from disk:" and the inventory's `summary` lines, one per line — **Recover and resume** ·
**Stop**. **Stop** ends the session with nothing written. **Recover and resume** runs each `re-verify`
item's `check`, counts a passing one as done and a failing one, or a `re-verify` item with no
`check`, as redo, then enters the stage
playbook, which still resumes from its own owner: the inventory only renders that owner's verdicts.
It is never asked in drive mode, where a session never writes `handoff: pending`. An Other answer
is journaled as this file's opening says.

## The format row

`- format: <n>` says which on-disk format wrote this cycle's files. One number covers the state file
and the ledger, and `scripts/cycle-format.mjs` holds the current number and the ordered migrations
(`CONTRIBUTING.md` owns when it rises). Every rewrite carries the row forward like `kind:`, and
`/devcycle:cycle` writes it from the template above. No row means format 0, which is every cycle from
before the row existed, including ledgers with no readable `Plan:` header.

`scripts/resume-check.mjs` and `scripts/wave-setup.mjs` settle it, after the ownership and stale
checks, so a foreign or leftover file is never touched:

| Files against plugin | What happens |
| --- | --- |
| Same | Nothing, and nothing is printed. |
| Older | Migrated, then the resume carries on. Originals go to `.devcycle/format-backup-<from>*`. |
| Newer | Stop: the message names `claude plugin update devcycle@devcycle` and the restart it needs. |
| Row is not a number | Stop: the message quotes the row and says how to correct it. |
| Another session migrating | Stop: wait for it, then run `/devcycle:continue` again. |

A migration prints only what really changed: `resume-check.mjs` as `format-report:` lines,
`wave-setup.mjs` as `formatReport`; relay them once. Gaining the row alone prints nothing. A
`stage: done` file is not migrated, since `/devcycle:cycle` resets it on reuse.

**The headerless-ledger question.** A ledger with event lines and no `Plan:` header can't prove it
belongs to this cycle, so the settle changes nothing and returns one question, as a
`format-question:` line or as `formatQuestion`: ONE AskUserQuestion with that text — **Yes, it's this
cycle's** · **No, it's an earlier cycle's**. Re-run the same script with `--format-answer yes` or
`--format-answer no`. Yes writes the header and keeps the progress. No leaves the ledger alone, and
the existing path archives it as a previous cycle's.

Only the session a live driver started migrates beside it: its token proves it, and the driver never
writes `state.md`. An interactive resume attaches and says why nothing migrated; after a plugin update
the driver's next session stops on the version check and the next `/devcycle:continue` migrates.
`/devcycle:stop` never migrates and never refuses over the format.

## The state file's `configured:` line

One line records the first-run configuration offer, one form per outcome:

- `no` — the offer was never made.
- `defaults` — the offer ran and stored nothing.
- `<date>` plus a KEY=VALUE list — the offer ran and wrote those; the drift notice has not run yet.
- `<date>` alone — the drift notice in `references/config.md` § The drift notice ran against the list
  and retired it.

A trailing `· profile-asked` marker is legacy — accepted on read, kept through the drift notice's
rewrite, never newly written — and changes nothing a reader does. The line records the offer and is
never a source of knob values; its only other reader is that drift notice.

## Settle the branch first, before reading anything else

On re-entry, settle the branch before any edit, any git-evidence check, and any
dispatch — keyed off the `branch:` line RECORDED in `.devcycle/state.md`, not off
whatever the checkout currently happens to be on (parallel sessions share the
checkout and may have switched it back to the integration branch):

- If the state file records a topic branch, resume means getting the checkout onto
  that branch — `commands/continue.md`'s recorded-vs-current mismatch rule asks the user
  before switching; never switch silently. Never create a fresh topic branch when one is
  recorded: it is where any committed work lives.
- A recorded topic branch that another worktree holds is never switched to here: that is the
  `elsewhere` gate (§ When git disagrees with the state file), which moves the cycle there.
- Only if the recorded branch is still the default or an integration branch does
  branch discipline (`references/branch.md`) apply — the run may have stopped before the
  topic branch was created. Create it and record it on the `branch:` line.

## When git disagrees with the state file

Three disagreements stop a resume and hand the user a choice. No check closes a cycle, moves a file,
rewrites `root:` or switches a branch by itself.

- **Discovery labels.** A `checkout:` line under a candidate names the worktree that file belongs
  to, shown only when the caller's checkout has no open cycle or with `--all`.
  `last event: none for this cycle` means the ledger beside it holds a previous cycle's rows.
- **`merged`.** `resume-check` names the branch, its base and the signal. Ask one question with
  three answers:
  - **Close the cycle:** do only `playbooks/finishing-the-cycle.md` § Archive
    this cycle's audit trail and § Clean up this cycle's ephemeral artifacts, then write
    `stage: done`. Push, PR, the deliverable check, the redaction screen and the workload refresh
    are skipped, because the work already landed.
  - **Resume anyway:** write `- merged-ack: <tip sha>`.
  - **Leave it:** stop.
- **`elsewhere`.** `branch-held` names the worktree that holds the branch. `other-checkout` names
  the state file's checkout and whether the caller's checkout holds the branch. The answers:
  - **Move the cycle into the worktree that holds the branch.** Offered only when one holds it.
    The cycle's state is copied into that worktree and the source `state.md` removed; the old
    checkout keeps its ledger and per-task files (`docs/README.md`'s `move-cycle.mjs` row lists
    what is copied). Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/move-cycle.mjs" --state <state path> --to <worktree path>`
    once without `--confirm` and show its list. Run it with `--confirm` only after the user
    confirms that list. A refusal is reported as it prints.
  - **Resume in the state file's checkout.** Free the branch first, then run `/devcycle:continue`
    there; continue never `cd`s and never checks out a branch another worktree holds.
  - **Leave it:** stop.

  For `other-checkout` with no worktree holding the branch, offer only "resume in that checkout
  (`cd <path>`)" and "leave it".
- **Driven runs.** `merged` stops `resume-check`, `branch-held` stops `branch` and
  `other-checkout` stops `foreign-state`.

## Then derive position from git evidence

Once the checkout is on the recorded branch, re-derive position from git evidence on
it, not from conversation memory:

| git evidence | resume action |
| --- | --- |
| change absent, or present but uncommitted | (re)implement |
| change committed | dispatch the task reviewer |

A task the ledger records as `committed outcome=no commit (untracked output)` is done: git never
shows its change.

A stage may add evidence rows for states this table
does not name; it may never weaken the two rows above.

## Resuming at the recorded stage

`references/stages.json` owns which entry each stage resumes through — a playbook path or an
upstream skill — and its re-entry `note:`. `scripts/stage-entry.mjs <stage>` prints both, as do
`scripts/resume-check.mjs` on success and `scripts/find-state-files.mjs` per listed state file.
`commands/cycle.md` walks the stages in order and states each one's conditions.

At `stage: planning`, `node "${CLAUDE_PLUGIN_ROOT}/scripts/plan-resume.mjs" --state .devcycle/state.md`
prints the planning position, and the resume drafts from its `missing` and `nextGroup` and continues at its `next`.

`done` has no entry: a closed cycle resumes at nothing, and `/devcycle:cycle` reuses its state file
rather than resuming it.

On resume the stage keeps the `startedAt` it was entered with; `references/handoff.md` owns how it
is recorded and why.

## Execution resume

At `stage: execution` one script does steps 2–4 of `commands/continue.md` § Re-derive position
from files and the depth check of its § Resume; every step and § Resume named below is that command's.
Run step 2b's resolver command first, unchanged (it reads no state file), then
`node "${CLAUDE_PLUGIN_ROOT}/scripts/wave-setup.mjs" --state <the chosen state file> --knobs '<the knobs: line it printed>'`.
It runs the ownership check, `resume-check`, the knob comparison, the branch check and the depth
probe, and prints one JSON object. Under `action: "drive"` the drive step decides and nothing is
walked from it. Every gate stays that command's, answered first; it reads their inputs there.
Before answering one whose rule is § The optional rows or § The not-ready question of this file, print
that section with `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/resume.md the-not-ready-question`
or `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/resume.md the-optional-rows`.

- `action: "stop"` → report `stopDetail` and stop; `foreign-state`, `resume-check` and `cycle-format` go to the
  user as steps 2 and 2a say.
  A `stopDetail` that starts `approval needed:` is not a dead end: read
  `${CLAUDE_PLUGIN_ROOT}/references/plan-approval.md` § A refused start and follow it.
- `formatQuestion` or `formatReport` → step 2a's format lines, first; an answer re-runs this script with `--format-answer`.
- Otherwise append this session's row as its own Bash call, never folded into another command —
  the hooks module joins a session to its run only on a main-loop call carrying `--kind session`:
  `node ${CLAUDE_PLUGIN_ROOT}/scripts/run-record.mjs append --run <state.run> --kind session --sessionId "$CLAUDE_CODE_SESSION_ID" --stage execution`.
- `knobDrift` lines with `state.knobsDeclined` false → step 2b's knob-change question;
  `state.knobsLine` null → write `- knobs:` from the fresh line, as step 2b says.
- `branch.verdict` `switch-needed`, `integration` or `elsewhere` → step 4's rules; `elsewhere`'s gate and its
  choices are `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/resume.md when-git-disagrees-with-the-state-file`.
- `depth.reset.action` `reset` or `reset-at-boundary` → § Resume's depth rule; `unknown` → proceed.
- `pendingDecision`, unless `drive.gate` has it → that task's `exhausted-unresolved` loop is the user's decision.
- `handoff.ask` → step 2a's not-ready question, or its recovery gate when `handoff.uncontrolled` is set, before acting on `drive.action`.
- `state.stopped` → a recorded stop, announced per § Announce the derived position; at `manual` or `none` § Resume closes it, and the start path otherwise.

`drive.action` then decides, per `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/drive.md drive-actions`.
Only `action: "resume"` is walked: announce the position from `tasks` (each task's `position` and
`next`) and continue through `entryLines` as § Resume says, past its depth check; the entered
playbook takes the wave's positions and every uncommitted task's brief inputs from this object.

## Resuming a wave's per-task position

`playbooks/executing-waves.md` re-enters by reading
`.devcycle/state.md`, the plan's Dispatch Map, and the ledger, then resuming each task
from its last ledger event, most specific row winning.

| ledger last event for a task | resume action |
| --- | --- |
| `dispatched` | re-attempt the saved brief (the run may have died) |
| `report-received` | dispatch the reviewer (it produces the diff itself) |
| `report-received outcome=rejected (missing report file)` or `outcome=rejected (intake bounce)` | re-dispatch the implementer — after a bounce, with the lint findings its `ref=` names |
| `report-received outcome=blocked` | the implementer reported `status: blocked`: a user decision is pending (drive mode: stop `needs-user`) |
| `review-round` (no verdict after it) | the reviewer's run may have died: re-attempt it for that round |
| `dispatch-ended outcome=without output (implementer)` or `(reviewer)` | the dispatch ended without its report or findings file: re-attempt that role — a reviewer at the same round — within the cap below |
| `review-verdict outcome=accepted` | run the green gate, commit |
| `review-verdict outcome=rejected (blocking <n>)` or `rejected (green gate: …)` | re-dispatch the implementer with the findings or gate evidence; the next review is the next round |
| `review-verdict outcome=rejected (missing findings file)` or `rejected (unparseable findings file: …)` | re-dispatch the **reviewer** for that round, not the implementer |
| `review-verdict outcome=deferred (concurrent sibling edits)` | commit again; the proof no longer defers (a record from before the per-commit proof) |
| `committed` | task done, whatever its outcome — move to the next task |
| `user-decision` | carry out the decision its `outcome=` records (`next: "follow-decision"`) |
| `gate outcome=held (environmental: red on base, exit <s>)` | the gate was red on the task commit and its parent: the accept and any decision stand and no round is spent; the user decides (`references/per-task-cycle.md` § Commit answers), driven a `needs-user` stop |
| `gate outcome=retried (…)` or `narrowed (…)` as the latest line | the proof was green and the `committed` line is missing: call `task-commit.mjs` again |
| `gate outcome=red (own tests: …)` | written under a `walk=session` row: the task's own tests were red and no commit stands, so this session implements it again — the third such line since the user last decided on the task is a pending user decision |

A re-attempt goes through `task-dispatch.mjs --reattempt` (`references/ledger.md` § Task scripts), so
each attempt has its own retry index and routing decision.

Under a `walk=session` row every uncommitted task answers `implement`, or `needs-user` at that third red try, so
a recorded `user-decision` shows only as the task's `position`: read its `outcome=` before implementing.

**Retry caps.** An intake bounce, `rejected (missing report file)` and a findings file with no
verdict — `rejected (missing findings file)` and `rejected (unparseable findings file: …)` sharing
one count — each allow two retries per task: the third such line for the task is a pending user decision
(drive mode: stop `needs-user`), never another dispatch — the task script that writes it returns
`needs-user`. A `dispatch-ended` line has a cap of its own, counted per role by event and never by
outcome prefix: one re-dispatch per role per task, across sessions; the second such line for that
role is a pending user decision (drive mode: stop `needs-user`). `scripts/dispatch-health.mjs` writes
the line and computes the route.

**Cut-offs.** A usage limit or a context cut-off is a normal cause of the `dispatched` and
`review-round` rows, and spends no cap. A re-dispatched implementer keeps any uncommitted edits
already on its file list and reconciles them against its brief, which lists those edits, with the
captures and last message of the attempt that was cut off (`agents/implementer.md`).

**Exhausted-unresolved** has no ledger form. A task whose review round 3 ends rejected gets
`.devcycle/findings/task-<id>-review-status.md` (`references/loops.md` § Where the status lives).
While that file reads `exhausted-unresolved` and no `user-decision` line of that task (`task=drive`
and `task=config` lines never count) naming `task-<id>-review` in `outcome=` follows its latest
round-3-or-later `review-verdict` rejection in this cycle's ledger (a missing or unparseable findings file is none;
with none, the file is an earlier cycle's), the task's position is that pending decision, whatever
its last ledger event: present it to the user (drive mode: stop `needs-user`).

## Review acceptance is never inferable from git

A reviewed commit and an unreviewed one look identical. Acceptance is recorded only
by the stage advancing `stage:` in `.devcycle/state.md`, at which point
`/devcycle:continue` routes onward and never re-enters that stage. So on resume, an
existing commit with no recorded verdict is always treated as committed but not yet
accepted: dispatch the reviewer. A redundant re-review after an interruption is the
safe failure mode; skipping the reviewer because a commit exists is not.
