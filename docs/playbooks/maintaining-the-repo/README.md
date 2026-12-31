# Maintaining the Repo

What `/devcycle:maintain` runs. It assesses how a repository's code and structure develop over time and writes a ranked
findings document. It remembers findings between passes, folds in the open GitHub issues, and changes no code.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — devcycle's guided cycle; `maintain` sits
  outside it as a standalone entry point.
- Source: [`playbooks/maintaining-the-repo.md`](../../../playbooks/maintaining-the-repo.md) — what it does, step by step.
- Engine: [`reviewing-code`](../reviewing-code/README.md) — the review engine this playbook
  wraps rather than duplicates; see that page for the lens-charter and lens-dispatch mechanics.
