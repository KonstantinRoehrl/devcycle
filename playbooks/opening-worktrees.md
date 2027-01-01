# Opening worktrees

Sets up a ready checkout for one parallel work item: a worktree and branch at the integration branch as the remote has it now, the repo's declared local files, installed dependencies, and an opening prompt for the session that will work there.

## Boundaries

- Works in any git repo, whether or not devcycle ever ran there. It starts no cycle and creates, reads, or writes no `.devcycle/state.md`.
- It overwrites no file and removes no worktree or branch, one that it only half finished included.
- In the repo it writes only the two setup files, after a yes, and never commits them.
- Every step runs `node "${CLAUDE_PLUGIN_ROOT}/scripts/open-worktree.mjs"`, which prints JSON. On `"ok": false`, report its `reason` and stop; never do by hand what it refused.
