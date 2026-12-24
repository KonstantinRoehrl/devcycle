---
description: "Run the devcycle pipeline: triage a feature/bug/refactor description, then walk scoping → spec → plan → execution → review → verification."
---

# /devcycle:cycle

Run the devcycle pipeline for the request in `$ARGUMENTS`. Files are the state, the conversation
is a cache: every artifact is on disk, so the pipeline survives `/clear` and resumes via
`/devcycle:continue`.

## Conventions this command does not restate

- Knobs, the knob channel, the `profile`: `references/config.md`; model tiers: `references/model-routing.md`.
- The first-run configuration, run only when its first-run test passes: `references/first-run-config.md`.
- The state file's shape, lifecycle, ownership check: `references/resume.md`.
- Stage boundaries — handoff shape, context actions, await gate: `references/handoff.md`.
- Branch discipline before any stage that commits: `references/branch.md`.
- How this command and its agents report: `references/output.md`.

## Before the first confirmation

Until the first confirmation, this command may only read the repository, write `.devcycle/state.md`
in the shape `${CLAUDE_PLUGIN_ROOT}/references/resume.md` § The state file gives, resolve config,
then mint the run record and append its `session` line. No branch, no commit. These are the
pipeline's first actions, so a cycle interrupted mid-scoping still leaves something to resume from.
A state file at `stage: done` is reused — carry `configured:`, re-resolve `knobs:`, mint a fresh
`run:` and `session` line, reset the rest, ask nothing; not a collision. At any other stage, surface
the collision and ask — never overwrite it. After writing the state file, in this order:

1. **Resolve knobs** per `${CLAUDE_PLUGIN_ROOT}/references/config.md` § Knob channel:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/resolve-knobs.mjs" \
  --profile '${user_config.profile}' \
  --gitPolicy '${user_config.gitPolicy}' \
  --docTrackingPolicy '${user_config.docTrackingPolicy}' \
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

2. **First-run test.** Only when the state file's `configured:` reads `no` **and** the `explicit:`
   line names none of `profile`, `gitPolicy`, `docTrackingPolicy`,
   `onDeviceGate`, read and run
   `${CLAUDE_PLUGIN_ROOT}/references/first-run-config.md`; otherwise skip it unread. After it,
   rerun step 1's command with each value whose `claude plugin install --config` exited 0 in place
   of that knob's placeholder — install writes reach only later sessions' rendered text. A failed
   install is reported and its knob stays unset.
3. **Drift notice**, when `configured:` records a KEY=VALUE list — per config.md § Knob channel,
   on the final command: step 2's rerun after a first-run install, otherwise step 1's.
4. **Persist** the final `knobs:` line onto the state file as `- knobs: <its values>`.
5. **Mint**: `node ${CLAUDE_PLUGIN_ROOT}/scripts/run-record.mjs new --plugin-version <this plugin's
   plugin.json version> --plugin-sha <node "${CLAUDE_PLUGIN_ROOT}/scripts/self-dev-check.mjs"
   --plugin-digest> --profile <profile> --knob gitPolicy=<value>
   --knob onDeviceGate=<value> --knob implementerModel=<value>
   --knob taskReviewerModel=<value> --knob branchReviewModel=<value> --knob walkthroughModel=<value>`,
   every value read off the `knobs:` line, its id on the `run:` row. That content digest is the
   plugin identifier; the installed plugin is not a git checkout, so `git rev-parse` does not name it. Then:
   `run-record.mjs append --run <that id> --kind session --sessionId "$CLAUDE_CODE_SESSION_ID"`.
6. **Mark** the stage in progress:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff-mark.mjs" --state .devcycle/state.md --pending`.

While reading the plugin version, also run the evidence-contract staleness preflight: `node
"${CLAUDE_PLUGIN_ROOT}/scripts/contract-staleness-check.mjs" --plugin-root "${CLAUDE_PLUGIN_ROOT}"
--repo-root <the target repo root>`. It is advisory and never blocks — on a `stale` line, surface
its reinstall warning to the user before triage; any other line proceeds silently. Alongside it, run
the self-development preflight: `node "${CLAUDE_PLUGIN_ROOT}/scripts/self-dev-check.mjs" --preflight
--repo <the target repo root>`. It is inert unless the repo under work is this plugin's own source,
and advisory even there (every outcome exits 0) — but it records the installed-plugin baseline the
finish stage's landing gate reads. Surface any line it prints alongside the staleness warning.

## Triage the input

Judge `$ARGUMENTS` on three axes, then confirm every verdict with the user in ONE
AskUserQuestion **before any stage runs**. Nothing here is profile-conditional. The run record is minted by now, so an Other answer at this gate or any later one appends `user-correction-at-gate`; read `${CLAUDE_PLUGIN_ROOT}/references/ledger.md` § The run record's `event` row for its fields.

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
**Bulk-mechanical** (`sweep`): one uniform edit rule applied with no per-file judgment, fully
specified, many affected files (beyond fast-path scale) discoverable by search, success
checkable by one command. Every verdict needs every criterion — any doubt disqualifies the verdict;
trivial beats routine, routine beats bulk-mechanical, and an undiagnosed bug is never any of them.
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

