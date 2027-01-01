# opening-worktrees

The playbook that sets up a ready checkout for a parallel work item. It looks at what a fresh
worktree of the repo would lack, asks once what to copy, where the worktrees go, which branch they
start from and what installs their dependencies, shows the real file list, and writes that setup
only after you say yes.

## How it fits

- Up: [the docs hub](../../README.md)
- The command it runs: [`scripts/open-worktree.mjs`](../../../scripts/open-worktree.mjs), with its modules in [`src/worktree/`](../../../src/worktree/).
- The two files it writes: [`.worktreeinclude` and `.claude/devcycle-worktree.json`](../../configuration/README.md#the-worktree-setup-worktreeinclude-and-claudedevcycle-worktreejson).
