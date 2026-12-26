# Lessons

## planning

- When a task changes behaviour, grep docs/, CONTRIBUTING.md and README.md for the old statement and list every hit in that task's Files; do not give the docs a separate task in the same wave. [novel:behaviour-docs-left-out-of-task-files]

## execution
- Bash sandbox blocks mkdtemp on default TMPDIR -- point TMPDIR at an out-of-repo directory for tests (repo-local trips git-aware fixtures). [novel:tmpdir-sandbox-blocks-mkdtemp]
- Instruct the implementer to verify the brief against the code rather than trust it; three consecutive dispatches caught a coordinator error that way. [novel:implementer-verifies-brief-against-code]
- Review against the source docs, not the plan's or brief's framing of them. [first-round-clean-accept]
- Have the task reviewer re-run the whole gate, recompute reported counts and mutation-test the fix instead of trusting the report; re-execution caught what reading it did not. [novel:reviewer-reexecutes-claims-instead-of-trusting-report]
- When a task replaces what a probe, gate or helper runs, or adds an importer to a shared helper, grep docs, CONTRIBUTING and source comments for the old name before finishing. [novel:replaced-mechanism-leaves-stale-name-in-docs-and-comments]
- Keep checkout, worktree add, apply and the shelve verb out of implementer briefs (the dispatch is denied them); for a revert-and-restore, say read git show HEAD:<path> and write it back. [novel:hook-denied-git-verbs-in-dispatch-briefs]
- When a brief forbids staging, have the coordinator stage a tracked-file deletion (git rm) before the after-capture; an implementer cannot stage, and tests that list tracked files read the missing path. [novel:tracked-deletion-by-no-stage-brief-reds-git-ls-files-test]
- The Bash tool runs zsh here: quote every glob (`--include='*.mjs'`), and keep a command or a list of paths in an array, because zsh does not split an unquoted variable. [novel:zsh-unquoted-glob-and-unsplit-variable]
- For a before/after comparison, copy the whole base with `git archive <ref> | tar -x -C <temp dir>`, never chosen files, since a missing module makes every base run crash; tests that call git need a worktree from the coordinator instead. [novel:partial-base-copy-voids-comparison]
- Plan a new script together with its first non-test importer or stage call, and before removing a stage call grep for the script's other callers, because golden-path fails any script that nothing runs. [novel:new-or-orphaned-script-reds-reachability-legs]
- In zsh write "${ref}:path" with braces: $ref:hooks/x silently becomes .ooks/x because the colon applies a modifier, even inside double quotes. [novel:zsh-colon-after-variable-applies-modifier]
- Chain a commit or push to the gate with &&, and never pipe the gate into another command. [novel:exit-status-lost-through-shell-pipe]

## finish
- While the version is below 1.0.0, title a breaking change without `!` and name the break in the PR body, because `!` would release v1.0.0. [novel:breaking-marker-would-cut-a-major-release]
- Write the PR title and body in full, and mark it ready, before waiting on CI: every later edit cancels the run and blocks the merge until a new one passes. [novel:pr-body-edit-restarts-ci-and-blocks-merge]
