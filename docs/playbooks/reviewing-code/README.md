# Reviewing Code

The review engine that `/devcycle:review`, `/devcycle:maintain`, the Audit stage and the branch review share. It
splits the criteria over fresh reviewers that only read, has one more reader try to refute what they found, and
ranks what is left. For a branch by someone else, the rules it is judged by come from the base branch, and nothing
from that branch is run. These are instructions to the reviewers, not a technical block: nothing stops a reviewer that ignores them.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — where the Audit stage sits.
- Source: [`playbooks/reviewing-code.md`](../../../playbooks/reviewing-code.md) — what it does, step by step. The criteria interview and the rules for a branch that is not yours are in
  [`references/audit-run.md`](../../../references/audit-run.md), which only an audit run loads.
- Other callers: [`playbooks/maintaining-the-repo.md`](../../../playbooks/maintaining-the-repo.md)
  wraps this engine for `/devcycle:maintain`; standalone
  [`commands/review.md`](../../../commands/review.md) runs it directly, outside any cycle.
- Respond side: [`receiving-review`](../receiving-review/README.md) — the **respond** arm of the
  write-back path, where `/devcycle:reconcile` answers a PR's own review comments.
