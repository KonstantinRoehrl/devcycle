# Finishing the Cycle

The pipeline's last stage, run by both `/devcycle:cycle` and `/devcycle:continue`: resolve the
effective git policy, act on it, then close the state file.

The stage reads `gitPolicy` from the `knobs:` line — `local-commits-only`
(default), `push-allowed`, or `open-pr` — read once per run; this stage never re-offers the
first-run configuration walkthrough, which belongs to `/devcycle:cycle` alone.
The git guard (`hooks/block-destructive-git.mjs`) reads the same knob during a cycle: under
`local-commits-only` a push or new pull request you ask for is put to you first.
The stage runs `scripts/git-policy.mjs`, which decides the **effective policy** and prints it with
the `Git policy:` line the handoff carries. The script clamps to `local-commits-only` regardless of
what was configured whenever a permission rule denies the push, the cycle's branch is the repo's
default or an integration branch, or it cannot tell. The stage acts on that verdict — silently, but
always narrated in the handoff's `Git policy:` line.

Before acting on any policy, finish checks the on-device results: a `FAILED` item that was neither
re-walked `passed` nor waived or accepted sends the cycle back to on-device, as does a `FAILED` line
too malformed to carry a `#<n>` (finish asks for it rewritten). Waived and accepted items, with their
evidence path, and any unverified re-walk are listed as carry-overs and, when a PR is opened, under a **Known on-device issues**
heading in its description.

On a fast-path cycle, the residue in the fast path's status file and the unreviewed commits in its
report are listed as carry-overs and in the PR description.

Before anything is pushed, two checks run under every policy, and nothing is pushed while either
fails: a redaction screen (`redaction-check.mjs`) over the real, gitignored `.devcycle/` directory
and the run-record store — CI's own screen never reaches either, so this is their only check — and
a deliverable check (`self-dev-check.mjs`) that the plan's deliverables landed in the repo, which
does nothing outside this plugin's own source. The two redaction calls carry different severity
because their content has different fates: `.devcycle/` is gitignored and local-only, so its three
machine-identity classes (absolute home paths, session ids, the escaped project-directory form)
are the expected shape there, not a leak — that call passes `--advisory-identity`, which
downgrades those three classes to a stderr report and exit 0, leaving only a deny-listed term as
a hard stop. That call also passes `--own-repo`, which exempts the terms recorded as the
checkout's own repo name, derived from its `origin` remote; the first time the name fails the
screen, the stage asks once whether to allow it for that repo, and the answer covers PR-comment
drafts too. When the screen cannot derive the repo (no parseable `origin`), it offers no allowance
and the failure stands. The run-record-store call carries no such flag and stays the hard gate on all four
classes, because that content is durable and potentially shared. A single line can be exempted
from the machine-identity classes only (never from a deny-listed term) with an inline
`redaction-allow` marker on that line. Either call's non-zero exit stops the stage rather than
continuing past an unscreened finding.

Acting on the effective policy is the same three-way split as the intent it clamps from:
`local-commits-only` just hands the branch back with its commits; `push-allowed` pushes it and
never merges; `open-pr` pushes and opens a PR whose title parses as a Conventional Commit and
matches this run's derived commit convention, and is likewise never merged. A finish that runs
again, after a stop or a failed push, reuses the PR already open for the branch and updates its
description instead of opening a second one. The description lists what the branch review left
open and any extra review angle it added on an unattended run, since nobody has read either.

An unattended finish stops and waits for you when either check fails or needs your allowance for a
name, or when a push or a PR is refused or fails; it reads your recorded answer before trying that
step again. It does not ask about earlier cycles' leftovers: they stay, and the handoff lists them
as carry-overs.

Before the state file closes, a workload-signature append (`run-record.mjs workload`) records only
counts and enums (request kind, base sha, planned task/wave counts) and never paths or prose. That
append is a final refresh, not the primary collection: the
`hooks/workload-sensor.mjs` commit-sensor already writes the same record as the cycle commits
(`references/branch.md` § Committing says when it records none), and the last-wins join makes this
closing write harmless. The stage's
final write to `.devcycle/state.md` sets `stage: done`.

