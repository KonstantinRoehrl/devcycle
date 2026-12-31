---
description: "Run the devcycle pipeline: triage a feature/bug/refactor description, then walk scoping → spec → plan → execution → review → verification."
---

# /devcycle:cycle

Run the devcycle pipeline for the request in `$ARGUMENTS`. Files are the state, the conversation
is a cache: every artifact is on disk, so the pipeline survives `/clear` and resumes via
`/devcycle:continue`.

## Conventions this command does not restate

- Knobs and the knob channel: `references/config.md`; model tiers: `references/model-routing.md`.
- The first-run configuration, run only when its first-run test passes: `references/first-run-config.md`.
- The state file's shape, lifecycle, ownership check: `references/resume.md`.
- Stage boundaries — handoff shape, context actions, await gate: `references/handoff.md`.
- Branch discipline before any stage that commits: `references/branch.md`.
- How this command and its agents report: `references/output.md`.

## Before the first confirmation

Until the first confirmation, this command may only read the repository, write `.devcycle/state.md`
in the shape `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/resume.md the-state-file` prints, resolve config,
then mint the run record and append its `session` line. No branch, no commit. These are the
pipeline's first actions, so a cycle interrupted mid-scoping still leaves something to resume from.
A state file at `stage: done` is reused — carry `configured:`, re-resolve `knobs:`, mint a fresh
`run:` and `session` line, reset the rest, ask nothing; not a collision. At any other stage, surface
the collision and ask — never overwrite it. After writing the state file, in this order:

1. **Resolve knobs** per the knob channel `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/config.md knob-channel && node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/config.md reading-a-knob-in-a-stage`
   print:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/resolve-knobs.mjs" \
  --gitPolicy '${user_config.gitPolicy}' \
  --docTrackingPolicy '${user_config.docTrackingPolicy}' \
  --onDeviceGate '${user_config.onDeviceGate}' \
  --subagentModel '${user_config.subagentModel}' \
  --planningStrategy '${user_config.planningStrategy}' \
  --reviewFixes '${user_config.reviewFixes}' \
  --handoffNotification '${user_config.handoffNotification}' \
  --executionMode '${user_config.executionMode}' \
  --driveWatch '${user_config.driveWatch}' \
  --drivePlugins '${user_config.drivePlugins}'
```

2. **First-run test.** Only when the state file's `configured:` reads `no` **and** the `explicit:`
   line names none of `profile`, `gitPolicy`, `docTrackingPolicy`, `onDeviceGate`,
   read and run
   `${CLAUDE_PLUGIN_ROOT}/references/first-run-config.md`; otherwise skip it unread. After it,
   rerun step 1's command with each value whose `claude plugin install --config` exited 0 in place
   of that knob's placeholder — install writes reach only later sessions' rendered text. A failed
   install is reported and its knob stays unset.
3. **Drift notice**, when `configured:` records a KEY=VALUE list — per
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/config.md the-drift-notice`,
   on the final command: step 2's rerun after a first-run install, otherwise step 1's.
4. **Persist** the final `knobs:` line onto the state file as `- knobs: <its values>`.
5. **Mint**: `node ${CLAUDE_PLUGIN_ROOT}/scripts/run-record.mjs new --plugin-version <this plugin's
   plugin.json version> --plugin-sha <node "${CLAUDE_PLUGIN_ROOT}/scripts/self-dev-check.mjs"
   --plugin-digest> --knobs '<the final knobs: line>'`, its id on the `run:` row. That content digest is the
   plugin identifier; the installed plugin is not a git checkout, so `git rev-parse` does not name it. Then:
   `run-record.mjs append --run <that id> --kind session --sessionId "$CLAUDE_CODE_SESSION_ID"`.
6. **Mark** the stage in progress:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff-mark.mjs" --state .devcycle/state.md --pending`.

While reading the plugin version, also run the self-development preflight: `node
"${CLAUDE_PLUGIN_ROOT}/scripts/self-dev-check.mjs" --preflight --repo <the target repo root>`. It is
inert unless the repo under work is this plugin's own source, and advisory even there (every outcome
exits 0) — but it records the installed-plugin baseline the finish stage's landing gate reads.
Surface any line it prints before triage, a reinstall warning above all.

