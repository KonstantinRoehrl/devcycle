# Executing Waves

The pipeline's Execution stage: dispatches the plan's `## Dispatch Map` wave by wave, taking
each task through a fresh implementer, a read-only reviewer, a deterministic green gate, and a
commit the coordinator makes per task (as it also does in branch review, audit, onboarding,
and the fast path).

The stage runs on the playbook's own mechanics, with no upstream execution skill loaded: brief
slicing, file handoffs and the review/fix loop are the playbook's, progress goes to
`.devcycle/ledger.md`, and implementers never commit — only the coordinator does, at step 7 of the
per-task cycle. Before wave 1, a pre-flight archives a ledger and per-task files a previous cycle left behind
(`scripts/ledger-slot.mjs --reset`, when `wave-setup.mjs` reports the slot stale), settles branch
discipline (the topic branch must exist and be recorded) and the commit-message convention, and
patches any task whose plan-level requirements aren't yet reflected in its own steps. Its last step
proves the plan's verification gate on the untouched base (`scripts/base-proof.mjs`): a red gate, or
one that could not run, is a question for the user before any task starts (a driven run stops to ask
it), not the first task's failed commit.
Commands the coordinator or an implementer runs must not leave background helpers behind; `references/evidence.md` § Background processes owns how, and a reviewer rejects a verification that does not bound them.

A wave is formed from the plan's dependency declarations and file lists: every task whose
dependencies are already committed AND whose files overlap no other candidate or running task
joins the same wave, executed by readiness rather than written order. Each task then runs its own
cycle: the brief is sliced down to exactly what that implementer needs — its id, Files,
Interfaces, Dependencies, evidence class and tail length, quality constraints resolved to
verbatim lines, the one sentence of claim-marker grammar its report must follow, and the matched
lessons and gate command `task-dispatch.mjs` adds to the brief file it writes — and that file is
dispatched to a fresh `devcycle:implementer`, never
carrying prior tasks' history. Once its report file is confirmed to exist and carry the fields
its evidence class requires, a `devcycle:task-reviewer` (read-only apart from its own findings
file) is dispatched to produce the task's diff itself and return a verdict; it writes that verdict
to `.devcycle/findings/<task-id>-round-<n>.md` itself, and the coordinator confirms that file
exists before acting on the verdict. A non-zero verdict sends findings back to the
implementer for a fix pass, bounded at three rounds per task, past which the task exits
`exhausted-unresolved` and is surfaced to the user rather than committed as if it had passed.
After each Agent call the coordinator makes one call, `scripts/task-next.mjs`: it runs a finished
implementer's intake, or a finished reviewer's verdict and commit (as a process of its own, since the
gate can outlast a Bash call), and hands back anything else the dispatch health check finds. A walked
coordinator makes it on each notification or wake, at most 5 minutes apart. A driven coordinator
never ends its turn to wait: it repeats the call with `--wait`, in the foreground under the Bash tool's
maximum timeout (the `bash-timeout-ceiling` row of
[`references/platform-sources.md`](../../../references/platform-sources.md) § Facts), and a `Stop`
hook holds its turn open while a dispatch still works, because a headless
session that ends its turn exits about 600 s later
([`docs/platform-notes.md`](../../platform-notes.md) § (p)) and takes its running subagents with it. A
dispatch that ended without its report is
redispatched once per role, then it is the user's call. Concurrent tasks capture their own test
command; each commit is proven by the whole gate.

Acceptance still isn't automatic on a reviewer's approval: the coordinator re-checks the actual
git branch against the recorded one, commits with a Conventional Commit subject, then re-runs the
task's gate command itself against that commit and reads the exit status directly — the green
gate — taking the commit back if it fails.
A task whose plan block names an `**Untracked output:**` file (a verdict or note git ignores) gets no
commit and no gate run: its reviewer reads that file, and once the file is checked and no tracked file
has changed the task is recorded as done, or else it is the user's call.
Each commit's ledger entry, and the moment any task produces rendered changes, together drive two
triggers this playbook owns: closing the wave once nothing in it remains undispatched, in review,
or uncommitted, and generating or updating the on-device checklist the same wave a rendered change
lands, never deferred to the end. At the last wave's boundary, execution updates
`.devcycle/state.md` to `stage: branch-review` and hands off to `reviewing-the-branch.md`.

