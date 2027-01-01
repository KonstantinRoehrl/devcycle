---
name: open-worktree
description: "Set up a ready git worktree for a parallel work item in any repo — branch cut from the freshly fetched integration branch, the repo's declared local files copied, dependencies installed — and hand back its path and an opening prompt. Use when asked to open a worktree, or to start an item, issue or triage cluster in a separate checkout."
---

# open-worktree

Open a checkout in which a fresh session can start on one item at once.

Follow `${CLAUDE_PLUGIN_ROOT}/playbooks/opening-worktrees.md`. It starts no cycle and writes no state file.

Report per `${CLAUDE_PLUGIN_ROOT}/references/output.md`.