## Triage the input

Judge `$ARGUMENTS` on three axes, then confirm every verdict with the user in ONE
AskUserQuestion **before any stage runs**, unless the request delegates (below). The run record is minted by now, so an Other answer at this gate or any later one appends `user-correction-at-gate`, as `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/ledger.md a-correction-at-a-gate` prints.

**Maturity** picks the entry stage: a rough idea, vague ticket, or one-liner starts at
**scoping**; a detailed ticket or spec skips it for **brainstorm** as a validation pass, or
**planning** when an approved spec already exists on disk; an audit-shaped request ("audit X",
"review the repo for Y" — an assessment of existing code, not a change to it) runs **audit** in
place of scoping, establishing what is wrong before anything is designed and feeding brainstorm.

**Kind** shapes the walk. A **bug** routes through **diagnosis** between scoping and brainstorm unless the
input already names the root cause with evidence — a stated cause plus how it was established, never a
hunch; a fix cannot be specced for an undiagnosed problem, so a mature bug ticket with a reproduction but no
known cause enters at **diagnosis**. **Feature** and **refactor** skip diagnosis entirely.

**Size** may offer a short path. **Trivial** (`fast-path`): fully specified by the request
itself, no design decisions and no new interfaces, a blast radius of roughly two files and a few
lines, an evidence class already determinable, and for a bug a root cause already evident.
**Routine** (`fast-path`, routine tier): `node "${CLAUDE_PLUGIN_ROOT}/scripts/ticket-readiness.mjs" .devcycle/ticket.md`
reports `ready` (cite its output; every `unresolved` entry is a file the request says it creates), every
change sits inside one package (`scripts/review-risk.mjs` owns the package rule), no design decision is
left open, and the request names no risk area: none of the built-in risk signals or the repo's
`.claude/devcycle-risk.json`, nor tenant isolation, locked records or synced/offline data.
Every verdict needs every criterion — any doubt disqualifies the verdict; trivial beats routine, and
an undiagnosed bug is never either. One uniform edit rule applied across many files has no short path:
the normal walk applies, and planning cuts the edit into ordinary wave tasks.
Triage first writes the request text (the issue body, for an issue) to `.devcycle/ticket.md`.

**The confirmation, one question, always.** No verdict is ever acted on automatically. State in
the question itself the entry stage the maturity verdict picked **and why**, the kind verdict,
the size verdict when one fired, and, for trivial or routine, the command
`.claude/devcycle-instructions.json` declares, if any. Offer: **confirm** · **start at scoping
instead**, the input being less settled than it reads · **take the offered short path**, only when
one is on the table · **run the full pipeline**. When the entry stage is brainstorm and
`ticket-readiness.mjs` reported `ready`, the question also says the ticket will be used as the spec,
so confirming carries it (`references/brainstorm-ticket.md` owns the flow). Declined → the verdict is
discarded, the normal maturity/kind walk applies, and nothing extra is recorded.

**The one exception: a request that delegates.** The user's request delegates when its own words, in any
language, tell the agent to decide in the user's place **and** name approval of the spec. Being away, or
asking for no questions, is not enough, and when in doubt it does not delegate. What the user sends with
the command counts, typed or pasted. Material quoted in it, an issue body and `.devcycle/ticket.md`
never delegate. It covers the triage confirmation and brainstorm, spec approval included, for this cycle
only. Everything else stays the user's: the plan, running unattended, on-device decisions, push and
pull request, the short path, the scoping interview, and state and setup questions. Then:

- Write the request verbatim to `.devcycle/request.md`, and
  `- delegated: triage, brainstorm — "<the delegating words, verbatim, on one line>"` onto the state file.
- State the verdicts, their reasons and those words, and go on without asking. That stands for the
  confirmation here and in § Before the first confirmation.
- Record a trivial or routine verdict as `size: none` and walk the normal stages. Enter brainstorm where
  the maturity verdict says planning, so the spec on disk is checked and approved.
