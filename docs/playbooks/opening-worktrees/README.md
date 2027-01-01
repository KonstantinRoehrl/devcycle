# opening-worktrees

The playbook behind the `open-worktree` skill: it sets up a ready checkout for a parallel work item.
The first time in a repo it looks at what a fresh worktree would lack, asks once what to copy, where
the worktrees go, which branch they start from and what installs their dependencies, shows the real
file list, and writes that setup only after you say yes. Then, for each item, it creates the branch
and worktree from the freshly fetched base (in a repo with no remote, the local one, and it says so),
copies the declared files, runs the install commands and
hands back the path, the declared files it did not copy, any overlap with other worktrees (and any it
could not check) and an opening prompt.

## How it fits

- Up: [the docs hub](../../README.md)
- Entry point: [`skills/open-worktree/SKILL.md`](../../../skills/open-worktree/SKILL.md) is the skill that loads this playbook.
- The command it runs: [`scripts/open-worktree.mjs`](../../../scripts/open-worktree.mjs), with its modules in [`src/worktree/`](../../../src/worktree/).
- The two files it writes: [`.worktreeinclude` and `.claude/devcycle-worktree.json`](../../configuration/README.md#the-worktree-setup-worktreeinclude-and-claudedevcycle-worktreejson).
