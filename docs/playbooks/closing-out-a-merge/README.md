# Closing Out a Merge

What follows a merged pull request, run by `/devcycle:merge`. It does what follows a merged pull request: updates the base branch, reports
where each issue stands, offers a short comment where one tells the reader something, cleans up the branches and
runs the steps the repo declares, each only after you approved its text.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — devcycle's guided cycle; `/devcycle:continue` also leads here
  once a cycle's branch has landed.
- Source: [`playbooks/closing-out-a-merge.md`](../../../playbooks/closing-out-a-merge.md) — what it does, step by step.
- Settings: [the declaration file](../../configuration/README.md) — how a repo says what else to run.
- Code: [`src/merge/`](../../../src/merge/) — what reads the pull request, keeps the approvals and makes the
  writes.
