# Onboarding a Repo

What `/devcycle:onboard` runs. It reads a repo's real build, test and lint commands from its own files, writes them into
`CLAUDE.md`, and proposes a permission allowlist that it writes only once you confirm.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — devcycle's guided cycle; `onboard` sits outside
  it as a standalone entry point.
- Source: [`playbooks/onboarding-a-repo.md`](../../../playbooks/onboarding-a-repo.md) — what it does, step by step.