Before any cleanup, the stage unconditionally copies this cycle's audit trail —
`ledger.md` plus the `briefs/`, `evidence/`, `findings/`, `reports/`, `research/`, and
`plan-work/<run id>/` directories — into
`.devcycle/archive-<date>-<branch-slug>/`, first moving any superseded findings-loop status
files into that same archive. Only then does it clear the ephemeral set that only ever existed to
pass content between dispatches (`.devcycle/reports/*`, `.devcycle/evidence/*`,
`.devcycle/findings/*`, `.devcycle/plan-work/<run id>/*`, `.devcycle/research/*`,
generated per-task briefs). This cycle's files — modified since the
run started — go without a question, except any whose archive copy failed. If the run's start time
cannot be read, only `plan-work/<run id>/` counts as this cycle's and the rest is asked about. Leftovers from earlier
cycles are listed with their count and size and removed only on an explicit yes to one question.
The state file, ledger, scope, spec, plan, checklist, and on-device results — plus anything
git-tracked — are never removed.

The stage also runs `scripts/leftover-processes.mjs` and passes on anything it reports: process groups still busy after their leader exited, which may be this cycle's leak. It is a notice, kills nothing and never changes the outcome. The diagram leaves it out because it does not branch.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — where finish sits, the pipeline's last stage.
- Source: [`playbooks/finishing-the-cycle.md`](../../../playbooks/finishing-the-cycle.md) — the
  behavior spec this page summarizes.

```mermaid
---
title: finishing-the-cycle — policy resolution through cleanup
accDescr: Playbook-internal flowchart of the finish stage, from resolving the configured git policy through the git-policy.mjs verdict, the redaction and deliverable checks that run before anything is pushed, acting on the effective policy, the workload append, the unconditional archive copy, and the ephemeral cleanup.
---
flowchart TD
    CFG("Run git-policy.mjs on the configured gitPolicy — local-commits-only | push-allowed | open-pr"):::stage
    CFG --> VERDICT{"git-policy.mjs verdict: does it clamp to local-commits-only?"}:::stage
    VERDICT -->|"yes — a permission rule denies the push, the branch is protected, or it cannot tell"| CLAMP("Effective policy is local-commits-only — narrated, not paused"):::stage
    VERDICT -->|"no"| GUARD
    CLAMP --> GUARD
    GUARD("On-device decisions — any undecided FAILED item returns to on-device"):::stage
    GUARD --> REDACT
    REDACT{"redaction-check.mjs (--advisory-identity --own-repo over .devcycle/, hard gate over the run-record dir) and self-dev-check.mjs — all exit 0?"}:::stage
    REDACT -->|"no"| STOP[("stage stops — surface the finding")]:::structural
    REDACT -->|"yes"| ACT
    ACT{"Act on the effective policy"}:::stage
    ACT -->|"local-commits-only"| HANDBACK("Hand the branch back — no push"):::stage
    ACT -->|"push-allowed"| PUSH("Push the branch — never merge"):::stage
    ACT -->|"open-pr"| PR("Push + open a Conventional-Commit-titled PR, or update the open one — never merge"):::stage
    HANDBACK --> RECORD
    PUSH --> RECORD
    PR --> RECORD
    RECORD("Append the workload signature via run-record.mjs"):::stage
    RECORD --> ARCHIVE[("Archive ledger, briefs, evidence, findings, reports, research, plan-work into .devcycle/archive-&lt;date&gt;-&lt;branch-slug&gt;/")]:::structural
    ARCHIVE --> CLEAN("Remove this cycle's ephemeral files — ask once, only about earlier cycles' leftovers"):::stage
    CLEAN --> DONE("stage: done — handoff"):::stage

    classDef stage fill:#EEEDFE,stroke:#534AB7,color:#3C3489;
    classDef tool fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-dasharray:5 5;
    classDef structural fill:#F1EFE8,stroke:#5F5E5A,color:#444441;
```

Playbook-internal — for where finish sits in the pipeline, see
[docs/pipeline/](../../pipeline/README.md).
