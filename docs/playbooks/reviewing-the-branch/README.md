# Reviewing the Branch

The pipeline's branch-review stage: the gate between execution and finishing, one review of
everything the branch does against the spec that ordered it, before on-device verification.

This stage takes just three inputs from the execution handoff — the branch, the spec path, and
the ledger path — and delegates the engine in full to `reviewing-code` (below): the single engine's lenses, where a
matched risk signal is named and how every lens is shown the branch's diff (both that playbook's § 3) are
all that engine's rules, restated nowhere here. The report's `Risk:` line says whether the risk scan asked for extra lenses and what the answer
was, and in a cycle the stage records the engine that actually ran in the run
record. What this stage owns instead is its own
**spec-compliance layer** (every requirement the spec states is checked against the whole
branch, not just the diff, and the ledger is cross-checked so every committed task is on the
branch and nothing on the branch lacks a ledger trail; for a task recorded without a commit, its
untracked output file must exist instead) and its **findings loop**: round 1
reviews the whole branch; blocking (`critical`/`high`) and `medium` findings are fixed in the round
that raised them, without a question, and `low` ones are carried over; each fix goes to a fresh
implementer dispatch the coordinator commits before a narrow re-review of the fix diff and the
previous round's findings; the round's last commit is proven by one whole gate run beside that re-review ([`scripts/fix-round-gate.mjs`](../../../scripts/fix-round-gate.mjs)), and a red gate keeps the round open like a blocking finding; and the loop is bounded by a per-cycle round cap tracked
through `.devcycle/ledger.md`'s `review-round` events. Findings folded in from a `code-review` run
you started yourself get a reference, a verdict and a re-check like a lens's own. A `medium` finding
you ask to leave is carried over: it is not brought back and no longer counts as open. A round that dies stays spent, and the
next round runs only the lenses and refutations missing from `.devcycle/review/round-<d>/`. A review
cut off among its fixes finishes them first, without spending a round, as long as a round is left to
review them. The cap bounds effort, never truth — it never converts an outstanding blocking finding
into a pass.

An unattended run stops for you when the cap is reached with a blocking finding open, when a lens fails
its second attempt or a refutation answer is refused a second time, when a fix comes back blocked or
the same finding's fix turns its round's gate red a third time, and when a round's gate is
`unrunnable`. Whenever such a stop leaves no round to run, including a last round that died with no
verdict, it offers to grant one more.

The stage ends in exactly one of two verdicts: `resolved` (no blocking findings open; residue,
including `medium` findings still open after a finished last round, is carried over) or
`exhausted-unresolved` at the cap with a blocking finding open or a last round that died (the stage
stops and reports the outstanding findings for a user decision, never proceeding to on-device or
finishing). Refuted findings never block, and the report
lists them with their reasons.

On `resolved` it also decides where the cycle goes next. It skips on-device only when two
signals agree: execution recorded no checklist, and the rendered-surface trace
[`references/checklist.md`](../../../references/checklist.md) owns finds nothing that renders in
the branch's diff. It then records on-device as skipped, moves the state file to finish, and
hands off through one boundary with the skip and its reason in the carry-overs; the reset rule picks
its context action, `Continue` or `Clear + /devcycle:continue`
([`references/handoff.md`](../../../references/handoff.md)). A trace that finds a rendered surface,
or any doubt, goes to on-device as before.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — where branch review sits, between execution and
  on-device verification.
- Source: [`playbooks/reviewing-the-branch.md`](../../../playbooks/reviewing-the-branch.md) — the
  behavior spec this page summarizes.
- Engine: [`reviewing-code`](../reviewing-code/README.md) — the shared engine this stage
  delegates engine selection and dispatch to.

```mermaid
---
title: reviewing-the-branch — the findings loop and the on-device call
accDescr: Playbook-internal flowchart of the branch-review findings loop, from round 1's whole-branch review through the check for open blocking or medium findings, the round-cap check, fresh implementer dispatches for those findings, and narrow re-review beside one whole gate run. At the cap, an open blocking finding ends in exhausted-unresolved, while medium findings alone are carried over and end in resolved. On resolved, the stage skips on-device straight to finish when no checklist exists and nothing renders, and goes to on-device otherwise.
---
flowchart TD
    R1("Round 1 — review the whole branch"):::stage
    R1 --> OPEN{"blocking or medium findings open?"}:::stage
    OPEN -->|no| RESOLVED[("verdict: resolved")]:::structural
    OPEN -->|yes| CAP{"round cap reached?"}:::stage
    CAP -->|yes| KIND{"a blocking finding open?"}:::stage
    KIND -->|yes| EXHAUSTED[("verdict: exhausted-unresolved — stop for a user decision")]:::structural
    KIND -->|"no, medium only — carried over"| RESOLVED
    CAP -->|no| FIX("Fresh implementer dispatch per open finding; coordinator commits each fix"):::stage
    FIX --> RN("Round N — re-run the same engine over just the fix diff, plus the findings it raised; beside it, one whole gate on the round's last commit"):::stage
    RN --> OPEN
    RESOLVED --> APPLIES{"checklist: none and nothing renders?"}:::stage
    APPLIES -->|"yes — on-device skipped"| FINISH(["finish, after one boundary: continue or clear"]):::tool
    APPLIES -->|"no, or any doubt"| ONDEV(["on-device verification"]):::tool

    classDef stage fill:#EEEDFE,stroke:#534AB7,color:#3C3489;
    classDef tool fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-dasharray:5 5;
    classDef structural fill:#F1EFE8,stroke:#5F5E5A,color:#444441;
```

Playbook-internal — for where branch review sits in the pipeline, see
[docs/pipeline/](../../pipeline/README.md).
