# Merging a Pull Request

What `/devcycle:merge` runs first. It checks whether an open pull request is ready, lists everything it still
needs when it is not, asks once, merges the commit it checked and then does what follows a merge. For a pull
request that is already merged it goes straight to that last part.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — devcycle's guided cycle; `/devcycle:continue` offers the merge
  once a finished cycle's pull request is ready.
- Next: [closing out a merge](../closing-out-a-merge/README.md) — what follows the merge.
- Source: [`playbooks/merging-a-pull-request.md`](../../../playbooks/merging-a-pull-request.md) — what it does, step by step.
- Code: [`src/merge/`](../../../src/merge/) — `merge-check.mjs` reads GitHub, judges readiness and prints the
  merge line the session runs.
