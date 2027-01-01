# Commit convention — deriving and recording this repo's own commit-message rules

The single owner of how a devcycle-driven commit's subject matches the target repo's own
conventions. Every committing path derives them once, before its first commit;
`playbooks/finishing-the-cycle.md` names this file when a PR title needs the same
match.

## Deriving the convention

Before the run's first commit, alongside the branch check `references/branch.md` owns:

1. Read the repo's own convention docs. The list of what to check is owned by
   `playbooks/reviewing-code.md`'s "Inventory the repo's own conventions before
   reaching for generic advice" bullet (step 1, Discovery) — read it there and follow it.
2. Run `git log --oneline -15` on the target repo.
3. From both, derive: the allowed commit types, scope casing (lowercase, kebab-case, or
   none), subject phrasing (imperative vs. descriptive), ticket-ID encoding (if any), and
   any type the team demonstrably avoids (e.g. a repo whose last 15 commits contain no
   `feat` despite feature-sized changes is avoiding it deliberately, not by accident).
4. When no convention doc exists and history is uninformative (a fresh repo, fewer than 3
   commits), fall back to plain Conventional Commits with no repo-specific restriction.

## Recording the derivation

With a ledger, record it once, at the top of `.devcycle/ledger.md`, as a `Commit-convention:` preamble
line alongside the existing `Plan:` / `Branch:` lines — never in
`.devcycle/state.md`, which is cycle-shaped, not commit-shaped. Example:

```
Commit-convention: types fix/feat/chore/docs/refactor/perf/test/build/ci; no scope; imperative subject; no feat avoided (derived from CONTRIBUTING.md + git log)
```

Every commit for the rest of the run's execution and finish stages matches this line; a
task whose natural type conflicts with it (e.g. the repo avoids `feat` and the change is
feature-sized) uses the nearest allowed type and never invents one outside the derived
set.

## Scoping the commit

The single owner of how any devcycle-driven commit is scoped, cited by every playbook that commits.

Every commit is scoped by an explicit pathspec naming exactly the files this run authored
— `git commit -- <the file list>` — never `git add -A` and never a bare `git commit`,
which ships whatever else the checkout happened to have staged. Concurrent implementers
have in-flight edits elsewhere in the tree, and the index picks up entries from their
`git add -N` calls, so an unscoped commit sweeps another task's work into this one's.

The pathspec names source files and nothing else: evidence files under
`.devcycle/evidence/` stay out of it. Target repos are told to gitignore `.devcycle/`
(README), so naming an ignored, untracked evidence path in a pathspec aborts the whole
commit with "pathspec did not match any file known to git". Evidence files are
working-tree artifacts a reviewer reads from the checkout, not history.

## The task commit

`playbooks/executing-waves.md` commits each accepted task, green gate included, with
`node "${CLAUDE_PLUGIN_ROOT}/src/execute/task-commit.mjs" --run <id> --task <id> --plan <path> --test-cmd "<cmd>" --subject "<subject>" [--trailers "<Key: value lines>"] [--narrow-test-cmd "<cmd>" | --book-held]`.
Its `task-next.mjs` call runs `task-verdict.mjs` with the subject, so an accepted verdict commits in
that process; the script alone is the route for calling again and for a review loop the user decided.
`--narrow-test-cmd` and `--book-held` are for the script called alone after a held gate; what they
write is `references/ledger.md` § Task scripts'.
A task with an `**Untracked output:**` line gets no commit; what the script records instead is that
section's too.
It commits the task's changed `**Files:**` under § Scoping the commit with the subject as given, and
adds `Devcycle-Task: <run-id>/<task-id>` to git's trailer block after any `--trailers` the convention
carries, such as `Co-Authored-By:`. A trailer, because the subject is the repo's convention; the run
id, because task numbers repeat across cycles on one branch. A re-run that finds a commit since the
branch cut carrying the trailer and touching only the task's files proves it unless its gate capture
already does, then appends the ledger and run-record lines it lacks instead of committing again. It
refuses (exit 2) a task with no open accept (a red gate closes one) unless the user decided its
review loop later, and returns `needs-user` without running the gate while that loop awaits the user. Its refusal message names
the `task-<n>-review` token a decision line needs.
