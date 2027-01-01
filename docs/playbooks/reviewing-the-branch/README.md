# Reviewing the Branch

The Branch review stage, between execution and on-device verification. It reviews everything the branch does against
the spec that ordered it, decides for each finding whether it gets a fix, and reviews
again while a medium or more serious finding was fixed and rounds remain. Every finding it leaves is listed with the reason.
You can say what to leave or to fix in addition for one review. It ends as resolved, resolved with what you accepted, or unresolved
and waiting for you.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — where branch review sits, between execution and
  on-device verification.
- Source: [`playbooks/reviewing-the-branch.md`](../../../playbooks/reviewing-the-branch.md) — what it does, step by step.
- Engine: [`reviewing-code`](../reviewing-code/README.md) — the shared engine this stage
  delegates engine selection and dispatch to.
