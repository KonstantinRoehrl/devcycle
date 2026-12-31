# Reviewing the Branch

The Branch review stage, between execution and on-device verification. It reviews everything the branch does against
the spec that ordered it, fixes what the [`reviewFixes`](../../configuration/README.md) setting selects, and reviews
again while a critical or high finding was fixed. It ends as resolved, resolved with what you accepted, or unresolved
and waiting for you.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — where branch review sits, between execution and
  on-device verification.
- Source: [`playbooks/reviewing-the-branch.md`](../../../playbooks/reviewing-the-branch.md) — what it does, step by step.
- Engine: [`reviewing-code`](../reviewing-code/README.md) — the shared engine this stage
  delegates engine selection and dispatch to.
