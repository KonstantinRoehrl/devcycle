# Decision log

Dated records of decisions that changed the project's course, so older docs that predate a
reversal have somewhere to point. Newest first. Each entry: the decision, why, and what it
supersedes. Historical documents (the dry-run report, platform notes, the founding spec)
are evidence of their moment — they get a forward pointer here, never a rewrite.

## 2027-01-02 — Doctor shows Claude Code's own cost total beside its own, and the report limit rises to 320 lines (#688)

**Decision:** doctor reads the last `cost-state` entry of each session's transcript and prints its total beside doctor's own figure, with the difference as "not explained". Doctor keeps pricing every request itself. The text report's limit rises from 300 to 320 lines (#695), because the worst case had 293 and the section and its two warnings need about 21.

**Why not take Claude Code's total as the figure:** the entry has no stage, agent or time, appears only when a session ends, and its format is internal. Two separate figures also show an error in either: the first comparison found the Haiku 5.5 price below.

**Rejected:** scaling doctor's split to Claude Code's total, which charges the unexplained part to stages that did not cause it and hides pricing errors. One line in the appendix, which is easy to miss.

**Not counted:** advisor calls. The advisor was removed (#726), so its cost in old sessions stays in "not explained".

**What would retire the section:** Claude Code recording cost per request, which doctor could then read instead of computing it.

**Supersedes:** in 2026-12-30 — The doctor text report is capped at 300 lines, only the 300-line limit and, for the sessions this section lists, that per-session rows are `--json` only.

## 2027-01-02 — Haiku 5.5 is priced by prompt length (#688)

**Decision:** a price row may carry a long-prompt tier, and a request above its limit pays that tier whole, cache reads and writes included. Only Haiku 5.5 has one: above 100,000 prompt tokens it costs five times as much (the pricing page, read 2027-01-02).

**Effect:** in the session with the largest gap, doctor's Haiku figure rises from $12.18 to $58.16, against Claude Code's $58.25. Reports over past Haiku sessions rise. Cost rows already written keep their dollars.

**Where the request length is unknown:** a stored row that holds the sum of several long requests is no longer repriced, since either price would be a guess. A reset cost recorded on Haiku 5.5 is not converted to another model. The planning estimate keeps the lower tier.

**Supersedes:** the flat Haiku 5.5 price of 2026-10-27.

## 2027-01-02 — A deny-listed username is advisory in the local-only screen and can never be allowed (#544)

**Decision:** a deny-list line may read `<sha256> identity`, and the shipped username line does. A `--dir` screen run with `--advisory-identity` reports such a hit without failing. Every other screen fails on it. `--allow-found-terms` never records it, a stored allowance for it is ignored, and `--own-repo`'s single-term count leaves it out. A second word other than `identity` leaves the line an ordinary deny term.

**Why:** `.devcycle/` holds absolute home paths, so the username in them made the screen fail on every run, and with the repo's own name beside it the allowance was refused too. Recording a username would have let a later outbound draft pass with it.

**Rejected:** deriving the username from the machine at run time (a larger change than the failure needs); confirming each found term separately (more prompts on a screen that should be quiet).

**Supersedes:** in the 2026-11-13 #430 entry, "exactly one distinct deny-listed term" now counts terms other than usernames; and the rule in the header comment of `scripts/redaction-check.mjs`, "deny-listed terms are never downgraded", has this one exception.

## 2027-01-01 — A commit only a reflog holds is named, and does not keep a worktree from reading ready (#895)

**Decision:** a commit that only a reflog holds and that the removal would delete is listed with its hash and subject before the pick and in the report. It covers the worktree's HEAD reflog, its own `refs/worktree/*`, the reflog of the branch that close deletes, and every reflog in a submodule or nested checkout. A commit that a remote-tracking reflog names was on a remote, so it was never unpushed and is not listed as one a reflog holds. The verdict stays what the other rules make it.

**The user decided** this: an amend, a reset or an aborted rebase is ordinary work, so it must be visible and must not take the worktree out of "remove the ready ones".

**Supersedes:** "N commits are held only by its reflog" as a reason for not ready, in the #895 build before its release.

**Unchanged:** unpushed commits on a branch, commits on no remote and stashes in a nested checkout still make a worktree not ready.

## 2027-01-01 — `close-worktrees`: a board of the worktrees, and a removal that saves first (#895)

**Decision:** a fourth standalone skill shows every worktree with its verdict and removes only the picked ones. One script call closes one worktree: compare with what was shown, save what exists only there, unpack the archive and compare every file, look again, then `git worktree remove`.

**Why:** removing worktrees by hand lost files. git deletes ignored files without a word, and misses edits in files it was told not to report.

**Links:** the archive holds regular files only, and each link is listed with its target in the `.json` beside it, on every system. Neither tar on a Windows runner can store a junction: GNU tar unpacks a copy of the target and bsdtar an empty folder (probed 2027-01-02). The user chose this over a second path for Windows alone. A link is recreated by hand. Git for Windows also reads through a junction when it lists files, and leaves it and the folders above it behind on removal while reporting success (same probe). So the junction is what gets listed, and after git succeeds the leftover links are unlinked, never followed, with the folders that then hold nothing.

**The user decided:** "not started" is its own verdict and never ready, against the issue's text; a not-ready or not-started worktree needs a second yes, and one that is main, current, locked or in use is refused; cycle records become the plain folders learn reads, everything else one `.tar.gz`; files are left out by kind, never by size; the local branch is deleted only when a pull request was merged at exactly its commit.

**Rejected:** separate save and remove calls with a receipt (two calls for the same guarantee); a holding folder emptied later (frees no disk until then); a playbook running git and tar itself (how files were lost); proving a merge from content without `gh` (an unknown pull request must never read as ready).

**Exception to the 2026-12-19 import direction:** `src/worktree/` reads the drive lock through `src/execute/drive-lock.mjs`, while `src/execute/commit-proof.mjs` imports `src/worktree/` (#606), so the two domains import each other.

**Departures from the plan:** hidden edits are found by hashing the flagged files, not by `diff-files` on a copied index, because the copy's newer time made git miss a same-size edit. A folder that cannot be read refuses the removal, also after a second yes.

**Given up:** editors, shells and a session in another container are not detected. Content staged in git but different from the file on disk is not saved separately. Anything written between the second look and git's deletion is lost.

**Unproven:** the walk through the skill in a live session; GNU tar and Windows `tar.exe` with a NUL-separated list are shown only as far as CI runs them.

**Retires:** when Claude Code saves a worktree's ignored files before its own cleanup.

budget: context-budget.json playbooks/closing-worktrees.md 5842
budget: context-budget.json skills/close-worktrees/SKILL.md 1382

## 2027-01-01 — An eleventh command merges a pull request after one yes, and runs only follow-up steps whose text you approved (#892)

**Decision:** `/devcycle:merge [<PR number>]` checks an open pull request, lists everything it still needs, asks once and merges the commit it checked. `src/merge/merge-check.mjs` only prints the `gh pr merge` line, and the session runs it, so that a permission rule on `gh pr merge` sees it. `gitPolicy` does not limit the merge: it bounds what a cycle does by itself, and the merge is a command only you start, with its own yes. For a merged pull request, and after a merge, it updates the base, reports the issues, cleans up the branches and the cycle's records, and runs the steps a repo declares in `.claude/devcycle-after-merge.json`. A step runs only after the user approved its exact text on this machine. The command ceiling is 11. `/devcycle:continue` and the merged gate lead into the same playbooks.

**Why:** most cycles are closed before the pull request is merged, and a pull request without a cycle has no other way in.

**Rejected:** the script merging by itself (no permission rule sees the call); auto-merge (merges a commit nobody checked); the REST merge call (a second form of the same write that a rule on `gh pr merge` misses); a repo skill with a fixed name as the declaration (one approval for everything, nothing another stage can read); steps kept only on the user's machine (not shared); a marked section in CLAUDE.md or CONTRIBUTING.md (loads in every session, asks again on any wording change); trusting the whole folder once (a changed step would not ask again); a hidden marker in the posted comment (a comment a person wrote would not count).

**What the approval does not prevent:** what an approved command or text loads or calls in turn.

**What would retire it:** Claude Code approving repo-supplied steps by their content.

budget: context-budget.json commands/merge.md 4661
budget: context-budget.json playbooks/merging-a-pull-request.md 4342
budget: surface-budget.json surfaceTotal 9654
budget: context-budget.json playbooks/closing-out-a-merge.md 8635
budget: surface-budget.json allHopsBytes:playbooks/planning-waves.md 164854

## 2027-01-01 — Doctor and the depth probe move to `src/measure/`, and doctor is split by job (#603)

**Decision:** 12 measurement scripts live in `src/measure/`, and the prices and depth bands in `src/core/pure/`, because planning, execution, settings and the hooks module all read those two and neither needs Node. `doctor.mjs` keeps its command line only. Its parts are `doctor-corpus.mjs` (reads), `doctor-analysis.mjs` (compares), `doctor-report.mjs` (both outputs), `doctor-issues.mjs` (drafts) and `doctor-drift.mjs` (stale settings). Learning, planning and the benchmark import the reader alone. The four scripts with a command line leave a stub in `scripts/` until #608, as in #605 and #606.

**How the move and split were proven:** the old and the new doctor printed the same text, byte for byte, over one frozen copy of real transcripts and run records, for the report, `--json`, a window, the depth probe, the drift check and the issue drafts. Only the script paths they print differ.

**Two behaviours are new.** `--run <id>` or `--run current` reports one run. A session two runs share counts whole, and one still in progress counts too, because the question is what the run cost so far; the scope line says so. And a `message.usage` block with a missing or unknown token count, or on an unexpected entry type, gives one warning: such a count reads as 0, so a renamed field would pass for a cheap session.

**Rejected:** a list of known entry types to warn about any other. More than 30 types exist (surveyed 2027-01-01) and Claude Code adds more, so the list would go stale and warn on every run. An entry without token counts cannot change a cost.

**Exception to the 2026-12-19 import direction**, as in #605 and #606: `src/measure/`, `src/plan/`, `src/execute/` and `scripts/` import each other until the last domain has moved.

**Left open:** `commands/continue.md` and `references/drive.md` keep the old probe path, and `references/ledger.md` keeps `scripts/doctor.mjs` in three places; the stubs serve both. Separate outputs for the user and the benchmark, and a filter by repository, are not part of this.

**Figures**, before (`a22aab5d`) and after, from `node scripts/context-report.mjs`, `wc` and the static `from "…"` lines of `scripts/` and `src/`, stubs left out of the import rows:

| | Before | After |
| --- | --- | --- |
| `/devcycle:doctor`'s command file and what it loads, bytes | 2,071 | 2,058 |
| Doctor's playbook and what it loads, bytes | 52,185 | 52,181 |
| `/devcycle:continue` and what it loads, bytes | 80,592 | 80,571 |
| `/devcycle:cycle` and what it loads, bytes | 57,802 | 57,802 |
| `.mjs` files in `scripts/`, stubs included | 191 | 181 |
| Lines in the largest measurement file | 3,727 | 1,288 |
| Lines in all moved and split files | 6,227 | 6,464 |
| Lines loaded by a script that only reads sessions through doctor | 10,778 | 3,129 |
| Import lines from the rest of `scripts/` and `src/` into these files | 40 | 44 |
| Import lines from these files into the rest of `scripts/` | 18 | 20 |

Lines per module (`wc -l`). Before, each moved file was in `scripts/` under the same name, and the five new parts were inside `doctor.mjs`.

| Module | Before | After |
| --- | --- | --- |
| `src/measure/doctor.mjs` | 3,727 | 191 |
| `src/measure/doctor-analysis.mjs` | new | 1,288 |
| `src/measure/doctor-corpus.mjs` | new | 1,163 |
| `src/measure/doctor-report.mjs` | new | 707 |
| `src/measure/doctor-issues.mjs` | new | 460 |
| `src/measure/doctor-drift.mjs` | new | 84 |
| `src/measure/doctor-overview.mjs` | 412 | 420 |
| `src/measure/doctor-planning.mjs` | 333 | 333 |
| `src/measure/doctor-findings.mjs` | 174 | 174 |
| `src/measure/doctor-format.mjs` | 67 | 115 |
| `src/measure/depth-probe.mjs` | 421 | 419 |
| `src/measure/routing-advisories.mjs` | 331 | 331 |
| `src/measure/cost-model-fit.mjs` | 181 | 181 |
| `src/measure/refresh-observed-models.mjs` | 135 | 135 |
| `src/measure/reset-rule.mjs` | 93 | 93 |
| `src/measure/reset-figures.mjs` | 73 | 73 |
| `src/measure/request-collapse.mjs` | 38 | 38 |
| `src/core/pure/pricing.mjs` | 159 | 176 |
| `src/core/pure/depth-bands.mjs` | 83 | 83 |

**What would retire the warning:** Claude Code documenting its transcript format.

## 2027-01-01 — Agent files join the citation check, long steps are broken up, and one execution session is measured (#903)

**Decision:** `scripts/validate.mjs` check 26 also covers `agents/`. An agent's prefixed path is a read and its bare path names an owner, as everywhere else. One sentence broke the rule: `agents/on-device-driver.md` cited the checklist reference as a read where it only names the owner of the `(auto)` boundary. The path is bare now, so the agent no longer loads that document, and its size ceiling falls with it.

**Step blocks:** the numbered steps of `references/per-task-cycle.md` and of `references/drive.md` § The start path are separate paragraphs and bullets now. Each is still one read: a read per step would add a tool call to every step, and each call reads the whole conversation again. No rule changed.

**Run-record table:** the long rows of `references/ledger.md` § The run record moved into paragraphs and bullets below the table. No execution session loads that section, and `tests/unit/execution-load.test.mjs` holds that. § Task scripts in the same file keeps its long list: no step reads it, and #903 did not name it.

**Sizes:** before (`d1f763b6`) and after. The rows for the execution playbook and `/devcycle:continue` come from `node scripts/context-report.mjs`, the agent row from the closure-budget check of `node scripts/validate.mjs`, the other byte rows from `wc -c`, and the word rows from a count of the words between blank lines:

| | Before | After |
| --- | --- | --- |
| Execution playbook and what it loads, bytes | 73,086 | 73,085 |
| `/devcycle:continue` and what it loads, bytes | 80,597 | 80,592 |
| On-device driver agent and what it loads, bytes | 15,729 | 6,495 |
| `references/per-task-cycle.md`, bytes | 15,568 | 15,567 |
| `references/drive.md`, bytes | 23,763 | 23,758 |
| `references/ledger.md`, bytes | 33,673 | 34,118 |
| Longest block in the per-task steps, words | 871 | 240 |
| Longest block in the start path, words | 821 | 284 |
| Run-record table, words | 1,487 | 685 |

**One measured session:** the first wave of #870's unattended execution on 2026-12-31, plugin 0.41.14, so with the text from before this change. It ran three tasks and one fix round in 35 minutes, on Sonnet 5.6 at high effort, with four implementer and four reviewer dispatches.

| | Session | Its 8 agents | Together |
| --- | --- | --- | --- |
| Model requests | 42 | 138 | 180 |
| Tokens read from cache | 3,690,342 | 9,668,505 | 13,358,847 |
| Tokens written to cache | 107,610 | 784,973 | 892,583 |
| Output tokens | 21,040 | 138,681 | 159,721 |
| Cost at list price | $1.01 | $4.32 | $5.33 |

Claude Code itself reported $5.48 for the run; the transcripts do not explain the other $0.15. The session's context grew from 48,657 tokens at its first request to 122,314 at its largest.

The session loaded 67,601 bytes of devcycle instructions:

| What it read | Bytes |
| --- | --- |
| `references/per-task-cycle.md`, whole | 16,131 |
| `commands/continue.md`, as rendered | 11,329 |
| `playbooks/executing-waves.md`, whole | 7,465 |
| `references/delegation.md`, five sections | 7,317 |
| `references/handoff.md`, two sections | 5,312 |
| `references/commit-convention.md`, whole | 4,628 |
| `references/drive.md`, two sections | 4,631 |
| `references/resume.md` § Execution resume | 3,169 |
| `references/branch.md` § Committing | 2,856 |
| `references/ledger.md`, two sections | 2,829 |
| `references/checklist.md` § Applicability | 1,155 |
| `references/evidence.md`, one section | 779 |

The table lists devcycle instructions only. The session also read other files, and these sizes are what its calls returned:

- The plan: about 13,600 bytes in four calls, some of it search output. One call printed the whole plan, and the session got a preview of about 2 KB.
- `.devcycle/findings/2-round-1.md`: 3,883 bytes.
- `.devcycle/state.md`: part of a 1,923-byte result.
- The execution lessons, 3,625 bytes: the repo's `docs/devcycle/lessons.md` section and the user's lesson sections, printed by `dream.mjs --lessons execution` in the same call as the five `references/delegation.md` sections.
- Search results or parts of `CONTRIBUTING.md`, `.devcycle/reports/2.md`, three more findings files, the ledger it had just written and the plugin's `scripts/stage-boundary.mjs`, mostly mixed with other output.

It also searched `playbooks/reviewing-code.md` once, which matched nothing. All its tool results together were about 111,000 bytes. That total holds the table's rows except the rendered command, and also script output and the eight agents' launch acknowledgements of 1,098 bytes each. The agents' replies arrived as messages and notifications, outside that total.

`scripts/context-report.mjs` counted 73,137 bytes for the execution playbook at that version. The session read 48,472 of them. It did not open the rest, such as `references/in-session-run.md` and the base-gate question of `references/drive.md`.

**Method:** token counts are the `usage` of each distinct assistant message in the session's transcript and in its agents' transcripts, priced with `scripts/pricing.mjs`. Instruction bytes are the sizes, in plugin 0.41.14, of the files and sections the session's calls name. What the agents read is in their token counts only.

**What this does not show:** one session is no average, and no session has run with the new text yet. The agents cost about four times what the session did, so shortening the coordinator's instructions further can save little.

## 2027-01-01 — The execution and unattended-driving scripts move to `src/execute/` (#606)

**Decision:** 32 files move to `src/execute/` under their old names: the scripts that run waves, tasks, dispatches and proofs, the unattended driver, and the modules behind them. Three legs of the plan gate (`gate-resolve-check.mjs`, `gate-rules-check.mjs`, `task-size-check.mjs`) move to `src/plan/`. Each of the 13 scripts that prose, a plan or a person runs leaves a stub in `scripts/` until #608, as in the planning move (2026-12-31, #605). `early-proof.mjs` and `verdict-step.mjs` leave none: only their own code starts them. No behaviour changed.

**One folder for waves and driver:** the wave and task scripts read the driver's lock and row, and the driver runs the wave setup, so two folders would import each other.

**The git guard stays in `hooks/` and changed last, on its own.** It now names the driver at its new path and reads the brief on `task-dispatch.mjs`'s stdin as text at the new path and at the stub's. An older brief may name the stub.

**Exception to the 2026-12-19 import direction**, as in #605: `src/execute/`, `src/plan/` and `scripts/` import each other until the last domain has moved, and `commit-proof.mjs` imports one module of `src/worktree/`.

**Left in `scripts/`:** `fix-round-gate.mjs`, `stop-cycle.mjs` and the evidence scripts move with review, verification and resume (#607). Splitting each script into an entry and a library stays with #608.

**Figures**, before (`91839134`) and after, from `node scripts/context-report.mjs`, `git ls-files` and `wc`. The import rows count static `import … from` lines between the 35 moved files and the rest of `scripts/` and `src/`, without stubs and `src/core/`:

| | Before | After |
| --- | --- | --- |
| Execution playbook and what it loads, bytes | 73,077 | 73,086 |
| `/devcycle:continue` and what it loads, bytes | 80,587 | 80,597 |
| `/devcycle:cycle` and what it loads, bytes | 57,803 | 57,802 |
| `.mjs` files in `scripts/`, stubs included | 213 | 191 |
| Lines in the 35 moved files | 8,307 | 8,307 |
| Files at the moved scripts' old paths | 35 | 13, all of them stubs |
| Import lines from elsewhere into the 35 moved files | 96 | 96 |
| Import lines from the 35 moved files into `scripts/` | 122 | 122 |

The user allowed the small rise over the first two before figures so that `playbooks/executing-waves.md` and `references/drive.md` name their scripts' folder.

**Exception to changing only script paths in instruction text:** because loaded instruction bytes were not to rise and the new paths are longer, wording was also shortened in `references/commit-convention.md`, `references/config.md`, `references/drive.md`, `references/evidence.md`, `references/handoff.md`, `references/in-session-run.md` and `references/per-task-cycle.md`. No rule changed.

## 2027-01-01 — A promoted lesson is scored once, over its own repository's runs (#897, #548)

**Decision:** the maintainer's. The doctor report, `dream.mjs --check-recurrence` and the learn report take their events from one function, `recurrenceEvents` in `scripts/verification.mjs`, which reads only the lesson's own repository and its worktrees. One record per culprit is scored: of those no retirement or revert closed, the newest on the highest rung; a retirement or revert closes only records of its own rung or below. The others are listed under `notScored` with the reason. An r3 lesson whose id came back reads `recurred` even where its check passes, and is no retirement candidate.

**Why:** doctor counted every repository on the machine, so it asked to escalate a lesson over 9 recurrences of which 1 was in the lesson's repository, from an r2 record an r3 one had replaced. Scoring only the newest record would have hidden recurrences behind its r3 check, which never read the journal: one lesson here had come back 19 times unseen (measured 2027-01-01).

**Rejected:** every repository's runs in both commands, because those projects never saw the lesson; a retired record scored on, because it holds no rung to escalate from.

**What is given up:** a lesson that comes back after its retirement no longer shows in doctor. A learn run still proposes it again from the journal.

**What would retire it:** lessons that reach other repositories, which would need those repositories' runs.

## 2027-01-01 — `open-worktree` sets up a parallel work item (#894)

**Decision:** a third shipped skill opens a worktree for one work item, in any repo. A repo says what a new worktree gets in two files in the main checkout: `.worktreeinclude`, which lists the local files and which Claude Code reads too, and `.claude/devcycle-worktree.json`, which names the base branch, the folder, the install commands and the approved credential files. Claude Code copies only ignored matches, and what has to travel here can be untracked too, so the skill does the copying itself. The folder defaults to one beside the repo, where the repo's tools do not search it. Files are always copied, never linked. What was copied is recorded with hashes in the worktree's own git folder, which git status does not list and `git worktree remove` takes along. The install commands are run by the session, not the script.

**Why:** setting up a parallel item took the same manual steps each time, and a fresh worktree lacks the local files a session needs (#894).

**Rejected:** a hook that fills every worktree, which would also run for the throwaway ones tools create; one setup file, which would leave Claude Code's include file saying something else; linking files, through which an edit in one checkout changes the others.

**What is unproven:** the first-run questions and the hand back have not been walked in a live session; a sandbox refusing the folder beside the repo is covered only by a folder without write permission; Windows runs the tests that need no file link or permission bits; no saving of time or disk is measured. Credentials are recognised by name and folder only.

**What would retire it:** Claude Code copying untracked files and taking a named base branch for its own worktrees.

```text
budget: context-budget.json playbooks/opening-worktrees.md 4930
budget: context-budget.json skills/open-worktree/SKILL.md 1409
```

## 2027-01-01 — Learn finds removed worktrees by a record and by run records, and says what it leaves out (#890)

**Decision:** a repository's linked worktrees are recorded in `worktrees.ndjson` beside its run records, by every learn plan and every `run-record.mjs new`. A transcript folder of a path git no longer lists enters the corpus when that record names it, or when the repository's run records hold the hash of one of its sessions. Either way, and on every plan, it stays out when another repository's run records claim at least as many of its sessions (and at least one), or when another repository's worktree record names the same folder and this repository's run records claim none of it. A path that still exists as a plain folder, no git checkout, enters only when the record holds it. In a submodule a folder is judged by the submodule's own checkout, not by the `.git/modules` folder its run records are filed under. A folder that only looks related by name is counted as left out.

**Why:** 57 of this repository's 64 worktree transcript folders were outside the corpus, and run records name a session in each of the 57 (measured 2027-01-01).

**Rejected:** taking folders by name, because another repository can sit in the same parent folder; a scan of all transcripts for their `cwd`, because a deleted path no longer resolves to a repository.

**What is given up:** a worktree that no cycle ran in and no plan or run start saw stays out, and so does one that left a plain folder behind which the record does not hold.

**What would retire it:** Claude Code recording the repository in the transcript, or removing a worktree's transcripts with it.

## 2027-01-01 — Every learn slice is named by its content, and a plan says what it passes over (#797, #798)

**Decision:** the memory slice holds the notes changed since the checkpoint and is named by their size and content, an archive by its date, its ledger and its evidence files' names and sizes, a corrections slice by its session's slice. Archives come from every live worktree, and each is found by a date glob and its place among the day's archive directories there, in byte order, so the branch slug stays out of the plan. The checkpoint advances to the time the plan was made, and a plan counts the sessions past its limit, which the playbook asks about.

**Why:** a fixed or positional name made a changed store and a new archive of an already mined day look mined.

**Rejected:** reading the whole memory store on each change: 115 of 414 KB had changed since the last run here (measured 2027-01-01).

**What is given up:** observations under the old names stay and are listed as orphans. Sessions past the limit are still lost once the user lets the checkpoint advance.

**What would retire it:** a backlog that keeps every unread session until it is read would replace the count and the question.

## 2027-01-01 — Each branch-review finding's fix is decided on its own, and the setting is gone (#891)

**Decision:** the maintainer's. What a round fixes follows a table in `playbooks/reviewing-the-branch.md` § Findings loop, which `scripts/lens-results.mjs` applies by the round its directory names. Round 1 fixes `medium` and above and every `low` that the refutation reader recommends or whose files are all opened anyway. Round 2 drops the recommended ones, and later rounds fix `medium` and above only. Every other finding is listed with its reason.

- A round that fixed a `medium` or above is re-reviewed while rounds remain. A round of `low` fixes ends on the green gate.
- In the last round an open `critical` or `high` stops the review before anything is fixed. With only `medium` ones open they are fixed, and marked as proven by the gate only.
- The user can say what to leave or to add for one review. Nothing asks for it.
- `reviewFixes` is removed with all its values. A stored value is ignored.
- `/devcycle:reconcile` and the on-device fix round keep their own rules, because the user has chosen each item there.

**Why:** one severity cannot tell a `low` in an edited file from one that needs its own agent, so the choice was made by hand each round. In 16 recorded reviews, 6 had `medium` findings and nothing more serious in round 1, and 5 of the 8 that reached round 2 raised a new `medium` there. On six first rounds still on disk, 42 of 60 `low` findings were in files opened anyway: 27 agents fix `medium` and above, 42 fix everything.

**Cost and what is unproven:** each added re-review is at least two agents. Whether the reader's `fix` or `defer` is good enough to act on, and the net cost of a real review, are unmeasured. No paid run was made.

**What would retire it:** recorded re-reviews after `medium` fixes that find nothing, which would bring back the end on the gate.

**Considered and rejected:** a round flag, one more value to pass; the coordinator applying the table by judgment, which no test can hold; fixing every `low` in round 1.

**Supersedes:** 2026-12-30 — Which branch-review findings get fixed is a setting (#836); and for a branch review, not for reconcile, the single unread fix of a `medium` finding in 2026-12-29 — A review spends fewer agents on fixes and re-reviews (#813).

## 2026-12-31 — Named lookups stay in the main session, independent calls share a response, and no stage counts its calls (#870)

**Decision:** the main session reads a file, or searches for a name, that the request, the spec, the plan or an opened file gives. Finding out which files matter stays a dispatch. Independent calls may stand beside a `Bash` call; a call that needs another's result and an agent start may not, and a refused call is sent again once. The 30-call and 15-file counters are gone from the rules, the short path, the maintenance lens, the code and the status line, which now shows plain counts. A short path ends when the change outgrows what the user confirmed. A saved research map records its commit and what it was made for; `references/delegation.md` § Research dispatches owns when it is reused. After brainstorm's own approaches, one named fact may be looked up in official documentation without the research agent (`references/brainstorm-research.md`).

**Why:** a recount of this repo's transcripts since 2026-12-24: 11,764 of 33,496 responses with a `Bash` call also held other calls, 419 of the 31,117 calls in them were refused, 135 of those only for standing beside a rewritten one, and none of 21,732 lone `Bash` calls was refused (assumption: counted once, during brainstorm). Sessions often broke the old rule, and keeping it cost extra requests. The user refused fixed numbers as limits, so whether the name is given decides a lookup, and the measured reset rule limits the session.

**Cost and what is unproven:** a refused call is sent again, and its neighbours can be refused with it. No comparison of direct reading with a subagent exists. Requests per stage and session depth are to be compared after a release.

**What would retire it:** that comparison showing deeper sessions without fewer requests, or refusals whose resends cost more requests than sharing saves.

**Supersedes:** 2026-12-24 — The one-Bash-call rule has no version cutoff (#715); the half of 2026-11-12 — A driven coordinator waits inside its turn (#404, #432) about a response with a `Bash` call; the counted stage budget and duty assignment of 2026-07-31; the half of 2026-12-08 — brainstorm researches prior art after its own approaches, without asking (#550) that sends every outside fact through the research agent; the half of 2026-10-07 — Fifth hook-like component: the function-hook module about the status line showing the coordinator's stage budget; and the counters that 2026-12-19 (#625) and 2026-12-30 (#606) kept.

## 2026-12-31 — One question before posting, and the added reviewer without one (#869)

**Decision:** one question shows every ready draft, screened, with its target: post all, right but post none, or change it. Closing threads and suggested labels are a second question in the same call, and a thread closes only after its own reply was posted. A matched risk signal adds the reviewer without a question, after a line that names the signal, its paths, what the reviewer looks at, how many reviewers run and on which model, and that saying so leaves it out. The question stays where the added reviewer would push out another one. The playbooks and `references/review-comments.md` own the steps.

**Why:** about 51 of about 57 "may I file it" questions were answered with the default, and run records show the extra reviewer added 41 times by the user, 6 by the driver and skipped once (assumption: counted for the issue). Consent before anything becomes public stays; only the second stop goes.

**Cost and what is unproven:** a reviewer can start that the user would have declined. Its cost is shown as a count and a model, not in dollars. That one question is as safe as two is the user's decision, not a measurement.

**What would retire it:** a text posted that the user had not approved, which would put the second question back, or added reviewers that users often leave out.

**Budgets:** what **Change it** does has its own section in `references/review-comments.md`, which every posting path reads. `playbooks/writing-issues.md` read no reference before, so its closure grows past its ceiling.

```text
budget: context-budget.json playbooks/writing-issues.md 6152
```

**Supersedes:** the question of 2026-12-19 — The risk-lens question replaces the review depth (#626), and the clause of 2026-11-22 — Doctor's issue drafts carry write-issue's context section that both gates are unchanged.

## 2026-12-31 — A cycle that ends keeps its `Continue` past the ceiling (#874)

**Decision:** where the next stage is `done`, the context ceiling does not decide the action, for `finish`, `audit` and `receiving-review` alike. One separate line advises `/clear` before starting something new, without `/devcycle:continue` and without a notification. A driven session is unchanged. `references/handoff.md` § The ceiling overrides the table states the exception.

**Why:** a long session was told to clear and run `/devcycle:continue` when nothing was left to continue.

**What is given up:** a long session is advised to clear, no longer told to.

**Supersedes:** the ceiling clause of 2026-12-03 — cost-based reset replaces the fixed 15/20 bands where cost is known (#531, #487), on a boundary that ends the cycle, and nothing else.

## 2026-12-31 — The planning scripts move to `src/plan/` (#605)

**Decision:** 14 planning scripts and five modules without a command line live in `src/plan/` under their old names. Each of the 14 with a command line leaves a stub in `scripts/` until #608; the five modules without one leave nothing. No behaviour changed.

**A stub names the moved file as the entry before importing it.** Every moved script runs only as the entry (`scripts/is-main.mjs`), so a stub that just imports prints nothing and exits 0, and an older plan would have read that as a passed plan gate.

**Exception to the 2026-12-19 import direction:** `src/plan/` imports from `scripts/`, and `scripts/` from it, until the other domains have moved. The scripts planning shares with execution and review (`task-files.mjs`, `brief-completeness-check.mjs`, `authored-claims-check.mjs` among them) move with those domains. `scripts/validate.mjs` check 45 still refuses a hook file imported from either folder.

**Not done:** splitting each script into an entry and a library, which the target layout asks for, is left to #608, so that this move stays free of logic changes. Tests stay flat in `tests/unit/`, as they did for `src/core/`.

**Figures**, before (`284d5107`) and after, from `node scripts/context-report.mjs`, `git ls-files`, `wc` and `git grep`. The import rows count the `import … from` lines that cross between the 19 moved files and the rest of `scripts/`; a stub's `await import(…)` is not one:

| | Before | After |
| --- | --- | --- |
| Planning playbook and what it loads, bytes | 58,013 | 58,000 |
| `/devcycle:cycle` and what it loads, bytes | 57,269 | 57,255 |
| `/devcycle:continue` and what it loads, bytes | 80,644 | 80,613 |
| Files in `scripts/`, stubs included | 217 | 212 |
| Lines in the 19 moved files | 3,629 | 3,629 |
| Files at the moved scripts' old paths | 19 | 14, all of them stubs |
| Import lines from the rest of `scripts/` into the 19 moved files | 13 | 13 |
| Import lines from the 19 moved files into the rest of `scripts/` | 85 | 85 |

## 2026-12-31 — The report checks refuse missing work and only note wording (#868)

**Decision:**

- **Captures.** `scripts/evidence-completeness-check.mjs` opens every file a `- Before:`, `- Red:` or `- After:` line names. It refuses one that is missing, holds no finished run, or records another exit code than the line says. A `- Red:` capture proves the red, alone or beside a before. The rules for the before and after pair stay.
- **Wording.** Words such as "pre-existing" beside a failure, a count with no marker, a red or a later before that ran another command, and a one-file test command where no gate resolves are notes. A `path.ext:line` reference still needs its marker.
- **Who reads a note.** The task reviewer, through its brief; the fast path's reviewer, or the session where there is none; the coordinator for a branch fix; the user at plan approval, where unmarked counts are listed.
- **One place each.** The claim-marker sentence and the 20-line tail are in `agents/implementer.md` alone. A brief carries neither.
- **Clean HEAD.** `scripts/clean-copy.mjs` runs one command in a temporary worktree at HEAD and removes it.
- **`needs-changes`** takes a blocking finding or a listed evidence fault. `scripts/accepted-findings.mjs` hands the findings of accepted tasks to the first branch review, after its reviewers have returned. The fast path has no branch review, so it carries what it left unfixed into the finish carry-overs at `close`.

**Why:** implementers reworded reports whose work was fine, while a typed `(exit 1)` over a capture that recorded exit 0 passed. The commit gate runs the tests itself, so a refused word protected little.

**Checked:** 628 saved reports were run through the old and the new check, without their plans. None that passed is refused now. 44 that were refused pass, 38 of them with a note.

**Not checked:** a live cycle, and whether reviewers act on the notes.

**What would retire a note:** reviewers that never act on its kind.

**Supersedes:** the claim-marker sentence kept in two places by the 2026-12-26 entry (#734, #735), and the tail length pinned per brief by the 2026-07-26 entry on evidence files.

## 2026-12-31 — A line on which every git only reads is not refused for a substitution or a backtick (#865)

**Decision:** the git guard refuses a line for a command substitution or a backtick only where some git named on it, in quotes, comments and heredocs too, does more than read or is not read to its end, or where a substitution's output may run. The guard takes it that it may where, at any depth, it is the command (behind a `case` pattern, a function's name or zsh's `]]` too), becomes a word of a git, names the variable an `export` or `unset` takes or is a word of a command the guard does not know to run none of its words, and where it arrives on standard input (a here-string, `<`, a heredoc body) on a line where some command may run what it is given; what a reading git hands on through `< <(…)` passes, as through a pipe. A script in quotes that the line hands to `sh`, `bash`, `zsh` or `dash`, written by name, `eval`, `trap`, `alias` or `emulate`, and a heredoc that some command may run, are read for the same; a heredoc the guard sees no shell read only for a substitution that is a command, and a Python or Node program not at all. What a substitution runs has to pass by itself. A git is read to its end only where its command is known to end where the reading stops: its words are made of a known set, what stops them is an operator, a line end, or a backtick or quote that opened in front of it, its own quote starts a command if it has one, and it stands in no `${…}` or array, in no other quoted string and in no heredoc a substitution reads (`docs/known-issues.md` names the set). A git written as a variable's default (`${GIT:-git}`) is a named git too. This holds for agents and for the main thread, under a driver's lock too. Two older special cases stay beside it, reading `X=$(mktemp -d)` as a path and the list of what may take a substitution's output under a lock, because they pass lines on which a git writes (`git fetch`, `git commit`).

**Why:** the change of the same day (#878) left 288 of the 388 refusals audited in #863 standing, most of them over a backtick or a substitution on a line whose gits only read. On most such lines there is no git that a backtick or an output could make harmful; **Accepted, not fixed** below says where there is.

**Measured on 3355 recorded refusals:** 1332 passed before and 2043 pass now; of the 388 audited ones 100 before and 213 now (55%). None that passed before is refused.

**Why the text of the line and not its parts:** the earlier rules asked who might evaluate a backtick or receive an output, and each review found one more answer. This one asks first what there is to run, so a backtick in a place nobody listed refuses nothing. Who takes an output is still asked where it could run something, with the readers the guard already has. The plain-line rule for backticks stays beside it, because it passes text that names a git which discards work.

**Why the test for a git's end names what may end it:** a first form listed the ways a command may go on behind the words read, and each review found one more: a separator inside `$(`, a `${…}` that writes an option, a glob group, a bare `]`, a quote that only closed in front of the git, a line break inside an array. So the test is the other way round: whatever is not known to end the command leaves the line judged. That refuses some lines that could pass, such as a brace list or an escaped quote in a git's words.

**Refusals that became allows:** 97 distinct commands of the guard's tests, 104 pairs of a command and its caller. To count them, run the tests as they stood at 06687dee and judge every call with the guard of that commit and with this one, temporary folder paths aside. One call differs the other way only because it names a script of the plugin by the first copy's path. Each of the 97 already passed the old guard with every `$(…)` and `<(…)` written as a plain word and every backtick dropped.

Without a driver's lock (58):

- 23: a backtick in a `sed`, `grep` or `rg` pattern on a line that is not plain;
- 15: `` `cat s` `` or `$(cat s)` in quoted text that the line hands to a shell, `eval`, `trap`, `alias`, `su -c`, `sed`'s `e` flag, an interpreter, `npx` or `make`, beside `git status` alone;
- 6: a substitution or a backtick of a reading git in a heredoc, three written to a file and three in JSON text beside `node`;
- 5: `mktemp` with a relative or variable template, with `-u` or `-p .`, or inside a longer string, beside `git archive`;
- 3: a reading git behind `nocorrect`, `coproc` or `noglob` inside a substitution;
- 3: the output of `git config user.name` or `git log`, stored or echoed;
- 2: a substitution that also runs a script by its path (`H=$(./cd && git status)`) or writes a file (`echo "$(cd>x; git status)"`), neither of which the guard judges;
- 1: a quoted heredoc naming a backticked `git status | sh`, beside a Python program that runs a script.

Under a driver's lock (39), each a substitution on a line that holds a word such as `reset`, `clean` or `checkout`:

- 19: a value that a test or arithmetic reads (`[[ … -eq 0 ]]`, `[ -v … ]`, `[ -t … ]`, `$((…))`, `$#[H]`, `$~H`, `printf '%d'`) or that a test takes unquoted;
- 7: a stored commit id beside a command that may read it unseen (`make reset`, `node x.mjs`, `READNULLCMD=make; < reset`, `sed -n 'w s' a`);
- 6: a reading git's output handed to a program as an argument or in its environment, or into a heredoc;
- 4: a variable the shell reads itself (`SECONDS`, `PATH`, `ERRNO`, `TRY_BLOCK_INTERRUPT`);
- 2: a file's content stored and then run, as a command or through `eval` (`X=$(cat s); eval "$X"`);
- 1: `X=$(echo t); git log -1; gi$X reset --hard`.

Some of these run a git the line does not spell: `gi$X` above runs the reset, and where the file `s` holds one, so do the `trap`, `eval`, `| sh` and written-script forms, a stored `$X` or `eval "$X"`, and in bash a `[[ … -eq 0 ]]` or `$((…))` over `a[$(git reset --hard)]`.

**Checked with a real shell:** three sets of lines were built from pieces: 26,640 mixed lines; 644,220 that put every shell metacharacter and pair of them between a git's words and a substitution, and in front of `git`, in a script body; and 255,024 that leave a quote, a backtick, an array or a heredoc open in front of the git. Each of the 1357, 2517 and 3594 that newly pass ran in bash and zsh in a throwaway repository; none changed it. The second set found 1747 harmful lines in an earlier form of the rule. Earlier forms let some through: a script in a heredoc printing a git and running it with more words (`$(echo git branch) x`), a git's words cut short in front of a writing option, output reaching a shell by a here-string, a heredoc or one substitution further in, and output handed to `trap`, `alias`, a launcher the guard did not list or a command word put together from variables. The branch review then found further lines that do change one (below).

**Why no git inside a quoted string is read to its end:** a separator or a line break there ends a command only where the string is run as a script. A value such as `x='true;git grep -e x\n'` loses them when a later command expands it, and then takes the words a substitution printed. Asking who runs a string is the question the earlier forms kept getting wrong, so it is not asked. This costs 18 recorded commands (5 audited), mostly reports that name a git in quoted text or behind an apostrophe.

**Why a list of the commands that run nothing:** the first form listed what runs its words, and the branch review found launchers and builtins it did not name (`xcrun`, `trap`, `builtin eval`). So a command the guard does not know keeps the line judged, by the list that already decides whether a heredoc is text.

**Not loosened:** a heredoc that names a git which writes beside a command that could run it, git behind a launcher, and a git the line names that takes a word from a substitution. What a stored value holds is not read, as the content of a script is not, in a file or in quotes (`docs/known-issues.md`).

**Size:** the hooks did not stay the same size, as the design had expected. Against 06687dee `git diff --numstat -- hooks` is +208/-15 for the guard and +176/-14 for `program-text.mjs`, 355 lines net; without comments and blank lines, 2,697 lines became 2,948. Much of the reader is a second reading of quoting and heredocs beside `scanShell`. Its separate passes over quotes and backticks are now one, and it stays a second reading because `scanShell` does not read quoted heredoc bodies, and returns nothing for the text with its data bodies cut out, which is what is asked about; changing that changes what every other caller gets.

**Accepted, not fixed (the user's decision, 2027-01-01):** the branch review ran lines that the old guard refused, that this one allows and that change a throwaway repository. `docs/known-issues.md` § Git guard lists them: a heredoc read by a shell the guard does not see as one, output read as arithmetic, a quoted script for a shell named through a variable, `eval` with further words, interpreter code on the command line, a redefined harmless command, an arithmetic shift taken for a heredoc and two spellings of a git as a default. Each needs a git disguised on purpose or an odd construction. Closing them was tried and left 128 of the 388 audited refusals passing (33%) in place of 213 (55%), against 100 (26%) on the released guard: most of what this change is for, given up to stop lines nobody writes by accident. So "every git the shell would really run is still judged" no longer holds for a disguised git or such a construction.

**What would retire the condition or reopen the choice:** a line a dispatch wrote in its work, not built to get past the guard, that passes because of the condition and does harm; a way to close the accepted holes that keeps most of the 55%; or Claude Code exposing what a command's words expand to.

## 2026-12-31 — The git guard follows a `cd` into a scratch copy, and lets an agent run more reads (#866)

**Decision:** on the main thread of a cycle a git is judged in the folder a `cd` names when that `cd` is the line's first command behind plain assignments, always runs in the shell itself, names a folder the shell can enter, with no `..` in it, by a full path or by a variable the line sets, and no other `cd` stands on the line. `git -C $S/copy` is read by the same rule. Each `-C` is applied on disk, as git applies it. A destructive git is also refused where a `cd` or `pushd` in front of it names its folder in full, or in a variable the line sets, and that folder puts the git in the cycle's checkout; a relative one is not read. Where a checkout holds the cycle's below it, `clean` with a second `-f` and `--recurse-submodules` are refused there. In a worktree of the cycle's repository, which shares its branches, only a git that touches files alone passes that way: `checkout <paths>`, `restore`, `clean`, `rm` and `reset --hard` without a commit, and `checkout` only where nothing the shell fills in ahead of `--` could be an option. A refusal advises `git -C <dir>` for another repository alone, and in a shared worktree names what passes there.

**Why:** 10 of 13 recent refusals for moving a branch or discarding work were scratch copies (#863), and those traced were worktrees of the cycle's repository. `git -C` on the same folder passed, so the refusal protected nothing.

**Why not every git there:** `branch -M` and `update-ref` in a worktree change the branch the cycle is on. Written with a full path behind `git -C` they already passed and still do, which `docs/known-issues.md` names; the new readings do not add to it.

**For agents:** `git archive -o <file>.tar` (`.tgz`, `.tar.gz`), `git check-ref-format` and `git ls-remote <remote>` pass. Other spellings of the same reads passed before. An option or an address of `ls-remote` that is not on its list stays refused, because `--upload-pack`, its abbreviations and an `ext::` address run a command.

**Typed programs, built and removed:** reading `node -e` and `python3 -c` code whose git calls only read is not part of this. A parser for typed code let a hard reset through, and the strict fix allowed only 2 of the 3169 replayed commands.

**Checked with a real shell:** lines built from pieces were judged by the old and the new guard, and each one that newly passes ran in bash and zsh. None changed the cycle's files or branch, while a guard with one condition taken out did.

**What would retire it:** Claude Code telling a hook which folder a command runs in, or a line that passes and still reaches the cycle's checkout, which would put the refusal back for that form.

## 2026-12-31 — The gate got cheaper in its tests, not by batching, stacking or parallel gates (#661)

**Decision:** the changes are in `tests/unit`, one stand-in (`tests/fixtures/stub-claude.mjs`, whose silent wait can now end when a file appears), `CONTRIBUTING.md` and this entry. No test, case or gate step was dropped or moved, and no script was edited. The tests no longer hand their session's id to the scripts they start, share lighter helpers and copied repositories, call an exported function where the command line is not what is tested, and share processes and waits.

**Measured, unit suite,** before the branch review's fixes and the second round below, and not measured again since. Old and new ran at the same time on one 10-core machine shared with other sessions; CPU time is user plus system:

| run | old CPU / wall | new CPU / wall | CPU | load at start and end |
| --- | --- | --- | --- | --- |
| session id kept, 1 | 1042 s / 451 s | 845 s / 412 s | 19% less | 10, 113 |
| session id kept, 2 | 1104 s / 538 s | 909 s / 498 s | 18% less | 113, 203 |
| without the session id, as in CI | 1097 s / 488 s | 973 s / 458 s | 11% less | 203, 114 |

The target of 25% less CPU inside a session was missed. In one run of each gate step, old then new, the unit suite used 1212 and 923 CPU-seconds and the whole gate took 457 and 245 s. Those wall times are not quiet-machine figures, and the load moved too much between the two runs for them to measure the change.

**Tried and saved nothing:** Node's compile cache, git without fsync, more test files at once.

**Second round, after the branch review:** the ten listed files not yet looked at. Figures are CPU-seconds for the file run alone, the mean of three old and new runs taken in turn on the same shared machine.

| file | old → new | what changed, or why nothing did |
| --- | --- | --- |
| `dream` | 17.8 → 13.1 | its command-line runs get an empty run store: a report render read every run record on the machine. A machine without records had nothing to save here |
| `resume-check` | 17.1 → 11.3 | cases about the verdict alone call `checkState`; the landed-cycle repository is copied |
| `review-risk` | 22.3 → 16.6 | two repositories are copied; cases about what `review-conventions` prints call `reviewConventions` |
| `lens-results` | 21.8 → 15.6 | a case that does not test saving a round or writing its diff copies one |
| `run-record` | unchanged | copying one minted run for the cases that only append to it saved 1.9, and 1.0 in a second set of three: reverted. The other launches check `new` and `append`, and the script exports no command function |
| `exit-check` | unchanged | a copied repository saved 1.1: reverted. Most processes come from the proof that `exitCheck` runs, and `fast-path` exports nothing |
| `cycle-bench` | unchanged | a copied repository saved 1.2: reverted. The time is in the `cycle-bench` script the cases start |
| `dispatch-sensor` | unchanged | asking git for the run folder once per repository saved nothing: reverted. The time is in one hook process per case and the record writes the hook starts; the hook exports only its pure helpers |
| `wave-setup-drive` | unchanged | the cases already call `waveSetup` on a copied repository; all but 22 of about 2,870 processes are started by `waveSetup` itself |
| `drive-execution` | unchanged for CPU (timing fixes only) | its repositories are already copied and its pure functions called directly; the rest starts the driver and the stand-in `claude`, which are what is tested |

**Also left alone:** `fast-path` and `evidence-completeness-check` export no function to test, and `perf-bench` spends its time in the script it measures.

**Kept against the rule:** a rework saving under 2 CPU-seconds in its file was to be reverted. `drive-execution-sessions` saves 0.3, and stays because starting its runs together lets their 5 s waits become 15 s without slowing the file.

**For test authors** (`CONTRIBUTING.md`): a test file that starts a process imports `tests/unit/helpers.mjs`; a speed limit counts CPU time, never elapsed time, and a wait for an event is long enough only to end a hang.

**Unverified:** that the three Windows-only bounds, now hang limits, can still fail, and the wall time on a quiet machine.

## 2026-12-31 — The git guard tells text from commands and asks before a push that destroys (#807, #865, #867)

**Decision:** the guard reads a backtick the shell never runs as text on a plain line (no `$` the shell reads, no group, every command written as one of a fixed list of names), reads `X=$(mktemp -d)` as the path it makes unless the line may redefine `mktemp`, under a driver's lock lets a substitution that only reads stand beside a word such as `clean` where no other command could be handed its output, and names the forbidden git before the substitution beside it. A `}` behind an argument is a name to `git branch`, `tag` and `symbolic-ref`, a message is judged when another heredoc of its command may run it, and the command of zsh's short loop (`for x (a) cmd`) is judged (#807). Under every `gitPolicy` the main thread of a cycle is asked before a push that can destroy published work (a plain force, a `+` refspec, a remote deletion, a tag that is moved or deleted), with what is lost named; `--force-with-lease` to a topic branch stays free. A session the unattended driver started is refused whatever would be asked (#867).

**Why:** of 388 refused commands reviewed in the guard audit (#863), about half were over text the shell never runs or over a new temporary directory, and none of those was harmful. An agent answers such a refusal by rewriting a harmless call.

**Why the push question:** the remote keeps no copy of what such a push overwrites or deletes. Nobody can answer in a driven session, so there it is a refusal the guard makes itself instead of one assumed of Claude Code, which no run had shown.

**Why a list of what may stand on the line, not of what may run a backtick:** each review round found one more builtin or shell form that evaluated a backtick the list of exceptions had missed. The list refuses harmless lines such as `[ -f a ] && grep …` or one with `|| exit 1`, which the guard refused before this change too.

**Not loosened:** a backtick beside a command that is not on the list (`make`, `printf`, a `[`), beside Perl, Ruby or PHP, in a program that names a git which discards work, or in front of an interpreter is still refused, and so is anything the guard cannot classify. One gap stays and is named in `docs/known-issues.md`: a script a listed command writes and a listed interpreter runs on the same line.

**A refusal that became an allow:** in `tests/unit/block-destructive-git.test.mjs`, the case "a denial for a program that may start processes names the program and what starts them" refused a guarded dispatch's `python3 - <<'EOF'` program that imports `subprocess` and names git in backticks in a comment. Those backticks are text in a Python program, so the command now passes. The case writes `$(git)` instead, which is still refused, and keeps checking what the refusal says.

**Relation to earlier entries:** 2026-12-26 gave the guard no exception for the temp root. The folder is still no exception; only the path `mktemp -d` itself prints is read as one. 2026-12-25 put a push to the user only under `local-commits-only`; a push that can destroy published work is now asked about under every policy.

**What would retire it:** a harmful command that passes for one of these readings, which would put the refusal back for that form, or Claude Code exposing what a command's words expand to, which would end the guessing.

## 2026-12-31 — The core library grows by new owners, and a syntactic check holds its boundary (#601)

**Decision:** `src/core/` gets new owners for the facts that code states in more than one place. An existing owner in `scripts/` moves into it only when a core module needs it. The work lands as four pull requests. No type checking is added. `scripts/validate.mjs` check 45 reads the source text, so a copy written in a form no pattern covers passes and review owns that rest.

**Why:** small diffs, and few conflicts with the sessions working beside it. The layout is the one 2026-12-19 set.

**Rejected:** moving every shared module at once, which would change the imports of nearly every script and many tests while other sessions work; and leaving the owners in `scripts/`, which departs from 2026-12-19 and moves each new module again later.

**What is unproven:** how much slips past a syntactic check.

**Supersedes:** nothing. Until #607, core is split between `src/core/` and the registered owners still in `scripts/`.

## 2026-12-31 — The last copies of #601: what became one owner, and what stays repeated

**Decision:** the fourth pull request of #601 removes the copies of prose rules that were left, and the temporary
re-exports.

- `taskPosition` in `scripts/wave-setup.mjs` owns which ledger line means which position. `references/resume.md` says
  what each `next` step asks for, one row per step in place of one per ledger line.
- `ROSTER` in `scripts/resolve-knobs.mjs` owns each setting's values and fallback. `plugin.json` and the option table in
  `docs/configuration/README.md` repeat them for their readers and are tested against it.
- `references/reinforcement-policy.md` § Verdicts owns what a verdict on a promoted lesson means. Both playbooks had
  lists that missed some, and described `held` only for a friction lesson.
- The run record's schema is `data/run-record.schema.json`, read through `scripts/run-record.mjs`.
- The pages under `docs/playbooks/` say what a playbook is for and link to it. They no longer retell it.

**What stays repeated, on purpose:** each entry command keeps its resolver call. A hook could deliver the settings
(`docs/platform-notes.md` § (u)), but a session without hooks would get none, so the switch needs its own issue. The
two reviewer agents state the write ban, because they load without the playbook. Every question that can be corrected
names `user-correction-at-gate`, because a session must append it at that moment. Assessment finding A30 counted these
notes as harmful copies; they are kept on purpose. `tests/unit/golden-path.test.mjs` also requires them: each section
it reads as a gate of an in-cycle surface cites `references/ledger.md` with the note, in itself or under a parent
heading. Where no run record exists, the note says that nothing is appended. The test names its exceptions.

**What is not delivered:** assessment finding A17, in full. `playbooks/finishing-the-cycle.md` still requires a pull
request title to parse as a Conventional Commit, even where the repo's derived convention differs. Fixing that changes
behaviour, so it is left for a follow-up.

**What changed in meaning:** `playbooks/receiving-review.md` said a pasted comment passes both reply gates. Its owner,
`references/review-comments.md`, says it has nothing to post to, and that stands.

**What is unproven:** the promise that nobody misses the retold playbook pages.

**Supersedes:** nothing.

## 2026-12-31 — Stages outside execution load only the sections a step uses (#697)

**Decision:** scoping, brainstorm, planning, branch review, finish, `/devcycle:cycle` and `/devcycle:continue` read the shared references by section, as #859 did for execution.

- `references/handoff.md` is split by who needs the text. A stage reads § At a boundary and § Await the context action. What the boundary call records, the action table and the block's shape stay in the file for whoever needs them.
- `references/resume.md` keeps the state file's shape apart from its optional rows and the not-ready question, which a resume reads at the gate that needs them.
- The execution half of `/devcycle:continue` moved into `references/resume.md`. The criteria interview and the rules for a branch that is not the user's own moved into `references/audit-run.md`. Only files under `references/` can be read by section, so text that one path needs had to move there.
- Each stage reads its own section of `references/stage-log.md`, and a stage reads how to read a knob, not how a command resolves one.

**What changed in meaning:**

- The branch review reads the commit rule at the step that commits a fix. Before, it met that rule only through the review engine's whole read of `references/branch.md`.
- An audit run reads `references/quality-criteria.md` once, not twice.

**Why:** 121 sessions on 0.41.11 to 0.41.13 were measured by matching what they loaded against the installed text. Replayed on them, the change takes about 4,000 of 19,200 instruction tokens out of a branch review, 2,500 of 9,700 out of scoping, 2,300 of 4,100 out of brainstorm and 1,700 of 7,000 out of finish. Planning gains nothing there, because it ran in the session that had already read the shared files in brainstorm. Counted from the text, a stage entered after a clear loads less by about 6,700 tokens in branch review, 4,200 in planning, 3,600 in finish and 1,500 in execution, and a new cycle about 3,800 less up to the end of scoping. The money is small, about $0.20 per full cycle at Opus 5.6 prices.

**Given up:** a rule and its background are no longer always read together, and some script comments name the section a rule used to sit in. That section says where it went.

**Not changed:** `references/stages.json` still names the whole stage log, so a resume into brainstorm, diagnosis or an audit reads it whole. The agents' own reads and `references/model-routing.md` are untouched.

**What is unproven:** the savings are estimates from old sessions. What a new session loads and costs is not measured until a release.

Section headings and read calls add lines while the bytes fall, so the total line ceiling rises. Every byte ceiling that moved went down.

```text
budget: surface-budget.json surfaceTotal 9131
```

## 2026-12-31 — A role's effort is model-policy data for three roles, and none ships a level (#502)

**Decision:** an `effort` level in `references/model-policy.json` now reaches the dispatch of an implementer, a task reviewer and a branch review. No shipped value changes. The validator refuses an unknown level, and a level on any other role.

**Why not agent frontmatter:** it would be a second owner, and the per-dispatch value overrides it anyway.

**Why no setting:** nobody has measured a level worth choosing.

**Not enforced:** a coordinator that forgets to pass the effort is not stopped, so a paired run has to read the effort that ran from the transcripts.

**Unverified:** any saving, a driven run on this version, and that the Agent tool still withholds the parameter under `CLAUDE_CODE_EFFORT_LEVEL` on 2.1.358. No paid run was made, and changing a default needs a paid paired run.

## 2026-12-30 — The doctor text report is capped at 300 lines; `--json` holds every row (#695, #684, #696)

**Decision:** the text report is at most 300 lines for any corpus. Every list is capped (`REPORT_CAPS` in `scripts/doctor.mjs`), and a capped list names how many rows it left out and the `--json` key that has them. The per-session rows, the per-run workload and outcome figures, the per-version tables, the planning breakdown and the depth-outlier and unpriced-model candidates are `--json` only. A cost move between versions is a rise or a drop only when both have three sessions, and a pair with requests on a model with no exact price is withheld as `withheld_version_changes`.

**Also changed:** a subagent with no tag of its own is booked to the stage the main thread was in when it dispatched it, so stage totals are not comparable with reports from before this change (#684). A problem row shows the priced part of its cost, out of how many events (#696), by the rules `references/impact-scoring.md` owns.

**Why:** the report had grown to about nine thousand lines on one machine's corpus, so it could not be read, and most of it was rows nobody acts on.

**What is unproven:** whether the caps keep what a reader acts on. A dropped row is one `--json` call away.

**Supersedes:** the report sections that printed every run, session and version.

## 2026-12-30 — Which branch-review findings get fixed is a setting (#836)

**Decision:** the maintainer's. `reviewFixes` takes `high`, `medium`, `all`, `ask` or `none`, and one review can name another value.

- `medium` stays the default and asks nothing, as before the setting.
- The value never decides which finding opens another round: only a fixed `critical` or `high` one does.
- A blocking finding left unfixed stops the review until the user has it fixed or accepts it. An acceptance is logged, and the finding goes into the pull request's carry-overs.
- An on-device fix round and `/devcycle:reconcile` take no value, because the user decides each item there already.

**Why:** the fixes are the part of a review's cost a user can choose. In nine reviews that started on 0.41.12, 32 fix agents cost $17.23 at list prices, beside $40.48 for reviewers. Replaying the grouping on their recorded findings gives 30 fix agents under `medium`, 5 under `high` and 82 under `all`.

**What is given up:** under `high` and `none`, likely defects reach the pull request as listed leftovers.

**Considered and rejected:** asking at every review with no stored value, which would have changed the default; a file per repository, a second place to look; the value deciding the rounds, which under `all` would re-review almost every branch.

**Unverified:** the saving in a real run. The figures replay past findings, and no paid run was made.

**Supersedes:** in 2026-12-25 — Review findings: medium ones are fixed at once, only the rejection of a knob.

```text
budget: context-budget.json playbooks/reviewing-the-branch.md 58622
budget: surface-budget.json allHopsBytes:playbooks/reviewing-the-branch.md 172184
```

## 2026-12-30 — A cycle whose stage row is empty stays guarded (#763)

**Decision:** `hooks/block-destructive-git.mjs` treats a state file whose stage row is present but empty as an active cycle, and its refusals say the stage is not recorded.

**Why:** a damaged state file must not switch the protection off.

**Not chosen:** reading an empty stage row as no cycle.

## 2026-12-30 — An issue intake that cannot redact returns no issues (#848)

**Decision:** any redaction failure in `scripts/issue-intake.mjs`, an unwritable scratch folder included, answers `available: false` with no issues and the reason (`redaction-failed: …`). The raw copies of that run are removed.

**Why:** the intake kept the original text whenever its redactor failed and still reported success, so a broken redactor stayed unnoticed while unscreened third-party text went on.

**What is given up:** no issue is read while the redactor is broken.

**Supersedes:** the fallback of #184, which kept the originals when the scratch folder could not be written. This closes the open point of the 2026-12-30 reconcile entry below (#678, #687, #763).

## 2026-12-30 — An execution session loads only the instructions a step uses (#606)

**Decision:** execution reads `references/ledger.md`, `references/delegation.md` and `references/branch.md` by section, and no longer reads `references/model-routing.md`, whose rules the dispatch scripts apply. The per-task steps moved from the playbook to `references/per-task-cycle.md`, which only a run that dispatches agents reads. What the commit script can answer is one table there, and a one-session run reads only that table. A one-session run also no longer loads `references/delegation.md` § Coordinator duties, § The stage budget (which carries the depth reset rule) or § Return envelopes, which only a run that dispatches agents reads; `references/in-session-run.md` still states its own depth rule. This is the text half of #606; no script changed and no other file moved.

**What changed in meaning:**

- A stage that delegates by default no longer counts its own tool calls and file reads. The duty list already makes everything outside it a dispatch, and the measured context depth decides when to stop. The two figures stay for the short paths, a maintenance lens and the status line.
- When the depth probe fails, no count stands in for it. During execution two unknown answers in a row still end the session.

**Supersedes:** the hand-kept count of `references/delegation.md` § The stage budget. The figures themselves are unchanged.

**What is unproven:** the words loaded are counted from the text. What a real session reads and costs is not measured until a release.

## 2026-12-30 — A plan that is mostly a chain can be implemented in one session, without per-task agents (#675)

**Decision:** a plan within the limits `scripts/chain-plan.mjs` sets can be walked under a `walk=session` drive row. The planning session is cleared, and the next one implements every task itself (`references/in-session-run.md`). Planning offers it after the plan's approval, only for such a plan, and a yes is the only way in.

**Per-task checks dropped:** the implementer's report and its intake, the task reviewer, the plan's whole gate on each commit, and the gate run started ahead of a commit.

**Kept:** the plan gate and the proof on the base, one commit per task proven in its own worktree, the task's own tests as that proof, the before and after captures a `red-green` task must have on disk, the on-device checklist, and #809's refusal of a test run that ran no test, applied by the scripts to each test task's proof and to each package such a task touches. Output devcycle cannot read is accepted here, since no reviewer reads it. A package that ran no test on the base either is closed over like a red the base shares. The maintainer chose this over judging the final check by exit status alone, as the ticket had it.

**Added at the end:** the plan's gate and each touched package's tests on the final commit, run at most three times before the user decides, closed over a red only where the base is red too and then as `exhausted-with-residue`, and a first branch-review round that runs every lens as its own reviewer.

**Why:** a plan whose tasks wait on each other gives agents little to run in parallel, while each of its tasks still pays for a brief, a report, a review and a whole-gate run.

**What is unproven:** no paid run was made, so the token saving is unmeasured. So is whether the branch review catches what a task reviewer would have.

**Not covered:** packages that only depend on a touched one are not tested; a plan outside the limits runs as before; the run record holds no dispatch or verdict rows for these tasks.

**Closure of `playbooks/executing-waves.md`:** about 122,000 bytes, over its ceiling of 115,897: the in-session steps are a second way through the stage that the per-task cycle cannot hold. They sit in their own reference, so only a `walk=session` run loads them; the closure measure counts a conditional read all the same, so the ceiling stays raised.

```text
budget: context-budget.json playbooks/executing-waves.md 124788
budget: context-budget.json references/evidence.md 20537
```

## 2026-12-30 — A test run devcycle cannot read goes to the reviewer, who has to quote proof (#809)

**Decision:** the maintainer's. `scripts/test-evidence.mjs` reads an after capture as *ran*, *none* or *unrecognised*. It matches the shape of a test count instead of a list of runners, and needs that count above zero. *None* is refused at intake. *Unrecognised* passes intake, and the reviewer's accept then counts only with a line quoted from the run, which the script looks up (`references/evidence.md` § Whether a test ran). The fast path follows the same rule; under `--lens-review`, whose lenses write no verdict, such a run also takes the one task reviewer. `convention` tasks do not change.

**Why:** the fixed list refused passing runs of unittest, go, Maven, RSpec, PHPUnit, Gradle, mocha, minitest, test-unit, prove, ctest and Swift, and so stopped unattended runs on their first task. It also accepted `cargo test` and `node --test` runs with no test in them.

**What real output showed:** 77 captures from 19 runners, 49 of them kept in `tests/fixtures/runner-captures/`, with 14 more added in review: skipped and part-skipped runs, failing dotnet and go runs, and Swift XCTest runs. Gradle can print the same text whether tests ran or not, and `dotnet test` prints in the machine's language, so no pattern can decide every stack.

**Considered and rejected:** a summary pattern learned from the base proof or declared in the plan. The model would write it, it cannot tell the two Gradle runs apart, and the base may hold no test yet. Also rejected: an instruction to the reviewer with nothing checking it.

**Limits:** a silent success (`mvn -q`) is refused, as before. Some runs without a test still read as *ran*: a `node --test` file that holds no test, a go package whose tests were all skipped, and possibly an ExUnit older than 1.20 with every test excluded (not checked; 1.20.5 reads as *none*). The script checks that a quoted line exists, not that it proves a run.

**Supersedes:** the runner-by-runner summary patterns of #283 and #382.

```text
budget: context-budget.json playbooks/reviewing-code.md 93843
budget: context-budget.json agents/red-team-reviewer.md 33963
budget: context-budget.json agents/task-reviewer.md 36845
budget: context-budget.json references/evidence.md 19427
budget: context-budget.json playbooks/profiling-sessions.md 52227
budget: context-budget.json playbooks/writing-the-findings-document.md 76154
```

## 2026-12-30 — The run record counts what each review found, and doctor sets it beside its cost (#691)

**Decision:** one `findings` run-record row per review pass holds where it was caught (`task-review`, `branch-review`, `on-device`, `pull-request`) and a count per severity and outcome, never a finding's text (`references/ledger.md` § The findings row). Doctor reports the counts per version and catch point, the reviewers' cost per confirmed finding, and the confirmed pull-request comments as missed. The maintainer's three choices:

1. Outcomes are four: `fixed`, `deferred`, `refuted` and `unverified`. An `unverified` finding is shown and left out of cost per confirmed finding, which counts `fixed` and `deferred`.
2. Gate runs are reported beside the findings, without a severity, and scored as neither friction nor a win.
3. A defect found after the merge gets no entry; doctor says it is not measured.

**Why:** a run that finds fewer problems is cheaper, so without a record of what was found a weaker review reads as an improvement.

**Why the row is written at a boundary and not at the verdict:** an outcome is known only after the fix. The three in-cycle catch points are derived at the stage boundaries and the fast path's close from files already on disk, with no model call. A pass can cross several boundaries, so a changed pass is appended and the newest row counts. A pass that cannot be derived never stops a stage; it is written with null counts, so that an older row of it does not stand as its result.

**What the record cannot decide on its own:** whether a check is safe to cut. It shows what a check found, not which later check would have caught the same defect. It does not see defects found after the merge, in CI or without a reconcile, and a run without a reconcile reads "not known". A task-review note that did not block stays `unverified` even when it was right, and the same defect raised at two catch points counts twice.

**Considered and rejected:** writing the row where the verdict is recorded, before any outcome is known; a row per finding, which holds nothing more, since a finding has no other recorded attribute; the labelled-defect benchmark of #680 and any change to how a review or a gate runs, both outside this change.

**Supersedes:** nothing.

## 2026-12-30 — Every cycle that saves a plan asks for its approval (#833)

**Decision:** planning ends by asking the user to approve the plan whenever it saved one, and execution is refused until that answer is recorded for the plan as it stands. **Change something** revises the plan and asks again; **Stop here** leaves the cycle in planning. A cycle with `plan: none` is not asked, and a run that has already started goes on. `references/plan-approval.md` owns the question and the refused start; a delegated cycle keeps its extra spec check.

**Why:** the docs promised this approval and only delegated cycles asked for it and checked it, so an unattended run could start on a plan nobody had approved.

**On update:** a cycle with a saved plan and no started run is asked once.

**Considered and rejected:** a setting to switch the question off; counting `/clear` followed by `/devcycle:continue` as approval.

**Supersedes:** in 2026-12-27 — A request can delegate triage and spec approval, only the limit of the plan-approval check to delegated cycles.

## 2026-12-30 — Planning drafts every task in its own session: grouped, delegated and status-quo are removed (#605)

**Decision:** the maintainer's: `planningStrategy` offers `auto`, `inline` and `checkpointed`. The arms that drafted through subagents go with everything only they used: `agents/plan-drafter.md`, the interface lock, the edge checker and its repair round, and the `checker`, `drafter` and `repair` model roles. Spikes and the context pack stay. Entry A-4 of `docs/platform-assumptions/README.md` narrows to spikes and is now `simplify`.

**Why:** over 159 recorded plans, `inline` drafted 145, `checkpointed` 11, `grouped` 3, `delegated` and `status-quo` none. The three `grouped` plans held 8, 8 and 10 tasks, which the table sends inline, so the table never chose it; all 5 plans above 12 tasks were `checkpointed`.

**What changes under `auto`:** a large, wide, loosely coupled cut drafts `checkpointed` instead of `grouped`.

**Older values and records:** a stored, recorded or mid-cycle `grouped` or `status-quo` means `auto`, with no notice (`docs/design/README.md` § 20). A cycle stopped while drafting `grouped` drafts its missing tasks inline; checker findings it had not repaired are not raised again. Old run records stay readable, but doctor's `tier-fit` no longer flags an old checker row.

**The plan gate earns its cost, and stays as it is.** Over the 142 runs whose transcripts remain (2026-11-24 to 2026-12-29), at least one finding was settled by changing the plan in 99 (70%), an upper bound on real defects: it counts every finding with no matching override. The gate and its fix loop cost $103 of $859 main-thread planning spend (12%), a median of $0.40 per plan. Of about 3,260 distinct findings about 1,910 were overridden, 98% of them from `blastRadius` and `contentCoupling`.

**Closure of `playbooks/planning-waves.md`:** 72,064 bytes before, 63,917 after (`node scripts/context-report.mjs`).

**Considered and rejected:** removing only the setting values, which leaves the agent and its scripts unreachable; keeping `grouped`, an arm the table never chose; tuning the two noisy gate legs here.

**Supersedes:** 2026-11-20 — Planning decision table, grouped drafting and the interface lock, for all but the table's inline and split limits; 2026-11-19 — Planning drafters run as `devcycle:plan-drafter`; and the delegated drafting, merge and edge checker of the 2026-11-11 entries.

```text
budget: context-budget.json agents/plan-drafter.md retired
```

## 2026-12-30 — Reconcile refuses blank posts, names files instead of commits, and stops when redaction fails (#678, #687, #763)

**Decision:** three rules for reconcile and the pull-request posts:

- a reply or review holding blank text is refused whole, a blank review summary included; restoring the user's own parked draft is not checked;
- a reply to a fix names the changed file, never a commit id;
- a comment that cannot be redacted stops the intake, which stores no comment at all.

**Why:** the review posted on 2026-12-22 carried 11 empty comments, one rebase left 33 replies to edit by hand, and unredacted text could be stored with every test green.

**What is given up:** no comment is answered while the redactor is broken. The alternative, a placeholder for the text, leaves nothing to judge and makes a second failed run drop the comments as seen.

**Open:** `scripts/issue-intake.mjs` still keeps the original text when its redactor fails.

## 2026-12-30 — The git guard is judged in process by its tests (#824)

**Decision:** `hooks/block-destructive-git.mjs` exports one function, `judgeCall`, that gives the verdict for a parsed hook input, and its test file asks that function. Claude Code starts the hook file as before. A few cases still start the process.

**Why:** the test file started one Node process per decision, about 95 % of its 199 s.

**What is given up:** most cases no longer cover stdin and the printed output. The cases that start the process cover those.

**Decided with it:** the two stop hooks load their libraries only once a cycle is in reach (#815). A background wait nobody can explain has its own label in the profiler (#817).

**Measured and left alone:** #816 and #818, scripts at about 15 s and start-up at about 18 s per cycle.

**Supersedes:** nothing.

## 2026-12-29 — A review spends fewer agents on fixes and re-reviews (#813)

**Decision:** the maintainer's, for branch review and reconcile:

- one fix agent per group of findings that share files;
- another review round for `critical` and `high` findings only, and one fix per `medium` finding;
- one combined reviewer on every re-review;
- a red gate that no blocking fix caused is repaired without a review.

**Why:** the count on record in "The unattended driver ends after the last wave", below.

**What is given up:** no reviewer reads a `medium` fix of a round that needs no re-review. The report marks each such fix.

**Open:** how many agents this saves is not measured.

**Supersedes:** the re-review of `medium` findings in 2026-12-25 — Review findings: medium ones are fixed at once, unverified serious ones block; for a branch review's re-reviews, the lens plan of 2026-12-18 — single review scales its lenses to the diff; and for a red that no blocking fix caused, the open round of 2026-12-27 — One whole gate per review-fix round, run by a script.

```text
budget: context-budget.json playbooks/receiving-review.md 122244
```

## 2026-12-29 — The unattended driver ends after the last wave (#813)

**Decision:** the maintainer's: the driver ends at the branch-review handoff, whatever the `drive:` row says. Branch review, on-device verification and finish are started from a session.

**Why:** an unattended review spends most of a usage limit with nobody watching what it spawns (assumption: the maintainer's count is 36 agents in one 3-round review of 32 files). Control over that start matters more than the waiting time #813 saved.

**Kept from #813:** a review round cut off among its fixes is finished first; `playbooks/finishing-the-cycle.md` § Before anything is pushed runs before the push; an open PR is updated, not opened twice, and lists the review's carry-overs; the cap rule for a last round that died without a verdict; the `fix-<round>-<n>` stage-log key. An older row's `through=finish` is ignored and left in place. The reset rule alone decides whether the session watching a run goes on into the review.

**Considered and rejected:** a stop in the watching session before the review, which was offered and not chosen.

**Supersedes:** 2026-12-27 — An unattended run goes on through branch review and finish.

## 2026-12-28 — The plan gate fails on what a task takes away, and pinned tests say what turns them red (#622, #710, #719)

**Decision:**

- **Three stated relations** join `blastRadius` and fail the plan: a test asserting text the task edits, a SQL test calling a function its migration touches, and a moved file's old path. A test that does not name the edited file and a SQL table are notes.
- **A removed export never fails a plan.** Where a sentence with a present-tense removal verb names, in a code span, an export of a listed file, the unlisted files using it make one note per task, file and name.
- **A file-wide override still clears tests** for the name relation, and never clears a stated finding.
- **A test selector** that matches no test file fails (`briefFacts`).
- **A git command the guard denies** fails where a step prescribes it and stays a note where the brief quotes it.
- **`Red if`:** every pinned test of a `red-green` task names the change that must turn it red. The gate fails a task with no such line and notes one with too few; the task reviewer traces them.

**Why:** #622 traced three tests left out of a Files block, each waved through by a file-wide override whose note nobody read. Pinned tests that cannot fail for their stated reason passed every later check (#719). A removed export failed the plan at first. Three review rounds of patches to a reader judging negation, subjects, conditions and places in free prose each introduced a new defect, and the rule that replaced it, failing only a plain imperative step (``Delete `x`.``), still did: it failed a sentence whose condition stood on the next line and only noted ``Delete the function `x`.``.

**Measured** on 74 local plans dated November and December 2026, each against the tree at its branch base (assumption: local plans, not in the repo): 4 false findings, at most two in one plan, the limit of the 2026-11-27 decision (#505), and 13 removal notes on 8 of the plans, at most three in one.

**Rejected:** a file-wide override that clears non-test files only, as #622 filed it. It adds 1,861 findings on the same plans, 6 of them on tests that changed. Also an ESLint-from-the-root check: no real case turned up.

**Known limits:** the gate reads words. Of 97 removed exports that other files used, 23 are read and can note; the other 74 are never read, 46 of them because the task never puts the name in a code span. A passive removal ("`x` is removed.") gives no note, nor does a name on another line than its verb, while a negated step gives one though it removes nothing. A passing plan prints notes as a count unless `--verbose` asks. It saw 34 of 36 moves. It misses an edit whose old text the plan does not quote, a migration described only in prose, SQL tests outside a test directory and without a test name, a renamed file or a file name the repo holds twice, and files that should move along. A test selector's positional argument is checked only where it contains `/` and sits in a test directory or carries a test name, so `node --test missing.test.mjs`, `vitest run src/componets` and `node --test src/` pass. It proves a `Red if` line exists, not that it is true.

**Not measured:** how many defects this catches in live plans, and whether the lines make tests stronger.

**Supersedes:** the note-only guard check of 2026-11-05 (#321, #276), whose tightening criterion this meets.

```text
budget: surface-budget.json allHopsBytes:playbooks/planning-waves.md 156668
budget: context-budget.json playbooks/profiling-sessions.md 49712
budget: context-budget.json agents/implementer.md 26073
budget: context-budget.json agents/plan-drafter.md 16903
```

## 2026-12-28 — A refused early gate run waits for the next HEAD (#661)

**Decision:** a task whose report is accepted for review joins a waiting list, and the first task on it gets a gate run on the current `HEAD` at each intake, landed commit and rejection. A task leaves the list when its commit lands or its round is rejected. When a run's result counts is unchanged. The run record names why a commit got no early run (`freshReason`), so the check after the release needs no transcripts.

**Why:** of 82 commits in real cycles 34 did not reuse an early run, 31 of them because a checkout holds one run tied to `HEAD`, none because content changed. In a replay of 13 real waves the wait after the last accept falls from 105 to 85 minutes (an estimate).

**Considered and rejected:** stacked proofs, which gave the same 85 minutes landing in accept order, and 79 in fixed order with a new waiting state for the coordinator; two gates at once, 402 s each against 231 s alone; matching by tree alone.

**Supersedes:** the 2026-12-25 entry on #661 stands, except that a refused or overtaken run is no longer dropped.

## 2026-12-28 — Shell reads keep their permission review (#823)

**Decision:** agents are told to print files with `Read`, because a shell command that only reads often waits for a permission review (62% of such calls in three runs) and `Read` rarely does (3%). Nothing enforces this, and devcycle neither approves such commands itself nor switches Grep and Glob on. § Read discipline no longer assumes those two tools, and `agents/plan-drafter.md` points at it in place of its own copy.

**Why:** in three full runs 756 shell calls only read, and they waited 24.0 of all 46.6 summed minutes. On the critical path that is about 1.2 to 1.8 minutes of a 92 to 127 minute run (assumption: the path share equals the summed share). No time saving is expected from the wording: while the earlier rule stood, 64% of implementer shell calls held a file print, and 61% after it was deleted (the count includes `| head` and `| tail`, so only the trend is evidence). All 7 recorded plan drafters broke the copy in their own file.

**Considered and rejected:** approving commands proven to only read, which skips Claude Code's safety review for every user to save 1 to 2% of a run, and whose safe lists had holes in two other projects; refusing shell prints in the hook, whose extra request per agent likely cancels the gain; switching Grep and Glob on for unattended sessions, which is not known to reach subagents.

**Supersedes:** nothing. The 2026-12-25 entry that deleted the rule against printing files through Bash (#697) stands: this is a preference on elapsed time, not a ban on token grounds.

## 2026-12-27 — A request can delegate triage and spec approval (#722)

**Decision:** when the user's own request tells the agent to decide in the user's place and names approval of the spec, the agent settles triage and brainstorm for that one cycle and approves the spec under its own mark. Text from an issue or a ticket file never delegates. Every other gate stays the user's, the short path is barred, a risky point is asked, and the cycle's execution refuses to start without the user's recorded plan approval.

**Why:** the user starts several cycles in parallel and is away for their first questions. An agent had to break either the request or the rule that every gate is the user's, and nothing on disk showed who approved the spec. The plan approval is checked because it is then the first thing the user sees, and no script checked it before.

**Considered and rejected:** a setting, which would delegate every cycle; a fixed phrase, which the user would have to remember; a hook that records the words as they are sent, which can match only fixed phrases; written rules without the script refusals.

**Supersedes:** nothing. It is the one exception to "An agent never acts for the user" in the 2026-10-13 entry — Unattended execution; the rest of that entry stands, and a delegation never opts a cycle into an unattended run.

**Budgets:** the rule in `commands/cycle.md`, the new `references/delegated-approval.md`, and the rows and pointers in the files that load them.

```text
budget: surface-budget.json surfaceTotal 8788
budget: context-budget.json commands/continue.md 94177
budget: context-budget.json commands/cycle.md 87706
budget: context-budget.json playbooks/reviewing-the-branch.md 54829
budget: context-budget.json references/handoff.md 12907
```

## 2026-12-27 — An unattended run goes on through branch review and finish (#813)

*(Superseded 2026-12-29, above: the driver ends after the last wave, and `through=finish` is ignored.)*

**Decision:**

- **Three boundaries.** The driver stands in for the user at wave → wave, execution → branch-review and branch-review → finish (no rendered surface), and nowhere else.
- **Same opt-in.** **Start unattended** or `executionMode` `unattended` covers the waves, the branch review and finish under `gitPolicy`; the row records it as `through=finish`. A row from before has none and keeps ending at the branch review: nothing adds it and nothing asks.
- **Models.** The branch review runs on the ceiling, the model the cycle was opted in on; finish runs on the coordinator's model.

**Why:** the time between sessions, 41.1 hours in all, of the 38 cycles that the critical-path profile ([`docs/audits/2026-12-26-critical-path-profile.md`](../audits/2026-12-26-critical-path-profile.md)) read: all finished, started 2026-12-23 to 2026-12-26, in devcycle and two app projects.

| Wait | Hours |
| --- | --- |
| Stops the person made, which a run never overrides | about 22 |
| Branch reviews nobody could start | 14.3 |
| Everything else, an 84-minute handoff from review to finish included | about 5 |

On-device is left out: the sample shows about half an hour there beyond one deliberate stop, and the Claude Code pages on Chrome and headless mode (https://code.claude.com/docs/en/chrome.md, https://code.claude.com/docs/en/headless.md, read 2026-12-27) do not say whether a headless session can use Chrome.

**Supersedes** the one-gate rule of 2026-10-13 — Unattended execution, for rows carrying `through=finish`. The rest of that entry stands.

Naming the three boundaries in `references/handoff.md` raises one ceiling:

```text
budget: context-budget.json playbooks/executing-waves.md 115897
```

## 2026-12-27 — One call per dispatch step, with the verdict in its own process (#811)

**Decision:** `scripts/task-next.mjs` is the coordinator's one call after each Agent call. It runs the intake itself and starts the verdict as a detached process (`scripts/verdict-step.mjs`), one per checkout, which later calls read.

**Why:**

- A dispatch and its review took four script calls between the Agent calls, each resending the session's context; they now take two.
- The verdict's commit waits for the task's gate, which can outlast a Bash call, so it cannot run inside the call that asks for it.

The effect on real runs is not measured yet.

## 2026-12-27 — A stage boundary is one script call (#811)

**Decision:** `scripts/stage-boundary.mjs` writes the stage row, rewrites the state file, probes the depth, marks the handoff and prints the block and the next stage's entry in one call. It reads the context action from `references/handoff.md`'s table and keeps a receipt in `.devcycle/boundary.json`, so running it again writes nothing twice. `scripts/handoff-mark.mjs` stays with its command line unchanged: the driver, `/devcycle:stop` and the fast path's clear call it. Because the call moves the stage the table's row names, the table changed with it: `audit → (end)` and `diagnosis → scoping` gained rows, `receiving-review → brainstorm` lost its row since a reopen is only ever recommended, and a stage that stops to wait for the user is never told to `Continue`.

**Why:** the median boundary took 3 requests (assumption: counted once from local transcripts), each of which resends the session's context, and every separate step was one a session could skip or order wrongly.

## 2026-12-27 — One whole gate per review-fix round, run by a script (#812)

*(Superseded in part 2026-12-29, above: a red that no blocking fix caused is repaired without a review.)*

**Decision:** in branch review the coordinator commits a round's fixes and proves the round's last commit once, with `scripts/fix-round-gate.mjs`, beside the narrow re-review. The gate is not run per fix, not typed by hand and not run again on a commit already proven green. A red gate keeps the round open like a blocking finding.

**Why:** over 38 finished cycles these gates, typed by hand, were the largest group of test time outside a gate call: about 6 of 22.5 path hours, one cycle running the gate of its first fix four times (figures on #812). `playbooks/reviewing-the-branch.md` named the gate but no command for it.

**What is given up:** a fix commit in the middle of a round is not proven on its own. No round closes, and the stage does not end, on an unproven commit.

## 2026-12-27 — Implementers and reviewers run no whole suite or gate of their own (#812)

**Decision:** outside an evidence capture they run the task's own test command or the test files the change reaches. `references/evidence.md` § How wide to test owns the rule, and the brief says whose run the gate is. It is a written rule; no hook refuses a wide run.

**Why:** over 38 finished cycles, the implementers' own whole-suite runs turned few tests red that were not broken on purpose (a doctor drift test, a coverage guard and a timing test among them), and the gate runs the suite again at commit. Removing the agents' wide runs saves 4.3 minutes per cycle on average in replay and 0.4 in the median cycle (figures on #812), too little to risk a hook that blocks a legitimate run.

**Revisit** when the `tests` table of `perf-baseline.mjs report`, read over cycles run after this change, still shows whole-suite runs by implementers or reviewers.

The rule's text raises two ceilings:

```text
budget: context-budget.json agents/red-team-reviewer.md 31966
budget: context-budget.json references/evidence.md 17356
```

## 2026-12-27 — Profiling is built into devcycle only as reading finished transcripts (#789)

**Decision:**

- **Built in.** The critical path and the what-if figures of finished runs go into doctor, in #628.
- **Not built in.** No tracing switched on by default, no new hook and no new record. Tracing stays a manual switch for the figures only traces hold, such as permission waits.

**Why:**

- The rule was fixed before measuring: profiling is built in only if it adds no time to a cycle.
- Reading one finished run took 0.13 to 0.88 s at a 1-minute load of 7.4, and runs only when a person asks.
- Tracing measured a median -23.9 ms per tool call over 5 pairs that ranged from -137.7 to +288.1 ms, so the measurement does not show that it adds no time.

**Revisit** when a measurement on a quiet machine, with enough pairs to bound the effect, shows that tracing adds no time.

Figures and their commands: `docs/audits/2026-12-26-critical-path-profile.md` § Built-in profiling.

## 2026-12-27 — Speed work is measured against halving a cycle's median elapsed time (#789)

**Decision:** the roadmap's speed work is measured against half a cycle's median elapsed time, counted as each run's stage wall-clock added up. When the target was chosen that median was 232 minutes over the 36 runs that had reached execution, finished or not, so the target is **116 minutes**. Agent-active time is reported beside it (153 minutes then). Compare runs at similar changed lines.

It is measured by this command, where `<version>` is the first version counted and `--as-of <time>` pins a reading:

```sh
node scripts/perf-baseline.mjs report --since <version> --table target
```

Progress is read from the row marked `(the target)`, over every run that reached execution. `--since 0.41.5 --as-of 2026-12-26T11:31:00Z` gives the 232 again in that row.

**Why:**

- Elapsed time is what a person waits for. The critical path's length also counts the time no stage window covers, so it is a second view and a longer one: 265.3 minutes against 238.5 of stage wall-clock over the 38 finished runs the audit pins. `scripts/perf-mine.mjs` (`DEFINITIONS`) defines both.
- In replay, the 13 classes of time that keep every check leave a median 110.2 stage minutes when removed entirely and 183.1 when halved, so with every check kept the target is reached only if nearly all of that time goes. The waits between sessions are part of it, since without them the other 12 leave 137.2. With the gate runs or the repeated gate runs dropped they are not needed (91.7 and 101.0 minutes are left without them), but with the review agents dropped they still are: the other 12 and the review agents leave 127.4.
- Removing nearly all of that time is not realistic (assumption). So reaching the target with every check kept needs shorter waits between sessions and also changes a replay cannot express (work run side by side, or done differently). With gate runs removed on top of the 13, 70.1 minutes are left.

Levers and their savings: `docs/audits/2026-12-26-critical-path-profile.md` § Levers.

## 2026-12-26 — The plan gate reads step commands, and the scan shares one extension set (#538, #539, #545, #686)

**Decision:**

- A `green-green` baseline step runs the gate or the written `**Test command:**` line. An inferred command does not count, because a shortened step would match itself.
  Any command in step 1 may be that one, or a `capture-evidence.mjs` call, so a precheck beside it passes.
- A repo-wide step command is only a note.
- A `red-green` task lists its test file or says why not.
- `--scan` and the stub rule read `SOURCE_EXTENSIONS`, while the failing blast-radius gate keeps JS/TS/Python.

**Why:** #539 as filed asked for the gate alone, which contradicts the 2026-12-20 decision (#653).

**Measured:** on 57 plans dated November and December 2026 the test-file rule adds no finding and the baseline rule
adds 11, all in plans older than the 2026-12-20 rule, each an undeclared narrower baseline (assumption: local plans,
not in the repo).

**Known limits:** a script run without `run` (`yarn lint`) is not followed, and a step that runs a tool the gate
reaches only through another script is not noted. An interpreter's script is compared without its own subcommand,
so `python manage.py migrate` is noted beside a gate's `python manage.py test`. `deno run -A <script>` is not noted.

## 2026-12-26 — A task whose only output is untracked finishes without a commit (#711)

**Decision:**

- **Declared, never inferred.** A plan task names its proof on an `**Untracked output:**` line. Without it, a task with nothing to commit still stops, since that usually means the work is missing.
- **The `committed` ledger event is reused** with the outcome `no commit (untracked output)`. Every reader that decides whether a task is done keys on that event, so dependents unblock and a resume works. A new event would need every reader and a ledger format bump; an empty commit would put noise in the branch history.
- **No gate run.** No tracked content changed, so the gate could only repeat what `HEAD` already answered. No `commit` row and no `gate-pass-clean` event claims otherwise.
- **"No tracked file changed" means since the task was first dispatched**, by ctime, and leaves out the files of the plan's unfinished tasks. A clean-tree rule would stop on a sibling's edits and on what the user had uncommitted before the run.
- **The plan gate also fails an undeclared task that lists only ignored files**: it is certain to stop at its commit.

**Known limits:** a tracked file deleted before the run has no ctime and stops the task; an edit to an unfinished sibling's file is put down to that sibling; a submodule git shows as changed counts whenever it changed, its directory's time saying nothing about its files; a sibling task covers such a submodule only by listing it or a directory above it; a submodule nested inside one that is set to ignore its changes is not seen; the progress panel shows the task as committed.

## 2026-12-26 — The git guard gets no exception for the temp root (#717, #742)

**Decision:** a throwaway repository is built by a Node program in two calls, one that writes it and one that runs it. The guard gets no exception for the temp root. Denials are recorded without the command text (#742).

**Why:** an exception would have to resolve `cd`, `-C`, symlinks, `GIT_DIR` and linked worktrees, and one miss reaches the user's checkout (#717).

## 2026-12-26 — The Windows unit tests stay before merge, and their known flakes are fixed at the cause (#788)

**Decision:** `validate.yml` keeps running the Windows unit tests on every code change before it merges, with the same shards, tiers, tree reuse and required check. The failures whose cause is known are fixed there:

- Tests whose scripts read process start times get the inherited environment, without what names a session or a driver. In a nearly empty one, PowerShell can hang until its limit, 15 s for each start-time read. Having `workflows/lib/platform.js` supply a `PSModulePath` holding only Windows PowerShell's own module folder was tried and dropped: both kinds of read still hung (run 51959940496). A caller that starts the scripts in such an environment is therefore still affected.
- A starter of the unattended driver waits up to 15 s, not 2 s, for another starter's reclaim (`scripts/drive-lock.mjs`), and tries once more when its own process query used up that wait.
- Three kinds of test no longer depend on luck: a report and a dispatch falling in the same second, a cold process listing finishing within the leftover hook's 4 s, and an exited process's pid staying unused.

**Why:** between 2026-12-13 and 2026-12-26 Windows caught three product defects before merge that Linux could not see: the commit proof ran uncommitted source, every evidence capture exited 1, and a directory in place of an advisor transcript was not reported as unreadable (a feature since removed). The first two are in the path of every gated task. Of 22 Windows-only failed shards, 14 were real and 8 flaky; another 12 shards timed out, pushed over the limit by the PowerShell hang together with the size of the suite and slow runners. The cost: in 82 runs whose first attempt was green, Windows finished a median 243 s after every other job (361 s at the 90th percentile); 22 of 114 runs with Windows tests were red for Windows alone; and at least ten commits exist only because of it. Runner time is free for a public repository.

**Not chosen:**

- Running Windows after the merge to `dev`: PRs would not wait, but `dev` could be red until a Windows defect is fixed.
- Running it only for releases and weekly: a failure could come from a week of merges.
- Dropping it: Windows support would be untested.
- A small set of Windows tests: the three defects were in ordinary scripts, and no rule was found that would have picked their tests.

**Exception to rule C-4** ([What CI must contain](#2026-12-12--what-ci-must-contain-and-how-it-is-run-576)): the `task-intake` test that a report bound for review starts the gate failed once on Windows, for a reason not found. It is neither fixed nor skipped, since a skip would lose its Windows coverage over one failure. #790 tracks it with its likely cause: `atomicWrite` fails on Windows while another process reads the file.

**Corrects:** the reason in [A Windows test shard times out after 19 minutes](#2026-12-25--a-windows-test-shard-times-out-after-19-minutes-751). The shards were slow not only because the suite had grown: the PowerShell hang added to it. The 19 minutes stay until runs after this change have been measured.

## 2026-12-26 — The task-size bound is estimated, enforced at the plan gate and compared at the commit (#669)

Phase 2 of #669, for the bound decided in phase 1 (the entry below).

**Decision:**

- **Estimate early, record both.** Each task states `**Estimated lines:**`. The task cut warns about a task above the bound or unestimated, the plan gate's `taskSize` leg fails one that has no estimate, a malformed one, or one above the bound with no reason, and the run record keeps the estimate beside the committed lines, which doctor prints together.
- **One constant** in `scripts/task-size-check.mjs`; the rule in prose is `playbooks/planning-waves.md` § Plan mechanics, and a test fails when the two numbers differ.
- **A report, not a gate, after planning.** A commit larger than its estimate neither fails nor warns.
- **The size is recorded at the commit**, because a squash merge drops the task commits.
- **Older plans get no exemption:** one would also let through a new plan that forgot every estimate. A plan that reaches the gate again needs the lines added.

**Why:** a bound nothing checks is not followed, and the second measurement phase 1 asked for needs the sizes on record. Checking only after drafting would find a large task once it was paid for, and correcting the next plan from past errors has no estimates to learn from yet.

**How rough an estimate is:** in 372 past tasks the commit changed a median of 0.8 times the lines of the task's own plan text, half between 0.6 and 1.3 times (assumption: a one-off local scan, not in the repository).

**Already ruled out by phase 1:** a file limit, a fan-out wave with an integration task, checkpoint commits, and any change to what a Files block lists.

**Not measured:** planning cost, because the planning benchmark is paid.

**Supersedes:** "No rule or script enforces it yet" in the phase 1 entry.

## 2026-12-26 — Read-only agents get write limits, and the browser guard acts only in a cycle or a verify (#734, #735)

**Decision:**

- **Write limits.** `Write` and `Edit` of `devcycle:task-reviewer` reach only findings files and those of `devcycle:plan-drafter` only draft task files, matched by name, so another task's, round's or run's file passes; `devcycle:red-team-reviewer` and `devcycle:spec-reviewer` write none, in a cycle and outside one (`hooks/lib/agent-write-limits.mjs`). The agent files point at the hooks instead of repeating what they refuse.
- **Browser guard.** It denies only while a cycle is active above the call, or in the session running a standalone `/devcycle:verify`, which marks itself because it writes no state file. Each session has its own mark, which only the end of its walk removes (a restart of the app keeps it) and which expires after four hours.
- **Claim-marker sentence.** It stays in both `playbooks/executing-waves.md` and `agents/implementer.md`: since #774 the implementer no longer reads the section that owns it.

**Why:**

- A limit held only by prose did not bind an agent whose `tools:` grant allows the write.
- Only the `devcycle:` spelling is limited, since a bare `task-reviewer` may be a user's own agent.
- The limits live in `hooks/answer-recorder.mjs`, which already runs on every `Write` and `Edit`, so no call starts another process.
- The session binding and the four hours keep a crashed verify run's marker from binding other work.

**Not covered:** a write through `Bash`, such as a redirect (`docs/known-issues.md`).

**Supersedes:** the reach into every session, cycle or not, that the 2026-08-20 entry on shipping hooks accepted.

## 2026-12-26 — A plan task has a size bound of about 500 changed lines, and no file limit (#669)

Phase 1 of #669: the decision only. No rule or script enforces it yet; that is phase 2.

**Decision:**

- **Bound.** A task is planned to change at most about 500 lines, added plus deleted, tests included. The number is provisional. There is no limit on files.
- **Split trigger.** A task expected to pass the bound is split where a reviewer could reject one part and accept the other. The parts own separate files, and share a wave unless one needs the other. Where no such line exists, the task stays whole and the plan says why.
- **One change across many files** is one task until it passes the bound. The 27-file task that prompted the issue changed 329 lines, so it would stay one task.
- **Interrupted work.** No checkpoint commits and no notes written by the agent. The note decided for #540 and #623 (#784, the entry below) covers it: when a task is dispatched again, its brief gets a note, built from disk, on what the earlier attempt left.
- **Waves.** "Fewer, larger waves" in `playbooks/planning-waves.md` stays, and so does what a task's Files block lists.

**Why:** in devcycle's own runs, reviewers reject larger changes more often, and no effect of the number of files shows up.

**Measured** on 907 tasks from 157 runs, 2026-08-16 to 2026-12-26: run records joined to each task's commits. The scan was a one-off on one machine; neither it nor the run records are in the repository. It kept numbered plan tasks that have an implementer dispatch and a review verdict on record, and whose recorded commits all resolve, are shared with no other task and touch a file outside `docs/superpowers/` (paths left out of the sizes). Implementers ran on Sonnet 5.5 (471 tasks), Opus 5.5 (137), Sonnet 5.6 (82), Sonnet 5 (77), Opus 4.8 (53), Opus 5 (22) and Haiku 4.5 (3); 62 recorded only an alias. "Rejected" is the reviewer's first verdict; a round lost to a red gate is not counted. Brackets are 95% intervals.

| Rejected | At or below | Above |
| --- | --- | --- |
| 500 lines, all models | 62 of 851, 7% (6-9) | 13 of 56, 23% (14-36) |
| 500 lines, Sonnet 5.5 and 5.6 | 34 of 513, 7% (5-9) | 9 of 40, 23% (12-38) |
| 300 lines, all models | 53 of 759, 7% (5-9) | 22 of 148, 15% (10-21) |
| 3 files, all models | 30 of 390, 8% (5-11) | 45 of 517, 9% (7-11) |
| 12 files, all models | 70 of 845, 8% (7-10) | 5 of 62, 8% (3-18) |

Each row above looks at one size alone, so the other is mixed into it. With both counted together, every doubling of changed lines raises the odds of a rejection (rejected tasks per accepted one) by 41%, more than chance would explain, while no effect of the number of files can be detected (the odds are multiplied by 0.94, which chance alone easily explains).

In 1,146 tasks from other repositories, 682 of them on Sonnet 5.5 or 5.6, 6% were rejected up to 500 lines and 10% above, and 7% up to 3 files and 6% above.

**How far the data carries:**

- It shows that large tasks are rejected more often. It is too thin to place the line: 56 tasks are above 500 lines, 40 of them on Sonnet 5.5 or 5.6.
- The sizes are final, so a fix adds lines to a rejected task. For 222 tasks the diff was measured before the first verdict, and there the rise starts nearer 300 lines: 9 of 173 rejected up to 300, 6 of 23 from 301 to 500, 5 of 26 above. The user chose 500 knowing this.
- Rejection is the only quality measure. Defects found later were not traced to a task.

**The bound is a limit on one bad task, not a saving.** On Sonnet 5.5 and 5.6 there is no size at which cost jumps. The largest tasks cost the most each, but cost per 1,000 changed lines (a size group's total implementer cost divided by its total lines) falls in every group below, from $7.57 to $1.85:

| Changed lines | First implementer run, median | Implementer cost per task, median | Tasks with a cost |
| --- | --- | --- | --- |
| 1-100 | 5.2 min | $0.34 | 134 |
| 101-200 | 6.0 min | $0.49 | 103 |
| 201-300 | 7.7 min | $0.75 | 52 |
| 301-500 | 6.2 min | $0.73 | 47 |
| above 500 | 9.6 min | $1.36 | 33 |

Rejections per 1,000 changed lines do not fall with smaller tasks: 0.29 for tasks of 201 to 500 lines (219 tasks), 0.24 above (56). Each extra task costs an implementer start of about $0.29 (349 tasks, Sonnet 5.5 and 5.6), a review of $0.23 (median of 360, Sonnet 5.5), a whole gate of 4.9 minutes (median, #661) and a commit.

**A file limit would slow most waves.** Replaying 230 unattended waves on Sonnet 5.5 and 5.6 with every task cut to 3 files changes 179 of them. The longest implementer gets a median 1.1 minutes shorter, and 8 of the 179 finish sooner at 4.9 minutes per extra gate. If the extra gates took no time, the saving would be 501 of the about 5,100 minutes that the sessions running those waves took (10%). The replay runs gates one after another; since #661 a gate can overlap the review.

**Interrupted dispatches:** 9 of 646 implementer runs in November and December 2026, all but four of the 646 on Sonnet 5.5 or 5.6, ended without a report, 4 of them at a usage limit. They cost about 2% of what the runs cost. That is too few to set a size by.

**Do smaller tasks mean more session restarts?** Only when they add waves. In all 37 unattended runs that ran undisturbed and recorded a wave count, there was one session per wave. Extra tasks in the same wave add none; a separate integration task after them would add one.

**Published figures kept.** Pages were read on 2026-12-26.

| Figure | Model and task type | What it supports |
| --- | --- | --- |
| Three generic ways of splitting scored 1.4 to 9.2 points below one agent; splitting only where the work separates was about level ([2609.19759](https://arxiv.org/html/2609.19759), preprint) | GPT-5.6 Luna and DeepSeek-V4-Pro, coding benchmarks, 2026; no Claude model | splitting has a price |
| Agents match the reference up to about 5 files, then change too few ([2608.09802](https://arxiv.org/html/2608.09802)) | Sonnet 4.6 and Kimi-K2.5, multi-file coding, 2026 | the case against having no file limit |
| 16 agents were stuck on one task until it was divided by file ([Anthropic](https://www.anthropic.com/engineering/building-c-compiler)) | Opus 4.6, coding, 2026 | split where the work separates |

The second one conflicts with the data above, and the user chose the local data. The paper's own reading is that the agents did not fail to find the right files: they often edited the core files and stopped short of peripheral call sites, documentation, configuration files and test fixtures that needed the same change.

**Published figures dropped:**

A figure was kept only if it was measured on a current model, meaning one released in 2026. Most rows below are older; CAID and AgenticFlict are out for other reasons, given in their rows.

| Source | Why |
| --- | --- |
| SWE-Bench Pro, success falls as files rise | measured on Opus 4.1 and GPT-5, 2025 |
| SWE-Bench Mobile, 18% against 2% | measured on late-2025 models such as Opus 4.5 and GPT 5.2, on one iOS codebase |
| METR, about 50 minutes | measured on Claude 3.7 Sonnet, and in human task time, which a plan does not hold |
| CAID, +25.6% and +14.7% | a gain to copy must show on a current Claude model, which devcycle runs on: these are on MiniMax 2.5, and Claude Sonnet 4.5 (2025) gained only about 6 points on each of two benchmarks, at 2 times the cost on PaperBench and about 4 times on Commit0-Lite |
| MAST, +15.6% | measured on one multi-agent system, ChatDev, traced on GPT-4o |
| ADaPT | tested on text games and web tasks, 2023 |
| Agentless | tested on SWE-bench Lite, 2024 |
| AgenticFlict, 27.67% | counts conflicts between unrelated pull requests, not between parallel tasks |
| Anthropic, long-running harnesses | Opus 4.5 (2025), building a whole app from one prompt, not a planned task |
| Anthropic, multi-agent research | Opus 4 and Sonnet 4, on web research |

The planning rules the issue quotes from superpowers, BMAD-METHOD, spec-kit, claude-task-master, Kiro, GSD, Codex, Cognition and Claude Code's agent teams come without a measurement. BMAD-METHOD's "roughly 500 changed lines (excluding tests)" agrees with the bound but is no evidence for it.

**Compared with [anthropics/claude-cookbooks](https://github.com/anthropics/claude-cookbooks)** at `6456e201` (2026-12-15). No notebook sizes a coding task in files or lines, and none covers one edit across many files. No pattern leads to a change here.

| Pattern | Notebook | devcycle today | Change |
| --- | --- | --- | --- |
| Chaining, routing, parallel calls | `patterns/agents/basic_workflows.ipynb` | stages, model tiers, waves | none |
| Orchestrator splits the work at run time | `patterns/agents/orchestrator_workers.ipynb`, `async_multi_agent_orchestration.ipynb`, `latency_multi_agent.ipynb` | the plan fixes tasks and waves first | none |
| Evaluator loop without a round cap | `patterns/agents/evaluator_optimizer.ipynb` | a reviewer per task, 3 rounds at most | none |
| Large model plans, small ones work; narrower briefs "raised our bill" | `managed_agents/CMA_plan_big_execute_small.ipynb` | session model plans, Sonnet implements | none; supports a loose bound |
| One agent from issue to PR | `managed_agents/CMA_orchestrate_issue_to_pr.ipynb` | one implementer per task | none |
| Test, read, fix loop | `managed_agents/CMA_iterate_fix_failing_tests.ipynb` | red and green captures per task | none |
| Grader that cannot see the writer's reasoning | `managed_agents/CMA_verify_with_outcome_grader.ipynb` | a fresh reviewer gets the brief, report and diff | none |
| Specialists with their own tools | `managed_agents/CMA_coordinate_specialist_team.ipynb` | separate implementer, reviewer and researcher | none |
| Spend cap; files "stay intact" at the pause | `managed_agents/CMA_cap_session_spend.ipynb` | edits stay in the tree after a cut-off | the #540 note (#784) |
| Advisor on demand | `managed_agents/CMA_consult_an_advisor.ipynb` | removed (2026-12-24, #726) | none |
| Exploring an unfamiliar codebase | `managed_agents/CMA_explore_unfamiliar_codebase.ipynb` | research before planning | none |
| A script holds the plan; finished agents are not redone | `claude_agent_sdk/08_Dynamic_workflows.ipynb` | plan file, wave script, ledger | none |
| Code decides every proof and fix | `claude_agent_sdk/pr_review_crew/` | scripts run each gate and commit | none |
| Notes that outlive the context | `tool_use/context_engineering/`, `tool_use/automatic-context-compaction.ipynb` | state file, ledger, stage log | none |

**Not chosen:**

- The issue's starting point, about 3 files or 200 lines: it flags 583 of the 907 tasks (64%), against 56 (6%) for 500 lines. In other repositories the 500-line bound applies far more often: 251 of 1,146 tasks (22%) are above it, 151 of them among the 682 on Sonnet 5.5 or 5.6 (also 22%).
- A fan-out of parallel tasks plus an integration task for every wide edit: it adds a review, a gate and a commit per task, and one wave.
- A bound on plan steps: 7 of 32 tasks with more than 8 steps were rejected, against 13 of 190 with fewer. Too few tasks, but a possible second signal.
- No bound: cheapest on average, but nothing would stop an outlier.

**Left to phase 2:** lines are unknown when a plan is written, so the planner writes an estimate per task, `scripts/plan-check.mjs` fails one above the bound that gives no reason, and the estimates are compared with the commits. Two acceptance lines of #669 no longer fit this decision: the fixture that turns 12 files into parallel tasks plus an integration task, and the test that a resume does not redo committed work, since an interrupted task has no commit.

**Measure again** once 80 tasks above 500 lines have run on Sonnet 5.5 or later (40 now), or when the default implementer model changes.

## 2026-12-26 — A dead implementer's note is read from disk, not written by the agent (#540, #623)

**Decision:** when an implementer is dispatched after an attempt that ended without its report, `scripts/task-dispatch.mjs` ends the brief with an `## Earlier attempt` section: the task's uncommitted files, the captures that still count, the call the attempt was in and its last message. Reviewers get none about a dead reviewer. The death cap is unchanged.

**Why:** the next attempt received the same brief word for word and redid what was already in the tree. In 1,136 local implementer transcripts (assumption for a reader without them) a dispatch took a median of 22 turns and 3.3% ended without a report, so a checkpoint the agent writes would cost every dispatch about 3 turns for the few that die, and hold nothing for a kill before the first one.

**Not chosen:** a checkpoint file the implementer refreshes, as #540 proposed; a one-line note on each `capture-evidence.mjs` call, which is the next step if these notes prove too thin.

**Unverified:** that a re-dispatched implementer saves turns by it, which needs live runs.

## 2026-12-25 — A task's gate starts during its review, and a green proof can serve as a before (#661)

**Decision:** `scripts/task-intake.mjs` starts a task's gate while its review runs, on a snapshot of the task's files, and the commit takes that run only when tree, parent, gate command and proof paths all equal its own. A `green-green` or `convention` task's `before` may print an existing green whole-gate capture instead of running one. Every commit is still proven.

**Why:** in the median wave of two or more tasks, 31% of the time was commit proofs with no implementer or reviewer running (the #661 comment of 2026-12-25 holds the method).

**What differs from a proof at commit time:** the gate sees another commit message, date and sha, and reads git-ignored inputs as they stand during the review.

**Not chosen:** one gate per wave, which saved about 4 minutes on a multi-task wave with no red gate, nothing on single-task waves, and left commits inside a wave unproven; fingerprinting ignored inputs.

**Cost:** a gate run is wasted when review rejects the task, and the machine carries a gate beside the reviewers.

**Budgets:** this change and the review findings rules (#776) each fit the ceiling alone and pass it together: the branch review loads 154670 bytes.

```text
budget: surface-budget.json allHopsBytes:playbooks/reviewing-the-branch.md 162404
```

## 2026-12-25 — A branch that is not the user's own does not set its review's criteria (#680)

**Decision:** whose branch it is follows from the caller, and the user can correct it at the interview. For a branch that is not the user's own, conventions come from the base's tip, and nothing from the branch runs. A checkout counts as holding the branch when it has commits of it that are not on the base, the base's upstream or a remote's branch of the base's name, or is on the branch's name, the base's name aside, or tracks it. A path holding anything but letters, digits, spaces and `_ . / @ + , = -` is listed apart, so it is not put on a command line.

**Why:** instruction files on an unmerged branch are an attack path: a branch can tell its own reviewers to find nothing.

**Not chosen:** reading the commit authors, since anyone can write an email into a commit; asking for the pull request's author, which needs the network.

**Unverified:** that reviewers follow it, since nothing blocks them technically.

**Known gap:** a fully rewritten branch is not caught when its old commits are checked out on a detached HEAD, or on a branch that does not track it and has another name or the base's name.
Nor is a checkout holding only the first part of the reviewed branch when another remote has a branch of the base's name at that part, since every remote's same-named branch is trusted as base.

```text
budget: context-budget.json playbooks/reviewing-code.md 88800
```

## 2026-12-25 — Review findings: medium ones are fixed at once, unverified serious ones block (#680, #721)

*(Superseded in part 2026-12-29, above: a `medium` fix is no longer re-reviewed unless a blocking finding opens a round.)*

**Decision:** medium findings are fixed in the round that raised them (maintainer, 2026-12-24) and re-reviewed. An unverified `critical` or `high` finding blocks, and a refuted one never does. Repeats are merged before refutation by the refutation reader, on a script's proposal. Findings from outside the lens set enter by `propose-merges --from`, kept as `_added.json` beside a saved lens set. A declined finding, or one the user asked to leave, is kept out of the next re-check by `--leave`.

**Why:** in five reviews every medium finding was fixed at once, and at least three had to ask first. A serious finding nobody could settle must not pass unseen.

**Not chosen:** `medium` as blocking, a knob, closing a medium-only round without a re-review, a separate merge reader, or the coordinator merging.

**Unverified:** how many repeats the merge removes, and what the extra fixes cost.

**Supersedes:** the carry-over rule for medium findings.

## 2026-12-25 — The git guard covers every subagent and asks before a push (#732)

**Decision:** while a cycle is active every subagent may only read git, and the main thread is refused one shared set of commands that move a branch or destroy uncommitted work. Rebasing stays allowed there and is refused under the driver lock. A push or new pull request under `gitPolicy: local-commits-only` asks and never refuses the user, the cycle's own `knobs:` line decides the policy, and `main` and `master` are always protected. On the main thread a heredoc that git or `gh` reads on standard input as a message or body is text, for a fixed list of commands rather than for every program that is no shell, which the guard cannot tell apart from one that runs its input.

**Why:** agents of other plugins shared the checkout unguarded, the main thread could still discard their work, and `local-commits-only` was only an instruction, so nothing stopped a push.

**Cost:** an agent in its own worktree below the checkout cannot commit during a cycle, undoing a commit by reset or amend takes the user's own terminal, and on a command whose options decide, a value the shell fills in that could be an option has to be double-quoted. A dispatch is also refused a variable that could make git run a command in front of a launcher on a line naming git, whatever the launcher runs. In an unattended run nobody can answer the question; Claude Code documents that the push is then refused, which is not measured.

**Not done:** the bounds [`docs/known-issues.md`](../known-issues.md) § Git guard lists for the cycle and driver-lock rules, and for the pull requests opened without the question.

## 2026-12-25 — A Windows test shard times out after 19 minutes (#751)

**Decision:** each shard of `validate.yml`'s `windows` job is cancelled after 19 minutes: the slowest measured shard, 732 s, plus half, rounded up to whole minutes.

**Why:** the suite outgrew the 12-minute limit. Shard 2 took 535 s on a recent tree with the same tests in it, then three runs about 1.35x to 1.44x slower per test were all cancelled at 732 s with no failed test and tests still to run. Successful runs of one shard have ranged from 251 s to 622 s, so one slow runner is enough to cross a limit set close to the typical time. The 732 s is a lower bound, since neither run finished.

**Not chosen:** more shards, which changes the job names that `scripts/ci-changes.mjs` reads for tree reuse.

**Supersedes:** the sentence "A shard times out after 12 minutes: 442 s plus half, rounded up" in [CI is one gated workflow](#2026-12-12--ci-is-one-gated-workflow-that-validates-each-tree-once-576).

## 2026-12-25 — The hooks module approves the unattended driver's own start (#751)

**Decision:** in auto mode, `hooks/devcycle-mod.mjs` answers `allow` for one Bash command: `node <this plugin's scripts/drive-execution.mjs>` with exactly `--state`, `--detach` and `--plugins`. It must be the main session's call. `--state` must be the absolute path of the session's own state file: the nearest `.devcycle/state.md` at or above the session's project root, not the shell's current folder. That file must hold a `- drive: auto` row, a `root:` row naming its own folder, and no `stopped:` row. A row with `via=knob` counts only while `executionMode` is still `unattended`. The driver's last end must not be waiting on the user (next paragraph). Every other command is left to Claude Code. The start path sends the start as a call of its own, sends it once more after a pause, and then falls back to the `!` line. The branch review and the user's decisions of 2026-12-25 narrowed the first design to these rules. The project root is where the session started unless `/cd`, a host's directory change or a worktree move took it elsewhere, and the approval follows it. Accepted: a cycle in a worktree that is not the project root gets auto mode's pause again.

**A stop that waits on the user:** the module also reads, beside the state file, the driver's result and stop request, the recorded answers and the ledger. An end that `/devcycle:continue` treats as a gate, not as a restart (`scripts/drive-result-core.mjs` owns that rule), or a `--stop` request still on disk, needs an answer recorded after it: **Start unattended**, **Resume unattended** or **Restart unattended**. A `needs-user` stop offers its own options, so there any answer counts, once the session then records the stopped task's `user-decision` ledger line (`task=drive` when the stop names no task); another task's line, or a changed setting's (`task=config`), does not. A last answer of **Leave it stopped** or **Walk the waves manually** refuses, after any end, until a later start answer or, at a `needs-user` stop, a later answer with that line after it. A file that cannot be read or parsed refuses. Accepted: an answer in the user's own words to any other question, and a restart after a settled stop that asks nothing, get the pause.

**Why:** since Claude Code 2.1.357 auto mode's classifier pauses the start: 40 of 62 start calls in one user's transcripts from #751, none of 167 before. A run that should need nobody then needed a person to begin. The driver is part of the plugin, and starting it is what the user opted in to.

**This skips a safety check on purpose, so it is narrow.** An `allow` from a mod also overrides the user's own ask and deny rules and every `PreToolUse` hook, devcycle's git guard and stop guard included (`docs/platform-notes.md` § (j)). So the module approves only an ask that no rule, hook, setting or other plugin made. The driver's other flags are not covered, since `--claude` names the program it runs. A start that leaves the sandbox still asks the user. The `root:` match keeps a state file committed by someone else from counting as this user's opt-in; it does not stop the model editing this user's own state file. The sessions the driver starts stay in auto mode.

**Not chosen:** starting the driver from the module with `$.process.run`, which hides the start from the transcript; naming the permission mode on the command line, which only might convince the classifier; an allow rule in the user's settings, which a plugin cannot ship and whose path changes with every version; asking a start question again, after which 30 of 49 starts were still paused (a loose measure: any answered question mentioning "unattended" counted).

**Not done:** the driven sessions' own script calls can be paused the same way, which nobody has measured. Five live starts in a row on the finished change were not run. On Windows probably no start is approved, however it is written, if the project root comes back with backslashes; this is untested. **Leave it stopped** at a start confirm before any run has ended is not seen. Team, Enterprise and managed-settings logins, where Claude Code's built-in mod guard loads, were not measured.

**Supersedes:** nothing. In the 2026-10-29 entry "The unattended knob starts the driver", a denied start still goes straight to the `!` line; what changed is that a paused start, which auto mode says is not a denial, is sent once more first.

## 2026-12-25 — Hand-bumped pins carry a check date, read at release (#764)

**Decision:** each pinned tool in `references/hygiene-sweeps.json` carries `checkedOn`, the day someone last looked at its version, and `.github/node-pin.json` holds the same for `.nvmrc`, which now names an exact Node version. `node scripts/pin-staleness.mjs` fails a release on a date older than 90 days. No pull request's checks look at the age.

**Why:** neither pin had an update signal, and Node's major-only pin let CI's Node change under an unchanged tree.

**Not chosen:** a weekly CI failure, which turns red on a date rather than a change; registry queries, which need the network; Renovate, a second update bot.

**Cost:** a stale pin surfaces only at a release, and a date says nobody looked, not that a newer version exists.

**Supersedes:** the `.nvmrc` and hygiene-sweep rows of the "Not tracked by Dependabot" table in the 2026-11-25 entry on the Claude Code versions CI tests.

## 2026-12-25 — Script output has a limit, and agents have a closure budget (#697)

**Decision:** `tests/unit/script-output-limits.test.mjs` limits what the longest-carried scripts print on a normal call. `scripts/wave-setup.mjs` prints the fields the next step acts on and writes the whole result to a file its output names. `scripts/plan-check.mjs` prints findings that differ only in their paths on one line. Agents load the reference section they execute through `scripts/read-section.mjs`, and each file in `agents/` is an entry point with its own context ceiling.

**Why:** measured on main sessions, 2026-12-01 to 2026-12-25, with carry as the next entry defines it: devcycle's scripts were about 17.7% of Bash carry, partly estimated for mixed calls. Of that share, `read-section` was 50.5%, `wave-setup` 12.8%, `dream` 7.1%, `find-state-files` 4.0% and `plan-check` 3.4%. `find-state-files` needed only a limit. Of 471 subagent transcripts that opened `references/evidence.md` since 2026-12-20, 443 loaded it whole.

**Unverified:** that the share falls under 16% on new sessions, which keeps #697 open.

```text
budget: context-budget.json agents/implementer.md 24629
budget: context-budget.json agents/on-device-driver.md 16145
budget: context-budget.json agents/plan-drafter.md 15109
budget: context-budget.json agents/red-team-reviewer.md 30069
budget: context-budget.json agents/researcher.md 11987
budget: context-budget.json agents/spec-reviewer.md 4884
budget: context-budget.json agents/task-reviewer.md 33734
```

## 2026-12-25 — The rule against printing files through Bash is deleted (#697)

**Decision:** `references/delegation.md` § Read discipline no longer forbids printing file contents through Bash. "Bound the read" and "read a file once" stay, and apply to whichever tool reads the file.

**Why:** measured on local transcripts that mention devcycle, 2026-12-01 to 2026-12-25, where carry is output characters times the later requests of the same transcript up to a compaction. Print-only calls were 20.6% of main-session and 28.8% of subagent Bash carry, and mixed calls 50.3% and 36.7%, so the rule was not followed. The largest print-only result was 29,994 characters, while 2,893 of 15,805 subagent `Read` results passed 30,000. For the same whole file, `Read` returned a median 4.8% more than `cat` over 140 pairs.

**Not chosen:** enforcing the rule in the Bash hook.

**Cost:** a file printed through Bash may be read again more often. Whole files were read again in 5.3% of subagent `cat` calls against 0.4% of `Read` calls (2.3% against 0.4% in main sessions), which is 0.6% and 0.2% of Bash carry.

**Unverified:** whether total cost changes, which needs new sessions.

## 2026-12-24 — A measured size ceiling sits 5% above its figure (#739)

**Decision:** every measured ceiling in `tests/fixtures/surface-budget.json` and `context-budget.json` is its figure plus 5%, rounded up. Growth inside the headroom needs no fixture edit and no entry here. Crossing a ceiling fails `validate.mjs` and is the review trigger: trim, or raise the ceiling to the new figure plus 5% with a `budget:` line. `--check-raises` also fails a raise above that, and `--lower` brings a ceiling down to it after a trim. The hand-set line caps `commandMax`, `playbookMax` and `repoSkillMax` are unchanged.

**Why:** with every ceiling equal to its figure, any growth was a raise, so the gate recorded growth instead of bounding it. From 2026-12-01 to 2026-12-24, 34 of 91 non-merge commits on `dev` edited these fixtures, and parallel branches collided on them. In the fixtures' history half of all raises were under 0.8% and nine in ten under about 4%.

**Not chosen:** measuring against the PR base with no stored figure, as `scripts/always-on-cost.mjs` does. It ends the collisions, but many small PRs could add up with no review.

**Cost:** an entry can grow by up to 5% before anyone reviews it.

**Supersedes:** in the 2026-12-20 entry on one-way ceilings (#597), the part that sets a ceiling to its measured figure.

```text
budget: surface-budget.json surfaceTotal 8325
budget: surface-budget.json allHopsBytes:playbooks/reviewing-the-branch.md 164842
budget: surface-budget.json allHopsBytes:playbooks/planning-waves.md 153019
budget: context-budget.json commands/continue.md 94258
budget: context-budget.json commands/cycle.md 114191
budget: context-budget.json commands/doctor.md 2210
budget: context-budget.json commands/learn.md 11916
budget: context-budget.json commands/maintain.md 13198
budget: context-budget.json commands/onboard.md 12218
budget: context-budget.json commands/reconcile.md 19970
budget: context-budget.json commands/review.md 33918
budget: context-budget.json commands/stop.md 4465
budget: context-budget.json commands/verify.md 19679
budget: context-budget.json playbooks/executing-waves.md 131207
budget: context-budget.json playbooks/finishing-the-cycle.md 45106
budget: context-budget.json playbooks/learning-from-sessions.md 53892
budget: context-budget.json playbooks/maintaining-the-repo.md 97535
budget: context-budget.json playbooks/onboarding-a-repo.md 27711
budget: context-budget.json playbooks/planning-waves.md 73770
budget: context-budget.json playbooks/profiling-sessions.md 47213
budget: context-budget.json playbooks/receiving-review.md 119740
budget: context-budget.json playbooks/reviewing-code.md 96734
budget: context-budget.json playbooks/reviewing-the-branch.md 58882
budget: context-budget.json playbooks/scoping-the-request.md 38988
budget: context-budget.json playbooks/taking-the-fast-path.md 31738
budget: context-budget.json playbooks/triaging-issues.md 27964
budget: context-budget.json playbooks/verifying-on-device.md 64624
budget: context-budget.json playbooks/writing-issues.md 5675
budget: context-budget.json playbooks/writing-the-findings-document.md 72499
budget: context-budget.json references/branch.md 7130
budget: context-budget.json references/config.md 9854
budget: context-budget.json references/delegation.md 13992
budget: context-budget.json references/evidence.md 16005
budget: context-budget.json references/handoff.md 12212
budget: context-budget.json references/model-routing.md 10235
budget: context-budget.json references/output.md 734
budget: context-budget.json skills/triage-issues/SKILL.md 1538
budget: context-budget.json skills/write-issue/SKILL.md 1406
```

## 2026-12-24 — One rigor level (#600)

**Decision:** the `profile` setting leaves, and every run does what `standard` did. The user approved it on 2026-12-24. With it go the upstream planning and execution overlays of `thorough`, the history inspector, raw-transcript mining, and the shorter and longer limits of `lean` and `thorough`. A stored value and a `profile=` token on an old `knobs:` line are ignored silently, and a stored value still counts as an answer to the first-run walkthrough, which once wrote it alone. Run records keep the `profile` field, so doctor still compares old versions.

**Why:** of 332 recorded runs, 277 used `standard`, 54 `thorough`, the last on 2026-09-10, and one `lean`. Each dimension the other two levels changed was a second path to keep correct in prose, scripts and tests.

**Cost:** a `thorough` plan that was in progress during the update starts drafting again.

**Supersedes:** "one `profile` knob sizes the pipeline; an unset knob takes the profile's value" and "`lean` and `standard` run devcycle-native engines; upstream overlays move to `thorough`" (both 2026-07-26).

## 2026-12-24 — One model setting, no learn or budget settings (#600)

**Decision:** eight settings leave and one arrives. `subagentModel`, `auto` or one model id, replaces the four per-role model options for implementers, task reviewers, branch review and the on-device walkthrough. The planning budget and the three learn settings have no replacement: planning prints its estimate, and `scripts/dream.mjs` fixes the learn limits. One of those limits changes what a user who configured nothing sees: the learn reminder now fires at 50 (was 5) or 14 days, unmined sessions or days since the last run, whichever comes first. A removed setting is ignored silently, whether `settings.json` stores it or an old `knobs:` line names it. `scripts/model-pool.mjs` had a command line nothing called, so it leaves no forwarding stub.

**Why:** a setting that was never moved off its default costs a line in every entry command and a row in every copy of the roster, and offers nothing for it. Each verdict rests on the recorded use:

| Setting | Read by | Default | Recorded use | Verdict |
| --- | --- | --- | --- | --- |
| `profile` | six playbooks, four scripts | `standard` | standard 277, thorough 54 (last 2026-09-10), lean 1 | remove in the next pull request |
| `gitPolicy` | finish stage | `local-commits-only` | has left its default | keep |
| `docTrackingPolicy` | every stage that writes a document | `standard` | was not recorded | keep, now recorded |
| `onDeviceGate` | on-device stage | `auto` | has left its default | keep |
| `implementerModel`, `taskReviewerModel`, `branchReviewModel`, `walkthroughModel` | model policy | `auto` | `auto` in 324 of 325 runs | replace with `subagentModel` |
| `planningStrategy` | planning stage | `auto` | inline 103, checkpointed 11, grouped 3, status-quo 0 | keep; #605 decides |
| `planningBudgetUSD` | planning stage | `0` | never set | remove; the estimate is still printed |
| `learnStalenessSessions`, `learnStalenessDays` | finish stage | `5`, `14` | never set | remove; `STALE_AFTER` in `scripts/dream.mjs` fixes both, at 50 (was 5) or 14 days |
| `learnSessionCap` | learn loop | `100` | never set | remove; `CAP` in `scripts/dream.mjs` fixes it |
| `handoffNotification`, `executionMode`, `drivePlugins` | handoff, execution start | `off`, `ask`, `none` | have left their defaults | keep |
| `driveWatch` | unattended driver | `end` | was not recorded | keep, now recorded |

**Supersedes:** the four separate model options of "model options default to `auto`" (2026-07-23), whose default and binding explicit id hold for `subagentModel`; "`planningBudgetUSD` sets a dollar ceiling on planning" (2026-11-20); the budget question of "Planning prints its projected cost, asks over a budget and can clear mid-stage" (2026-11-20); and the `learnSessionCap` setting of the 2026-09-09 learn-corpus hardening.

## 2026-12-24 — A fired retest trigger stops a release (#736)

**Decision:** `node scripts/platform-sources.mjs staleness` compares the stamped facts with the changelog instead of with the version number, and the release runbook stops on a non-zero exit. `docs/platform-assumptions/retest-terms.json` lists the words per stamped item and the release up to which the changelog was read. The daily canary also checks the unattended driver's flags against `claude --help`.

**Why:** every Claude Code release made every stamp read `behind`, so the output said nothing and nobody ran it. A retest trigger is prose, which no script can match, so the words are written down by hand.

**Choices:** bug-fix lines count too, as the maintainer decided on 2026-12-24: more lines to read, fewer changes missed. Moving one recorded release, `readThrough`, clears every line read up to it. An affected item that could not be probed again keeps its old stamp and gets a dated note, so a stamp still means that its fact was verified again. A changelog that cannot be read exits 3, never 0.

**Not done:** the three code files that carry stamps have no terms. No step checks that a `claude -p` session loads the plugin, because no free way to do that is known.

**Supersedes:** `staleness` comparing each stamp with the installed version, exiting 0 and gating nothing, which never had an entry of its own.
## 2026-12-24 — The git guard fails closed (#731)

**Decision:** a git guard that crashes, times out or cannot start blocks the Bash call.

**Why:** 2,000 nested `$(` crashed it and 520 outlasted its 5 s, and the call ran.

**Cost:** without Node on the path every Bash call is blocked wherever the plugin is on, and a command the guard judges that nests deeper than 100 levels is denied even when it names no git. A dispatch stays refused `git -c "user.name=A B" log`: readable quotes do not decide for a `-c` value holding a space, because git runs some of those values as commands (`core.pager=sh x`), nor for the words behind a launcher, which may run them.

**Also changed:** once quotes decide where words end, a quoted script has to be read as one wherever it runs. The guard now does that for what `rtk err`, `rtk test` and `rtk summary` run, for text piped into a shell, and for a value the line stores and then runs (`CMD='true; git stash'; eval "$CMD"`).

**Not done:** the other hooks keep failing open, and one stated rule per kind of hook is still open.

```text
budget: surface-budget.json surfaceTotal 8219
```

## 2026-12-24 — The mechanical sweep is removed (#648)

**Decision:** the sweep stage is gone, with its workflow, playbook, reference, plan-task form and the `sweep-fallback` stop. A uniform edit across many files has no short path: it takes the normal walk, and planning cuts it into ordinary wave tasks. A plan that still marks a task `**Execution:** sweep` runs it as an ordinary task. The on-disk format rises to 3: a cycle stopped at `stage: sweep` resumes on the fast path, and a plan task stopped part-way through a sweep starts over as an ordinary one. The run-record schema still accepts `sweep`, `bulk` and `sweep-fallback`, and the lessons stages still accept `sweep`, so old records stay readable.

**Why:** it was a second execution engine that nothing used: no `sweep` row in 2,400 recorded stage rows, and one task in all plan files, from 2026-08-07. Its text loaded in every cycle all the same.

**Figures** (bytes each entry point loads, from `node scripts/context-report.mjs`, before and after): `commands/cycle.md` 117,348 to 115,782; `commands/continue.md` 91,765 to 90,561; `playbooks/executing-waves.md` 137,558 to 133,048; `playbooks/planning-waves.md` 76,460 to 75,675; `playbooks/finishing-the-cycle.md` 48,415 to 48,163.

**Not done:** `workflows/lib/` stays where it is, although `workflows/` is also Claude Code's default scan path for dynamic workflows; the move belongs to #601. No shipped script calls `run()`, `claudeStructured()` or `makeLogger()` in `workflows/lib/agent-cli.js` any more, and they stay until that move.

**Supersedes:** the sweep's part of 2026-12-24 — Every committing path derives the target repo's commit convention (#729), and the mention in `playbooks/sweeping-mechanical-changes.md` that an earlier entry left to this change.

```text
budget: context-budget.json playbooks/sweeping-mechanical-changes.md retired
```

## 2026-12-24 — Dispatch naming, effort and API failures are read from what Claude Code states (#738)

**Decision:** three values come from Claude Code's own fields, with the older rule as the fallback where a field is missing.

- **Dispatch naming:** the sidecar's `modelNotNamed` and `launchedOnNamedModel` decide `explicitModel`.
- **Effort:** `CLAUDE_EFFORT`, else the first of managed, local, project and user settings that sets a level for the model, its `modelSettings` entry before its `effortLevel`, capped by the lowest `maxEffortLevel`. The user file's `effortLevel` does not count from Opus, Sonnet and Haiku 5.5 and Fable 5.2 on, nor for a model of another family (such as Mythos) or whose version cannot be read. Two `modelSettings` entries in one file that both match a model alias leave the level unknown. Otherwise no level is known, and the driver passes no `--effort`.
- **API failures:** the result's `api_error_status` and `terminal_reason` and the last `system/api_retry` come before the error's wording. Every 400 ends the run with its message (exit 3), as the user decided on 2026-12-24. A prompt too long and a 413 still get a fresh session.

**Why:** each old rule had drifted. A resolved model id read as a named model, a user-level effort that Claude Code ignores could reach a driven session as its `--effort`, and a reworded message could turn a stop into a retry.

**Cost:** a 400 that came from one session's own conversation now ends an unattended run that a fresh session might have carried on. None was found in the local transcripts, where 65 API errors were counted (2026-12-24).

**Not done:** an `env` block in a settings file that sets `CLAUDE_CODE_EFFORT_LEVEL` may outrank the driver's `--effort`; this is untested. No stream that ended on a 400 was captured, so those fields rest on the documentation.

**Supersedes:** "Effort precedence" in the 2026-10-25 entry on driven-run economy, for the order of the settings. Also the unattended driver's rule that a 400 caused by one session's own conversation starts a fresh session, which never had an entry of its own.

```text
budget: surface-budget.json surfaceTotal 8452
```

## 2026-12-24 — The advisor is removed (#726)

**Decision:** an unattended run no longer offers, passes, counts or shows the Claude Code advisor. The start question, the `advisor=` answer and its cap, the `advisor-cap` stop, the consultation lines and the totals in the band, `--status` and the log are gone. A state file that still carries `advisor=` resumes as if it did not, and a run that had stopped on `advisor-cap` is asked about like any other stop. The run-record schema still accepts the old `advisor*` fields, and it and doctor still know the `advisor-cap` event.

**Why:** Claude Code turns the advisor off from 2027-01-05 (the `advisor-availability` row of `references/platform-sources.md` § Facts holds the dates) and recommends one strong model instead. Keeping it behind the variable that re-enables it would keep all of its code, and two open defects of its cost and depth figures, for a feature on its way out.

**Not done:** the depth and cost figures of old sessions that used an advisor are not corrected (#688 tracks doctor's cost). A user's own `advisorModel` setting still applies to driven sessions until Claude Code turns the advisor off.

**Supersedes:** 2026-12-13 — the band header's advisor total (#578); 2026-12-09 — the advisor's cap, its questions and its run-record fields (#557, #558, #520), except the `rate-limit-event` fact; the advisor half of 2026-12-04 — the advisor and per-dispatch effort are stamped platform facts (#533); only the advisor part of 2026-12-04 — implementers climb a ladder on verified failures, and no pre-dispatch fact routes a task (#533, #521): the start question, and `model=` clearing `advisor=`.

## 2026-12-24 — The Claude Code floor is 2.1.354 (#730)

**Decision:** the supported floor rises from 2.1.287 to 2.1.354, and what only older releases needed goes with it: the drive band's column correction below 2.1.292, the version check before a retry raises a subagent's effort, the hooks tests' skip where `ui.notify` is missing, and the manifest's `types` key.

**Why:** the fast tier is Sonnet 5.6, which Claude Code runs from 2.1.354 on (`model-config` docs page, read 2026-12-24), and the unattended driver starts its sessions on it. A release below that can refuse each driven session, and the driver would see only a stall. 2.1.354 is the lowest release that settles this; a higher floor would shut out more users for nothing devcycle needs. Without the `types` key `claude plugin validate --strict` passes on 2.1.354, 2.1.357 and 2.1.358, and Claude Code still finds `types/index.d.ts` by its path.

**Cost:** on the day of the change npm's `stable` tag is 2.1.352, below the floor, so a user on that channel has to wait for it to move or install `latest`. Below the floor the hooks module stays off; nothing else checks the version.

**Not done:** hooks do not use `onFailure` yet (#731), and `hooks/dispatch-sensor.mjs` still reads its values as before (#738).

**Supersedes:** "The floor stays 2.1.287" in the 2026-11-25 entry on the Claude Code versions CI tests, and its boundary values for `tests/mod/guard.test.ts`, now 2.1.353 and 2.1.354.

```text
claude-code-floor: 2.1.354
```

## 2026-12-24 — The one-Bash-call rule has no version cutoff (#715)

**Decision:** `references/delegation.md` § One Bash call per response binds on every Claude Code version and names the three refusal texts: two on the call a hook rewrote, one on the calls beside it.

**Why:** the cutoff at 2.1.353 rested on one day of data. Auto mode refused 51 calls on 2.1.357 and 5 on 2.1.358, 14 of them calls that only shared a response with a rewritten one, which is the loss the rule prevents (`docs/platform-notes.md` § (q)).

**Cost:** no parallel `Bash` calls, also for users without a rewriting hook. Limiting the rule to sessions with such a hook was not chosen: an agent cannot tell, and the session-start notice that told it was removed with #620.

**Supersedes:** the version cutoff in 2026-12-19 — Retire the rewrite-hook notice; the one-Bash rule binds before Claude Code 2.1.353 (#620). The rest of that entry stands.

## 2026-12-24 — Every committing path derives the target repo's commit convention (#729)

**Decision:** the fast path, the sweep, the learn run and the maintenance pass take their commit subjects from `references/commit-convention.md`, as execution already did, instead of naming Conventional Commits. The fast path and the maintenance pass now read that file's § Deriving the convention, which raises both ceilings below by about 1.1 KB. The other two already read the whole file.

**Why:** in a repo whose subjects carry ticket ids, those four paths were told to commit in the wrong format. Naming the owner without reading it would leave the session without the derivation steps.

**Not done:** a pull request title must still parse as a Conventional Commit in `playbooks/finishing-the-cycle.md`; #729 does not cover that rule.

**Supersedes:** nothing.

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 100759
budget: context-budget.json playbooks/taking-the-fast-path.md 30463
```

## 2026-12-24 — The fast path's bookkeeping is one script, and its full checks run once (#675)

**Decision:** `scripts/fast-path.mjs` writes the fast path's report, loop status, `stage` row and state change in two calls, `review` and `close`, and refuses a `resolved` status that no accepting findings file supports. The full check list runs once, after the review. `fast-path → finish` is a fixed `Continue` row. A repo may name a command in `.claude/devcycle-instructions.json`, run once after the short path is confirmed. The reviewer's model is printed by the script, which treats the change as written on the session's model. The playbook no longer has the session read `references/evidence.md` § File-backed evidence and § Reviewer verdicts, or all of `references/branch.md`.

**Why:** the one recorded routine run cost 7.5M tokens and 15.5 minutes, about 7 of them in three green runs of the full checks, and asked for a clear before finish that the user declined. The measurement, the step verdicts and what stays unverified are in `docs/playbooks/taking-the-fast-path/README.md` § What it costs. D1 to D7 of the design (bookkeeping, check order, the boundary row, where a repo names its command, when it runs, the reviewer model, where the measurement lives) were each compared with their alternatives before the choice.

**Supersedes:** the `Reset rule` row for `fast-path → finish`, so the 2026-12-23 look-ahead entry no longer decides that boundary; the ceiling and fallback override still does. It settles the fast path's half of #699.

```text
budget: surface-budget.json surfaceTotal 8463
budget: context-budget.json commands/cycle.md 117756
budget: context-budget.json playbooks/finishing-the-cycle.md 48417
budget: context-budget.json playbooks/onboarding-a-repo.md 31400
```

## 2026-12-24 — No `!` in titles while the version is below 1.0.0

**Decision:** until 1.0.0, a breaking change is titled without `!`, and the PR body and the changelog name the break.

**Why:** the release tooling turns `!` into a major bump, so one breaking refactor would release v1.0.0. The marker was already taken out of the Codex removal's title for this reason (#610).

**Not done:** no check refuses `!`; the rule is in `CONTRIBUTING.md` and `docs/devcycle/lessons.md`. The semver mapping itself is unchanged.

**Supersedes:** the `!` half of "PR titles must be Conventional Commits" in `CONTRIBUTING.md`, for versions below 1.0.0.

## 2026-12-24 — Unused scripts and dead doctor code removed (#599)

**Decision:** the warning that the installed plugin's evidence contract is older than the repo's now comes from `scripts/self-dev-check.mjs --preflight`, and `scripts/contract-staleness-check.mjs` is a forwarding stub until #608. The run-record kinds `review-writeback`, `reconcile-reply` and `reconcile-resolve` are gone, and so is the unattended run's `--max-usd`. So are doctor's `resolved-in` figures and verdicts, the context-cost column of compiled knowledge, and the MCP names in the main-thread browser check.

**Why:** the preflight already runs at cycle start, so a second script there added only its own cost. No local run ever held one of the three kinds, and nothing reads them. Nothing could set `--max-usd` on a run `/devcycle:continue` starts, and a silently ignored cap would be worse than an unknown flag. No vocabulary entry carried `resolved-in` and nothing fed the context cost; `hooks/block-main-thread-browser.mjs` already denies the MCP names on the main thread.

**Not done:** `plan-bench*` and `cost-model-fit` stay until C89 or C90 decides on their estimate and confirmation code (#692).

**Supersedes:** nothing.

## 2026-12-23 — The git guard reads a heredoc by its reader, and the workload sensor runs in the background (#677, #650)

**Decision:** three changes to the Bash hooks.

- `hooks/lib/read-only-git.mjs` decides, by option, which git subcommands only read; the rules for `add -N`, `config`, `remote`, `reflog` and `--output` stay in the guard. New for guarded dispatches: `check-ignore`, `show-ref`, listing forms of `branch` and `tag`, `worktree list`, and `archive` to standard output. An archive goes into an extracting `tar` only when that names a directory with `-C`. A zip archive stays denied: `unzip` unpacks into the current directory, and the guard watches only `tar`.
- A quoted heredoc is text, on the main thread too, when `cat` or `tee` reads it or it is the program of Python or Node, and no command or assignment on its line could run it as shell. If a program on the line starts processes, every git its heredocs name must be read-only. For a dispatch, a program in a heredoc that runs a git which discards work is denied. The main thread is stricter: a line whose program starts processes and whose heredoc names any git keeps the strict reading. What `cat` or `tee` reads is not text beside a command that is not inert when one of its lines is itself a git which discards work (at its start, or behind a separator, a reserved word, a launcher or an assignment), because such a body is a script whoever runs it.
- `hooks/workload-sensor.mjs` is registered `async`. The other hooks stay synchronous: the guards must answer first, the leftover sensor prints a report, and the dispatch sensor reads the file the process sensor writes.

**Decided in branch review:**

- Perl and Ruby are dropped from the heredoc rule: a line naming either is never text, and a git that discards work, named where a command starts in a heredoc program of theirs, is still denied (`qx{…}` and `%x{…}` are not seen, as before). No replayed command used them with a quoted heredoc, and their many ways to start a process let `git reset --hard` through.
- A Python or Node program that is its line's only one starts processes unless all it imports is on a short list of standard modules that run no command of the program's choosing (`hooks/lib/program-text.mjs`). The list of known process calls it replaces missed `import os, sh`, `os.posix_spawnp` and a multi-line `from os import (system as run)`.
- Where two commands of a line or more run an interpreter or `npx`, program code (an interpreter's heredoc body, its `-c` or `-e` code, text handed to it by a pipe or a here-string, a heredoc that reaches a Python or JavaScript file, visibly run or not) counts as starting processes whatever it says, because it can write what another one runs in a spelling no reader of imports and calls sees.
- A Node import of a project file by path counts as starting nothing: the strict reading cost 8 replayed commands.

**Why:** a replay of six days of dispatch commands found 634 denials among the 1037 commands this could affect; 431 of them pass now and no allowed command became denied. The largest group was a report written with `cat <<'EOF'` before a `node` check. Every Bash call also waited for the workload sensor, which prints nothing (finding 8 of `docs/audits/2026-12-20-performance-audit.md`).

**Accepted risk:** a script already on disk that runs a file a heredoc just wrote is not judged, as with a file the Write tool wrote, unless a line of that file is itself a git which discards work. The same holds, where the line runs no second program, for a shell script that a heredoc writes to a `.py`, `.js`, `.mjs` or `.cjs` file holding that language's import. A program that writes another program is seen where it is an interpreter's own code or a heredoc that reaches a `.py`, `.js`, `.mjs` or `.cjs` file, and only where the line names two commands that run one, so a generator in a file of another name, or read through `/dev/stdin`, and a loop that runs both files with one command, pass when the script they reach holds no line that is itself a git which discards work. A variable the line does not assign is trusted to be a path in front of a script (`node $S/x.mjs`), and a named `npx` checker or test runner loads the project's own code. Only git commands that discard work are denied inside a program, because probes build scratch repositories with `init`, `commit` and `push`. The background sensor no longer has an enforced timeout. A workload row is lost when the sensor's run for the last commit is killed at the session's end and no main-thread Bash call follows while the cycle is still in a stage that takes commits, and two commits within one sensor run can leave the older row last.

**Supersedes:** 2026-10-23 — `git worktree` stays denied to guarded dispatches, for `git worktree list` only. Its reasons against `add`, `remove` and `prune` stand.

## 2026-12-23 — A one-wave run is walked (#676)

## 2026-12-23 — A one-wave run is walked; execution proves its gate and its dispatches first (#676, #675)

**Decision:** three rules.

1. The one-wave walk: with no `drive:` row, `executionMode` at `ask` or `unattended` and a plan whose Dispatch Map has one wave, `scripts/wave-setup.mjs` returns `manual` with `writeVia: "one-wave"`: the session writes the `manual` row with `via=one-wave`, says that no driver starts, and walks the wave, whatever its model. It reads the plan's wave count and no model. A `via=one-wave` row records the plan, not a choice, so once the plan has more than one wave it decides nothing. These decide as before: any other recorded row; `executionMode=manual` (`via=knob`); a plan with two or more waves, however many are left; a plan with no Dispatch Map; and a driver end that needs an answer: a stop for a person is still asked about, and under `unattended` a stop the session's own gates already settled still starts the driver.
2. The base proof, the last pre-flight step, walked or driven: `scripts/base-proof.mjs` proves the plan's gate on the untouched base, and `scripts/task-dispatch.mjs` refuses the first implementer until it is green, skipped or accepted. A red is skipped only over paths the gate writes as paths, so `npm test` is asked about although the plan creates `test/`; a bare directory name (`pytest tests`) is asked about too. A proof the Bash tool's timeout cuts off runs again in the background, waited on with `--await`.
3. The dispatch guard, in every session of the run, not only a `manual` one: `hooks/dispatch-guard.mjs` denies an implementer or task-reviewer dispatch that `task-dispatch.mjs` did not prepare, or whose model it did not route.

**Why:** a one-wave run has no wave boundary, so a second session reloaded what the first had read. A walk on a model above the coordinator's can cost more: the estimate runs up to +$1.25 (Fable 5.2, 40 turns), and is +$0.06 for Fable even at the 17-turn median walked session. It rests on assumed turn counts, which is no basis for a threshold or a question. A gate that was red all along was found only after the first task's review. A session that walked by hand skipped the scripts, and with them the routed model and the depth check, although prose already forbade it.

**Accepted limits:** the walk goes without the four things only the driver brings: the advisor, an approved stronger model, auto permission mode and the usage-limit wait. It can stop at a permission prompt while the user is away. The guard cannot catch a hand-written dispatch sent as another agent type with no brief path, or a `SendMessage` follow-up. It allows malformed input, against `CONTRIBUTING.md`'s rule for enforcement scripts, as `hooks/stop-guard.mjs` does.

**Supersedes:** the 2026-10-29 entry "The unattended knob starts the driver", for one-wave plans only.

```text
budget: context-budget.json commands/continue.md 94665
budget: context-budget.json commands/cycle.md 117437
budget: context-budget.json playbooks/executing-waves.md 137981
budget: surface-budget.json surfaceTotal 8448
budget: surface-budget.json allHopsBytes:playbooks/planning-waves.md 153637
```

## 2026-12-23 — A run record holds the run's own size, its conditions and an upfront estimate (#683, #689)

**Decision:** `run-record.mjs workload` measures the checkout it is called from, and the commit sensor measures from the branch point nearest to HEAD, as `references/branch.md` § Committing says. `run-record.mjs new` reads the creating session's Claude Code version, model and effort from its transcript, and HEAD, itself. The triage row carries two bands the coordinator guesses from the request, `expectedFiles` and `expectedPackages`. Doctor takes a run's last workload row, gives a run with planned tasks and 0 changed files no size, and decides `missing-workload` once per run. The finish stage, which writes the row by hand where hooks are disabled, reads § Committing itself: a bare mention of the rule is one an agent does not open.

**Why:** in a linked worktree the size was the main checkout's, and after a rebase it held other people's commits: one run went from 384 to 3841 insertions at finish. A run's conditions and its expected size cannot be recovered later. The script reads the conditions because a model can misname itself, and later means a deleted transcript. Two bands are as precise as a guess is, and counting the paths a request names is wrong for a vague one. #668 was doctor asking per session window: an interrupted session wrote the workload, a later one booked the commit.

**Not done:** doctor does not match or group on the new fields until there is data, and old records are never rewritten.

**Supersedes:** the sensor's use of the recorded cut point whenever the `branch:` line carries one.

```text
budget: context-budget.json commands/continue.md 92624
budget: context-budget.json commands/cycle.md 116259
budget: context-budget.json playbooks/executing-waves.md 134501
budget: context-budget.json playbooks/finishing-the-cycle.md 48236
budget: surface-budget.json allHopsBytes:playbooks/planning-waves.md 151596
```

## 2026-12-23 — Every lens gets the branch diff as a paged file and returns a receipt (#671)

**Decision:** at branch scope (the check of named review comments aside) the review engine writes the diff once per round to `_diff.txt` in the round's directory (`.devcycle/review/standalone/` when the caller has none), in pages of at most 20,000 bytes and 600 lines. Each page ends in a marker line with a code taken from its content. Lockfiles, built and vendored files are listed with their line counts only, and a binary file has no lines to show. A move between such a path and any other is written as the removal of the old file and the addition of the new one, so the side that is not left out keeps its lines. git makes the diff from an empty bare repository of its own that reads the reviewed repository's objects, so no attributes file, git setting or `GIT_` variable can mark a text file binary, hide a submodule or reshape the patch. A lens reads the pages with Read and returns every code; `scripts/lens-results.mjs` `record`, or `check-receipt` where nothing is stored, refuses a receipt that misses one. After a second failed attempt of the same lens in a round (nothing returned, no readable block, or a refused one), a review that stores results stops and reports it; one that stores none finishes and names the lens as not covered. The engine also prints the reviewer model and the lens count before it dispatches (#680).

**Why:**

- Page size: Read refuses a range over its token limit, 25,000 by default, and a token is at least one byte, so 20,000 bytes plus line numbers fits under the default limit whatever the content is. Over the 60 `dev` commits up to 7be00e9c that is 3 pages at the median, 18 at p90 and 31 at most; 40,000 bytes would halve that and leave dense content unreadable.
- Proof: the writer reads the file back, joins the pages and compares how many lines it adds and removes per file with `git diff-tree --numstat`, or, for a file whose type changed, with that count for each side against the empty tree. All 60 commits passed. A failing `write-diff` stops the review. `docs/known-issues.md` lists what can still go wrong with the file.
- What the receipt does not prove: that the lens read or understood the lines above a marker, or that the marker came through Read. It is not tied to the Read calls, because the transcript format is not stable and a hook for it would run on every Read. (judgment)
- Added tokens per lens, estimated from #651's fit (68.4k tokens plus 0.52 per diff character) and 3 tokens per line number (assumption): about 2.3k at the median diff for page markers and line numbers, 16k at p90. The larger change is diff text that used to be cut: a lens on the p90 diff (354,000 bytes) now carries about 184k tokens of it, so its peak is about 269k; on the largest of the 60 it is about 413k.

**Revisit:** #651's thresholds stand and are now measured: `node scripts/perf-baseline.mjs mine` prints both figures beside them. On 2026-12-23, over 48 runs from 0.40.0 on and 284 reviewers, each counted once however often it stopped, peak context was 142,541 tokens at p90 and 0.7% breached. Both figures predate this change and cover the lenses and the refutation reader together. A figure that could not be measured counts as not over its threshold, so the printed verdict can rest on the other one alone.

**Supersedes:** nothing; it builds the requirement #651's entry named.

```text
budget: surface-budget.json surfaceTotal 8415
budget: surface-budget.json allHopsBytes:playbooks/reviewing-the-branch.md 164108
budget: context-budget.json playbooks/reviewing-code.md 97954
```

## 2026-12-23 — A script prints the model a findings-loop fix runs on (#685)

**Decision:** `scripts/model-policy.mjs --role implementer` takes `--failures <n>` and looks up the session's effort itself, through `attemptFacts`, which `scripts/task-dispatch.mjs` now uses too. The findings loop of `playbooks/reviewing-the-branch.md`, which `/devcycle:reconcile` reuses, runs that exact call before each fix dispatch. The coordinator passes `<n>`, the earlier fixes of the same finding that failed: a re-review still raised it as blocking, or the fix's green gate came back red.

**Why:** the loop named the owner of the routing rule but no command, and 42 recorded reconcile fix dispatches named no model, so each ran on the session's own. The count is passed, not read from a ledger: a standalone reconcile has no cycle ledger, and each round mints a new fix task id, so no script can tie a retry to its finding.

**Supersedes:** nothing.

```text
budget: surface-budget.json surfaceTotal 8389
budget: surface-budget.json allHopsBytes:playbooks/reviewing-the-branch.md 161456
budget: context-budget.json playbooks/reviewing-the-branch.md 62052
```

## 2026-12-23 — The reset rule looks ahead at a stage change (#675)

**Decision:** at a stage change `resetAnswer` in `scripts/reset-rule.mjs` adds the carry expected over the next stage, `max(0, depth - restart depth) × turns × cache-read price`, and answers `reset` when carried plus expected reaches the reset cost. `turns` is this repository's median main-thread requests per session for that stage, from the new `endedStage` and `turns` fields of its `session-end` rows, or a dated fallback figure below five sessions. The ceiling, the band fallback and every answer asked for inside a stage stay as they were: task scripts, `/devcycle:continue`'s depth check, the driver, subagents, and wave to wave. The fallback figures are medians over the author's local transcripts with stage marks dated 2026-12-05 to 2026-12-23: brainstorm 41 (36 sessions), planning 48 (65), walked execution 17 (6), branch-review 45 (55), on-device 24 (15), finish 13 (49), any other stage 35 (232 pooled).

**Why:** in #675 a session reached the planning boundary 320k tokens deep with $1.52 carried against a $2.11 reset, was told `continue`, and carried that context through a long execution. The rule saw only what had been spent. The user chose recording turns over scanning old transcripts at each probe (hundreds of files read per boundary) and over fixed figures only (never adapts), walked sessions only for execution, and stage changes only, not waves (2026-12-23).

**Accepted risk:** the forecast is a median and has not been scored. A stage shorter than its median can cost one reset that did not pay off, a stage that grows costs more than the constant depth assumed, and execution's figure rests on six sessions. An unattended cycle deep at the planning boundary may be asked for a clear although only the driver start follows. `expectedCarry` beside `turns` lets a later audit score it.

**Supersedes:** the "no forecast" reasoning of 2026-12-03 — cost-based reset replaces the fixed 15/20 bands, at stage changes only; the rest of that entry stands. It also supersedes every verdict in `docs/audits/2026-12-03-context-reset-research.md` that rejected or deferred a projection for want of a scored forecast. The audit stays as written.

**Ceilings:** the new wording in `references/ledger.md` and `commands/cycle.md` raises these; the edits to `references/handoff.md` and `references/delegation.md` fit their old ones.

```text
budget: context-budget.json commands/continue.md 92259
budget: context-budget.json commands/cycle.md 115612
budget: context-budget.json playbooks/executing-waves.md 133990
budget: surface-budget.json allHopsBytes:playbooks/planning-waves.md 151231
```

## 2026-12-22 — Opus 5.6 and Sonnet 5.6 are priced and picked as newest

**Decision:** `scripts/pricing.mjs` prices `claude-opus-5-6` ($4/$20, cache read $0.20) and `claude-sonnet-5-6` ($2/$10, cache read $0.10), each with a 1M window. The newest-model pick and the planning defaults moved from 5.5 to 5.6; the 5.6 rows equal the 5.5 rows, so no planning estimate changes. Mythos 5.1 and 5.2 list cache reads of $0.25 and $0.20.

**Why:** without a row a 5.6 request is only priced provisionally, outside the measured figures. Mythos 5.1 and 5.2 cache reads were charged at 0.1x input, $1.00 and $0.80, instead of the listed $0.25 and $0.20, so figures computed for them drop.

**Supersedes:** nothing.

## 2026-12-20 — Branch review does not split a large diff across lens dispatches (#651)

**Decision:** branch review keeps one dispatch per lens, whatever the diff's size. What #651 asked about is what a lens is shown, not what it can hold: a lens fetches the diff itself with `git diff` through Bash, and that output is cut before the lens reads it. The requirement for the fix, to be filed as its own issue ahead of step 14 (#607): the coordinator writes the real branch diff to a file once per round; each lens reads it with Read in pages that stay under the tool-output limit and returns a coverage receipt naming the pages it read; `scripts/lens-results.mjs` `record` rejects a result whose receipt misses a page, so that lens runs again. The receipt is judgment: no prior art was found for it.

**Why:** measured offline over 945 branch-review reviewer rows in the run records (plugin 0.19.0 to 0.41.4), 457 of them lens dispatches with a transcript on disk:

- A lens is not out of room: peak context per lens dispatch is 71.9k tokens at the median and 207k at most, against a window of 1M; the depth band breached 3 times in 945.
- The diff is cut. A Bash result over about 30,000 characters reaches the agent as a saved file and a 2,000-character preview (Claude Code tools reference, § Output limits: https://code.claude.com/docs/en/tools-reference). 92 lens dispatches hit that limit on a diff, and 58 of them, 13% of all lens dispatches, never read the saved file. That 58 is an upper bound on lenses that missed diff content, not a measured miss: every one of the 58 made further `git diff` calls, and 22 re-fetched the full diff, so coverage is measured here only by proxy. A user's rtk shell hook compacted the diff in 81 lens dispatches, and at least 13 fetched it again in full (a lower bound: the count matches command text); on five `dev` ranges the compacted diff showed 10% to 75% of the changed lines.
- Chunking removes neither cut, since every chunk is fetched the same way, and it costs more than it saves. Most of a dispatch is fixed: peak context is about 68.4k tokens plus 0.52 tokens per diff character received (r = 0.52); a lens cost $0.28 at the median below 10k diff characters and $0.87 above 120k. A dispatch on a 30 KB chunk cost $0.39 to $0.49, so splitting costs about 1.8× to 2.3× with four chunks and reaches about 3× at six or seven, a diff of roughly 200 KB; the $0.87 figure is for what reached the lens after both cuts, so the real ratio on a very large diff is higher.
- Prior art: Qodo PR-Agent keeps review chunking opt-in and packs chunks by size with no step across chunks (https://github.com/qodo-ai/pr-agent); none of the tools read documents a way to catch a defect that spans two chunks; an agentic-review preprint finds larger diffs lower detection (odds ratio 0.591 per standard deviation of log changed lines) and bugs needing non-local reasoning the weak class (https://arxiv.org/html/2610.13668), which is what a split cuts across.
- Options compared and not chosen: a map pass before review (an extra dispatch with no evidence it helps, judgment); budget-packing and listing the rest (already the `Frontier` rule in `playbooks/reviewing-code.md` § Scope); a size ceiling that refuses and asks for a split (refuses reviews that fit in context); filtering files before sizing (would drop Markdown, most of what devcycle reviews); paged reads with no receipt (of the 92 lens dispatches given a saved file, 58 never read it, so reading has to be checked).
- Recall against size could not be measured: there is no labelled set of defects a lens should have found. The full tables go on #651.

**Revisit:** when a re-run of the same mining shows lens peak context above 400k tokens at p90, or depth-band breaches above 2% of lens dispatches. Both thresholds are judgment.

**Supersedes:** #65's request for auto-chunking, which answered the panel's 60 KB per-reviewer cap; that cap went with the panel (#626).

## 2026-12-20 — Performance baseline for the overhaul (#650)

**Decision:** the audit `docs/audits/2026-12-20-performance-audit.md` is the timing baseline that overhaul steps 09–14 (#602–#607) re-measure against with `node scripts/perf-baseline.mjs mine` and `bench`. Overhead is split three ways: agent work, devcycle machine time, devcycle-driven model time. Agent work is the wall-clock left outside the union of every measured item and the user waits, never negative and `unknown` when it cannot be computed; a background task's completion is not a person's prompt, so it is not user wait. The definitions are owned by `scripts/perf-mine.mjs` `DEFINITIONS`, which `mine` prints with every report; the audit points at that printed block, quotes at most the one sentence a figure relies on, and never restates the rest. The sample is every run on 0.40.0 or later that reached execution. There is no CI time check: no millisecond ceiling and no count ceiling.

**Why:** the overhaul measured size and tokens but not time. A CI time ceiling would flake on shared runners, so the baseline is re-measured locally instead.

**Removal:** the audit leaves the repository in #608, with its `.gitignore` line.

## 2026-12-20 — The writing standard is applied to playbooks, commands and agents, and check 42 lints it (#597)

**Decision:** validate check 42 (`scripts/validate-checks.mjs`, after 41) fails, over the `.md` files of `playbooks/`, `commands/`, `agents/`, `references/` and `skills/`: a capitalised NEVER, MUST, ALWAYS, ONLY, IMPORTANT, CRITICAL or DO NOT outside fenced blocks and inline code; a "Rationalization | Reality" table; and `$ARGUMENTS` outside the points where a command substitutes it (`commands/cycle.md` twice, `commands/reconcile.md` once, `commands/verify.md` once, `ARGUMENTS_SUBSTITUTIONS`). `commands/maintain.md` and `commands/review.md` now say "argument grammar", and `commands/verify.md` and `playbooks/maintaining-the-repo.md` say "the arguments", because the platform replaces every `$ARGUMENTS` with the user's text. The capitalised emphasis in `playbooks/executing-waves.md`, `finishing-the-cycle.md`, `planning-waves.md`, `reviewing-code.md`, `reviewing-the-branch.md`, `scoping-the-request.md`, `verifying-on-device.md`, `writing-the-findings-document.md`, `commands/continue.md` and `agents/implementer.md` became plain statements, and the "Red flags" table in `playbooks/scoping-the-request.md` and the "(REQUIRED shape)" suffix of the review report heading were dropped. The numbered headings of `playbooks/receiving-review.md` became their names (`## Resolve target, mode, and reusable state`, `## Intake`, `## Decompose and classify`, `## Cross-reference`, `## Batched confirmation`, `## The actionable path`, `## The non-actionable path`, `## Batched resolution (the third gate)`, `## Finish`, `## Boundaries`), and every `§6.x` or `§10` citation in that file, in `references/stage-log.md`, in `references/review-comments.md` and in `references/stages.json` became `§ <name>`. The golden-path gate vocabulary no longer lists the phrase `ONE question per`, which existed only as the capitalised wording.

**Why:** the assessment (findings A50 and A51) found the same two faults the standard names, and a lint is what keeps the next edit from bringing them back. Hits of the check's own words in the surface, from `git grep -n -P '\b(NEVER|MUST|ALWAYS|DO NOT|ONLY|IMPORTANT|CRITICAL|REQUIRED|NOT|STOP)\b' -- commands playbooks agents skills`, `git grep -n '\$ARGUMENTS' -- commands playbooks references agents skills` and `git grep -n -i 'rationali[sz]ation *|' -- playbooks`: 24, 9 and 1 before, then 6, 4 and 0 after; the six that remain are the named "hard STOP" step and one table cell in `playbooks/sweeping-mechanical-changes.md`, and the four `$ARGUMENTS` are the substitution points. `node scripts/validate.mjs` reported 11 check-42 failures on the tree before this change and none after. `node scripts/budget-decisions.mjs --lower` lowered 31 measured ceilings, the trims of this entry and the one below.

**History moved out of runtime text, recorded here:**
- `commands/cycle.md`: the plugin identifier is the content digest and not `git rev-parse`, because the installed plugin is not a git checkout and the git form answers about an unrelated enclosing repository or fails outright. The triage run-record line gives doctor `requestKind` independently of the workload record, the non-circular signal the `missing-workload` compliance check needs.
- `playbooks/learning-from-sessions.md`: the minted `novel:` slug followed "D1's canonicalization rule", an issue draft was "a D4 issue draft", and the prior-lifecycle hint was "the D-5 hint pattern", all ids from an uncommitted spec. Signature matching measured 0/26 and 1/30 on real corpora, which is why a duplicate hint never suppresses.
- `playbooks/profiling-sessions.md`: issue #44 recorded a report that stated the opposite direction of travel, a corpus split of 21 worse, 18 better and 5 flat with direction down.
- `playbooks/taking-the-fast-path.md`: the line named a review panel, which #640 removed. `playbooks/sweeping-mechanical-changes.md` carries the same mention and is left to the sweep's own change.

**Supersedes:** nothing reversed. The `§6.x` and `§10` numbers came from a former design document of the reconcile flow, and no playbook, command, agent or reference cites them any more.

## 2026-12-20 — Instruction text follows one writing standard, and history leaves it (#597)

**Decision:** `CONTRIBUTING.md` § Writing instructions owns eight rules for text a model runs on: write only what the model does not already know; no repository overviews in agent files; no emphatic wording; a reason only where judgment is needed; exact commands for fragile steps; a hot-path file points to detail; deterministic work lives in scripts and prose never restates one; no history in runtime text, one term per role, `$ARGUMENTS` only where substitution is meant. Validate check 42 lints rule 3's words (NEVER, MUST, ALWAYS, ONLY, IMPORTANT, CRITICAL and DO NOT, case-sensitive, outside code), "Rationalization | Reality" tables and `$ARGUMENTS` outside the commands that substitute it. Dates and history stay a review judgment, because no pattern separates them from a legitimate date in a format. "Orchestrator" is the session that dispatches subagents; the `coordinator` role is the driven per-wave session and keeps its name, so `references/model-routing.md` § Model tiers states the ceiling once instead of alternating the two. In `references/`, the anti-rationalisation table and paragraph in `checklist.md` and `handoff.md` became plain statements, and capitalised emphasis in `evidence.md`, `first-run-config.md`, `handoff.md` and `ledger.md` became lower case.

**Why:** the assessment (findings A50 and A51) found runtime text carrying incident narrative, corpus figures and ids from uncommitted specs, plus emphasis written for older models that over-triggers current ones. A reader of the instruction cannot act on a figure or an id they cannot open, and a standard with one owner and one lint keeps the next edit from bringing them back.

**History moved out of runtime text, recorded here:**
- `references/delegation.md`: a dispatch to `general-purpose` instead of `Explore` started at a 13955-token floor against a median of 32711, about 2.3 times per dispatch. The read rules were set from a corpus in which 22.5% of main-thread reads were re-reads, 25.7% bounded the range and 1.4M tokens of Bash output was file contents printed around `Read`.
- `references/config.md`: a maintenance pass emits no `workload` run-record by design, which is the "known gap (§M7)" in doctor's views; the text now states the behaviour without the label.
- `references/handoff.md`: a stage entered in one session and completed in a later `/devcycle:continue` session had its cost land in `unattributed` or forward-fill to `devcycle:continue` until `startedAt` came from stage entry.
- `references/ledger.md`: `agent-trace` rows written before 2026-12-18 may carry `warned`, `refused`, `endRule` and `costBeforeFirstEdit`; the outcome `reset k of n` is read only in ledgers written before that date.
- `references/reinforcement-policy.md`: the machine block's values come from the 2026-09-10 corpus, whose five priced culprit keys set the minimum-sample floor and the starting percentiles (spec § 2 Calibration).
- `references/delegated-planning.md`: the shared-prefix measurement is doctor's P6.

**Supersedes:** nothing reversed. The checklist's table rows survive as the sentence they restated: a structural read covers only DOM, CSS and text, and a screenshot or the code does not show feel.

## 2026-12-20 — validate.mjs is one function per check, and xref-check is folded into it (#597)

**Decision:** `scripts/validate-checks.mjs` holds every check as one function behind a registry, `scripts/validate.mjs` is the command line around it, and `--check <ids>` runs only the named checks. The numbers 16, 28 and 33 are reserved and never reused. The three kinds of cross-reference `scripts/xref-check.mjs` reported are now validate's checks 4 (plugin-root paths, widened to `CONTRIBUTING.md`, the design doc and the repo-local skills), 40 (relative links and anchors) and 41 (`§M` labels). `scripts/xref-check.mjs` stays as a forwarding stub that runs `validate.mjs --check 4,40,41` with its old exit semantics, until #608 removes every stub (`docs/design/README.md` § 20.3). The CI step that ran it is gone; the cross-reference check is part of the one validate step.

**Why:** the assessment (finding A45) found xref-check mostly a second parser for check 4, with its own list of directories to scan. A check in one 1,552-line file could not be run or read alone, and a failing run named no way to repeat just that check. One owner for the scope and one id per check make a finding repeatable and keep the two from drifting.

**Supersedes:** CI promise C-2's `scripts/xref-check.mjs` item in the 2026-12-12 entry "What CI must contain, and how it is run": the same checks run in the validate step, still never skipped. Figures, before on `4f921195` (`wc -lc scripts/validate.mjs`, `wc -l scripts/xref-check.mjs tests/unit/validate.test.mjs`) then after (`wc -lc scripts/validate.mjs scripts/validate-checks.mjs`, `wc -l scripts/xref-check.mjs tests/unit/validate.test.mjs`): `validate.mjs` 1,552 lines and 93,619 bytes, then 46 lines and 2,089 bytes beside `validate-checks.mjs` at 1,883 lines and 107,726 bytes; `xref-check.mjs` 139 lines, then 32; `validate.test.mjs` 2,699 lines, then 2,788.

## 2026-12-20 — Each promise is proven by a guard that goes red without its rule, and model-judged behaviour gets authored eval cases (#597)

**Decision:** `docs/design/README.md` § 19 owns the map from each promise clause to its proof: a guard line naming a unit test and the rule whose removal that test must notice, or an eval line naming an authored case under `evals/`. `node scripts/ablate.mjs --promises` runs each guard's test on an unmodified copy of the checkout, removes the rule in a fresh copy, runs it again, and fails a guard that stays green; CI runs it after the unit tests. `node scripts/ablate.mjs --file <path>` reports, for each section of one instruction file, which tests go red without it, and never gates. The four eval cases (P2a, P4c, P5b, P8) are authored, never run, and listed as unverified: this cycle spent $0 on them, and they run only by hand with `claude plugin eval`.

**Why:** a promise with a green test proves only that the test passes. Removing the rule and watching the test fail is what shows the test guards it, and the run costs seconds with no model call. A clause only a model can judge cannot be proven that way, so it gets a case a person can run when the cost is worth paying.

**Supersedes:** the 2026-08-06 entry "`tests/scenarios/` is harvested and deleted, and the LLM-judge runner is deferred", in part: model-judged behaviour has no CI runner still (GitHub Actions has no model credential), but it is no longer left to a note in the PR; `CONTRIBUTING.md` § The golden-path fixture no longer says there is no runner in this repo, by choice.

## 2026-12-20 — The size ceilings are one-way: growth fails, a trim passes, only a raise is a decision (#597)

**Decision:** a figure above its ceiling in `tests/fixtures/surface-budget.json` or `context-budget.json` fails `validate.mjs`; a figure below it passes. `node scripts/budget-decisions.mjs --lower` lowers every measured ceiling above its figure with no decision entry and never raises one; the hand-set line caps `commandMax`, `playbookMax` and `repoSkillMax` stay hand-set. A raise needs a `budget: <fixture> <key> <value>` line naming the new figure, and `node scripts/budget-decisions.mjs --check-raises --base <ref>` fails a ceiling above its value at the merge base with that ref unless the newest line for the key names it; CI runs it as the PR-only `Ceiling raises carry a decision entry` step.

**Why:** the assessment (finding A1) found that every move of a ceiling, down as well as up, needed a decision line, so a cut cost the same entry as a raise and the log filled with figures nobody read. Only a raise is a judgment.

**Supersedes:** the every-move `budget:` rule (a fixture equals its newest line), `validate.mjs` check 28, check 33 and the three budget gate rules in `tests/fixtures/gate-rules.json` (`surface-budget`, `context-budget`, `budget-decision`). Numbers 28 and 33 stay reserved. Before: 2 fixtures held measured ceilings, 3 budget gate rules, one gate per move.

## 2026-12-20 — A task's own test command is its capture command in every wave (#653)

**Decision:** a plan pins a task's command with `**Test command:**`; the brief carries it as the `**Capture command:**` whenever it resolves, not only beside a sibling; the plan check refuses a test-class task in a multi-task plan without one; captures stream to their file with their wall time.

**Why:** a measured three-task wave spent 51.8 of 62.6 minutes of one task in whole-gate captures, and two buffered captures died with `ENOBUFS`, leaving nothing; the whole gate already runs again at commit in an isolated worktree.

**Supersedes:** `playbooks/executing-waves.md` step 3's concurrent-only `--capture-cmd` rule and the concurrent-wave Narrowing reason.

**Budgets:** the new prose grows `references/evidence.md` and the closures that cite it.

```text
budget: context-budget.json playbooks/planning-waves.md 76834
budget: context-budget.json playbooks/profiling-sessions.md 45685
budget: context-budget.json playbooks/reviewing-code.md 95491
budget: context-budget.json playbooks/taking-the-fast-path.md 58598
budget: context-budget.json playbooks/writing-the-findings-document.md 70296
budget: context-budget.json references/evidence.md 15798
```

## 2026-12-20 — Finish's push decision moves into scripts/git-policy.mjs (#646)

**Decision:** finish runs `scripts/git-policy.mjs` and acts on its verdict. The script clamps the configured git policy to `local-commits-only` on a push deny rule in the per-OS settings files, on the default or an integration branch, and whenever it cannot tell.

**Why:** the rule rested on prose that read an unnamed managed-policy file and a default-branch chain no script checked, so nothing failed when either was wrong.

**Supersedes:** `playbooks/finishing-the-cycle.md` § Resolve the effective policy's settings-file and default-branch prose.

**Budgets:** the playbook no longer reads `references/branch.md`, so its closure shrank past the ratchet margin.

```text
budget: context-budget.json playbooks/finishing-the-cycle.md 45769
```

## 2026-12-20 — The canary owns CI's Claude Code pin, and bumps it when a newer release passes (#647)

**Decision:** the daily Canary opens or updates a bump PR into `dev` when every check passes on the latest Claude Code and `dev`'s pin (`devDependencies["@anthropic-ai/claude-code"]` in `.github/claude-code/package.json`) is older, as well as on a break. It replaces its own older bump PR once a newer release passes, unless someone pushed a commit to it. Dependabot's `npm` entry for `/.github/claude-code` is removed; Dependabot keeps tracking the GitHub Actions the workflows pin. The Canary runs from `main`, so this takes effect after the next release. The pin moves to 2.1.353 in the same change, and the floor stays 2.1.287.

**Why:** the pin sat at 2.1.336 while npm's latest was 2.1.353. Dependabot's npm job reached the update every week, but GitHub refused the PR it tried to open (`400 … The request contains invalid or unauthorized changes`, runs of 2026-12-09 and 2026-12-16), so it never opened a Claude Code bump, and the Canary bumped only on a break. The Canary already installs and checks the latest release every day, so it can own the pin alone.

**Supersedes:** the 2026-11-25 entry's "Dependabot bumps the current pin weekly through a new `npm` entry".

## 2026-12-19 — Promises, compatibility rule and target structure for the overhaul (#596)

**Decision:** the overhaul (#593) keeps the promises in `docs/design/README.md` § 19 and the compatibility rule in § 20. It aims at this target structure:

- `src/<domain>/` holds a domain's entry scripts (the ones commands, playbooks and agents call) beside its modules; domains `core`, `cycle`, `config`, `plan`, `execute`, `measure`, `learn`, `review`, `hygiene`. An entry script only reads flags, calls its domain's library and prints. A moved script leaves a stub at its old `scripts/` path (§ 20 rule 3).
- Dependencies point towards `core`: a domain imports only `core`, `cycle` and `config`.
- `src/core/pure/` holds the Node-free modules the hooks module may import; `src/core/claude/` holds the Claude Code platform adapters, the transcript reader among them.
- `tools/` holds developer-only tools (validate split one file per check, the check scripts, release and CI scripts, cost-model-fit, refresh-observed-models, risk-calibration). Installs still carry them; nothing on the runtime path cites them, and a check enforces it.
- `data/` holds the data files now in `references/` (culprits, stages, model-policy, model-tiers, hygiene-sweeps, platform-sources); `references/` becomes prose only, and a data file the model must read as vocabulary is still cited from prose.
- `tests/unit/` mirrors `src/` and `tools/`, and the test glob recurses.
- A command is the resolver invocation plus a pointer to its playbook; one playbook per stage, with a devcycle-notes owner for the stages that enter superpowers skills.

Two targets bind at #608, which fails if either is missed: adding a setting edits at most 4 places (owner, reader, test, changelog; 17 gate-forced places plus the reader today) and adding a stage at most 6 (about 17 today). #608 also measures and reports, without failing on them: prose hops restating a script per traced journey, whole-file reference reads naming one section, per-entry-point closures including `agents/`, the largest module's line count, runtime script lines and the always-loaded cost. Baselines and evidence: `docs/audits/2026-12-19-devcycle-assessment.md` § 3, the answer key for #597–#608. The assessment cites local research files that a clone does not have, and it leaves the repository in #608's release, when its role as the answer key ends: #608 removes the file with its `.gitignore` line.

**Why:** restructuring without agreed promises, a compatibility rule and a target would move the mess around (#596). Entry scripts move too, not only libraries, because the stubs keep older plans and briefs running.

**Supersedes:** the assessment's § 10 proposed cut where it differs: entry scripts no longer stay flat in `scripts/`, and the library root is `src/`, not `lib/`.

**Budgets:** the context budget of the command whose closure grew by the run-record reader rule in `references/ledger.md`.

```text
budget: context-budget.json commands/cycle.md 115820
```

## 2026-12-19 — a Continue boundary reads as one: a lead line, the deciding rule's verdict, no compaction hint (#560)

**Decision:** a ready handoff block opens with the lead line `scripts/handoff-mark.mjs` prints, so its first line says whether the reader must act. The depth probe prints the deciding rule's verdict worded for that rule, and a band only when the rule falls back to it. No block carries a compaction hint, and the action table drops its Keep and Drop columns. A `Stop` hook, `hooks/proceed-guard.mjs`, sends a walked session that ends its turn after a `Continue` ready mark back to work once.

**Why:** #560: a reader took `band: over-budget` beside `reset: continue` as "clear now", and the block that followed read like a session-end summary. A plugin cannot run `/compact`, so the hint was an instruction nobody could act on.

**Supersedes:** the 2026-07-31 entry's retained Keep/Drop compaction hint.

**Budgets:** every figure below is a ratchet or budget `node scripts/validate.mjs` reports after this change.

```text
budget: context-budget.json commands/cycle.md 115686
budget: context-budget.json playbooks/finishing-the-cycle.md 53791
budget: context-budget.json playbooks/planning-waves.md 76264
budget: context-budget.json playbooks/reviewing-code.md 95098
budget: context-budget.json playbooks/reviewing-the-branch.md 61915
budget: context-budget.json playbooks/scoping-the-request.md 38654
budget: context-budget.json playbooks/taking-the-fast-path.md 58227
budget: context-budget.json playbooks/triaging-issues.md 26791
budget: context-budget.json playbooks/verifying-on-device.md 67578
budget: context-budget.json playbooks/writing-the-findings-document.md 69925
budget: context-budget.json references/delegation.md 13484
budget: context-budget.json references/handoff.md 11995
```

## 2026-12-19 — The risk-lens question replaces the review depth (#626)

**Decision:** a matched risk signal in the branch review asks one question, whether to add lenses (**Add** or **Skip**), where it used to set a depth line; an unattended run adds them without asking. The script is `scripts/review-risk.mjs` (it was `scripts/review-depth.mjs`), the report carries a `Risk:` line in place of `Depth:`, and the run-record event keeps its name, `review-depth`, with `riskLenses` in place of `reviewDepth` and `depthKnob`.

**Why:** with the panel gone every review runs the same engine, so a depth line named nothing the reader could change; the risk scan's one real use is deciding whether the change deserves extra lenses.

**Supersedes:** the depth-line forms and the `reviewDepth` run-record fields of `playbooks/reviewing-code.md` § 3–4 and `references/ledger.md`; an older record that carries them still loads.

**Budgets:** the context budgets of the two playbooks whose bytes grew.

```text
budget: context-budget.json playbooks/reviewing-code.md 95086
budget: context-budget.json playbooks/taking-the-fast-path.md 58965
```

## 2026-12-19 — Retire reviewDepth (#626)

**Decision:** the `reviewDepth` setting leaves `userConfig`, `ROSTER`, `references/config.md`'s roster and profile matrix, the option table, the design spec's § 7 and the first-run customize path, and no command passes it to the resolver or mints it into a run record. `scripts/resolve-knobs.mjs` loses the `profileRow` machinery only it used. The contract declares it under `retiredKnobs` and keeps it in `knobs`, `docs/configuration/config-changelog.md` carries its `change: removed` entry, and the resolver ignores it in an old `knobs:` line, whatever its value, `panel` included.

**Why:** with the panel gone every value ran the same engine, so the setting configured nothing.

**Supersedes:** the `reviewDepth` row of the knob roster and of the profile matrix in `references/config.md`.

**Budgets:** every figure below is a ratchet or budget `node scripts/validate.mjs` reports after this change.

```text
budget: context-budget.json commands/learn.md 16845
budget: context-budget.json commands/maintain.md 18082
budget: context-budget.json commands/onboard.md 17133
budget: context-budget.json commands/reconcile.md 24570
budget: context-budget.json commands/review.md 37857
budget: context-budget.json commands/verify.md 24298
budget: context-budget.json playbooks/finishing-the-cycle.md 54584
budget: context-budget.json playbooks/onboarding-a-repo.md 31339
budget: context-budget.json playbooks/verifying-on-device.md 68403
budget: context-budget.json references/config.md 14360
```

## 2026-12-19 — The panel leaves the review prose (#626)

**Decision:** `playbooks/reviewing-code.md` § 3 runs one review engine whatever `reviewDepth` says: the consent question, the `panel` engine block and the `panel→single` degradation are gone, and § 3 step 1 owns the per-finding JSON shape that `scripts/lens-results.mjs` validates. The depth line has five forms and the engine line two. The playbooks, references, agent and contributor guide that named the panel no longer do.

**Why:** the panel engine is being removed (#626), so prose that tells a reader to run it, to ask before it or to expect its degradation describes a path nothing takes.

**Supersedes:** the panel paragraphs of the same files; the 2026-12-19 (#543) entry's figures for the two files below.

**Budgets:** the deleted panel prose shrinks the closures that load `playbooks/reviewing-code.md` and `playbooks/reviewing-the-branch.md`.

```text
budget: context-budget.json playbooks/reviewing-code.md 94105
budget: context-budget.json playbooks/reviewing-the-branch.md 62888
```

## 2026-12-19 — Retire the rewrite-hook notice; the one-Bash rule binds before Claude Code 2.1.353 (#620)

**Decision:** `hooks/rewrite-hook-notice.mjs` is deleted with its `hooks/hooks.json` registration and the `settingsFiles` export. `references/delegation.md` § One Bash call per response binds only on Claude Code before 2.1.353; its reissue half applies on every version. Two guard tests keep the claim true: `tests/unit/hooks-never-rewrite.test.mjs` and the pass-through case in `tests/mod/guard.test.ts`.

**Why:** Claude Code 2.1.353 fixed the refusal after a hook changed a call, and no devcycle hook rewrites Bash input: 0 of 40 probe answers carried `updatedInput`, and the hooks module passes every call through. Transcripts show refusals on every version from 2.1.336 to 2.1.352 and none on 2.1.353 (0 of 91, one day of data). The evidence is in `docs/platform-notes.md` § (q).

**Supersedes:** the notice part of 2026-12-18 — A conditional SessionStart notice delivers the one-Bash rule (#620); its guard and reissue-wording parts stand.

## 2026-12-19 — A resume keeps the user's spec approval and resumes the checkout's own cycle (#541, #627)

**Decision:** The user's approval of a spec is recorded on the state file's `spec:` row as `(spec approved <sha8>)`, written by `scripts/spec-claims.mjs approve` at the brainstorm approval, and `scripts/resume-check.mjs` reports it as `spec: approved` while the spec's hash still matches, else `spec: approval stale`. `/devcycle:continue` resumes the invoking checkout's one open cycle without a question and lists other checkouts' cycles only when it has none or with `--all`. Several open cycles in the checkout still ask.

**Why:** A resumed brainstorm asked for an approval the user had already given, and `/devcycle:continue` asked "which one" over cycles of other worktrees when the caller's checkout held exactly one.

**Supersedes:** the "ask which one" gate for a checkout with a single open cycle in `commands/continue.md` step 1.

**Budgets:** the approve step in `commands/cycle.md` and the annotation, discovery and re-entry wording in the references it loads. The passages were trimmed first; only the remainder is raised.

```text
budget: context-budget.json commands/cycle.md 117218
```

## 2026-12-19 — A hook, not the coordinator, writes a hold's decision (#543)

**Decision:** `hooks/answer-recorder.mjs` records every AskUserQuestion answer in `.devcycle/answers.jsonl` and writes a hold's `user-decision` line itself. `--narrow-test-cmd` also needs that recorded answer and a command that is a real narrowing of the plan gate. A plan header's `**Proof paths:**` line completes the proof environment, and `copy node_modules` is the opt-in root fix for #554. On win32 a directory link is a junction and a file link a copy.

**Why:** The 2026-12-17 issue comment reports that 8 sessions could not write the decision line, and that one agent wrote a narrowing with no human decision (counts as the comment states them; assumption). A script run by the coordinator could be denied the same way, and a line the coordinator writes proves no human answered; a hook sees the answer itself.

**Supersedes:** the manual `user-decision` append in `playbooks/executing-waves.md` step 6.

**Budgets:** the new step-6 wording, the proof-paths text and the ledger sentence grow the closures that load `playbooks/executing-waves.md`, `playbooks/planning-waves.md` and `references/evidence.md`.

```text
budget: context-budget.json commands/cycle.md 117097
budget: context-budget.json playbooks/executing-waves.md 135454
budget: context-budget.json playbooks/planning-waves.md 77343
budget: context-budget.json playbooks/profiling-sessions.md 45305
budget: context-budget.json playbooks/receiving-review.md 132416
budget: context-budget.json playbooks/reviewing-code.md 108272
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 92821
budget: context-budget.json playbooks/taking-the-fast-path.md 58888
budget: context-budget.json playbooks/writing-the-findings-document.md 70675
budget: context-budget.json references/evidence.md 15405
budget: surface-budget.json surfaceTotal 8514
budget: surface-budget.json allHopsBytes:playbooks/reviewing-the-branch.md 165018
budget: surface-budget.json allHopsBytes:playbooks/planning-waves.md 152525
```

## 2026-12-19 — Merging dev's one-Bash notice into the routine-path branch (#625, #620)

**Decision:** the merge of `dev` into `fix/routine-path-625` keeps both sides' wording in `references/delegation.md` and the reviewer agents, so each closure that loads `references/delegation.md` is a few bytes above this branch's figure before the merge.

**Why:** the two changes edit different sentences of the same files; neither supersedes the other. The growth is the sum of the two, deliberate and recorded here rather than trimmed.

**Supersedes:** nothing reversed; the figures below replace the ones the 2026-12-19 entry names for the same files.

**Budgets:** the figures are what `node scripts/validate.mjs` reports at this entry's commit.

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 100757
budget: context-budget.json playbooks/reviewing-code.md 107538
budget: context-budget.json playbooks/scoping-the-request.md 39450
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 92087
budget: context-budget.json playbooks/triaging-issues.md 26763
budget: context-budget.json references/delegation.md 13456
```

## 2026-12-19 — The branch review's fix passes grow the stage-counter owner by one pointer (#625)

**Decision:** `references/delegation.md` § The short paths says the escalate-on-counters rule covers the trivial tier and points the routine tier at its own triggers in `playbooks/taking-the-fast-path.md`; the fast-path playbook's escalation step also rewrites the state file's `size:` row to `none`; `commands/cycle.md`'s confirmation paragraph says a ready ticket will be the spec.

**Why:** the whole-branch review found the stage-budget owner contradicting the routine tier, an escalated routine ticket stranded on `size: routine`, and a ticket-as-spec choice the user was never told about. Each fix is a pointer or one sentence, and the rule stays in one file.

**Supersedes:** nothing reversed; the figures below replace the ones the earlier #625 entries name for the same files.

**Budgets:** the pointer in `references/delegation.md` grows every closure that loads it. The figures are what `node scripts/validate.mjs` reports at this entry's commit.

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 100743
budget: context-budget.json playbooks/reviewing-code.md 107524
budget: context-budget.json playbooks/scoping-the-request.md 39436
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 92073
budget: context-budget.json playbooks/taking-the-fast-path.md 58155
budget: context-budget.json playbooks/triaging-issues.md 26749
budget: context-budget.json references/delegation.md 13442
```

## 2026-12-18 — The subagentBudget knob is retired (#609)

**Decision:** the `subagentBudget` knob leaves `userConfig`, `ROSTER`, `references/config.md`'s roster, the option table and the design spec's § 7, and no command passes it to the resolver or mints it into a run record. The contract keeps it under `retiredKnobs` and `knobs`, `docs/configuration/config-changelog.md` carries its `change: removed` entry, the resolver ignores it in an old `knobs:` line, and `run-record` still accepts it in an old `knob` map.

**Why:** the limiter it set is gone, so the knob configures nothing. For the reason the limiter went, see `## 2026-12-18 — The subagent budget is removed: it failed its pre-registered keep rule (#609, #625)`.

**Supersedes:** the `subagentBudget` row of the knob roster and its `live` exception in `references/config.md`.

**Budgets:** every cut below is a ratchet figure `node scripts/validate.mjs` reports after this change.

```text
budget: context-budget.json commands/learn.md 17255
budget: context-budget.json commands/maintain.md 18492
budget: context-budget.json commands/onboard.md 17543
budget: context-budget.json commands/reconcile.md 24980
budget: context-budget.json commands/review.md 38353
budget: context-budget.json commands/verify.md 24708
budget: context-budget.json playbooks/maintaining-the-repo.md 100607
budget: context-budget.json playbooks/onboarding-a-repo.md 31702
budget: context-budget.json playbooks/reviewing-code.md 107388
budget: context-budget.json references/config.md 14723
```

## 2026-12-18 — The subagent budget is removed: it failed its pre-registered keep rule (#609, #625)

**Decision:** remove the limiter, its budget notes and denies, the hand-over protocol (`status: reset`, `Verdict: reset`, the continuation file and the reset cap) and the `subagentBudget` knob (retired in the entry above). Doctor's `### Task-review rejects by implementer depth band (observed)` section goes with them; its session-end table stays, and doctor keeps parsing the old `agent-trace` rows and `reset k of n` ledger lines. The session-side reset rule, `scripts/reset-rule.mjs` and the depth probe are untouched, and so is the coordinator's stage budget.

**Why:** the rule was frozen before measuring: keep the budget only if its net saving is at least 20% of the predecessors' cost and its damage at most 5% of hand-overs. Over every run record and subagent transcript on disk: 86 cost-rule agents, 55 of 61 implementers handed over, 36 successors matched, net saving 23.1% (12.3% when the restart is priced as the successor's cost before its first edit), damage 6 of 66 hand-overs = 9.1%, four of them the Workflow losses #609 documents. Damage is over the bar, so discard. (assumption) for any reader without that local corpus, which is not in the repository. #540, if pursued, designs its own checkpoint for a dispatch that dies.

**Supersedes:** the subagent parts of `## 2026-10-07 — Fifth hook-like component: the function-hook module` (the `subagentBudget` tiers and the budget notes) and of `## 2026-12-03 — cost-based reset replaces the fixed 15/20 bands where cost is known (#531, #487)` (the subagent reset, its continuation file, the reset cap and the `Verdict: reset` form).

**Budgets:** every cut below is a ratchet figure `node scripts/validate.mjs` reports after this change.

```text
budget: context-budget.json commands/continue.md 92998
budget: context-budget.json commands/cycle.md 116434
budget: context-budget.json playbooks/executing-waves.md 133832
budget: context-budget.json playbooks/learning-from-sessions.md 67339
budget: context-budget.json playbooks/profiling-sessions.md 44571
budget: context-budget.json playbooks/receiving-review.md 131808
budget: context-budget.json playbooks/scoping-the-request.md 39313
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 91950
budget: context-budget.json playbooks/taking-the-fast-path.md 57835
budget: context-budget.json playbooks/triaging-issues.md 26613
budget: context-budget.json playbooks/writing-the-findings-document.md 69954
budget: context-budget.json references/delegation.md 13306
budget: context-budget.json references/evidence.md 14671
```

## 2026-12-18 — The reset rule decides execution → branch-review; resumes name their stage (#625)

**Decision:** the `execution → branch-review` row of `references/handoff.md` is a `Reset rule` row, no longer a fixed `Clear + /devcycle:continue`. `commands/continue.md` appends its session row with `--stage <the state file's stage:>` (`--stage execution` in § Execution resume) so a resumed session's cost is charged to the stage it resumed. `playbooks/planning-waves.md` § Execution strategy gains a third consideration, fewer and larger waves, and `scripts/brief-completeness-check.mjs` notes each `## Dispatch Map` wave line after the first that carries no parenthesised reason.

**Why:** bias control at branch review lives in the fresh-context reviewers (`playbooks/reviewing-code.md` § 4: every lens reviewer and the refutation reader is a fresh-context subagent), so the session that ran execution only orchestrates and a forced clear buys no independence; the reset rule prices it like any other boundary. A wave boundary is a session restart under unattended drive, so a plan asks for fewer, larger waves and says why each later wave waits. The handoff paragraph, the third consideration and the `--stage` clauses grew the closures that load them, deliberate rises recorded here rather than trimmed.

**Supersedes:** the `execution → branch-review` row's fixed clear and the sentence calling that clear bias control. A plan whose waves carry no reason is noted, never failed.

**Budgets:** `commands/continue.md` stays 186 lines inside `commandMax`; the byte figures below are what `node scripts/validate.mjs` measures, and the two all-hops closures `tests/unit/review-assessment.test.mjs` gates, after this change.

```text
budget: context-budget.json commands/continue.md 94163
budget: context-budget.json commands/cycle.md 118828
budget: context-budget.json playbooks/executing-waves.md 136743
budget: context-budget.json playbooks/planning-waves.md 77343
budget: context-budget.json playbooks/receiving-review.md 133463
budget: context-budget.json playbooks/scoping-the-request.md 39916
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 93605
budget: context-budget.json playbooks/taking-the-fast-path.md 58717
budget: context-budget.json playbooks/writing-the-findings-document.md 70836
budget: context-budget.json references/handoff.md 12796
budget: surface-budget.json allHopsBytes:playbooks/reviewing-the-branch.md 165018
budget: surface-budget.json allHopsBytes:playbooks/planning-waves.md 152525
```

## 2026-12-18 — single review scales its lenses to the diff (#625)

*(Superseded in part 2026-12-29, above: every re-review of a branch review runs one combined reviewer.)*

**Decision:** `scripts/review-depth.mjs` owns a lens-plan rule: `select` returns `lensPlan: combined` when the verdict is `single`, the risk scan ran and matched nothing (a quieted signal does not count), and the diff is one package within `SMALL_DIFF_LINES` added and removed lines; every other case, and `--lensPlan full`, returns `full`. Under `combined` the `single` engine dispatches one reviewer carrying every lens's charter, and the refutation reader only when it returned findings. `SMALL_DIFF_LINES` is 400, a design value to tune against recorded single-review costs, not a measured one. The `review-depth` event row gains the optional `lensPlan` property.

**Why:** a small, one-package change with no risk signal does not need one reviewer per lens; the full review stays one flag away and is the answer wherever the scan or the size says the change is not small. The combined-lens paragraph grew the branch-review all-hops closure by 329 bytes, and the `lensPlan` property named in the ledger's event row grew the planning closure by 66, deliberate rises recorded here rather than trimmed.

**Supersedes:** nothing reversed. A diff past the cap, across packages or with a signal keeps one reviewer per lens plus the refutation reader.

**Budgets:** the lens-plan paragraph grows `playbooks/reviewing-code.md` and every closure that loads it; the sentence `references/config.md` no longer restates shrinks the closures that load it. The figures below are the closure sizes at this entry's commit.

```text
budget: context-budget.json commands/continue.md 93945
budget: context-budget.json commands/learn.md 17571
budget: context-budget.json commands/maintain.md 18808
budget: context-budget.json commands/onboard.md 17859
budget: context-budget.json commands/reconcile.md 25296
budget: context-budget.json commands/verify.md 25024
budget: context-budget.json playbooks/reviewing-code.md 108533
budget: context-budget.json playbooks/taking-the-fast-path.md 58551
budget: surface-budget.json allHopsBytes:playbooks/reviewing-the-branch.md 164852
budget: surface-budget.json allHopsBytes:playbooks/planning-waves.md 151965
```

## 2026-12-18 — A ready ticket is its own spec (#629)

**Decision:** a ticket whose readiness check passes and whose size is not routine skips the drafted spec: brainstorm copies it verbatim as the spec under a `Spec source: ticket` first line, checks the repo paths and symbols it names, and asks only the decisions it leaves open. The pass is owned by `references/brainstorm-ticket.md`; the `spec-review` event gains an optional `specSource` and the `spec:` annotation gains `ticket`.

**Why:** a ticket that already carries acceptance criteria and names the repo paths it builds on needs validating, not redrafting; the claims check keeps the one thing a verbatim copy could get wrong, a false file claim, in front of the user before planning.

**Supersedes:** nothing reversed. A `<tbd>` ticket and a routine ticket take the paths they took before.

**Budgets:** the new reference grows the closures that load `commands/cycle.md`; the step 4 sentence stays inside `commandMax`.

```text
budget: context-budget.json commands/continue.md 93879
budget: context-budget.json commands/cycle.md 118684
budget: context-budget.json playbooks/executing-waves.md 136599
budget: context-budget.json playbooks/receiving-review.md 133385
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 93439
budget: surface-budget.json surfaceTotal 8514
budget: surface-budget.json allHopsBytes:playbooks/planning-waves.md 151899
```

## 2026-12-18 — Triage gains a routine size verdict (#625)

**Decision:** triage's size axis gains a **routine** verdict beside trivial and bulk-mechanical: a ticket whose readiness check passes, inside one package, with no open design decision and no risk area, takes the fast path's routine tier. Triage records the confirmed short path as the state file's `- size:` row and the triage run-record row's optional `size`; the tier adds a risk scan before each commit and the review, which asks to escalate to the full cycle or stay routine with the full lens review.

**Why:** the #625 benchmark ran a ticket-ready request down both paths: neither path missed an acceptance criterion, and the full cycle cost 3-4 times as much.

**Supersedes:** nothing reversed. The fast path was trivial-only; the routine tier extends it and every other verdict keeps its criteria.

**Budgets:** the verdict, the tier and the state row grow `commands/cycle.md` (so `commandMax` rises to its measured 192) and the closures that load it, the fast-path playbook and the resume reference.

```text
budget: context-budget.json commands/continue.md 93733
budget: context-budget.json commands/cycle.md 115904
budget: context-budget.json playbooks/executing-waves.md 136536
budget: context-budget.json playbooks/onboarding-a-repo.md 32053
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 93356
budget: context-budget.json playbooks/taking-the-fast-path.md 58535
budget: surface-budget.json surfaceTotal 8499
budget: surface-budget.json commandMax 192
budget: surface-budget.json allHopsBytes:playbooks/planning-waves.md 151753
```

## 2026-12-18 — A conditional SessionStart notice delivers the one-Bash rule (#620)

**Decision:** `hooks/rewrite-hook-notice.mjs`, registered on `SessionStart`, adds `references/delegation.md` § One Bash call per response to a session's context when the user's or the project's settings register a known Bash-rewriting `PreToolUse` hook (RTK's `rtk hook claude`), and adds nothing otherwise. The reissue wording becomes "once, alone, as the refusal directs". The guard reads a read-only git inside a command substitution like any other git (#276), and `archive`, `clone` and `checkout --` stay denied.

**Why:** A transcript scan of the main thread from 2026-12-11 to 2026-12-18 found 106 refusals in 64 sessions, 55 of them collateral from parallel Bash calls, and 31 of 34 reissues passed (verified: transcript scan in `.devcycle/diagnosis.md`). The rule works when followed, but only the executing-waves playbook and the on-device driver pointed at it, so ordinary sessions never met it. A notice gated on a detected rewriter reaches those sessions, including ones outside a cycle, and costs a user without RTK nothing; always-on command text would charge every user for a rule only some need, and the command files were being edited by another cycle. Detection is bounded to the files `scripts/claude-settings.mjs` reads, so a rewriter registered in another plugin, in managed settings or through `--settings` is not seen. Two refusal kinds coexist in the same versions: a direct refusal on the rewritten call quotes the hook's input and says "issue the Bash call once more with exactly that input", and a collateral refusal on every other call in the response quotes nothing and says "Issue the Bash call again in a response of its own, exactly as this conversation records it" (verified: a scan of the session transcripts, `docs/platform-notes.md` § (q)). So the rule says to reissue as the refusal directs where it read "verbatim", and whether a verbatim reissue is rewritten again is unproven (3 of the 34 reissues were refused again, cause not separated; verified: `.devcycle/diagnosis.md` § 1). For #276, `archive` can run a command (`--exec`) or overwrite tracked files through `| tar -x`, `clone` widens the guard's surface for little gain, and `checkout --` wipes another implementer's edits, so none is allowed.

**Supersedes:** nothing reversed. It changes the reissue wording of `references/delegation.md` § One Bash call per response, which read "verbatim".

**Bounds:** the guard header's stated bounds name a substitution's output run as code by something the guard does not judge as a git (through a pipe, a stored variable or an unlisted launcher), found in the branch review of #620. They are accepted under the cooperative-dispatch model, the same reason `git show HEAD:x.sh | sh` is.

**Budgets:** the wording and the reviewer line grow the closures that load `references/delegation.md`, `playbooks/executing-waves.md` and the reviewer agents.

```text
budget: context-budget.json playbooks/executing-waves.md 136496
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 93302
budget: context-budget.json playbooks/triaging-issues.md 27241
budget: context-budget.json references/delegation.md 13934
budget: surface-budget.json surfaceTotal 8488
budget: surface-budget.json allHopsBytes:playbooks/reviewing-the-branch.md 164548
```

## 2026-12-13 — The drive band's header carries the run's advisor total, dropped first when narrow (#578)

**Decision:** the header line ends with `advisor <alias> <n>× <cost>`, its cost rendered by `scripts/advisor-cost-text.mjs` (`≥ $X` when partly measured, `cost unknown` when unmeasured). On a narrow terminal the segment is dropped whole before the elapsed time is cut.

**Why:** the figure is the run's, the header is the run's line and is never folded away, and an advisor cost is a cost decision that a cut-off figure would misstate.

**Supersedes:** nothing reversed. It extends the 2026-11-25 narrow-fit decision (`The drive band shows each tier's model, effort and context`), which orders only a task row's drops.

**Budgets:** the drive docs' wording for the run's advisor total and for the unmeasured-cost field grows the closures that load `references/drive.md` and `references/ledger.md`, the planning closure among them.

```text
budget: context-budget.json commands/continue.md 93606
budget: context-budget.json playbooks/executing-waves.md 136482
budget: surface-budget.json surfaceTotal 8480
budget: surface-budget.json allHopsBytes:playbooks/planning-waves.md 151626
```

## 2026-12-12 — /devcycle:review gains an assessment mode (#595)

**Decision:** `/devcycle:review` takes a `mode:assess` token, and a plain whole-repo review asks `review or assess?`. An assessment run judges whether each part of a repository has earned its place, and how well it works. Both verdicts sit on a tree that follows the repository's own containment, from the whole repository down, opened only where a part could be judged differently from the one holding it. Its rules live in `references/assessment.md`, which only `commands/review.md` reads. The all-hops closures of `playbooks/reviewing-the-branch.md` and `playbooks/planning-waves.md` get byte ceilings in `surface-budget.json`, which `tests/unit/review-assessment.test.mjs` measures.

**Why:** A review ranks defects and cannot say what a repository should remove. Keeping the rules in one reference that only the command reads leaves what the branch-review stage and planning load unchanged.

**Supersedes:** nothing reversed.

**Budgets:**

```text
budget: context-budget.json commands/review.md 38757
budget: surface-budget.json surfaceTotal 8478
budget: surface-budget.json allHopsBytes:playbooks/reviewing-the-branch.md 164523
budget: surface-budget.json allHopsBytes:playbooks/planning-waves.md 151208
```

## 2026-12-12 — CI is one gated workflow that validates each tree once (#576)

**Decision:**

- **Jobs:** `validate.yml` holds every CI job: `changes`, `validate`, `windows` (four shards), `versions`, `plugin-load`, `pr-title`, `pr-issue-reference`, `commit-convention` and `ci-passed`.
- **Gate:** `CI passed` needs all the others and runs `if: always()`. `scripts/ci-gate.mjs` lets only `windows` and the three PR-only jobs skip, and fails a `windows` skip that `changes` did not allow.
- **Tiers:** `scripts/ci-changes.mjs` picks `full` (every test) for the weekly run, a manual run, a PR into `main`, a push to `main` and a `chore(release): prepare v…` head commit, and `pr` (no slow tier) otherwise. A `pr` change that is only Markdown outside `tests/` skips Windows: a PR is diffed against its base, and a push to `dev` against its newest first-parent ancestor whose tree already passed Windows, because `cancel-in-progress` cancels the previous push's run. With no such ancestor, Windows runs.
- **Tree reuse:** Windows is skipped when every shard of one tier, at or above the needed one, already passed on the identical tree. The key is the tree the run checked out, written into each shard's job name, and is `no-reuse` when the executed `validate.yml` differs from that tree's. Only a same-repository run's first attempt counts, and only for 14 days, which bounds runner-image drift. The Linux gates always run.
- **Weekly backstop:** a scheduled run every Monday tests `dev` at tier `full`.
- **Release:** a prep PR into `dev` carries the CHANGELOG prose and the bump; merging it makes `release-pr.yml` open the release PR; `Release` re-runs the Linux gates and reuses Windows by tree; `Back-merge` opens a PR that merges itself after one approval click. The `Prepare release` workflow is retired.

**Why:** [What CI must contain, and how it is run](#2026-12-12--what-ci-must-contain-and-how-it-is-run-576) sets the criteria. The Windows speed levers were then measured, as the slowest shard's wall time in seconds over two runs:

| Lever | Run 1 / run 2 | Outcome |
| --- | --- | --- |
| 2 shards | 911 / 889 | dropped |
| 3 shards, test files unsplit | 523 / 470 | replaced by the split |
| 4 shards, test files unsplit | 498 / 809 | dropped |
| Dev Drive, 3 shards | 631 / 661, against 523 / 470 | dropped |
| `--test-concurrency=4`, 3 shards (default 3 on 4 vCPU) | 672 / 664, against 523 / 470 | dropped |
| 4 shards with `drive-execution.test.mjs` and `wave-setup.test.mjs` each split | 442 / 339 | kept |

With the split, the whole run took 506 / 396 s, against 592 / 528 s before it. Two runs are not the ten-run median that C-3 holds to 517 s; that measurement is still to come on #576. A shard times out after 12 minutes: 442 s plus half, rounded up. CI also runs `scripts/xref-check.mjs --strict`, so a broken cross-reference fails the build instead of only being reported.

**Repository settings** (the user applies these by hand, in this order: the `dev` ruleset only once this change is on `dev`):

1. `main` ruleset: add `CI passed` to the required checks. Drop `validate` and `pr-title` after one green release.
2. A new `dev` ruleset: pull request required, `CI passed` required, squash and merge commits allowed (the back-merge needs a merge commit), no bypass actors.
3. Switch "Allow auto-merge" on.

**Supersedes:** [A release closes the issues its PRs name](#2026-11-01--a-release-closes-the-issues-its-prs-name), only in who writes the closing keywords: `release-pr.yml` does, not `Prepare release`. Also the release runbook's close-and-reopen step.

## 2026-12-12 — Each Windows driver test is kept, moved to a slow tier, replaced or deleted by a recorded rule (#576)

**Decision:** Each driver test gets one outcome from what only Windows can break in it: `keep` where it drives a real spawn, lock, signal or path form, `slow tier` where nothing Windows-specific can break, and `delete` or `replace` only with a named test that pins the same logic. Across 358 rows: 257 `keep`, 101 `slow tier`, 0 `replace`, 0 `delete`. Per behaviour cluster, as `keep` / `slow tier`: lock 55 / 7, row 19 / 7, stop reasons 53 / 13, detach 6 / 0, dispatch 22 / 9, signal 21 / 7, session 41 / 12, report 40 / 46; replay has no rows. The full rules and every row are in [2026-12-windows-driver-tests.md](2026-12-windows-driver-tests.md).

**Why:** The record keeps every test that exercises a Windows-only path. The `slow tier` rows cost almost no Windows time, so these outcomes alone do not shorten the Windows run. An earlier estimate, matching tests to the driver by file name or test name, gave about 833 s of the 2,413 s Windows per-test total. The record selects tests by behaviour instead, so its `keep` rows, about 910 s, are a different selection and not a subset of that 833 s.

**Supersedes:** nothing reversed.

## 2026-12-12 — What CI must contain, and how it is run (#576)

**Decision:** CI is held to the criteria below, each backed by a source from **Sources** or marked as judgment.

Structure:

- S-1 Every change is validated before it can merge; each branch that takes merges requires at least one status check — S10.
- S-2 One required check, `CI passed`, is an aggregate job that needs every job and runs `if: always()`; a `skipped` counts as a pass only for a job allowed to skip — S1, S2.
- S-3 Path gating happens at job level, never with `on: paths:` on a required workflow — S1.
- S-4 A tree is validated once per tier: a later trigger on an identical tree, run by the same workflow file, reuses an attempt-1 green Windows result no older than 14 days; the Linux gates always re-run before a tag — judgment, S5 for the mechanism.
- S-5 The slow Windows suite runs in parallel with the fast jobs and is sharded by file so no required job exceeds the target — judgment, S4.
- S-6 A weekly full Windows run on `dev` is the backstop for what path rules miss — judgment, S9.

Content:

- C-1 Every code change runs the full unit suite on Linux, and on Windows when a path outside the Markdown-only allowlist changed — S10.
- C-2 Never skipped: manifest, playbook and fence validation with its cross-reference section (`scripts/validate.mjs`), the redaction guard, the duplication check, `scripts/xref-check.mjs`, the temp-dir check, the full-history secret scan, the plugin-load and hooks-module matrix on the pinned Claude Code versions, and on pull requests the title, commit-subject and PR-body checks — judgment.
- C-3 Fast enough: the median Validate run on a typical code PR takes at most 517 s, half of the measured 1,034 s median — judgment (no `docs` or `paper` source gives a figure; S9 describes Google's 11-minute average and sets no target).
- C-4 Flakes are fixed or quarantined with an issue, never retried silently; a shard green only on a rerun does not count toward reuse — S9.
- C-5 Least privilege: `contents: read` by default, more only on the job that needs it; the tree lookup needs `actions: read` — S8, S10.
- C-6 Supply chain: actions pinned by SHA, downloaded tools pinned by version and digest, Dependabot on actions, no `pull_request_target` or `workflow_run` running PR code — S8, S10.
- C-7 Secrets: CI needs none; the secret scan covers full history — judgment.

**Sources** (all read 2026-12-12):

- S1 [GitHub Docs, troubleshooting required status checks](https://docs.github.com/en/enterprise-cloud@latest/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks), docs — Enterprise Cloud copy, assumed identical to github.com.
- S2 [re-actors/alls-green](https://github.com/re-actors/alls-green), repository — inspiration only.
- S3 [GitHub Docs, GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners), docs — public-repo specs only.
- S4 [Node.js test runner docs](https://nodejs.org/api/test.html), docs — partly read; CLI concurrency default unconfirmed.
- S5 [fkirc/skip-duplicate-actions](https://github.com/fkirc/skip-duplicate-actions), repository — mechanism only, not adopted.
- S6 [Microsoft Learn, Dev Drive](https://learn.microsoft.com/en-us/windows/dev-drive/), docs — written for desktops, not verified on runner images.
- S7 [samypr100/setup-dev-drive](https://github.com/samypr100/setup-dev-drive), repository — speed-up figure unbenchmarked.
- S8 [GitHub Docs, secure use of Actions](https://docs.github.com/en/actions/reference/security/secure-use), docs — silent on result reuse.
- S9 [Software Engineering at Google, ch. 23](https://abseil.io/resources/swe-book/html/ch23.html), blog — Google-scale monorepo, used alongside judgment.
- S10 [OpenSSF Scorecard checks](https://github.com/ossf/scorecard/blob/main/docs/checks.md), docs — the standard's own definitions.

**Why:** Measured on 2026-12-12, the Windows unit-test job took 879-1,307 s against 166-248 s for the Linux `validate` job (run 48889398316 and the 12 runs before it, one of which has no jobs). The median Validate run took 1,034 s, over the 13 successful runs before that one. One release, v0.41.0, ran the Windows suite four times, three of them on an identical tree. CI had grown one check at a time, with no standard to cut against. `main` required only `validate` and `pr-title`, and `dev` had no rules.

Open items, and how each is settled: a `workflow_call` job shows as `<caller job> / <job>` in the run view; whether a required check matches that name is checked on the first run. SLSA's position on reusing a result was not fetched. Whether Defender scans the runner is settled by the Dev Drive trial. A planning probe (PR #577, closed unmerged) showed that `workflow_dispatch` checks never satisfy a PR's required checks, which is why the release is reshaped.

**Supersedes:** nothing reversed; the overhaul's own entry (#576, later) records the structural changes this standard drove.

## 2026-12-11 — The obsolete and legacy test rules never call a live subject dead or deprecated (#484)

**Decision:** An `obsolete-test` needs every subject to be reported dead and none of them referenced by a tracked non-test source file outside its declaration, the same word-bounded search `legacy-test` already used; a spawned script is referenced when another tracked file that is not a test or a document (a CI or task-runner config, a Dockerfile, a script) names its path or file name, a default export when another module imports it. A Python class is deprecated only by its own body or constructor, never by another method's warning. A test that reaches a source module as a namespace import, a whole-module `require` or a dynamic `import()` has no resolved subjects and is never obsolete, legacy or redundant. A deprecation marker counts only on the comment, decorator or attribute run directly above the subject's declaration, or, in Python, inside its own body. `obsolete-test` is full only when a registry `symbolLevel` dead-code source applied and every one ran in full; the registry owns which sources count through `symbolLevel` and `needsSymbolLevelSource`. A candidate id always carries its kind. `references/hygiene-sweeps.md` § Test hygiene says so, which moves the two figures below.

**Why:** The spec's live-but-rare guard forbids calling a subject with a non-test reference dead or deprecated. The checker classes a function production code calls as test-only, a namespace import hid the live half of a test, a marker three lines up belonged to the neighbouring function, a repo with no dead-code tool got a vacuously full `obsolete-test`, and a test both hollow and obsolete lost one of its candidates to an id collision.

The hollow-test helper rule also reaches every shape a test can call a helper through (namespace, whole-module, default, inline and re-exported imports, aliases and packages, Python absolute imports, Go sibling files, Java and Rust static imports) and suspects any hollow reason, not only "no assertion", which moved the two figures below.

Only a tool that reports `test-only-code` is `symbolLevel` (knip): `tsc`, eslint and `dotnet-build` report unused locals and private members, and `vulture`, `staticcheck`, `deadcode` and `cargo-check` count a test's use as a use, so none of them sees an exported symbol only tests call and none may make `obsolete-test` full. The registry validator enforces it and the sweep docs say so, which moved the figures again.

**Supersedes:** nothing reversed.

**Budgets:**

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 101716
budget: surface-budget.json surfaceTotal 8279
```

## 2026-12-11 — The hollow-test rule treats an imported assertion helper as unrecognized (#484)

**Decision:** A test with no recognized assertion that calls a helper imported from a test-side module, or an imported function whose own body asserts, is a noisy `hollow-test` candidate noted "assertion helper not recognized", the same `suspected` mechanism a helper named like an assertion already used. Named imports from `node:assert` and a trailing `.expect(` chain count as assertions, and identical operands that call something are no longer a tautology. `references/hygiene-sweeps.md` § Test hygiene says so, which moves the two figures below.

**Why:** The spec's first anti-goal forbids a verified hollow test whose only fault is an assertion vocabulary the rules do not know. Imported helpers such as `runCase`, bare `strictEqual(...)` and a supertest chain slipped past the name pattern and ranked as verified.

**Supersedes:** nothing reversed.

**Budgets:**

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 99297
budget: surface-budget.json surfaceTotal 8255
```

## 2026-12-11 — The test-hygiene sweep (#484)

**Decision:** The hygiene-sweep registry gains a fourth sweep, `test-hygiene`, with the kinds `obsolete-test`, `legacy-test`, `hollow-test`, `redundant-test`, `disabled-test` and `mutation-blind-test`. Its scanner reads thirteen test frameworks' vocabulary from one table. `hygiene-sweep.mjs mutate` runs StrykerJS (Jest, Vitest, Mocha) and mutmut (pytest) in a scratch copy of the tracked files, on a third consent asked every pass and recorded as `consentMutation` on the `sweep-consent` row; `run` never runs a mutation-class tool. `run --extra-candidates <file>` takes dead-code candidates from a repo-specific source, which the maintain playbook feeds from `dead-export-check.mjs --json` in devcycle's own source.

**Why:** #484 asked for tests that no longer earn their place to be found the way dead code is. Mutation testing executes repo code against modified source, so it gets its own consent and never touches the working tree. Following the spec's raise-only-what-is-exceeded rule, only the `playbooks/maintaining-the-repo.md` closure, the one that holds `references/hygiene-sweeps.md`, and `surfaceTotal` moved.

**Supersedes:** nothing reversed; the dead-code, duplication and complexity sweeps are unchanged.

**Budgets:**

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 99092
budget: surface-budget.json surfaceTotal 8253
```

## 2026-12-11 — A prompt reaches a Windows .cmd or .bat shim on stdin (#562)

**Decision:** On Windows, when `claude` resolves to a `.cmd` or `.bat` shim, `claudeStructured` (`workflows/lib/agent-cli.js`) writes the prompt to the child's stdin instead of passing it as the last `claude -p` argument. `promptArgs` in `workflows/lib/platform.js` makes that choice, so the caller has no OS branch. A `.exe`, and every other operating system, keep the prompt as the last argument.

**Why:** a shim starts through `cmd.exe /d /s /c "<line>"`, and cmd.exe ends that line at its first newline and refuses one over 8191 characters before any quoting applies, so a multi-line sweep or review-panel prompt arrived cut to its first line, or the tool never started, with no error saying why. No escaping gets past either limit. `claude -p` with no positional prompt reads it from stdin, which cmd.exe hands to the shim's child untouched. A prompt file was rejected because `claude -p` has no prompt-file flag, and stdin on every platform because it would change `.exe` and non-Windows behaviour for a limit only shims have.

## 2026-12-10 — The always-on token cost is a per-PR warning against the base, not a budget (#463)

**Decision:** `scripts/always-on-cost.mjs` reads the plugin's always-on token cost from `claude --plugin-dir <dir> plugin details`, run with an empty `CLAUDE_CONFIG_DIR`, and `--diff <ref>` compares it with `<ref>`. The `plugin-load` job in `.github/workflows/validate.yml` runs it on the current version's leg of every pull request against `HEAD^1`, writes the figures to the job summary and emits one warning when the figure grew; it never fails. No fixture stores the figure, so no `budget:` line moves with it. `DESCRIPTION_BUDGET_TOTAL` stays: it guards devcycle's share of the skill listing all plugins share, a different limit. The floor-raise rule and the `--strict` bump policy settled with it live in `CONTRIBUTING.md`, in the paragraph on `.github/claude-code/package.json`.

**Why:** #463 asked for a stored budget and a check that fails on a regression. The maintainer chose a warning against each PR's own base instead: a hard-coded limit needs a decisions entry for every intended growth, and the figure comes from an undocumented estimator with no machine-readable output. Measured 2026-12-10: a signed-in, online CLI reports ~1,367 tok for this plugin and an unauthenticated one ~991 tok (Claude Code 2.1.341; ~991 on 2.1.287 and 2.1.336 too), so every measurement runs unauthenticated and counts the same way on a developer's machine and on CI.

**Supersedes:** #463's definition of done ("a CI-run check fails on an always-on cost regression"); nothing in this log.

## 2026-12-09 — One platform layer (#419)

**Decision:** `workflows/lib/platform.js`, a CommonJS module beside `agent-cli.js`, owns every operating-system difference: command resolution and spawn specs, Git for Windows' `sh`/`ps`/`kill`, process start times, machine identity, process listing, process-tree signals and liveness, `projectSlug` and `repoPath`. Each function takes an injectable `{ platform, env }`. Git for Windows is a Windows prerequisite; a missing tool fails naming it. A tree started through the layer's `sh` is signalled as its MSYS process group (`kill -- -<pgid>`), a native child (the driver's session) keeps `taskkill /T /F`. On Windows the layer's `sh` runs its script with `exit $?` appended, so bash never execs its last command and moves the group's MSYS row to another Windows pid (measured). While Node's test runner runs, the layer refuses to start `claude`, `gh` or `codex` unless the resolved file is a fake `makeFakeBin` made. `tests/unit/platform-ownership.test.mjs` pins the layer as the only owner. The Windows CI job runs the whole unit suite; `claude plugin test .` stays on Linux.

**Why:** #417 made the driver work on Windows and stopped there: `/devcycle:stop` left an on-device app running and exited 0, the leftover sensor never found anything, and on a developer machine the suite started the real, signed-in `claude`, because Node skips a `.cmd` fake on PATH. A leaderless MSYS group is never signalled because MSYS can reuse its pgid: msys2-runtime 3.6.5's `create_cygwin_pid` (`winsup/cygwin/pinfo.cc`) hands out any pid no live process holds, wrapping at 4194304, and consults no group membership. So the on-device stop refuses and prints `kill -- -<pgid>` instead. Job Objects were rejected (no addon-free route from Node), and so was a native listing binary (it lacks command lines and start times on Windows).

**Supersedes:** the 2026-11-07 #417 entry's `process.platform === "win32"` selection in each file, and its "the rest of the suite on Windows is #419".

**Budgets:**

```text
budget: context-budget.json playbooks/verifying-on-device.md 69307
```

## 2026-12-09 — the advisor's cap, its start and stop questions and the run-record fields are documented (#557, #558, #520)

**Decision:** `references/drive.md` owns the advisor's cap: the start path's **Allow up to N** question, the `advisor-cap` stop and its three answers (**Allow N more**, **Allow without a cap**, **Continue without the advisor**), and the `advisor=<alias>[:<n>]` row grammar. `references/ledger.md` § The run record names the `drive` row's `advisorCalls`, `advisorCostUsd` and `advisorCountUnknown` and the `advisor-cap` event, and `references/platform-sources.md` § Facts gains the advisor's observed transcript shape and the `rate-limit-event` row. `docs/playbooks/executing-waves/unattended.md` describes the consultation lines, the usage-credits continuation and `--status`'s `advisor` field. `advisor-cap` is the driver's own stop reason: it never joins a session's `STOP_REASONS`. Ceilings move to the measured sizes of the three entry points whose cited references grew.

**Why:** the start question, the stop's answers and the run-record fields each change what a resuming session must ask or read, and the one step that handles a stopped run is in `references/drive.md`, which `commands/continue.md` and `commands/cycle.md` cite, as `playbooks/executing-waves.md` cites the unattended playbook.

**Supersedes:** nothing reversed; the advisor's single **Allow** answer remains and the cap is an addition to it.

**Budgets:**

```text
budget: context-budget.json commands/continue.md 93247
budget: context-budget.json commands/cycle.md 115071
budget: context-budget.json playbooks/executing-waves.md 136390
```

## 2026-12-09 — the green-gate hold, its three answers and the gate event are documented (#543)

**Decision:** `references/ledger.md` § Task scripts owns the `gate` event: a red proof is rerun once, a red the parent commit shares is held for the user with the accept kept, and `--narrow-test-cmd` and `--book-held` are the two answers besides fixing the environment. `references/resume.md`, `references/commit-convention.md` and `playbooks/executing-waves.md` step 6 point at it. Ceilings move to the measured sizes of the seven entry points whose cited references grew.

**Why:** the hold, the retry and the narrowing each write a ledger line a resuming session must read, and the user's three answers live in the one step that handles a red gate. Documenting them where the coordinator already reads costs bytes in every entry point that cites those files.

**Supersedes:** the 2026-12-05 #533 rule that a red gate the parent also fails is "environmental" and rejects no round, with its `, environmental: red on base` suffix and `environmental red` band label. A red the parent shares now writes a `gate` line `held (environmental: red on base, …)` and no verdict; the suffix on a rejection's outcome and the band label are gone, and `--book-held` turns a hold into the ordinary rejection.

**Budgets:**

```text
budget: context-budget.json commands/continue.md 91615
budget: context-budget.json commands/cycle.md 114725
budget: context-budget.json playbooks/executing-waves.md 136044
budget: context-budget.json playbooks/learning-from-sessions.md 68124
budget: context-budget.json playbooks/onboarding-a-repo.md 31909
budget: context-budget.json playbooks/receiving-review.md 133317
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 93298
```

## 2026-12-08 — brainstorm researches prior art after its own approaches, without asking (#550)

**Decision:** `references/brainstorm-research.md` is rewritten as the one owner. Research runs without asking when a `prior-art`, `outside-fact` or `user-request` signal matches; brainstorm says so in one line and the user can stop it. It runs only after brainstorm has written and logged its own approaches (`own-approaches`). One blind `devcycle:researcher` surveys how others solved the problem across docs, papers, repositories, forums and blogs, compares the approaches and recommends none; brainstorm revisits its own approaches with reasons and makes the recommendation. `devcycle:citation-checker` is removed, and the `research-offer` and `citation-check` events give way to one `research-verdict` event. No budget ceiling moves: every measured size stays inside check 15's tolerance below its ceiling, so validate reports none. Branch review round 1 sharpened the stop and order rules: a stop before the dispatch is a skip, a stop after the agent returned keeps its sources, and brainstorm writes its own approaches once its question batches have settled.

**Why:** the user's requirement that research adds to brainstorming and never substitutes for it. Retrieval before ideation narrows it: the design spec's sources S3 and S7 put ideas before retrieval, and S4 and S8 show retrieved or early material narrowing what LLMs generate. #551 was never released, so no run record holds the old event names.

**Supersedes:** the 2026-12-05 "brainstorm proposes source-backed research and asks first" entry's offer and citation check, and the 2026-12-06 entry's ordering of the spec-claims stamp after the citation check.

## 2026-12-06 — the spec-claims stamp follows the citation check (#526)

**Decision:** `commands/cycle.md`'s brainstorm step writes the spec-claims stamp after the reviewer's last pass and, when research ran, after the citation check's last edit to the spec. The ceilings below are the measured sizes; they replace the figures in the two 2026-12-05 #526 entries below, which disagree on `playbooks/executing-waves.md` and `surfaceTotal`, among others.

**Why:** the citation check edits the spec after the reviewer, so a stamp written before it made `scripts/spec-claims.mjs` return `stale-spec` and planning re-verified every claim instead of only what changed. The ordering sentence adds to `commands/cycle.md`'s context size.

**Budgets:**

```text
budget: context-budget.json commands/cycle.md 113229
budget: context-budget.json playbooks/executing-waves.md 133876
budget: context-budget.json playbooks/maintaining-the-repo.md 95964
budget: context-budget.json playbooks/receiving-review.md 132897
budget: context-budget.json playbooks/reviewing-code.md 108471
budget: context-budget.json playbooks/reviewing-the-branch.md 63885
budget: surface-budget.json surfaceTotal 8228
```

## 2026-12-05 — the brainstorm entry points at the research rule (#526)

**Decision:** `commands/cycle.md`'s brainstorm entry prints the suitability and offer section of `references/brainstorm-research.md`; `references/delegation.md`, `references/ledger.md` and `references/stage-log.md` point at that owner. Ceilings move to the measured sizes.

**Why:** the rule only runs if the stage that starts brainstorm reads it. A section read keeps the rule in one file, and the whole file is read only after a yes. The context ceiling of `commands/cycle.md` counts that conditional read in full, so it grows by more than the entry itself.

**Budgets:**

```text
budget: context-budget.json commands/continue.md 91240
budget: context-budget.json commands/cycle.md 113150
budget: context-budget.json playbooks/executing-waves.md 133876
budget: context-budget.json playbooks/learning-from-sessions.md 67857
budget: context-budget.json playbooks/maintaining-the-repo.md 95964
budget: context-budget.json playbooks/planning-waves.md 76875
budget: context-budget.json playbooks/receiving-review.md 132897
budget: context-budget.json playbooks/reviewing-code.md 108471
budget: context-budget.json playbooks/reviewing-the-branch.md 63885
budget: context-budget.json playbooks/scoping-the-request.md 39787
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 92607
budget: context-budget.json playbooks/triaging-issues.md 27217
budget: context-budget.json playbooks/verifying-on-device.md 69143
budget: context-budget.json references/delegation.md 13910
budget: surface-budget.json surfaceTotal 8228
```

## 2026-12-05 — brainstorm proposes source-backed research and asks first (#526)

**Decision:** `references/brainstorm-research.md` owns it. On a task whose design rests on outside facts, brainstorm proposes research before it lays out approaches and runs it only on a yes. `devcycle:researcher` gathers the sources and `devcycle:citation-checker` re-fetches every citation before the spec is approved.

**Why:** propose-and-ask is the trigger, so an unsuitable or declined task costs no dispatch and no fetch, and an accepted one has a cost the user saw. The agents use Claude's own web tools under the user's permission rules, instead of a wider host list for a fetch script that could not foresee a target repo's stack docs and would bypass those rules. Both agents read untrusted pages, so their tool list holds no shell, no file writes and only read-only documentation MCP servers.

**Budgets:**

```text
budget: context-budget.json playbooks/executing-waves.md 133541
budget: context-budget.json playbooks/maintaining-the-repo.md 95837
budget: context-budget.json playbooks/receiving-review.md 132770
budget: context-budget.json playbooks/reviewing-code.md 108344
budget: context-budget.json playbooks/reviewing-the-branch.md 63680
budget: context-budget.json playbooks/taking-the-fast-path.md 57102
budget: context-budget.json references/model-routing.md 10546
budget: surface-budget.json surfaceTotal 8222
```

## 2026-12-05 — the routing reference says when a task reviewer goes above the session (#533)

**Decision:** `references/model-routing.md` § Model tiers spells out what a current approval does to a task reviewer and to a set `taskReviewerModel`. The ceilings that grow to fit it, and those this branch had left above the measured size, are set to the measured figures; they replace the figures in the entries below.

**Why:** the shortened sentence did not say that a lift needs an approval, or that the reviewer never goes above the approved model.

**Budgets:**

```text
budget: context-budget.json commands/continue.md 91032
budget: context-budget.json commands/cycle.md 103636
budget: context-budget.json playbooks/executing-waves.md 133310
budget: context-budget.json playbooks/maintaining-the-repo.md 95606
budget: context-budget.json playbooks/receiving-review.md 132539
budget: context-budget.json playbooks/reviewing-code.md 108113
budget: context-budget.json playbooks/reviewing-the-branch.md 63449
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 92480
budget: context-budget.json playbooks/taking-the-fast-path.md 56871
budget: context-budget.json references/model-routing.md 10315
budget: surface-budget.json surfaceTotal 7985
```

## 2026-12-05 — the environmental-red rule reads `--cwd` and `--dir` and leaves rarer path forms as limits (#533)

*(Superseded 2026-12-09, above: a red the parent shares is held for the user, not an environmental rejection of no round; the path-reading rules below still decide it.)*

**Decision:** the rule in `references/ledger.md` § Task scripts also reads the directory a `--cwd` or `--dir` gives, and counts the directories above a **Files:** entry that was never written. It names as limits `pushd`, a `cd` opening a `bash -c` or `sh -c` script, a chained `cd`, a brace pattern and a Python dotted module name, and says which red gates reject no round. A missing file that neither the task's commit nor its **Files:** holds does not disqualify an environmental red.

**Why:** a task's own red gate read environmental, so its ladder did not climb. The rarer forms stay unread by user decision: each needs shell parsing for a case seldom written in a gate.

**Budgets:**

```text
budget: context-budget.json commands/cycle.md 103646
budget: context-budget.json playbooks/executing-waves.md 133145
budget: surface-budget.json surfaceTotal 7983
```

## 2026-12-05 — the ledger reference spells out the environmental red and its run-record rows (#533)

*(Superseded 2026-12-09, above: `references/ledger.md` § Task scripts now states the hold, not an environmental rejection; the `, environmental: red on base` suffix and the `environmental red` band label are retired.)*

**Decision:** `references/ledger.md` § Task scripts is the one statement of when a red green gate is environmental; `references/model-routing.md` points at it. Its `dispatch` and `agent-cost` run-record rows are written in full sentences, and two context ceilings move to fit them.

**Why:** the compressed rows could not be read without the code, and the short form of the rule did not say what the code does: only a missing path the task's commit or **Files:** holds disqualifies.

**Budgets:**

```text
budget: context-budget.json commands/continue.md 91040
budget: context-budget.json commands/cycle.md 103444
```

## 2026-12-04 — implementers climb a ladder on verified failures, and no pre-dispatch fact routes a task (#533, #521)

**Decision:** an implementer attempt runs on rung 1 plus its task's verified failures (`verifiedFailures` in `scripts/task-ledger.mjs`): the fast tier at the base effort, then the fast tier one effort level up (capped at `EFFORT_CAP`), then the session tier, skipping the effort rung where it cannot raise anything; a rejection in review round `ROUND_CAP` still ends the task in the `exhausted-unresolved` decision. A task reviewer starts on the fast tier and follows its implementer's class. The four pre-dispatch signals (more than five files, a declared dependency, unspecified steps, a prior rejection) and the reviewer's line and file limits are removed; a rule may route a task before dispatch only once it passes the bar of the 2026-12-04 reliability-bar entry, and the shipped set (`qualifiedRules` in `references/model-policy.json`) is empty. A driven run may consult an advisor after one start question, of the session model's family, or of the next family up when that model is on the fast tier (`advisorFamily` in `scripts/model-policy.mjs`). A change to the drive row's `model=` clears `advisor=` and `escalate=`, and an `escalate=` token is bound to the ceiling family it was answered under, departing from #521's "`escalate=` left as it was".

**Why:** `docs/audits/2026-12-04-model-routing-signals.md` found no evidence for any pre-dispatch signal: on the committed fixture the dependency signal has a risk ratio of 1.23 at a 46% flagged share and the more-than-five-files signal 1.53 at 31%, both failing the bar. Escalating after a verified failure and an advisor are what the cited research supports, and a kept token would grant a family two above a lowered ceiling.

**Budgets:** the ladder's prose replaced the signal prose; the figures that still moved:

```text
budget: context-budget.json commands/continue.md 90605
budget: context-budget.json commands/cycle.md 102221
budget: context-budget.json playbooks/maintaining-the-repo.md 95510
budget: context-budget.json playbooks/receiving-review.md 132455
budget: context-budget.json playbooks/reviewing-code.md 108017
budget: context-budget.json playbooks/reviewing-the-branch.md 63353
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 92492
budget: context-budget.json playbooks/taking-the-fast-path.md 56775
budget: context-budget.json references/model-routing.md 10219
```

## 2026-12-04 — the advisor and per-dispatch effort are stamped platform facts (#533)

**Decision:** `references/platform-sources.md` § Facts gains the rows `agent-effort-parameter`, `advisor-flag`, `advisor-availability` and `advisor-pairing`; the escalation ladder's effort step and the driven run's advisor cite them instead of restating Claude Code's behaviour. The driver no longer exports `CLAUDE_CODE_EFFORT_LEVEL` to a driven session and removes an inherited one, so `--effort` alone sets the session's level; this supersedes that part of the 2026-10-25 driven-run economy entry and of platform note § (s).

**Why:** both were settled by probes on Claude Code 2.1.287, 2.1.332 and 2.1.336 during #533's planning: a per-dispatch effort reached a subagent only while `CLAUDE_CODE_EFFORT_LEVEL` was unset, on 2.1.332 and 2.1.336 and not on 2.1.287, and `--advisor` works on every pinned version though `--help` omits it.

**Budgets:** the four rows grow the runtime surface:

```text
budget: surface-budget.json surfaceTotal 7982
```

## 2026-12-04 — routing rules must pass a reliability bar frozen before any rule is fitted (#533)

**Decision:** a pre-dispatch fact may move a task off the escalation ladder's first rung, or list it for approval above the session's model, only as a rule in `references/model-policy.json`'s `qualifiedRules` that cites an evaluation passing this bar. The measure and the threshold are fixed here, before any rule is evaluated:

- **Measure:** the F2 rate of flagged minus unflagged fast-tier tasks (F2: round-1 blocking findings, or a conformance fail, green-gate red included), Mantel-Haenszel stratified within cycle (primary) and by repo × month (secondary), with 95% intervals from a cycle bootstrap (2000 resamples, seed 533); F1 (round-1 blocking findings) and F3 (F2, or a blocked or rejected dispatch, more than one round, or never committed) alongside; compared with random escalation at the same flagged share.
- **Effect clauses:** a Mantel-Haenszel risk ratio of at least 2 whose interval's lower bound is above 1.5, with at most 20% of fast-tier tasks flagged.
- **Sample clause (held-out only):** at least 200 flagged and 200 unflagged fast-tier tasks from cycles started after the rule was committed, with at least 30 flagged failures.
- **A start rule** (rung 3 from the first attempt) must meet the effect clauses and the sample clause.
- **An above-session rule** must also show, from a randomised comparison, that the stronger class removes more failure than its price premium divided by the retry cost. Randomised assignment is a non-goal of #533, so no rule can meet this clause today and the above-session list stays empty until a later decision provides that evidence.
- **The empty rule set** is judged by its own clause, not by the bar: it flags nothing, so its only claim is that no pre-dispatch fact moves a task off rung 1 or above the session.

The labelled data is `tests/fixtures/routing-tasks.csv`: 1463 first-round implementer tasks from devcycle's history, anonymised to ordinals. Every row was looked at during the audit, so it is fit-only: it can show that a rule fails the effect clauses, never that it meets the sample clause. The held-out judgement needs cycles started after this entry; #533 does not wait for it.

**Why:** the audit (`docs/audits/2026-12-04-model-routing-signals.md`) found no source or measurement behind the more-than-5-files, any-dependency and 400-line thresholds, and on 1463 labelled tasks neither main signal predicted that a stronger class helps. A rule chosen after looking at the data would pass any bar set afterwards, so the bar is set first.

## 2026-12-04 — the plugin ships no bin/ folder: plugin scripts are named by their own root (#280)

**Decision:** `bin/devcycle-root` and the `"$(devcycle-root)/…"` spelling are gone. Agent definitions
name scripts as `"${CLAUDE_PLUGIN_ROOT}/scripts/…"`, which Claude Code substitutes into agent content.
A dispatch brief is a file nothing substitutes into, so its author writes
`"{{devcycle-root}}/scripts/…"` and `scripts/task-dispatch.mjs` replaces the placeholder with the root
of the plugin it runs from when it saves the brief; the literal `${CLAUDE_PLUGIN_ROOT}` is left alone,
since briefs carry pinned code that quotes it. A script that hands a subagent a command writes its own
absolute root. Every such path stays quoted, so a root containing a space is one word.

**Why:** from Claude Code 2.1.336 `claude plugin validate --strict` fails a plugin with files in
`bin/`: "claude.ai refuses a plugin with files in its bin/ folder". The shim was the only file there.

**Supersedes:** the shim convention of #280, including its mentions in earlier entries.

## 2026-12-03 — cost-based reset replaces the fixed 15/20 bands where cost is known (#531, #487)

**Decision:** A session or subagent resets when the extra cache-read cost it has carried past the
depth a fresh replacement would restart at reaches the cost of a reset, and never continues past a
ceiling of 35% of its context window. One owner, `scripts/reset-rule.mjs`, answers for sessions and
subagents alike; the reset cost and restart depth are measured per repository and stage from run
records (`scripts/reset-figures.mjs`), with the depth audit's figures as a labelled fallback until
five rows exist. When a price, window or reset cost is unknown the answer falls back to the 15/20
bands `scripts/depth-bands.mjs` keeps, and says so. Boundaries whose clear exists for context economy
follow the rule; bias-control and `Fresh session` clears and driven wave → wave stay fixed. The stage
counters keep one consequence, delegate the remaining work, and no longer force a stop. A subagent
that resets writes a continuation file and is re-dispatched with it, outside the retry caps and inside
a reset cap of two per task per round. Every session records the rule that ended it.
A continued subagent keeps its restart depth and carried cost, and only its first turn can record a
start-up cost. Writing the continuation file, the report or the findings file it owes is not its first
edit (user decision, beyond the spec's literal "first Edit or Write"). A task reviewer is told to hand
over through a `Verdict: reset` findings file.

**Why:** #531. Summing each request's carried cost past the restart depth and resetting when the sum
reaches the reset cost is the greedy online TCP-acknowledgment rule: 2-competitive with no forecast,
and on the cost optimum under steady growth (`docs/audits/2026-12-03-context-reset-research.md` § 1).
The depth audit (`docs/audits/2026-12-02-context-depth-bands.md`) found no fixed pair it could
adopt over 15/20: every raise it tested was INSUFFICIENT, the coordinator's best saving, 12.13%
[6.37, 17.40], fell to 0.00% under least favourable assumptions, and the growth headroom it measured
was H = .10 for the coordinator and .16 for subagents. So 15/20 survive as the fallback bands, and
the cost rule replaces them only where its inputs are known.

**Accepted risk and known gaps:** a ceiling at .35 sits about 17k tokens below auto-compaction on a
1M window (`references/platform-sources.md` § Facts), so a stage that grows more than that between two
checks is auto-compacted mid-stage; the `session-end` rows' `compacted` field is how it will show.
The reset cost undercounts: re-work after a resumed session's first work call is in neither of its
measured parts, and the interruption a person-facing clear costs is not priced. Worktrees pool into
one repository's figures through `scripts/git-identity.mjs`'s `gitToplevel` (#104); rows written
before #104, or with `--repo`, stay unpooled. A reset re-dispatch takes the next retry index only to
keep its ledger key and dispatch record unique; its `dispatched` outcome opens with `reset`, so no
retry, death or intake cap counts it.

**Not changed:** `scripts/doctor-planning.mjs` keeps its own 15% bar on the planning coordinator's
depth, and `scripts/plan-strategy.mjs` its `inputCapTokens` of 150000: the depth audit's S7 and S11,
separate findings that this decision leaves open.

**Supersedes:** the 2026-07-31 entry's "every boundary defaults to a reset" and its three-condition
test for continuing instead; the 2026-08-01 entry's 15%/20% as the binding thresholds, which are now
the fallback; the stage counters' forced stop at the next boundary; and the 15%/20% band non-goal of
`docs/audits/2026-10-08-execution-drive-cycle-request.md` § 1, as #487's acceptance requires. The
2026-10-13 entry's choice of run style at execution start still holds when the planning session goes
on without a clear: it takes `/devcycle:continue`'s execution resume itself, and the user's answer
there or the `executionMode` knob stays the only opt-in.

**Budgets:** the reset rule's prose moves the closures that load `references/delegation.md`,
`references/evidence.md`, `references/handoff.md`, `references/ledger.md`,
`references/platform-sources.md` and `references/resume.md`, and the planning handoff's route into
execution and the reset re-dispatch grow `playbooks/planning-waves.md`,
`playbooks/executing-waves.md` and the runtime surface, which the two task agents' own reset
hand-over also grows:

```text
budget: surface-budget.json surfaceTotal 7978
budget: context-budget.json commands/continue.md 88377
budget: context-budget.json commands/cycle.md 101242
budget: context-budget.json playbooks/executing-waves.md 133010
budget: context-budget.json playbooks/finishing-the-cycle.md 55420
budget: context-budget.json playbooks/planning-waves.md 76595
budget: context-budget.json playbooks/receiving-review.md 134583
budget: context-budget.json playbooks/reviewing-the-branch.md 65508
budget: context-budget.json playbooks/scoping-the-request.md 39455
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 105009
budget: context-budget.json playbooks/taking-the-fast-path.md 58930
budget: context-budget.json playbooks/verifying-on-device.md 68938
budget: context-budget.json playbooks/writing-the-findings-document.md 70670
budget: context-budget.json references/handoff.md 12630
budget: context-budget.json playbooks/learning-from-sessions.md 67745
budget: context-budget.json playbooks/maintaining-the-repo.md 97665
budget: context-budget.json playbooks/profiling-sessions.md 45272
budget: context-budget.json playbooks/reviewing-code.md 110187
budget: context-budget.json playbooks/triaging-issues.md 27105
budget: context-budget.json references/delegation.md 13798
budget: context-budget.json references/evidence.md 14950
```

## 2026-12-03 — The run-record table says how agent depth is classed (#487)

**Decision:** The `agent-depth` and `agent-trace` rows of `references/ledger.md`'s run-record table
state the window their depth is classed against, the `unknown` class, the `window` and `windowSource`
fields and when `peakBand` is null.

**Why:** the data changed with the window-relative classes (2026-12-02) and the table's owner said
nothing about it.

**Supersedes:** nothing.

**Budgets:** the two longer rows grow the closures that load that reference:

```text
budget: context-budget.json commands/continue.md 84454
budget: context-budget.json commands/cycle.md 96040
budget: context-budget.json playbooks/executing-waves.md 126825
```

## 2026-12-02 — agent-depth classes are fractions of the subagent's window (#487)

**Decision:** The dispatch sensor classes an `agent-depth` row with `budgetBand` against the subagent's
context window — the one Claude Code reported for it, which the hooks module records in
`.devcycle/agent-windows/<run>.jsonl`, else the pricing table's, else `unknown` — through the same
`resolveWindow` the hooks module's limiter uses. A row records the `window` and `windowSource` it was
classed against; an `unknown` row writes no `depth-breach` event, and doctor counts it apart.

**Why:** Audit finding S3 (`docs/audits/2026-12-02-context-depth-bands.md`): the sensor's own fixed
token limits disagreed with the limiter on every window but 1M, and were a second set of band numbers
that a change to `OVER_BUDGET` / `HARD_STOP` would not move.

**Supersedes:** the sensor's fixed `DEPTH_WARN` (150,000) and `DEPTH_BREACH` (200,000) tokens with a
strict `>`. Rows written before this release carry no `window` field and were classed that way: the
same classes on a 1M window but for the boundary token, and far too lenient on a 200k one. Doctor
prints no boundary note for them; this entry is the record.

## 2026-12-02 — Only chosen options are listed under explicit: (#461)

**Decision:** Claude Code 2.1.334 renders an unset option as its declared default
(`docs/platform-notes.md` § (a)), so the resolver's `explicit:` line lists a value equal to the
knob's fallback only when the user settings file stores the same value. A default stored only in
project or local settings therefore reads as unchosen. Resolved values do not change.

**Why:** `explicit:` named options nobody had configured. Removing the manifest defaults and
comparing the rendered value with the default alone were both rejected.

**Supersedes:** nothing.

**Budgets:** the shorter resolution order, channel and roster wording in `references/config.md`
shrinks the runtime surface, that reference and the closures that load the changed text:

```text
budget: surface-budget.json surfaceTotal 7910
budget: context-budget.json commands/continue.md 83901
budget: context-budget.json commands/cycle.md 95487
budget: context-budget.json commands/learn.md 17834
budget: context-budget.json commands/maintain.md 19071
budget: context-budget.json commands/onboard.md 18122
budget: context-budget.json commands/reconcile.md 25559
budget: context-budget.json commands/review.md 26183
budget: context-budget.json commands/verify.md 25287
budget: context-budget.json playbooks/executing-waves.md 126272
budget: context-budget.json playbooks/finishing-the-cycle.md 54703
budget: context-budget.json playbooks/learning-from-sessions.md 66908
budget: context-budget.json playbooks/maintaining-the-repo.md 96240
budget: context-budget.json playbooks/onboarding-a-repo.md 31665
budget: context-budget.json playbooks/planning-waves.md 75136
budget: context-budget.json playbooks/receiving-review.md 132392
budget: context-budget.json playbooks/reviewing-code.md 109071
budget: context-budget.json playbooks/reviewing-the-branch.md 64669
budget: context-budget.json playbooks/verifying-on-device.md 68221
budget: context-budget.json references/config.md 15192
```

## 2026-12-02 — Volatile Claude Code facts have one stamped owner (#461)

**Decision:** facts backed by the docs or a tool schema are rows of `references/platform-sources.md`
§ Facts, each with its fallback, source and stamp. Facts backed by a probe stay in
`docs/platform-notes.md`, each lettered section stamped on its first line. Code-side facts are
stamped in `scripts/pricing.mjs`, `scripts/depth-probe.mjs` and `scripts/claude-settings.mjs`, or
point at their owner. A code constant that carries a row's figure is devcycle's own value: its
comment names the row and a test holds that the row states it.

**Why:** PC4 of #457. PC1 found the facts right but unstamped and repeated, so a platform change
would go unnoticed.

**Supersedes:** nothing.

**Budgets:** pointing `references/model-routing.md` at the rows and moving the escape hatch's bounds
to `scripts/model-pool.mjs` shrinks that reference and every closure that loads it:

```text
budget: context-budget.json playbooks/executing-waves.md 126395
budget: context-budget.json playbooks/maintaining-the-repo.md 96358
budget: context-budget.json playbooks/receiving-review.md 132512
budget: context-budget.json playbooks/reviewing-code.md 109198
budget: context-budget.json playbooks/reviewing-the-branch.md 64810
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 102809
budget: context-budget.json playbooks/taking-the-fast-path.md 57503
budget: context-budget.json references/model-routing.md 12387
```

## 2026-12-01 — One reference owns where live Claude Code facts come from (#460)

**Decision:** `references/platform-sources.json` lists every source devcycle may read a volatile
Claude Code fact from — each with an id, a kind, an https URL, its fallback and a byte cap — and the
host allow-list `code.claude.com`, `platform.claude.com`. `scripts/platform-sources.mjs` owns the
list's shape and the allow-list test, and `scripts/validate.mjs` check 36 holds the list to it. A
host off the list is refused on the first URL and on every redirect hop, because `docs.claude.com`
and `docs.anthropic.com` now redirect to `code.claude.com`.

The Claude Code docs MCP server stays user-installed, never bundled in `.claude-plugin/plugin.json`:
its two tools' schemas are 4,190 bytes (about 1.1k tokens if loaded up front) plus 690 bytes of
server instructions, which `claude plugin details` does not count, and bundling would charge every
user that and open an unauthenticated connection at each session start. The verified stamp's prose
is owned by `references/platform-sources.md` and its grammar by `scripts/assumption-register.mjs`.
The weekly digest is optional behind a two-ISO-week freshness test: on 2026-12-01 its newest week
was 37.

**Why:** PC3 of #457 turns a volatile fact into a pointer, a fallback and a verified stamp, which
needs one owner for where the pointer may lead. `www.anthropic.com` stays off the list: the
assumption register cites its posts as context, not as a source of a volatile fact.

**Supersedes:** nothing.

**Budgets:** the reference and the two rows indexing it and its list move the runtime surface, the
measured value:

```text
budget: surface-budget.json surfaceTotal 7911
```

## 2026-12-01 — An assumption register records what each mechanism assumes a model or Claude Code cannot do (#459)

**Decision:** `docs/platform-assumptions/README.md` holds one `### A-<n> — <title>` block per
mechanism, each with eight plain `- Field: value` lines read with the existing `field()`, plus a
watch-list table of first-party features that might replace a mechanism. `scripts/validate.mjs`
check 35 holds each entry's shape: an https:// Doc URL, a well-formed stamp and a Retest trigger,
every field present, and on every watch-list row a URL, stamp, disposition and existing entry ids.
It never judges whether a stamp is true; that is the maintainer's reading. The stamp format's owner
is deferred to PC3 (#460). No playbook, command or reference cites the register, so no closure
moved and this entry carries no `budget:` line.

**Why:** every mechanism encodes something a model or Claude Code could not do alone when it was
built, and a release can retire it; without a list of those assumptions each release forces a fresh
audit to find out what to re-test. Seeding the register already found one premise wrong: the
built-in `code-review` skill is not user-invocation-only.

**Supersedes:** the 2026-07-26 entry's premise that `code-review` is user-invocation-only (its
decision, a fold-in only, stands). The playbook line and the two docs that restated the premise
were corrected in this change; whether to plan a review around the skill is left to PC4.

## 2026-11-29 — An approved task may escalate above an unattended run's ceiling (#516)

**Decision:** before an unattended run starts, one question asks which of the plan's large tasks
may escalate one model family above the session's; the answer is the `drive:` row's `escalate=`
token, tied to the plan's hash. A listed task's escalated dispatches run on that family; its
other dispatches, every other task and the fast tier stay under the ceiling, and `model=` stays the
session's own model. `references/model-tiers.json` ranks `fable` above `opus`, so an Opus session's
approved escalation lands on Fable and a Fable session's coordinator now runs on the fast tier.

**Why:** switching the whole session to a stronger model to let a few tasks use it clears the
prompt cache and puts that model on a coordinator that only watches, and hand-writing `model=`
forges the ceiling. The approval is read where the ceiling is (`ceilingFrom`) and is one more
input to `resolveRole` (approach A); a flag that skips the clamp (B) never reaches the default
`auto` knobs, where an escalation resolves to the session tier, which is the ceiling. The capped
list rides on `drive-watch.mjs`'s report rather than `classifyDrive`, whose result is embedded
whole elsewhere and never reads the ledger.

**Supersedes:** nothing; it narrows the ceiling of 2026-11-26 — One model-selection policy owns
every role's model, for allowed tasks in a driven run only.

**Budgets:** the runtime surface and the closures that hold the escalation question grew:

```text
budget: surface-budget.json surfaceTotal 7857
budget: context-budget.json commands/continue.md 83980
budget: context-budget.json playbooks/executing-waves.md 127949
budget: context-budget.json playbooks/maintaining-the-repo.md 97912
budget: context-budget.json playbooks/receiving-review.md 134066
budget: context-budget.json playbooks/reviewing-code.md 110752
budget: context-budget.json playbooks/reviewing-the-branch.md 66366
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 104363
budget: context-budget.json playbooks/taking-the-fast-path.md 59057
budget: context-budget.json references/model-routing.md 13941
```

## 2026-11-29 — repo-local skills are a second, tracked class beside skills/

**Decision:** this repo tracks one skill of its own, `.claude/skills/release/`, which is a maintainer runbook for
this repository, is not part of the plugin's `skills/` payload, is held to `scripts/validate.mjs` check 34 and the
new `repoSkillMax` line ceiling, and is re-included in `.gitignore` one id at a time.

**Why:** the release flow was re-derived each time and one closing-list step failed silently in v0.36.0, so the
runbook is tracked and gated so it cannot rot unnoticed, while check 7's one-playbook shape does not fit a
self-contained runbook.

**Supersedes:** nothing.

**Budgets:** the new ceiling is the committed skill's measured line count:

```text
budget: surface-budget.json repoSkillMax 70
```

## 2026-11-29 — the triage playbook creates its scratch directory and resolves the previous report before carry (#509)

**Decision:** the Fetch command runs `mkdir -p` on the day's scratch directory before its redirect, and the run
resolves `previous` once, ahead of § Carry, so § Roadmap cross-check and § Delta reuse its fields instead of
running the verb again.

**Why:** the shell opens the redirect before the intake script creates the directory, so the first run of a day
failed with "No such file or directory"; and § Carry passed `--previous <previous>` before any step had
produced it. The playbook's closure grows by the measured bytes of the `mkdir` and the one resolving sentence,
net of the two sentences it replaces. The surface total does not move.

**Supersedes:** the previous entry's figure for `playbooks/triaging-issues.md`.

**Budgets:** the prose edit moved this figure (old to new), the measured value:

```text
playbooks/triaging-issues.md 26072 -> 26244
```

and the fixture now reads:

```text
budget: context-budget.json playbooks/triaging-issues.md 26244
```

## 2026-11-28 — triage reruns carry ranks and cluster ids forward and scan every issue for landed fixes (#509)

**Decision:** a triage rerun starts from `carry`'s draft of the previous report: an unchanged issue keeps its
rank and fragments, a new or changed one is re-decomposed, re-verified and re-ranked, every issue is scanned
for a commit on the base that cites it, and cluster ids stay stable (new ones come from `nextCluster`, none is
reused or renumbered).

**Why:** a rerun that re-read, re-verified and re-ranked the whole backlog cost as much as a first run and made
the delta's Re-ranked list noise. Carrying what did not change forward makes the delta a real change list and
the rerun a fraction of the cost. The triage playbook's closure grows by the measured bytes of the new § Carry
and the reshaped sections, and the closure of `playbooks/maintaining-the-repo.md` by the 236 bytes of the one
extended `references/issue-folding.md` bullet it shares.

**Supersedes:** the previous entry's figures for `playbooks/triaging-issues.md`, `playbooks/maintaining-the-repo.md`
and the runtime surface.

**Budgets:** the prose and docs edits moved these figures (old to new), each the measured value:

```text
playbooks/triaging-issues.md 23821 -> 26072
playbooks/maintaining-the-repo.md 96789 -> 97025
surfaceTotal (surface-budget.json) 7835 -> 7839
```

and the fixtures now read:

```text
budget: context-budget.json playbooks/triaging-issues.md 26072
budget: context-budget.json playbooks/maintaining-the-repo.md 97025
budget: surface-budget.json surfaceTotal 7839
```

## 2026-11-28 — the triager recalls its reports from any worktree and verifies on the base (#509)

**Decision:** the triager answers a lookup (`show`, with `--kickoff` for a ready `/devcycle:cycle` line)
against its last report from any worktree of the repo, writing nothing and making at most one `gh` call.
A run starts with `git fetch`, verifies on a detached worktree at the comparison base instead of the
user's checkout, states in the report header how far the checkout is behind that base, and writes a version 2
data block that stores every fragment with its verdict and the base sha it was verified at.

**Supersedes:** the triager's earlier rule of verifying on the user's current branch, and the previous entry's
figures for the playbook closure of `playbooks/maintaining-the-repo.md` and the runtime surface.

**Why:** a report verified on whichever branch happened to be checked out went stale silently, and a question
about it needed a fresh run or a hand-read of the file. The playbook closure of `maintaining-the-repo.md`
moves by the 41 bytes of the one reworded `references/issue-folding.md` bullet it shares.

**Budgets:** the prose and docs edits moved these figures (old to new), each the measured value:

```text
playbooks/triaging-issues.md 21510 -> 23821
skills/triage-issues/SKILL.md 1392 -> 1521
playbooks/maintaining-the-repo.md 96748 -> 96789
surfaceTotal (surface-budget.json) 7829 -> 7835
```

and the fixtures now read:

```text
budget: context-budget.json playbooks/triaging-issues.md 23821
budget: context-budget.json skills/triage-issues/SKILL.md 1521
budget: context-budget.json playbooks/maintaining-the-repo.md 96789
budget: surface-budget.json surfaceTotal 7835
```

## 2026-11-28 — the duplication sweep's exclusions, scanner coverage and clearing rules are stated (#478)

**Decision:** `references/hygiene-sweeps.md` now states that the shared jscpd `--ignore` list excludes
tests, docs and test-named files for both jscpd and the four heuristic scanners, so they are out of scope
for duplication detection and the coverage statement names the globs with a file count. It also states that
`duplicate-constants` reads only declaring extensions, that a tool answering for a kind keeps it complete
whatever its scanner leaves unread, that a partial row's kinds stay unresolved until its languages are
covered or excluded, and that clearing one instance of a cluster clears all of them.

**Supersedes:** the previous entry's omission of the shared exclusion list, and its figures for the
playbook closure and the runtime surface.

**Why:** the round-1 fix widened what duplication detection never sees without saying so, and a coverage
note that implies a complete kind where a scanner leaves languages unread misleads the reader.

**Budgets:** the prose edits moved these figures (old to new), each the measured value. The three duplication
entries chain from the complexity entry's figures, since #481 landed first; the last figure is measured on the
merged tree, so it also carries the two sweeps' shared doc edits:

```text
playbooks/maintaining-the-repo.md 95657 -> 96748
surfaceTotal (surface-budget.json) 7820 -> 7829
```

and the fixtures now read:

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 96748
budget: surface-budget.json surfaceTotal 7829
```

## 2026-11-28 — the duplication sweep's coverage, floors and verification rules are documented (#478)

**Decision:** `references/hygiene-sweeps.md` now states the heuristic-gap coverage line, the shared
`--ignore` exclusion, the separate floors for restated literals, the length-unit values, the candidate id
suffix, the `--ref` store flag and the coincidental-equality rule in § Verification. The playbook's
Judge-the-sweep bullet now cites § Judgment instead of restating it.

**Supersedes:** the next entry's figures for the playbook closure and the runtime surface.

**Why:** a coverage statement that reads complete for files no scanner reads, and a verification that
cannot clear a coincidental match, are the failures the sweep exists to prevent, and a behaviour with no
owner in the method prose drifts.

**Budgets:** the prose edits moved these figures (old to new):

```text
playbooks/maintaining-the-repo.md 93281 -> 95657
surfaceTotal (surface-budget.json) 7794 -> 7820
```

and the fixtures now read:

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 95657
budget: surface-budget.json surfaceTotal 7820
```

## 2026-11-28 — maintain judges its hygiene sweeps in a tenth dispatch (#478)

**Decision:** the pass ceiling rises from 9 to 10 total LLM dispatches, the tenth being one read-only
judgment dispatch per pass over `judgment-inputs.json`.

**Supersedes:** the 2026-11-22 ninth-dispatch entry's statement that no later sweep raises the ceiling.

**Why:** semantic duplicates and comment judgments produce or clear candidates by reading code, and
folding them into the verification budget would starve dead-code verification on a real repo. Every
later sweep shares these two dispatches, so this is the last raise the sweep family needs.

**Budgets:** the playbook step, the judgment and duplication method prose and the docs moved these
figures (old to new):

```text
playbooks/maintaining-the-repo.md 88616 -> 93281
surfaceTotal (surface-budget.json) 7733 -> 7794
```

and the fixtures now read:

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 93281
budget: surface-budget.json surfaceTotal 7794
```

## 2026-11-28 — Complexity replaces bloat as a quality criterion and joins the hygiene sweeps (#481)

**Decision:** `references/quality-criteria.md`'s **bloat** bullet becomes **complexity**: a function or
file harder to change than its job needs, measured against the repo's linter config, else the stack
linter's documented default, with no number in the criterion. `references/hygiene-sweeps.md` gains a
`## Complexity` method (lizard, radon as the Python fallback, the complexity × churn rank, hot versus
watch, thresholds read from linter config) and its report, store and coverage sections gain the
`watch` route, evidence lines, coverage notes and the thorough-only `--history` re-rank. The
maintain playbook has the coordinator save the history inspector's churn table as `history.json` and
pass it to `finalize --history`; the lenses get the hotspots as tooling facts and keep only the
"needless layers, options or generality" judgment.

**Why:** the measured half of bloat is deterministic and a tool states it exactly; spending a lens
on it re-derives a tooling fact. The judgment half stays with the lenses.

**Budgets:** the prose edits moved these figures (old to new):

```text
playbooks/maintaining-the-repo.md 84269 -> 88616
playbooks/planning-waves.md 74754 -> 75152
playbooks/reviewing-code.md 109467 -> 109865
surfaceTotal (surface-budget.json) 7675 -> 7733
```

and the fixtures now read:

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 88616
budget: context-budget.json playbooks/planning-waves.md 75152
budget: context-budget.json playbooks/reviewing-code.md 109865
budget: surface-budget.json surfaceTotal 7733
```

## 2026-11-28 — maintain's hygiene sweep runs every registered sweep in one pass (#478)

**Decision:** `hygiene-sweep.mjs run` covers every sweep `references/hygiene-sweeps.json` registers in
one run, and `finalize` writes one `section-<sweep>.md`, one set of `sweep-count` rows, one ratchet
and one blame budget per sweep. The kind lists stay a union, so `apply-pass` is unchanged.
Verification lists clusters round-robin across sweeps, each in blast-radius order. Step 4's coverage
rule now names every pre-pass source that did not run and every area or kind a source that did run
left unchecked.

**Why:** a later sweep, #481's among them, adds registry entries and a scanner or tool, never a second
spine.

**Budgets:** the prose edits moved these figures (old to new):

```text
playbooks/maintaining-the-repo.md 82709 -> 84269
surfaceTotal (surface-budget.json) 7662 -> 7675
```

and the fixtures now read:

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 84269
budget: surface-budget.json surfaceTotal 7675
```

## 2026-11-27 — The plan gate's repo rules come from the repo, and two blast-radius relations are notes (#505)

**Decision:** the `gateRules` leg reads the target repo's `tests/fixtures/gate-rules.json`. devcycle's
own chain moved there, plus the created-script rule. `budget-fixture-check.mjs` is gone. Check 33 holds
the file to checks 9 and 15. The stem and second-hop relations are notes, never findings.

**Why:** most driven-run stops were Files-too-narrow, and the move-cycle stop was a repo rule. Stem
matching and the second hop were measured over 23 recent plans at their branch-cut bases against each
task's committed files: stem added 184 findings, the hop 393, and the created-script rule 4, with 0 true
positives. The spec's threshold is two false findings per plan. The old leg also fired in every host
repo.

**Supersedes:** the `budgetFixtures` leg; `- Budget-fixture override:` stays an alias for one release.

**Budgets:** the prose edits moved these closure figures (old to new, in bytes):

```text
playbooks/executing-waves.md 126798 -> 127062
playbooks/planning-waves.md 74606 -> 74754
playbooks/profiling-sessions.md 44309 -> 44573
playbooks/receiving-review.md 132915 -> 133179
playbooks/reviewing-code.md 109203 -> 109467
playbooks/sweeping-mechanical-changes.md 103212 -> 103476
playbooks/taking-the-fast-path.md 57906 -> 58170
playbooks/writing-the-findings-document.md 68966 -> 69230
references/evidence.md 14642 -> 14673
```

and the fixtures now read:

```text
budget: context-budget.json playbooks/executing-waves.md 127062
budget: context-budget.json playbooks/planning-waves.md 74754
budget: context-budget.json playbooks/profiling-sessions.md 44573
budget: context-budget.json playbooks/receiving-review.md 133179
budget: context-budget.json playbooks/reviewing-code.md 109467
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 103476
budget: context-budget.json playbooks/taking-the-fast-path.md 58170
budget: context-budget.json playbooks/writing-the-findings-document.md 69230
budget: context-budget.json references/evidence.md 14673
```

## 2026-11-27 — The planning projection prices a fast-tier dispatch as the policy runs it (#504)

**Decision:** `scripts/plan-cost.mjs` names no fast-tier model. `planningModels(session)` derives the pair a
projection prices at, the fast id being what `resolveRole` in `scripts/model-policy.mjs` resolves a checker
to under that session, and `PLANNING_MODELS` is the pair under the default Opus session. `scripts/plan-strategy.mjs
--sessionModel` re-derives both, so a Haiku session prices its fast dispatches at Haiku. A unit test fails
when the projection's fast id and the policy's resolution diverge. `CALIBRATION.passes` stays empty.

**Why:** the projection priced every fast-tier drafter and edge checker at Haiku 5.5, while
`references/model-policy.json` runs the fast tier on the Sonnet family: $0.10 and $0.50 per million input and
output tokens against $2 and $10, about 20× under. The large `status-quo` benchmark replay ran on Opus and
Sonnet only, with no Haiku turn. The `planningBudgetUSD` question and the calibration verdict read these
figures. The gap is follow-up 3 of `docs/audits/2026-11-26-unattended-execution.md` § Follow-up issues
(drafted, not filed).

**Re-projection** (offline, $0). For each replay `node scripts/cost-model-fit.mjs --rates
.devcycle/plan-bench/passes` scores, the task cut as written before the replay's first `drafting-plan` row
and the `spent` of its last row were recovered from the replay's transcript and re-projected with
`chooseStrategy` under the replay's arm (`grouped` for `grouped-fork`), the fast id old (Haiku 5.5) and new
(the policy's, Sonnet 5.5 under the Opus session every replay ran). A replay counts only if its old
re-projection reproduces its recorded estimate within ±5%. Estimates and actuals are planning dollars.

| Pass | Replay | Est. (recorded) | Actual | Est. (new) | Error (old → new) |
| --- | --- | --- | --- | --- | --- |
| `phase3` | implementer-stop-hold, `grouped` | 3.27 | 5.16 | 6.61 | −36.6% → +28.1% |
| `phase3` | implementer-stop-hold, `status-quo` | 4.25 | 9.40 | 7.05 | −54.8% → −25.0% |
| `phase3` | on-device-browser-selection, `checkpointed` | 3.73 | 3.28 | 3.73 | +13.7% → +13.7% |
| `phase3` | on-device-browser-selection, `grouped` | 2.75 | 4.43 | 3.34 | −38.0% → −24.7% |
| `phase3` | on-device-browser-selection, `inline` | 3.21 | 3.10 | 3.21 | +3.7% → +3.7% |
| `phase3` | on-device-browser-selection, `status-quo` | 3.37 | 2.94 | 3.37 | +14.4% → +14.4% |
| `phase3-p2-large` | instruction-economy, `inline` | 29.27 | 5.54 | 29.27 | +428.7% → +428.7% |
| `phase3-p2-large` | instruction-economy, `status-quo` | 13.54 | 38.21 | 20.21 | −64.6% → −47.1% |

The two `grouped-fork` replays of `phase3` do not reproduce (9.19 and 2.71 re-projected, against 9.95 and
3.39 recorded): the dropped fork arm was priced by code that no longer exists, so they are reported, not
re-priced. Estimates that drafted on the session alone (`inline`, `checkpointed`, and the small
`status-quo` replay the table sent inline) do not move. Each pass's worst miss over its reproduced
replays: `phase3` −54.8% → +28.1%, within ±35%; `phase3-p2-large` +428.7% → +428.7%, the `inline` replay.
Calibration needs two passes within bound and one is, so the projection stays advisory.

**Supersedes:** the projection figures of "Phase 3 closes on partial benchmark data: the rates are refit,
the calibration and thresholds stay" and of "The planning overhaul closes out on the data in hand: the ship
gate is accepted as unmet, #443 and #442 stay open": the large `status-quo` replay's estimate is $20.21, not
$13.54, and its error −47.1%, not −64.6%; `phase3`'s worst miss is +28.1%, not −54.8%. The large `inline`
miss (+428.7%) stands. Neither entry is rewritten.

**How to apply:** grouped and delegated projections rise and inline and checkpointed ones do not. A change
of fast family in the policy moves the projection with it and needs no edit in `scripts/plan-cost.mjs`.
`PLANNING_RATES` and `EXECUTION_RATE` are measured spend per task, not projection prices, and stay.

## 2026-11-26 — The unattended-execution audit stays tracked as the one audit kept as evidence (#456 slice 2)

**Decision:** `docs/audits/2026-11-26-unattended-execution.md` stays tracked, re-included by name in
`.gitignore`, although `CONTRIBUTING.md` § What belongs in docs/ keeps run reports and benchmarks out of
the repository. It is the one audit kept that way: the model policy and the docs hub cite it as the
measured basis for the coordinator's fast-tier default, and a shipped default should link the evidence
it rests on. `CONTRIBUTING.md` and the `.gitignore` comment both name it as the exception.

**Why:** its figures come from the run records of one machine, which an installer cannot reproduce,
so it is a dated record of why the default was chosen, not a benchmark to re-run. The v0.12
disposition register is tracked on a different ground, as a closure ledger this log cites.

**Also in this change:** the same round corrected prose that still disagreed with the policy. The
walkthrough takes the session tier, as `references/model-routing.md` § Roles renders it, where
`references/config.md`, `playbooks/verifying-on-device.md` and `docs/configuration/README.md` said a
fast model. The branch review and the walkthrough resolve their knobs through
`model-policy.mjs --role`, not a hand call of `model-pool.mjs`. A driven session-tier dispatch names the
ceiling in `references/delegation.md`, and four knob descriptions in `.claude-plugin/plugin.json` no
longer say the coordinator derives per task.

**Budgets:** the prose edits moved these closure figures (old to new, in bytes; the `surfaceTotal` in lines):

```text
commands/continue.md 81950 -> 81860
commands/cycle.md 95775 -> 95601
commands/learn.md 17884 -> 17939
commands/maintain.md 19121 -> 19176
commands/onboard.md 18172 -> 18227
commands/reconcile.md 25609 -> 25664
commands/review.md 26239 -> 26288
commands/verify.md 25337 -> 25392
playbooks/executing-waves.md 126801 -> 126798
playbooks/finishing-the-cycle.md 54753 -> 54808
playbooks/learning-from-sessions.md 66856 -> 67020
playbooks/maintaining-the-repo.md 82712 -> 82709
playbooks/onboarding-a-repo.md 31715 -> 31770
playbooks/planning-waves.md 74483 -> 74606
playbooks/receiving-review.md 132918 -> 132915
playbooks/reviewing-code.md 109206 -> 109203
playbooks/reviewing-the-branch.md 65605 -> 65479
playbooks/scoping-the-request.md 38199 -> 38308
playbooks/sweeping-mechanical-changes.md 103270 -> 103212
playbooks/taking-the-fast-path.md 58087 -> 57906
playbooks/triaging-issues.md 21401 -> 21510
playbooks/verifying-on-device.md 68258 -> 68326
references/config.md 15242 -> 15297
references/delegation.md 12832 -> 12937
references/model-routing.md 13235 -> 13054
surfaceTotal (surface-budget.json) 7665 -> 7662
```

and the fixtures now read:

```text
budget: context-budget.json commands/continue.md 81860
budget: context-budget.json commands/cycle.md 95601
budget: context-budget.json commands/learn.md 17939
budget: context-budget.json commands/maintain.md 19176
budget: context-budget.json commands/onboard.md 18227
budget: context-budget.json commands/reconcile.md 25664
budget: context-budget.json commands/review.md 26288
budget: context-budget.json commands/verify.md 25392
budget: context-budget.json playbooks/executing-waves.md 126798
budget: context-budget.json playbooks/finishing-the-cycle.md 54808
budget: context-budget.json playbooks/learning-from-sessions.md 67020
budget: context-budget.json playbooks/maintaining-the-repo.md 82709
budget: context-budget.json playbooks/onboarding-a-repo.md 31770
budget: context-budget.json playbooks/planning-waves.md 74606
budget: context-budget.json playbooks/receiving-review.md 132915
budget: context-budget.json playbooks/reviewing-code.md 109203
budget: context-budget.json playbooks/reviewing-the-branch.md 65479
budget: context-budget.json playbooks/scoping-the-request.md 38308
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 103212
budget: context-budget.json playbooks/taking-the-fast-path.md 57906
budget: context-budget.json playbooks/triaging-issues.md 21510
budget: context-budget.json playbooks/verifying-on-device.md 68326
budget: context-budget.json references/config.md 15297
budget: context-budget.json references/delegation.md 12937
budget: context-budget.json references/model-routing.md 13054
budget: surface-budget.json surfaceTotal 7662
```

## 2026-11-26 — One model-selection policy owns every role's model (#456 slice 2, #494)

**Decision:** `references/model-policy.json` and `scripts/model-policy.mjs` own the role table: which
model each devcycle role runs on, the limits that escalate a tier, and the audit string every
resolution records. `references/model-routing.md` keeps the knob arithmetic (pins, pools, the ladder,
the ceiling) and the derivation predicates as prose, and renders the table in § Roles, which
`scripts/validate.mjs` check 32 holds to the JSON. The driven coordinator runs the fast tier under the
opt-in model, which is now the **ceiling**: the model the cycle was opted in on, not the one the
coordinator runs. Dispatch decisions are made by the scripts (`scripts/task-dispatch.mjs` for
implementers and task reviewers, `scripts/drive-execution.mjs` for the coordinator), and the playbooks
dispatch on what those scripts print instead of applying the predicates by hand.

**Why:** each layer's model was chosen in a different place: the coordinator copied whatever the
opting-in session ran, subagent tiers came from prose predicates the coordinator applied by hand,
planning dispatches came from a second table, and effort was set once per cycle. #456 asks what that
costs and what interrupts a run, and #494 needs the same choice made for an unattended planning stage.
One policy that every layer reads removes the second table and the hand-applied predicates.

**Supersedes:** the § Planning dispatches table in `references/model-routing.md` and the
`--model-decision` flag of `scripts/task-dispatch.mjs`.

**Budgets:** `references/model-routing.md` grows by the rendered role table and the driven-run
wording, which moves the closure of every entry point that reads it: the seven playbooks below.
`playbooks/planning-waves.md` falls, because it no longer reads a section of that file. The runtime
surface grows by the lines those edits add.

```text
budget: context-budget.json playbooks/executing-waves.md 126801
budget: context-budget.json playbooks/maintaining-the-repo.md 82712
budget: context-budget.json playbooks/planning-waves.md 74483
budget: context-budget.json playbooks/receiving-review.md 132918
budget: context-budget.json playbooks/reviewing-code.md 109206
budget: context-budget.json playbooks/reviewing-the-branch.md 65605
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 103270
budget: context-budget.json playbooks/taking-the-fast-path.md 58087
budget: context-budget.json references/model-routing.md 13235
budget: surface-budget.json surfaceTotal 7665
```

## 2026-11-25 — The drive band shows each tier's model, effort and context (#456 slice 1)

**Decision:** `.devcycle/drive-progress.json` moves to schema v2. It carries three tiers of its own:
`driver` for the driver session, `session` for the live driven session (`null` outside one), and,
on a task whose dispatch reads `running` or `quiet`, a `dispatch` with its role, model, effort,
tokens, window and routing label. `hooks/devcycle-mod.mjs` draws v2 and still draws a v1 file
exactly as before.

Each tier's values come from its own transcript's last usage record, the model it actually ran on,
never the model requested. The driver reads a dispatch's transcript on its 30 s heartbeat through
`readTranscript`, and the driven session's values from the stream it already parses. It tail-reads
the driver session's transcript behind the latest `--wait` registration whose pid is alive
(`.devcycle/drive-watcher.json`, `scripts/drive-watcher.mjs`). The routing label comes from the
ledger's `outcome=model …` line.

"The driver" stays `scripts/drive-execution.mjs`. The interactive session that watches the run is
now "the driver session", which these docs called "the watching session" or "the watcher", and
the header's silent text reads `? drive silent since`. The model, ctx and token segments keep
cc-statusline's literal colors (`#5fafaf`, a green-amber-red gradient from 40% to 65%, `#d0d0d0`);
the run-state colors stay theme keys. A row that does not fit drops its tokens, then its ctx, before
it cuts a task's step, round or rejection warning, and is never wrapped. A band taller than
AbovePrompt's `maxRows` folds the running wave's committed and pending rows into one summary row,
then drops the session row, then the strip, then the rows past the last that fits.

**Why:** the band showed one run-level model, so an escalation, a pin or a configured default
subagent model was invisible until the run was over. The three tiers read the same today by
construction; slice 2's model policy (with #494) will route them apart and needs no second band
change. A heartbeat-driven read keeps the file's one writer and costs no model turn, and an
assumed window shows tokens without a `ctx` guess. The gradient is continuous and the model name
must match cc-statusline's own agent rows, so neither fits a theme key.

**Supersedes:** the v1 header `session <n> · <model> · <effort>` for files a v2 driver writes, and
the names "the watching session" and "the watcher" in `docs/playbooks/executing-waves/unattended.md`
and `references/drive.md`.

## 2026-11-25 — CI's Claude Code versions are owned once and bumped by Dependabot and Canary (#495)

**Decision:** `.github/claude-code/package.json` owns the two Claude Code versions CI tests devcycle
against. The current version is an exact `devDependencies` pin and the floor is a custom
`claudeCodeFloor` field. `scripts/claude-code-versions.mjs` is the only code that reads the file.
`validate.yml`'s matrix and Canary's pin re-run both go through it, so no workflow names a version.
Dependabot bumps the current pin weekly through a new `npm` entry. Both Dependabot entries now open
their PRs into `dev`, titled `ci(deps): …` for actions and `ci(deps-dev): …` for the Claude Code
pin, a devDependency. Before this, every Dependabot PR (#1, #86, #356) opened and merged straight
into `main`. On a break, the daily Canary now opens or updates a bump PR into `dev` in place of the
rolling `canary` issue.

The floor stays 2.1.287. It moves only with an entry here that carries a `claude-code-floor:` line.
`scripts/validate.mjs` check 31 fails when the owner's floor differs from the newest such line,
when a floor mirror (`MIN_CLAUDE_CODE` in `hooks/devcycle-mod.mjs`, the README's requirement line,
`docs/README.md`'s hooks-module row, doctor's `mod-inactive` message) states another version, or
when a workflow carries a Claude Code version literal.

`tests/mod/guard.test.ts`'s boundary values, 2.1.286 and 2.1.287, are exempt from check 31. They
exercise `MIN_CLAUDE_CODE`, which check 31 does hold to the floor, so a moved floor fails them on
their own.

**Why:** the current pin sat 36 releases behind `latest`, because nothing prompted a bump, and the
rolling issue went unseen. A bump PR is checked like any other change, and it is where a fix lands.

**Not tracked by Dependabot, and why:**

| Source | Why |
| --- | --- |
| The Claude Code floor (`claudeCodeFloor`) | A deliberate pin. It moves only with an entry here. |
| Node, `.nvmrc` | No Dependabot ecosystem reads `.nvmrc`. Bumped by hand with its own decision. |
| gitleaks (version and sha256 in `validate.yml`'s env) | A release asset pinned by digest, not a package manifest. |
| The `superpowers` plugin dependency and the `claude-plugins-official` marketplace | Unversioned: resolved from the marketplace at install, so there is nothing to bump. |
| Runner images (`ubuntu-24.04`, `windows-2025`) | Pinned image labels, not a Dependabot ecosystem. |
| The hygiene-sweep tool versions in `references/hygiene-sweeps.json` | A runtime registry `/devcycle:maintain` runs in other repos, not a manifest of this one. Bumped by hand. |

*(Superseded 2026-12-25, above: the Node and hygiene-sweep pins are still bumped by hand, and a check date on each is now read at release.)*

```text
claude-code-floor: 2.1.287
```

## 2026-11-25 — resume refuses a state file that doesn't match the live checkout (#429)

**Decision:** `/devcycle:continue` stops and asks when a cycle's branch already landed or when the cycle belongs to another checkout (its state file sits in a different worktree, or another worktree holds its branch). The answers are close the cycle, resume anyway (recorded as `- merged-ack: <tip sha>`), move the cycle into the worktree that holds the branch, resume in its own checkout, or leave it. No check closes a cycle, moves a file, rewrites `root:` or switches a branch by itself. Driven runs map the cases onto existing stop reasons: `merged` stops `resume-check`, `branch-held` stops `branch` and `other-checkout` stops `foreign-state`, so the run record schema is unchanged.

**Why:** a state file resumed from the wrong worktree, or for a branch already merged, sent the session into work that was done or that the checkout refuses to switch to. The gate wording lives in `references/resume.md` § When git disagrees with the state file, and `commands/continue.md` keeps pointers, because continue sits at the 187-line `commandMax` ceiling.

**Budgets:** the context closures that read `references/resume.md` and `playbooks/finishing-the-cycle.md` grow by the new section, and the runtime surface grows by the section, the pointers and the hub rows.

```text
budget: context-budget.json commands/continue.md 81950
budget: context-budget.json commands/cycle.md 95775
budget: context-budget.json playbooks/finishing-the-cycle.md 54753
budget: context-budget.json playbooks/receiving-review.md 130780
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 101132
budget: surface-budget.json surfaceTotal 7639
```

## 2026-11-25 — The move-cycle invocation lands with the script

**Decision:** `references/resume.md` § Settle the branch first names
`node "${CLAUDE_PLUGIN_ROOT}/scripts/move-cycle.mjs"` in the same change that adds the script. The
entry points and playbooks that read `resume.md` are longer, and the runtime surface grew by three
lines; the budget lines below record the new figures.

**Why:** the golden-path test (C3 leg 3) fails any change that adds a CLI script no command,
playbook or reference invokes, so the invocation cannot wait for the later documentation task.

```text
budget: context-budget.json commands/continue.md 78962
budget: context-budget.json commands/cycle.md 93111
budget: context-budget.json playbooks/receiving-review.md 128116
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 98468
budget: surface-budget.json surfaceTotal 7596
```

## 2026-11-24 — Re-dispatches re-attempt through task-dispatch, and intake routes the reviewer (#407, #456)

**Decision:** a re-dispatch of a saved brief goes through `task-dispatch.mjs --reattempt`, so each
attempt has its own retry index and routing decision; `task-intake.mjs` applies the task-reviewer
predicate and returns the tier the reviewer is dispatched on; the run record's `drive` row names
`effort` and `costUsdEstimated`, and a new `stop-request` event records a stop between sessions;
doctor splits `re-dispatch` by cause and marks the vintage break at `REDISPATCH_CAUSE_SINCE`
(assumed `0.34.1`, re-checked against the version actually released). The executing-waves, resume,
ledger and model-routing text that points at these is longer, so every closure that reads it and the
runtime surface grew; the budget lines below record the new figures.

**Why:** the ledger recorded neither a killed attempt nor a reviewer's model, so re-dispatch and
routing figures could not be trusted by the economy cycles that measure against them.

```text
budget: context-budget.json commands/continue.md 78678
budget: context-budget.json commands/cycle.md 92829
budget: context-budget.json playbooks/executing-waves.md 124179
budget: context-budget.json playbooks/maintaining-the-repo.md 80257
budget: context-budget.json playbooks/receiving-review.md 127829
budget: context-budget.json playbooks/reviewing-code.md 106751
budget: context-budget.json playbooks/reviewing-the-branch.md 63136
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 98181
budget: context-budget.json playbooks/taking-the-fast-path.md 55618
budget: context-budget.json references/model-routing.md 10766
budget: surface-budget.json surfaceTotal 7593
```

## 2026-11-22 — The sweep's resolution refusal and the documentation criteria name their sources (#478, #485)

**Decision:** the maintain playbook states that a pass with no finalized sweep passes no
`--sweep-coverage` and that the resolution flags travel together, only on a confirmed run; the
Documentation standard and the undocumented-code criterion name the doc-comment conventions and
Fowler's Comments smell as their measuring sources. The playbook's closure, the two other closures
that read `references/quality-criteria.md`, and the runtime surface grow by that text.

**Why:** a decline could still delete records through `--sweep-coverage` alone, and a criterion with
no named source is an unsupported opinion by the catalog's own Precedence rule.

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 80075
budget: context-budget.json playbooks/planning-waves.md 75704
budget: context-budget.json playbooks/reviewing-code.md 106569
budget: surface-budget.json surfaceTotal 7583
```

## 2026-11-22 — The hygiene sweep's coverage rules grow the reference (#478)

**Decision:** a sweep kind is complete only if every source behind it ran in full and could have found
something; a capped, size-skipped or project-skipping scan is a `partial` row, and a failed git source
is a named degraded source. The reference states these rules, the `complete` field on each `sweep-count`
row and the `sourcedKinds` rule for kinds no source produces; its closure and the runtime surface grow.

**Why:** a branch review found paths that read as "ran, nothing found" without the check running, which
let stored findings resolve wrongly. The coverage statement has to say what each such path means.

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 77218
budget: surface-budget.json surfaceTotal 7397
```

## 2026-11-22 — maintain verifies its hygiene sweep in a ninth dispatch and mints its own run record (#478, #183)

**Decision:** maintain's pass ceiling rises from 8 to 9 total LLM dispatches. The ninth is one
session-tier verification dispatch, shared by every hygiene sweep, that confirms the sweep's candidate
clusters in blast-radius order; what its budget does not reach stays `suspected (not verified: budget)`,
ranked below verified findings and never dropped. A pass mints its own run record at step 1 and records
its sweep consent there, so `finalize --run` and the lens-cost rows name a real run. The plugin-only
checks run only when `self-dev-check.mjs --is-source` prints `source`. The lens cap stays 5.

**Why:** the 8 were already spent (5 lenses, history, issue decompose, issue verification). Folding sweep
verification into issue verification would overrun the per-dispatch delegation budget on a real repo.
Because the sweeps share one dispatch, this is the only raise the sweep family needs. The step rewrite
grows the maintain playbook's closure and the runtime surface.

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 76801
budget: surface-budget.json surfaceTotal 7393
```

## 2026-11-22 — The hygiene-sweep contract is an audit-only reference (#478)

**Decision:** `references/hygiene-sweeps.md` owns the sweep contract (flow, classes and consent,
verification, ratchet, coverage statement, safety) and the dead-code method. Only the maintain
playbook cites it, so planning's closure does not grow.

**Why:** #478 A asks for one contract every sweep reuses. Its readers are maintain's entry points,
whose playbook closure and the runtime surface grow by its size.

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 73958
budget: surface-budget.json surfaceTotal 7363
```

## 2026-11-22 — maintain runs the hygiene-sweep spine as a step 4 fact source (#478)

**Decision:** step 4 of the maintain playbook runs `scripts/hygiene-sweep.mjs run`, the deterministic
spine that detects stacks, runs `references/hygiene-sweeps.json`'s tools by this pass's consent, and
writes candidate clusters and coverage rows.

**Why:** #478 A makes the sweep a tooling fact source, so the LLM only verifies. The sentence that
runs it grows the maintain playbook's closure and the runtime surface.

```text
budget: context-budget.json playbooks/maintaining-the-repo.md 69118
budget: surface-budget.json surfaceTotal 7285
```

## 2026-11-22 — The quality catalog splits dead, bloat and undocumented code and adds single source of truth and a documentation standard (#485)

**Decision:** `references/quality-criteria.md` replaces the bundled "dead, unreachable, bloated, or
undocumented code" bullet with three criteria, sharpens "duplication vs. reuse" into duplicated
logic, and adds § Single source of truth and § Documentation standard, each naming its measuring
source. Sweep-only method stays out of the catalog.

**Why:** the bundled bullets were too thin to hold an implementer to, and the catalog reaches every
implementer brief through planning's per-task excerpt (#485). The catalog is in the refs-only
closure of `playbooks/planning-waves.md` and `playbooks/reviewing-code.md`, so both grow by its
delta, as does the runtime surface's line total.

```text
budget: surface-budget.json surfaceTotal 7283
budget: context-budget.json playbooks/planning-waves.md 75539
budget: context-budget.json playbooks/reviewing-code.md 105982
```

## 2026-11-22 — Doctor's issue drafts carry write-issue's context section (no issue)

**Decision:** doctor appends `playbooks/writing-issues.md` § The context section below the script's draft and re-screens the whole draft, through the cross-repo screen when this checkout is not the draft's target; `--issue-body`, the `Drafted:` marker, `outer_loop` counting and both gates are unchanged.

**Why:** a doctor issue is picked up cold by an agent session, and the script's block carries the evidence but not why it matters, what the user was doing or how to prove it fixed; the section is model-written, so the "never hand-composed" rule narrows to the script's block rather than going away.

**Budgets:** the runtime surface and the `playbooks/profiling-sessions.md` context entry grow by the new step 2 and the reworded steps 1, 3 and 7.

```text
budget: surface-budget.json surfaceTotal 7436
budget: context-budget.json playbooks/profiling-sessions.md 44309
```

## 2026-11-22 — Branch-review fixes for the issue-skills branch (no issue)

**Decision:** the redaction screen's `--source-repo` match treats only letters and digits as word characters, so a private name inside a hyphen- or underscore-joined compound is caught; `issue-triage.mjs` gains `next`, which names each report so a same-day rerun keeps the earlier one for the delta; `write-issue` screens its title by carrying it on a `title:` line of the screened draft; and the docs that still described skills as absent or the findings order as severity-first are corrected.

**Why:** a draft naming `secret-ledger-api` passed the screen, a second triage run on one day overwrote the first and compared the file with itself, and the title was filed without ever being screened.

**Budgets:** the runtime surface and the `playbooks/maintaining-the-repo.md`, `playbooks/triaging-issues.md` and `playbooks/writing-issues.md` context entries grow by the reworded steps.

```text
budget: surface-budget.json surfaceTotal 7429
budget: context-budget.json playbooks/maintaining-the-repo.md 71479
budget: context-budget.json playbooks/triaging-issues.md 21401
budget: context-budget.json playbooks/writing-issues.md 5404
```

## 2026-11-22 — Skills return as standalone helpers, enforced by the validator (no issue)

**Decision:** `skills/<id>/SKILL.md` is allowed again, as a frontmatter (`name`, `description`) plus a pointer at one playbook and `references/output.md`; `scripts/validate.mjs` check 7 enforces the shape, and checks 3, 6, 9 and 15 and the description budget count skills alongside commands.

**Why:** it answers the 2026-08-06 entry's two reasons. Stage prose stays unreachable by trigger phrase, because a skill's playbook may not use `.devcycle/state.md` or the stage machinery, and the validator fails one that does. The description budget stays one number, because skill descriptions count toward the same 6000 characters. The skills are on-request helpers that run in any repo (write an issue, triage a backlog), which the command ceiling (`COMMAND_CEILING = 10`, reached) rules out as commands.

**Supersedes:** the 2026-08-06 entry, in part: `skills/` is no longer banned, and its trigger-phrase and budget concerns are now enforced rather than avoided.

**Budgets:** the `write-issue` skill adds `skills/write-issue/SKILL.md` and `playbooks/writing-issues.md` as context-budget keys, and the runtime surface grows by them and by the routing and docs-hub rows; the `triage-issues` skill adds `skills/triage-issues/SKILL.md` and `playbooks/triaging-issues.md` the same way.

```text
budget: surface-budget.json surfaceTotal 7427
budget: context-budget.json skills/write-issue/SKILL.md 1396
budget: context-budget.json playbooks/writing-issues.md 5171
budget: context-budget.json skills/triage-issues/SKILL.md 1392
budget: context-budget.json playbooks/triaging-issues.md 21039
```

## 2026-11-22 — The issue-folding pipeline gets its own reference (no issue)

**Decision:** `references/issue-folding.md` owns fetch-and-screen, decompose, classify, verify, rank and cluster, with a per-step caller switch; maintain step 7 keeps only its own parts.

**Why:** a second caller, the issue triager, needs the same pipeline, and one owner per concept (`CONTRIBUTING.md`) rules out a copy; no existing reference fits, since `references/findings.md` owns how a finding is said and `references/delegation.md` who runs a dispatch, not this sequence.

**Budgets:** the runtime surface grows by the new reference, and every closure that reaches it or `references/delegation.md`, `references/README.md` or `commands/maintain.md` grows with it, `playbooks/maintaining-the-repo.md` most.

```text
budget: surface-budget.json surfaceTotal 7277
budget: context-budget.json commands/maintain.md 19121
budget: context-budget.json playbooks/executing-waves.md 122677
budget: context-budget.json playbooks/learning-from-sessions.md 66856
budget: context-budget.json playbooks/maintaining-the-repo.md 71341
budget: context-budget.json playbooks/planning-waves.md 73430
budget: context-budget.json playbooks/receiving-review.md 127486
budget: context-budget.json playbooks/reviewing-code.md 104295
budget: context-budget.json playbooks/scoping-the-request.md 38199
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 97838
```

## 2026-11-22 — Findings rank Impact first, and Priority replaces Complexity (no issue)

**Decision:** a finding's ranking has three axes, owned by `references/findings.md`. Impact is what the project
gains once the finding is fixed or built (`high`, `medium`, `low`), and compounding gains rank higher. Severity
keeps its four levels and its blocking rule, and now also weighs blast radius. Priority is the tie-break between
findings of equal Impact and Severity: effort as a T-shirt size grounded by `Effort estimate`, dependency order,
and relevance. The audit document's field list is `Category · Impact · Priority · How to verify/reproduce ·
Suggested fix direction · Effort estimate`, and its order is Impact (desc) → Severity (desc) → Priority, with the
document's sections grouped by Impact level.

**Why:** Impact used to restate Severity's blast radius, so the old document order ranked one quantity twice,
and a ranked list should lead with what a fix gains. The blocking rule stays on Severity alone, and the machine
form (the panel's confirmed, then severity, then file order) is unchanged. `/devcycle:maintain`'s committed store
and `rankByTrending`'s severity-primary trending order are out of reach on purpose: no schema change and no ledger
migration.

**Supersedes:** the 2026-08-06-era Document fields and Ordering text in `references/findings.md` (Complexity,
"Impact if unaddressed", Severity-first document order).

**Budgets:** four playbook closures grow by the new wording in `references/findings.md`, `commands/review.md` and
`playbooks/profiling-sessions.md`.

```text
budget: context-budget.json playbooks/profiling-sessions.md 43654
budget: context-budget.json playbooks/receiving-review.md 127477
budget: context-budget.json playbooks/reviewing-code.md 104286
budget: context-budget.json playbooks/writing-the-findings-document.md 68966
```

## 2026-11-22 — The planning overhaul closes out on the data in hand: the ship gate is accepted as unmet, #443 and #442 stay open (#442)

**Decision:** the P1/P2/P3/P8 ship gate (spec §10) is **accepted as unmet**. There is no third benchmark pass, no
`scripts/plan-bench-pass.mjs` retry fix and no paid spend, so the five unmeasured replays stay unmeasured.
`CALIBRATION`, `PLANNING_RATES` and the `scripts/plan-strategy.mjs` `THRESHOLDS` stay as they are. The rule: a child
issue closes when its code and doc criteria hold on live code, and each unmet or unmeasured benchmark bar is declined
by name, with its figure. By that rule #444, #445, #446, #447, #448, #449 and #450 close. #443 stays open on one unmet
code criterion. #442 stays open, because its literal line needs every child closed or declined. Every check below ran on
2026-11-22 against `dev` at `79a0c63`.

**Why:** the user chose the data in hand over a retry fix and a third pass (2026-11-22). Closing from the release or
from the earlier entry's table alone was ruled out: that table covers the rubric, not each child's own guards, docs and
tests, so each child was re-checked against live code. A failed code criterion is not a benchmark bar, so #443 cannot be
declined by the rule, and the user kept it open. The re-review of PR #477's merged diff (`0baf4a4..48786ac`) also
recovered its two unrecorded round-2 lows: a dead `grouped-fork` entry in `scripts/plan-resume.mjs` and a $38.60 total
quoted as planning spend in `docs/playbooks/planning-waves/README.md`. Both are filed as #480 and are not fixed here.

| Issue | Verdict | Verified on live code | Declined, with figure |
| --- | --- | --- | --- |
| #443 | **stays open** | Small cuts never delegate: `scripts/plan-strategy.mjs` `chooseStrategy` runs inline at 12 tasks or fewer or 30 weight points or fewer, and `status-quo` delegates only from 5 tasks (`THRESHOLDS` `inlineMaxTasks: 12`, `inlineMaxWeight: 30`, `delegatedFromTasks: 5`; `tests/unit/plan-strategy.test.mjs`). `references/delegated-planning.md` states groups of at most 3 and 4 concurrent drafters. **Gap:** the ceil(N/3) drafter cap lives only in `scripts/plan-strategy.mjs`, and no `plan-check.mjs` leg and no stage-log validation fails a delegated plan whose drafter count exceeds it without a recorded reason. `capWarnings` only warns, and only when the grouped arm is forced; `auto` already falls back to `checkpointed` when grouping needs more than ceil(N/3) drafters, and `status-quo` applies no cap | P3 on a 12-task run: no 12-task replay, and large `status-quo` ran 1.35 dispatches per task against a bar of 0.5. P10: not shown to hold |
| #444 | **closes** | `references/model-routing.md` drops the "fifth of the price" figure and cites `scripts/pricing.mjs`; doctor's `drafters:` line reports turns per drafter (`scripts/doctor-planning.mjs`) | P7 at 100% explicit model: 100% on every kept arm with rows, 50% and 40% only on the removed fork arm, 3 replays without rows. P10 and the redraft rate: not measured |
| #445 | **closes** | `agents/plan-drafter.md` forbids printing source files through Bash (`tests/unit/plan-drafter.test.mjs`); `hooks/dispatch-sensor.mjs` records `sourcePrints` per planning dispatch and doctor prints `source prints:` (`scripts/doctor-planning.mjs`); doctor's generic "Startup floor by agent type" table (`scripts/doctor.mjs`) lists `plan-drafter` when the corpus holds its sessions; the fork verdict is recorded in "The fork arm is dropped (#450)". P6 is met where measured (0% to 10.0%) | The drafter startup floor below 51k and a zero source-print count: neither is in any pass's `results.json` |
| #446 | **closes** | `scripts/brief-completeness-check.mjs` still fails a contract-only `red-green` task that lacks its failing test or gate output (`tests/unit/brief-completeness-check.test.mjs`); `playbooks/planning-waves.md` self-review item 6 sets 5× and 20% non-test fences; `references/evidence.md` and the entry "Contract-only plans: the 0.32.0 full-code default reversed" are updated | P8 on large (7.6× `inline`, 20.5× `status-quo`) and on medium `status-quo` (5.94×, from the stalled `phase3` replay that "Phase 3 closes on partial benchmark data" left out of its nine; only its byte ratio fails, its non-test fence share is 12.6%). The median drafter tool calls per task. P10: not measured |
| #447 | **closes** | Rounds run in wave order and the interface lock checks consumers verbatim (`references/delegated-planning.md`, `scripts/interface-lock.mjs`, `tests/unit/interface-lock.test.mjs`). No guard matches the literal `(unrun: depends on Task N)` marker; the round order and the lock prevent it | Checker findings per run (results record only `checkerRounds`). P11's +20% relative bar: no same-entry pair |
| #448 | **closes** | A finding fix is a `SendMessage` continuation recorded as role `repair` (`references/delegated-planning.md`, `tests/unit/dispatch-sensor.test.mjs`). No replay in any pass reports "context budget reached" (verified: `grep -rli 'context budget reached' .devcycle/plan-bench/passes` prints nothing) | P9: 2 to 5 gate failures, met by 2 of 9 replays. The cost ceiling of one short continuation is unenforced |
| #449 | **closes** | Doctor prints the P1–P12 planning breakdown for every run with a planning stage, deduplicates continuations and reports sensor gaps with a cause (`scripts/doctor-planning.mjs`, `scripts/doctor.mjs`, `tests/unit/doctor-planning*.test.mjs`); the benchmark is documented in `docs/playbooks/planning-waves/README.md` § Benchmarking planning strategies | The 0.32.2 baseline figures, which "The planning benchmark replays headless, answers gates by resuming, and clones" already declined: the status-quo arm run here is the baseline |
| #450 | **closes** | Planning prints its projected cost and asks Proceed, Switch strategy or Reduce scope above `planningBudgetUSD` (`playbooks/planning-waves.md` § Projected cost, budget and checkpoints); a mid-stage clear resumes to the same plan state (`tests/unit/plan-resume.test.mjs`); doctor reports the projection error (`scripts/doctor-planning.mjs`) | The 6-task inline run with at most one checkpoint: unmeasured. ±35% after calibration: 0 of 2 passes (+428.7% `inline`, −64.6% `status-quo`) |
| #442 | **stays open** | Box one: every child except #443 closes with this entry. Box three, the doctor planning breakdown, holds (`scripts/doctor.mjs`, `scripts/doctor-planning.mjs`, `tests/unit/doctor-planning-report.test.mjs`) | Box two, the benchmark, is consciously declined; the P1–P12 table is in "Phase 3 closes on partial benchmark data". P1 met; P2 met where measured, none on large; P3 not met; P8 not met on large (and on the stalled medium `status-quo` replay, 5.94×); P10 not shown to hold. #442 words P8's fence bar as 30% code fences, while the code measures 20% non-test fences ("P8 measures non-test code fences (#443, #447)") |

**Supersedes:** the sentence "and the planning overhaul's acceptance (#442) stays open" in "Phase 3 closes on partial
benchmark data", now replaced by the dispositions above, and that entry's **How to apply** follow-up, which is no
longer planned. Its recipe and replay pricing stay there as the way back. `auto`'s thresholds stay untuned and the
projection stays advisory.

**How to apply:** #443 closes once a `plan-check.mjs` leg or a stage-log validation fails a delegated plan over the
ceil(N/3) drafter cap without a recorded reason, and #442 closes with it. A later effort that wants the declined bars
measured starts from the **How to apply** of "Phase 3 closes on partial benchmark data".

## 2026-11-22 — Phase 3 closes on partial benchmark data: the rates are refit, the calibration and thresholds stay (#450, #442)

**Decision:** `PLANNING_RATES` in `scripts/plan-cost.mjs` takes the medians that
`node scripts/cost-model-fit.mjs --rates .devcycle/plan-bench/passes` prints for the arms with two or more scored
replays: `status-quo` 1.34 (n = 7), `inline` 0.97 (n = 5) and `grouped` 1.11 (n = 2) planning dollars per task.
`checkpointed` has one replay (0.82) and keeps its assumed 1.4. `CALIBRATION.passes` stays empty, so the projection
stays advisory and `planningBudgetUSD` is never enforced. The `THRESHOLDS` in `scripts/plan-strategy.mjs`
(inline up to 12 tasks or 30 weight points, split above 25, coupling 0.5, width 3, k ≤ 3, 4 concurrent, the 150k
input cap) stay the initial values Decision D7 names. The Phase 3 exit and the ship gate are **not met**, and the
arms with no usable replay are unmeasured, five replays: the large `grouped` and `checkpointed` and the medium
`status-quo`, `inline` and `checkpointed` with execution.

**Why:** the paid pass 2 (about $67.50 of the $390) left two usable large replays, `status-quo` and `inline` on
`instruction-economy`. A DNS outage (`ENOTFOUND`, about 02:00) ended the rest in seconds, and the harness records
that as a terminal `error` at $0. The user chose to record what the data supports over a harness retry and a third
pass over the missing replays (priced under **How to apply**). The spec asks for two passes before a threshold
becomes a gate (§9.9) and for the projection to be within ±35% before it is enforced (§7); neither holds.
`cost-model-fit.mjs` reports 0 of 2 scored passes within ±35%, and the large projections miss by +428.7% (`inline`:
est $29.27, actual planning $5.54) and −64.6% (`status-quo`: est $13.54, actual $38.21). Refitting the projection's
role parameters on those replays and recording the refit's own error as a pass would be circular. The refit rates
price `plan-bench estimate` only, and they are per-task medians over small, medium and one large entry, so a single
large cut can sit far from them: the two large replays measured 1.91 (`status-quo`, 20 tasks) and 0.40 (`inline`, 14
tasks) planning dollars per task, and the two arms planned different cuts of the same spec.

**P1–P12 against the bars**, over the nine replays that produced a plan in the passes `phase3` (small and medium) and
`phase3-p2-large`:

| Bar | Result | Verdict |
| --- | --- | --- |
| P1 ≤ $2.0 per task | 0.40 to 1.91 on large, 0.74 to 1.50 on small and medium | met on every usable replay |
| P2 ≤ 1.0 | 0.42 (`grouped`), 0.65 (`grouped-fork`), medium only | met where measured; none on large, which did not execute |
| P3 ≤ 0.5 dispatches per task | 1.35 (large `status-quo`), 0.86 (medium `grouped`); small 0.25 to 1.33 | met only by small `checkpointed` (0.25); large `inline` has no rows |
| P4 ≤ 150,000 p95 subagent depth | 60,312 (small `checkpointed`) and 74,959 (small `grouped`); 152,746 (small `grouped-fork`), 153,734 (medium `grouped`), 167,378 (large `status-quo`) and 222,209 (medium `grouped-fork`) are over; no depth rows for small `status-quo` and `inline` and for large `inline`. Against the `phase1-baseline` `status-quo` replay of the same entry (small 115,904, medium 149,164): −55,592 (`checkpointed`) and −40,945 (`grouped`) on small, +4,570 (`grouped`) on medium; no earlier-phase value on file for large | not met: 4 of the 6 replays with depth rows fail, 2 on the removed fork arm and 2 on kept arms (medium `grouped` by 3,734, large `status-quo` by 17,378) |
| P5 ≤ 15% coordinator depth | 15.6% to 38.7% on every replay with a probe | not met |
| P6 ≤ 20% shared context | 0% to 10.0% on the 6 replays with rows (large `status-quo` 9.4%, medium `grouped` 10.0%). Against the baseline (small 0%, medium 8.9%): +5.0 points (small `grouped`), 0 (`checkpointed`), +1.1 (medium `grouped`); none for large | met where measured; 3 replays have no rows |
| P7 100% explicit model | 100% on small `checkpointed`, small `grouped`, medium `grouped` and large `status-quo`; 50% (small) and 40% (medium) on `grouped-fork`; no rows for 3. The baseline replays with rows are all 100% | met on every kept arm with rows; missed only by the removed fork arm |
| P8 ≤ 5× plan/spec, non-test fences ≤ 20% | large 7.6× (`inline`) and 20.5× (`status-quo`); small and medium 3.2× to 4.7× | not met on large, met elsewhere |
| P9 gate fails ≤ 2, checker rounds ≤ 1 | 2 to 5 gate fails, 0 or 1 checker rounds | met by 2 of 9 replays |
| P10 no worse than baseline | 0 attributed `plan-defect` on all nine, which the harness reports as not judged because the bar is baseline-relative. Raw blocked/rejected/retried: 1/3/2 (medium `grouped`) and 0/1/2 (medium `grouped-fork`) against 0/0/1 in the baseline medium `status-quo` replay (which itself errored at execution); 0/0/0 elsewhere | not shown to hold: only the two medium replays executed, and both raw counts are above baseline; no earlier-phase value on file for large, which did not execute |
| P11 ≤ 3 minutes per task | 0.92 and 2.87 on large, 2.56 on small `checkpointed`; 3.5 to 7.5 on the other six | met by 3 of 9 replays |
| P12 100% cost rows and roles, 0 sensor gaps | 100% and 0 gaps on 6 of 9; no rows for small `status-quo` and `inline` and for large `inline`. The baseline replays with rows are the same | met where measured |

(verified: aggregated from the `results.json` of the passes `phase3` and `phase3-p2-large`, outcomes `planned` and
`executed`; baselines from `phase1-baseline/results.json`.) Every cell above was checked against those files and no
earlier cell needed correcting.

The P1/P2/P3/P8 ship gate (spec §10) is therefore **not met**: P8 fails on both large arms and P3 and P2 are
unmeasured on large `inline`. This entry first said nothing is released from this effort. The user overrode that on
2026-11-22 and released the whole stack as 0.33.0 with the gate unmet: the projection stays advisory, the unmeasured
arms stay marked as such, and the planning overhaul's acceptance (#442) stays open.

**How to apply:** a later effort that wants these measured fixes `scripts/plan-bench-pass.mjs` to retry a transient
API error (`ENOTFOUND`, an unreachable API) with backoff instead of ending the replay, then runs the five missing
replays with the user's go-ahead (`node scripts/plan-bench.mjs estimate` prices them at $108.59: $30.12 for the
large `grouped` and `checkpointed` with `--entries instruction-economy --arms grouped,checkpointed`, plus $78.47
for the medium `status-quo`, `inline` and `checkpointed` with
`--entries implementer-stop-hold --arms status-quo,inline,checkpointed`; an estimate at the median rates, and
large cuts have run well above it), and refits the rates, records the passes in `CALIBRATION` and revisits
the thresholds from two passes. Until then read `auto`'s thresholds as untuned and the estimate as advisory.

## 2026-11-22 — The fork arm is dropped (#450)

**Decision:** the `grouped-fork` arm is removed: from the `planningStrategy` knob's values (`scripts/resolve-knobs.mjs`,
`.claude-plugin/plugin.json`), from `scripts/plan-strategy.mjs` (`KNOBS` and the `fork` field of a decision), from
`scripts/plan-cost.mjs` (the `fork` choice, its session-tier drafter pricing and its planning rate), from the
benchmark's opt-in arms, and from `references/delegated-planning.md`. A stored `planningStrategy=grouped-fork` now
resolves to `auto` with the resolver's usual not-one-of warning. The value never shipped, so its record in
`docs/configuration/config-changelog.md` is edited in place. This ends the experiment the 2026-11-20 entry left
open, with the verdict **drop**.

**Why:** the user's call on the measured pairs (2026-11-22). Two entries ran both arms: the small
`on-device-browser-selection` (planning $ per task 1.48 grouped, 1.50 grouped-fork, both planned) and the medium
`implementer-stop-hold` (0.74 against 1.21, both executed). The fork never planned cheaper, and
`node scripts/cost-model-fit.mjs --rates .devcycle/plan-bench/passes` puts the two arms' medians at 1.11 and 1.36
(n = 2 each). A fork pays the cache-read price on the coordinator's prefix but cannot drop to the fast tier (spec
§7), and these pairs show no saving that offsets it. No large entry ran either arm, so the verdict rests on small
and medium cuts.

**Budgets:** `playbooks/planning-waves.md` loses two clauses and `references/delegated-planning.md` loses its
fork paragraph. On this branch alone the playbook's closure shrank to 72221; merged with the #454 resume recovery
(which grew it to 73817 on `dev`), it measures 73421, the figure below.

```text
budget: context-budget.json playbooks/planning-waves.md 73421
```

## 2026-11-21 — After an uncontrolled stop, transcripts are a scoped fallback (#454)

**Decision:** after a session ends uncontrolled, `scripts/recovery-inventory.mjs` renders each stage's
own resume owner and reads session transcripts only as a fallback, and only this run's own sessions:
a transcript is found by `sha256(sessionId)` against the run record's `session` rows, never any other
way. A transcript resolves an ambiguous step to re-verify (its call completed) or redo (its call was
still running, or the transcript is silent), and never to done. A missing or unreadable transcript
gives the label `unknown` and turns every ambiguous step into redo. `references/resume.md` owns the
recovery gate that shows the inventory in place of the not-ready question.

**Why:** a transcript line alone cannot prove an artifact is complete, and any other transcript may
be another cycle's. The gate's paragraph in `references/resume.md` raises every closure that reads it.

```text
budget: surface-budget.json surfaceTotal 7257
budget: context-budget.json commands/continue.md 78159
budget: context-budget.json commands/cycle.md 91900
budget: context-budget.json playbooks/receiving-review.md 127045
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 97829
```

## 2026-11-21 — Planning logs its post-draft steps (#454)

**Decision:** planning logs three more stage-log keys: `plan-assembled` (written by `plan-assemble.mjs --state`, with the
plan's hash, alongside the state's `plan:` row), `plan-repair-<n>` and `plan-gate`, and `checker-round-<n>` carries its
finding count. `scripts/plan-resume.mjs` reports a `next` step and a per-step status from them, and the planning resume
continues at that `next`.

**Why:** an uncontrolled stop after the drafts left no record of the assembly, the checker round, the repair or the gate,
so a resume could not tell a finished post-draft step from one cut off mid-way (#454).

```text
budget: surface-budget.json surfaceTotal 7246
budget: context-budget.json commands/continue.md 76988
budget: context-budget.json commands/cycle.md 90841
budget: context-budget.json playbooks/planning-waves.md 73817
budget: context-budget.json playbooks/receiving-review.md 125986
budget: context-budget.json playbooks/reviewing-the-branch.md 62954
budget: context-budget.json playbooks/scoping-the-request.md 38190
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 96770
budget: context-budget.json playbooks/verifying-on-device.md 68258
```

## 2026-11-21 — The interface lock checks consumers verbatim, and a pass's error is its worst replay's (#450)

**Decision:** `scripts/interface-lock.mjs` accepts a consumed code span only when it equals, whitespace collapsed, a
whole Produces item of the locked task or one of that item's code spans. The plan gate's `crossTask` leg
(`scripts/cross-task-check.mjs`) accepts any substring of the producer's joined Produces lines. The lock stays the
stricter of the two, because a drafter writes against it before the producer exists: a consumer that pins part of a
signature is drift the lock must catch then. The gate reads a finished plan, whose Produces prose embeds the spans.
`scripts/cost-model-fit.mjs` judges a pass by its worst replay, never by a median: the signed error of largest
magnitude, a tie going to the positive one, so misses of opposite sign cannot cancel into a pass that reads calibrated.

**Why:** the PR #474 branch review found the lock tightened in 4128c0b with no entry here, and the worst-replay rule
(863b99d) stated only in a code comment.

## 2026-11-21 — A re-logged `drafting-plan` row keeps `spent` (#450)

**Decision:** a **Switch strategy** or **Reduce scope** re-log of `drafting-plan` carries every field, `spent` included, so
`planningEstimate` keeps comparing the whole stage.

**Why:** a branch review found a re-log could drop `spent`, since a re-log replaces the earlier row and `planningEstimate`
then fell back to `est` alone.

**Budgets:** `playbooks/planning-waves.md` gains one clause.

```text
budget: context-budget.json playbooks/planning-waves.md 72617
```

## 2026-11-21 — `plan-strategy.mjs` prices a host-wrapped session model id as its bare id (#450)

**Decision:** `scripts/plan-strategy.mjs` prices `--sessionModel` through `canonicalModelId`, now exported from
`scripts/depth-bands.mjs`, so a `[1m]`, Bedrock or Vertex id prices like the bare id. An id still unpriced keeps the default
and warns, naming the id as given and its canonical form. The planning-waves Estimate step prints the output's `warnings`
with the figure.

**Why:** a branch review found the playbook passes the transcript's model verbatim, so a wrapped id silently priced a
1-task inline cut at 0.71 instead of 0.35 on the Opus default.

**Budgets:** `playbooks/planning-waves.md` gains one clause.

```text
budget: context-budget.json playbooks/planning-waves.md 72582
```

## 2026-11-21 — The handoff's `planning:` line is a true-end line, and the root README names the cost gate (#450)

**Decision:** `references/handoff.md` carries the `planning:` line only at the planning stage's true end, where
`plan-stats.mjs` prints it, and a mid-planning checkpoint block omits it, because the checkpoint cannot produce the line.
The line's `est` is the whole-stage estimate. The planning-waves docs page no longer says `estimate` and the task-cut
projection read one table: the bench's `estimate` reads the per-task rates and the projection reads the fitted role
parameters, so the two disagree until a benchmark pass fits one from the other.

**Why:** a branch review found the handoff rule unsatisfiable at a checkpoint and the one-table claim false, since on a
12-task cut of three-file tasks the bench estimate runs about 17 times the projection under `grouped`, about twice under
`grouped-fork`, and 0.7 to 1.3 times under `inline` and `checkpointed`.

**Budgets:** `references/handoff.md` gains two lines, and every closure citing it carries them.

```text
budget: surface-budget.json surfaceTotal 7242
budget: context-budget.json commands/continue.md 76960
budget: context-budget.json commands/cycle.md 90316
budget: context-budget.json playbooks/executing-waves.md 122668
budget: context-budget.json playbooks/finishing-the-cycle.md 53948
budget: context-budget.json playbooks/planning-waves.md 72481
budget: context-budget.json playbooks/receiving-review.md 125958
budget: context-budget.json playbooks/reviewing-the-branch.md 62457
budget: context-budget.json playbooks/scoping-the-request.md 37693
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 96742
budget: context-budget.json playbooks/taking-the-fast-path.md 55436
budget: context-budget.json playbooks/verifying-on-device.md 67761
budget: context-budget.json playbooks/writing-the-findings-document.md 68536
budget: context-budget.json references/handoff.md 12313
```

## 2026-11-21 — The planning estimate covers the whole stage, and the projection prices the session's own model (#450)

**Decision:** the cut logs `spent`, the planning dollars already spent, beside `est` in the `drafting-plan` row, read by
`plan-stats.mjs spent` through the same `planningActual` the handoff uses. `planningEstimate` returns `est + spent`, so the
`plan-stats` row's `estUsd` compares like with like with the actual; a row with no `spent` keeps `est` alone. The budget
question still gates `projection.usd`, the projected cost of the remaining planning. `plan-strategy.mjs` takes
`--sessionModel <id>`, which the playbook reads from `depth-probe.mjs --json`, and prices the coordinator and fork
drafters on it; an id `pricing.mjs` does not price keeps the default and adds a `warnings` entry.

**Why:** the projection prices only the draft, merge and check dispatches, while the actual holds the feasibility,
research and spike spend before the cut, so the error was biased negative by that sunk cost and the calibration bound
could only pass by fitting constants that absorb it. The session model was fixed at Opus 5.5 whatever the session ran.

**Budgets:** the playbook's cut step gains two lines, and every closure citing it carries them.

```text
budget: surface-budget.json surfaceTotal 7240
budget: context-budget.json commands/cycle.md 90144
budget: context-budget.json playbooks/planning-waves.md 72309
budget: context-budget.json playbooks/reviewing-the-branch.md 62285
budget: context-budget.json playbooks/scoping-the-request.md 37521
budget: context-budget.json playbooks/verifying-on-device.md 67589
```

## 2026-11-20 — Planning prints its projected cost, asks over a budget and can clear mid-stage (#450)

**Decision:** at the task cut, planning prints `plan-strategy.mjs`'s `projection` and whether it is calibrated.
Under Decision D2, when `planningBudgetUSD` is above 0 and the projection exceeds it, planning asks proceed,
switch strategy or reduce scope, and labels the figure uncalibrated until `isCalibrated` holds. Under Decision D10,
`checkpointed` (and `inline` once) offers a mid-stage clear at the over-budget band, with the
`Session ended mid-planning: group <k> of <m>` handoff, and resumes from `plan-resume.mjs`. Under Decision D8, the
planning handoff carries `plan-stats.mjs`'s `planning:` line.

**Why:** spec §9.10 makes the cost of planning visible before it is spent and lets a long planning stage end cleanly
instead of degrading at the context ceiling. The resume reads only the disk (D9): the stage log, the work files and
the task files, never the transcript.

**Budgets:** the playbook gains one section, and `references/handoff.md` a fourth first-field label and the
`planning:` line, which every closure citing `references/handoff.md` carries.

```text
budget: surface-budget.json surfaceTotal 7238
budget: context-budget.json commands/continue.md 76788
budget: context-budget.json commands/cycle.md 90092
budget: context-budget.json playbooks/executing-waves.md 122496
budget: context-budget.json playbooks/finishing-the-cycle.md 53776
budget: context-budget.json playbooks/planning-waves.md 71966
budget: context-budget.json playbooks/receiving-review.md 125786
budget: context-budget.json playbooks/reviewing-the-branch.md 62233
budget: context-budget.json playbooks/scoping-the-request.md 37469
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 96570
budget: context-budget.json playbooks/taking-the-fast-path.md 55264
budget: context-budget.json playbooks/verifying-on-device.md 67537
budget: context-budget.json playbooks/writing-the-findings-document.md 68364
budget: context-budget.json references/handoff.md 12141
```

## 2026-11-20 — `references/resume.md` names the planning resume position (#450)

**Decision:** `references/resume.md` § Resuming at the recorded stage gains one sentence that runs
`scripts/plan-resume.mjs` at `stage: planning`, so a session cleared mid-planning resumes from the printed
position instead of a transcript.

**Why:** golden-path C3 leg 3 requires every CLI script to be invoked from the surface, and the resume path is where
the position is read.

**Budgets:** the sentence adds three lines to the runtime surface and bytes to every closure that reads
`references/resume.md`.

```text
budget: surface-budget.json surfaceTotal 7209
budget: context-budget.json commands/continue.md 76444
budget: context-budget.json commands/cycle.md 89599
budget: context-budget.json playbooks/receiving-review.md 125475
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 96259
```

## 2026-11-20 — `planningBudgetUSD` sets a dollar ceiling on planning (#450)

**Decision:** Decision D5 adds a twentieth knob, `planningBudgetUSD`: a `number` userConfig whose default `0`
means no budget. It resolves through the new `usd` kind in `scripts/resolve-knobs.mjs`, and it is not `live`, so
`--compare` reports a mid-cycle change as drift, as it does for `planningStrategy`.

**Why:** the projected-cost gate (spec §9.10) asks only when a budget is set, and a plain `number` keeps the
loader accepting the manifest (the 0.17.0 `integer` rejection).

**Budgets:** each entry command grows by one resolver line and `references/config.md` by one roster row, which every
closure citing it carries, and `commands/continue.md` passes its 186-line ceiling.

```text
budget: surface-budget.json surfaceTotal 7206
budget: surface-budget.json commandMax 187
budget: context-budget.json commands/continue.md 76251
budget: context-budget.json commands/cycle.md 89406
budget: context-budget.json commands/learn.md 17884
budget: context-budget.json commands/maintain.md 19063
budget: context-budget.json commands/onboard.md 18172
budget: context-budget.json commands/reconcile.md 25609
budget: context-budget.json commands/review.md 26239
budget: context-budget.json commands/verify.md 25337
budget: context-budget.json playbooks/executing-waves.md 122152
budget: context-budget.json playbooks/finishing-the-cycle.md 53465
budget: context-budget.json playbooks/learning-from-sessions.md 66847
budget: context-budget.json playbooks/maintaining-the-repo.md 68902
budget: context-budget.json playbooks/onboarding-a-repo.md 31715
budget: context-budget.json playbooks/reviewing-the-branch.md 61773
budget: context-budget.json playbooks/verifying-on-device.md 67077
budget: context-budget.json references/config.md 15242
```

## 2026-11-20 — Phase 2b ships without its benchmark pass (#443, #447)

**Decision:** Decision D9: Phase 2b merges with no paid `plan-bench` pass of the `grouped` or `grouped-fork`
arm. The P3 and P4 bars, the "P10 not worse" check, the P1–P12 deltas and the tuned decision-table thresholds
are therefore unmeasured. The `grouped-fork` verdict (keep, drop or promote) is not recorded either: the arm
exists as an experimental `planningStrategy` value and benchmark arm, but no run has judged it. The k ≤ 3 cap,
the 150k per-drafter input cap, the ceil(N/3) drafter cap and the 4-drafter concurrency limit remain the initial
values Decision D7 names.

**Why:** the user declined the spend at the finish stage. The cheapest useful pass was about $83 estimated for
`grouped` alone against the existing status-quo and inline baselines, and Phase 1's real grouped-4 run came in
at about 2.5× its estimate.

**How to apply:** a later phase or a follow-up run `node scripts/plan-bench.mjs` with `--arms grouped,grouped-fork`
(budget above the default $150 for all three entries), records the deltas and verdict in a new entry here, and
adjusts the `scripts/plan-strategy.mjs` thresholds. Until then `planningStrategy=auto` should be read as
untuned for wide cuts.

## 2026-11-20 — The blast-radius gate matches a changed non-code file by its last two path segments (#443, #447)

**Decision:** Decision D8: `referenceToken` in `scripts/blast-radius-check.mjs` matches a changed non-code file by
its written-out `<parent>/<basename>` path rather than its bare basename. A same-directory reference
(`"./a.txt"`) and a path built in pieces (`join(root, "references", "x.json")`) are no longer flagged, an accepted
miss. `--scan` still matches by basename. The `referencerRepo` fixture in `tests/unit/plan-check.test.mjs` moved
from `"./a.txt"` to `"../src/a.txt"` to keep passing; no test pins the accepted miss yet.

**Why:** a bare basename such as `README.md` or `index.json` collides across directories, so the gate flagged
code that named an unrelated file of the same name, and each false positive cost a Files-block edit or an override.

**Budgets:** the `planning-waves.md` figure also carries the branch-review prose fixes to its `plan-stats --strategy`
list and its `split` wording.

```text
budget: context-budget.json playbooks/planning-waves.md 69077
```

## 2026-11-20 — Planning decision table, grouped drafting and the interface lock (#443, #447)

**Decision:** Decision D2: `auto` runs a decision table, `scripts/plan-strategy.mjs`, once the task cut exists.
A cut of at most 12 tasks, or at most 30 weight points, drafts inline; above 25 tasks planning suggests splitting
the spec; otherwise a cut with coupling at or above 0.5, or width below 3, drafts `checkpointed`, and a wide,
loosely coupled one drafts `grouped`, unless grouping would need more than `ceil(N/3)` drafters, which makes it
`checkpointed`. Decision D3: `checkpointed` drafts inline in one segment per wave group, logs `plan-group-<k>` as
each segment's tasks are written, and never clears; Phase 3 adds the clear. Decision D7: the token profile, the
150k per-drafter input cap, k ≤ 3 and at most 4 concurrent drafters are initial values in
`scripts/plan-strategy.mjs`, which the benchmark pass tunes and records here. `grouped-fork` is an experimental
`planningStrategy` value and benchmark arm: its result is recorded in this log whichever way it goes, once the
benchmark pass has run.
Decision D5: a group packs the tasks of one wave, because a wave's tasks are file-disjoint and
dependency-free; what a task consumes from an earlier wave reaches its drafter by the interface lock
(`scripts/interface-lock.mjs`), which also makes a drafter return an `interface-delta` for a pin it cannot hold.
Decision D6: the edge checker is one fast-tier dispatch per batch of at most 8 producer→consumer pairs
(`plan-assemble.mjs edges --batch`), never escalated for Files above 5; the scripted legs cover Files.

**Why:** Plan A's medium replay: seven drafters alone made P3 1.0. The decision table keeps small cuts inline and
groups only wide, loosely coupled ones. Four checker dispatches all escalated to the session tier, $2.12 against $0.06.

**Budgets:**

```text
budget: surface-budget.json surfaceTotal 7197
budget: context-budget.json commands/cycle.md 89273
budget: context-budget.json commands/learn.md 17751
budget: context-budget.json commands/maintain.md 18930
budget: context-budget.json commands/onboard.md 18039
budget: context-budget.json commands/reconcile.md 25476
budget: context-budget.json commands/review.md 26106
budget: context-budget.json commands/verify.md 25204
budget: context-budget.json playbooks/executing-waves.md 122078
budget: context-budget.json playbooks/finishing-the-cycle.md 53391
budget: context-budget.json playbooks/maintaining-the-repo.md 68828
budget: context-budget.json playbooks/onboarding-a-repo.md 31641
budget: context-budget.json playbooks/planning-waves.md 68816
budget: context-budget.json playbooks/reviewing-the-branch.md 61699
budget: context-budget.json playbooks/scoping-the-request.md 37009
budget: context-budget.json playbooks/taking-the-fast-path.md 54953
budget: context-budget.json playbooks/verifying-on-device.md 67003
budget: context-budget.json references/config.md 15168
budget: context-budget.json references/model-routing.md 10584
```

## 2026-11-20 — P9 counts rework, not re-runs; plan-stats records the non-test fence share (#443, #447)

**Decision:** Decision D3: `plan-stats` records `nonTestFenceShare` beside `fenceShare`. P8's fence share
exempts a red-green task's failing-test fences, which the contract mandates. The `proportion` leg warns
above 20% and fails above 30% on the non-test share; the byte ratio stays at 5× and 8×. The gross share is
still recorded. P8's bar reads the non-test share at 20%, and a row recorded before this change is judged
on its gross share at 30%. Decision D4: P9 counts a planning `gate-ran` fail once per plan text. Every
`gate-ran` event carries `planDigest`, and a fail whose `planDigest` and failing legs equal the previous
planning `gate-ran` event's is a re-run, not rework.

**Why:** both Phase 2a medium arms' first two gate fails were one identical re-run 8–12 seconds apart, so
P9's `fails <= 2` bar charged a plan for running the same check twice.

**Budgets:**

```text
budget: context-budget.json commands/continue.md 76207
budget: context-budget.json commands/cycle.md 89132
budget: context-budget.json playbooks/executing-waves.md 122067
```

## 2026-11-20 — P8 measures non-test code fences (#443, #447)

**Decision:** Decision D3: the `proportion` leg of `scripts/plan-check.mjs` measures the non-test
code-fence share, which is the gross share less every exempt fence. A fence is exempt when it sits in a
`red-green` task, its info word names a programming language, and the lines between its fence lines read
as a test. The leg warns above 20% and fails above 30% on that share; the byte ratio stays at 5× and 8×.
The gross share is still recorded. P8's bar reads the non-test share at 20%, and a row recorded before
this change is judged on its gross share at 30%.

**Why:** failing-test fences are 26–29 points of a contract-compliant medium plan's 39% share, so the
gross 30% and 45% figures cannot be met by a plan that follows the 2a rule. The spike evidence is local
and cited by name only: `.devcycle/plan-work/0537d39d2097d3b6/spikes/1.md`.

**Supersedes:** the Contract-only plans entry's initial 5× / 30% warn and 8× / 45% fail figures, the
share part only.

**Budgets:**

```text
budget: context-budget.json playbooks/planning-waves.md 66184
```

## 2026-11-19 — Contract-only plans: the 0.32.0 full-code default reversed (#446, #448)

**Decision:** a plan pins the contract, not the implementation. A `red-green` task pins its full
`**Interfaces:**` block, its complete failing test code in a fenced block and its exact gate commands
with expected red and green output; its implementation steps are prose. `**Detail:** code-pinned —
<reason>` opts a task into a full implementation body, and `interface-pinned — <reason>` stays accepted
as the older form of the default (spec §9.1). A plan no longer has every fenced block prototyped, a run
marker (`(verified:)` or `(unrun:)`) on each fence, or the `briefFacts` marker check; execution proves
pinned test code red, then green. The `proportion` leg of `scripts/plan-check.mjs` warns above 5× the
spec's bytes or 30% code fences and fails above 8× or 45% unless a `- Proportion override: <reason>` line
says why; those figures are initial, to be tuned in Phase 2b. After assembly a fast-tier edge checker runs
once per producer→consumer pair, reading only the two task files and `pack.md`. A finding goes back to its
task's drafter by `SendMessage` and never to a fresh dispatch (patch, not redraft), and one checker round
plus one repair round is the cap, after which residual findings go to the user. Decision D2: a checker
dispatch's description is `plan-checker: round <n> — Task <p> → Task <c>`, the dispatch sensor writes
`round` on its `agent-cost` row, and doctor's P9 counts distinct rounds. Decision D3: the edge checker runs
on the delegated path only; an inline coordinator relies on the `crossTask` leg.

**Why:** the full-code default made the plan larger than the work it described, and prototyping every
block cost more than the implementer's own red and green proves (#446, #448).

**Supersedes:** the 0.32.0 rule that every plan step carries its implementation code and every fenced
block a run marker.

P1–P12 deltas: Phase 2a benchmark pass, 2026-11-20, same corpus and arms as `phase1-baseline`, run on
this branch's tip (the medium inline replay hit the weekly usage limit and was re-run alone). Baseline →
Phase 2a:

| Entry · arm | P1 $/task | P3 disp/task | P4 p95 depth | P8 bytes×/fence | P9 gate fails/rounds | P11 min/task |
| --- | --- | --- | --- | --- | --- | --- |
| small · status-quo | 1.23 → 0.83 | 0.33 → 0.25 | 115904 → 65377 | 4.06/27% → 3.33/16% | 7/0 → 1/0 | 5.5 → 4.3 |
| small · inline | 1.25 → 0.84 | 0.25 → 0.25 | 84508 → 49756 | 4.00/29% → 3.74/16% | 4/0 → 3/0 | 3.8 → 4.9 |
| medium · status-quo | 2.00 → 1.97 | 1.29 → 1.71 | 149164 → 106409 | 7.77/48% → 6.50/39% | 10/1 → 5/1 | 5.2 → 4.1 |
| medium · inline | no baseline (errored) → 0.97 | n/a | n/a | 3.80/39% | 5/0 | 2.9 |

P2, P5 and P10 are unmeasured: both medium replays stopped at the leg cap before execution finished, and
P10 read 0 attributed defects with nothing to attribute. **The exit bars are met only on the small entry.**
The P8 fence-share bar (≤ 30%) and the P9 gate-fail bar (≤ 2) are missed on both medium arms, and P8's
byte bar (≤ 5×) on the medium status-quo arm. The medium status-quo arm's P3 rose (more dispatches per task,
consistent with the added edge checkers), and the small inline arm's P9 (3 gate fails) and P11 got worse. These
misses carry into Phase 2b, whose tuning of the `proportion` leg's figures and of the gate legs is where they
get addressed.

**Budgets:**

```text
budget: context-budget.json commands/continue.md 76096
budget: context-budget.json commands/cycle.md 89021
budget: context-budget.json playbooks/maintaining-the-repo.md 68826
budget: context-budget.json playbooks/planning-waves.md 66128
budget: context-budget.json playbooks/reviewing-the-branch.md 61535
budget: context-budget.json playbooks/scoping-the-request.md 36873
budget: context-budget.json playbooks/taking-the-fast-path.md 54943
budget: context-budget.json playbooks/verifying-on-device.md 66849
budget: context-budget.json references/model-routing.md 10574
budget: surface-budget.json surfaceTotal 7163
```

## 2026-11-19 — Per-task plan work files and the assembler (#448)

**Decision:** while planning, on every path, each task is its own work file,
`.devcycle/plan-work/<run id>/tasks/task-<n>.md`, beside `plan-header.md` and `dispatch-map.md`.
`scripts/plan-assemble.mjs` assembles the plan from them and fails on a missing or duplicate task id,
replacing the shell concatenation of `drafts/task-<n>.md`. The task file is canonical while planning,
so a later change goes into it and the plan is re-assembled; the assembled plan keeps the shape
`playbooks/executing-waves.md` reads.

**Why:** a plan cut from per-task files gives a repair pass one file per task and the merge a check on
ids that concatenation never made (#448).

**Budgets:**

```text
budget: context-budget.json commands/cycle.md 88838
budget: context-budget.json playbooks/planning-waves.md 64754
budget: context-budget.json playbooks/reviewing-the-branch.md 61394
budget: context-budget.json playbooks/scoping-the-request.md 36811
budget: context-budget.json playbooks/verifying-on-device.md 66787
budget: surface-budget.json surfaceTotal 7144
```

## 2026-11-19 — Phase 1 review fixes, round 2: the drafter's stop and the plan header

**Decision:** a drafter that cannot hold a pinned interface returns a summary line beginning
`stopped: <what pin cannot hold>` and writes no draft; the coordinator, who owns Interfaces, decides
the pin and re-dispatches that task or drafts it inline, and the merge splices only drafts that exist
and does not proceed while a dispatched task has none. This is deliberately not Phase 2b's
`interface-delta:` protocol (spec §9.4): no lock, no deltas, no keyword beyond `stopped:`. The
drafter-tier sentence in `references/delegated-planning.md` now defers to
`references/model-routing.md` § Planning dispatches and § Model tiers instead of restating a narrower
subset of the table. The plan header gets its own work file, `plan-header.md`, written once by the
coordinator before it dispatches drafters, so the drafter brief's by-path reference and the
`## Quality Constraints` section its `**Quality constraints:**` ids cite have a file to point at.
`agents/plan-drafter.md` also gains the `output.md` report line its sibling agents carry.

**Why:** the round 2 branch review found the drafter's stop had no reader, the tier sentence
contradicted the routing table, and the brief named a plan header no work-file list contained.

**Budgets:**

```text
budget: context-budget.json playbooks/planning-waves.md 64088
budget: surface-budget.json surfaceTotal 7139
```

## 2026-11-19 — Phase 1 review fixes: planning model line and checker tier

**Decision:** a planning dispatch records no `outcome=model … (planning: <role>)` ledger line, which
departs from spec §9.5 bullet 1: `.devcycle/ledger.md` is created by `playbooks/executing-waves.md`,
after planning, a planning dispatch has no task id, and `references/ledger.md`'s event line does not
define the two strings. Its audit record is its `agent-cost` run-record row (`model`, `explicitModel`),
which doctor's tier-fit check already reads. The Phase 1 checker stays routed fast: it reviews the whole
merged plan, where spec §9.5's "unless the edge crosses Files > 5" escape belongs to Phase 2a's
cross-task edge checker, but §9.5 classifies the checker role as fast and doctor's tier-fit rule keys on
role. The escape and the per-edge scope arrive with Phase 2a; the benchmark's P7 bar is where a quality
loss from this choice would show, and a loss reopens it. The Quality-constraints line rule moves into
`references/plan-task-format.md`, `agents/plan-drafter.md` drops the `interface-delta:` protocol
until Phase 2b (spec §9.4) has a consumer for it, and the coordinator sets a drafter's tier from the
task cut it holds.

**Why:** the Phase 1 branch review found the drafter could not read the Quality-constraints rule it was
told to follow, the model line had no writer or reader, and `interface-delta:` had no coordinator rule.

**Budgets:**

```text
budget: context-budget.json playbooks/planning-waves.md 63490
budget: surface-budget.json surfaceTotal 7128
```

## 2026-11-19 — Planning names its models and runs spikes as capped fast-tier `Explore`

**Decision:** `references/model-routing.md` gains § Planning dispatches: every planning dispatch
names its model, a session-tier one the orchestrator's own id, at the tier its table assigns (research,
spike and checker fast; a drafter fast only for an interface-pinned task with Files ≤ 5). Spikes run
as `Explore` and return at most fifteen lines, which the coordinator persists; an unknown that only
needs reading rides the research dispatch. Drafters read a context pack of about 8k tokens,
`.devcycle/plan-work/<run id>/pack.md`, written stable content first. The "fifth of the price"
figure gives way to `scripts/pricing.mjs`, and `references/ledger.md` documents `agent-cost`'s
`sourcePrints` and `reads`.

**Why:** planning dispatches inherited the session model, or a configured default subagent model,
and spikes ran as `general-purpose` at the session tier (#444, #406; spec §9.5, §9.7). The section
sits in `references/model-routing.md`, which seven closures read, so each of them grows by its bytes;
`playbooks/planning-waves.md` section-reads it for the repo-research dispatch, and
`references/delegation.md` § Research dispatches, in eight closures, excepts planning dispatches
from its omit-the-override rule.

**Budgets:**

```text
budget: context-budget.json commands/continue.md 75975
budget: context-budget.json commands/cycle.md 88750
budget: context-budget.json playbooks/executing-waves.md 122013
budget: context-budget.json playbooks/learning-from-sessions.md 66781
budget: context-budget.json playbooks/maintaining-the-repo.md 68749
budget: context-budget.json playbooks/planning-waves.md 62924
budget: context-budget.json playbooks/receiving-review.md 125362
budget: context-budget.json playbooks/reviewing-code.md 103944
budget: context-budget.json playbooks/reviewing-the-branch.md 61308
budget: context-budget.json playbooks/scoping-the-request.md 36723
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 96225
budget: context-budget.json playbooks/taking-the-fast-path.md 54866
budget: context-budget.json references/delegation.md 12832
budget: context-budget.json references/model-routing.md 10497
budget: surface-budget.json surfaceTotal 7121
```

## 2026-11-19 — Planning drafters run as `devcycle:plan-drafter`

**Decision:** delegated planning dispatches its drafters as the new `devcycle:plan-drafter` agent
(tools Read, Grep, Glob, Bash, Write; no model pin), which reads the context pack, the plan header and
`references/plan-task-format.md`, never `playbooks/planning-waves.md`, and writes only its own draft
files. It is not in `GUARDED_AGENT_TYPES`: the git guard denies `git worktree add`, which prototyping
needs, so the agent forbids staging, committing and pushing in its own text until Phase 2a drops
prototyping.

**Why:** a general-purpose drafter loaded the whole playbook and its closure for one task's rules;
a named agent with a narrow reading list lowers each drafter's startup floor (#445; spec §9.3
"Drafter agent").

**Budgets:**

```text
budget: context-budget.json playbooks/planning-waves.md 60784
budget: surface-budget.json surfaceTotal 7085
```

## 2026-11-19 — Brainstorm persists the spec reviewer's confirmed claims

**Decision:** after `devcycle:spec-reviewer`'s last pass, `commands/cycle.md` step 4 writes the
reviewer's Verified list to `.devcycle/spec-verified.md` and stamps it through `spec-claims.mjs write`;
the reviewer's Verified entries take the one-line shape `parseVerified` reads. The reviewer stays
read-only: the coordinator writes both files.

**Why:** planning's feasibility gate re-verified every claim the reviewer had just confirmed (#445;
spec §9.7).

**Budgets:**

```text
budget: context-budget.json commands/cycle.md 88590
budget: surface-budget.json surfaceTotal 7057
```

## 2026-11-19 — Planning splits its drafter rules into `references/plan-task-format.md`

**Decision:** `playbooks/planning-waves.md` keeps the coordinator's work (feasibility gate, Quality
Constraints, the cut, the strategy choice, the Dispatch Map, the handoff); the task block, the three
per-task declaration lines, Files derivation, No placeholders and the per-task checks move to the new
`references/plan-task-format.md`, which whoever drafts reads. Self-review item 8's description of the
plan-check legs moves into `plan-check.mjs --help`, single-section citations become `read-section.mjs`
reads, and the feasibility gate starts from `spec-claims.mjs check`.

**Why:** a drafter needs the task rules, never the coordinator's playbook, and the planning closure
carried whole references for one section each (#445; spec §9.3, budget target ≤ 70 KB).

**Budgets:**

```text
budget: context-budget.json playbooks/planning-waves.md 60860
budget: context-budget.json playbooks/maintaining-the-repo.md 67297
budget: surface-budget.json surfaceTotal 7053
```

## 2026-11-19 — The planning benchmark replays headless, answers gates by resuming, and clones

**Decision:** `scripts/plan-bench.mjs` replays a gitignored corpus of specs through headless
`claude -p` planning, once per `planningStrategy` arm, and scores each replay with doctor's own
P1–P12 rubric. It answers each gate from a per-entry answer file by resuming the session the gate
ended, cuts a scratch **clone** at the entry's base rather than a worktree, prints its estimate
first, refuses a pass past `--budget` (default $150), and launches nothing without the go-ahead
token of the estimate the user approved. Spec §9.9 left the harness's name and docs page to the
builder; the user chose both, and the clone. The default budget stays at the user's $150 per pass and the
estimate keeps the upper ends of #442's rates, so a pass of one small, one medium and one large entry at
default sizes ($172.60) is refused at the default: it takes a smaller corpus or an explicit `--budget`
above the target, which only the user decides. `run` never starts in a driven session.

**Why:** a 2026-11-19 spike (`docs/platform-notes.md` § (r)) showed `AskUserQuestion` is absent under
`-p`, that a gate ends the session as result text, that `--resume` continues it, and that a
`--settings` `pluginConfigs` override reaches a `--plugin-dir` load, so a replay can force its arm
through the real knob channel. A worktree shares the source repo's refs, so a replay's execution leg
would cut branches in the user's checkout; a clone cannot. The 0.32.2 external baseline will not be
imported, so the status-quo arm run here is the baseline.

**Supersedes:** the spec's "cut a scratch worktree at `baseSha`" (§9.9) and its external-baseline
import (§9.9, §11).

## 2026-11-19 — The planning playbook honours `planningStrategy`

**Decision:** `playbooks/planning-waves.md` § Delegated planning reads `planningStrategy` off the
`knobs:` line: `inline` never trips the per-task drafter threshold, and `auto` and `status-quo`
apply both thresholds as written. The spike threshold is untouched, since a spike settles
feasibility rather than drafting.

**Why:** the knob is only an arm if the stage that drafts reads it; the benchmark's inline arm is
otherwise indistinguishable from status-quo on any plan of five or more tasks.

**Budgets:** two lines, 201 bytes, in the playbook and its closure.

```text
budget: surface-budget.json surfaceTotal 7043
budget: context-budget.json playbooks/planning-waves.md 90741
```

## 2026-11-19 — `planningStrategy` forces the planning stage's drafting arm

**Decision:** a nineteenth knob, `planningStrategy` (`auto` | `status-quo` | `inline`, default `auto`),
resolved like every other knob through `scripts/resolve-knobs.mjs` and passed by every entry command.
`status-quo` keeps the delegation thresholds, `inline` never fans out per-task drafters, and `auto`
is `status-quo` until the planning decision table (spec §8, Phase 2b) gives it a meaning of its own.

**Why:** the planning benchmark (#449) compares arms like for like, so a replay must be able to force
one; spec §8 names the knob. Only the two arms that exist as behaviour are accepted, so no value
promises an arm that is not built; later phases add theirs with a config-changelog record.

**Budgets:** each entry command grows by one resolver line and `references/config.md` by one roster
row, which every closure citing it carries; `commands/continue.md` passes its 185-line ceiling.

```text
budget: surface-budget.json surfaceTotal 7041
budget: surface-budget.json commandMax 186
budget: context-budget.json commands/continue.md 75815
budget: context-budget.json commands/cycle.md 88333
budget: context-budget.json commands/learn.md 17746
budget: context-budget.json commands/maintain.md 18925
budget: context-budget.json commands/onboard.md 18034
budget: context-budget.json commands/reconcile.md 25471
budget: context-budget.json commands/review.md 26101
budget: context-budget.json commands/verify.md 25199
budget: context-budget.json playbooks/executing-waves.md 120401
budget: context-budget.json playbooks/finishing-the-cycle.md 53386
budget: context-budget.json playbooks/learning-from-sessions.md 66658
budget: context-budget.json playbooks/maintaining-the-repo.md 67280
budget: context-budget.json playbooks/onboarding-a-repo.md 31636
budget: context-budget.json playbooks/planning-waves.md 90540
budget: context-budget.json playbooks/receiving-review.md 123910
budget: context-budget.json playbooks/reviewing-code.md 102492
budget: context-budget.json playbooks/reviewing-the-branch.md 59979
budget: context-budget.json playbooks/verifying-on-device.md 66699
budget: context-budget.json references/config.md 15163
```

## 2026-11-19 — An inline plan's research dispatch opens with `plan-research: `

**Decision:** `playbooks/planning-waves.md` § Reuse before rebuild says the repo-research dispatch's
`description` opens with `plan-research: `, so an inline plan, which never reads
`references/delegated-planning.md`, still gets a role on its `agent-cost` row.

**Why:** the prefix was stated only in the delegated-planning reference, read past a delegation
threshold; an inline run's only planning dispatch carried no role, so doctor listed a `no-role` gap
and rubric P12 could never pass on the baseline Phase 0 measures.

**Budgets:** the playbook grows by one sentence, one line and 120 bytes; its closure and the runtime
surface carry it.

```text
budget: surface-budget.json surfaceTotal 7032
budget: context-budget.json playbooks/planning-waves.md 90429
```

## 2026-11-19 — The agent-cost row says why a cost is unknown

**Decision:** an `agent-cost` row whose `usd` is null carries an optional `measurement` naming the
reason (`unpriced-model:<id>`, `no-priced-turns`, `missing-transcript`,
`earlier-row-unpriced`), and doctor's sensor-gap list reports it as `null-usd:<measurement>`.

**Why:** the branch review found a null cost indistinguishable from a model with no price row, while
the spec asks for sensor gaps with a cause.

**Budgets:** the `agent-cost` row description in `references/ledger.md` grows by the field, which
every closure that cites the ledger carries.

```text
budget: context-budget.json commands/continue.md 75758
budget: context-budget.json commands/cycle.md 88165
budget: context-budget.json playbooks/executing-waves.md 120290
```

## 2026-11-18 — Planning dispatches name their role

**Decision:** every planning-stage dispatch opens its `description` with `plan-<role>: `, one of
spike, research, drafter, checker or repair, and the dispatch sensor copies that role onto the
agent's `agent-cost` row.

**Why:** doctor's Planning breakdown prices planning by role; a description prefix needs no new
hook input and costs one sentence in `references/delegated-planning.md`.

**Budgets:** `references/delegated-planning.md` grows by that sentence, which
`playbooks/planning-waves.md` carries through its citation.

```text
budget: surface-budget.json surfaceTotal 7031
budget: context-budget.json playbooks/planning-waves.md 90309
```

## 2026-11-18 — Planning's handoff records the plan's shape

**Decision:** the planning handoff runs `scripts/plan-stats.mjs`, which appends one `plan-stats`
run-record row: spec and plan bytes, fenced-code share, task and wave counts, strategy, drafter count,
subagent dollars and the spec-review result.

**Why:** the planning-stage overhaul (#442) is weighed against these figures, and a CLI that no surface
invokes is dead code to the golden-path check, so the script and its one caller land together.

**Budgets:** the handoff paragraph of `playbooks/planning-waves.md` grows by its invocation.

```text
budget: surface-budget.json surfaceTotal 7027
budget: context-budget.json playbooks/planning-waves.md 89864
```

## 2026-11-18 — The run record carries planning cost and plan-shape telemetry

**Decision:** the run record gains an `agent-cost` kind (one row per released `SubagentStop`, with
per-agent token and dollar deltas), a `plan-stats` kind (one row at the planning handoff), a `legs`
field on the `gate-ran` event naming the failing plan-check legs, and the `plan-defect` culprit for an
execution task traced to plan content.

**Why:** planning's cost and shape were unmeasured, so a plan that was expensive to draft or that
later blocked execution could not be told apart from one that was cheap and sound.

**Budgets:** `references/ledger.md` § The run record gains two rows, which every closure that cites it
carries. The figures below are the new ceilings.

```text
budget: surface-budget.json surfaceTotal 7024
budget: context-budget.json commands/continue.md 75618
budget: context-budget.json commands/cycle.md 88025
budget: context-budget.json playbooks/executing-waves.md 120150
```

## 2026-11-17 — The `single` review engine runs one reviewer per lens (#438)

**Decision:** `reviewDepth=single` dispatches one fresh-context `devcycle:red-team-reviewer` per lens,
in parallel, then one refutation reader over every lens's findings. In the branch-review stage each
lens's result goes to the round directory the panel already uses, through
`workflows/lib/result-store.js`, which both engines now share, and `scripts/lens-results.mjs` names
the lenses a stopped round still needs. The engine line stays `single`, so old and new run records
read alike; `scripts/doctor.mjs` tells the two apart by plugin version. This supersedes the
2026-10-30 entry's "The `single` engine keeps no per-lens result, so a stop there re-runs the round."

**Why:** one reader holding every lens charter spread its attention thin, carried what it found early
into the later lenses, and left nothing to resume, and `single` is the default engine at `lean` and
`standard` (#438). The two engines now differ in fan-out per lens, not in whether the lenses are
independent: `single` costs one reviewer per lens plus one refutation reader.

**Budgets:** `playbooks/reviewing-code.md` § 3 grows by the fan-out, the result-file steps and the
per-return backstop, and the cost sentence in `references/config.md` reaches every closure that
cites it. The figures below are the new ceilings.

```text
budget: surface-budget.json surfaceTotal 7022
budget: context-budget.json commands/cycle.md 87381
budget: context-budget.json commands/learn.md 17578
budget: context-budget.json commands/maintain.md 18757
budget: context-budget.json commands/onboard.md 17866
budget: context-budget.json commands/reconcile.md 25303
budget: context-budget.json commands/review.md 25933
budget: context-budget.json commands/verify.md 25031
budget: context-budget.json playbooks/executing-waves.md 119506
budget: context-budget.json playbooks/finishing-the-cycle.md 53275
budget: context-budget.json playbooks/learning-from-sessions.md 66547
budget: context-budget.json playbooks/maintaining-the-repo.md 67169
budget: context-budget.json playbooks/onboarding-a-repo.md 31525
budget: context-budget.json playbooks/planning-waves.md 89499
budget: context-budget.json playbooks/receiving-review.md 123799
budget: context-budget.json playbooks/reviewing-code.md 102381
budget: context-budget.json playbooks/reviewing-the-branch.md 59868
budget: context-budget.json playbooks/verifying-on-device.md 66588
budget: context-budget.json references/config.md 15052
```

## 2026-11-13 — The on-device driver picks the browser on this computer, and asks only when it cannot (#421)

**Decision:** `agents/on-device-driver.md` grants `list_connected_browsers`, `select_browser` and
`switch_browser`. When the first navigation fails, or a browser tool reports several connected
browsers with none selected, the driver lists them and selects the single one with
`onThisComputer: true`; with no such browser, several, or an `inUse` browser already on this
computer, it returns `blocked` carrying the list, and `playbooks/verifying-on-device.md` step 2 asks
the user once and re-dispatches the driver with the chosen `deviceId` or a confirmation-screen request.
The browser guard is unchanged: every `mcp__claude-in-chrome__*` call stays the driver's alone.

**Why:** with Claude in Chrome connected on several machines, the extension can route the driver to a
browser that cannot reach the dev server's `127.0.0.1`, and nothing in the stage could recover (#421).
The tool's own description says to ask the user and never pick one; auto-selecting the single browser
on this computer narrows that on purpose, because the dev server listens only on this machine's
loopback, so only a browser here can reach it. Several candidates, or none on this computer, still go
to the user.

**Budgets:** the driver section grows the surface by 18 lines and the step 2 ask grows
`playbooks/verifying-on-device.md`'s closure by 319 bytes. The figures below are the new ceilings.

```text
budget: surface-budget.json surfaceTotal 6992
budget: context-budget.json playbooks/verifying-on-device.md 66440
```

## 2026-11-13 — Finish's `.devcycle` screen honours the repo's own name (#430)

**Decision:** `scripts/redaction-check.mjs --own-repo`, valid only with `--dir`, subtracts the
allowance recorded for the checkout's own repo, which it derives from the `origin` remote; with no
parseable origin it screens strictly and says so, `--allow-found-terms` there exits 1 saying nothing
was recorded, and the section offers no allowance. `--allow-found-terms` records from such a corpus
only when it holds exactly one distinct deny-listed term. Finish's `.devcycle` screen passes
`--own-repo`, and `references/review-comments.md` § The destination-name allowance owns the question
for it as for a PR draft. `--repo` stays exclusive of `--dir`, and the run-record-store screen takes
no allowance.

**Why:** a host repo whose own name is deny-listed failed finish's screen at every cycle, and the
user waived it by hand each time (#430). Deriving the repo keeps a caller from naming another
destination, and one store means one answer covers PR drafts and finish alike.

**Budgets:** the widened allowance section grows `references/review-comments.md`, which
`playbooks/receiving-review.md` and `playbooks/writing-the-findings-document.md` carry; finish pays
for the section it reads and its own added lines. The figures below are the new ceilings.

```text
budget: surface-budget.json surfaceTotal 6974
budget: context-budget.json playbooks/finishing-the-cycle.md 53078
budget: context-budget.json playbooks/receiving-review.md 123453
budget: context-budget.json playbooks/writing-the-findings-document.md 68286
```

## 2026-11-13 — Finish removes its own ephemeral files without asking (#433)

**Decision:** finish's cleanup removes this cycle's ephemeral files — modified at or after the run's
`startedAt`, plus `plan-work/<run id>/` — without a question, keeping any file whose archive copy
failed. It asks once, with file count and size, only about leftovers from earlier cycles. When the
run record's `startedAt` cannot be read, only `plan-work/<run id>/` is this cycle's and the rest is
asked about.

**Why:** the question came at every finish and sessions answered it differently, some keeping the
files and some removing them (#433). The archive copy already holds everything the removal takes.

**Supersedes:** the cleanup question that removed nothing without an explicit yes.

**Budgets:** the split adds lines to `playbooks/finishing-the-cycle.md`. The figures below are the
new ceilings.

```text
budget: surface-budget.json surfaceTotal 6961
budget: context-budget.json playbooks/finishing-the-cycle.md 51316
```

## 2026-11-12 — A driven coordinator waits inside its turn, and a response with a Bash call holds nothing else (#404, #432)

**Decision:** while a dispatch is in flight a driven coordinator never ends its turn to wait. It runs
`scripts/dispatch-health.mjs --record --wait <ms>`, a foreground poll of at most 590 000 ms that
returns once a line's action is not `wait`, nothing is in flight, or the limit passes, and repeats it
(`playbooks/executing-waves.md` § Per-task cycle, **Waiting on dispatches**). `hooks/dispatch-sensor.mjs`
also handles `Stop`: in the live driver's own session, outside a `/devcycle:stop` window, it blocks
the turn end while a dispatch is still running, or not yet bound to its transcript inside
`UNBOUND_MS` (`dispatch-health.mjs` `holdTurnEnd`). `scripts/drive-execution.mjs` sets
`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` for every driven session. A walked session waits on
notifications as before. Separately, `references/delegation.md` § One Bash call per response owns the
rule that a response holding a `Bash` call holds no `Agent`, browser or other MCP call, and that a
call refused with no verdict after a hook rewrite is reissued once, verbatim, alone. The playbook's
dispatch step and `agents/on-device-driver.md` point to it.

**Why:** headless `-p` stops a session's background subagents 10 minutes after its last turn
(`docs/platform-notes.md` § (p)), so a driven coordinator that ended its turn to wait lost every
running implementer and the next session dispatched them again from scratch (#404). A Bash call that
the user's RTK hook rewrote gets no auto-mode verdict, and every other call in its response fails with
it, including on-device browser calls (`docs/platform-notes.md` § (q), #432).

**Budgets:** the new delegation section grows `references/delegation.md` by 442 bytes, which every
entry point citing it carries; the dispatch step, the waiting paragraph and the `ledger.md` bullets
grow `playbooks/executing-waves.md`'s closure further, and every added line grows the surface. The
figures below are the new ceilings.

```text
budget: surface-budget.json surfaceTotal 6955
budget: context-budget.json commands/cycle.md 87185
budget: context-budget.json playbooks/executing-waves.md 119332
budget: context-budget.json playbooks/learning-from-sessions.md 66369
budget: context-budget.json playbooks/maintaining-the-repo.md 66991
budget: context-budget.json playbooks/planning-waves.md 89370
budget: context-budget.json playbooks/receiving-review.md 122789
budget: context-budget.json playbooks/reviewing-code.md 100035
budget: context-budget.json playbooks/scoping-the-request.md 36668
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 94792
budget: context-budget.json references/delegation.md 12728
```

## 2026-11-12 — The dispatch guard ends at execution's close (#431)

**Decision:** `scripts/task-dispatch.mjs` refuses a dispatch of driver-owned waves without the live
driver's token only while the state file's `stage:` is `execution`, or is missing or outside the
stage enum (`references/stages.json`'s keys plus the closed stage). At any other stage a dispatch
proceeds whatever the `drive:` row or `executionMode` records, and `task-intake.mjs --compose-review`
follows, since it calls the same guard in-process. The `drive:` row stays as history.

**Why:** the driver walks only execution (`scripts/drive-execution.mjs` refuses any other start and
ends `complete` at branch-review), yet an interactive branch-review or on-device fix dispatch was
refused because the state file still read `drive: auto`, and the session asked the user about
execution mode (#431).

**Supersedes:** the 2026-11-06 entry's (#412) refusal at every stage; it now holds at execution only.

## 2026-11-11 — A pending review can be parked and restored around a posted review

**Decision:** `scripts/pr-review-post.mjs review` gains `--park <PRR_…>`, which snapshots the user's
pending review to an ignored `.devcycle/pending-review-snapshots/` file, deletes it, posts the
agent's review, then recreates the draft as pending and verifies it. `restore-pending` replays a
kept snapshot. `playbooks/writing-the-findings-document.md` step 7 asks merge, park or abort, and
says plainly that merge submits the user's own draft.

**Why:** merge and abort were the only choices, so a user mid-review had to publish an unfinished
draft or file nothing (#305).

**Budgets:** the three-way step 7 grows `playbooks/writing-the-findings-document.md` by 412 bytes
and the surface by 5 lines. The figures below are the new ceilings.

```text
budget: surface-budget.json surfaceTotal 6938
budget: context-budget.json playbooks/writing-the-findings-document.md 67603
```

## 2026-11-11 — A PR-bound draft may carry the destination repo's own name once the user records it

**Decision:** `scripts/redaction-check.mjs` gains `--repo <owner/name>` (only with `--file`) and
`--allow-found-terms`, backed by a local per-destination allowance of deny-list hashes outside every
repo. `references/review-comments.md` gains § The destination-name allowance, the one owner of
which screens pass `--repo` and of the single question that records an allowance; the reconcile
reply screens and the write-back filing screen pass `--repo` and point to it.

**Why:** one deny-listed term is the name of the company that owns a host repo, so every reply or
review draft posted there failed the screen and was waived by hand each time. A repo's
`owner/name` cannot be relied on to contain that word, so the allowance is recorded once per
destination on the user's answer instead of derived.

**Budgets:** the new section grows `references/review-comments.md` by 14 lines; the two playbooks
that read it carry the closure growth, and the call-site edits add 4 surface lines. The figures
below are the new ceilings.

```text
budget: surface-budget.json surfaceTotal 6933
budget: context-budget.json playbooks/receiving-review.md 122347
budget: context-budget.json playbooks/writing-the-findings-document.md 67191
```

## 2026-11-11 — A reply is skipped only when an identical body is already posted under the footer marker

**Decision:** `pr-review-post.mjs` skips a threaded reply only when a reply to the same comment
carries the attribution-footer marker and the same normalized body; a different reply to the same
thread is posted. Both skip paths report `identical-reply-posted`, and `references/review-comments.md`
says so in its reply contract and its Attribution-footer pinned constant.

**Why:** the marker alone matched any earlier stamped reply on the thread, so a second, different
reply was silently dropped and the CLI still exited 0 (#307).

**Budgets:** the reworded contract and pinned constant grow `references/review-comments.md` by
73 bytes and the surface by two lines; both playbooks that cite it carry the closure growth. The
figures below are the new ceilings.

```text
budget: surface-budget.json surfaceTotal 6915
budget: context-budget.json playbooks/receiving-review.md 121456
budget: context-budget.json playbooks/writing-the-findings-document.md 66341
```

## 2026-11-11 — The duty bullet gets a location bound, the thorough carve-out names every section it depends on, and result-file dispatches get an envelope

**Decision:** The coordinator-duty bullet in `references/delegation.md` bounds a persisted result to
`.devcycle/` and the plan splice to the plan file the planning stage names. A plan merged from
dispatch-written drafts is presented by path with its body unread. `references/delegation.md` §
Return envelopes gains one shape for a dispatch that writes a single result file (spike, drafter,
plan checker), which `references/delegated-planning.md` names instead of wording its own. The
`thorough` carve-out in `playbooks/planning-waves.md` now names the Derive each Files block
paragraph and self-review items 7 and 8 beside the task template and No placeholders.

**Why:** the unbounded bullet read as permission to write a returned result anywhere, the generic
plan-under-approval exemption contradicted the unread merged plan, the checker's envelope cited a
section that did not define it, and a `thorough` planner or drafter never reached the `--scan`
command, the run-marker rule or the plan gate the override list depends on.

**Budgets:** the new envelope shape, the bound and the carve-out grow `references/delegation.md` by
330 bytes and the surface by 8 lines; every playbook that cites it carries the closure growth. The
figures below are the new ceilings.

```text
budget: surface-budget.json surfaceTotal 6913
budget: context-budget.json playbooks/executing-waves.md 118217
budget: context-budget.json playbooks/learning-from-sessions.md 65927
budget: context-budget.json playbooks/maintaining-the-repo.md 66549
budget: context-budget.json playbooks/planning-waves.md 88928
budget: context-budget.json playbooks/profiling-sessions.md 43437
budget: context-budget.json playbooks/receiving-review.md 121383
budget: context-budget.json playbooks/reviewing-code.md 99593
budget: context-budget.json playbooks/scoping-the-request.md 36226
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 94350
budget: context-budget.json playbooks/taking-the-fast-path.md 53537
budget: context-budget.json playbooks/writing-the-findings-document.md 66268
budget: context-budget.json references/delegation.md 12286
```

## 2026-11-11 — Delegated merge checker writes a findings file, and the merge keeps the plan body unread

**Decision:** The delegated merge's checker dispatch writes its findings to
`.devcycle/plan-work/<run id>/merge-findings.md` and returns a path and a count, read only when the
count is above zero. The plan is presented to the user by path with `plan-check`'s result and the
findings count, with no read of its body. The duty-list bullet in `references/delegation.md` covers
the splice wherever the plan path is. A spike's envelope states whether its `Design impact:` is
non-empty, and the coordinator reads that section before the task cut.

**Why:** the plan-under-approval exemption let the coordinator read the whole merged plan on every
delegated run, undoing the body-free splice, and the inline findings return contradicted the
envelope rule. The duty bullet named `.devcycle/` while the plan lives under `docs/superpowers/plans/`.

**Budgets:** the merge, spike and drafter clauses and the engine note grow `playbooks/planning-waves.md`'s
closure by 702 bytes, and the checklist and feasibility-gate pointers grow the surface by 7 lines.
The figures below are the new ceilings.

```text
budget: surface-budget.json surfaceTotal 6905
budget: context-budget.json playbooks/planning-waves.md 88386
```

## 2026-11-11 — Delegated planning merges without reading drafts, and finish archives the work files

**Decision:** Delegated planning's merge is a shell concatenation of the coordinator's header, the
drafts and its Dispatch Map, and its cross-task self-review runs as one checker dispatch that
returns findings only. Drafters and that checker scan for placeholders and cross-task
back-references. `references/delegation.md`'s coordinator duty list gains one bullet for writes
that persist a dispatch's result or splice dispatch-written files without reading them. Finish
archives and offers to remove `.devcycle/research/` beside `plan-work/<run id>/`.

**Why:** the merge as first written read every draft body into the coordinator's window, the
placeholder scan ran nowhere on the delegated path, two coordinator writes contradicted the closed
duty list, and finish's archive and ephemeral sets omitted two directories the planning change
began writing.

**Budgets:** the duty bullet grows `references/delegation.md` and every closure that reads it, and
the `research/` entries grow `playbooks/finishing-the-cycle.md`; the merge and drafter prose in
`references/delegated-planning.md` grows only `playbooks/planning-waves.md`'s closure, which
reads it whole. The figures below are the new ceilings.

```text
budget: surface-budget.json surfaceTotal 6898
budget: context-budget.json playbooks/executing-waves.md 117887
budget: context-budget.json playbooks/finishing-the-cycle.md 50809
budget: context-budget.json playbooks/learning-from-sessions.md 65597
budget: context-budget.json playbooks/maintaining-the-repo.md 66219
budget: context-budget.json playbooks/planning-waves.md 87684
budget: context-budget.json playbooks/receiving-review.md 121053
budget: context-budget.json playbooks/reviewing-code.md 99263
budget: context-budget.json playbooks/scoping-the-request.md 35896
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 94020
budget: context-budget.json references/delegation.md 11956
```

## 2026-11-11 — Planning delegates large plans, lets a task pin interfaces instead of code, and derives Files blocks with a scan (#331, #329, #335)

**Decision:** A `red-green` task may declare `**Detail:** interface-pinned — <reason>` and write its
implementation steps as prose, while its interfaces, failing test code and gate commands stay pinned;
`briefCompleteness` fails a Detail line with no reason, on another evidence class, or with no fenced
block. A plan past 3+ independent feasibility unknowns or 5+ tasks delegates that half to parallel
spike or drafter dispatches that write files under `.devcycle/plan-work/<run id>/`, per the new
`references/delegated-planning.md`, which only planning cites. A planner derives each Files block with
`blast-radius-check.mjs --scan`, an advisory pass over every text code file that matches declared
symbols and the basename with or without its extension. The `blastRadius` gate keeps its JS/TS/Python
basename match, now stated as such, and each finding names the task that declares the changed file.
Every research map is persisted under `.devcycle/research/` and passed by path.

**Why:** planning subagents peaked at 413k–747k tokens. Writing full code for a design-heavy task cost
about as much as implementing it, a large replan ran as one serial dispatch with no persisted
research, and Files blocks undercounted shared components because the gate's coverage was narrower
than its header claimed and nothing told the planner how to derive the block.

**Budgets:** the new reference joins `playbooks/planning-waves.md`'s closure whole, alongside the
thresholds, the scan rule, the interface-pinned exception and the engine-override additions. The
persistence step grows `references/delegation.md` and every closure that reads it; the planning
row's new stage-log keys grow every closure that reads `references/stage-log.md`; the
`plan-work/<run id>/` archive and ephemeral entries grow `playbooks/finishing-the-cycle.md`. The new
reference is read by one file, so it carries no entry of its own.

```text
budget: surface-budget.json surfaceTotal 6891
budget: context-budget.json commands/cycle.md 86908
budget: context-budget.json playbooks/executing-waves.md 117712
budget: context-budget.json playbooks/finishing-the-cycle.md 50772
budget: context-budget.json playbooks/learning-from-sessions.md 65422
budget: context-budget.json playbooks/maintaining-the-repo.md 66044
budget: context-budget.json playbooks/planning-waves.md 86955
budget: context-budget.json playbooks/receiving-review.md 120878
budget: context-budget.json playbooks/reviewing-code.md 99088
budget: context-budget.json playbooks/reviewing-the-branch.md 59668
budget: context-budget.json playbooks/scoping-the-request.md 35721
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 93845
budget: context-budget.json playbooks/verifying-on-device.md 66121
budget: context-budget.json references/delegation.md 11781
```

## 2026-11-08 — reviewDepth binds through a script: risk-based auto asks before a panel, and the launcher refuses one the knob never allowed

**Decision:** `scripts/review-depth.mjs` decides the review engine and writes a decision record,
and `workflows/review-panel.js` refuses to start without a record that allows a panel.
`reviewDepth: auto` is risk-based at every profile: `single` unless the changed paths or added
lines match a risk signal, and then the user is asked, with a cost estimate, before any panel runs.
`single` and `panel` are enforced as written. A failed scan, an invalid repo risk file and a
whole-repo scope end at `single` with the reason disclosed, never at a panel. `profile` still
resolves to its row before any review sees it.

**Why:** 5 of 33 single-knob runs ran a panel anyway, and one round cost about $12. The knob was a
prose-only rule a model could talk its way past, and `auto` sized the choice from diff volume, so a
large harmless change paid for a panel while a small sensitive one did not.

**Supersedes:** the 2026-10-24 entry's sizing rule, `reviewDepth: auto` sizes a ref-range review
from its diff, and its `thorough` → panel row. `playbooks/reviewing-code.md` § 3 no longer carries
a profile fallback for `auto`.

**Budgets:** `playbooks/reviewing-code.md` § 3 now carries the `select` and `consent` calls, the
consent question and the refusal path, and § 4 the eight depth-line forms; the measurement block,
the size wording and the `maxChunks` table are gone, since the script owns `MAX_CHUNKS`. Branch
review's engine section, report template and `review-depth` append gain the record and the
`--depthKnob` and `--consent` flags. `references/config.md` gains the risk-file line and the
ledger gains the two event fields. The residual raises the two review playbooks, `references/config.md`
and every closure that cites them, plus six runtime-surface lines.

```text
budget: surface-budget.json surfaceTotal 6818
budget: context-budget.json commands/continue.md 74974
budget: context-budget.json commands/cycle.md 86753
budget: context-budget.json commands/learn.md 17381
budget: context-budget.json commands/maintain.md 18560
budget: context-budget.json commands/onboard.md 17669
budget: context-budget.json commands/reconcile.md 25106
budget: context-budget.json commands/review.md 25736
budget: context-budget.json commands/verify.md 24834
budget: context-budget.json playbooks/executing-waves.md 117394
budget: context-budget.json playbooks/finishing-the-cycle.md 50715
budget: context-budget.json playbooks/learning-from-sessions.md 65104
budget: context-budget.json playbooks/maintaining-the-repo.md 65726
budget: context-budget.json playbooks/onboarding-a-repo.md 31328
budget: context-budget.json playbooks/planning-waves.md 82036
budget: context-budget.json playbooks/receiving-review.md 120560
budget: context-budget.json playbooks/reviewing-code.md 98770
budget: context-budget.json playbooks/reviewing-the-branch.md 59513
budget: context-budget.json playbooks/verifying-on-device.md 65966
budget: context-budget.json references/config.md 14855
```

## 2026-11-07 — Unattended execution runs on Windows (#417)

**Decision:** The driver runs on Windows. Every Windows behaviour is selected by `process.platform === "win32"`, and macOS and Linux run today's code. `scripts/file-lock.mjs` reads a process's start time through Windows PowerShell 5.1 (`Get-Process`, UTC ticks printed in the `ps -o lstart=` shape), caching a process's own, and judges liveness as two questions: whether the pid exists (`kill(pid, 0)`), and whether its start time is the recorded one, where an unreadable start time reads as live. `workflows/lib/agent-cli.js` resolves a command along PATH and PATHEXT, spawns a `.cmd` shim (npm's `claude.cmd`) through `cmd.exe` with double-escaped arguments, and ends a session's process tree with `taskkill /T /F` only while the child is unreaped. A `--stop` writes the request and sends no signal; the driver polls for it once a second, during a session and a wait, and ends the session once it has no tool call or dispatch running, or after `SIGNAL_GRACE_MS`. Every spawn on the driver path passes `windowsHide`. `scripts/wave-setup.mjs` returns `drive.action: "unavailable"` when the lock cannot be taken (Windows only), so `/devcycle:continue` offers **Walk the waves manually** before any `auto` row is written. A Windows CI job runs the driver-path test files, and `.gitattributes` keeps every checkout LF. The rest of the suite on Windows is #419.

**Why:** Under Git Bash the `ps` on PATH rejects `-o`, so the start time read as null and `acquireDriveLock` threw after the `drive: auto` row was written. A port of the lock alone would still have left a stop that hard-kills the driver and leaves its session committing, and a `claude.cmd` that Node cannot spawn.

**Supersedes:** the "POSIX only" limit in `docs/known-issues.md`; it extends the 2026-10-30 entry on `ps` liveness.

```text
budget: surface-budget.json surfaceTotal 6812
budget: context-budget.json commands/continue.md 74844
```

## 2026-11-06 — Continue acts on the drive step before walking any wave (#412)

**Decision:** `scripts/wave-setup.mjs` returns `action: "drive"`, with empty `entryLines`, `tasks` and `dispatchable` and a null `wave`, whenever its drive action is `start`, `ask`, `gate` or `attach`; only a manual walk or a driven session gets `action: "resume"` and the walk fields. A session that writes a `manual` row re-runs it for the walk fields alone (`references/drive.md` § Drive actions). `scripts/task-dispatch.mjs` refuses, exit 2 and writing nothing, a dispatch of waves the state file gives to the driver unless the caller holds the live driver's token, the predicate `scripts/drive-lock.mjs` now owns. `commands/continue.md` names `action: "drive"` before its gate list, so it grows by one line and `commandMax` moves to 185; the touched passages in it, `references/drive.md` and `references/ledger.md` raise the closures below by their measured residual.

**Why:** under `executionMode=unattended` a resumed session read the walk fields and the trailing walk prose as a complete instruction and walked wave 1 itself, though `drive.action` said `start`. With one answer in the output and a guard on the dispatch, a skimmed output or prose leaves nothing to walk.

**Supersedes:** `wave-setup.mjs`'s `action: "resume"` beside a drive action other than `manual`.

```text
budget: surface-budget.json surfaceTotal 6809
budget: surface-budget.json commandMax 185
budget: context-budget.json commands/continue.md 74173
budget: context-budget.json commands/cycle.md 86338
budget: context-budget.json playbooks/executing-waves.md 117053
```

## 2026-11-05 — Plan-check's briefFacts leg: cited paths resolve and pinned blocks say whether they ran (#334, #314)

**Decision:** plan-check gains an eighth leg, `briefFacts` (`scripts/brief-facts-check.mjs`). A path a plan cites — a task's Modify path, or a code span that is a whole relative path — must exist in the working tree, under the plugin root for a plugin citation, through a task that creates it (a `Test:` path counts as created, since a new test file is listed there), or as a gitignored path; a cited line must be within its file; and every fenced block pinned in a task's brief, `text` and `markdown` aside, carries `(verified: <cmd>)` or `(unrun: <reason>)` on the nearest non-blank line above it. A `- Citation override:` line clears a path finding with a reason. A call-shaped span nothing defines is a note. `references/evidence.md` § Authored claims owns the new `(unrun:)` form, and self-review item 7 asks the author to run or prototype what a brief pins.

**Why:** a brief that cites a missing path or line, or pins code nobody ran, makes every faithful implementer deviate and the reviewer judge the brief against the deviation. The gate checks the author's marker and never runs plan text itself.

**Supersedes:** plan-check's seven legs.

```text
budget: surface-budget.json surfaceTotal 6803
budget: context-budget.json playbooks/executing-waves.md 116646
budget: context-budget.json playbooks/planning-waves.md 81825
budget: context-budget.json playbooks/profiling-sessions.md 43208
budget: context-budget.json playbooks/receiving-review.md 120349
budget: context-budget.json playbooks/reviewing-code.md 97353
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 93527
budget: context-budget.json playbooks/writing-the-findings-document.md 66039
budget: context-budget.json references/evidence.md 14642
```

## 2026-11-05 — The claim-marker sentence travels in every brief (#333)

**Decision:** every sliced implementer brief, and `agents/implementer.md` itself, carries one sentence of the authored-claims marker grammar: every `path.ext:line` reference and every count in the report carries `(verified: <command>)` or `(assumption)` on the same or an adjacent line. It is the one restatement `playbooks/executing-waves.md` step 2 allows of a rule `references/evidence.md` owns.

**Why:** intake's `authored-claims-check.mjs` kept bouncing reports for unmarked line references and counts. The implementer reads `references/evidence.md` up front, but the grammar was absent where the report is written, and a brief does not preload it.

**Supersedes:** step 2's "nothing restated that a named reference owns" as an exceptionless rule.

```text
budget: surface-budget.json surfaceTotal 6795
budget: context-budget.json playbooks/executing-waves.md 116199
```

## 2026-11-05 — An implementer that stops before its report is held (#404)

**Decision:** `hooks/dispatch-sensor.mjs`, now the one `SubagentStop` handler, answers `decision: block` when an implementer dispatch stops while its owed report is missing, at most 3 times per dispatch record and never inside a `/devcycle:stop` window. `scripts/dispatch-health.mjs` owns the predicate and the cap, and the count lives on the dispatch record. A held stop writes no `agent-depth` row, marks nothing ended and leaves the agent open in `.devcycle/processes.jsonl`; the sensor retires it there on the stop it releases, which `hooks/process-sensor.mjs` no longer does. A long capture is waited on with `capture-evidence.mjs --await`.

**Why:** an implementer that backgrounded a capture and ended its turn to wait was never woken: its dispatch ended with no report and was re-dispatched from the same brief. A spike showed a blocked stop keeps the agent, its shell and the completion notification alive (`docs/platform-notes.md` § (o)).

**Rejected:** denying `run_in_background` on a capture (deferred: #404 option 2); a `stop_hook_active` guard, which allows exactly one hold.

**Supersedes:** "background and wait for its completion notification" as a bounded capture wait; `hooks/process-sensor.mjs` on `SubagentStop`.

## 2026-11-05 — `observes` classifies a derived key on any vocabulary kind (#407)

**Decision:** a `references/culprits.json` entry of any kind may declare `observes`, the derived `<event>:<stage>` keys it classifies; `prevents` stays win-only. Doctor resolves a key's entry by slug, then by `observes`, in one lookup the culprit table and `--issue-body` share. The first non-win user is `redispatched-task` (`friction`), which observes `re-dispatch:execution`.

**Why:** `re-dispatch:execution` is derived by doctor and never attributed to a slug, so its culprit row and drafted issue read `unclassified`. A second field for the same join would have been a second owner of it.

**Supersedes:** `observes` as a win-only field (`references/impact-scoring.md` § The win ledger).

## 2026-11-05 — Plan-time checks for a missing stub and a guard-denied command (#321, #276)

**Decision:** plan-check's `briefCompleteness` leg (`scripts/brief-completeness-check.mjs`) gains two checks. A `red-green` task whose **Files:** creates a non-test source file, and whose text outside **Files:** never mentions a stub, is a finding that fails the plan. Each distinct git-bearing command a task prescribes — an inline code span, or a line of a `bash`, `sh`, `zsh`, `shell` or `console` fence — that `hooks/block-destructive-git.mjs` denies an implementer is a note, reported and never failing. The leg asks the hook itself, run as a subprocess, so no second classifier can drift from it.

**Why:** both failures surfaced only at execution, a round late: a red that passed vacuously once its module existed, and an implementer rewriting a command its own brief prescribed. A spike on 2026-11-05 over the 94 local plans (643 tasks) found 70 red-green tasks that create a non-test source file, 39 of them never mentioning a stub, but only 2 since 2026-09-14 — one true miss, one placeholder not called a stub — so failing costs planners little. The guard rule hit 144 commands, about 60 since 2026-09-14, mostly mentions rather than prescriptions (a task testing the hook quotes the spellings it denies): too noisy to fail on.

**Tightening criterion:** the guard leg becomes a finding once a signal that separates a prescribed command from a quoted mention brings its hit count on recent real plans near zero.

**Supersedes:** the task reviewer as the only enforcer of `references/evidence.md`'s stub rule.

```text
budget: surface-budget.json surfaceTotal 6786
budget: context-budget.json playbooks/planning-waves.md 80356
budget: context-budget.json playbooks/executing-waves.md 115742
```

## 2026-11-01 — A release closes the issues its PRs name

**Decision:** `Prepare release` writes `Closes #n` lines into the `main` ← `dev` PR body, gathered by `scripts/release-closing-refs.mjs` from the PRs squashed into `dev` since the previous release. A PR names an issue it fully fixes with a closing keyword in its body; `Refs #n` keeps the issue open.
**Why:** GitHub closes an issue only when a closing keyword reaches the default branch, and every PR here lands on `dev` first, so no issue ever closed on its own and each release needed a manual sweep. Closing at release rather than at the `dev` merge keeps the tracker in step with what users can install. The keyword is read from the PR body, not the squash subject, so subjects keep their bare `(#n)` form and versioning is untouched.
**Enforcement:** a PR into `dev` must say how it relates to an issue — a closing keyword, `Refs #n`, or a `No issue` line — and CI fails it otherwise (`scripts/pr-body-check.mjs`). A skill was rejected for this: it is advisory and fires only on a description match, which is the forgetting the check exists to stop.
**Supersedes:** The manual issue-closing step after a release.

## 2026-10-31 — Verification bounds its background helpers (#395)

**Decision:** `references/evidence.md` § Background processes owns the rule, since it already owns the sibling capture-wait rule and the verdict list. `agents/implementer.md` already reads that file; `playbooks/executing-waves.md` gets one section read. No other stage reads it: the guard's denial and the live notice reach their coordinators, and each added read charges a closure budget. The prescribed form is one command per helper, narrowing the design's `(work)`, because `kill` reaches a subshell alone and leaves its running child alive. The figures below rise for that text.

```text
budget: surface-budget.json surfaceTotal 6777
budget: context-budget.json playbooks/executing-waves.md 115302
budget: context-budget.json playbooks/planning-waves.md 79770
budget: context-budget.json playbooks/profiling-sessions.md 42778
budget: context-budget.json playbooks/receiving-review.md 119919
budget: context-budget.json playbooks/reviewing-code.md 96923
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 93097
budget: context-budget.json playbooks/taking-the-fast-path.md 53323
budget: context-budget.json playbooks/writing-the-findings-document.md 65609
budget: context-budget.json references/evidence.md 14212
```

## 2026-10-31 — The finish stage reports leftover process groups (#395)

**Decision:** `playbooks/finishing-the-cycle.md` runs `scripts/leftover-processes.mjs` and surfaces what it prints. It is a notice that never blocks. The figures below rise for that paragraph.

```text
budget: surface-budget.json surfaceTotal 6755
budget: context-budget.json playbooks/finishing-the-cycle.md 50504
```

## 2026-10-31 — A cycle's files carry a format, and a driven session stops on a plugin update

**Decision:** `.devcycle/state.md` gains `- format: <n>`, one version per cycle, with an ordered list of tested migrations that are never retired. Older files migrate on resume, in interactive and driven sessions alike, backing up what changes. Newer files stop with a message. A driven session on a different plugin version from its driver stops `plugin-updated`, and a pre-change driver stops through `needs-user`, the one reason its schema accepts as a stop for a person. `commands/continue.md` grows by one line to carry the format pointers, so `commandMax` moves to 184; the rest of the new prose lives in `references/resume.md`, which is why `surfaceTotal` and the closure figures below rise. Nothing migrates beside a live driver except the session that driver started, which carries its token: during a session the driver writes the cycle's files only as ledger appends, under the lock a migration holds, and never writes `state.md`. A holder no liveness check can prove dead counts as a live driver, for an attach and for the migration alike, so an interactive resume beside one attaches, migrates nothing and says why. A driver that cannot read its own plugin version sets `DEVCYCLE_DRIVER_PLUGIN_VERSION` to `unreadable`, and each of its sessions stops `needs-user` with a detail that claims no update, since nothing can be compared; a driver that predates the variable, which sets nothing, stops `needs-user` as an update. `references/drive.md` § Answering a stopped run lists both under the `needs-user` row with no task, and `references/resume.md` says only that after a plugin update the driver's next session stops on the version check. The figures below rose again for the sentences in those two files: `surfaceTotal` by 1, `commands/continue.md` by 213 bytes, and `commands/cycle.md`, `playbooks/receiving-review.md` and `playbooks/sweeping-mechanical-changes.md` by 109 each.

**Why:** Plugin updates reach in-flight cycles. Field-by-field "predates this format" fallbacks left real gaps: older ledgers read as a previous cycle's and were archived, and a removed stage read as an abandoned cycle. `docs/platform-notes.md` § (m) records the measurements.

**Supersedes:** nothing. Validate check 29 now holds the format's surface to `tests/fixtures/cycle-format-contract.json`.

```text
budget: surface-budget.json surfaceTotal 6750
budget: surface-budget.json commandMax 184
budget: context-budget.json commands/continue.md 73821
budget: context-budget.json commands/cycle.md 85934
budget: context-budget.json commands/learn.md 17170
budget: context-budget.json commands/maintain.md 18349
budget: context-budget.json commands/onboard.md 17458
budget: context-budget.json commands/reconcile.md 24895
budget: context-budget.json commands/review.md 25525
budget: context-budget.json commands/verify.md 24623
budget: context-budget.json playbooks/executing-waves.md 114084
budget: context-budget.json playbooks/finishing-the-cycle.md 50309
budget: context-budget.json playbooks/learning-from-sessions.md 64893
budget: context-budget.json playbooks/maintaining-the-repo.md 65419
budget: context-budget.json playbooks/onboarding-a-repo.md 31117
budget: context-budget.json playbooks/planning-waves.md 78748
budget: context-budget.json playbooks/receiving-review.md 118897
budget: context-budget.json playbooks/reviewing-code.md 95901
budget: context-budget.json playbooks/reviewing-the-branch.md 59103
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 92075
budget: context-budget.json playbooks/verifying-on-device.md 65660
budget: context-budget.json references/config.md 14644
```

## 2026-10-30 — A stopped cycle resumes from a recorded row (`/devcycle:stop`)

**Decision:** `.devcycle/state.md` gains the optional `stopped:` row. `/devcycle:continue` announces
it, skips the not-ready question over it, and closes it through `stop-cycle.mjs resume` once every
gate that can end the session has passed. `commands/continue.md` paid for this by shortening its
discovery step, so `commandMax` stays 183. `surfaceTotal` later moved to 6710 because `stop-cycle.mjs` now
sorts out a driven run's dead dispatches and carries the `resume` verdict that `commands/stop.md` relays.

**Why:** A stop is deliberate, and `handoff: pending` could only read as "still running, or dead".

**Supersedes:** nothing.

```text
budget: surface-budget.json surfaceTotal 6710
budget: context-budget.json commands/continue.md 70312
budget: context-budget.json commands/cycle.md 83259
budget: context-budget.json playbooks/executing-waves.md 113743
budget: context-budget.json playbooks/finishing-the-cycle.md 50129
budget: context-budget.json playbooks/planning-waves.md 78586
budget: context-budget.json playbooks/receiving-review.md 116222
budget: context-budget.json playbooks/reviewing-the-branch.md 58941
budget: context-budget.json playbooks/scoping-the-request.md 35248
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 89562
budget: context-budget.json playbooks/taking-the-fast-path.md 53210
budget: context-budget.json playbooks/verifying-on-device.md 65498
budget: context-budget.json playbooks/writing-the-findings-document.md 64587
budget: context-budget.json references/handoff.md 11830
```

## 2026-10-30 — Command ceiling raised 9→10 for /devcycle:stop

**Decision:** `COMMAND_CEILING` in `scripts/validate.mjs` is raised from **9** to **10** to admit
`commands/stop.md`, the deliberate tenth command. `stop` halts a cycle at any stage and records its
position, through `scripts/stop-cycle.mjs`, `hooks/stop-guard.mjs` and `hooks/process-sensor.mjs`. It
is `side-effectful` and carries `disable-model-invocation`, so only the user starts it. It acts at once
once the cycle is chosen: a confirmation would delay the one thing it is for. The raise, the command
file and this entry land in the same change.

**Why:** the ceiling is a regression guard so an added verb is a deliberate surface decision. `stop`
earns its own verb because it cannot be an argument on `continue` or `cycle`: those read and resume a
cycle, where this ends one that is running, often from another terminal, and the call site names that
intent. The only stop before it was the driver-only `drive-execution.mjs --stop`, which leaves an
interactive cycle at `handoff: pending` with no position.

**Supersedes:** the ceiling of **9** recorded when `reconcile` landed as the ninth command.

The growth below is the new command file and its routing row; `commands/stop.md` later grew to 4312 bytes when
its resume sentence began relaying `finalize`'s `resume` field in place of a citation it never opened:

```text
budget: surface-budget.json surfaceTotal 6699
budget: context-budget.json commands/stop.md 4312
```

## 2026-10-30 — A stopped branch review or on-device walk keeps what finished

**Decision:** The review panel takes `resultDir` and writes each lens's result and each refutation
verdict under `.devcycle/review/round-<d>/` as it resolves, so a rerun runs only what is missing. The
on-device stage logs each verdict as it resolves and resumes at the first item with none. A round that
died stays spent: the next round takes the next number and finishes its work. The `single` engine keeps
no per-lens result, so a stop there re-runs the round.

**Why:** A stopped round threw away every finished lens, and a stopped walk every verdict, which meant
paying for and answering them twice.

**Supersedes:** the panel's "nothing here mutates files" header, now scoped to tracked files and git.

```text
budget: surface-budget.json surfaceTotal 6633
budget: context-budget.json playbooks/reviewing-code.md 95739
budget: context-budget.json playbooks/reviewing-the-branch.md 58652
budget: context-budget.json playbooks/verifying-on-device.md 65209
```

## 2026-10-30 — Stages log their progress; audit and diagnosis log, finish does not

**Decision:** `references/stage-log.md` owns which keys each stage writes. Audit logs its confirmed
criteria and research, through its stage note, because its playbook also serves `/devcycle:review` and
`/devcycle:maintain`, which own no state file. Diagnosis logs its reproduction and tested hypotheses.
Finish and receiving-review log nothing new.

**Why:** Finish's steps re-derive from git and repeat safely, so a log would add a second source of
truth. An audit's criteria are the user's answers and exist nowhere else until its document is written.

**Supersedes:** nothing.

```text
budget: surface-budget.json surfaceTotal 6601
budget: context-budget.json commands/cycle.md 82252
budget: context-budget.json playbooks/planning-waves.md 78297
budget: context-budget.json playbooks/scoping-the-request.md 34959
```

## 2026-10-30 — A stale-lock reclaim never removes a live lock (`scripts/file-lock.mjs`)

**Decision:** A waiter that judges a lock's holder dead takes a sidecar `<lock>.reclaim` guard, reads the
lock again under it, and removes the lock only if its text is unchanged; one reclaimer runs at a time.
A holder is judged live when `ps` cannot be spawned, and when its pid is alive but it recorded no
start time. A crash inside the guard leaves it behind; an old guard is cleared on the next wait, and
that case is accepted.

**Why:** The reclaim read the lock, judged it stale and unlinked by path, so a second process that took
the lock in between had its live lock removed and two processes entered the critical section. Found
while fixing the learn tooling, where `dream.mjs` shares this lock.

**Supersedes:** nothing; it tightens the stale-holder rule `file-lock.mjs` already had.

## 2026-10-30 — Learn's scripts say what its playbooks say: a dated report file, `unobserved`, retirement behind a green check (#245, #246, #294, #277)

**Decision:** `dream.mjs --render-report` writes `.devcycle/dreaming/<date>-dream.md` (or
`-dream-outcome.md` under `--outcome`) and prints that path, and stdout no longer carries the report.
The journal-scored culprit path gains the verdict `unobserved` for an id no journal event has ever
carried at any date, so `held` now means the id has reached the journal and not since landing. A
culprit retires only on a script check that ran green at r3, and `/devcycle:learn` asks per run before
running the records' checks. Every retirement candidate gets a per-item decision. `--lesson` also
resolves a maintenance finding's id; concern lines still carry no tail.

**Why:** A report nobody wrote, a `[object Object]` table cell, a pull hint answering `no record` and
a `held` nothing measured each lost work or made a lesson look proven. Of the 15 `held` rows on the
live store, 14 had an id that never reached the journal.

**Supersedes:** the retirement rule from the learning overhaul that a culprit `held` at r3 is eligible
whatever produced the verdict.

The growth below is the verdict definition, the Confirm ask and the corrected hint sentences:

```text
budget: surface-budget.json playbookMax 327
budget: surface-budget.json surfaceTotal 6559
budget: context-budget.json playbooks/learning-from-sessions.md 64734
budget: context-budget.json playbooks/profiling-sessions.md 41756
budget: context-budget.json playbooks/reviewing-code.md 95292
budget: context-budget.json playbooks/reviewing-the-branch.md 53720
```

## 2026-10-29 — The checkers stop bouncing valid work: one before/after rule, unparseable verdicts, --help (#382, #390, #391, #275)

**Decision:** A test-class report's before and after captures pass with identical headers or as one
declared narrowing: the before is the task's gate and the after is the report's cmd:, carrying the
scope its - Narrowing: line declares; a convention report keeps strict identity. A Karma summary
counts, read from an escape-stripped capture. A findings file that exists but yields no verdict is
logged as rejected (unparseable findings file: <reason>), sharing the missing file's route and
retry cap and never closing a round. Every task script names all missing flags at once and answers
--help; run-record.mjs lists each kind's fields and says what attributedBy means.

**Why:** Each false bounce cost a dispatch round trip and pushed agents to bend their evidence until
the checker passed (#382, #390, #391, #275). The narrowing rule had two owners that disagreed; the
verdict parser logged every parse failure as a missing file.

**Supersedes:** the evidence rule from #75 and #282 (929352c) that a report's before and after
headers must always be identical, and `references/ledger.md`'s rule from caf1bd5 that a missing,
empty or malformed findings file is one `rejected (missing findings file)` outcome. Neither had an
earlier entry in this log.

**Budgets:** the before/after rule, the accepted verdict forms, the unparseable outcome and the
--help contract grow references/evidence.md, references/ledger.md, references/resume.md, both agents
and playbooks/executing-waves.md, and every entry point whose closure cites them.

```text
budget: surface-budget.json surfaceTotal 6541
budget: context-budget.json commands/continue.md 69039
budget: context-budget.json commands/cycle.md 78509
budget: context-budget.json playbooks/executing-waves.md 113527
budget: context-budget.json playbooks/planning-waves.md 74691
budget: context-budget.json playbooks/profiling-sessions.md 41698
budget: context-budget.json playbooks/receiving-review.md 115288
budget: context-budget.json playbooks/reviewing-code.md 95261
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 88628
budget: context-budget.json playbooks/taking-the-fast-path.md 52994
budget: context-budget.json playbooks/writing-the-findings-document.md 64371
budget: context-budget.json references/evidence.md 13263
```

## 2026-10-29 — The unattended knob starts the driver; a recorded row still decides the mode (#384, #383, #381)

**Decision:** With no `drive:` row and `executionMode` set to `unattended`, `scripts/wave-setup.mjs`
returns `start` with `writeRow: "auto"`: the session writes `- drive: auto … via=knob` and runs the
start path asking nothing. While the live knob is `unattended`, `drive.confirm` is false, so no
start-confirm-shaped question is asked: not the `start` confirm, not a settled stop's, and not the
restart confirm in a session that only attached. An unsettled stop still asks, and so does every
other knob value. The first driven session's opt-in ledger line records `via=<answer|knob>`.

**Why:** The user set `executionMode=unattended` to stop being asked how execution runs, and was
asked every cycle (#384). What the 2026-10-16 entry guarded still holds: the opt-in is recorded as
`via=knob` on the row and in the ledger, a run that stopped for a person always asks, and a start
that is denied falls back to the `!` line and **Walk the waves manually**.

**Supersedes:** three clauses of the 2026-10-16 entry "An unattended start needs the user's answer
in the session; handoffs record when they are safe (#357, #355)": "no longer skips the question",
"No knob path writes an `auto` row", and its **Supersedes** clause ("The opt-in is now the user's
answer at execution start alone"). Its handoff-row and `handoffNotification` parts stay in force.

**Budgets:** the reworded drive rows, the knob sentence and the handoff opt-in clause grow the
runtime surface and every entry point citing `references/config.md` or `references/handoff.md`;
the on-device routing, the fix round, the delegation rule, the finish guard and the pinned report
paths (#383, #381) grow `playbooks/verifying-on-device.md`, `playbooks/finishing-the-cycle.md`,
`references/checklist.md` and `playbooks/reviewing-the-branch.md`. The widened `exhausted-with-residue` definition in `references/loops.md`
(a loop that ends early with its remainder carried over) adds 26 bytes to the five entry points that
cite it.

```text
budget: surface-budget.json surfaceTotal 6529
budget: context-budget.json commands/continue.md 68871
budget: context-budget.json commands/cycle.md 77741
budget: context-budget.json commands/learn.md 17008
budget: context-budget.json commands/maintain.md 18187
budget: context-budget.json commands/onboard.md 17296
budget: context-budget.json commands/reconcile.md 24733
budget: context-budget.json commands/review.md 25363
budget: context-budget.json commands/verify.md 24461
budget: context-budget.json playbooks/executing-waves.md 112292
budget: context-budget.json playbooks/finishing-the-cycle.md 49840
budget: context-budget.json playbooks/learning-from-sessions.md 63332
budget: context-budget.json playbooks/maintaining-the-repo.md 65257
budget: context-budget.json playbooks/onboarding-a-repo.md 30955
budget: context-budget.json playbooks/planning-waves.md 74210
budget: context-budget.json playbooks/receiving-review.md 114639
budget: context-budget.json playbooks/reviewing-code.md 94780
budget: context-budget.json playbooks/reviewing-the-branch.md 53624
budget: context-budget.json playbooks/scoping-the-request.md 31280
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 87979
budget: context-budget.json playbooks/taking-the-fast-path.md 52513
budget: context-budget.json playbooks/verifying-on-device.md 60211
budget: context-budget.json playbooks/writing-the-findings-document.md 63890
budget: context-budget.json references/config.md 14482
budget: context-budget.json references/handoff.md 11541
```

## 2026-10-28 — A dispatch that ended without its output is detected from files, redispatched once per role, and the driver may stop a session over it (#385, #330, #380)

**Decision:** `scripts/dispatch-health.mjs` classifies each in-flight dispatch from its record, its
transcript and its owed file, and is the one writer of a new `dispatch-ended` ledger event, capped at
one redispatch per role per task across sessions. The driver's heartbeat runs it as a watchdog that
stops the session once a dead dispatch has outlasted a 5-minute grace with no dispatch running and no
main-thread tool call pending (session end `dead-dispatch`). In a concurrent wave an implementer
captures its own test command with a declared `- Narrowing:` line, the whole gate still proven at
commit. A guarded dispatch may not wait in an `until`/`while` loop that sleeps.

**Why:** #385's implementer ended on a denied tool call without its report; the driven session read
the missing report as "still implementing" and slept, and the driver's idle limit, counting stream
events, never tripped. A dead dispatch and a live one must differ in files. The cap counts by role
because two deaths of one role on one task are systematic; the watchdog waits for nothing live so it
never kills a sibling's work or the coordinator's own commit proof.

**Budgets:** the waiting rule, the resume row, the `dispatch-health.mjs` bullet, the milestone
contract and the capture-wait rule grow the runtime surface and every entry point citing
`references/delegation.md` or `references/evidence.md`.

```text
budget: surface-budget.json surfaceTotal 6439
budget: context-budget.json commands/continue.md 68302
budget: context-budget.json commands/cycle.md 77305
budget: context-budget.json playbooks/executing-waves.md 111222
budget: context-budget.json playbooks/learning-from-sessions.md 63135
budget: context-budget.json playbooks/maintaining-the-repo.md 65086
budget: context-budget.json playbooks/planning-waves.md 73774
budget: context-budget.json playbooks/profiling-sessions.md 41217
budget: context-budget.json playbooks/receiving-review.md 114203
budget: context-budget.json playbooks/reviewing-code.md 94609
budget: context-budget.json playbooks/scoping-the-request.md 31015
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 87688
budget: context-budget.json playbooks/taking-the-fast-path.md 52222
budget: context-budget.json playbooks/writing-the-findings-document.md 63625
budget: context-budget.json references/delegation.md 11463
budget: context-budget.json references/evidence.md 12782
```

## 2026-10-27 — Haiku 5.5 is priced, doctor comments on an open issue instead of filing a duplicate, and inherited-model counts what the hooks module saw (#363, #343, #361, #378, #273, #300, #312, #327, #362, #379, #295)

**Decision:** `claude-haiku-5-5` is an exact `scripts/pricing.mjs` row at its up-to-100K list price
with a 1M window; tiered pricing stays out until the price schema takes a prompt-length threshold.
`playbooks/profiling-sessions.md` checks the open issues for the draft's exact title after the
redaction screen and offers a comment on a hit, never writing a `Drafted:` line for it. The
`inherited-model` compliance candidate reads the hooks module's `agent-trace` rows for the governed
agents (`KNOB_GOVERNED_AGENTS` in `scripts/doctor.mjs`) and prints that as `observed=`, keeping the
coordinator's `modelSource` count as a separate fallback; the two are never summed.

**Why:** one unpriced model became four `[doctor:unpriced-model]` issues and one inherited-model
finding five `[compliance:inherited-model]` issues, because the filer never looked for an open issue
and a human filed each time (#363, #343, #361, #378, #300, #312, #327, #362, #379). The window gap
made the driver's pre-flight refuse the model and the depth probe band a fresh session
`over-budget`. The coordinator's own `modelSource` field was the only signal behind the inherited
count, although the hooks module records what the Task call passed (#273).

**Supersedes:** `docs/platform-notes.md` § (k)'s 2026-10-08 depth-probe record, whose `over-budget`
cause (no `claude-haiku-5-5` row, a 200k window taken from `claude-haiku-4-5-20251001`) the row
fixes; it also removes the `docs/known-issues.md` entry for the assumed 200k window.

**Budgets:** the filer's new step grows `playbooks/profiling-sessions.md` and the runtime surface;
`references/model-routing.md`'s two rewordings (#295) are byte-neutral and move no ceiling.

```text
budget: context-budget.json playbooks/profiling-sessions.md 40093
budget: surface-budget.json surfaceTotal 6389
```

## 2026-10-25 — Driven-run economy: a drive band instead of relayed turns, a lean driven surface, explicit effort, folded task scripts (#372, #373, #375, #374)

**Decision:** Watching an unattended run costs no model turn: devcycle's hooks module draws the
run's progress in a band above the prompt. How much the starting session still relays is the live
knob `driveWatch`: `end`, the default, relays only the run's end, `wave` adds session starts,
finished waves, waits and stops, and `all` adds every task outcome, batched per task. Driven
sessions start with no MCP servers and only devcycle, superpowers and the plugins the live knob
`drivePlugins` names (`none` by default; `all` restores the full surface). A driven run's effort is
resolved once, recorded on the `drive:` row and passed to every session as `--effort` and
`CLAUDE_CODE_EFFORT_LEVEL`. Three coordinator turns per task fold into the scripts before them:
`task-dispatch.mjs` fills the implementer brief's lessons, `task-intake.mjs --compose-review`
writes the reviewer brief at `lean` and `standard`, and an accepted `task-verdict.mjs` commits the
task. `scripts/doctor.mjs` counts turns per stage and execution main turns per task, the figure the
folds move.

**Why:** a cycle costs roughly turns × context depth, since every turn re-reads its whole context
from the prompt cache. On 0.27.0, as the issues report it: relaying a run cost one main-loop turn
per line, about as much as a whole driven wave (#372); every driven session carried every plugin's
skills and hooks and every MCP server in each turn's prefix, and dropping the unused ones cut a
bare repo's first-turn prompt from about 32.0k to 28.1k tokens (#373); the execution coordinator
spent about eight main turns per task, several of them a script call that only fed the next (#374);
and a driven run's effort was inherited from the launching session's environment and recorded
nowhere (#375).

**Lean surface, not --bare:** `--bare` and `--safe-mode` disable installed plugins' hooks, which
carry devcycle's agent tracing and subagent budget governor, and `--setting-sources` without the
user source would drop the user's permissions and devcycle's own enablement. So a driven session
gets `--strict-mcp-config` with an empty `--mcp-config`, and a `--settings` override whose
`enabledPlugins` turns off every listed plugin outside the keep set; when the plugin list cannot be
read, it starts with the full plugin surface and the log says so.

**Effort precedence:** `scripts/claude-settings.mjs` resolves effort from `CLAUDE_EFFORT`, else the
model's `modelSettings` `effortLevel`, else `effortLevel`, reading local, project and user settings
in that order, else `default`; a value outside `low|medium|high|xhigh|max` is unresolvable and
stops the start; a settings file takes `low|medium|high|xhigh` only, since Claude Code drops its `max`,
so a `max` there is skipped and the next source decides. At the driver, `--effort` outranks the row's `effort=`, which outranks a resolution
at driver start for a row written without one (never written back), and `default` passes no
`--effort` and no `CLAUDE_CODE_EFFORT_LEVEL`. The session's environment never carries `CLAUDE_EFFORT`:
Claude Code writes it as output for the Bash and hook children of the launching session, which is why
the resolver reads it, and reads nothing back; `CLAUDE_CODE_EFFORT_LEVEL` is the inbound override, so
the driver sets it to the `--effort` level, or removes it at `default`, and an ambient value cannot
beat the flag.

**Doctor figures:** every per-turn figure counts model requests, not transcript records: Claude Code
writes one record per content block, so a request with thinking, text and a tool call is three
records sharing a `requestId`, and counting records overstated a real session's cost about 2.9 times
and its turns by about a third. `collapseRequests` in `scripts/doctor.mjs` merges a request's records
once (first record's stage and time, the greatest `output_tokens`' usage, every record's content),
so turns, dollars, depth bands and `turnsByStage` share one unit. Historical `$/turn` and cost
figures therefore drop for sessions with multi-block requests. `turnsPerTask` and
`execMainTurnsPerTask` count each run's planned tasks once: the workload sensor writes the same
`plannedTaskCount` into every session window of a run, so summing per session divided a run split
across N sessions by N times its tasks. Stage attribution in `attributeForwardFill` changed with the
driven-session fixture: a repeat of the current skill tag no longer resets the signalled stage, which
moves the historical cost-by-stage split of every forward-filled session (one real session moved
from $3.34 to $0.67 "resumed (stage unknown)").

**Band data owner:** the driver writes `.devcycle/drive-progress.json` on every log line and on a
heartbeat, from `scripts/wave-setup.mjs`'s wave and task positions, so nothing re-derives them; the
hooks module reads only that file, never the log or the ledger.

**Budgets:** the `driveWatch` and `drivePlugins` flag lines in each entry command's resolver block
(+16) and, in references/config.md, their two roster rows and the four-knob live sentence (+3)
raise the runtime surface, `commandMax` (commands/continue.md is the longest command) and every
closure that reads references/config.md; continue.md's live-knob sentence is reworded in place.
references/drive.md grows (+9) by its row's `effort=` and the `null`-effort rule, `--plugins` on
the start commands, a step 5 that arms the follow only above `driveWatch: end`, and step 6's
`--status` answer and `/effort` line, raising the runtime surface and the closure of
commands/continue.md, the one entry point that reads it.
The folded per-task cycle drops executing-waves' hand-run lessons bullet and grows its steps 4–6 by
the `--compose-review` and verdict-commit calls, and references/ledger.md § Task scripts and
references/commit-convention.md § The task commit each name those folds, moving every closure that
cites either; planning-waves' Lessons sentence loses a line.

```text
budget: surface-budget.json surfaceTotal 6376
budget: surface-budget.json commandMax 183
budget: context-budget.json commands/continue.md 67339
budget: context-budget.json commands/cycle.md 75775
budget: context-budget.json commands/learn.md 16837
budget: context-budget.json commands/maintain.md 18016
budget: context-budget.json commands/onboard.md 17125
budget: context-budget.json commands/reconcile.md 24562
budget: context-budget.json commands/review.md 25192
budget: context-budget.json commands/verify.md 24290
budget: context-budget.json playbooks/executing-waves.md 107886
budget: context-budget.json playbooks/finishing-the-cycle.md 48285
budget: context-budget.json playbooks/learning-from-sessions.md 62422
budget: context-budget.json playbooks/maintaining-the-repo.md 64373
budget: context-budget.json playbooks/onboarding-a-repo.md 30784
budget: context-budget.json playbooks/planning-waves.md 72657
budget: context-budget.json playbooks/receiving-review.md 112263
budget: context-budget.json playbooks/reviewing-code.md 93485
budget: context-budget.json playbooks/reviewing-the-branch.md 52996
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 85748
budget: context-budget.json playbooks/verifying-on-device.md 53694
```

## 2026-10-24 — `auto` picks for me on onDeviceGate and reviewDepth; on-device skips from branch review (#368, #367, #338, #296, #323)

**Decision:** `auto` on `onDeviceGate` and `reviewDepth` now means *pick for me*, as it already
did on the four `*Model` knobs. Both knobs fall back to `auto` itself, and the owning playbook
decides at stage time; neither falls back to a profile row any more. `onDeviceGate: auto` has the
agent launch the app and settle what it can. The human then answers one batch of proposed verdicts
and the items that need eyes. `human-required` and `auto-ok` keep their meanings.
`reviewDepth: auto` sizes a ref-range review from its diff (`playbooks/reviewing-code.md` § 3).
A new explicit value, `profile`, takes the profile's branch-review row, which is what unset used
to do. The profile matrix in `references/config.md` loses its on-device row, so `lean` no longer
implies `auto-ok`. Branch review now decides whether anything renders
(`references/checklist.md` § Applicability) and, when nothing does, hands straight to finish.

**Why:** users read `onDeviceGate: auto` as "automate where possible", but it meant "take the
profile's row", while the same word meant "pick for me" on the model knobs (#367). Under the
default gate the human answered one question per item, including items a DOM read settles (#367,
#323). A cycle with nothing to render still paid a whole session to say so (#368).

**Supersedes:** `references/config.md` § Knob resolution step 2's reading of `auto` as *let the
profile govern this* (the 2026-07-27 entry) for these two knobs, and the profile matrix's
on-device row. A cycle in flight sees its recorded values differ from `auto` once after upgrading
and is asked about them; that is intended.

**Budgets:** `references/model-routing.md`'s Auditability paragraph grew by one outcome form
(#296), charged to every closure that reads it. The § Applicability, § Checklist header, § Tiers,
§ Launch contract and § Verdicts sections of references/checklist.md raise the runtime surface and
the closures of the two playbooks that read it, playbooks/executing-waves.md and
playbooks/verifying-on-device.md; moving the trace out of verifying-on-device.md offsets a little
of that. `reviewDepth: auto`'s rule in playbooks/reviewing-code.md § 3 and its depth line in
§ 4, branch review's depth line, report line and `review-depth` append, and the ledger's
`review-depth` value grow the two review playbooks and every closure citing them or
references/ledger.md; branch review's § Configuration drops its `single` | `panel` enumeration. The on-device walkthrough's six steps, its gate table and its four-verdict results template grow playbooks/verifying-on-device.md and its closure (commands/verify.md's refs-only closure counts only cited references, so it does not move); the driver's target and Bash lines change in place. The on-device skip puts its decision and procedure in playbooks/reviewing-the-branch.md § Handoff, which now also reads references/checklist.md § Applicability, and gives references/handoff.md a second block exception, a zero-width stage-line sentence and one boundary row, so every closure that reads handoff.md whole grows with it; the playbook's compaction-hint bullet, which the handoff table already covers, is dropped.

```text
budget: context-budget.json references/model-routing.md 9168
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 85568
budget: context-budget.json playbooks/taking-the-fast-path.md 51105
budget: surface-budget.json surfaceTotal 6333
budget: context-budget.json playbooks/executing-waves.md 106413
budget: context-budget.json playbooks/verifying-on-device.md 53541
budget: context-budget.json commands/continue.md 66274
budget: context-budget.json playbooks/reviewing-code.md 93332
budget: context-budget.json playbooks/reviewing-the-branch.md 52843
budget: context-budget.json commands/cycle.md 74652
budget: context-budget.json playbooks/finishing-the-cycle.md 48132
budget: context-budget.json playbooks/planning-waves.md 72500
budget: context-budget.json playbooks/receiving-review.md 112110
budget: context-budget.json playbooks/scoping-the-request.md 30309
budget: context-budget.json playbooks/writing-the-findings-document.md 62508
budget: context-budget.json references/handoff.md 11283
```

## 2026-10-23 — The green gate proves each task commit in a scratch worktree (#324, #336)

**Decision:** `scripts/task-commit.mjs` commits an accepted task, then runs its gate command in a
scratch worktree detached at that commit (`scripts/commit-proof.mjs`), and takes the commit back
when that proof is red. It no longer takes `--subset-cmd`, runs `scripts/foreign-change-check.mjs`
or defers a red to a concurrent sibling. Ignored `node_modules`, `.venv`, `venv` and `vendor`
directories are linked into the worktree, workspace links in a `node_modules` pointed at the
worktree's own packages and `.bin` links resolving through them. Known limits, each a
`# devcycle-proof-limit:` line in the gate capture: an editable install in a linked `.venv`/`venv`
pointing into the checkout, a linked `vendor/`, whose Composer path-repository links may read the
checkout, and submodules, which the worktree never populates, so a gate reading one is red there.
A `.bin` link with an absolute target into the checkout reads it too; that is documented in
`references/evidence.md` only. One lock beside the ledger serializes the calls, and a
second one returns `busy`. The run-record schema keeps `gate-deferred-foreign-change`, so records
written before stay valid; `task-commit.mjs` writes it for no ledger line, old or new.

**Why:** the gate ran in the shared checkout while siblings were still editing it. A red there with
foreign dirty paths fell back to the task's own tests, which a sibling could redden too when they
observe the whole repo (#324), and a green proved a tree holding unfinished sibling work, not the
commit that landed (#336). A worktree at the commit holds no sibling edit, so its red is the task's
own and its green is the commit's. A registration a crash leaves behind is left to git's own gc
(`gc.worktreePruneExpire`). Supersedes the 2026-10-12 entry's `--subset-cmd`.

**Amended (the user, 2026-10-23):** a proof that could not run is no longer treated like a red.
The commit is undone as for one, but no round is spent and nothing is attributed to the task:
`task-commit.mjs` returns `proof-unrunnable` with the reason, a user decision. A gate printing more
than the capture's 256 MB buffer counts as could-not-run too. A re-proof of a commit the ledger
already records as `committed` never undoes an unrunnable proof, since that line would then name a
sha the branch no longer has: it returns `proof-unrunnable` and changes nothing.

**Amended (branch review, 2026-10-23):** the same guard covers a red re-proof of a commit the ledger
already records as `committed`. Design step 8 undid it, which left the `committed` line and the
run-record row naming a sha the branch no longer has, and added a `rejected (green gate)` line
after `committed`. It now returns `unproven-commit` and changes nothing; the user decides.

**Budgets:** `references/evidence.md` grew 39 B (the proof-line bullet, the moved
`foreign-change-check.mjs` invocation), charged to every closure that reads it: planning-waves,
profiling-sessions, reviewing-code, taking-the-fast-path and writing-the-findings-document, and
evidence.md's own ceiling, each raised by that growth less its old headroom (+39, +20, +39, +30,
+30, +20). `references/commit-convention.md`'s invocation line grew 24 B, raising
learning-from-sessions and onboarding-a-repo +24 each. executing-waves rose +152 for a 148 B
closure growth: its own step 6–7 rewrite (+192 B) and both references, less
`references/ledger.md`'s −107 B; its two new lines raised `surfaceTotal` +2. The branch review's
fixes then added 136 B to `references/evidence.md` (what the known-limit line means), raising
every closure above that reads it whole — and receiving-review and sweeping-mechanical-changes, which
had room before; executing-waves also carries its step 7 `unproven-commit` way out and
`references/resume.md`'s restored `deferred` row. Those edits' three new lines raised
`surfaceTotal` to 6146, and step 6's `proof-unrunnable` (+170 B, two lines) to 6148. The second
review round's fixes added 156 B to `references/evidence.md` (the `vendor` and `.bin` limits),
raising each closure above that reads it by that much, receiving-review and
sweeping-mechanical-changes 162 B with `references/resume.md`'s +6 B; executing-waves rose 553 B,
its step 6–7 account of an unproven commit's way out (+352 B) plus `references/ledger.md`'s +45 B.
Their six new lines raised `surfaceTotal` to 6154.

```text
budget: surface-budget.json surfaceTotal 6154
budget: context-budget.json playbooks/executing-waves.md 100158
budget: context-budget.json playbooks/learning-from-sessions.md 62274
budget: context-budget.json playbooks/onboarding-a-repo.md 30636
budget: context-budget.json playbooks/planning-waves.md 72144
budget: context-budget.json playbooks/profiling-sessions.md 38958
budget: context-budget.json playbooks/receiving-review.md 111676
budget: context-budget.json playbooks/reviewing-code.md 92203
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 84949
budget: context-budget.json playbooks/taking-the-fast-path.md 50486
budget: context-budget.json playbooks/writing-the-findings-document.md 61967
budget: context-budget.json references/evidence.md 12371
```

## 2026-10-23 — `git worktree` stays denied to guarded dispatches (L16, #324)

**Decision:** `hooks/block-destructive-git.mjs` keeps `worktree` out of its read-only set, so an
implementer, task reviewer, red-team reviewer or spec reviewer is still denied every `git worktree`
call. No hook behavior changes.

**Why:** the per-commit proof is the coordinator's, run inside `scripts/task-commit.mjs`, and a
script's own git calls are child processes the hook never sees: it judges Bash tool calls only.
Guarded dispatches judge from the gate capture. `add` writes `.git/worktrees/`, `add -b`/`-B`
creates or moves a branch, `remove --force` deletes a checkout's uncommitted work, and `prune`
drops other worktrees' registrations.

## 2026-10-23 — budget raised for the Files-block path grammar (#354)

**Decision:** `tests/fixtures/context-budget.json` raises `playbooks/planning-waves.md`
71641→71813, by exactly the bytes the task template's `**Files:**` clause adds.

**Why:** a plan's `**Files:**` block is now read with brace lists expanded and with prose that
merely contains a `/` rejected. Two of those rules change what a plan author must write — an
extensionless path outside its `Create:`/`Modify:`/`Test:` list counts only as a code span — and
the task template is the one place a plan author is told the block's grammar.

```text
budget: context-budget.json playbooks/planning-waves.md 71813
```

## 2026-10-16 — An unattended start needs the user's answer in the session; handoffs record when they are safe (#357, #355)

**Decision:** `/devcycle:continue` starts the unattended driver only in a session where the user
answered a question whose chosen option starts or resumes the run. The `executionMode` knob's
`unattended` value stays the user's standing preference: it puts **Start unattended** first and
recommended, and no longer skips the question. No knob path writes an `auto` row. A start the
auto-mode classifier or another permission check denies prints a `!` line the user can type in the
same session. Separately, a new optional state-file row, `- handoff: pending|ready <stamp>`,
written only by `scripts/handoff-mark.mjs`, records whether the last boundary completed. It is
marked ready last at every boundary and checked by `/devcycle:continue`, which warns before
resuming a stage whose previous session never reached its handoff. While dispatched work is in
flight, no message names the clear. A new knob, `handoffNotification` (`off` | `terminal` |
`push` | `both`, fallback `off`), notifies the user when a handoff is ready and when an unattended
run stops for them. The value is `terminal`, not the approved spec's `bell`: the hooks module's
`$.ui.notify` writes through the user's `preferredNotifChannel` (a bell in Terminal.app, a banner in
iTerm2, kitty and Ghostty), so `bell` would overpromise. The spec text keeps `bell` because a
planning artifact is not committed.

**Why:** auto mode's classifier sees only the transcript. A start authorized by plugin config it
never sees was denied as Instruction Poisoning on consecutive days (#357), while every start that
followed an in-session answer passed. A consent that never reaches the transcript cannot be told
apart from a fabricated one. Separately, a waiting message that forward-narrated "then `/clear` +
`/devcycle:continue`" while subagents still ran was acted on mid-stage, and nothing on disk could
show that the handoff had not happened (#355).

**Supersedes:** the 2026-10-13 entry's opt-in clause, "It is the user's answer at **execution
start**, or the `executionMode` knob the user set". The opt-in is now the user's answer at
execution start alone; the knob orders that question.

**Budgets:** the `handoffNotification` flag line in each of the eight entry commands (+8) and its
roster row in references/config.md (+1) move the figures below; every closure that cites
references/config.md takes in that row too. The handoff-mark boundary rule, the in-flight rule and
the same-session pending rule in references/handoff.md raise its bytes and every closure citing it.
The start confirm, the ! fallback and the stop notice in references/drive.md move its closures again.
The not-ready question, the pending marks in commands/continue.md and commands/cycle.md, and the
in-flight clause of references/delegation.md move commandMax and those closures.

```text
budget: surface-budget.json surfaceTotal 6141
budget: surface-budget.json commandMax 181
budget: context-budget.json commands/continue.md 65605
budget: context-budget.json commands/cycle.md 74168
budget: context-budget.json commands/learn.md 16775
budget: context-budget.json commands/maintain.md 17954
budget: context-budget.json commands/onboard.md 17063
budget: context-budget.json commands/reconcile.md 24500
budget: context-budget.json commands/review.md 25130
budget: context-budget.json commands/verify.md 24228
budget: context-budget.json playbooks/executing-waves.md 99063
budget: context-budget.json playbooks/finishing-the-cycle.md 47785
budget: context-budget.json playbooks/learning-from-sessions.md 62250
budget: context-budget.json playbooks/maintaining-the-repo.md 64327
budget: context-budget.json playbooks/onboarding-a-repo.md 30612
budget: context-budget.json playbooks/planning-waves.md 71641
budget: context-budget.json playbooks/receiving-review.md 111380
budget: context-budget.json playbooks/reviewing-code.md 91872
budget: context-budget.json playbooks/reviewing-the-branch.md 49248
budget: context-budget.json playbooks/scoping-the-request.md 29777
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 84629
budget: context-budget.json playbooks/taking-the-fast-path.md 50164
budget: context-budget.json playbooks/verifying-on-device.md 44772
budget: context-budget.json playbooks/writing-the-findings-document.md 61645
budget: context-budget.json references/config.md 14343
budget: context-budget.json references/delegation.md 10750
budget: context-budget.json references/handoff.md 10793
```

## 2026-10-16 — An independent spec-claims review before the brainstorm approval question (#304)

**Decision:** brainstorm dispatches a new read-only agent, `devcycle:spec-reviewer`, at the session
tier once the spec is written and the authored-claims lint passes, alongside upstream's builder
check. It verifies the spec's repo claims against live code; its findings are fixed in the spec, and
any only the user can settle join the builder check's single round of questions. The result is
recorded on the state file's `spec:` line and as a neutral `spec-review` run-record event. It runs
at every profile and adds no state-machine gate.

**Why:** users kept answering the approval question with "review the spec against live code" (#304,
with #325 and #339 as later evidence). Upstream superpowers 7.0.0's builder check covers whether a
spec is plannable, but reads its repo claims on trust; this cycle's own first draft carried two
false repo claims that only a reviewer opening the code caught.

**Supersedes:** the 2026-09-05 entry's three guarded origins for the git guard: it now guards four, the spec reviewer included, since that agent shares the checkout with the session that wrote the spec.

**Budgets:** the new agents/spec-reviewer.md (+38 lines), the fourth note in commands/cycle.md
(+8) and the reflowed never-profile-conditional sentence in references/config.md (+1) raise
`surfaceTotal` 6022 → 6069 (+47). references/config.md's own bytes rise 14249 → 14283 (+34), and
every closure citing it by the same 34 bytes. commands/cycle.md's closure also takes in its fourth
note (69722 → 70757); commands/continue.md's (59988 → 60213) and playbooks/executing-waves.md's
(96948 → 97141) also take in the `spec-review` writer and event lines in references/ledger.md and
the annotated `spec:` line in references/resume.md. Every moved entry carries its own `budget:`
line below, at the figure `node scripts/validate.mjs` measured.

```text
budget: surface-budget.json surfaceTotal 6069
budget: context-budget.json commands/continue.md 60213
budget: context-budget.json commands/cycle.md 70757
budget: context-budget.json commands/learn.md 16652
budget: context-budget.json commands/maintain.md 17831
budget: context-budget.json commands/onboard.md 16940
budget: context-budget.json commands/reconcile.md 24377
budget: context-budget.json commands/review.md 25007
budget: context-budget.json commands/verify.md 24105
budget: context-budget.json playbooks/executing-waves.md 97141
budget: context-budget.json playbooks/finishing-the-cycle.md 45863
budget: context-budget.json playbooks/learning-from-sessions.md 62041
budget: context-budget.json playbooks/maintaining-the-repo.md 64118
budget: context-budget.json playbooks/onboarding-a-repo.md 30552
budget: context-budget.json playbooks/planning-waves.md 69719
budget: context-budget.json playbooks/reviewing-code.md 91663
budget: context-budget.json playbooks/reviewing-the-branch.md 47326
budget: context-budget.json playbooks/verifying-on-device.md 42850
budget: context-budget.json references/config.md 14283
```

## 2026-10-13 — Unattended execution: chosen at execution start, started by /devcycle:continue

**Decision:** a cycle's execution style is chosen when it reaches the execution stage, by the
`/devcycle:continue` that resumes it, not at planning's close; a new knob, `executionMode`
(`ask` | `manual` | `unattended`, fallback `ask`), can give that answer in advance. The 2026-10-08
entry's four rules become:
- **The opt-in is the user's act.** It is the user's answer at **execution start**, or the
  `executionMode` knob the user set; nothing else opts a cycle in.
- **The driver stands in for the user at one gate.** A driver started by a `/devcycle:continue`
  the user invoked on an opted-in cycle — including that session's automatic restart of a
  resumable end — counts as the user at the **wave→wave** await gate of `references/handoff.md`,
  and at no other gate.
- **Every wave still gets a fresh session.** Unchanged.
- **An agent never acts for the user.** An agent never opts a cycle in, never answers a gate, and
  never starts a driver outside `/devcycle:continue`'s start path.

The driver enforces what it can structurally: it refuses a start from a driven session
(`DEVCYCLE_DRIVE_TOKEN` set) and while a live lock exists. The `CLAUDECODE` + `session=` +
"before the first driven session ends" check is removed, and so is `--check-sandbox`'s
`sessionHash`.

**Why:** asked at planning's close, the question came before the `/clear` execution needs, so the
session that recorded the answer could neither watch the run nor restart it, and a run's end
waited for a human to start it again (#348, #349). A restart of a resumable end needs no new
answer (D2), which a one-shot grant would contradict. **Considered and rejected:** a nonce that
`wave-setup.mjs` mints and the driver's pre-flight consumes. Any agent can run `wave-setup.mjs`,
so the nonce would prove nothing the prose rule does not; the guard stays a rule, as the
2026-10-08 entry's rule 4 already was. The execution-start surface lives in a new
references/drive.md, read by section only at stage: execution, so commands/continue.md stays at its
174-line ceiling; the surface total and the closures that load it rise by its sections.

**Supersedes:** the 2026-10-08 entry's rules 1, 2 and 4 as worded there (rule 3 stands), and the
`session=` field of its `drive: auto` row. Settled at branch review, it also supersedes the design's
§1 rule that a `sweep-fallback` answer is recorded `task=drive`: the stop names its task and the
answer is recorded `task=<n>`, since a `task=drive` line leaves the task at its sweep decision and
the next driven session stops on it again.

**Budgets:** the `executionMode` flag line in each entry command's resolver block (+8) and, in
references/config.md, the roster row (+1) and the two-knob live sentence (+2) raise the measured
runtime surface 5901 → 5912 (+11); the new references/drive.md and the surface edits that point at
it raise it on to 6022 (+110), so `surfaceTotal` moves 5904 → 6022 (+118). Each command's context
figure rises by its own flag line, and every entry whose closure cites references/config.md by that
file's growth. commands/continue.md's closure also takes in references/drive.md's sections and the
ledger event-line section they load (→ 59988); references/handoff.md's own bytes move by its
rewritten Unattended execution paragraph (→ 9038), and the closures that read it whole by the same
3 bytes; executing-waves.md rises by its ledger-slot pre-flight step and the references it reads
(→ 96948), and planning-waves.md falls by its removed opt-in gate (→ 69685). Every moved entry carries its own `budget:` line below,
at the figure `node scripts/validate.mjs` measured.

```text
budget: surface-budget.json surfaceTotal 6022
budget: context-budget.json commands/continue.md 59988
budget: context-budget.json commands/cycle.md 69722
budget: context-budget.json commands/learn.md 16618
budget: context-budget.json commands/maintain.md 17797
budget: context-budget.json commands/onboard.md 16906
budget: context-budget.json commands/reconcile.md 24343
budget: context-budget.json commands/review.md 24973
budget: context-budget.json commands/verify.md 24071
budget: context-budget.json playbooks/executing-waves.md 96948
budget: context-budget.json playbooks/finishing-the-cycle.md 45829
budget: context-budget.json playbooks/learning-from-sessions.md 62007
budget: context-budget.json playbooks/maintaining-the-repo.md 64084
budget: context-budget.json playbooks/onboarding-a-repo.md 30518
budget: context-budget.json playbooks/planning-waves.md 69685
budget: context-budget.json playbooks/receiving-review.md 108214
budget: context-budget.json playbooks/reviewing-code.md 91629
budget: context-budget.json playbooks/reviewing-the-branch.md 47292
budget: context-budget.json playbooks/scoping-the-request.md 27915
budget: context-budget.json playbooks/verifying-on-device.md 42816
budget: context-budget.json references/config.md 14249
budget: context-budget.json references/handoff.md 9038
```

## 2026-10-12 — One gate command per task, captured by a helper

**Decision:** a plan's header names the repo's whole verification gate on one `**Verification
gate:**` line, and `gateCommand` in `scripts/task-files.mjs` is the one resolver of a task's gate:
a convention task's parenthetical, any other task's header line. `scripts/capture-evidence.mjs`
writes every evidence capture, running that gate unless `--cmd` names another command, and prints
the report lines to copy. `task-dispatch.mjs` ends every implementer brief with a `**Gate
command:**` line. `evidence-completeness-check.mjs --task <id>` holds a report's `cmd:` to that gate
unless a `- Narrowing:` line explains the difference. The green gate runs `task-commit.mjs` with
`--test-cmd` set to the wave setup's `gateCmd` and `--subset-cmd` set to its `testCmd`. The
evidence contract is version 2. The authored-claims lint skips the lines under a report's Tail
field, and a red attributed as pre-existing, flaky, unrelated or environmental needs its
`<task-id>-flaky.txt` reproduction cited.

**Why:** truthful reports bounced at intake on counts quoted in their captured tail (#281) and on
dotnet test summaries (#283), while a capture's header, the report's `cmd:` and the task's gate
were three hand-copied strings free to drift (#282, #337), and a red explained away needed no
reproduction (#333). To offset the growth, `references/evidence.md` lost its hand-written capture
template and brace-group rule, a restated description of the concurrent-wave case, and two
asides, so its own bytes stay under their entry; the playbooks' figures rise by their own new lines.

**Supersedes:** the hand-written `{ echo "# devcycle-cmd: …"; …; } > file 2>&1` capture
template; the test command scraped from a task's steps as the green gate's whole-suite run.

```text
budget: surface-budget.json surfaceTotal 5904
budget: context-budget.json commands/cycle.md 69441
budget: context-budget.json playbooks/executing-waves.md 96199
budget: context-budget.json playbooks/planning-waves.md 71672
```

## 2026-10-10 — Closures stop creeping back up

**Decision:** the two files sitting exactly at their line ceilings get headroom by deletion and
compression, never by moving text into another file: `commands/cycle.md` 174 → 164 lines and
`playbooks/learning-from-sessions.md` 320 → 310. The ceilings (`commandMax` 174, `playbookMax`
320) stay. `scripts/validate.mjs` check 9 now prints a notice on stdout, never a failure, for a
command or playbook within `NEAR_CEILING_LINES` (5) lines of its ceiling, so growth toward a
ceiling is visible before an edit fails on it. Commands are now gated as entry points: check 15
holds each `commands/*.md`, like each playbook, to a `tests/fixtures/context-budget.json` entry for
its own bytes plus every reference it cites, set at today's measured refs-only figure, and
`scripts/budget-fixture-check.mjs` requires that fixture for a command edit. A reference read by
prefix or by section from `FAN_IN_THRESHOLD` (8) or more surface files must carry its own entry,
gating only its own bytes, set at today's figure; an entry stays valid and keeps gating after the
reference falls below the threshold.

The ceilings ratchet down as well as up. Check 15 fails a `context-budget.json` entry that sits
more than max(`RATCHET_FRACTION` 1%, `RATCHET_MIN_BYTES` 256 B) above its measured bytes, and
prints the fixture and `budget:` lines to paste, so a cut lowers its ceiling in the same change.
Check 28 now fails a fixture value that differs from the newest `budget:` line for its key, in
either direction, so a lowered entry records its figure as a raised one does. The thresholds —
fan-in 8, ratchet max(1%, 256 B), near-ceiling 5 lines — are named constants in
`scripts/validate.mjs`, chosen by judgment rather than measured.

**Why:** a file at its ceiling turns any edit that adds a line into a baseline raise, which is how
ceilings creep. `cycle.md` lost a paragraph restating the `profile`'s engine choice, which
`references/config.md` owns, plus re-wraps; `learning-from-sessions.md` lost clauses restating what
its Modes section already states and a historical note, plus re-wraps. The playbook's refs-only
closure falls 62130 → 61777 bytes, its restored `artifactFresh` rationale included, and
`surfaceTotal` 5911 → 5893, the fast path's third evidence read and a re-wrap included. An entry
left above its figure after a cut lets the freed bytes grow back unreviewed; the 256 B floor keeps a
small file's re-wrap from tripping the ratchet.

**Supersedes:** check 15's playbook-only scope; check 28's at-or-below rule; check 9's failures
are unchanged.

```text
budget: surface-budget.json surfaceTotal 5893
budget: context-budget.json playbooks/learning-from-sessions.md 61777
budget: context-budget.json playbooks/planning-waves.md 71372
budget: context-budget.json commands/continue.md 50265
budget: context-budget.json commands/cycle.md 69365
budget: context-budget.json commands/doctor.md 2161
budget: context-budget.json commands/learn.md 16337
budget: context-budget.json commands/maintain.md 17516
budget: context-budget.json commands/onboard.md 16625
budget: context-budget.json commands/reconcile.md 24062
budget: context-budget.json commands/review.md 24692
budget: context-budget.json commands/verify.md 23790
budget: context-budget.json references/branch.md 6844
budget: context-budget.json references/config.md 14019
budget: context-budget.json references/delegation.md 10601
budget: context-budget.json references/evidence.md 12059
budget: context-budget.json references/handoff.md 9035
budget: context-budget.json references/model-routing.md 9090
budget: context-budget.json references/output.md 756
```

## 2026-10-10 — Section-scoped reads: a step loads only the section it executes

**Decision:** a citation may name one `##` section of a reference instead of the whole file, as
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/<file>.md <slug>` on one line in
one code span. It converts only where the citing step executes exactly that section and nothing
else in the file, its preamble included; `references/README.md` § Citation grammar owns the rule,
`scripts/validate.mjs` check 4 fails a slug no heading of its file has, and check 15 counts only
the section's bytes. Converted: `commands/continue.md`'s run-record pointer (`ledger.md
the-run-record`) and step 2b (`config.md knob-channel`); `references/resume.md`'s `knobs-changed:`
row (`ledger.md the-event-line`, a section the ledger's preamble gave up for it);
`references/handoff.md`'s depth probe and its `Continue` test (both `delegation.md
the-stage-budget`); `references/evidence.md`'s envelope pointer (`delegation.md return-envelopes`);
and `playbooks/taking-the-fast-path.md`'s step 2 (`evidence.md the-three-evidence-classes`,
`evidence.md file-backed-evidence`, `evidence.md reviewer-verdicts`), step 4 (`commit-convention.md
scoping-the-commit`) and Delegation paragraph (`delegation.md the-short-paths`, `delegation.md
the-stage-budget`). The fast path's resume pointer becomes a bare owner mention:
`/devcycle:continue` has already read `references/resume.md` at its ownership check.

**Why:** a scan of top-level session transcripts (a scratch script, not committed; subagent reads
excluded) found the fast path ran once (n=1, a dogfooding run reading 3 of its 11 closure files),
while `/devcycle:continue` ran in roughly a thousand sessions and on 0.22+ read
`references/resume.md` almost always, `references/handoff.md` in about two thirds, and
`config.md`, `evidence.md` and `delegation.md` in about a fifth each (per-file rates are
session-wide). `continue` is the hot path, and whole-file reads loaded sections its steps never
execute. Refs-only bytes (`node scripts/context-report.mjs --json`), before → after:

| Entry point | Before | After | Change |
| --- | --- | --- | --- |
| commands/continue.md | 74341 | 50265 | −24076 (−32.4%) |
| commands/cycle.md | 78534 | 69735 | −8799 (−11.2%) |
| playbooks/executing-waves.md | 95816 | 96027 | +211 |
| playbooks/finishing-the-cycle.md | 54549 | 45596 | −8953 |
| playbooks/planning-waves.md | 71211 | 71335 | +124 |
| playbooks/profiling-sessions.md | 47143 | 38646 | −8497 |
| playbooks/receiving-review.md | 115525 | 108003 | −7522 |
| playbooks/reviewing-code.md | 91394 | 91418 | +24 |
| playbooks/reviewing-the-branch.md | 56012 | 47059 | −8953 |
| playbooks/scoping-the-request.md | 27812 | 27912 | +100 |
| playbooks/sweeping-mechanical-changes.md | 89131 | 81609 | −7522 |
| playbooks/taking-the-fast-path.md | 82256 | 48690 | −33566 (−40.8%) |
| playbooks/verifying-on-device.md | 51536 | 42583 | −8953 |
| playbooks/writing-the-findings-document.md | 66648 | 59799 | −6849 |

The four rises are closures that still load whole files whose citation lines grew:
references/ledger.md +87 bytes (its event-line heading), references/handoff.md +100,
references/evidence.md +24. learning-from-sessions (62130) and onboarding-a-repo (30288) did not
move; their fixture values drop to the measured figure. `surfaceTotal` rises 5894 → 5911: the
section reads and the citation-grammar bullet add runtime-surface lines.

Each conversion was checked by running its command and reading the output beside the citing step:

- commands/continue.md preamble → `the-run-record`: executes only this section (the `event` row).
- commands/continue.md step 2b → `knob-channel`: executes only this section.
- references/resume.md `knobs-changed:` row → `the-event-line`: executes only this section.
- references/handoff.md `Context depth:` paragraph → `the-stage-budget`: executes only this section.
- references/handoff.md `Continue` test → `the-stage-budget`: executes only this section.
- references/evidence.md § File-backed evidence → `return-envelopes`: executes only this section.
- playbooks/taking-the-fast-path.md step 2 → `the-three-evidence-classes`: executes only this
  section.
- playbooks/taking-the-fast-path.md step 2 → `file-backed-evidence`: executes only this section.
- playbooks/taking-the-fast-path.md step 2 → `reviewer-verdicts`: the rejection conditions its
  evidence must survive; its closing verdict shape is step 5's reviewer's, not step 2's.
- playbooks/taking-the-fast-path.md step 4 → `scoping-the-commit`: executes only this section.
- playbooks/taking-the-fast-path.md Delegation → `the-short-paths`: executes only this section.
- playbooks/taking-the-fast-path.md Delegation → `the-stage-budget`: executes only this section.

**Supersedes:** nothing; a whole-file read stays the default form, `references/model-routing.md`
stays one, and no reference is split.

```text
budget: surface-budget.json surfaceTotal 5911
budget: context-budget.json playbooks/executing-waves.md 96027
budget: context-budget.json playbooks/finishing-the-cycle.md 45596
budget: context-budget.json playbooks/learning-from-sessions.md 62130
budget: context-budget.json playbooks/onboarding-a-repo.md 30288
budget: context-budget.json playbooks/planning-waves.md 71335
budget: context-budget.json playbooks/profiling-sessions.md 38646
budget: context-budget.json playbooks/receiving-review.md 108003
budget: context-budget.json playbooks/reviewing-code.md 91418
budget: context-budget.json playbooks/reviewing-the-branch.md 47059
budget: context-budget.json playbooks/scoping-the-request.md 27912
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 81609
budget: context-budget.json playbooks/taking-the-fast-path.md 48690
budget: context-budget.json playbooks/verifying-on-device.md 42583
budget: context-budget.json playbooks/writing-the-findings-document.md 59799
```

## 2026-10-08 — Unattended execution: a driver the user started is the user at the wave→wave gate only

**Decision:** execution may run unattended, wave after wave, under a driver process the user starts,
which runs one fresh headless session per wave and stops for the user at every other gate. Four
rules bound it:
- **The opt-in is the user's act.** It is the user's answer at the planning→execution gate, given
  before the first driven session; nothing else opts a cycle in.
- **The driver stands in for the user at one gate.** A driver the user started after opting in
  counts as the user at the **wave→wave** await gate of `references/handoff.md` — the `/clear` and
  `/devcycle:continue` it would otherwise wait for — and at no other gate.
- **Every wave still gets a fresh session.** The driver ends each session at its wave boundary and
  starts the next wave in a new one, so the 2026-07-31 decision below (the context reset is binding
  at every boundary) is unchanged: the reset still happens, only the keystroke that triggers it moves
  to the driver.
- **An agent never acts for the user.** An agent can never opt a cycle in, start a driver on its own
  initiative, or override a gate. Every other gate a driven session reaches — a user decision, a
  failed check, a needed confirmation — stops the run and hands it back to the user.

**Why:** execution already runs one wave per session — 67 of 69 measured execution sessions on
versions 0.20 and later did, a median of four per execution stage — so every boundary waits on a
`/clear` + `/devcycle:continue` round trip that carries no judgment once the user has chosen, at
planning's close, to let the waves run. Letting a process the user started supply that keystroke
keeps the reset the 2026-07-31 numbers justify, while everything that does need judgment stays a
stop. Writing the bound down before any drive-mode code lands is what keeps "the driver may
continue" from widening into "an agent may continue".

**Supersedes:** nothing. It narrows how the 2026-07-31 await gate is satisfied at one boundary
(wave→wave) for a cycle the user opted in, and leaves that gate's wording, every other boundary and
every manual run as they are.

**Budgets:** `playbooks/executing-waves.md` ends below its 0.23.0 value (104814 → 95834 bytes),
but the context budgets summed over all playbooks rise net (983585 → 1005228, +21643), mostly
because receiving-review, sweeping-mechanical-changes and taking-the-fast-path each load 5631 bytes
more from the expanded references/ledger.md and references/resume.md. `surfaceTotal` rises net too
(5745 → 5894): the task scripts' contracts, the drive mode in `commands/continue.md` and the opt-in
gate add more runtime-surface lines than the executing-waves shrink removes. The maintainer accepted
both rises: what binds is executing-waves below its 0.23.0 value, with every risen entry carrying
its own `budget:` line below. references/commit-convention.md § The task commit
(task-commit.mjs's invocation and trailer) adds 11 lines to the runtime surface (5795 → 5806) and
853 bytes to each playbook whose closure cites it: executing-waves, learning-from-sessions,
onboarding-a-repo, sweeping-mechanical-changes and taking-the-fast-path. executing-waves.md
through the task scripts lowers the runtime surface 5830 → 5819 (−11 lines) and
playbooks/executing-waves.md's context 110214 → 94484 (−15730 bytes): the per-step bookkeeping
moved into scripts/task-*.mjs and the playbook no longer loads references/resume.md or
references/loops.md. The run-record table's writer cells in references/ledger.md add 36 bytes to
receiving-review, sweeping-mechanical-changes and taking-the-fast-path. The mid-wave label and the
unattended-execution clause in references/handoff.md add 9 lines to the runtime surface
(5842 → 5851) and 796 bytes to each playbook whose closure cites it: executing-waves
94484 → 95280, finishing-the-cycle 53662 → 54458, planning-waves 67991 → 68787, receiving-review
113517 → 114313, reviewing-the-branch 55125 → 55921, scoping-the-request 26925 → 27721,
sweeping-mechanical-changes 87136 → 87932, taking-the-fast-path 80261 → 81057,
verifying-on-device 50649 → 51445 and writing-the-findings-document 65761 → 66557.
The opt-in gate and its `drive:` row: `surfaceTotal` 5851 → 5884 (+33, the opt-in gate in
playbooks/planning-waves.md and the drive: row in references/resume.md); planning-waves
68787 → 70936 (+2149, the opt-in gate in playbooks/planning-waves.md); receiving-review
114313 → 114850 (+537, the drive: row in references/resume.md); sweeping-mechanical-changes
87932 → 88469 (+537, the drive: row in references/resume.md); taking-the-fast-path
81057 → 81594 (+537, the drive: row in references/resume.md).
The driver's `session=` rule: `surfaceTotal` 5888 → 5894 (+6); +91 bytes on each playbook whose
closure cites references/handoff.md, and 186 more on planning-waves (its opt-in gate, 70936 → 71213)
and on each that cites references/resume.md (receiving-review 115452, sweeping-mechanical-changes
89071, taking-the-fast-path 82196). The stale review-status rule in references/resume.md (an
earlier cycle's status file never counts): receiving-review 115452 → 115529 (+77);
sweeping-mechanical-changes 89071 → 89135 and taking-the-fast-path 82196 → 82260 (+64 each).

```text
budget: surface-budget.json surfaceTotal 5894
budget: context-budget.json playbooks/executing-waves.md 95834
budget: context-budget.json playbooks/finishing-the-cycle.md 54549
budget: context-budget.json playbooks/learning-from-sessions.md 62203
budget: context-budget.json playbooks/onboarding-a-repo.md 30301
budget: context-budget.json playbooks/planning-waves.md 71213
budget: context-budget.json playbooks/receiving-review.md 115529
budget: context-budget.json playbooks/reviewing-the-branch.md 56012
budget: context-budget.json playbooks/scoping-the-request.md 27812
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 89135
budget: context-budget.json playbooks/taking-the-fast-path.md 82260
budget: context-budget.json playbooks/verifying-on-device.md 51536
budget: context-budget.json playbooks/writing-the-findings-document.md 66648
```

## 2026-10-07 — Fifth hook-like component: the function-hook module

**Decision:** the plugin ships a fifth hook-like component beside the four settings hooks: a hooks
module, `hooks/devcycle-mod.mjs`, listed under `modules` in `hooks/hooks.json` and loaded by Claude
Code in-process, with its Node side in `hooks/mod-sink.mjs`.

**What it observes:** in a session that joined the active run, every subagent from its first step —
per-request context depth against the model's window, steps, tool-result characters — and on each
finished subagent turn one `agent-trace` run-record row under that subagent's agentId, written
during the cycle rather than once at its end. In an interactive session it shows the coordinator's
stage budget on the status line, reset at every stage change.

**Tiers:** `subagentBudget` sets the limiter. `warn`, the default, adds a budget note to a bounded
subagent's tool results from 15% of its context window, on the first crossing and then on every
fifth result; `enforce` also refuses `Read`, `Grep`, `Glob`, `WebFetch` and `WebSearch` at 20%, never
`Write`, `Edit` or `Bash`; `off` does neither. A fork or a teammate is never bounded. The note rides
the tool result's own `context`, errored or not, never the system prompt.

**Fail-open:** every non-streaming hook is registered with `.catch(($, e, next) => next(e))`, so a
failing hook passes the call through — the budget is a soft rule, and a broken guard must not stall
a cycle — and every hook that is not answering for itself returns `next`'s result, spread and
extended, because the settings hooks sit beneath it in one chain.

**Cross-check:** `hooks/dispatch-sensor.mjs` stays the owner of the per-dispatch facts and the
collector that survives `allowManagedModsOnly` and `--bare`; the module records only what it alone
can see, under the same agentId. Doctor's `mod-inactive` candidate flags a run on a module-shipping
version with `agent-depth` rows and no `agent-trace` rows, and a COLLECTION GAP line names a run
whose two kinds disagree on their distinct agentIds, so a missing collector is surfaced, never read
as zero.

**Trust delta:** a settings hook is a separate process that sees its own input; the module runs
inside Claude Code and sees prompts, tool calls and their results. It is not sandboxed, and
`claude plugin validate` lists every hook it registers and every engine call it makes. It writes
only run-record rows of ids, counts and enum values.

**Scope guards:** it does nothing below Claude Code 2.1.287, in the `claude -p` children devcycle's
workflows spawn (`workflows/lib/agent-cli.js` sets `DEVCYCLE_NESTED_RUN=1` for those alone), or in a
session that has not joined an active run. The run and the joined answer are re-derived on every
main-loop turn, whenever the state file changes or appears at the repo root, and — because
`/devcycle:cycle` and `/devcycle:continue` append the session's row mid-turn — after the main-loop
Bash call that appends it and at every subagent spawn while the session is not yet joined (a 2026-10-07
amendment from the plan review: one Node check per spawn, only until joined); only a positive
joined answer is cached, and the version and the child marker are read once per module load.

**Version floor:** devcycle's minimum Claude Code becomes 2.1.287, the first release of the
hooks-module API the module is written against (`docs/platform-notes.md` § (j)); CI's loader gate
runs on that floor and on the current pin, 2.1.292.

**Instructions file:** devcycle's own agent instructions move from the root `CLAUDE.md` to
`.claude/CLAUDE.md`, which Claude Code also reads as project instructions. Claude Code's plugin
validator warns that a `CLAUDE.md` at the plugin root is not loaded as project context, and
`--strict` turns that warning into a failure of both `claude plugin validate . --strict` and
`claude plugin validate .claude-plugin/plugin.json --strict`, the two checks the CI loader gate
runs. The three records whose `affected-files` named the root path now name `.claude/CLAUDE.md`, so
lesson matching keeps firing. `.claude/` thereby becomes a directory the plugin ships, and a
contributor's `.claude/` also holds untracked worktree checkouts and local settings, so
`scripts/self-dev-check.mjs` compares only git-tracked files on the repo side of every shipped
top-level directory.

**Budgets:** `playbooks/profiling-sessions.md` 46850 → 46866 (+16 bytes, the `mod-inactive` slug in
its issue-drafting list of Compliance candidates). The `subagentBudget` knob raises the runtime
surface 5727 → 5740 (+13 lines: the subagentBudget resolver flag in each of the eight entry
commands, the mint flag in `commands/cycle.md`, and the roster row and exception sentence in
`references/config.md`) and `commandMax` 172 → 174 (+2 lines, `commands/cycle.md`'s resolver flag
and mint flag). The roster row and exception sentence in `references/config.md` add 291 bytes to
every playbook whose closure cites it: `playbooks/executing-waves.md` 103894 → 104185,
`playbooks/finishing-the-cycle.md` 53024 → 53315, `playbooks/learning-from-sessions.md`
60712 → 61003, `playbooks/maintaining-the-repo.md` 63216 → 63507,
`playbooks/onboarding-a-repo.md` 29097 → 29388, `playbooks/planning-waves.md` 67353 → 67644,
`playbooks/receiving-review.md` 108014 → 108305, `playbooks/reviewing-code.md` 90756 → 91047,
`playbooks/reviewing-the-branch.md` 54487 → 54778 and `playbooks/verifying-on-device.md`
50011 → 50302 (+291 bytes each).
The hooks-module documentation raises the runtime surface again, 5740 → 5743 (+3 lines: +2, the
stage-budget sentence in `references/delegation.md`; +1, the agent-trace row in
`references/ledger.md`). Every playbook whose closure cites both references grows by 473 bytes
(+191, the stage-budget sentence in `references/delegation.md`; +282, the agent-trace row in
`references/ledger.md`): `playbooks/executing-waves.md` 104185 → 104658,
`playbooks/receiving-review.md` 108305 → 108778, `playbooks/sweeping-mechanical-changes.md` 81131 →
81604 and `playbooks/taking-the-fast-path.md` 74256 → 74729. Every playbook whose closure cites only
`references/delegation.md` grows by 191 bytes (+191, the stage-budget sentence in
`references/delegation.md`): `playbooks/finishing-the-cycle.md` 53315 → 53506,
`playbooks/learning-from-sessions.md` 61003 → 61194, `playbooks/maintaining-the-repo.md` 63507 →
63698, `playbooks/planning-waves.md` 67644 → 67835, `playbooks/profiling-sessions.md` 46866 → 47057,
`playbooks/reviewing-code.md` 91047 → 91238, `playbooks/reviewing-the-branch.md` 54778 → 54969,
`playbooks/scoping-the-request.md` 26638 → 26829, `playbooks/verifying-on-device.md` 50302 → 50493
and `playbooks/writing-the-findings-document.md` 65474 → 65665.
Branch review then corrects both references and the resume gate, raising the runtime surface 5743 →
5745 (+2 lines: +1, `references/delegation.md`'s stage-budget sentence now says what each
`subagentBudget` tier does and that only the human sees the stage meter; +1,
`commands/continue.md`'s knob-change step says `--compare` never lists `subagentBudget`). Every
playbook whose closure cites both references grows by 156 bytes (+96, `references/delegation.md`;
+60, the sentence in `references/config.md` naming the `live` roster mark that keeps the knob out of
`--compare`): `playbooks/executing-waves.md` 104658 → 104814, `playbooks/finishing-the-cycle.md`
53506 → 53662, `playbooks/learning-from-sessions.md` 61194 → 61350,
`playbooks/maintaining-the-repo.md` 63698 → 63854, `playbooks/planning-waves.md` 67835 → 67991,
`playbooks/receiving-review.md` 108778 → 108934, `playbooks/reviewing-code.md` 91238 → 91394,
`playbooks/reviewing-the-branch.md` 54969 → 55125 and `playbooks/verifying-on-device.md` 50493 →
50649. Every playbook whose closure cites only `references/delegation.md` grows by 96 bytes:
`playbooks/profiling-sessions.md` 47057 → 47153, `playbooks/scoping-the-request.md` 26829 → 26925,
`playbooks/sweeping-mechanical-changes.md` 81604 → 81700, `playbooks/taking-the-fast-path.md` 74729
→ 74825 and `playbooks/writing-the-findings-document.md` 65665 → 65761.
`playbooks/onboarding-a-repo.md`, which cites only `references/config.md`, grows by 60 bytes, 29388
→ 29448.

```text
budget: context-budget.json playbooks/profiling-sessions.md 47153
budget: surface-budget.json surfaceTotal 5745
budget: surface-budget.json commandMax 174
budget: context-budget.json playbooks/executing-waves.md 104814
budget: context-budget.json playbooks/finishing-the-cycle.md 53662
budget: context-budget.json playbooks/learning-from-sessions.md 61350
budget: context-budget.json playbooks/maintaining-the-repo.md 63854
budget: context-budget.json playbooks/onboarding-a-repo.md 29448
budget: context-budget.json playbooks/planning-waves.md 67991
budget: context-budget.json playbooks/receiving-review.md 108934
budget: context-budget.json playbooks/reviewing-code.md 91394
budget: context-budget.json playbooks/reviewing-the-branch.md 55125
budget: context-budget.json playbooks/verifying-on-device.md 50649
budget: context-budget.json playbooks/scoping-the-request.md 26925
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 81700
budget: context-budget.json playbooks/taking-the-fast-path.md 74825
budget: context-budget.json playbooks/writing-the-findings-document.md 65761
```

## 2026-10-07 — planning context safety, Plan A: the depth gate gets its own probe, the plan gates become one

**Decision:** the depth gate runs `scripts/depth-probe.mjs` directly instead of `doctor.mjs --depth`
(which stays, as an adapter), and a model id that does not parse as a priced family version is
measured against an assumed 1M window, labelled, instead of refused; an unpriced version older than
its family's newest priced model still fails the probe, its depth unknown. Budgets move by the
measured amounts below; nothing is offset.

**Why:** the gate loaded doctor's whole import closure to read one usage record, and a refusal on a
brand-new model blinded the gate exactly when it is least trusted.

**Fourth hook:** the plugin ships `hooks/dispatch-sensor.mjs`, registered in `hooks/hooks.json` on
`SubagentStop` (D15). While `.devcycle/state.md` names a run it appends one `agent-depth` record
per finished subagent of a session with a `session` row in that run — final context depth, model,
tool uses, duration — marked `warn` above 150k and `breach` above 200k, and a breach also appends a
`depth-breach` event. It only observes: it never blocks and always exits 0. It is the one hook
allowed to read something larger than its input: beyond the state file and the run record it reads
only the single transcript `agent_transcript_path` names, because the depth is nowhere else;
`SubagentStop` is the one event that reports a background dispatch's finish — its Agent
`PostToolUse` fires at launch with no counts (`docs/platform-notes.md` § (i)). This supersedes the
2026-09-05 entry's "third hook".

**Budgets:** every context budget below falls by the 3 bytes the shorter probe command saves in
`references/delegation.md`: `playbooks/executing-waves.md` 103391 → 103388,
`playbooks/finishing-the-cycle.md` 53027 → 53024, `playbooks/learning-from-sessions.md` 60715 → 60712,
`playbooks/planning-waves.md` 68653 → 68650, `playbooks/receiving-review.md` 107511 → 107508,
`playbooks/reviewing-code.md` 90759 → 90756, `playbooks/reviewing-the-branch.md` 54490 → 54487,
`playbooks/scoping-the-request.md` 26641 → 26638, `playbooks/sweeping-mechanical-changes.md`
80628 → 80625, `playbooks/taking-the-fast-path.md` 73753 → 73750, `playbooks/verifying-on-device.md`
50014 → 50011 and `playbooks/writing-the-findings-document.md` 65477 → 65474;
`playbooks/maintaining-the-repo.md` 63222 → 63216 (−3 more for its own inline gate command); and
`playbooks/profiling-sessions.md` 46852 → 46831 (−3, plus 18 bytes of slack it already carried).
Doctor's `sensor-inactive` finding then raised `playbooks/profiling-sessions.md` 46831 → 46850 (+19
bytes, the slug named in its issue-drafting list). Collapsing the planning self-review into one gate
moves `playbooks/planning-waves.md` 68650 → 67353 (−1297 bytes) and `surfaceTotal` 5725 → 5726
(the playbook +2 lines, absorbing the 1 line of slack the baseline carried). Documenting the
`agent-depth` kind and the `depth-breach` and `gate-ran` events in `references/ledger.md` § The run
record then adds 471 bytes to the four playbooks whose cited references include it —
`playbooks/executing-waves.md` 103388 → 103859, `playbooks/receiving-review.md` 107508 → 107979,
`playbooks/sweeping-mechanical-changes.md` 80625 → 81096 and `playbooks/taking-the-fast-path.md`
73750 → 74221 — and its one new table row moves `surfaceTotal` 5726 → 5727. Limiting that row to a
session with a `session` row in the run then adds 35 bytes to the same four — 103859 → 103894,
107979 → 108014, 81096 → 81131 and 74221 → 74256.

**Plan gate:** planning's scripted self-review checks become one command, `scripts/plan-check.mjs`,
running seven legs in order — `codeBlocks`, `briefCompleteness`, `blastRadius`, `contentCoupling`,
`budgetFixtures`, `waveDisjointness`, `authoredClaims` — each still exported by the script that
serves it standalone. It fails closed: a plan with no `## Dispatch Map` is a finding before any leg
runs (M16), where two legs used to report it as "cannot verify" and pass. On success it prints one
line, and while `.devcycle/state.md` names a run, every invocation appends a `gate-ran` event with
its `pass` or `fail` result (A-M6, L27).

**Supersedes:** the depth probe's refusal of a model with no priced family, recorded by the
2026-10-02 entry "unpriced models: per-model cache reads, provisional prices only for newer models"
(#301).

```text
budget: surface-budget.json surfaceTotal 5727
budget: context-budget.json playbooks/profiling-sessions.md 46850
budget: context-budget.json playbooks/executing-waves.md 103894
budget: context-budget.json playbooks/receiving-review.md 108014
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 81131
budget: context-budget.json playbooks/taking-the-fast-path.md 74256
```

## 2026-10-04 — doctor overview: the profiling playbook states the reply contract, and its budget grows by it

**Decision:** `playbooks/profiling-sessions.md` gains a section on how a cost-analysis reply carries
the two script-rendered blocks `## Overview` and `## Trend summary` — byte for byte, with the Trend
summary last — and its direction-of-travel paragraph now says "undetermined" is a direction the
Highlights may state. `commands/doctor.md` loses the report-column detail it restated and says only
that every cost-analysis reply carries the overview, because the playbook owns what the report
contains. The playbook's context budget and the surface total are raised by the growth; nothing is
offset.

**Why:** the reply contract is the playbook's to state, and the user reads the overview in the reply.
A net-zero rewrite would have to delete text this change does not touch: the verdict glossary of the
promotion scoreboard or the two-gate issue procedure.

**Budgets:** `surfaceTotal` 5713 → 5725 (the playbook +13 lines, the command −1) and
`playbooks/profiling-sessions.md` 45948 → 46852 (+904 bytes).

**Supersedes:** nothing.

```text
budget: surface-budget.json surfaceTotal 5725
budget: context-budget.json playbooks/profiling-sessions.md 46852
```

## 2026-10-03 — branch-review fix: step-level reads where a demoted owner was the only route

**Decision:** the steps that execute an owner the citation-grammar pass demoted carry their own
prefixed read again; every conventions list stays bare. In `commands/cycle.md`: the first
`.devcycle/state.md` write reads `references/resume.md` § The state file, the boundary of a stage
entered through a `superpowers:` skill (diagnosis, brainstorm) reads `references/handoff.md`,
brainstorm's permitted spec commit follows `references/branch.md` § Committing, and the command
ends with the `Report per` read of `references/output.md` every other command carries. In
`commands/continue.md` the stage-boundary handoff sentence is a read again, and the command ends
with the same `Report per` read, since a session it resumes never loads cycle.md's. In
`playbooks/executing-waves.md` the implementer brief names `references/delegation.md` § Read
discipline in the `"$(devcycle-root)/…"` shim form, which an implementer can resolve.
`references/quality-criteria.md` lists Abstraction as a criterion any audit run (`/devcycle:review`
or the audit stage, at any scope) may select, whose method
`references/abstraction-and-strengths.md` owns; that file and `references/README.md` name the same
audit runs in place of the undefined "whole-scope reviews", and `references/config.md`'s
maintenance-depth paragraph names that file as the owner.

**Why:** the spec's goal 2 — no stage loses a file it executes. Diagnosis and brainstorm run
upstream skills, so no playbook read `references/handoff.md` for their boundaries; the first state
file had no reachable template, since cycle.md's only `references/resume.md` read sat on the
stage-entry failure path; the implementer brief was the only route to the Read discipline; and the
audit criteria interview drew from a catalog that no longer named Abstraction. Golden-path tests
now hold the state-file read, each command's own handoff read, and every command's `Report per`
read.

**Deviation from the spec's §1 (gate corrections):** §1 keeps every `user-correction-at-gate`
clause a bare owner pointer to `references/ledger.md`. The append's fields
(`--culprit … --attributedBy coordinator`) live only in that file's `event` row, so outside
execution no gate could reach them. By the user's decision, `commands/cycle.md` and
`commands/continue.md` each carry one prefixed read of `references/ledger.md` at their
gate-correction sentence; the per-playbook mentions stay bare.

**The grammar's checks, tightened in the same review:** check 11 counts a script as a reference's
consumer only where a string literal names the file — a path literal or adjacent
`join(…, "references", "<name>.md")` segments — never a comment, a regex or bare code; the literals
come from a tokenizer that walks past comments and regex literals whole, so a quote inside
`/[^']/` neither hides a literal nor turns a comment into one. That left `references/impact-scoring.md` with no consumer: doctor.mjs,
dream.mjs and impact-ledger.mjs implement its formula but named it only in comments, and no stage
executes it — profiling and learn quote the figures the scripts compute. By the user's decision its
consumer is code, not a restored read: doctor.mjs renders the formula's owner under its culprit
table (`_Priced by references/impact-scoring.md's formula; …_`) from a path constant, which keeps
every stage's context unchanged and needs no allowlist. The owner-sentence exemption needs an
imperative read verb that takes an object (a code span or a determiner) and opens the sentence,
one of its clauses, or a table cell, so "owns what follows", "a run", "run by validate.mjs" or
"the run order" no longer exempts a sentence; three commands' knob sentences now match their
siblings' `per … — run this` form, and finishing-the-cycle's branch resolution and planning-waves'
repo-research sentence open their read clause with the verb. bare-read also catches a read inside
bold (`**Read** …`) and no longer fires on "Read-only". Check 27 fails a tree whose
`commands/cycle.md` declares a stage enum but ships no `references/stages.json`, and checks every
surface path a stage's `note` names. The plan pre-flight (`scripts/budget-fixture-check.mjs`)
now also requires `docs/decisions/README.md` of any task that touches or needs a budget fixture,
since check 28 would otherwise fail that task mid-execution, and `playbooks/planning-waves.md` step
12 says so. Both pre-flights give each missing file its own reason and key the suggested override
on that file, never on the edited surface file, whose override would waive every baseline it
trips. `scripts/context-report.mjs --diff` pairs a reworded line with the most similar line still
naming the target, so a demotion that a new prefixed read elsewhere offsets is still listed.

**Budgets:** `surfaceTotal` 5703 → 5713 (cycle.md +4 lines, continue.md +3, quality-criteria.md
+3) and `commandMax` 168 → 172 (cycle.md). All ten playbooks that read `references/config.md`
lose 5 bytes with its trimmed maintenance-depth paragraph, and six of them net-drop:
`finishing-the-cycle.md` to 53027 (its reworded read −22 more) and five by those 5 bytes alone.
Net of that −5, the other four grow: `executing-waves.md` 103388 → 103391 (+8 for the shim-form
read); `maintaining-the-repo.md` 63185 → 63222 (+42 for the audit-run wording in
`references/abstraction-and-strengths.md`); `reviewing-code.md` 90565 → 90759 (+157 for the
Abstraction lines in `references/quality-criteria.md`, +42 for the same audit-run wording);
`planning-waves.md` 68403 → 68653 (the same +157, −6 for its reworded repo-research read, +104
for step 12's decisions-log requirement).

**Supersedes:** the spec's §1 bare form for the gate-correction sentence in those two commands; the
2026-10-02 entry's "a script" as a reference's consumer, now a script's code; check 27's skip when
`references/stages.json` is absent.

```text
budget: surface-budget.json surfaceTotal 5713
budget: surface-budget.json commandMax 172
budget: context-budget.json playbooks/executing-waves.md 103391
budget: context-budget.json playbooks/finishing-the-cycle.md 53027
budget: context-budget.json playbooks/learning-from-sessions.md 60715
budget: context-budget.json playbooks/maintaining-the-repo.md 63222
budget: context-budget.json playbooks/onboarding-a-repo.md 29097
budget: context-budget.json playbooks/planning-waves.md 68653
budget: context-budget.json playbooks/receiving-review.md 107511
budget: context-budget.json playbooks/reviewing-code.md 90759
budget: context-budget.json playbooks/reviewing-the-branch.md 54490
budget: context-budget.json playbooks/verifying-on-device.md 50014
```

## 2026-10-03 — budgets re-anchored after the citation-grammar pass; raises now need a budget: line

**Decision:** both budget fixtures sit at their measured values on the tree the citation-grammar
pass left. Every `tests/fixtures/context-budget.json` entry drops to its playbook's measured
refs-only bytes; the three `tests/fixtures/surface-budget.json` keys already equalled their
measured lines and stay. From now on every entry that sets a budget carries one machine line per
key it sets, `budget: <fixture-basename> <key> <value>`, in a fenced `text` block, and
`scripts/validate.mjs` check 28 (`scripts/budget-decisions.mjs`) fails any fixture value above the
newest such line for its key; a key with no line counts as 0.

**Why:** the 2026-09-05 whole-repo audit's M10 found the surface-line budget raised in 14 of its 31
fixture commits with no decision-log entry, so the gate tracked growth instead of bounding it. A
raise now cannot land without a decision naming its exact figure. The budgets are set to the
measured values rather than rounded up, or they stop measuring anything. Before is `dev` at
`2666860`, after is this tree; bytes and lines are what `node scripts/validate.mjs` reports, and
words are `scripts/context-report.mjs`'s figures, the before column computed by its `report()` over
`dev`'s files.

| Key | Before | After |
| --- | ---: | ---: |
| `surfaceTotal` (lines) | 5693 | 5703 |
| `commandMax` (lines) | 168 | 168 |
| `playbookMax` (lines) | 320 | 320 |

| Stage playbook | Bytes before | Bytes after | Refs-only words before | after | All-hops words before | after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `executing-waves.md` | 119489 | 103388 | 17539 | 15379 | 45592 | 19056 |
| `finishing-the-cycle.md` | 99053 | 53054 | 14623 | 7975 | 45592 | 7975 |
| `learning-from-sessions.md` | 122739 | 60720 | 18086 | 8938 | 45592 | 8938 |
| `maintaining-the-repo.md` | 111776 | 63185 | 16392 | 9253 | 45592 | 19939 |
| `onboarding-a-repo.md` | 90204 | 29102 | 13374 | 4391 | 46230 | 4391 |
| `planning-waves.md` | 94554 | 68403 | 13935 | 10215 | 45592 | 10215 |
| `profiling-sessions.md` | 65426 | 45948 | 9879 | 6960 | 47635 | 6960 |
| `receiving-review.md` | 129617 | 107516 | 19195 | 16120 | 45592 | 24963 |
| `reviewing-code.md` | 138646 | 90565 | 20681 | 13691 | 45592 | 17719 |
| `reviewing-the-branch.md` | 109709 | 54495 | 16456 | 8309 | 45592 | 19614 |
| `scoping-the-request.md` | 59188 | 26641 | 8788 | 4069 | 45592 | 4069 |
| `sweeping-mechanical-changes.md` | 109711 | 80628 | 16322 | 12184 | 45592 | 15938 |
| `taking-the-fast-path.md` | 102820 | 73753 | 15313 | 11176 | 45592 | 14798 |
| `verifying-on-device.md` | 105247 | 50019 | 15638 | 7581 | 45592 | 7581 |
| `writing-the-findings-document.md` | new | 65477 | new | 9896 | new | 9896 |

`surfaceTotal` is the one key above its `dev` value: this branch raised it from 5693 to the
measured 5703.

**Supersedes:** the convention that a budget raise is "recorded in the decisions log" in prose only,
with nothing holding a fixture to the figure the log records.

```text
budget: surface-budget.json surfaceTotal 5703
budget: surface-budget.json commandMax 168
budget: surface-budget.json playbookMax 320
budget: context-budget.json playbooks/executing-waves.md 103388
budget: context-budget.json playbooks/finishing-the-cycle.md 53054
budget: context-budget.json playbooks/learning-from-sessions.md 60720
budget: context-budget.json playbooks/maintaining-the-repo.md 63185
budget: context-budget.json playbooks/onboarding-a-repo.md 29102
budget: context-budget.json playbooks/planning-waves.md 68403
budget: context-budget.json playbooks/profiling-sessions.md 45948
budget: context-budget.json playbooks/receiving-review.md 107516
budget: context-budget.json playbooks/reviewing-code.md 90565
budget: context-budget.json playbooks/reviewing-the-branch.md 54495
budget: context-budget.json playbooks/scoping-the-request.md 26641
budget: context-budget.json playbooks/sweeping-mechanical-changes.md 80628
budget: context-budget.json playbooks/taking-the-fast-path.md 73753
budget: context-budget.json playbooks/verifying-on-device.md 50019
budget: context-budget.json playbooks/writing-the-findings-document.md 65477
```

## 2026-10-02 — citation grammar: a prefixed path is a read, a bare path names an owner

**Decision:** a `${CLAUDE_PLUGIN_ROOT}/<dir>/<file>.md` citation means the citing step opens that
file, or the named section of it, at that point; a bare `references/`, `playbooks/` or `commands/`
path names where a rule lives and is never opened on the strength of the mention.
[`references/README.md` § Citation grammar](../../references/README.md#citation-grammar) states it
once. `scripts/validate.mjs` check 26 holds it over `commands/`, `playbooks/` and `references/`
(back-edge, owner-sentence, bare-read, bare-exists), and check 11 counts only a prefixed read or a
script as a reference's consumer (reference-read). bare-read fires only on an imperative read — a
read verb that opens the sentence.

**Why:** the prefix had become an attribution habit — owner mentions carried it as often as reads
did — so an agent could not tell which citations to follow, and the context a stage loads grew
with every mention. Making the two forms mean different things lets a stage's closure be measured
and gated. bare-read is imperative-only because a planning spike on the live tree found matching a
read verb anywhere in the sentence flagged 22 sentences, nearly all false ("read-only", "a run",
verbs inside code spans), against 0 for the imperative form.

**Supersedes:** the habit design §15.1 described, where a consumer cited a reference prefixed
whether it read the file or only named its owner.

## 2026-10-02 — reference-core structural merges deferred (M1c)

**Decision:** `references/ledger.md` stays separate from `references/resume.md`, and
`references/loops.md` from `references/handoff.md`.

**Why:** the merges were proposed to cut the hops a stage follows to reach those files. Under the
citation grammar a bare name is never followed, so the hop count no longer drives what a stage
loads. Revisit only if a measured closure (`scripts/context-report.mjs`) says otherwise.

**Supersedes:** part (c) of finding M1's fix in the 2026-09-05 whole-repo audit, which proposed
both merges.

## 2026-10-02 — unpriced models: per-model cache reads, provisional prices only for newer models

**Decision:** `scripts/doctor.mjs` prices cache reads per model, from an optional `cacheRead` rate on
each `scripts/pricing.mjs` row; a row without one reads at 0.1× its input price. A model with no row
gets a provisional price, at its family's newest priced row, only when it is not older than every
priced model in that family — never when it is older. Provisional dollars are reported beside the measured
total (`≈$… provisional`, `totals.provisional` in `--json`), never added to it, and a cohort, version
delta or revert comparison that includes such requests is marked `(inferred: …)` or, for a revert
comparison, skipped and listed.

**Why:** a flat 0.1× cache-read rate mispriced models whose listed cache-read price differs, and a
model absent from the table silently dropped out of every figure. A newer model most likely costs what
its family's newest row does; an older one may not (Sonnet 4.6 is $3/$15 against Sonnet 5.5's $2/$10),
and a plausible wrong figure is worse than an exclusion. Estimates stay out of measured totals so a
reader never mistakes one for the other.

**Supersedes:** doctor's flat 0.1× input cache-read rate for every model. Consequence: advisory and
dispatch-cost figures are not comparable before and after this change for Fable 5.1 (which now has
its own cache-read rate) and for Fable 5 against Fable 5.1 (which now differ). Opus 5.5 and Sonnet
5.5 are newly priced: their spend was excluded before and now appears.
`CHANGELOG.md` is drafted by hand at release time, so this is where that comparability note lives.

## 2026-10-02 — budgets re-baselined for the unpriced-model draft route

**Decision:** the unpriced-model branch re-baselines two budget keys to their exact measured values,
both read from `node scripts/validate.mjs`'s failure output. `tests/fixtures/surface-budget.json`:
`surfaceTotal` 5683 → 5693. `tests/fixtures/context-budget.json`: `playbooks/profiling-sessions.md`
64924 → 65426 (+502 bytes, playbook plus its cited references). `commandMax` and `playbookMax` and the
other thirteen context entries did not move.

**Why:** `playbooks/profiling-sessions.md` gained the minimum text the new behaviour needs: the
`PROVISIONAL PRICE` sentence beside the `UNPRICED MODEL` one, the `unpriced-model` slug in the drafting
step, the `Drafted: [doctor:<slug>] <title>` marker form that `DRAFTED_MARKER_RE` now accepts, and the
`[doctor:<slug>]` prefix in the sentence naming what `outer_loop` counts.
`scripts/validate.mjs` only fails when a measurement *exceeds* its baseline, so the baselines are set
to the measured values rather than rounded up, or the budget stops measuring anything.

## 2026-10-02 — fixed-set knobs declare `options`, held to the resolver's values

**Decision:** `profile`, `gitPolicy`, `docTrackingPolicy`, `reviewDepth` and `onDeviceGate`
declare `options` in `.claude-plugin/plugin.json`: `scripts/resolve-knobs.mjs`'s `ROSTER`
values, with `auto` first on the two knobs whose fallback is a profile row. `scripts/validate.mjs`
fails a list the plugin loader would reject and any list that differs from `ROSTER`.

**Why:** without `options`, `/plugin configure` shows an unset string option as a blank text
field, so the config channel's on-device walkthrough failed both `auto` defaults. The schema
takes `options` (`docs/platform-notes.md` § (g)); a hand-kept list would drift from the
resolver, and a malformed one stops the plugin loading, as `integer` did in 0.17.0.

**Supersedes:** `docs/platform-notes.md` § (a)'s reading that allowed values can live only in
description text.

## 2026-09-29 — commands resolve knobs; playbooks read the `knobs:` line

**Decision:** every entry command except `/devcycle:doctor` runs `scripts/resolve-knobs.mjs` with
all thirteen rendered `${user_config.<key>}` placeholders and prints a `knobs:` line; playbooks,
references and agents carry no placeholder and read that line (or the state file's `- knobs:`
copy inside a cycle). `scripts/validate.mjs` check 2 fails a placeholder anywhere else.

**Why:** only command text is templated. Since 2026-08-06 (skills dissolved into playbooks),
playbooks and references are files a stage opens with Read, so every playbook-resident placeholder
rendered literally and resolved as unset — a configured `gitPolicy`, `reviewDepth` or model pin
never reached its stage except through the state file's `configured:` line (audit finding H2).

**Supersedes:** the 2026-07-27 assumption that placeholders substitute wherever a stage reads
them; the upgrade offer and its `· profile-asked` marker (retired — unreachable by construction);
and per-repo configuration, which existed only as the accidental `configured:` shadow of resolution
step 4 and is dropped: values are global, and a repo's old values surface as a drift notice.

## 2026-09-29 — budgets re-baselined for the config-channel branch

**Decision:** the config-channel branch re-baselines both budget fixtures to their exact measured
values. `tests/fixtures/surface-budget.json`: `surfaceTotal` 5518 → 5683, `commandMax` 132 → 168,
`playbookMax` 319 → 320. `tests/fixtures/context-budget.json`, all 14 entries — six fall:

| Playbook | Before | After | Change |
|---|---|---|---|
| `executing-waves` | 114897 | 119489 | +4592 |
| `finishing-the-cycle` | 103719 | 99053 | −4666 |
| `learning-from-sessions` | 127374 | 122739 | −4635 |
| `maintaining-the-repo` | 107164 | 111776 | +4612 |
| `onboarding-a-repo` | 94805 | 90204 | −4601 |
| `planning-waves` | 99120 | 94554 | −4566 |
| `profiling-sessions` | 112251 | 64924 | −47327 |
| `receiving-review` | 125118 | 129617 | +4499 |
| `reviewing-code` | 134130 | 138646 | +4516 |
| `reviewing-the-branch` | 105211 | 109709 | +4498 |
| `scoping-the-request` | 90845 | 59188 | −31657 |
| `sweeping-mechanical-changes` | 105187 | 109711 | +4524 |
| `taking-the-fast-path` | 98299 | 102820 | +4521 |
| `verifying-on-device` | 100712 | 105247 | +4535 |

"Before" is `dev` at the branch cut (`075ed92`), whose figures were exact. Each change traces to
these causes:

- **−7195 bytes to the twelve playbooks that still reach `references/config.md`** — it shrank
  21220 → 14025: § Model tiers moved to the new `references/model-routing.md` and
  § The state file's `configured:` line moved to `references/resume.md` (`61b447b`), each leaving
  a pointer, offset in part by the new § Knob channel.
- **+2539 bytes to every playbook but `profiling-sessions`** — `references/resume.md` grew
  10471 → 13010: the `- knobs:` row and the `configured:` section (`61b447b`, `3fc8a91`), then
  the optional `knobs-declined:`/`knobs-changed:` rows and the retired-list `configured:` form
  (branch review round 1), then those rows' complete write-and-drop rule (branch review round 2).
- **+36 bytes to all fourteen** — `references/delegation.md` grew 10115 → 10151 (`61b447b`).
- **+9112 bytes to the eight dispatching playbooks** — `executing-waves`, `maintaining-the-repo`,
  `receiving-review`, `reviewing-code`, `reviewing-the-branch`, `sweeping-mechanical-changes`,
  `taking-the-fast-path` and `verifying-on-device` newly reach `references/model-routing.md`, new
  in `61b447b`. `maintaining-the-repo` and `taking-the-fast-path` first cited it bare, which
  check 15 does not follow, so the gate undercounted both until branch review round 1 moved them
  to the followed form.
- **+7 bytes to `executing-waves` only** — `references/sweep-execution.md`, which only it reaches,
  grew 3538 → 3545 in `3fc8a91` by pointing its audit shape at `model-routing.md`.
- **`scoping-the-request` and `profiling-sessions` no longer reach `config.md` at all.** They
  reached it only through `delegation.md`'s `${CLAUDE_PLUGIN_ROOT}/references/config.md` citation,
  which `61b447b` replaced with a bare `references/model-routing.md`. So they lose config.md's
  full 21220 bytes and what only it reached: `references/quality-criteria.md` (13012) for
  `scoping-the-request`, and for `profiling-sessions`, instead, `resume.md` (10471), `handoff.md`
  (7948), `ledger.md` (4484) and `commit-convention.md` (3240). `taking-the-fast-path` lost the
  same citation but reaches `config.md` again through `model-routing.md`'s followed citation.
- **Own changes**, at most ±120 bytes each: the playbooks' switch from placeholders to the
  `knobs:` line (`5ec8fe6`, `3fc8a91`), the two model-routing citations above, and this branch's
  line rewraps.

`references/config.md` and `references/delegation.md` name `model-routing.md` in bare backticks
because check 15 follows only the `${CLAUDE_PLUGIN_ROOT}/references/…` form, and every playbook
reaches both files: a followed citation there would pull `model-routing.md` into every playbook's
budget, dispatching or not. A surface that dispatches cites it in the followed form itself, so its
budget carries the file exactly where a stage reads it.

`references/first-run-config.md` shrank 8561 → 3283 bytes (`bcc87ee`), then grew to 3349 when
the on-device fix round offered `auto` for `reviewDepth` and `onDeviceGate`, but moves no context
entry: no playbook or reference cites it in the followed `${CLAUDE_PLUGIN_ROOT}/references/…` form.

`surfaceTotal`'s +165 balances across the surface: commands +180 (`cycle.md` +36, `continue.md`
+30, and +19 in each of the six standalone commands — the resolver invocation, its blank lines and
its lead-in line), references −21 (`config.md` −112, `first-run-config.md` −83,
`model-routing.md` +136, `resume.md` +36, `README.md` +1, `delegation.md` +1), playbooks +6.
`commandMax` follows `commands/cycle.md`, still the longest command; `playbookMax` follows
`learning-from-sessions.md`, still the longest playbook at +1 line.

**Why:** a baseline only fails when a measurement exceeds it, so a fall — six of fourteen entries
here — leaves slack no gate catches. The branch's early commits set provisional headroom in both
fixtures so its parallel tasks could land independently; that headroom never reached a release.
Every figure above was proven tight by lowering it by 1 and confirming `scripts/validate.mjs`
fails naming that exact entry — all 17 numbers.

## 2026-09-14 — budgets raised for the tier-1 pipeline-guarantees branch

**Decision:** the tier-1 pipeline-guarantees branch raises
`tests/fixtures/surface-budget.json` (`surfaceTotal` 5395 → 5479, `commandMax` 124 → 132) and all
14 entries in `tests/fixtures/context-budget.json`. Two shared causes and five per-file ones, each
traced rather than lumped:

- **+2523 bytes to all fourteen playbooks** — `references/config.md` grew 18697 → 21220 across five
  commits on this branch, and every playbook cites it, so one file's growth moves all fourteen
  closure sizes. All of the growth is in § Model tiers, which acquired the session-tier
  reachability caveat (`c5a0596`), then three successive corrections to it — the unwired-override
  restatement (`1e5da20`), the pools-only bound (`3066c2e`), and the finite-signal and
  orchestrator-rankability bounds (`baeae08`) — before `d61d928` gave the `Infinity`-sentinel bound
  a single owner and gave 21 bytes back.
- **+159 bytes to `reviewing-code` and `receiving-review` only** — `references/review-comments.md`
  grew 11477 → 11636 in `2b957cf`, and those two playbooks are the only ones that cite it. This is
  why their figures do not match the other twelve: not per-file growth, a second shared reference.
- **Own growth**, on top of the shared components: `reviewing-code` +2080 bytes / +23 lines (the
  three-class caller taxonomy, #202), `finishing-the-cycle` +958 / +11 (the landing guard, #237),
  `executing-waves` +688 / +7 (the `devcycle-root` shim convention, #280), `planning-waves`
  +295 / +3 (the docs-subdir allowlist note, #201), and `commands/cycle.md` +8 lines — which is
  `commandMax` 124 → 132, that file being the longest command.
- **`receiving-review` shrank 66 bytes** and still rose +2616, because the two shared components
  (+2523, +159) outweigh its own reduction. Recorded so the figure does not read as growth.
- **`profiling-sessions` rose only +1892 against the shared +2523**, its own size unchanged at
  13239 bytes. The difference is 631 bytes of slack its baseline carried before this branch, found
  during wave 3 and absorbed here rather than left in place. That is the one entry whose new figure
  is smaller than its shared cause, and the reason is a pre-existing over-raise, not a measurement.

`surfaceTotal` moves 5395 → 5479, and the +84 balances exactly across the seven surface files whose
line count moved — `config.md` +30, `reviewing-code` +23, `finishing-the-cycle` +11, `cycle.md` +8,
`executing-waves` +7, `planning-waves` +3, `review-comments.md` +2. An eighth surface file changed
without moving the total: `playbooks/receiving-review.md` is +3 −3, net zero lines (verified:
`git diff --numstat 23712c6..HEAD -- playbooks commands agents references`, net per file, summed
over `validate.mjs`'s `SURFACE` set). `playbookMax` stays 319: `learning-from-sessions.md` is
untouched and still the longest, with `reviewing-code.md` second at 314.

**Why:** `scripts/validate.mjs` only fails when a measurement *exceeds* its baseline, so an
over-raised baseline passes silently and the budget stops measuring anything. Every figure above
was proven tight by lowering it by 1 and confirming validate fails naming that exact entry — all 17
numbers, re-proven at every fix commit that moved them rather than once at the end.
`d61d928` is why that matters here: it *shrank* `config.md`, the direction no gate can catch, and
a baseline left at the old value would have gone loose with the suite still green. The
`profiling-sessions` entry is the same failure caught from the other side — 631 bytes of slack that
had already stopped measuring, invisible until something re-measured it.

## 2026-09-13 — budgets raised for the routing-advisories branch

**Decision:** the routing-advisories branch raises `tests/fixtures/surface-budget.json`
(`surfaceTotal` 5357 → 5395, `playbookMax` 303 → 319) and 13 of the 14 entries in
`tests/fixtures/context-budget.json`. Three distinct causes, each traced rather than lumped:

- **+91 bytes to eleven playbooks** — `finishing-the-cycle`, `maintaining-the-repo`,
  `onboarding-a-repo`, `planning-waves`, `receiving-review`, `reviewing-code`,
  `reviewing-the-branch`, `scoping-the-request`, `sweeping-mechanical-changes`,
  `taking-the-fast-path` and `verifying-on-device`. None of them changed. `references/config.md`
  gained exactly one row in § Doc tracking — the `routing advisories` artifact line — and that
  row is 91 bytes (verified: `git diff 6d15095 -- references/config.md`, whose `3 2` numstat is
  that row plus this branch's later two-line reword of the same section's closing paragraph).
  Every playbook cites that file, so a one-row table edit moves eleven closure sizes at once.
- **+369 bytes to `executing-waves`** — its dispatch step now records `--agentId` on the run
  record, which is what makes per-dispatch cost attribution exact going forward.
- **+2903 bytes of closure to `learning-from-sessions`** (121511 → 124414) — the step that writes
  the advisory artifact, plus its share of `references/reinforcement-policy.md` growing for the
  three new policy fields. The file's own growth is +1374 bytes and +16 lines, 22754 → 24128
  (verified: `git show 6d15095:playbooks/learning-from-sessions.md | wc -c` against `wc -c`);
  the rest of the closure figure is the cited references. `playbookMax` moves 303 → 319 for that
  file alone, which is this file's own line count.

`surfaceTotal` moves 5357 → 5395, and that delta balances exactly across the four surface files
that changed — `learning-from-sessions.md` +16, `reinforcement-policy.md` +18,
`executing-waves.md` +3, `config.md` +1
(verified: `git diff --numstat 6d15095..HEAD`, net per file, summed over `validate.mjs`'s
`SURFACE` set of `playbooks`, `commands`, `agents`, `references`).

`playbooks/profiling-sessions.md` is the one entry that did not move. It was the only baseline
carrying enough slack to absorb the shared +91 without a raise — which is what its unchanged
figure means, since `validate` passes with it left alone.

**Why:** `scripts/validate.mjs` only fails when a measurement *exceeds* its baseline, so an
over-raised baseline passes silently and a budget stops measuring anything. Every figure above
was proven tight by lowering it by 1 and confirming validate fails naming that exact entry —
re-proven at the final commit, because an earlier fix in this same branch review shrank the
playbook by a line and left all three baselines loose without any gate noticing, which is the
failure mode this paragraph exists to catch.
Recording the three causes separately is the point of the entry: the +91 row looks like eleven
unrelated playbooks growing until you know it is one table row in a file they all cite, and the
next contributor who trips `playbookMax` at 319 should find the measurement rather than a number.

## 2026-09-09 — a pending changelog entry carries no heading of its own

**Decision:** work waiting for a release writes its `CHANGELOG.md` prose directly under
`# Changelog` with no heading above it. `scripts/bump-version.mjs`'s `changelogWithSection`
inserts `## <version> — <date>` immediately after `# Changelog`, so headingless prose becomes the
released section's body and reaches the GitHub release notes, while a hand-written heading — the
`## Unreleased` this branch first wrote — is pushed below the new one and orphaned there
permanently. The version's own subject bullet is not written by hand either: the release takes it
from the PR title.

**Why:** the release tooling reads one section per version and nothing outside one. Guessing the
next version number is not an option — the bump is computed from the PR title at release time —
so the only shape that survives is the one that needs no heading. This is the third time the
defect has been found (`docs(changelog): drop Unreleased entries already shipped in 0.8.0` in
0.8.1, disposition-register BR7, and this branch's review); recording the shape here is what ends
the cycle of re-adding it.

## 2026-09-09 — budgets raised for the learn-corpus memory hardening

**Decision:** `tests/fixtures/context-budget.json` is raised to the newly measured closure size of
every playbook a commit of the corpus-hardening branch trips, one bullet per commit. Where a
baseline sat flush against its measurement that raise equals the bytes the commit adds; the first
bullet's `reviewing-code` moves 285 for the same +289 row only because its old baseline carried four
bytes of headroom:

- `fix(config): add the learnSessionCap knob to all four roster surfaces`: executing-waves
  109892→110181, finishing-the-cycle 98710→98999, learning-from-sessions 111063→111352,
  maintaining-the-repo 93368→93657, onboarding-a-repo 90816→91105, planning-waves 95273→95562,
  receiving-review 121036→121325, reviewing-code 128138→128423, reviewing-the-branch
  101614→101903, scoping-the-request 87293→87582, sweeping-mechanical-changes 101124→101413,
  taking-the-fast-path 94236→94525, verifying-on-device 96723→97012.
- `fix(learn): cap mining concurrency, gate on cost, and pass the session cap`: executing-waves
  110181→110255, finishing-the-cycle 98999→99135, learning-from-sessions 111352→112097,
  maintaining-the-repo 93657→93731, onboarding-a-repo 91105→91179, planning-waves 95562→95636,
  receiving-review 121325→121399, reviewing-code 128423→128497, reviewing-the-branch
  101903→101977, scoping-the-request 87582→87656, sweeping-mechanical-changes 101413→101487,
  taking-the-fast-path 94525→94599, verifying-on-device 97012→97086.
- `fix(learn): carry the oversized override through to the mining dispatch`:
  learning-from-sessions 112097→112218.
- branch-fix-1-5 (the docs pass that closed the branch review): learning-from-sessions
  112218→112457.
- `fix(config): let a staleness threshold of zero mean "every cycle" again`: the knob-minimum
  sentences added to `references/config.md` grew all thirteen closures by 256 — executing-waves
  110255→110511, finishing-the-cycle 99135→99391, learning-from-sessions 112457→112713,
  maintaining-the-repo 93731→93987, onboarding-a-repo 91179→91435, planning-waves 95636→95892,
  receiving-review 121399→121655, reviewing-code 128497→128753, reviewing-the-branch
  101977→102233, scoping-the-request 87656→87912, sweeping-mechanical-changes 101487→101743,
  taking-the-fast-path 94599→94855, verifying-on-device 97086→97342. `profiling-sessions.md`
  again stayed at 110359, on the headroom the **Why** below describes.

`tests/fixtures/surface-budget.json` needed no raise: 5320 / 124 / 294 still hold.

**Why:** `references/config.md` is in every playbook's citation closure, `profiling-sessions.md`
included — four hops out, via `findings.md` → `evidence.md` → `delegation.md`, and `validate.mjs`
check 15 follows citations to a fixed point. So the knob row grew all fourteen closures by the same
289 bytes; the fourteenth baseline stayed put because it carries roughly 5 KB of headroom, not
because the row failed to reach it. The rest is the learn playbook's own: the pre-dispatch cost gate
and the 8-in-flight mining ceiling, the `--include-oversized` pass-through that reaches `--extract`,
and the line naming the `.devcycle/dreaming/corpus.json` a plan now writes.

## 2026-09-06 — budget raised for the engine & hook safety branch review

**Decision:** `tests/fixtures/context-budget.json` raises
`playbooks/sweeping-mechanical-changes.md` 101068→101124, by exactly the bytes the branch-review
clause adds.

**Why:** branch review round 6 found the playbook and its docs mirror both gloss exit 1 with a
stdout report as "baseline or pilot hard stop", while the sweep now has a third cause — an attempt
that left the worktree unrestorable. The handling both already prescribe is correct for it; only
the enumeration was short, and naming the third cause is what the bytes buy.

## 2026-09-05 — the git-write guard covers three origins and the coordinator's stash (#235)

**Decision:** `hooks/block-reviewer-git-write.mjs` is renamed `hooks/block-destructive-git.mjs` —
hooks are named for what they deny, and it no longer denies only reviewers. It guards three dispatch
origins with one read-only allowlist (`task-reviewer`, `red-team-reviewer`, and now `implementer`,
each in its bare and `devcycle:`-namespaced spelling), and on the main thread it denies `git stash`
(`list`/`show` excepted only when written plainly — a stash behind a wrapper or a command
substitution is denied on ambiguity) while a `.devcycle/state.md` whose `stage:` is not `done` sits
at or above the call's `cwd`. Everything else on the main thread stays unguarded: the coordinator
commits, switches branches and merges. The parser also strips shell reserved words and denies
`<(`/`>(` process substitution (audit 2026-09-05 H1).

**Why:** the learn pass behind #235 found the incident class was not reviewer-specific — an
implementer's or the coordinator's own `git stash` discards every sibling's uncommitted edits across
the shared checkout just as a reviewer's `git checkout --` did. `agents/implementer.md`'s contract was
already read-only apart from `git add -N`, so the allowlist fits it unchanged; the coordinator
legitimately writes, so only its one sibling-destroying command is taken away, and only during a cycle.

**Supersedes:** the 2026-09-02 entry's reviewer-only scope and its file name, below.

## 2026-09-05 — the workload commit-sensor, a third hook (#139)

**Decision:** The plugin ships a third hook, `hooks/workload-sensor.mjs`, registered in
`hooks/hooks.json` on `PostToolUse` over `Bash` (landed in 0.17.2 — CHANGELOG.md's 0.17.2 entry names
it). It re-derives the run's `workload` record after every HEAD-advancing commit in a committing
stage, and, from the measurement-truth cycle, derives the diff base — when the state file's `branch:`
line carries no `(cut from … at <sha>)` annotation — as the merge-base **nearest to HEAD** among the
sanctioned cut-points that resolve. `references/branch.md` owns the candidate set; the selection is by
ancestry, never by the order the candidates are listed in, because a fixed order gets one topology
wrong whichever way it is written.

**Why:** collection must not depend on an agent remembering a finish-stage step, and it must not
depend on a prose annotation either — the sensor was silent for every cycle whose branch line was
written bare (audit M13, #210). A failed git call now throws instead of reading as zero work.

**Supersedes:** the 2026-09-02 entry's implicit "two hooks"; the 2026-08-20 entry's "exactly one
hook" was already superseded there.

## 2026-09-05 — budgets raised for the measurement-truth cycle

**Decision:** `tests/fixtures/context-budget.json` and `tests/fixtures/surface-budget.json` are
raised task by task, by exactly the bytes and lines each writer clause of the measurement-truth
cycle adds (spec: `docs/superpowers/specs/2026-09-05-measurement-truth-design.md`, local). Figures,
one bullet per task, appended by the task that trips the baseline:

- Task 1: context-budget executing-waves 107007→108183, finishing-the-cycle 96938→97565,
  learning-from-sessions 108200→108827, maintaining-the-repo 91983→92612, onboarding-a-repo
  88496→89123, planning-waves 93888→94517, profiling-sessions 109500→110030,
  receiving-review 118716→119343, reviewing-code 125959→126445, reviewing-the-branch
  100231→100858, scoping-the-request 85910→86537, sweeping-mechanical-changes 98748→99375,
  taking-the-fast-path 91916→92543, verifying-on-device 94403→95030; surfaceTotal no raise
  needed (5320 still holds).
- Task 3: context-budget learning-from-sessions 108827→109213, profiling-sessions
  110030→110359; surfaceTotal no raise needed.
- Task 4: context-budget learning-from-sessions 109213→109370; surfaceTotal no raise needed.
- Task 6: context-budget executing-waves 108183→108530, learning-from-sessions 109370→109717,
  onboarding-a-repo 89123→89470, receiving-review 119343→119690, reviewing-code 126445→126792,
  sweeping-mechanical-changes 99375→99722, taking-the-fast-path 92543→92890, verifying-on-device
  95030→95377; surfaceTotal no raise needed.
- Task 7: no raise needed — moving the config changelog out of `references/` shrinks both
  figures, and a baseline above the count is never lowered.
- branch-fix-1-3: context-budget executing-waves 108530→109017, finishing-the-cycle
  97565→97835, learning-from-sessions 109717→110188, maintaining-the-repo 92612→93083,
  onboarding-a-repo 89470→89941, planning-waves 94517→94988, receiving-review 119690→120161,
  reviewing-code 126792→127263, reviewing-the-branch 100858→101329, scoping-the-request
  86537→87008, sweeping-mechanical-changes 99722→100193, taking-the-fast-path 92890→93361,
  verifying-on-device 95377→95848; surfaceTotal no raise needed (5320 still holds).
- branch-fix-2-2: context-budget executing-waves 109017→109511, finishing-the-cycle
  97835→98329, learning-from-sessions 110188→110682, maintaining-the-repo 93083→93368,
  onboarding-a-repo 89941→90435, planning-waves 94988→95273, receiving-review 120161→120655,
  reviewing-code 127263→127757, reviewing-the-branch 101329→101614, scoping-the-request
  87008→87293, sweeping-mechanical-changes 100193→100687, taking-the-fast-path 93361→93855,
  verifying-on-device 95848→96342; surfaceTotal no raise needed (5320 still holds).
- branch-fix-3-1: context-budget executing-waves 109511→109892, finishing-the-cycle
  98329→98710, learning-from-sessions 110682→111063, onboarding-a-repo 90435→90816,
  receiving-review 120655→121036, reviewing-code 127757→128138, sweeping-mechanical-changes
  100687→101068, taking-the-fast-path 93855→94236, verifying-on-device 96342→96723;
  surfaceTotal no raise needed (5320 still holds).

**Why:** every playbook cites `references/evidence.md`, `references/ledger.md`, and
`references/handoff.md` transitively, so one sentence in any of them moves every playbook's
context budget. The raise is the reviewed cost of journaling a culprit at the writer instead of
deriving it — the one change the 2026-09-05 audit named as highest leverage.
**Supersedes:** nothing. The 2026-08-20 rule that growth is a reviewed decision stands; this entry
records the figures.

## 2026-09-02 — the reviewer git-write guard, a second hook (#165)

**Decision:** The plugin ships a second hook, `hooks/block-reviewer-git-write.mjs`, registered
in `hooks/hooks.json` on `PreToolUse` over `Bash`. It denies destructive or ambiguous git
subcommands (`checkout -- <path>`, `restore`, `reset --hard`, `stash`, `clean`, and similar)
whenever the calling origin is a reviewer (`task-reviewer` or `red-team-reviewer`), allowing
only inspection commands and the one permitted `git add -N`. It is the structural backstop for
the reviewers-never-write ban `playbooks/reviewing-code.md` states in prose.

**Why:** a reviewer ran `git checkout -- <file>` and destroyed an uncommitted round-2 diff —
prose alone had already failed to stop it, and could not, since the rule is only enforceable at
the moment of the call. The hook denies on ambiguity rather than trying to enumerate every safe
git invocation, the same posture `block-main-thread-browser.mjs` takes toward browser calls.

**Supersedes:** the 2026-08-20 entry's "the plugin ships exactly one hook" clause, below.

## 2026-08-26 — Command ceiling raised 8→9 for /devcycle:reconcile

**Decision:** `COMMAND_CEILING` in `scripts/validate.mjs` is raised from **8** to **9** to admit
`commands/reconcile.md`, the deliberate ninth command. `reconcile` triages a pull request's
review comments into fixes and consented replies, following
`playbooks/receiving-review.md`. It is `confirm-first` and model-invocable (like `cycle`), and
carries no `disable-model-invocation` frontmatter. The raise, the command file, and this entry
land in the same change.

**Why:** the ceiling is a regression guard so an added verb is a deliberate surface decision, not
an incidental file addition. `reconcile` earns its own verb rather than folding into `review` for
the same reason `continue` stayed separate from `cycle`: the call site names the intent —
reconciling an existing PR's review, not producing new findings — where an argument-shape rule on
`review` would only state that difference after the fact.

**Supersedes:** the ceiling of **8** recorded when `maintain` landed as the eighth command.

## 2026-08-25 — surfaceTotal corrected and raised for the references index

**Decision:** `surfaceTotal` in `tests/fixtures/surface-budget.json` is raised to **4,504** to
admit the new `references/README.md` index (measured runtime surface is 4,483 lines with the index
written; the baseline carries 21 lines of headroom, not an exact fit). Separately,
`references/README.md` is exempted from `scripts/validate.mjs`'s check-11 reference-consumer gate
(`if (f === "README.md") continue;`): the index is a consumer OF references, not a loadable
reference, so nothing cites it and requiring a consumer of it would be self-defeating. Both are
disclosed in the layered-docs PR.

**Why:** the references index is a new always-loaded-adjacent surface file, so it pushes the
runtime line total up and it has no consumer of its own — the two gates a plain new reference
would trip. The exemption is the correct model of what the index is; the budget raise is a
reviewed decision made in the same change, ahead of exact-fit ratcheting.

**Correction to the log:** the newest prior entry that names `surfaceTotal` is the 2026-08-20
raise below, which recorded **4,150**. The live fixture had since drifted to **4,457** with no
decision-log entry recording the climb: git shows it moved 4,150 → 4,453 → 4,457 across later
commits, the last being `a9b8b09` (dated 2026-08-25, #126, the maintain pre-pass work), which
bumped 4,453 → 4,457. (The dispatch brief attributed the 4,457 value to a "2026-08-23 maintenance
cycle"; git dates that commit 2026-08-25 and shows intermediate values, so that specific
attribution is not what the history shows — this entry records the verified sequence instead.)
This entry re-anchors the logged figure to the live, now-raised value.

**Supersedes:** the stale `surfaceTotal` figure of **4,150** recorded in the 2026-08-20 entry,
and the unlogged 4,453/4,457 values it drifted through.

## 2026-08-25 — documentation reorganized into a layered docs/ structure

**Decision:** `README.md` becomes a lean entry point, with everything deeper moved under
`docs/` — a hub plus `docs/design/`, `docs/pipeline/`, `docs/configuration/`, `docs/playbooks/`,
and `docs/decisions/` pages. `DESIGN.md` splits into `docs/design/README.md` (the live spine)
and `docs/design/historical-2026-07-plan.md` (the frozen July plan). `docs/DECISIONS.md` moves
to `docs/decisions/README.md` (this file). `scripts/doc-paths.mjs` is introduced as the single
owner of both canonical paths (`DESIGN_DOC`, `DECISIONS_DOC`), so scripts and tests that need
either path import it once rather than restating it at every call site.

**Why:** the flat top-level `README.md`/`DESIGN.md`/`DECISIONS.md` layout had grown past what a
single entry point could carry; splitting into a layered `docs/` structure keeps each surface
scoped and gives historical content (the July plan) a frozen home separate from the spine that
keeps changing.

**Supersedes:** the flat top-level `DESIGN.md` and `DECISIONS.md` locations.

## 2026-08-25 — workflows/lib/ convention recorded

**Decision:** `workflows/lib/` is the recorded home for helpers shared across the orchestration
workflow scripts. `workflows/lib/agent-cli.js` is the shared CLI helper that both
`workflows/review-panel.js` and `workflows/mechanical-sweep.js` import.

**Why:** the two orchestration workflows had converged on the same CLI plumbing; naming
`workflows/lib/` as the shared-helper convention here gives future workflow scripts a
documented place to add or find shared code instead of re-deriving it per script.

**Supersedes:** nothing.

## 2026-08-20 — line and context budgets raised for C6's config.md tables

**Decision:** `surfaceTotal` moves from **4,050 to 4,150** and `commandMax` from **104 to 110**
(`tests/fixtures/surface-budget.json`); eleven of the twelve entries in
`tests/fixtures/context-budget.json` are raised by 4.2–5.5 kB each. `playbookMax` (268) and
`playbooks/profiling-sessions.md`'s context entry are deliberately unchanged.

**Why:** audit-remediation cycle C6 makes `references/config.md` the owner of two things it
described but never enumerated — an artifact→policy table for `docTrackingPolicy` and a roster of
every knob — which grows that one file by 60 lines. Two ceilings sat too close for that. The
runtime surface stood at 4,027 lines with 23 lines of headroom, and `commands/cycle.md` sat
exactly on the 104-line `commandMax`, so F12's gate could not be stated there at all without one
more line. Separately, `validate`'s check 15 counts each playbook plus every reference reachable
from it, and `references/config.md` is reachable from eleven of the twelve playbooks — nine cite
it directly and two more reach it through the references they cite — so a change to one file put
eleven budgets over at once. Reclaiming the lines instead would mean cutting real
content across files no single task owns, which is the outcome the budget exists to prevent
rather than the trade it exists to force (the same reasoning as the 2026-08-12 raise below).

**Measured:** surface 4,027 lines at this cycle's base `204ede5`, projected to **4,096** with
every C6 task applied — measured on a scratch copy, not estimated — leaving 54 lines of headroom
under the new total. `commands/cycle.md` goes to 105 of 110. The eleven context projections are
listed in the plan's Task 9; each new value carries 1.2–2.0 kB of headroom. The raise is made in
its own commit, ahead of the growth rather than alongside it, so it is reviewable as a decision
instead of as a line in a documentation diff.

**Supersedes:** the 4,050 total and the 104-line `commandMax` in force since the v0.14 line. The
2026-08-06 ruling that the budget counts what enters a context window, not directories, is
unaffected and is what check 15 implements.

## 2026-08-20 — hooks ship in the public plugin, for one guard only

*(Superseded 2026-09-02, above: a second hook, `hooks/block-reviewer-git-write.mjs`, now ships.)*

**Decision:** The plugin ships exactly one hook. `hooks/block-main-thread-browser.mjs`, registered
in `hooks/hooks.json` on `PreToolUse` over `mcp__claude-in-chrome__.*`, denies every browser tool
call whose origin is not the `on-device-driver` subagent — the main thread included. Hooks stay
closed to everything else: a second hook needs its own entry in this log.
**Why:** Issue #84 measured 187 `mcp__claude-in-chrome__*` calls made from the main thread with no
driver dispatch recorded, each running at the main thread's median 51,690-token startup floor
instead of the driver's 10,342.5. Prose in a playbook had not stopped it, and could not: the rule
is only enforceable at the moment of the call, which is what a `PreToolUse` hook is. The original
non-goal's stated reason — that hooks "fire for every user on every matched tool call" — is what
makes this one correct rather than what disqualifies it: the matcher is a single MCP namespace,
and firing on every matched call is the enforcement.
**Supersedes:** `DESIGN.md` §10's non-goal *"**Hooks in the public plugin** — they fire for every
user on every matched tool call; skills + commands suffice"*, removed from that list in this
change. §3's blueprint tree and §13's agent list, and `README.md`'s Machinery table, gain the
component in the same change.

## 2026-08-12 — the routing table is not runtime surface

`references/routing.md` moved to `docs/routing.md`. Measured before the move: zero surface files
cite it, and its only consumer is `scripts/validate.mjs` check 6, which reads it as a data table.
Nothing loads it at runtime, so counting its 35 lines against a budget that measures prose an agent
reads at runtime overstated that budget. This is a classification correction, not a way to fit under
the ceiling: the line budget's own baseline is unchanged by this move (see the same day's ratchet
entry).

## 2026-08-12 — /devcycle:continue stays a separate command

The v8 learning-overhaul input (D7) proposes folding `continue` into `cycle`, reaching a five-verb
surface: no arguments resumes, a request starts a new cycle. Declined during Phase 5's design. Two
commands state the difference between resuming an existing cycle and starting a new one at the point
of invocation, where an argument-shape rule states it only after the fact. The duplication the fold
would have removed — two stage→playbook tables — is removed directly instead, by giving
`references/resume.md` the single table both commands cite. D7's "7 → 5 verbs" target is dropped with
it: reaching five also required removing `onboard`, which D7 never specifies.

## 2026-08-12 — Surface budget raised to 3,620, to admit `references/impact-scoring.md`

**Decision:** `SURFACE_LINE_BUDGET` moves from **3,550 to 3,620**. `COMMAND_LINE_MAX` (104) and
`PLAYBOOK_LINE_MAX` (154) are deliberately left unchanged — this raise concerns only the total.

**Why:** Wave 4 of the learning-overhaul-phase-1 plan adds `references/impact-scoring.md`, a
single-owner impact-scoring definition doctor.mjs depends on (learning-from-sessions.md gains its
own citation in a later phase, not this one). Before it landed the surface stood at 3,532 lines —
18 lines of headroom under the 3,550 budget set 2026-08-11 — not enough to absorb the new file
without either compacting elsewhere or raising the budget. The 2026-08-11 entry's own precedent (a
3-line reflow, at no cost) does not scale here: reclaiming enough lines would mean cutting real
content across files no single task owns, the outcome the budget exists to prevent rather than the
trade it exists to force.

**Measured:** the runtime surface stands at **3,585** lines at this tip; 3,620 leaves 35 lines of
headroom for the plan's remaining phases.

**Supersedes:** The 3,550 total set 2026-08-11 (below). The 3,500 total set 2026-08-06 (`:127`)
and the per-file ceilings it named are unaffected.

## 2026-08-11 — Surface budget raised to 3,550; the "do not raise" ruling superseded

`SURFACE_LINE_BUDGET` moves from **3,500 to 3,550**; `COMMAND_LINE_MAX` from 100 to 104;
`PLAYBOOK_LINE_MAX` from 150 to 154. This supersedes the standing prohibition recorded during
cycle 2's original execution (`.devcycle/briefs/4.md:41`, `28.md:65`: "Do not raise
`SURFACE_LINE_BUDGET`"; `.devcycle/ledger.md`, 2026-08-07T18:09:34Z: "the binding cycle-1 ruling
against relitigating it was not disturbed") — a deliberate, user-confirmed reversal, not an
oversight.

**Why now, and why not another descope instead.** Branch-review round 1 found the run-record
write sequencing does not work as shipped and required a redesign (spec §10), which reopens two
items this cycle had already deferred once for budget reasons: the ledger's compact run-record
table and the finish-stage privacy screen (§10.6, §10.8 — both already user-approved as shipping
this cycle, not deferred again). Between them and three smaller prose sites (mint reordering,
session-line instructions, dispatch/verdict resequencing), the real need is ~35–45 lines against
14 lines of headroom. A dedicated compression pass across the ten highest-content surface files
(`config.md`, `quality-criteria.md`, `delegation.md`, `reviewing-the-branch.md`,
`scoping-the-request.md`, `profiling-sessions.md`, `resume.md`, `handoff.md`, `evidence.md`,
`finishing-the-cycle.md`) found exactly 2 safe lines, both in `config.md` — restated rationale,
applied in this same change. This is the same finding the 2026-08-06 entry already made for the
same root cause ("two independent reviewers established the residual is not cuttable without
behaviour loss") — hitting it a second time in the same cycle is a signal about this codebase's
prose density, not a one-off. Deferring the two already-approved items again was offered to the
user as an alternative and declined, since it would reopen decisions made after their approval of
spec §10.

**Measured:** surface moved from 3,486 to **3,485** after the config.md compression, before this plan's remaining tasks land; against the new 3,550 budget that leaves **65** lines of headroom for Tasks 38–42 below.

## 2026-08-11 — E2 (Node version pinning) re-enters the plan; corrects a silent drop

Task 22 (`.nvmrc` + `actions/setup-node`, per spec §5.3) was planned into Wave 1 of the original
block-E plan, moved to Wave 3 by an in-session patch, marked "never dispatched," and then never
re-entered. `.devcycle/ledger.md:142` (Wave 3 formation, 2026-08-07) incorrectly records it as
carrying `event=committed` — no dispatch, report, verdict, or commit event for task 22 exists
anywhere in that ledger. Branch-review round 1 caught this (`.devcycle/ledger.md`,
2026-08-08T09:55:00Z). This entry is the decision record §10.7 requires: the ledger's historical
lines are not edited (append-only), but this task genuinely lands now, closing the gap.

## 2026-08-11 — `.gitignore`'s third entry, recorded

`docs/block-e-instrumentation/` (`.gitignore:11`) was added during this cycle's execution
(`.devcycle/state.md`'s Wave 7 rulings: "a per-cycle working artifact lives only on this machine,
consistent with A45 and `.gitignore:6`'s `docs/superpowers*`," applied by Task 34, `399f20c`) but
never got its own `docs/DECISIONS.md` entry, unlike G1's two — round 1 flagged the gap
(`.devcycle/ledger.md`, 2026-08-08T09:55:00Z). This entry closes it: the addition stands, for the
same reason G1's two do — a per-cycle on-device checklist directory is exactly the class of
working artifact G1 already established should not be committed.

## 2026-08-11 — `session.firstSeen`/`lastSeen` dropped; `validate.mjs`'s new schema-vs-surface
rule scoped to `run` and `session` kinds only

**Decision:** `tests/fixtures/run-record.schema.json`'s `session` sub-schema drops
`firstSeen`/`lastSeen` from both `properties` and `required` (and the golden fixture's `session`
line drops the matching keys) — the same class of removal Task 36 already made for
`dispatch.toolCalls`, `stage.path`, and `dispatch.agentId`. Separately, `scripts/validate.mjs`
check 13's new rule 2 (the schema-vs-surface cross-check added by Task 37, "the schema declares
no field the writing instructions cannot produce") is scoped to iterate only the `run` and
`session` kinds, not all six.
**Why:** `firstSeen`/`lastSeen` are produced and consumed by nothing anywhere in the codebase —
confirmed by grepping `scripts/` and every counted-surface file, same dead-field class as Task
36's three. Rule 2's mechanism — grepping surface prose for a literal `--<flag>` naming a schema
field — structurally cannot pass for `stage`, `dispatch`, `verdict`, or `commit`: this codebase
documents those kinds' writing instructions conceptually (e.g. "with the task id and sha"), never
as literal CLI invocations, confirmed live at `references/handoff.md:27` and the dispatch/
verdict/commit sites in `playbooks/executing-waves.md`. Applying rule 2 to those four kinds would
fail against any amount of real, correct surface prose, which is not a defect the rule should
report. `run` and `session` are different: their writing instructions genuinely are literal CLI
documentation (the mint and session-append sites Tasks 38/39 own), so rule 2's literal-flag check
is meaningful there. The other four kinds keep their existing protection at the kind level —
check 13's pre-existing "every declared kind must be exercised by the golden fixture" check,
unchanged — just not per field.
**Supersedes:** Nothing reversed for the kind-level check (unchanged); this narrows Task 37's own
rule 2 before it ever shipped un-scoped, and extends Task 36's dead-field-removal precedent to a
fourth field pair found during Task 37's real-tree verification.
**Amended 2026-09-13.** The `dispatch.agentId` half of this removal is reversed: the field is
declared in `tests/fixtures/run-record.schema.json`, exercised by the golden fixture, and written
by step 4 of `playbooks/executing-waves.md`, so a dispatch record now names the subagent transcript
a cost join prices it from. `dispatch.toolCalls` and `stage.path` stay removed.

## 2026-08-08 — Surface accounting after cycle 2 (block E)

`SURFACE_LINE_BUDGET = 3500` stands. The surface moved from **3,407** (v0.12.0, 36 files) to
**3,486** across 39 files, leaving **14** lines of headroom.

**The plan's own projection was wrong, and that is the entry's point.** Planning estimated ~+64 net
for the whole cycle, landing near 3,471. Wave 1 alone spent +67; measured after it, the surface
stood at **3,474 — 26 lines of headroom** against a remaining need of **~+92**. Three tasks were
cut to fit and are deferred to cycle 3: the ledger's run-record section (+33), the on-device
three-path resolution (+32), and the finish stage's local privacy screen (+17). A ~2-line stub kept
`agents/on-device-driver.md` dispatched rather than orphaned. **The lesson is to re-measure the
surface at every wave boundary, not once at planning.**

The binding constraint was never the aggregate alone. `commands/cycle.md` sat at exactly
`COMMAND_LINE_MAX` and ends at exactly 100; `playbooks/executing-waves.md` was 2 lines under
`PLAYBOOK_LINE_MAX` and ends at exactly 150; `playbooks/reviewing-the-branch.md` had 1. What fit,
fit because the run record is written by `scripts/run-record.mjs` — scripts are not counted surface,
so each instruction site costs about one line (the call) rather than a field-by-field specification
in prose. A future block adding runtime prose to any of those three files must pay for it with a cut
in the same file; the aggregate headroom does not help there, and cycle 3 starts with ~+82 of
deferred surface already owed.

## 2026-08-06 — the runtime surface budget is 3,500 lines, not 2,600

**Decision:** `scripts/validate.mjs` enforces `SURFACE_LINE_BUDGET = 3500` across
`commands/` + `playbooks/` + `agents/` + `references/`, with the per-file ceilings
unchanged at 100 lines for a command and 150 for a playbook. The cycle's ≤2,400
aspiration stays a target, not a gate.

**Why:** Two independent reviewers established that the residual is not cuttable without
behaviour loss: the `references/` overage in particular is single-owner concept content,
and the 750-line target for that directory was set below the size of the concept layer it
owns (`quality-criteria.md`'s catalog alone is 142 lines; 750 across thirteen files
implies a 58-line average). Measured at `c7ddbde`, the surface is 3,409 lines — 281 in
`commands/`, 1,530 in `playbooks/`, 209 in `agents/`, 1,389 in `references/` — so 3,500
gates the real tree with 91 lines of headroom.

**Corrected 2026-08-07.** This entry first also argued that a 2,600 total and the per-file
ceilings "were never jointly satisfiable", because twelve playbooks at the permitted 150
lines each is 1,800 on its own. That does not follow: 150 is a ceiling, not a required
length, and nothing obliges twelve playbooks to reach it. The reviewers' finding above
carries the decision on its own. The measurements were restated at the same time — a later
task cut `agents/` after the entry was written.

**Supersedes:** The 2,600-line total named in the v0.12 overhaul plan and its global
constraints. The per-file ceilings it also named are unchanged.

## 2026-08-06 — `skills/` is dissolved into `playbooks/`, and the commands become the whole listed surface

**Decision:** The `skills/` directory ceases to exist. Its fourteen `SKILL.md` files become
twelve plain `playbooks/*.md` files with no frontmatter — two pairs merge on the way
(`auditing-a-repo` + `reviewing-code` → `reviewing-code`, `dreaming-across-sessions` +
`distilling-learnings` → `learning-from-sessions`) — loaded only as
`${CLAUDE_PLUGIN_ROOT}/playbooks/<name>.md` by the command that runs them, and every
`devcycle:<skill-id>` is removed from the vocabulary: `auditing-a-repo`,
`distilling-learnings`, `doctor`, `dreaming-across-sessions`, `executing-waves`, `fast-path`,
`finishing-the-cycle`, `onboarding-a-repo`, `planning-waves`, `reviewing-code`,
`reviewing-the-branch`, `scoping-interview`, `sweeping-mechanical-changes`,
`verifying-on-device`. What remains listed to a user or a model is seven commands, and
`docs/routing.md` is their single owner. `scripts/validate.mjs` fails the build when a
`devcycle:` id names a playbook, when a command is missing from the routing table, or when a
command's declared consequence disagrees with its `disable-model-invocation` frontmatter.
**Why:** a skill is selected by its `description`, which made every stage's prose reachable by
trigger phrase, out of order and outside the command that owns its preconditions — the audit
found five separate instances (a `doctor` skill unreachable behind a command of the same name;
playbook descriptions competing with `superpowers:brainstorming` for the same phrasing;
`fast-path` and `sweeping-mechanical-changes` enterable without the state file the pipeline
binds a run to; "invoked by other skills, not by a user" written as a wish in prose that
nothing enforced). Deleting the roster entry removes the route rather than adding another
warning to it, and the descriptions it deletes were spending the finite description budget the
seven commands now have to themselves. The layer is `playbooks/`, not `stages/`, because three
of the twelve back no pipeline stage at all: `learning-from-sessions`, `profiling-sessions` and
`onboarding-a-repo` are reached only by the standalone `learn`, `doctor` and `onboard`. (Five
back a standalone command; `reviewing-code` and `verifying-on-device` are also stages in
`cycle`'s walk.)
**Supersedes:** `DESIGN.md` §3's `skills/` tree and §13's skill-name list (both rewritten to
the five-layer model), and every "Skill `<name>`" row in `README.md`. Playbook names keep the
verb-first gerund rule; only their addressability changed.

## 2026-08-06 — `dream` and `distill` fold into `learn`, and the preview asymmetry survives as a flag

**Decision:** `/devcycle:dream` and `/devcycle:distill` are removed and replaced by one
command, `/devcycle:learn`, over one playbook, `playbooks/learning-from-sessions.md` (merged
from `dreaming-across-sessions` and `distilling-learnings`). The one behaviour that genuinely
differed between the two entry points — mining and proposing *without* committing anything —
survives as `/devcycle:learn --preview`, which writes the dated artifact, lands no edit, and
deletes no memory.
**Why:** distill was a strict superset of dream: it ran the dream as its own step 0, and
neither command's description said so. A newcomer reading them as alternatives ran both and
paid the mining pass — the most expensive artifact family in the repo — twice. Two entry
points existed to express one asymmetry, which a flag expresses at no cost to the surface, and
the subsumption that used to be discoverable only by reading the skill body is now the single
command's own first line.
**Supersedes:** the 2026-08-04 entry's fourth point, which made the dream artifact the handoff
*between two invocation paths*. There is one path now; the artifact remains the handoff, and
remains what `--preview` stops at, so the reason that point gave — advancing the checkpoint
from a read-only run would discard candidates a later real run should still see — is unchanged
and still binding. Nothing in the 2026-08-05 entry's map→reduce mining, corpus staging, or
two-tier disposition is affected.

## 2026-08-06 — amendment 4's model-invocability rule is upheld, and moves from prose into a declared consequence class

**Decision:** `DESIGN.md` §4 amendment 4 — entry points cannot auto-fire, except `/cycle`
deliberately — stands unchanged in substance and stops being the place the rule lives. Each
command now declares a `consequence` class in `docs/routing.md`: `read-only` (must not
carry `disable-model-invocation`), `confirm-first` (may write, but takes no irreversible action
before its first user confirmation), `side-effectful` and `resume` (both must carry the guard).
`scripts/validate.mjs` fails the build on any disagreement between a row and a command's real
frontmatter.
**Why:** the audit's cross-model disagreement report recorded this as one of its two direct
contradictions, and it is recorded here so it is not re-litigated a third time. The independent
Opus 5 pass flagged unguarded `/devcycle:cycle` as a defect: the guard is applied inversely to
consequence, since `cycle` creates branches, dispatches writers, and can push, while
lower-consequence commands carry it. The panel's adversarial verification of the adjacent
finding cited amendment 4 as *sanctioning* `/cycle` as the intentional exception. One model
read it as a design bug, the other as a design decision; the audit listed it as neither and
reported the disagreement. The resolution is that both readings were right about different
things — the exception is deliberate, and "deliberate" was only ever asserted in prose. The
`confirm-first` class makes the claim checkable: `cycle` may write `.devcycle/state.md` and
nothing else before its first confirmation, it creates no branch and makes no commit, and it
surfaces a state-file collision rather than overwriting one. A reviewer can now test that
claim against the command; before, they could only find the sentence granting the exception.
**Supersedes:** amendment 4 as the rule's *owner* — it is now the record of why the exception
was granted. `docs/routing.md` owns which commands may be model-invoked, and nothing
else restates it.

## 2026-08-06 — the line budget counts what enters a context window, not directories

**Decision:** devcycle's runtime line budget — 2,600 lines total across `commands/`,
`playbooks/`, `agents/` and `references/`, with per-file ceilings of 100 lines for a command
and 150 for a playbook — governs *what can be loaded into a context window*, not a fixed list
of directory names. `scripts/` and `workflows/` sit outside it because they are executed, never
read as prose, and may grow. The per-directory allocations written into the restructure's spec
are guidance for planning a cut; the gate is the total plus the per-file ceilings.
**Why:** a budget attached to directory names can be satisfied by renaming one. This
restructure moved fourteen files from `skills/` to `playbooks/`, and under a directory-list
reading that move would have scored as a saving while every one of those lines still loads
exactly as before. Only prose that is deleted, or that stops being loaded, counts. The
per-directory table was rejected as a gate for the mirror-image reason: it squeezed
`references/` by 52% while that directory holds the densest single-owner content in the repo,
which would have forced behaviour cuts to hit a number.
**Supersedes:** any reading of the budget as a per-directory allocation, including the
restructure spec's own table. Nothing about the total or the per-file ceilings changed.

## 2026-08-06 — `tests/scenarios/` is harvested and deleted, and the LLM-judge runner is deferred

**Decision:** The 56 prose scenario files are read for what they assert; every assertion a file
read can settle moves into `tests/unit/golden-path.test.mjs`, and the directory is deleted. The
judge-dependent remainder — the assertions that need a model to decide whether a response was
right — is counted and recorded in `docs/audits/2026-08-06-disposition-register.md`, deferred to
cycle 3 along with the LLM-judge runner that would make its output trustworthy.
**Why:** nothing ran them. There is no model credential available to GitHub Actions, so they
were never a merge gate, and "best-effort, by hand, when practical" meant in practice that a
change shipped without them. A check nobody runs is worse than an absent one: it reads as
coverage that exists. They also cost every installer 9,733 lines of payload, because
`marketplace.json` sets the plugin source to `./` and there is no build step to filter them.
Deferring the runner rather than writing one now keeps it with the instrumentation work that
has to land before a judge's verdicts could be compared across runs at all.
**Supersedes:** `CONTRIBUTING.md`'s "The scenario harness" section, replaced by its
golden-path fixture section; `DESIGN.md` §17's `description-sufficiency` scenario-test type,
rescoped to commands and to review-time checking; and §12 step 3's "scenario-tested before it
replaces the prose it supersedes". One pointer is left dangling for its owner to clear:
`references/evidence.md` § Scenario evidence still describes the scenario file's required
`Baseline (red)` / `Result (green)` sections and names the retired `CONTRIBUTING.md` section as
their owner.

## 2026-08-05 — dreaming's mining splits into map→reduce, corpus staging replaces a budget gate, and disposition goes two-tier

*(Naming, 2026-08-06: this entry's `dreaming-across-sessions` skill is today's
`playbooks/learning-from-sessions.md`, reached by `/devcycle:learn`. The mechanism below is
unchanged — see the 2026-08-06 entries above.)*

**Decision:** Five changes land together as amendment 2 to the 2026-08-04 design. First,
mining splits into a fast-tier **map** stage (one dispatch per session slice, writing an
observation record to the durable store at `.devcycle/dreaming/observations/`) and a
caller-tier **reduce** stage that reads the *full* store, because a single-slice dispatch
saw exactly one session and could never cite a second — evidence spanning two or more
sessions was structurally impossible, not merely rare, under the old per-slice design.
Second, the corpus a dream mines is staged by signal density — memory, then
archives/findings/ledgers, then user-correction turns, then raw transcript text — and how
far a run goes into that stage order is gated by `profile`, not by a token budget. Third,
disposition becomes two-tier: one reviewed decision covers the bulk of the artifact
(adopt, discard, or adopt-with-exclusions), while every sensitive-flagged candidate and
every `contradiction-resolution` stays at per-item confirmation, decoupling the cost of
deciding from how many good candidates a run finds. Fourth, the candidate-type list gains
`enforcement-gap` (the rule already exists and is being violated; the fix is enforcement,
not a new rule) and drops scratch-code recurrence detection as a named non-goal. Fifth,
`contradiction-resolution` is still never auto-resolved by recency — that remains a
deliberate divergence from the external reference this design's four-stage model draws
from, because that reference's consolidated memory is a private store it may freely
rewrite, while devcycle's output is a committed instruction surface other developers
inherit on pull, where a silent latest-wins could delete a decision a human already made.
**Why:** Each change follows from evidence the first benchmark produced. The map→reduce
split follows directly from that benchmark scoring 0/29 on cross-session evidence,
structurally rather than by accident, and from a genuine contradiction surfacing as two
independent doc-edits aimed at two different files — confirming both would have written
conflicting rules into the repo. Staging by signal density (not by budget) follows because
a budget gate makes coverage nondeterministic — two runs over the same corpus would mine
different amounts, destroying the marginal-vs-first-run comparison the design's own
measurement depends on — and a signal-heuristic gate would let a quiet high-density stage
suppress mining the denser evidence underneath it; profile-gating also finally gives `lean`
an implemented input (previously its whole job, memory dedup, had none) and moves the
expensive raw-transcript stage to the profile a user opted into. Two-tier disposition
follows because per-candidate confirmation does not scale with a corpus that grows every
cycle, while the two categories that most need a human's individual attention — flagged
content and genuine conflicts — are small by construction and the ones confirmation exists
to protect. `enforcement-gap` follows because three of the first benchmark's candidates
were rediscoveries of rules the repo already states, which the prior vocabulary forced to
masquerade as `doc-edit`s proposing text already present — restating an unenforced rule is
the one fix guaranteed not to work. Scratch-code recurrence drops because the map→reduce
architecture subsumes its signal (a re-derived fixture now clusters across sessions like
any other observation) and because it never produced a datapoint: the prior design gated it
to `thorough`, the benchmark ran at `standard`, so no code path that could produce the type
ever executed.
**Supersedes:** The 2026-08-04 entry's engine/skill split describes the prior per-slice
dispatch design; this entry's map→reduce split replaces its mining mechanism, not its
architectural boundary (the engine/skill split itself — `scripts/dream.mjs` deterministic,
`dreaming-across-sessions` judgemental — stands unchanged). It also completes a carry-over
from the same cycle: an earlier confirmed promotion asked for a missing `dreaming depth`
row in `DESIGN.md` §15.2's profile matrix; that matrix is deleted in this same change
(replaced by a pointer to `references/config.md`, the matrix's single owner), so the
row-addition carry-over is now moot rather than actioned.

## 2026-08-04 — dreaming's engine/skill split, corpus, and artifact handoff settle four departures from the originating ticket

*(Naming, 2026-08-06: `/devcycle:dream` and `/devcycle:distill` below are today's single
`/devcycle:learn`, and the `dreaming-across-sessions` / `distilling-learnings` skills are today's
`playbooks/learning-from-sessions.md`. The fourth point's two invocation paths are now one
command and its `--preview` flag — see the 2026-08-06 entries above. The engine/skill split
itself, `scripts/dream.mjs` deterministic and the playbook judgemental, is unchanged.)*

**Decision:** Four points diverge from the ticket that proposed session-memory dreaming.
First, promotion records are committed under `docs/devcycle/promotions/` rather than
`.devcycle/promotions/`, because `.gitignore` excludes `.devcycle/` repo-wide and git has no
mechanism to re-include one subdirectory of an excluded parent — the checkpoint and dream
artifact stay under `.devcycle/` since only the promotion records need to survive a clone.
Second, the corpus a dreaming pass mines is transcripts plus memory, not transcripts plus an
accumulated ledger, because devcycle keeps no such ledger; archiving is added at finish so a
ledger-shaped corpus exists for future passes without inventing one retroactively for this
one. Third, the semantic mining and clustering work lives in the skill layer
(`dreaming-across-sessions`) rather than in `scripts/doctor.mjs`, because doctor is not
guaranteed to emit message text at all profiles and semantic work needs it; the engine
(`scripts/dream.mjs`) stays deterministic and owns only what doesn't need message text —
checkpoint, corpus enumeration, the 100-session cap, artifact freshness, promotion records,
and recurrence matching. Fourth, the dream artifact is the handoff between the two invocation
paths (`/devcycle:dream` standalone and `distilling-learnings` step 0) rather than the
checkpoint, because advancing the checkpoint from a read-only preview run would discard
candidates a later real run should still see.
**Why:** Each departure follows from a constraint the ticket didn't carry: `.gitignore`'s
repo-wide exclusion is a git limitation, not a design preference, so the artifacts that must
ship with the repo need a path outside `.devcycle/` entirely rather than a narrower ignore
rule. The corpus choice follows the same principle as the profile-knob entries below — build
the mechanism the repo actually has (transcripts, memory) rather than assume infrastructure
(a ledger) that doesn't exist yet, and grow it forward from here. The engine/skill split
follows doctor's actual contract: a deterministic script can be trusted to run unattended and
cheaply, but it cannot promise message text, so the step that needs message text has to be
where an agent, not a script, does the reading. The artifact-as-handoff choice protects the
one asymmetry between the two callers — `/devcycle:dream` is allowed to preview without
committing, and only the artifact (not the checkpoint) can capture that without also making
the preview run un-repeatable for the caller that does commit.
**Supersedes:** Nothing reversed — the originating ticket proposed `.devcycle/promotions/`,
transcripts-only corpus mining inside `doctor.mjs`, and checkpoint-as-handoff; none of those
were ever implemented, so nothing here reverses shipped behavior. The named non-goal:
cross-developer raw aggregation (pooling promotion records or dream artifacts across
contributors into one corpus) is documented as a future direction, not built in this pass.

## 2026-08-01 — context depth becomes measurable, and implementer routing inverts

**Decision:** Two reversals ship together. First, context depth becomes a measured quantity
rather than an estimated one: `references/delegation.md`'s claim that "an agent cannot
reliably observe its own context fill" is retired, because the live transcript's
`message.usage` records exact depth per request and a running session can read its own
transcript — the probe (`scripts/doctor.mjs --depth`) and the depth gate are therefore one
design, not two, and the depth ceiling is now enforceable rather than aspirational. Second,
implementer routing inverts from session-by-default to fast-by-default with named escalation
triggers, on the evidence that fast-declared implementers did the same raw work (785k vs 794k
raw context units per run, 18k vs 20k output tokens) at a fifth of the price, and that a wrong
cheap guess costs at most one review round.
**Why:** Both reversals rest on the same kind of correction — a premise that was assumed
rather than checked. The depth premise was checked by reading what the transcript actually
carries; the routing premise was checked by measuring what fast and session implementers
actually cost and produced. The 15%/20% depth thresholds in the new gate are recorded as
absolute measurements taken on 1M-window sessions, divided by 1M — expressing them as
fractions is a deliberate approximation so they adapt to smaller-window models, even though
cache-read cost actually scales with absolute tokens, not with the fraction of the window
used. Doctor's own per-model band data is what should confirm or correct these thresholds as
more models are profiled.
**Supersedes:** `references/delegation.md`'s "an agent cannot reliably observe its own context
fill" claim, and the session-by-default implementer routing predicate it and
`references/config.md` previously encoded.

## 2026-07-31 — the context reset becomes binding at every boundary, and the stage budget is counted rather than estimated

**Decision:** Every stage boundary in `references/handoff.md` now defaults to a reset, and the
action column takes exactly three values — `Continue` · `Clear + /devcycle:continue` ·
`Fresh session`. `Compact with hint` is retired as an action; the `Keep`/`Drop` compaction hint
stays, as the instruction the *resumed* session is briefed with rather than a way to avoid
resuming. `Continue` is no longer any boundary's default except `finish → (end)`, and is
reachable at five named boundaries only when the ended stage stayed under budget, dispatched no
implementer, task-reviewer or sweep, and left the next stage's inputs on disk; any doubt resolves
to the table's default. The await gate is unconditional: emitting the block is not permission to
proceed. The budget the coordinator must stay under is a count it can actually keep — **~30 tool
calls** or **~15 files read** within one stage — and a new `references/delegation.md` owns it
together with the coordinator's duties and the repo-research procedure that other skills now
point at.
**Why:** The two mechanisms meant to bound context both already existed and neither bound
anything: the action table offered `Continue` as a legitimate per-row value and the await gate
let a `Continue` action pass through, so a coordinator that wanted to keep going always had a
sanctioned way to. Measurement is what settled it — a 268k median context in `executing-waves`
and 244k in on-device, with the main thread taking 43% of turns but 72% of cost, which is the
signature of work that should have been delegated or reset staying on the expensive thread.
`Compact with hint` went because compaction is not a reset and the numbers say so: the month's
most expensive session was 39% post-`/compact` and still the single largest line item, so the
mechanism sold as the cheap middle path demonstrably failed to bound the thing it was there to
bound, while reading as compliance. The budget is counted rather than estimated because an agent
cannot reliably observe its own context fill — the same reasoning `references/config.md` already
applies when it restricts the model-tier derivation predicates to dispatch-time-observable
inputs. Tool calls made and files read are things a coordinator can tally as it goes; "about 40%
full" is a guess wearing a threshold's clothes, so the ~40% figure survives only as an explicitly
non-binding hint beside the two counters.
**Supersedes:** `references/handoff.md`'s four-value action column, whose fourth value
`Compact with hint` is now unsanctioned, and its per-row `Continue` values, replaced by resets
plus the narrow three-condition softening test. It also ends `devcycle:scoping-interview`'s
ownership of the repo-research procedure, which it spelled out in full: the procedure now lives
in `references/delegation.md`, and scoping-interview — with planning and audit research — points
at it rather than carrying a copy.

## 2026-07-27 — `auto` releases a knob back to the profile; the upgrade trap is asked about, not fixed silently

*(Partly superseded 2026-09-29, above: the upgrade offer and its `· profile-asked` marker are
retired; and 2026-10-24, above: `auto` on these two knobs now means "pick for me".)*

**Decision:** `auto` becomes a sanctioned value on the two profile-covered behavioral knobs
(`reviewDepth`, `onDeviceGate`), meaning "let the profile govern this" — the same convention
the four `*Model` knobs already use, and one more case in `references/config.md`'s single
resolution list rather than a second rule. `/devcycle:cycle` detects the upgrade signature
before any stage runs — `${user_config.profile}` still a literal placeholder (it ships in
this release, so nobody has set it) while at least one behavioral knob substitutes to a real
value (only an earlier configuration can have set one) — and asks ONE question: adopt a
profile and let it govern (writing `profile=<value>` plus `auto` for the shadowing knobs
only), keep the current explicit knobs and skip the profile, or customize. Every completion
of either configuration offer records a `· profile-asked` marker on the state file's
`configured:` line, and the marker — not the signature — is what makes the offer one-time.
**Why:** The previous entry's fix — write only `profile` at first run — protects future
users and does nothing for existing ones. The pre-0.8.0 walkthrough wrote all four
behavioral knobs explicitly, "including on 'use defaults'", so every user who ever completed
it upgrades into a state where `profile: thorough` changes nothing at all, silently: the
feature is dead on arrival for exactly the people already running the plugin. Silently
ignoring an explicit knob when a profile is set would fix the symptom and lose something
real — the user chose that value, and demoting a stated choice without asking is a worse
defect than the one it cures, especially for `onDeviceGate`, where the discarded choice is
"a human must sign off". Hence a value rather than a deletion (`--config <knob>=auto` keeps
the knob visible and re-pinnable), and a question rather than an action. The signature alone
is NOT sufficient to identify an upgrader, and an earlier draft of this change wrongly
assumed it was: this release's own customize path writes a moved knob without writing
`profile`, so a brand-new user who pins `reviewDepth` reproduces the signature exactly on
their next cycle and would have been asked to undo a choice they had just made. Hence the
marker, written on every completion of either offer — the invariant is "never ask a user
this release has already asked", which no property of the rendered knobs can express. It is
per-repo, so the two answers that do not write `profile` hold for one repo rather than
globally; being asked once more in another repo is the accepted cost of never acting
unasked. Its scope is deliberately narrower than its trigger —
`gitPolicy` and `crossModelReview` are outside the profile matrix, so an explicit value
there shadows nothing and is never rewritten, and when the shadowing set is empty there is
nothing to migrate and the ordinary first-run walkthrough runs instead.
**Supersedes:** Nothing reversed. It completes the 2026-07-26 `profile` entry below, whose
resolution order (an explicit knob wins verbatim and forever) is exactly the mechanism that
makes the trap possible and is left intact — that entry described the trap for the first-run
path and closed it there, but did not carry the reasoning across the upgrade boundary. It
also narrows that entry's reading of `auto` as a `*Model`-only convention: `auto` is now
general, and a stage skill's allowed-value enumeration (`single` | `panel`) names what a
knob resolves *to*, never a set that makes `auto` invalid.

## 2026-07-26 — one `profile` knob sizes the pipeline; an unset knob takes the profile's value

**Decision:** A new `profile` option (`lean` | `standard` | `thorough`, default `standard`)
picks the cost/rigor of every stage at once: the planning and execution engine, the
branch review engine, the on-device gate, the evidence tail in subagent reports, the
branch-review round cap, and audit depth. Resolution order, binding and stated once in
`references/config.md`: a knob explicitly configured — neither a literal `${user_config...}`
placeholder nor `auto` — wins verbatim; otherwise the profile's column value applies;
`profile` itself falls back to `standard` when unset or out of range, with the state file's
`configured:` line governing the current run. The first-run walkthrough becomes ONE question
over `profile` and writes only `profile=<value>`; the old four-knob batch survives as its
"customize individual knobs" branch.
**Why:** The cost/rigor trade-off was a fixed shape with no dial — a one-file docs change and
a multi-subsystem feature paid the same overhead — and the only way to move it was to assemble
it by hand from four unrelated switches. Writing the individual knobs at first run would have
been worse than not asking: an explicit knob shadows the profile forever, so a walkthrough that
wrote out that moment's defaults would quietly pin them and the profile could never move them
again.
**Supersedes:** The knob-resolution convention recorded in the 2026-07-25 "finish stage
extracted into the finishing-the-cycle skill" entry — "literal placeholder = unset,
out-of-range = invalid, both → the knob's documented default" — on both counts. The documented
default is no longer what an unset knob resolves to; the profile's column is, and the
per-knob default in `plugin.json` now only describes what `standard` happens to resolve to.
That entry also placed the convention canonically in `/devcycle:cycle`'s Configuration
section; it lives in `references/config.md` now, and the command carries a pointer.
`standard`'s column reproduces the pre-0.8.0 defaults for `reviewDepth` and `onDeviceGate`,
so the only intentional change of default behavior is the execution engine (next entry).
Also supersedes the four-knob AskUserQuestion batch and the "use defaults, don't ask again"
answer of the 2026-07-23 "first-run config walkthrough" entry. That entry's reasoning — make
the invisible unset-means-default behavior visible exactly once — still holds, and is why the
offer survives at all; what it got wrong is the mechanism. Its instruction to apply the answers
by writing the explicit default values, "including on 'use defaults'", is precisely the trap
above: it would have made all four knobs explicit and permanently un-profileable for every
user who took the recommended answer.

## 2026-07-26 — `lean` and `standard` run devcycle-native engines; upstream overlays move to `thorough`

**Decision:** At `lean` and `standard`, `devcycle:planning-waves` and
`devcycle:executing-waves` are self-contained: they do NOT load `superpowers:writing-plans`
or `superpowers:subagent-driven-development`, and carry the plan template, right-sizing,
step-granularity, brief-slicing and review-loop mechanics they need inline. At `thorough`
they overlay upstream exactly as they did through 0.7.0. One behavioral contract spans both
engines — the same plan output contract, the same wave-formation invariants, the same ledger
events, the same green gate, the same review cycle — so a finished plan and a finished wave
have the same shape whichever engine produced them; only the *source* of the mechanics
differs. The `red-green` TDD splice follows the same rule: the full
`superpowers:test-driven-development` content at `thorough`, and at `lean`/`standard` an
excerpt carrying exactly three things (failing test first; run it and capture red before
writing implementation; then minimal code and capture green). `superpowers:brainstorming` and
`superpowers:systematic-debugging` are unchanged at every profile — they are interview and
diagnosis stages whose value is the process itself.
**Why:** Measured: devcycle's own surface is 100.9k chars and upstream added 70.1k on top, of
which `subagent-driven-development` alone is 28.1k loaded under a 14.3k overlay. Every run
paid for the whole upstream skill in order to reach mechanics the overlay had already narrowed
or replaced — its final-code-reviewer dispatch and its finishing-a-development-branch step
never applied here, its implementers-commit convention is inverted in devcycle (the
coordinator commits), and its progress-file path was overridden. The overlay is not wrong;
it is simply not worth its weight at every size of change, which is what a profile is for.
**Supersedes:** No earlier entry in this log decided the unconditional overlay — it is a
founding-spec premise, carried in both skills' `REQUIRED SUB-SKILL` lines since the day each
skill was created. This
narrows that premise to `thorough` rather than abandoning it, and it does not touch the
superpowers dependency itself: `superpowers:brainstorming`,
`superpowers:systematic-debugging`, `superpowers:requesting-code-review` and `thorough`'s
overlays still require it, so the 2026-07-23 dependency-pin entry and the 2026-07-23
"install: linked, not documented" entry stand unchanged.

## 2026-07-26 — the profile's engine row is narrowed to planning and execution; brainstorm stays upstream

**Decision:** The profile matrix row reads `planning / execution engine`, not
`brainstorm / planning / execution engine`. Only `devcycle:planning-waves` and
`devcycle:executing-waves` carry a profile-keyed engine-selection block; the brainstorm stage
runs `superpowers:brainstorming` unmodified at every profile, exactly as the diagnosis stage
runs `superpowers:systematic-debugging` unmodified at every profile. `references/config.md`'s
row is narrowed to match what shipped; `README.md` and `DESIGN.md` carry the narrowed row.
**Why:** The row as pinned promised a devcycle-native brainstorm engine at `lean` and
`standard`, and none was built — nothing in `/devcycle:cycle` switches the brainstorm stage on
the profile. Offered the choice between building one and narrowing the claim, the repo owner
chose to narrow it, and the stage is the reason: brainstorm's value is the interview process
itself, so a compact reimplementation would be cutting the substance rather than the ceremony
— the same argument that keeps `systematic-debugging` untouched. Leaving the wide row in place
was the worse option on its own terms: a matrix that advertises a switch the tree does not make
is precisely the phantom-default failure this release already corrects once, for
`reviewDepth: single`, and shipping a second one in the same release would undercut the
correction.
**Supersedes:** The `brainstorm / planning / execution engine` row as pinned in this cycle's
own plan (`docs/superpowers/plans/2026-07-26-compact-profile-driven-devcycle.md`) and its
design spec, and the first version of that row in `references/config.md`. The plan and the
shipped tree therefore differ here **by decision, not drift** — the plan records what was
ordered and is not rewritten, per this log's rule for historical artifacts, and this entry is
the pointer that accounts for the difference. Nothing in the native-engines entry above changes:
planning and execution do switch, and their single behavioral contract across both engines
stands. The narrowing is reversible in the widening direction — a devcycle-native brainstorm
engine remains buildable later and would re-widen the row rather than contradict this entry.

## 2026-07-26 — `reviewDepth: single` redefined: `code-review` is a fold-in, not the engine

**Decision:** `single` IS this pipeline's own review: `reviewing-the-branch`'s
spec-compliance layer plus the reviewer guidance of `superpowers:requesting-code-review`
(severity calibration, read-only review of the work product, structured findings, crafted
reviewer context rather than session history). The built-in `code-review` skill is
user-invocation-only in current Claude Code — an agent cannot launch it — so it is demoted to
an opportunistic fold-in: if the user has run it on the branch independently, its findings are
folded in and the engine line reads `single + user-run code-review`. The "graceful
degradation" framing is removed from `single` (nothing is degraded any more) and kept for
`panel`, which falls back to `single` and says so. The engine line's permitted values are
pinned to exactly five: `single`, `single + user-run code-review`, `panel`,
`panel [+ cross-model lens]`, `panel→single (panel unavailable: <reason>)`.
**Why:** The default branch-review engine named a skill no agent can invoke, so in practice
every default-configuration review took the "degraded" path and labelled itself degraded in
its own report — the plugin's default gate describing itself as a failure mode while running
the exact review it always meant to run. A report shape that can only ever print the
apology makes the engine line worthless for auditing which engine actually ran.
**Supersedes:** `reviewing-the-branch`'s engine-selection rule ("run the built-in
`code-review` skill against the branch, then layer the spec-compliance review on top") and its
degradation clause. It also finishes the job of the 2026-07-23 "red-team-reviewer wired into
the panel; mechanical-sweep demoted to manual" entry: that entry's principle — a component
documented as used must either be wired in or have its docs match reality — was applied to
`red-team-reviewer` and `mechanical-sweep.js` while `code-review`, an orphan of exactly the
same kind sitting in the default path, was left promising an integration that could not
exist.

## 2026-07-26 — the ledger moves into devcycle's own namespace

**Decision:** The ledger lives at `.devcycle/ledger.md`, everywhere and unconditionally, and
its event enum gains `review-round`:
`dispatched|report-received|review-round|review-verdict|committed|user-decision`. At
`thorough`, where upstream `subagent-driven-development` is loaded, devcycle's path overrides
upstream's progress-file path — stated explicitly in `executing-waves` so the two are never
both written.
**Why:** The ledger was the last piece of devcycle's durable state living in another plugin's
namespace while `state.md`, `diagnosis.md`, the evidence files and `sweep-report.json` all sit
under `.devcycle/`. Two concrete costs: a user who gitignores or clears `.devcycle/` (which
the README now recommends for target repos) got a half-cleared cycle with an orphan ledger
still claiming tasks were committed, and anyone reading `.superpowers/sdd/` found two plugins'
records interleaved with no owner marked on either.
**Supersedes:** The pinned upstream path in `executing-waves` — "single source of truth for
progress, at upstream's path `.superpowers/sdd/progress.md`" — and every restatement of it in
`/devcycle:cycle`'s state shape, `/devcycle:continue`, both short-path skills, and
`reviewing-the-branch`. Not retroactive: existing `.superpowers/sdd/progress.md` files are
records of past runs and are kept where they are, per this log's own rule about historical
artifacts. Breaking for a cycle in flight at the upgrade — see the release note below.

## 2026-07-26 — evidence lives in files; reports name paths, not transcripts

**Decision:** Verification output is written to `.devcycle/evidence/<task-id>-before.txt` and
`-after.txt` (`<task-id>` = the plan's task number, or `fast` / `sweep` on the short paths).
The implementer report names those paths with their exit statuses and quotes only a tail of
the "after" output, `<N>` lines sized by the profile (10 / 20 / 50) and pinned per dispatch in
the brief as `**Evidence tail:** <N>`. The task reviewer reads the named files directly rather
than trusting the tail, and rejects when a named file is missing or empty, when an exit status
contradicts the declared class (a `red-green` "before" that exited 0, a `green-green` "before"
that did not exit 0), or when the class mismatches the diff. On the sweep path, where no
implementer exists, the coordinator writes the two files itself.
**Amended 2026-08-07.** The `red-green` before-exit-0 rejection above is no longer
unconditional. A task whose red is a subset run inside an otherwise-green suite has a
before-capture that exits 0 by design, since the captured command is the whole gate — so the
rule as written rejected the honest artifact and two tasks hit it independently. It now
rejects a before-exit-0 only when no supplementary `<task-id>-red.txt` accompanies it. See
`references/evidence.md` § File-backed evidence and § Reviewer verdicts, which own the current
rule.
**Why:** The coordinator's green gate re-runs the task's command and reads the exit status, so
the coordinator already holds ground truth — the inlined copy duplicated it at the price of a
whole suite's output per task per review round, carried through the implementer's report, the
reviewer's dispatch prompt, and the coordinator's own context.
**Supersedes:** The 2026-07-25 "per-task evidence classes replace unconditional red→green"
entry, in the one respect that each class's proof must be carried as verbatim output inside
the report — `red-green` as "verbatim failing-then-passing test output", `green-green` as "the
same suite command verbatim green before and after". That entry's substance is untouched and
still governs: planning picks the class, the implementer works to it, the reviewer rejects
reports lacking the evidence their class requires. What it got wrong is where the proof lives,
and the mistake was not only cost. Making the reviewer's rejection rule depend on text the
report copies in let a report be internally consistent and still wrong about the run it
describes; reading the files and their exit statuses checks the artifact instead of the claim,
which is strictly stronger than what it replaces.

## 2026-07-26 — the branch-review loop is bounded, with both terminal states named

**Decision:** `reviewing-the-branch`'s findings loop gains a termination contract. The round
cap comes from the profile (2 / 3 / 5), with one `review-round` ledger event per round. Round 1
reviews the whole branch; rounds 2..N review the fix diff plus a re-check of the specific
findings the previous round raised, not a fresh whole-branch pass. Only blocking findings
re-open the loop; non-blocking findings are recorded as carry-overs when first raised and never
consume a round. At the cap there are exactly two terminal states: no blocking findings
outstanding → verdict `pass` with the residue listed as carry-overs; blocking findings
outstanding → verdict `fixes-required`, the stage stops and reports for a user decision,
keeping `stage: branch-review` in the state file and emitting its handoff block for the stop.
**Why:** The loop said "loop until a review returns no blocking findings" with no bound, no
narrowing between rounds, and no defined outcome for a loop that does not converge — so
non-convergence had no representation in the system at all and could only be ended by hand.
This repo's own previous cycle is the evidence: `.superpowers/sdd/progress.md:282` records
`outcome=STOP-loop-user-directed-close-round14-findings-accepted-as-carry-overs` — fourteen
rounds and thirteen fix commits, terminated by a human because the skill had no way to stop
itself.
**Supersedes:** The unbounded findings loop in `reviewing-the-branch`. Its rule "never
downgrade a finding to close the loop faster" is kept verbatim in force and extended to the cap
itself: reaching the cap NEVER converts an outstanding blocking finding into a pass, and no
finding is downgraded in severity to reach it. A cap that could launder a blocking finding into
a pass would make every `pass` from this gate unreadable — the bound limits effort, never
truth, and that guardrail is unconditional at every profile.

## 2026-07-26 — branch discipline belongs to every committing path

**Decision:** Branch discipline is stated once, in `references/branch.md`, and invoked by
every path that commits: `executing-waves`' pre-flight before wave 1, step 1 of both short-path
skills, and `/devcycle:continue` on resume. The rule: before any stage that commits, if the
checkout is on the repo's default branch or on an integration branch — `dev`, `develop`,
`integration`, or one the user names — create a topic branch and record it on the `branch:`
line of `.devcycle/state.md`; never commit cycle work directly to either.
**Why:** The full pipeline had no rule of its own — it delegated to upstream
`subagent-driven-development`'s never-start-on-main rule, which covers `main` and `master`
only. A cycle started on `dev` therefore had the coordinator committing every accepted task
straight onto the integration branch, wave after wave, with nothing in the pipeline objecting.
The gap ran backwards: the two paths with the least ceremony already forbade exactly that. And
under the native engines above, upstream is not loaded at `lean` or `standard` at all, so
delegation would have left the full pipeline with no rule whatsoever.
**Supersedes:** `executing-waves`' reliance on upstream's rule, and the framing of the two
2026-07-25 short-path entries — "triage gains a size axis; trivial requests take a fast path"
and "sweep routing wired in at both levels" — both of which counted topic-branch discipline
among the guardrails the short path *keeps* relative to the full pipeline. That framing was
the reason the gap survived review: listing branch discipline as something the short paths
preserve implies the full pipeline is where it came from, when in fact the short paths were
the only place it was written down. It is not theirs to keep; it belongs to every committing
path, and those two entries' guardrail lists should be read with that correction.

## 2026-07-26 — triage confirms every verdict, not just the short-path one

**Decision:** Triage judges maturity, kind and size as before, then puts all of them to the
user in ONE AskUserQuestion **before any stage runs**: the entry stage the maturity verdict
picked and why, the kind verdict, and the size verdict when one fired. The options are confirm;
start at scoping instead; take the offered short path (`fast-path`, `sweep`, or the new
audit-in-place-of-scoping route); or run the full pipeline. Net question count is unchanged —
this replaces the size-only question rather than adding to it — and it is not
profile-conditional: a `lean` run asks it too.
**Why:** The maturity verdict decides whether the scoping interview happens at all, which is
the highest-blast-radius call triage makes, and it was announced rather than asked. A request
that merely read as well-specified went straight past the interview, and the user's only
recourse was to notice the announcement mid-stream and object. Meanwhile the lowest-stakes
verdict already had a confirm gate. Asking about all three costs one question and puts the
consequential judgment where the never-assume rule already says judgments of this size belong.
**Supersedes:** The confirmation rule of the 2026-07-25 "triage gains a size axis" entry —
"the verdict never auto-fires: triage announces it and asks" — which was scoped to the size
verdict alone, and the 2026-07-25 "triage gains a kind axis" entry, under which triage judged
maturity and kind and merely "announced all verdicts with the entry stage before proceeding".
Both entries treated announcement as sufficient for maturity and kind while treating
confirmation as necessary for the short path; the ranking was backwards, since choosing the
short path is recoverable (the escalation valve exists) while a skipped scoping interview is
only discovered later, in a spec built on assumptions nobody stated.

## 2026-07-26 — release note: these are breaking, nothing was in flight, and the release is `0.8.0`

Three of the entries above break a cycle that is in flight across the upgrade: the ledger move
(a running cycle's ledger path changes underneath it), the file-backed evidence and report
shape (an in-flight wave's implementer reports no longer carry what the reviewer now demands),
and the change in what an unset knob resolves to (a run relying on a documented default now
takes the profile's column value — for the execution engine, a different engine). No cycle was
in flight: the only run in progress was this one, which introduced them. Nothing is migrated
and nothing is rewritten backwards; artifacts of past runs stay where they are.

The release is **`0.8.0`, not `1.0.0`, by explicit choice.** devcycle is pre-1.0 with no
external consumer pinned to the 0.7.0 shapes, and 0.x minor bumps are exactly where breaking
rearrangement is meant to happen; spending the 1.0 signal on an internal restructure would say
something about stability that is not yet true.

The consequence, recorded here so it is not later "fixed": **this cycle's commit subjects
deliberately carry no `!` marker and no body carries a `BREAKING CHANGE:` trailer.**
`scripts/bump-version.mjs` reads Conventional Commit subjects since the last tag and computes
`major` — `0.7.0` → `1.0.0` — from either marker; without them a `feat` subject computes the
intended `0.8.0`. The PR title is likewise `feat(devcycle): compact, profile-driven pipeline
with an audit skill`, with no `!`. The absent marker is a statement about the version number,
not an oversight about the breakage; the breakage itself is recorded in this log, and in the
commit subjects the release turns into the changelog. Nothing is hand-written into
`CHANGELOG.md` for this cycle, deliberately: `scripts/bump-version.mjs` collects the
Conventional Commit subjects since the last tag and prepends them as that release's section
at bump time. The subjects ARE the entry, which is the second reason they all have to parse
as Conventional Commits — a hand-written entry here would not be a record the tooling honors,
it would be a duplicate sitting above the generated one saying the same thing.

## 2026-07-25 — sweep routing wired in at both levels

Triage gains a bulk-mechanical Size verdict (gate 1: sweep path vs. full
pipeline), backed by the new `sweeping-mechanical-changes` skill — parameter
derivation, a blast-radius confirm gate (gate 2), one
`workflows/mechanical-sweep.js` run, one commit, one task-reviewer pass, then
the normal finish stage. Plans may mark a task `**Execution:** sweep` (all
three sweep parameters pinned in the task body) and executing-waves runs it
through the same workflow instead of an implementer dispatch, keeping the
per-task review cycle and green gate. This supersedes the 2026-07-23 entry
demoting `mechanical-sweep.js` to a manual utility: the script's contract is
unchanged, but the pipeline now invokes it — routing is judged by triage or
planning and always user-confirmed, never automatic.

## 2026-07-25 — triage gains a size axis; trivial requests take a fast path

**Decision:** `/devcycle:cycle` triage makes a third judgment alongside maturity and kind:
size. A request counts as **trivial** only when every criterion of a conjunctive checklist
holds — fully specified by the request itself, nothing left to design; no design decisions
and no new interfaces; blast radius ≤ ~2 files / a few lines; the evidence class
(`red-green` | `green-green` | `convention`) already determinable from the request; and,
for a bug, a root cause already evident (an undiagnosed bug is never trivial). Any doubt
on any criterion → not trivial. The verdict never auto-fires: triage announces it and asks
(fast path vs. full pipeline). Confirmed → the state file is rewritten with
`stage: fast-path` and the new `devcycle:fast-path` skill runs a mini-cycle that keeps all
four guardrails — the state file and handoff blocks, evidence classes, the `gitPolicy`
clamps, and topic-branch discipline. The mini-cycle itself is short: implement in-session
with verbatim before/after evidence, commit, one `task-reviewer` pass, then the normal
finish stage — with an escalation valve back into the full pipeline the moment the change
stops looking trivial.
Declined → the verdict is discarded, the normal walk proceeds, nothing extra recorded.
**Why:** Every input walked the full pipeline, so a typo or a rename cost a scoping
interview, a spec, a plan, a wave dispatch, and a whole-branch review — enough overhead
that the practical workaround was to fix such things out of band, by hand, outside
devcycle. That workaround lost every guardrail at once: no state file or handoff trail, no
evidence class, no `gitPolicy` clamp, no topic-branch discipline — and no review either. A
size axis keeps the small change inside the system and pays only for the parts that still
earn their keep at that size.
**Supersedes:** The two-axis (maturity + kind) triage recorded in the 2026-07-25
"triage gains a kind axis" entry below — this extends that triage with a third axis; the
kind axis and the diagnosis stage it introduced are unchanged.

## 2026-07-25 — per-task evidence classes replace unconditional red→green

**Decision:** Every plan task declares an `**Evidence:**` class — `red-green` (new or
changed behavior; verbatim failing-then-passing test output), `green-green`
(behavior-preserving; the same suite command verbatim green before and after the change),
or `convention` (non-code tasks and repos without a suite; the repo's own documented
verification convention with before/after output). Planning picks the class; the
implementer works to it; the task reviewer rejects reports lacking the evidence their
class requires — including a `green-green` claim on a diff that adds behavior.
**Why:** The reviewer's old rule — reject any report lacking red→green evidence, its only
carve-out keyed to the repo having no test suite — was unsatisfiable for
behavior-preserving refactors and docs tasks in tested repos: no honest red state exists
there, so the rule forced either rejecting correct work forever or manufacturing a fake
red (break the code, watch tests fail, restore it). The coordinator's green gate is
unaffected: it re-runs the task's command either way.
**Supersedes:** The unconditional red→green requirement in `agents/task-reviewer.md` and
`agents/implementer.md`, and planning-waves' unconditional test-first step ordering.

## 2026-07-25 — triage gains a kind axis; bugs get a diagnosis stage

**Decision:** `/devcycle:cycle` triage judges the input on two axes: maturity (as before,
picking the entry stage) and kind (feature | bug | refactor). For bugs whose root cause is
not yet established with evidence, a **diagnosis** stage — upstream
`superpowers:systematic-debugging`, unmodified — runs between scoping and brainstorm,
ending in a root-cause report at `.devcycle/diagnosis.md` (new state-file line
`diagnosis:`; new stage enum value). Scoping interviews bugs for symptom and reproduction
instead of design intent.
**Why:** Triage previously sorted by maturity only, and no stage of the pipeline
referenced debugging at all. A vague bug report went straight from a design-intent
interview into `superpowers:brainstorming` — designing a fix for an undiagnosed problem —
and planning's feasibility gate had no established cause to validate the plan against.
The user's answer to "what should happen" is trivially "it should work"; the real unknown
is the cause, which only diagnosis can settle.
**Supersedes:** The maturity-only triage in `/devcycle:cycle` and scoping-interview's
single unconditional handoff to `superpowers:brainstorming`.

## 2026-07-25 — `auto` model derivation names capability tiers, not model ids

**Decision:** The `auto` derivation paths resolve to one of two tiers: **session tier**
(dispatch with no model override — the subagent inherits the coordinator session's own
model, the strongest the user has already sanctioned) and **fast tier** (the newest
fast/small Claude model available, currently the Sonnet-class generation; when in doubt,
fall back to the session tier). The derivation predicates (task size, dependency count,
diff size) are unchanged; only what they select changed. Explicit configured ids stay
binding. The panel's `DEVCYCLE_PANEL_MODEL` export is now sent only for explicit ids;
session-tier runs omit it and take the CLI's configured default.
**Why:** The 2026-07-23 `auto` decision removed rotting ids from *config defaults* but
left them in the derivation prose — `claude-sonnet-5` vs `claude-opus-4-8` predicates,
and a branch-review chain of "first available of claude-opus-4-8, then claude-sonnet-5"
(with no defined way to probe availability). Newer model generations shipped and the
skills would never select them; the same rot the decision named had just moved.
**Supersedes:** The hardcoded model ids in `executing-waves` Model routing,
`reviewing-the-branch`'s derived-model chain and unconditional `DEVCYCLE_PANEL_MODEL`
export, and `verifying-on-device`'s fixed walkthrough model id.

## 2026-07-25 — finish stage extracted into the finishing-the-cycle skill

**Decision:** The finish stage's logic — configured-policy resolution, the two-signal
effective-policy clamp, acting on the policy, the `Git policy:` handoff line, the
`stage: done` close — lives once, in the new `devcycle:finishing-the-cycle` skill. Both
`/devcycle:cycle` and `/devcycle:continue` invoke it, like every other stage runs
through its skill. In the same consolidation pass: the knob-resolution convention
(literal placeholder = unset, out-of-range = invalid, both → documented default) is
stated canonically in `/devcycle:cycle`'s Configuration section, and the
graphify-first/index-then-fetch repo-research procedure is stated canonically in
scoping-interview, with planning-waves referencing it and adding only its own relevance
filter.
**Why:** The finish logic was duplicated nearly verbatim (~40 lines) across both
commands — the original rationale, "read here because this session may never load
`/devcycle:cycle`", is exactly the argument for a skill both can invoke. Hand-synced
copies drift; the 2026-07-23 clamp decision already had to be applied twice.
**Supersedes:** The inline finish-stage prose in `/devcycle:cycle` Step 7 and
`/devcycle:continue`, and the near-identical research-procedure copies in
scoping-interview and planning-waves.

## 2026-07-25 — the state file self-identifies: root + request lines, verified by every reader

**Decision:** `.devcycle/state.md` carries two identity lines — `root:` (the absolute
repo toplevel the cycle belongs to) and `request:` (one line naming the cycle's goal).
The file is only ever read or written at `<git rev-parse --show-toplevel>/.devcycle/state.md`
— never a state file discovered anywhere else — and every reader (`/devcycle:cycle`
Step 0, `/devcycle:continue`, scoping-interview's backstop) verifies `root:` against its
own toplevel before trusting anything else in the file. On a mismatch: stop and report
(the user chooses adopt-after-move or leave it); never resume or silently reset a
foreign state file. `/devcycle:continue` announces the recorded `request:` so a
wrong-project state is spotted instantly. Files without `root:` predate the format and
are adopted at the next rewrite.
**Why:** A real incident: another repo's state file was picked up and resumed, driving
a cycle with the wrong project's stage and artifacts. The state file recorded a branch
but nothing that bound it to a repository or a goal, so nothing forced the mismatch to
surface.
**Supersedes:** The previous state-file shape (no identity lines) and readers that
trusted whatever `.devcycle/state.md` they found.

## 2026-07-23 — finish stage resolves gitPolicy against external push signals

**Decision:** Before acting on `push-allowed`/`open-pr`, the finish stage
(`/devcycle:cycle` Step 7 and `/devcycle:continue`'s mirrored section) resolves an
**effective** git policy: if a Claude Code permission `deny` rule matches `git push`, or
the cycle's branch is the repo's release/default branch, the effective policy clamps to
`local-commits-only` for that run regardless of the configured value. The finish stage's
Handoff block always states the effective policy, naming the configured value and reason
when they differ. `local-commits-only` needs no check — it was already the floor.
**Why:** `gitPolicy` was evaluated in isolation from anything outside devcycle's own
config. Two gaps followed directly: a Claude Code permission deny on `git push` would
only surface as a failed tool call mid-finish rather than a clean downgrade, and nothing
stopped `push-allowed` from pushing straight to the repo's default branch if a cycle
happened to start there — violating the user's own "never push a release branch
directly" rule with no devcycle-side guard.
**Supersedes:** Nothing reversed — this adds a resolution step in front of the existing
`gitPolicy` branch in `/devcycle:cycle` Step 7 and `/devcycle:continue`.

## 2026-07-23 — superpowers dependency re-pinned to the official plugin directory

**Decision:** `plugin.json` declares `{ "name": "superpowers", "marketplace":
"claude-plugins-official" }` (with `allowCrossMarketplaceDependenciesOn:
["claude-plugins-official"]` in `marketplace.json`) instead of pinning obra's
`superpowers-marketplace`.
**Why:** superpowers is published in both marketplaces, but dependency satisfaction is
keyed on `name@marketplace`, not name — a user whose superpowers came from the official
directory left devcycle disabled with `dependency-unsatisfied` even though the plugin was
installed and enabled (reproduced in an isolated config). The official directory is
configured by default in every Claude Code install, so pinning it makes auto-install work
with zero marketplace setup; the schema has no "either marketplace" form, and a bare name
resolves inside the declaring plugin's own marketplace (fails). Known side effect: users
who installed superpowers from obra's marketplace get a second copy auto-installed —
both load; the README's Troubleshooting section covers deduping.
**Supersedes:** The `superpowers-marketplace` dependency pin shipped through v0.3.0 (from
the founding spec and v1 plan), and `docs/platform-notes.md`'s consequence note that
users must have `obra/superpowers-marketplace` configured for auto-resolution.

## 2026-07-23 — superpowers install: linked, not documented

**Decision:** The README links the [superpowers](https://github.com/obra/superpowers) repo
and tells users to install it per its own instructions; devcycle's docs never spell out
superpowers' install mechanics (marketplace-add command included).
**Why:** Another project's install commands may change; duplicating them here would rot
silently. The README instead names the expected symptom (devcycle shows "failed to load"
until superpowers is present) so the intermediate state reads as normal, not broken.
**Supersedes:** `docs/platform-notes.md` §(d)'s recommendation that the README tell users
to add the superpowers marketplace first, and the first end-to-end dry run's rough edge #1
("the README should carry step 3").

## 2026-07-23 — model options default to `auto`; an explicit id is binding

**Decision:** All four model options (`implementerModel`, `taskReviewerModel`,
`branchReviewModel`, `walkthroughModel`) default to `auto`: the coordinator derives the
model per task from plan-observable attributes and logs each derivation in the ledger. An
explicitly configured model id is binding — used verbatim, never overridden or
"improved on".
**Why:** Fixed default model ids rot as models change, and a "provisional lineup, propose
rerouting" rule was unenforceable prose. Derivation from observable predicates is
checkable after the fact; binding explicit ids keep the user's word final.
**Supersedes:** The fixed per-role default model ids shipped through v0.3.0, and the
skills' former deference to upstream's model-selection guidance for defaults.

## 2026-07-23 — first-run config walkthrough

**Decision:** When `/devcycle:cycle` starts with nothing configured, it offers one batched
walkthrough of the four behavioral options (`gitPolicy`, `reviewDepth`,
`crossModelReview`, `onDeviceGate`) with recommended defaults and a first-class "use
defaults, don't ask again" answer; choices are applied via `--config` so the offer
self-extinguishes. Model options are excluded (they default to `auto`).
**Why:** The literal-`${user_config.KEY}`-means-unset behavior is correct but invisible;
a one-time offer surfaces the knobs exactly once without making configuration a
prerequisite.
**Supersedes:** Nothing reversed — the silent documented-defaults path remains; this adds
the one-time offer in front of it.

## 2026-07-23 — red-team-reviewer wired into the panel; mechanical-sweep demoted to manual

**Decision:** The `red-team-reviewer` agent's adversarial charter is spliced into
`review-panel.js`'s per-finding verification pass, making the panel's "adversarially
re-verified" claim structurally true. `mechanical-sweep.js` is documented as a manual
utility — no pipeline stage invokes it.
**Why:** Both components were orphans: defined and documented as used, dispatched by
nothing. One earned its documented role by being wired in; the other's docs now match
reality instead of promising an integration that doesn't exist.
**Supersedes:** The README/DESIGN claim that `red-team-reviewer` is "used by execution and
the panel" (it is used by the panel only, and via charter splice rather than agent
dispatch) and any reading of `mechanical-sweep.js` as a pipeline component.
(The demotion half of this entry is superseded by the 2026-07-25 sweep-routing entry.)

## 2026-07-22 — README: comprehension outranks brevity

**Decision:** The README is written for comprehension first — a reader should understand
what each stage and option actually does without opening other files — even where that
costs length.
**Why:** The pre-rewrite README was compact but assumed the pipeline's internal
vocabulary; evaluating the plugin required reading DESIGN.md and skill sources.
**Supersedes:** The earlier brevity-first README style (rewritten in v0.3.0, "docs:
rewrite README for comprehension").