Once confirmed, write `- kind: <the confirmed requestKind>` onto `.devcycle/state.md` — the exact
form `- kind: <feature|bug|refactor|audit|docs|chore>` — and `- size: <trivial|routine|bulk|none>`
(the confirmed short path), and append the triage run-record line:
`run-record.mjs append --run <runId> --kind triage --requestKind <feature|bug|refactor|audit|docs|chore> --entryStage <the confirmed entry stage> [--size <trivial|routine|bulk>] --expectedFiles <1-2|3-10|11-30|31+|unknown> --expectedPackages <1|2-3|4+|unknown>`
(`--size` only when a short path was confirmed; the last two are your guess from the request alone, never shown or asked: the files the finished diff changes, tests and docs included, and its packages (nearest manifest directory, else repo root)). Written once per cycle, it gives doctor `requestKind` independently of the workload record. Once `stage:` names the entry stage, rerun § Before the first confirmation's step 6: turns count under the stage it prints.

On a confirmed short path, rewrite the state file with `stage: fast-path` (trivial or routine),
`stage: sweep`, or `stage: audit` and enter that playbook from the walk below. For the sweep this is gate 1 of a
two-step confirm; the second gate is the concrete file list and verify command, which the sweep
playbook owns and runs before any agent edits. On trivial or routine, run once, before the playbook's first step,
`node "${CLAUDE_PLUGIN_ROOT}/scripts/repo-instructions.mjs" --paths <the files the request names, comma-separated>`;
a non-zero exit is reported and never blocks.

## Stage walk

Run these in order, rewriting the state file at every transition; two short paths bypass the walk on
confirmation (`fast-path`, `sweep`), and `receiving-review`, a standalone `reconcile` stage entered
directly, has a `references/stages.json` entry but no numbered one below. At each transition into a
stage other than `done`, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/stage-entry.mjs" <stage>` and follow
what it prints: open the `entry:` playbook or invoke the `entry:` skill, and apply its `note:`. On a non-zero exit,
report its reason, then read `${CLAUDE_PLUGIN_ROOT}/references/resume.md` § Resuming at the recorded stage. A
skill-entered stage (diagnosis, brainstorm) has no playbook to close it, so at its boundary read
`${CLAUDE_PLUGIN_ROOT}/references/handoff.md` and emit its block there. The enum below is the
stages' single source of truth — `scripts/validate.mjs` reads its literal form:

- stage: <scoping|audit|diagnosis|brainstorm|planning|execution|branch-review|on-device|fast-path|sweep|receiving-review|finish|done>

Diagnosis and brainstorm have no playbook to say so: read `${CLAUDE_PLUGIN_ROOT}/references/stage-log.md` as each starts, and log and skip as it says.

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
4. **brainstorm** — A ready ticket that is not routine runs `${CLAUDE_PLUGIN_ROOT}/references/brainstorm-ticket.md`
   instead of upstream brainstorming; the notes below are the drafted spec's. Otherwise it is
   `superpowers:brainstorming` (upstream, unmodified) with five notes on top. Ask in AskUserQuestion batches (the
   `ask-user-question-limits` row of `references/platform-sources.md` § Facts) with concrete options plus Other, not
   upstream's one at a time. Outside facts and prior art come only from brainstorm's one research dispatch, judged
   after recon and before the first batch, as
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/brainstorm-research.md when-research-runs`
   prints. Gate upstream's "commit the design document to git" step per
   `${CLAUDE_PLUGIN_ROOT}/references/config.md` § Doc tracking: read `docTrackingPolicy` from the `knobs:` line first,
   then `git check-ignore` the spec's path — write the file and skip the commit unless both permit it; a permitted
   commit follows `${CLAUDE_PLUGIN_ROOT}/references/branch.md` § Committing. Before that commit gate, run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/authored-claims-check.mjs" <spec-path>` — a blocking lint that flags an
   unguarded `path.ext:line` reference or bare count claim, cleared by a `(verified: <cmd>)` or `(assumption)`
   marker on the same or an adjacent line. Once that lint passes, dispatch `devcycle:spec-reviewer` on the spec path
   at the **session tier**, alongside upstream's builder check: that check takes the spec's repo claims on trust,
   while this one checks them against live code, so neither replaces the other. Fix its findings in the spec and rerun
   the lint; a finding only the user can settle joins the builder check's questions in the message that ends with
   the approval question. After its last pass, write its **Verified** list to `.devcycle/spec-verified.md` and run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/spec-claims.mjs" write --spec <spec-path> --verified .devcycle/spec-verified.md`.
   Record the result on the `spec:` line in the annotation `references/resume.md` defines and, when a run record exists, as the
   `spec-review` event `references/ledger.md` defines (`run-record.mjs append --kind event --stage brainstorm`). On approval run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/spec-claims.mjs" approve --spec <spec-path> --state .devcycle/state.md` before the
   commit gate; the approved spec goes to planning below, never directly to upstream's writing-plans.
5. **planning** — wave-based plan.
6. **execution**.
7. **branch-review**.
8. **on-device** — branch review skips it when nothing renders (`references/checklist.md` § Applicability); it records the skip in its own handoff.
9. **finish** — closing the state file with `stage: done`.

Report per `${CLAUDE_PLUGIN_ROOT}/references/output.md`.
