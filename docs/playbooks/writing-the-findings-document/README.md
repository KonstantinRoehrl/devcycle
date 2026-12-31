# Writing the Findings Document

The last step of an audit run and of a `/devcycle:maintain` pass. It writes the ranked findings to `docs/audits/`, says
what was not covered, and stops for you to pick. On a branch with an open pull request it can also file the findings there.

## How it fits
- Up: [`reviewing-code`](../reviewing-code/README.md) — the review engine whose audit runs and
  `/devcycle:maintain` passes end here.
- Source: [`playbooks/writing-the-findings-document.md`](../../../playbooks/writing-the-findings-document.md)
  — what it does, step by step.
- Other callers: [`maintaining-the-repo`](../maintaining-the-repo/README.md) reaches this playbook
  through `reviewing-code`.
