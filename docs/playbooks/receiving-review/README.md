# Receiving a Review

What `/devcycle:reconcile` runs. It turns a pull request's review comments into fixes and replies: it checks every claim
against the code first, asks before it fixes, and asks once more before it posts replies and closes threads.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — devcycle's guided cycle; `reconcile` sits
  outside it as a standalone entry point.
- Source: [`playbooks/receiving-review.md`](../../../playbooks/receiving-review.md) — what it does, step by step.
- Contract: [`references/review-comments.md`](../../../references/review-comments.md) — the
  taxonomy, the comment→finding mapping, and the reply and comment-body contracts this stage names
  and never restates.
- File side: [`reviewing-code`](../reviewing-code/README.md) — the **file** arm of the write-back
  path, where a `/devcycle:review` audit run files its findings onto the same PR.
