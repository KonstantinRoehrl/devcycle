# closing-worktrees

The playbook behind the `close-worktrees` skill: it shows every worktree of a repo with its size,
item, pull request, open work and whether learn has read its sessions, and removes only the ones you
pick. It offers the worktrees whose pull request was merged at their last commit; any other that can
be removed needs a yes of its own, after you have seen what would be lost.

Before a worktree goes, what exists only there is saved into the main checkout: cycle records as the
plain folders learn reads, everything else as one `.tar.gz` that is unpacked again and compared file
by file. A link is not put in the archive: the `.json` beside it lists each link with its target, because
neither `tar` on Windows can store a junction. Git for Windows leaves junctions behind when it removes a
worktree, so they are unlinked afterwards, without following them. Installed packages, build output and temporary files are left
out, and named with their size.
Files that git ignores in a submodule or a nested checkout are saved too. Their uncommitted changes and
unpushed commits are not: they are named among what would be lost.

A commit that only a reflog holds, as an amend, a reset or an aborted rebase leaves it, is deleted with the
worktree. Each is named with its hash and subject before you pick and again in the report, unless it was on a
remote, as far as the remote-tracking reflogs tell; it does not keep a worktree from reading ready. A submodule keeps it from reading ready, also one removed again while the git folder
of the worktree still has its repository.

## How it fits

- Up: [the docs hub](../../README.md)
- Entry point: [`skills/close-worktrees/SKILL.md`](../../../skills/close-worktrees/SKILL.md) is the skill that loads this playbook.
- The command it runs: [`scripts/close-worktrees.mjs`](../../../scripts/close-worktrees.mjs), with its modules in [`src/worktree/`](../../../src/worktree/).
- Its counterpart: [opening-worktrees](../opening-worktrees/README.md), whose record of the copied files it reads.
- The done check it can run: [`done` in `.claude/devcycle-worktree.json`](../../configuration/README.md#the-worktree-setup-worktreeinclude-and-claudedevcycle-worktreejson).
