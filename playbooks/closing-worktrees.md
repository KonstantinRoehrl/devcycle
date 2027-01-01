# Closing worktrees

A board of every worktree of a repo, and the removal of the ones the user picks after what exists only there is saved.

## Boundaries

- Works in any git repo. It starts no cycle and creates, reads, or writes no `.devcycle/state.md`.
- The scan changes nothing, and nothing is removed, forgotten or discarded before the user picked it.
- Every step runs `node "${CLAUDE_PLUGIN_ROOT}/scripts/close-worktrees.mjs"`, which prints JSON. On `"ok": false`, report its `reason`; never do by hand what it refused.

## Board

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/close-worktrees.mjs" scan`. Show `worktrees` as a table: name, size, item (with its stage), pull request, `learned` (`yes`, `no` with the number of sessions, `no sessions`, `not known`) and verdict with its reasons.

| Verdict | Means |
| --- | --- |
| `ready` | its pull request was merged at this commit and nothing is open in it |
| `not-started` | no commit was made in it; it may be about to be worked in |
| `not-ready` | something would be lost or is unfinished |
| `blocked` | it cannot be removed now |

Below the table:

- for each `ready` one, from `only`: how much would be saved with its `largest` folders, and what is left out with its size; where `only` holds an `error`, say that it cannot be closed;
- one line each for `temporary` (checkouts of tools, never offered), `gone` (records whose folder is gone) and `archives` (saved earlier);
- that a running session is detected for Claude Code only: editors, shells and a session in another container that shares the Claude folder are not seen;
- when `recordsIgnored` is false, that saved files will show up in git's status of the main checkout.

Asked only for an overview, stop here.

## Pick

Ask one AskUserQuestion: remove the ready ones, only those that are ready and learned, or None. Leave the second choice out when it names the same worktrees as the first.

A worktree the user names that is `not-ready` or `not-started` gets a question of its own, with its `item`, its verdict and every line of `losses`. A `blocked` one is refused with its reason.

For each picked worktree:

- ask whether to save or leave its `credentials`;
- for each of `changedCopies` whose `main` is `unchanged`, ask whether to put the new version into the main checkout; name the others;
- name `leftOut` and `differs`; the user may leave out more files or folders;
- where `learned` is not `yes`, say that its sessions stay readable for learn after the removal.

## Done check

Only where `doneCheck` is set, and only for picked `ready` worktrees: run that command yourself in the worktree. Show a failure with its output, treat the worktree as not ready and ask whether to remove it anyway.

## Close

Write the answers to a scratch file and run `node "${CLAUDE_PLUGIN_ROOT}/scripts/close-worktrees.mjs" close --file <file>`, one worktree after the other:

```json
{"path": "<the row's path>", "fingerprint": "<the row's fingerprint>", "confirmed": true, "doneCheck": "passed",
 "leaveOut": ["<path>"], "copyBack": ["<path>"], "credentials": "save"}
```

Leave out what does not apply. `"confirmed"` is the user's yes to that worktree's own question. `"doneCheck"` is `passed` or `failed`, and `"credentials"` is `save` or `leave`.

A refusal stops only that worktree. Where it carries `now`, the worktree changed since the board: show the new facts and ask again. Where it carries `saved`, say where the saved files are.

## Gone records and saved archives

Offer them in a question of their own, never with the worktrees. Name each gone record's `stranded` commits and each offered archive's `unread` files in it. A locked record stays.

- `close-worktrees.mjs forget --path '<path>'`, with `--confirmed` once the user accepted its stranded commits;
- `close-worktrees.mjs discard --file '<file>'`.

Single-quote each path, as `playbooks/opening-worktrees.md` § Create says.

## Report

Per removed worktree: what was saved, where and how large, what was put back and left out, and its branch with the commit, or why the branch stays. Then each refusal with its reason.