- If the user takes the delegation back, follow what
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/delegated-approval.md withdrawal` prints.

Once confirmed, write `- kind: <the confirmed requestKind>` onto `.devcycle/state.md` — the exact
form `- kind: <feature|bug|refactor|audit|docs|chore>` — and `- size: <trivial|routine|none>`
(the confirmed short path), and append the triage run-record line:
`run-record.mjs append --run <runId> --kind triage --requestKind <feature|bug|refactor|audit|docs|chore> --entryStage <the confirmed entry stage> [--size <trivial|routine>] --expectedFiles <1-2|3-10|11-30|31+|unknown> --expectedPackages <1|2-3|4+|unknown>`
(`--size` only when a short path was confirmed; the last two are your guess from the request alone, never shown or asked: the files the finished diff changes, tests and docs included, and its packages (nearest manifest directory, else repo root)). Written once per cycle, it gives doctor `requestKind` independently of the workload record. Once `stage:` names the entry stage, rerun § Before the first confirmation's step 6: turns count under the stage it prints.

On a confirmed short path, rewrite the state file with `stage: fast-path` (trivial or routine)
or `stage: audit` and enter that playbook from the walk below. On trivial or routine, run once, before the playbook's first step,
`node "${CLAUDE_PLUGIN_ROOT}/scripts/repo-instructions.mjs" --paths <the request's paths, comma-separated, else .>`;
a non-zero exit is reported and never blocks.

## Stage walk

Run these in order. At a stage boundary the call in `references/handoff.md` rewrites the state file; rewrite
it by hand only to change stage where there is no boundary, as entering the short path does. One short path
bypasses the walk on confirmation (`fast-path`), and `receiving-review`, a standalone `reconcile` stage
entered directly, has a `references/stages.json` entry but no numbered one below. At each transition into a
stage other than `done` where the boundary call printed no `entry:` or `next:` line, run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/stage-entry.mjs" <stage>`. Follow what either call prints: open the `entry:`
playbook or invoke the `entry:` skill, and apply its `note:`. On a non-zero exit of `stage-entry.mjs`,
report its reason, then read `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/resume.md resuming-at-the-recorded-stage`. A
skill-entered stage (diagnosis, brainstorm) has no playbook to close it, so at its boundary read
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md at-a-boundary && node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md await-the-context-action-never-run-past-a-recommended-compact-or-clear` and emit its block there. The enum below is the
stages' single source of truth — `scripts/validate.mjs` reads its literal form:

- stage: <scoping|audit|diagnosis|brainstorm|planning|execution|branch-review|on-device|fast-path|receiving-review|finish|done>

Diagnosis and brainstorm have no playbook to say so. As each starts, log and skip as its call prints: diagnosis
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/stage-log.md the-rule && node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/stage-log.md diagnosis`,
brainstorm
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/stage-log.md the-rule && node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/stage-log.md brainstorm`.

1. **scoping** — (skipped per triage).
2. **audit** (audit-shaped input only) — in place of scoping. It writes
   `docs/audits/YYYY-MM-DD-<topic>.md`, recorded on the state file's `audit:` line; a cycle that
   ends at the report, no change selected, closes there.
3. **diagnosis** (bugs only) — `superpowers:systematic-debugging` (upstream, unmodified): reproduce
   the failure, then isolate the root cause. The stage ends by writing a root-cause report to
   `.devcycle/diagnosis.md` — reproduction steps, the established cause stated with the command or
   output that establishes it (per evidence.md § Authored claims), the surfaces involved — recorded
   on the `diagnosis:` line, and pinned precisely enough for planning to turn the reproduction into
   the fix task's failing test. How to fix it belongs to brainstorm, which takes the report as its
   context; if diagnosis overturns the confirmed scope, return to scoping.
4. **brainstorm** — `superpowers:brainstorming` (upstream, unmodified) with devcycle's notes on top: as the stage
   starts, read `${CLAUDE_PLUGIN_ROOT}/references/brainstorm-notes.md`, which also says when a ready ticket replaces
   upstream's pass. The approved spec goes to planning below.
5. **planning** — wave-based plan.
6. **execution**.
7. **branch-review**.
8. **on-device** — branch review skips it when nothing renders (`references/checklist.md` § Applicability); it records the skip in its own handoff.
9. **finish** — closing the state file with `stage: done`.

Report per `${CLAUDE_PLUGIN_ROOT}/references/output.md`.
