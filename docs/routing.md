# Routing — intent to entry point, and what each command may do

The single owner of the user-facing surface. No existing reference fits: `${CLAUDE_PLUGIN_ROOT}/references/config.md`
owns knobs, `references/model-routing.md` owns model routing,
`${CLAUDE_PLUGIN_ROOT}/references/delegation.md` owns who does the work once a
stage is running, and none of them maps a user's intent to an entry point or says what a command may
do before its first confirmation. The table covers skills as well as commands: a skill is `read-only` or `confirm-first`, and
`scripts/validate.mjs` fails a skill missing from the table. Every entry point appears exactly once. `scripts/validate.mjs`
fails the build when a command is missing from this table, when a row names no command or skill, when a
command is listed twice, when a `consequence` cell is not one of the classes below (or that list
is unreadable), when the classes below and the classes the script's own clauses act on disagree in
either direction, when a command's `consequence` disagrees with its `disable-model-invocation`
frontmatter, when a skill's `consequence` is anything but `read-only` or `confirm-first` (a skill carries no `disable-model-invocation`), when a `confirm-first` row names no justification in the prose below, or when a
command's own description names `read-only`, `side-effectful` or `confirm-first` and its row
assigns a different one. `resume` is not scanned: those three are hyphenated jargon that only ever
appear as a class claim, while `resume` is an ordinary verb a description may use without claiming
any consequence.

`consequence` is one of:

- `read-only` — never modifies the repo's source and starts no cycle; its writes are confined to
  its own report and the devcycle-owned records that same pass derives
  (`${CLAUDE_PLUGIN_ROOT}/references/config.md` § Doc tracking owns which of those are committed).
  Anything it writes beyond those — `review`'s PR comments and an assessment's issue drafts (filed
  only after the user confirms each), `doctor`'s filed issues, `maintain`'s findings-store branch
  and PR — is an opt-in step it confirms first, never automatic.
  Must **not** carry `disable-model-invocation`.
- `confirm-first` — may write, but takes no irreversible action before its first user
  confirmation. The deliberate exception class; each member names its justification below.
- `side-effectful` — writes before any confirmation gate. Must carry `disable-model-invocation`.
- `resume` — acts on existing state and must never be silently substituted. Must carry
  `disable-model-invocation`.

| intent | entry point | consequence | model-invocable |
| --- | --- | --- | --- |
| build a feature, fix a bug, refactor | `cycle` | confirm-first | yes |
| resume an interrupted cycle | `continue` | resume | no |
| stop a cycle now, at any stage, so it can resume later | `stop` | side-effectful | no |
| review a branch, a repo, or a file set | `review` | read-only | yes |
| assess a repo's longitudinal health over time | `maintain` | read-only | yes |
| check a branch's behaviour on the device | `verify` | read-only | yes |
| turn sessions and memory into landed rules | `learn` | side-effectful | no |
| profile cost, depth, model routing, config drift | `doctor` | read-only | yes |
| bootstrap devcycle in a repo | `onboard` | side-effectful | no |
| triage, fix, and reply to a PR's review comments | `reconcile` | confirm-first | yes |
| merge a pull request, or finish up after it was merged | `merge` | side-effectful | no |
| write up a problem, idea or finding as a verified issue | `write-issue` | confirm-first | yes |
| triage the open issue backlog into ordered, clustered work | `triage-issues` | read-only | yes |
| open a ready worktree for a parallel work item | `open-worktree` | confirm-first | yes |
| see which worktrees can go, and remove picked ones | `close-worktrees` | confirm-first | yes |

**`reconcile`'s justification.** Model-invocable by deliberate exception so a wrapper skill can
call the reconcile stage programmatically after a review lands. It makes no commit and posts no
reply before its first user confirmation, and it surfaces conflicting cycle state rather than
overwriting one. It earns its own verb rather than folding into `review` because the
call-site names the intent — reconciling an existing PR's comments, not producing new findings.

**`write-issue`'s justification.** Model-invocable by deliberate exception so a session that hits a
defect mid-task can offer the write-up when asked. It files, edits or comments on nothing before
the user confirms the shown draft and its target, and applies labels only with push access, asked
about in the same call.

**`open-worktree`'s justification.** Model-invocable so that asking for the next item in parallel,
or another skill, can open its checkout. In a repo without a setup it only looks before its first
question. In a repo already set up, the user's request names the item, it overwrites and removes
nothing, and the worktree and branch it makes can be taken back.

**`close-worktrees`'s justification.** Model-invocable so that a question about the parallel work, or
another skill, can show the board. It changes nothing before the user's pick, and it saves what exists only
in a worktree before it removes it.

**`cycle`'s justification.** Model-invocable by deliberate exception (`docs/design/README.md` §4
amendment 4, reversed 2026-07-24) so a wrapper skill can call the pipeline programmatically. It creates
no branch and makes no commit before its first user confirmation, and it surfaces a state-file
collision rather than overwriting one.

**`maintain` vs its neighbours.** `maintain` assesses a repository's longitudinal health — how
its abstractions and history trend over time — by running a whole-repo audit that stops at a
ranked findings document. Its abstraction and history lenses and its cross-pass memory are
behavioural today, so it reads the code across passes rather than only as it stands now; that is
what sets it apart from `review` (single-shot, the code as it stands now), from `doctor` (pipeline
cost, depth and model routing — not the code), and from `learn` (distilling sessions into landed
rules — not assessing the repo). Its cross-pass memory — the per-finding
`docs/devcycle/maintenance-findings/` store — is a devcycle-owned record of the kind the
`read-only` definition above admits, not a write outside one: a pass writes it only through the
playbook's step 7 — after a commit gate the user answers, on its own
`chore/maintenance-findings-<date>` branch in a worktree, pushed as a PR only on confirmation; or,
when doc tracking vetoes committing it, uncommitted in the checkout with no gate asked. Whether
that store is committed at all is the doc-tracking policy's call, never this class's (`${CLAUDE_PLUGIN_ROOT}/references/config.md` § Doc tracking, whose
`commit` cells `git check-ignore` can still veto).

**Naming.** Commands are verbs, playbooks are gerunds, agents are role nouns. One exception is
recorded: `doctor`, justified by `brew doctor` / `flutter doctor` / `npm doctor`.
