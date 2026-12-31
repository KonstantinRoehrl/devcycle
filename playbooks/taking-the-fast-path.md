# Taking the Fast Path

The mini-cycle for requests triage has judged trivial or routine and the user has confirmed via the
AskUserQuestion gate (fast path vs. full pipeline), where an Other answer appends `user-correction-at-gate`, the rule `references/ledger.md` owns. This playbook never re-litigates that
verdict — by the time it runs, the size checklist has already passed. Instead of the full
scoping → brainstorm → planning → execution → branch-review → on-device walk it runs a single
in-session pass: implement, commit, one reviewer pass, hand to finish. The ceremony
(subagents, plan file, ledger events) is what gets dropped; every guardrail in the steps below
still binds.

**Announce at start:** "I'm using the taking-the-fast-path playbook to implement this in-session."

Report as `${CLAUDE_PLUGIN_ROOT}/references/output.md` requires.

Read this stage's lessons: `node "${CLAUDE_PLUGIN_ROOT}/scripts/dream.mjs" --lessons fast-path`. No store, no output.

## The mini-cycle

1. **Branch discipline.** Before any edit, run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/branch.md committing`
   and follow it: the fast path never implements on the default or an integration branch. The
   topic branch on the `branch:` line of `.devcycle/state.md` is the durable record of where
   this work lives, and resume (below) keys off it.
2. **Implement in-session.** No subagents, no plan file, no ledger entries — just make the
   change, following `.devcycle/instructions.md` when triage wrote it. It still carries the
   evidence class triage determined at the gate: run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/evidence.md the-three-evidence-classes`
   and produce that class's before/after evidence with
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/capture-evidence.mjs" --task fast --phase <before|after|red> --cmd "<command>"`,
   which writes `.devcycle/evidence/fast-before.txt` and `.devcycle/evidence/fast-after.txt`
   (`red` only where `before` stays green). Before and after run the same command; for a
   `convention` change, the narrowest documented one; where the repo has
   `tests/fixtures/required-gate-checks.json`, one that runs every check it lists.
3. **Escalation valve.** If implementation reveals the change is not trivial after all — the
   blast radius is spreading past what triage saw, or a real design choice has surfaced that
   the request didn't settle — stop, say so, and re-enter the normal pipeline at whichever
   stage the discovery calls for (usually scoping or brainstorm), updating
   `.devcycle/state.md` accordingly. Never push a non-trivial change through the fast path
   just because it is already in flight.
4. **Commit** with a subject in the repo's own convention and an explicit file list, as
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/commit-convention.md deriving-the-convention` and
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/commit-convention.md scoping-the-commit`
   print. Run `git add -N` on any file the change creates before committing, or
   the pathspec matches nothing for it and the commit aborts.
5. **Light review.** With everything committed, write the report:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/fast-path.mjs" review --class <red-green|green-green|convention> [--round <n>]`
   Where they apply, add `--narrowing "<scope> — <reason>"` (a capture command narrowed to one
   test file or name), `--deviations`, `--claims` and `--on-device`, one line each, marking any
   line reference `(verified: <cmd>)` or `(assumption)`. Exit 1 is a
   refusal that names its reason; exit 3 is the risk question of § Routine tier.

   Dispatch exactly ONE `devcycle:task-reviewer` subagent with exactly what `review` printed, on
   the model its `reviewer-model:` line names (`no override`: pass none;
   `references/model-routing.md` owns the rule), at the effort its `reviewer-effort:` line names
   unless `inherit`; it writes its verdict to the `findings:` path.
   With a `prior-findings:` line, tell it to check each finding there is resolved; pass a `test-proof:` line and each `report-note:` line on verbatim. Where no reviewer is dispatched, judge each `report-note:` yourself.
   On reject: fix, re-capture the evidence, commit, run `review` with `--round 2` and dispatch
   again. A later commit that changes behaviour also needs that second round. No red-team: that
   belongs to the full branch-review stage. This one-reviewer floor always holds.

   Cap: 2 rounds. One round is one reviewer dispatch plus its fix.
6. **Full checks, once.** After every finding is settled and every question it raises is
   answered, run the repo's documented list, and at least the touched package's whole test
   command, lint and format check. A red goes back to step 2.
