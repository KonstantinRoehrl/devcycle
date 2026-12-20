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

1. **Branch discipline.** Read `${CLAUDE_PLUGIN_ROOT}/references/branch.md` and follow it
   before any edit — the fast path is a committing path like any other, so it never implements
   on the default or an integration branch, whatever the change is. The topic branch recorded
   on the `branch:` line of `.devcycle/state.md` is the durable record of where this work
   lives, and resume (below) keys off it.
2. **Implement in-session.** No subagents, no plan file, no ledger entries — just make the
   change. It still carries the evidence class triage determined at the gate: run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/evidence.md the-three-evidence-classes`,
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/evidence.md file-backed-evidence`
   and
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/evidence.md reviewer-verdicts`
   and produce that class's before/after evidence as they specify, into
   `.devcycle/evidence/fast-before.txt` and `.devcycle/evidence/fast-after.txt` (`fast` is this
   path's task id, so each capture passes `--cmd`). Copy the lines the captures print — the
   `- Evidence:` line once, `<class>` filled in — to `.devcycle/reports/fast.md`: step 5's reviewer
   judges the declared class against the exit statuses and the diff, so it needs the class on disk.
3. **Escalation valve.** If implementation reveals the change is not trivial after all — the
   blast radius is spreading past what triage saw, or a real design choice has surfaced that
   the request didn't settle — stop, say so, and re-enter the normal pipeline at whichever
   stage the discovery calls for (usually scoping or brainstorm), updating
   `.devcycle/state.md` accordingly. Never push a non-trivial change through the fast path
   just because it is already in flight.
4. **Commit** with a Conventional Commit subject, scoped by the rule
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/commit-convention.md scoping-the-commit`
   prints — follow it. Run `git add -N` on any file the change creates before committing, or
   the pathspec matches nothing for it and the commit aborts.
5. **Light review.** Dispatch exactly ONE `devcycle:task-reviewer` subagent, on the model
   `taskReviewerModel` resolves per `${CLAUDE_PLUGIN_ROOT}/references/model-routing.md`, with the
   diff and `.devcycle/reports/fast.md`, which stands in for an implementer report: it names the
   declared class and the two evidence files. On reject: fix, re-capture the evidence, re-dispatch.
   No review panel, no red-team — those belong to the full branch-review
   stage, not here. This one-reviewer floor is never profile-conditional: a `lean` run runs it too.

   Cap: 2 rounds. One round is one reviewer dispatch plus its fix.

   Write the exit status to `.devcycle/findings/fast-path-status.md` in the one-line form
   `${CLAUDE_PLUGIN_ROOT}/references/loops.md` defines, before reporting anything to the user. The finish stage
   reads that file, not the conversation.
6. **Handoff.** Emit this stage's block per `${CLAUDE_PLUGIN_ROOT}/references/handoff.md` with
   `Stage completed: fast-path` — its table's `fast-path → finish` row gives the context
   action, so the fast path and finish fit in one session. Then set `stage: finish` in
   `.devcycle/state.md` and hand to
   `${CLAUDE_PLUGIN_ROOT}/playbooks/finishing-the-cycle.md` unchanged — that playbook's policy
   resolution and git action apply exactly as they do at the end of the full pipeline.

## Routine tier

Read only when `.devcycle/state.md` carries `- size: routine`; every step above binds, with these differences.

- **Commits** go one per logical slice, each as step 4 says.
- **Risk scan**, before the first commit and again before step 5: `node "${CLAUDE_PLUGIN_ROOT}/scripts/review-risk.mjs" scan --base <the base the branch was cut from> --worktree`. A non-empty `signals`, or more than one entry in `packages`, stops the work for one AskUserQuestion: **escalate to the full cycle** (rewrite `.devcycle/state.md` to `stage: brainstorm` and set `- size:` to `none`, so brainstorm's readiness-based choice applies — the triage run-record row keeps `size: routine` as history; the branch and its diff are brainstorm's context) or **stay routine with the full lens review** (that answer counts as the risk answer, so the question is never asked twice). The scan knows only the built-in signals and `.claude/devcycle-risk.json`: an area with no signal (tenant isolation, locked records, synced or offline data) is held by triage's refusal and by the repo declaring its paths and patterns in that file.
- **Review** is step 5's one task reviewer; under **stay routine with the full lens review** run `${CLAUDE_PLUGIN_ROOT}/playbooks/reviewing-code.md` § 3 inline from this stage with `--scope branch --caller cycle --riskAnswer skipped --lensPlan full` instead: no stage change, no handoff row, no new resume state. Step 5's status file records its outcome.
- **Stage counters**: the closing sentence of § Delegation does not apply (`references/delegation.md` § The short paths says why); this tier's escalation triggers are the risk scan, a second package, and step 3's valve. The counters still delegate exploration.

## State file

Fast-path runs still write `.devcycle/state.md` in the standard shape (`commands/cycle.md`),
with these fields specifically: `scope:`, `spec:`, `plan:` stay `none`, since the mini-cycle
produces none of them; `request:` carries the intent step 2 is implementing; `ledger:` stays
the standard `.devcycle/ledger.md` line but is unused, there being no wave dispatches to log.

## Resume (`/devcycle:continue`)

On re-entry at `stage: fast-path`, `/devcycle:continue` has already read
`references/resume.md` at its ownership check, and its rows bind here. Mapped onto this
playbook: its `(re)implement` row is step 2, its `dispatch the task reviewer` row is step 5,
and the acceptance it says is never inferable from git is
recorded only by step 6 advancing `stage:` to `finish` — after which `/devcycle:continue`
routes to `playbooks/finishing-the-cycle.md` and never re-enters here.

**No step is optional because the change is small.** A one-line change still gets step 1's
topic branch, step 2's evidence files, step 5's single reviewer dispatch, and — the moment it
stops being small — step 3's valve rather than a push to the finish line.

**Delegation.**
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/delegation.md the-short-paths`
prints this path's exemption from delegate-by-default — working in-session is the point. Its
stage budget still binds —
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/delegation.md the-stage-budget`
prints the counters: reaching them here means triage judged the change trivial and was wrong.
Say so and escalate to the full pipeline rather than pressing on.
