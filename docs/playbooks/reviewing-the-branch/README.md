# Reviewing the Branch

The pipeline's branch-review stage: the gate between execution and finishing, one review of
everything the branch does against the spec that ordered it, before on-device verification.

This stage takes just three inputs from the execution handoff — the branch, the spec path, and
the ledger path — and delegates the engine in full to `reviewing-code` (below): the single engine's lenses, where a
matched risk signal is named and how every lens is shown the branch's diff (both that playbook's § 3) are
all that engine's rules, restated nowhere here. The first review runs them as written; every re-review runs one
combined reviewer holding every charter of the first, then the refuter. The report's `Risk:` line says whether the risk scan asked for extra lenses and what the answer
was, and in a cycle the stage records the engine that actually ran in the run
record. What this stage owns instead is its own
**spec-compliance layer** (every requirement the spec states is checked against the whole
branch, not just the diff, and the ledger is cross-checked so every committed task is on the
branch and nothing on the branch lacks a ledger trail; for a task recorded without a commit, its
untracked output file must exist instead) and its **findings loop**: round 1
reviews the whole branch, and only a blocking (`critical`/`high`) finding opens another round. Which findings are
fixed is the [`reviewFixes`](../../configuration/README.md) setting, or what you name for one review: by default
blocking and `medium` ones without a question, and under `ask` what you choose once the round is judged. There is one
fix implementer for each group of findings that share files
([`scripts/lens-results.mjs`](../../../scripts/lens-results.mjs) prints the groups and their number first), and every
finding left out is carried over and listed with the reason. A blocking finding your choice leaves unfixed is asked
about: have it fixed, or accept it as a known leftover. A `medium` finding gets one fix, also in the last round; one a
re-review still finds is carried over. At the cap with a blocking finding open, nothing of that round is fixed until you grant another
round, and its `medium` findings are listed. The coordinator commits each group's fix, then the round's last commit is proven by one whole
gate ([`scripts/fix-round-gate.mjs`](../../../scripts/fix-round-gate.mjs)). A round that had a blocking finding
also gets a narrow re-review of the fix diff and the previous round's findings, beside that gate. A red gate that
a blocking fix caused opens that finding again, with a new fix group, and the ledger records which, so a resumed
review still fixes it; any other red is repaired by one agent with no reviewer, until
the script says to stop and you decide whether to grant one more repair. The loop is bounded by a per-cycle round
cap tracked through `.devcycle/ledger.md`'s `review-round` events. Findings folded in from a `code-review` run
you started yourself get a reference, a verdict and a re-check like a lens's own. A `medium` finding
you ask to leave is carried over: it is not brought back and no longer counts as open. A round that dies stays spent, and the
next round runs only the lenses and refutations missing from `.devcycle/review/round-<d>/`. A review
cut off among its fixes finishes them first, without spending a round, even when no re-review follows,
except at the cap with a blocking finding open. The cap bounds effort, never truth — it never converts an
outstanding blocking finding into a pass.

The stage ends in exactly one of three verdicts: `resolved` (no blocking findings open, and the gate green
where a fix was committed; residue is carried over), `exhausted-with-residue` (the same, with a blocking finding you
accepted among the residue) or `exhausted-unresolved`, at the cap with a blocking finding open, after a last round
that died, or with a blocking finding left unfixed and no answer from you (the stage stops and reports the outstanding findings for a user decision, never proceeding to
on-device or finishing). Refuted findings never block, and the report lists them with their reasons; it also
marks each fix that only the gate proved, with no reviewer reading it.

On `resolved` or `exhausted-with-residue` it also decides where the cycle goes next. It skips on-device only when two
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
accDescr: Playbook-internal flowchart of the branch-review findings loop, from round 1's whole-branch review through one fresh implementer for each group of findings the reviewFixes setting or the user selects, and one whole gate on the round's last commit. A round with a blocking finding also gets a narrow re-review by one combined reviewer, and at the round cap an open blocking finding ends in exhausted-unresolved. A blocking finding the choice leaves unfixed is fixed after all, accepted by the user, or ends in exhausted-unresolved. A round with no blocking finding to fix ends on a green gate with no re-review. The review then ends in exhausted-with-residue when the user accepted a blocking finding, and in resolved otherwise. A red gate that no blocking fix caused is repaired without a reviewer. On resolved or exhausted-with-residue, the stage skips on-device straight to finish when no checklist exists and nothing renders, and goes to on-device otherwise.
---
flowchart TD
    R1("Round 1 — review the whole branch"):::stage
    R1 --> OPEN{"findings to fix, or a blocking one left out?"}:::stage
    OPEN -->|no| ACC{"a blocking finding accepted as a leftover?"}:::stage
    ACC -->|no| RESOLVED[("verdict: resolved")]:::structural
    ACC -->|yes| RESIDUE[("verdict: exhausted-with-residue")]:::structural
    OPEN -->|yes| CAP{"round cap reached, with a blocking finding open?"}:::stage
    CAP -->|yes| EXHAUSTED[("verdict: exhausted-unresolved — stop for a user decision")]:::structural
    CAP -->|no| LEFT{"blocking finding left out by choice?"}:::stage
    LEFT -->|"yes, no answer"| EXHAUSTED
    LEFT -->|"accepted, nothing to fix"| RESIDUE
    LEFT -->|"no, or answered"| FIX("One fresh implementer per file group; coordinator commits each fix"):::stage
    FIX --> GATE("One whole gate on the round's last commit"):::stage
    GATE -->|"red, not from a blocking fix"| REPAIR("Repair by one agent, no reviewer — ask at the script's limit"):::stage
    REPAIR --> GATE
    GATE -->|"green, no blocking finding fixed"| ACC
    GATE -->|"a blocking finding was fixed, or its fix turned the gate red"| RN("Round N — one combined reviewer over the fix diff and the earlier findings, beside the gate"):::stage
    RN --> OPEN
    RESIDUE --> APPLIES
    RESOLVED --> APPLIES{"checklist: none and nothing renders?"}:::stage
    APPLIES -->|"yes — on-device skipped"| FINISH(["finish, after one boundary: continue or clear"]):::tool
    APPLIES -->|"no, or any doubt"| ONDEV(["on-device verification"]):::tool

    classDef stage fill:#EEEDFE,stroke:#534AB7,color:#3C3489;
    classDef tool fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-dasharray:5 5;
    classDef structural fill:#F1EFE8,stroke:#5F5E5A,color:#444441;
```

Playbook-internal — for where branch review sits in the pipeline, see
[docs/pipeline/](../../pipeline/README.md).