7. **Close.** Run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/fast-path.mjs" close --status <resolved|exhausted-with-residue|exhausted-unresolved> --rounds <n>`
   `resolved` means the last round accepted. No branch review follows here, so whatever any round
   found and no commit fixed is residue: add
   `--residue <count> --carried-to 'finish carry-overs: <each finding, in a few words>'`. With both rounds
   spent and what sent the work back still open, or a behaviour-changing commit no round reviewed, the
   status is `exhausted-with-residue` with those two flags, and `exhausted-unresolved` leaves it to the
   user. Commits after the reviewed head that change no behaviour take `--unreviewed "<why>"`. `close` writes the status file, the `stage` row and
   `stage: finish`, so write none of them yourself. In the block it prints, fill `Lessons read:`.
   - `boundary: continue`: emit the printed lead line and block, then go on to
     `${CLAUDE_PLUGIN_ROOT}/playbooks/finishing-the-cycle.md` in the same turn.
   - `boundary: clear`: follow what
     `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md writing-the-block-yourself && node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md at-a-boundary && node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md await-the-context-action-never-run-past-a-recommended-compact-or-clear`
     print, marking the handoff
     ready with `--completed fast-path` and emitting the printed block. Append no second `stage` row.
   - Exit 3: ask the user to decide the residue, then run `close` again with the settled status.
   - `resolved needs proof that a test ran`: that verdict does not count. Dispatch the reviewer again
     for the same round with the printed reason and the `test-proof:` line, then run `close` again,
     at most twice per round; on a third such refusal ask the user. Never write the `Tests ran:` line.

## Routine tier

Read only when `.devcycle/state.md` carries `- size: routine`; every step above binds, with these differences.

- **Commits** go one per logical slice, each as step 4 says.
- **Risk scan**, before the first commit: `node "${CLAUDE_PLUGIN_ROOT}/scripts/review-risk.mjs" scan --base <the base the branch was cut from> --worktree`. Step 5's `review` scans again and exits 3 with an `ask:` line. A non-empty `signals`, or more than one entry in `packages`, stops the work for one AskUserQuestion: **escalate to the full cycle** (rewrite `.devcycle/state.md` to `stage: brainstorm` and set `- size:` to `none`, so brainstorm's readiness-based choice applies — the triage run-record row keeps `size: routine` as history; the branch and its diff are brainstorm's context) or **stay routine with the full lens review** (that answer counts as the risk answer, so the question is never asked twice). The scan knows only the built-in signals and `.claude/devcycle-risk.json`: an area with no signal (tenant isolation, locked records, synced or offline data) is held by triage's refusal and by the repo declaring its paths and patterns in that file.
- **Review** is step 5's one task reviewer. Under **stay routine with the full lens review**, step 5's `review` and step 7's `close` both take `--lens-review`, and in place of the dispatch run `${CLAUDE_PLUGIN_ROOT}/playbooks/reviewing-code.md` § 3 inline from this stage with `--scope branch --caller cycle --riskAnswer skipped --lensPlan full`: no stage change, no handoff row, no new resume state. A round is then one § 3 run plus its fix. When `review` prints `test-proof:`, step 5's dispatch happens as well.
- **Stage counters**: the closing sentence of § Delegation does not apply (`references/delegation.md` § The short paths says why); this tier's escalation triggers are the risk scan, a second package, and step 3's valve. The counters still delegate exploration.

## State file

Fast-path runs still write `.devcycle/state.md` in the shape `references/resume.md` § The state file owns,
with these fields specifically: `scope:`, `spec:`, `plan:` stay `none`, since the mini-cycle
produces none of them; `request:` carries the intent step 2 is implementing; `ledger:` stays
the standard `.devcycle/ledger.md` line but is unused, there being no wave dispatches to log.

## Resume (`/devcycle:continue`)

On re-entry at `stage: fast-path`, `/devcycle:continue` has already printed
`references/resume.md`'s git-evidence rows, and they bind here. Mapped onto this
playbook: the `(re)implement` row is step 2, the `dispatch the task reviewer` row is step 5,
and acceptance, never inferable from git, is
recorded only by step 7's `close` advancing `stage:` to `finish` — after which `/devcycle:continue`
routes to `playbooks/finishing-the-cycle.md` and never re-enters here.

**Delegation.**
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/delegation.md the-short-paths`
prints this path's exemption from delegate-by-default — working in-session is the point. Its
stage budget still binds —
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/delegation.md the-stage-budget`
prints the counters: reaching them here means triage judged the change trivial and was wrong.
Say so and escalate to the full pipeline rather than pressing on.
