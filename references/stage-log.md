# Stage log

What each stage records as it goes, so a resume after a stop, a crash or `/clear` repeats no finished
sub-step. `scripts/stage-log.mjs` owns the file, `.devcycle/stage-log/<run id>.jsonl`, and this file
owns which keys each stage writes. Playbooks and `references/stages.json` notes point here and
restate nothing.

## The rule

**On entry,** read what is already done:
`node "${CLAUDE_PLUGIN_ROOT}/scripts/stage-log.mjs" read --state .devcycle/state.md --stage <stage>`.
Skip every sub-step the stage's section below says a logged key covers, and take its answer or artifact from the log.
An empty result means nothing is done yet.

**As each sub-step finishes,** before starting the next, log it:
`node "${CLAUDE_PLUGIN_ROOT}/scripts/stage-log.mjs" log --state .devcycle/state.md --stage <stage> --key <key> [--ref <path>] [--data '<json>']`.
Put answers in `--data` as JSON, with no apostrophe (write `\u0027`), and an artifact's path in `--ref`.
Logging a key again replaces its earlier value, so a repeated step is harmless. Never log a raw session
id or an absolute path. A log line never marks a review accepted or a stage complete; only `stage:`
does that (`references/resume.md` § Review acceptance is never inferable from git).

## Scoping

- **Keys, written as each sub-step finishes:** `interview-batch-<n>` (questions and answers in `--data`); `research-map` (`--ref`; `references/delegation.md` owns when a logged map is reused); `scope-written` (`--ref` `.devcycle/scope.md`)
- **Resume skips:** answered batches; research

## Brainstorm

- **Keys, written as each sub-step finishes:** `question-batch-<n>`; `research-verdict` (`--data` verdict and signal ids); `own-approaches` (`--ref`); `research-map` (`--ref`); `section-approved-<slug>`; `builder-check`. The spec is written early, recorded on `spec:`, whose annotation holds the approval (the user's, or a delegated cycle's agent's) and, with the `spec-review` run event, the review result
- **Resume skips:** decided questions; a settled verdict; logged own approaches; finished research; approved sections; finished checks

## Planning

- **Keys, written as each sub-step finishes:** `feasibility-verdict`; `research-map` (`--ref`); `spike-<n>` (`--ref` its file under `.devcycle/plan-work/<run id>/`); `drafting-plan` (`--data` `strategy`, `est`, `spent`, the planning dollars spent before the cut, and `cut`, the task-cut path); `plan-group-<k>` (`--data` its tasks); `plan-checkpoint-<k>` (the session ended after group `<k>`); `plan-draft-<n>` (`--ref` the `.devcycle/plan-work/<run id>/tasks/task-<n>.md` file); `plan-section-<slug>` (`--ref` `plan-header.md` or `dispatch-map.md`); `plan-assembled` (`--ref` the plan path, `--data` `sha256`; logged by `plan-assemble.mjs --state`); `plan-gate` (`--data` `exit`; logged after every `plan-check.mjs` return); `self-review-<item>`
- **Resume skips:** the gate; research; finished spikes and drafts; written sections; the assembly while its hash and a fresh re-assembly still match; passed checks

## Branch-review

- **Keys, written as each sub-step finishes:** `refutation-<round>`; `fix-<round>-<n>` (`--data` `{"sha":"<commit>","findings":[<places>]}`, logged once that fix is committed; `findings` holds the places it covers, without it (an older line) it covers `<n>` alone; `<n>` as in its task id, `playbooks/reviewing-the-branch.md` § Findings loop); `fix-<round>-gate-<k>` (`--data` `{"sha":"<commit>"}`, once a gate repair is committed). Each lens's result file under `.devcycle/review/round-<d>/` is its own record
- **Resume skips:** lenses with a result file, under either engine; a finished refutation; committed fixes

## On-device

- **Keys, written as each sub-step finishes:** `batch-answer`; `item-<id>` (verdict and evidence, `(auto)` ticks included)
- **Resume skips:** items with a recorded verdict. The app is relaunched, because the stop ended it

## Audit

- **Keys, written as each sub-step finishes:** `criteria-confirmed` (criteria, scope and audit plan in `--data`); `research-map` (`--ref`). Only the audit stage logs: `/devcycle:review` and `/devcycle:maintain` share its playbook and own no state file
- **Resume skips:** the criteria interview; research. The sweep itself re-runs, and the finished document is already on `audit:`

## Diagnosis

- **Keys, written as each sub-step finishes:** `reproduction` (steps and evidence); `hypothesis-<n>` (what was tested and the result)
- **Resume skips:** a confirmed reproduction; tested hypotheses. The report is already on `diagnosis:`

## Stages that log nothing new

- **execution, fast-path** — nothing new: the ledger and git evidence already give exact positions
- **finish** — nothing new: every step before `stage: done` re-derives from git, the knobs and `on-device-routing.mjs`, and repeats safely. A second push is a no-op, and `gh pr create` refuses a second PR and names the first (assumption). After `stage: done` the cycle is closed, so the archive and cleanup offer are not resumed
- **receiving-review** — nothing new: it re-enters through its own § Finish
