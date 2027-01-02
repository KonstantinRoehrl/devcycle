# Closing worktrees

A board of every worktree of a repo, and the removal of the ones the user picks after what exists only there is saved.

## Boundaries

- Works in any git repo. It starts no cycle and creates or writes no `.devcycle/state.md`.
- The scan changes nothing, and nothing is removed, forgotten or discarded before the user picked it.
- The scan and every removal run `node "${CLAUDE_PLUGIN_ROOT}/scripts/close-worktrees.mjs"`, which prints JSON. On `"ok": false`, report its `reason`; never do by hand what it refused.
- In a command, single-quote each path, writing a `'` inside one as `'\''`.

## Board

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/close-worktrees.mjs" scan`. Show `worktrees` as a table: name, branch (`none` on a detached HEAD), size, item (with its stage), pull request (`not known` where `pullRequestKnown` is false), `learned` (`yes`, `no` with the number of sessions, `no sessions`, `not known`) and verdict with its reasons. Where `doneCheck` is set, write `ready` as "ready if its done check passes".

| Verdict | Means |
| --- | --- |
| `ready` | its pull request was merged at this commit and nothing is open in it |
| `not-started` | no commit was made in it; it may be about to be worked in |
| `not-ready` | something would be lost or is unfinished |
| `blocked` | it cannot be removed now |

Below the table:

- for each one with `only` (a blocked one has none): how much would be saved with its `largest` folders, and what is left out with its size; where `only` holds an `error`, say that it cannot be closed. A left-out entry with `files` stands for that many files in its `path` (`.`: at the root). Of a nested git checkout named there, the files git ignores in it are still saved;
- for each one with `stranded`, `ready` ones included: each commit's hash and subject. Removing it deletes them;
- one line each for `temporary` (checkouts of tools, never offered), `gone` (records whose folder is gone) and `archives` (saved earlier);
- that a running session is detected for Claude Code only: editors, shells and a session in another container that shares the Claude folder are not seen;
- when `recordsIgnored` is false, that saved files will show up in git's status of the main checkout.

Asked only for an overview, stop here.

## Pick

Ask one AskUserQuestion: remove the ready ones, only those that are ready and learned, or None. Leave the second choice out when it names the same worktrees as the first.

A worktree the user names that is `not-ready` or `not-started` gets a question of its own, with its `item`, its verdict, every line of `losses`, and how much would be saved with its `largest` folders. For a `not-started` one also name what was prepared there: the files git does not hold, less what is left out (`git -C '<path>' status --porcelain --ignored` lists them; look into each folder it names). A `blocked` one is refused with its reason.

For each picked worktree:

- ask whether to save or leave its `credentials`, naming each;
- for each of `changedCopies` whose `main` is `unchanged`, ask whether to put the new version into the main checkout; name the others;
- name `leftOut` and `differs`; the user may leave out more files or folders;
- where `learned` is not `yes`, say that its sessions stay readable for learn after the removal.

## Done check

Only where `doneCheck` is set, and only for picked `ready` worktrees: run that command yourself in the worktree. Show a failure with its output, treat the worktree as not ready and ask whether to remove it anyway.

## Close

Write the answers to a scratch file and run `node "${CLAUDE_PLUGIN_ROOT}/scripts/close-worktrees.mjs" close --file <file>`, one worktree after the other:

```json
{"path": "<the row's path>", "fingerprint": "<the row's fingerprint>", "confirmed": true, "doneCheck": "passed",
 "leaveOut": ["<path>"], "copyBack": ["<path>"], "credentials": "save", "credentialsShown": ["<path>"]}
```

Leave out what does not apply. `"confirmed"` is the user's yes to that worktree's own question. `"doneCheck"` is `passed` or `failed`, and `"credentials"` is `save` or `leave`. `"credentialsShown"` is the row's `only.credentials`, required whenever that list is not empty.

A large worktree takes minutes, and a killed close can leave half an archive or worktree: run it with `run_in_background` and the longest timeout the tool allows, and wait for it to end.

A refusal stops only that worktree.

- Where it carries `now`, what you showed no longer holds: run `scan` again and ask that worktree's questions anew from its new row.
- Where it carries `saved`, those files may be the only copy: say where they are, `.json` included.
- Where it carries `copiedBack`, say that the main checkout already has the new version of those files.
- Where its reason says git dropped its record of the worktree, a new scan no longer lists it: tell the user what the reason says is left to delete by hand.

## Gone records and saved archives

Offer them in a question of their own, never with the worktrees. Name what only each gone record holds (`stranded`: commits, stashes, or what cannot be read). For each offered archive with `unread`, say how many files exist only in it, with its `folders` and their counts, and that the file at `list` names each. A locked record stays.

- `close-worktrees.mjs forget --path '<path>'`, with `--confirmed` once the user accepted losing what its `stranded` names;
- `close-worktrees.mjs discard --file '<file>'`.

## Report

Per removed worktree: what was saved, where and how large, what was put back and left out, its branch with the commit, or why the branch stays, and the `stranded` commits deleted with it. Name `saved.links` as links only the archive's `.json` holds, and a `leftBehind` folder as the user's to delete. Then each refusal with its reason.