Each step's bookkeeping runs through one script, so a session spends one call where it used to
spend several: `wave-setup.mjs` hands `/devcycle:continue` the wave's resume position as one JSON
object when the waves are walked rather than driven, `task-dispatch.mjs` writes a brief and its
ledger line (refusing a driver's waves to any other session, and the first implementer while the
gate is unproven on the base), `task-intake.mjs` checks and lints
the implementer's report (refusing one whose test run ran no test), writes the reviewer's brief and starts the task's gate so it runs while the
review does, and
`task-verdict.mjs` records the reviewer's verdict (an accept of a run whose output devcycle cannot read
counts only with a line quoted from that run) and, on acceptance, runs `task-commit.mjs`, which
runs the green gate and commits the task with a `Devcycle-Task:` trailer, finding an earlier commit
of the same task instead of committing twice. Every ledger line they append carries an idempotency
key, so a session that crashed mid-step re-runs it without duplicating a line. Implementers write
their evidence through `capture-evidence.mjs` rather than by hand, with the task's own test command when the plan pins one or its steps name one. Neither they nor the reviewers
run the whole suite or gate on their own. The green gate runs the
task's gate command in a scratch worktree checked out at the task's commit, where no sibling's
uncommitted edit reaches it. The run started during the review stands in for that one only when the
commit holds exactly what it ran on; a rejected review or a stop cancels it. A task that changes no
behavior can also reuse an earlier green gate run as its `before` instead of running it again. A red gate is run once more, and a red the parent commit shares is held for the
user with the accept kept, rather than rejecting the round. The user answers a hold in one question, a
hook records the answer and the decision, and a narrowed gate needs that recorded answer.

## Implementing in one session

A plan whose tasks mostly wait on each other gains little from parallel agents. Under a `drive:` row
carrying `walk=session`, which [`scripts/chain-plan.mjs`](../../../scripts/chain-plan.mjs) writes only for a
plan within its limits, the session implements every task itself and dispatches no implementer and no task
reviewer. Planning offers this once you have approved such a plan, and nothing else puts a run into this mode. Such a session loads none of the
dispatching steps. Its own are in [`references/in-session-run.md`](../../../references/in-session-run.md).

- **Per task:** the before capture, the change, the after capture and the commit. The commit is proven with
  the task's own tests in a scratch worktree, and a `red-green` task's captures must be on disk. A red after
  capture counts as a try, and after three red tries the task is your decision.
- **No wave stops.** The context depth is checked after each task, and any reset it asks for ends the session;
  `/devcycle:continue` picks up at the first uncommitted task.
- **At the end:** the on-device checklist once, then the plan's gate and each touched package's tests on the
  final commit. A package that only depends on a touched one is not tested. A red the branch caused is fixed
  first. A check that is red on the base too is your decision: only exit statuses are compared, and closing
  over it records the run as exhausted with residue. After three red runs of this check, another run is your
  decision.
- **Review:** the branch review's first round runs every lens as its own reviewer, because no task reviewer
  read the commits.

How many tokens this saves has not been measured.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — where Execution sits, between Planning and
  Branch review.
- Source: [`playbooks/executing-waves.md`](../../../playbooks/executing-waves.md) — the behavior
  spec this page summarizes. The steps of one task, and what each answer of the commit script asks for, are in
  [`references/per-task-cycle.md`](../../../references/per-task-cycle.md), which only a run that dispatches
  agents loads.
- Unattended: [running execution unattended](unattended.md) — a driver walks the waves for you
  after you opt in when `/devcycle:continue` resumes at execution.

```mermaid
---
title: executing-waves — the per-task cycle inside one wave
accDescr: Playbook-internal flowchart of one task's execution cycle, from wave formation through implementer dispatch, reviewer verdict with a bounded round loop, the commit, the coordinator's own green-gate re-run against it, and the wave-boundary trigger that hands off to branch review.
---
flowchart TD
    FORM("Form a wave — every dependency-ready, file-disjoint task"):::stage
    FORM --> DISPATCH("Dispatch a fresh implementer with just that task's sliced brief"):::stage
    DISPATCH --> RPT[("implementer report + evidence files")]:::structural
    RPT --> REVIEW("Dispatch a read-only task-reviewer; it produces the diff itself"):::stage
    REVIEW --> VERDICT{"Verdict, within a 3-round cap?"}:::stage
    VERDICT -->|needs-changes| DISPATCH
    VERDICT -->|"cap reached"| EXHAUSTED("exhausted-unresolved — surfaced to the user, never committed"):::stage
    VERDICT -->|accept| COMMIT("Re-check the branch, then commit with a Conventional Commit subject"):::stage
    COMMIT --> GATE{"Green gate — coordinator re-runs the gate command at that commit"}:::stage
    GATE -->|"fail — commit taken back"| DISPATCH
    GATE -->|pass| LEDGER[("ledger.md — event=committed")]:::structural
    LEDGER --> BOUNDARY{"Wave empty — nothing dispatched, in review, or uncommitted?"}:::stage
    BOUNDARY -->|no| FORM
    BOUNDARY -->|yes| HANDOFF("Wave boundary — update state.md, hand off to branch review"):::stage

    classDef stage fill:#EEEDFE,stroke:#534AB7,color:#3C3489;
    classDef tool fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-dasharray:5 5;
    classDef structural fill:#F1EFE8,stroke:#5F5E5A,color:#444441;
```

Playbook-internal — for where Execution sits in the pipeline, see
[docs/pipeline/](../../pipeline/README.md).
