# Changelog

**The local-only privacy screen no longer blocks on a username (#544).** Finish's `.devcycle` screen now reports a deny-listed username without failing, so the allowance for the repo's own name can be recorded. Drafts and published files still fail on it. A username can no longer be recorded as allowed, and an earlier recording is ignored.

## 0.41.16 — 2027-01-02

- fix: add /devcycle:merge and a close-worktrees skill, and restructure the doctor scripts

This release adds `/devcycle:merge` to merge a pull request and run what follows, and a `close-worktrees` skill to remove old checkouts without losing what only they hold.

**Merge a pull request (#892).** `/devcycle:merge [<PR number>]` checks an open pull request, lists what it still needs, asks once and merges the commit it checked. After the merge, or for a pull request merged elsewhere, it updates the base, reports which issues closed and cleans up the branches and the cycle's records. A repo can declare its own follow-up steps in `.claude/devcycle-after-merge.json`; each runs only after you approved its exact text on your machine. It has not yet merged a real pull request, and GitHub Enterprise and Windows have had no live try.

**Close old worktrees (#895).** `close-worktrees` lists every worktree with its branch, size, pull request, whether learn has read its sessions and whether it is ready to remove. Before it removes one you picked, it saves the files that exist only there and checks the archive file by file. A running session is detected for Claude Code only, and the skill has not been walked through in a live session.

**Doctor (#603).** The measurement scripts are in `src/measure/`, with forwarding stubs at the old paths of the ones you run. `--run <id>` or `--run current` reports the cost of one run, and a warning appears when a transcript's token counts are missing or unknown.

**Execution instructions (#903).** The long steps are broken into paragraphs and lists with no rule changed, and one agent file loads less because a citation in it was fixed.

## 0.41.15 — 2027-01-01

- perf: decide review fixes per finding, stop less often and add an open-worktree skill

Branch review now decides each finding's fix on its own, a cycle asks and stops less often, the git guard refuses fewer harmless commands, and a new `open-worktree` skill sets up a checkout for parallel work.

**Review decides each finding separately (#891).** The first round fixes `critical`, `high`, `medium` and every `low` that is recommended or cheap, and the bar rises in later rounds. The `reviewFixes` setting is removed; a stored value is ignored without a notice. What a review costs under the new rule has not been measured.

**Fewer requests and stops (#869, #870, #874).** One question covers all drafts before anything is posted, the extra reviewer for a risky change starts without a question, independent calls may share a response, the 30-call and 15-file counters are gone, and a finished cycle is no longer told to clear the session. The effect on requests and session depth has not been measured, so #870 stays open.

**The git guard refuses fewer harmless commands (#865).** A command substitution or a backtick is refused only where a git on the line does more than read. In a replay of recorded refusals 213 of the 388 audited ones pass, against 100 before. This also lets through some deliberately disguised git commands that were refused before; `docs/known-issues.md` lists them, and #865 stays open.

**Evidence checks refuse missing work, not wording (#868).** Every capture a report names is opened, and wording faults are notes for the reviewer instead of refusals. A typed exit code that contradicts its capture is now refused.

**A skill for parallel worktrees (#894).** `open-worktree` turns a work item into a ready checkout in any git repository, and asks once per repository what to copy and install. Its first-run questions have not been walked in a live session.

**Learn and doctor (#890, #797, #798, #897).** `/devcycle:learn` reads the sessions of removed worktrees, reads a changed memory store again and lists the cycle archives of every worktree. The doctor report and the recurrence check score a lesson over its own repository's runs.

**Scripts moved (#605, #606).** The planning scripts are in `src/plan/` and the execution and unattended-driving scripts in `src/execute/`. Forwarding stubs keep older plans and running cycles working; no live cycle has run against the moved paths yet.

## 0.41.14 — 2026-12-31

- perf: load fewer instructions per stage, choose which review findings get fixed and ask before a destructive push

Each stage now loads fewer instructions, you can choose which branch-review findings get fixed, and the git guard asks before a push that can destroy published work.

**Stages load what they use (#606, #697).** Execution, scoping, brainstorm, planning, branch review, finish, `/devcycle:cycle` and `/devcycle:continue` read the shared references section by section. Counted from the files, a first execution wave loads 5,249 words instead of 12,201 and a one-session run 2,976 instead of 13,183. What a real session loads and costs after this has not been measured.

**Choose which review findings get fixed (#836).** The new `reviewFixes` setting takes `high`, `medium`, `all`, `ask` or `none`. The default, `medium`, fixes what was fixed before and asks nothing.

**The git guard asks before a destructive push (#807, #865, #867).** A plain force push, a `+` refspec, a remote deletion and a moved or deleted tag are asked about under every `gitPolicy`, and refused in an unattended run. This includes a plain force push to your own topic branch, which passed before; `--force-with-lease` to a topic branch still passes.

**The git guard refuses fewer harmless commands (#865, #866).** More backtick text that the shell never runs passes, a `cd` into a scratch copy is followed, and more read-only commands are allowed. In a replay of recorded refusals about a fifth of the audited ones now pass, short of the half the issue asks for, so #865 stays open.

**The doctor report is short (#684, #695, #696).** The text report is at most 300 lines, with the rest in `--json`. A subagent of a standalone command is booked to that command, so stage totals are not comparable with earlier reports, and a problem with one unpriced event shows the cost of the others.

**A role can have its own effort level (#502).** `references/model-policy.json` can set one for implementers, task reviewers and branch reviewers. The shipped policy sets none, so nothing changes by default.

**Small defects (#763, #848, #849).** A redaction failure now stops the issue intake instead of passing the text on, one dead dispatch is recorded once, and an empty stage or branch row no longer reads the next line.

**One owner per shared fact (#601).** Stages, run ids, state fields, the ledger grammar, paths, how git is started, the settings list and the prose rules each have one owner, and a check fails on a new copy of several of them. Behaviour is meant to be unchanged. A pasted review comment in `/devcycle:reconcile` now stops after the first confirmation, since there is nothing to post to.

**Faster gate for contributors (#661).** devcycle's own tests use less CPU and no longer fail on a busy machine. The CPU saving is below the 25% target.

## 0.41.13 — 2026-12-30

- perf: offer one session for chain plans and require plan approval before execution

A plan that is mostly a dependency chain can now be implemented in one session, every cycle asks you to approve its plan, and test output from any stack is read.

**One session for a chain-shaped plan (#675).** When a plan's tasks mostly wait on each other (at least two waves, waves divided by tasks 0.6 or more, at most nine tasks), planning offers to implement it in one fresh session. That drops the implementer and reviewer agents and the whole gate on each commit. Each task keeps its red-first capture, its own tests and its planned files, the gate and each touched package's full tests run once at the end, and branch review runs with every lens. Declining runs the waves as before. The token saving has not been measured, and test output devcycle cannot read is accepted in such a run.

**Every cycle asks you to approve its plan (#833).** Execution is refused until the current content of the plan is approved. A cycle that already has a saved plan but has not started execution is asked once.

**Test output from any stack is read (#809).** Python `unittest`, `go test` and other runners are no longer refused. Stricter than before: a run that exits 0 with no test run, or with every test skipped, is now refused. No live unattended `unittest` project has been run.

**Review findings are counted (#691).** For each review pass devcycle records how many findings of each severity and outcome it had, never their text, and `/devcycle:doctor` reports them by where they were caught.

**Fewer planning strategies (#605).** `planningStrategy` offers `auto`, `inline` and `checkpointed`. The removed values behave as `auto`.

**Reconcile is safer (#678, #687, #795).** A blank review, comment or reply is refused before anything is posted, a fix reply names the file instead of a commit that a rebase can replace, and a failing redactor stops the run instead of storing the text unredacted.

**Small defects and waits (#741, #815, #817, #824, #843).** Stores are written atomically, one commit is recorded once, fast-mode requests are priced correctly, background commands in driven sessions are no longer cut at ten minutes, the stop hooks load less, and devcycle's own tests make fewer git calls. How much time a cycle saves from this has not been measured.

## 0.41.12 — 2026-12-30

- perf: review branches with fewer agents and catch more defects at the plan gate

A branch review spawns fewer agents, the plan check catches more defects, and an unattended run ends after the last wave again.

**Unattended runs stop after the last wave again (#813).** This undoes part of 0.41.11: a branch review spends much of a usage limit, so the run no longer starts it or finish itself. The session watching it hands over to the branch review, or goes straight on into it when the reset rule says to continue. A state file from 0.41.11 keeps working.

**A review spawns fewer agents (#813).** Findings that share files get one fix agent. Only critical and high findings open another round, each medium finding gets one fix that the gate proves but no reviewer reads, and every re-review runs one combined reviewer. An interrupted `/devcycle:reconcile` resumes only when its confirmation was saved. How many agents this saves has not been measured.

**The plan check catches more (#622, #710, #719).** A plan fails when a task leaves out a test that asserts text it edits, a SQL test of a function its migration touches, or the old path of a moved file, and when a test selector matches nothing. Every pinned test of a `red-green` task now names the change that turns it red, so a plan written earlier needs that line before it passes again.

**You can delegate triage and spec approval (#722).** A request that says so delegates both for one cycle. Plan approval and risky decisions stay yours. No delegated cycle has been run live yet.

**Refused early gate runs are queued (#661).** A task whose early whole-gate run was refused or outdated gets a new one once the way is free. The saved waiting is a replay estimate, not a measurement.

**Agents prefer Read over shell prints (#823).** No time saving is expected, because an earlier rule of the same kind did not change what agents did.

## 0.41.11 — 2026-12-27

- perf: drive unattended runs on to a pull request and spend less time on bookkeeping and test runs

Unattended runs now go on through the branch review and finish, and a cycle spends fewer model requests and less test time between its steps.

**Unattended runs go on to finish (#813).** After the last wave the same driver runs the branch review and finish, each in a fresh session, and finish acts on `gitPolicy`: under `open-pr` it pushes and opens a pull request with nobody present. It stops before an on-device check and never merges. Only a run opted in from this version on goes that far; one opted in earlier still stops after the waves. No live unattended run has been made, so it is unproven that a driven session can push without a permission prompt, and the time saved is not measured.

**Finish screens before it pushes.** The privacy screen and the deliverable check now run before anything leaves the machine, in walked and unattended runs.

**A cut-off review picks up its fixes.** It finishes them before the re-review, and a round limit used up by rounds that died offers another round.

**Fewer bookkeeping calls (#811).** A stage boundary and a dispatch step are one script call each. The effect on real runs has not been measured yet.

**Narrower test runs (#812).** Implementers and reviewers run no whole suite or gate of their own, and each review-fix round is proven by one gate that a script runs. This is a written rule that no hook enforces, and its effect has not been measured yet.

**The git guard reads `rtk bypass` (#825).** RTK 1.0 renamed `rtk proxy` to `rtk bypass`. The guard knew only the old name, so a read-only agent could run a destructive git command through the new one.

## 0.41.10 — 2026-12-27

- fix: check more in the plan gate, enforce read-only agents' write limits and report where a cycle's time goes

The plan check catches defects that used to surface during implementation, read-only agents are held to their write limits, and a new command reports where a cycle's time goes.

**The plan check reads more (#545, #539, #538, #686).** A `red-green` task must list its test file, a `green-green` baseline step must run what its evidence captures, C# tests count as test code, and a step command that runs a gate tool across the whole repo gets a note.

**Each plan task states its size (#669).** A task gives its estimated changed lines, and one above 500 has to say why. A plan written before this release needs that line on each task before it passes the plan check again. `doctor` prints estimate and actual side by side. The effect on cycle time has not been measured yet.

**A task may produce only untracked output (#711).** A task that declares it on an `**Untracked output:**` line finishes without a commit instead of stopping the run.

**Read-only agents cannot write outside their files (#734, #735).** A hook now enforces what the agent instructions only asked for. A shell redirect is not covered. The browser guard applies only while a cycle is active or during `/devcycle:verify`.

**The git guard allows plain reads (#742, #716, #717).** Every refusal names a form that passes, and `doctor` counts refusals per rule.

**A retry after a dead dispatch is told what is left (#540, #623).** The next implementer's brief lists the uncommitted files, the captures on disk and the last command of the attempt that never reported.

**Where the time goes (#789).** `scripts/perf-baseline.mjs` lays a cycle out on a timeline and follows its critical path, and `docs/audits/2026-12-26-critical-path-profile.md` ranks what would shorten a cycle. Its savings are replays of recorded time, not measurements.

**Releases close only shipped issues (#786).** An open pull request no longer adds its issues to the release's closing list.

## 0.41.9 — 2026-12-26

- fix: start the driver in auto mode, guard every subagent and settle review findings by rule

Unattended runs can start under auto mode again, the git guard covers every subagent of a cycle, and review findings are merged, weighed and trusted by rule.

**The driver starts in auto mode (#751).** Since Claude Code 2.1.357 auto mode often paused the call that starts the unattended driver. The hooks module now approves that one call itself, under narrow conditions. An approval from a mod also overrides your own ask and deny rules and every `PreToolUse` hook for that call. A cycle in a worktree other than the session's project root still gets the pause, and on Windows probably every start does. Five live starts in a row were not run, so #751 stays open.

**The git guard covers more (#732).** While a cycle is active every subagent may only read git, not just devcycle's own, and the main thread is refused commands that move a branch or destroy uncommitted work. `rebase` stays allowed there and is refused while the driver runs. `main` and `master` are always protected. Under `gitPolicy: local-commits-only` a push or a new pull request now asks you, and an agent's push is refused. That an unanswered question is refused in an unattended run is taken from Claude Code's documentation and was not measured.

**Review findings follow rules (#718, #721, #680).** Findings with one root cause are merged before they are checked, and each ends verified, unverified or refuted. An unverified critical or high finding blocks, and medium ones are fixed in the round that raised them. On a branch that is not your own, conventions are read from the base and nothing from the branch runs. A checkout that holds only the first part of such a branch can still go unnoticed.

**Waves wait less for the gate (#661).** A task's whole gate starts while its review runs, and the commit reuses the result only when tree, parent, gate command and proof paths are all the same. A commit retried after its waiting call was killed starts the gate again. The time saved has not been measured yet.

**Less output in context (#697).** Scripts print what the next step needs and write the rest to a file, a repeated plan-check message is printed once, and agents read the reference sections they use instead of whole files.

**Three engine defects (#760, #761, #762).** The driver refuses to start on another run's or another plan's ledger, a blank number is refused instead of recorded as zero, and a commit with a path git quotes is found again after a crash.

**Releases check more (#764).** A release tests the commit it tags, a fork's branch named `main` gets the issue check, and hand-bumped version pins carry a date that is read before a release.

## 0.41.8 — 2026-12-25

- fix: make the git guard fail closed, prune the settings and remove the mechanical sweep

The git guard now blocks what it cannot judge, devcycle has nine settings in place of seventeen, and the mechanical sweep is gone.

**The git guard fails closed (#731).** A guard that crashes, times out or cannot start now blocks the Bash call. It reads quotes and redirections the way the shell does, so a quoted path with a space no longer hides the subcommand. Without Node on the `PATH`, every Bash call is blocked wherever the plugin is enabled. An agent stays refused `git -c "user.name=A B" log`, and a few harmless lines that run a stored string through a launcher are now refused too.

**Fewer settings (#600).** `subagentModel`, `auto` or one model id, replaces `implementerModel`, `taskReviewerModel`, `branchReviewModel` and `walkthroughModel`; a model pinned under an old name is not carried over. `profile` is gone and every run does what `standard` did; a `thorough` plan in progress is drafted again. `planningBudgetUSD` and the three learn settings are gone. One change reaches users who configured nothing: the learn reminder now fires at 50 unmined sessions (was 5) or 14 days.

**The mechanical sweep is removed (#648).** A uniform edit across many files is planned as ordinary tasks, and a plan task still marked as a sweep runs as one. The cycle format rises to 3, so an older plugin version cannot resume a cycle once this one has migrated it.

**Stale platform facts stop a release (#736).** The release runbook checks the facts devcycle relies on against the Claude Code changelog, and CI fails when `claude --help` no longer lists a flag the unattended driver passes.

**Stronger checks on devcycle itself (#739).** The promise guards now fail for the rule they protect, and a size ceiling sits 5% above its figure so that only real growth needs a decision.

## 0.41.7 — 2026-12-24

- fix: remove the advisor, raise the Claude Code floor to 2.1.354 and read platform values as stated

devcycle drops the advisor ahead of its retirement, requires Claude Code 2.1.354 or later, and reads model naming, effort and API failures from what Claude Code states.

**The advisor is gone (#726).** Claude Code turns it off from 2027-01-05. Unattended runs no longer ask about it, and `--advisor`, the consultation cap and the advisor totals are removed. An `advisor=` entry in an old state file is ignored, a run that had stopped at its cap is asked about like any other stop, and old run records stay readable. Your own `advisorModel` setting is not touched. No live unattended run has been made with this change.

**Claude Code floor (#730, #715).** The oldest supported release is now 2.1.354, the first one the docs name for Sonnet 5.6. On an earlier release the hooks module stays off. On 2026-12-24 npm's `stable` tag was still 2.1.352, so stable-channel users have to install `latest`. The request for a lone Bash call applies on every release again, because the refusal it avoids is back on 2.1.357 and 2.1.358.

**Unattended runs read Claude Code's own values (#738).** An HTTP 400 now stops the run and shows the API's message; a prompt grown too long and a 413 still get a fresh session. A driven session gets the effort Claude Code would use, and none is passed when no level is known. A dispatch that named no model is recorded as unnamed.

**Five smaller fixes.** Scripts started through a symlinked path run instead of exiting silently (#727). Temp directories left by an interrupted run are removed by the next run that creates one (#740). A plan that quotes its `## Dispatch Map` heading no longer gets an extra wave (#728). The on-device fix round reads lines that are actually written, and four commit paths follow the repository's commit format (#729). A plugin update during a cycle no longer fails the finish (#706).

## 0.41.6 — 2026-12-24

- fix: give every review lens the whole diff, walk one-wave runs in place and trim the routine path

Every review lens now reads the whole diff, a one-wave run no longer needs a second session, and the routine path does less bookkeeping.

**Review lenses read the whole diff (#671).** A lens fetched the diff itself, and on a large branch the output was cut before it was read while the result still counted as complete. The diff is now written once per round in pages, each ending in a code the lens has to return, and a result that misses one is refused. The receipt does not prove that a lens understood what it read.

**Execution starts with less waste (#676, #675).** A plan with one wave is walked in the current session, with no driver and no question. The plan's verification gate is proven on the untouched base before the first task is dispatched, so a gate that was already red becomes a question rather than a surprise after the first review. A hand-written implementer or task-reviewer dispatch, or one on another model than the routed one, is now refused. No live session has followed these three steps yet.

**Routine path (#675).** `scripts/fast-path.mjs` does the fast path's bookkeeping in two calls and refuses a `resolved` status that no accepting review supports. The full check list runs once, after the review, and no clear is asked for before finish unless the context ceiling requires it. A repository can name a command in `.claude/devcycle-instructions.json` that runs once, after you confirm the short path. The expected saving is an estimate from one recorded run, so #675 stays open.

**Fewer guard refusals (#677).** The dispatch guard passes everyday read-only git and reads a quoted heredoc as text in the cases where it cannot run. The workload sensor runs in the background, so no Bash call waits for it.

**Run records (#683, #689).** A run's size is its own diff, also in a linked worktree and after a rebase. A new record also holds the Claude Code version, model, effort and commit the run started with, and two size guesses made at triage.

**Removed (#599).** `drive-execution.mjs --max-usd` now fails as an unknown flag; nothing could set it on a run `/devcycle:continue` started. Three run-record kinds that nothing wrote and three `/devcycle:doctor` figures that nothing fed are gone. `scripts/contract-staleness-check.mjs` is a forwarding stub, and `self-dev-check.mjs --preflight` prints its warning.

## 0.41.5 — 2026-12-23

- fix: look ahead in the reset rule, price the 5.6 models and route review fixes

The reset rule now weighs what the next stage will carry, Opus 5.6 and Sonnet 5.6 are priced, and review fixes run on the routed model.

**Reset rule and prices (#675, #679).** At a stage change the reset rule adds the context cost expected over the next stage to the cost carried so far, so a deep session is told to clear before a long stage rather than after it. The expected turns are this repository's median for that stage from its run records, or a dated fallback figure below five sessions. Answers inside a stage, wave to wave and at the depth ceiling are unchanged. Opus 5.6 and Sonnet 5.6 have price rows, so sessions on them follow the cost rule instead of the depth bands, their spend is no longer provisional in doctor, and devcycle picks them as the newest Opus and Sonnet. The cache-read prices of Mythos 5.1 and 5.2 are corrected. The forecast has not been scored against outcomes, and no live cycle has crossed a stage boundary with it.

**Review fixes run on the routed model (#685).** In branch review and `/devcycle:reconcile`, the implementer that fixed a finding ran on the session's own model, because the playbook gave no command that printed one. `scripts/model-policy.mjs` now prints it, and a fix that failed once runs the next attempt with more effort.

**Safety net (#597).** While a cycle is open, the main session can no longer push a protected branch, and planning starts only once the named spec is approved. The red-green evidence check requires the run before the change to have failed. The size budgets only move down unless a decision entry raises them, the validator is split into one function per check, and the runtime instructions follow one writing standard.

**Performance audit (#650, #651).** `scripts/perf-baseline.mjs` measures where a cycle spends its time, and `docs/audits/2026-12-20-performance-audit.md` ranks the findings. Branch review still does not split a large diff: a review lens can see only part of a diff over about 30,000 characters, and the fix is tracked in #671.

CI now tests against Claude Code 2.1.357. The oldest supported version stays 2.1.287.

## 0.41.4 — 2026-12-20

- fix: capture each wave task's own tests, enforce git safety in code and make the release re-runnable

A wave's tasks capture their own tests and a failed capture keeps its output, git safety is enforced in code, and CI and the release become independent and re-runnable.

**Waves capture the task's own tests (#653).** An unattended wave's tasks captured their before and after with the plan's whole verification gate, while sibling tasks edited the same checkout, and a capture that overflowed the 256 MiB buffer lost its whole run. A plan can now pin a task's command with a `**Test command:**` line; the brief carries the resolved command in every wave, and the whole gate still runs once more at commit in an isolated worktree. The plan check refuses a test-class task in a multi-task plan that has no narrowing command. A capture streams into its file as it runs, records its wall time, and ends in a `# devcycle-capture-error:` line when it was killed or could not start. The overflow in the measured run came from a sibling task's debug spec printing about 185 MB per run into the shared test tree. The Windows shell cannot write through an append-only handle, so the capture file is opened read/write.

**Git safety in code (#646).** The git guard now covers every devcycle agent, not a list of four, and no longer reads a file name such as `block-destructive-git.mjs` or a `.git/` path as the git command, which had denied a guarded dispatch a harmless command. Finish runs `scripts/git-policy.mjs` for its push decision instead of prose: it clamps the configured policy to `local-commits-only` on a push deny rule in the per-OS settings files, on the default or an integration branch, and whenever it cannot tell.

**CI and the release (#647).** The release can be re-run after a failed step, the CI checks no longer depend on one another, and the canary drops its golden-path step. The canary now owns CI's Claude Code pin: it opens or updates a bump PR into `dev` when a newer release passes as well as when one breaks devcycle, and Dependabot's npm entry for the pin is removed. The pin moves to 2.1.353; the floor stays 2.1.287. The canary runs from `main`, so this takes effect from this release on.

**Review and resume (#626, #541, #627, #560, #620, #649).** The panel review engine and its workflow are gone, and the `reviewDepth` setting is retired; the branch review asks a risk-lens question instead. A resumed session picks the current checkout's single cycle without asking and keeps the user's recorded spec approval. A Continue boundary reads as "no clear needed". The notice for the Bash-rewriting hook is retired now that Claude Code 2.1.353 stops the refusal, and the drive band is drawn only in a session that joined the run.

**Design record (#596).** `docs/design/README.md` records devcycle's promises, the compatibility rule and the target structure for the overhaul (#593).

## 0.41.3 — 2026-12-19

- fix: complete the proof worktree's environment, add a routine path for small tickets and stop collateral hook refusals

A proof worktree that works on Windows and says why it fails, a routine path for small tickets, and fewer refusals from the tool-call guard.

**Proof worktree environment (#418, #554, #543).** The per-task green gate proved each commit in a scratch worktree that could not be built on Windows without Developer Mode, because every `symlinkSync` threw EPERM and every accepted task ended unrunnable. A directory link is now a junction there and a file link a copy, and tearing a proof down never deletes a link's target. A `node_modules` whose links resolve outside the worktree adds that limit to the proof, so the first red names it, and a plan header `**Proof paths:** link <glob>; copy <glob>` completes the proof environment (`copy node_modules` is the opt-in fix). A narrowed gate must keep or extend the plan gate's segments, redirects and substitutions. `hooks/answer-recorder.mjs` records every AskUserQuestion answer in `.devcycle/answers.jsonl` and writes a hold's decision line itself, and `--narrow-test-cmd` commits only against a recorded answer that names the command. The Windows paths are proven by the Windows unit tests; a Windows account without Developer Mode was not tried.

**Routine path and cheaper driven runs (#625, #629, #609).** Triage gains a `routine` size verdict between the fast path and the full cycle. A ready ticket is used as its own spec, branch review scales its lenses to the diff, and plan-check resolves each pinned gate before execution. A resumed session's cost is charged to the stage it resumed. The `subagentBudget` knob, the hook that budgeted subagents and the hand-over protocol are retired, so a cost-rule reset can no longer stop Workflow subagents before they write their outputs; a stored value of the knob is ignored.

**Guard layer (#432, #276, #542).** A session whose settings register a Bash-rewriting hook, today RTK's `rtk hook claude`, now starts with the one-Bash-call-per-response rule, because auto mode refuses every call in a response that holds a rewritten one. A guarded dispatch may run read-only git inside `$(...)`, backticks, `<(...)` and `>(...)`; destructive git, `archive`, `clone` and `checkout --` stay denied. A reviewer's poll-deny message names only forms a reviewer has. #620 stays open: how the classifier treats a rewritten call is platform behaviour, and this removes the collateral refusals around it. A read-only git's output run as code through a pipe, a stored variable or an unlisted launcher is a stated bound, not closed.

**Prices and pointers (#527).** `claude-mythos-5-2`, `claude-mythos-5-1` and `claude-mythos-5` are priced, so a Mythos session is no longer treated as unpriced. The volatile-facts table ends at a heading or comment, and docs and comments point at the owners of the AskUserQuestion and Bash limits instead of restating them. #527's unprobed items stay open.

## 0.41.2 — 2026-12-13

- fix: measure the advisor's cost in driven runs and show it live

A driven run with an advisor now reports what the consultations cost, and shows the total while the run is still going.

**Advisor cost in driven runs (#578, #615).** The driver reported `$0.00` while counting the consultations, because the stream it read carries no token usage for the advisor. The cost now comes from the session transcripts, subagents and workflow agents included. A cost that cannot be measured reads `cost unknown` or `at least $X`, never `$0.00`, and run records written by earlier versions with consultations and a zero cost read as unmeasured. The drive band's header and `drive-execution.mjs --status` show the run's advisor total while sessions are running. The figures are proven against a recorded capture; they were not watched on a new real driven run. If Claude Code's project folder cannot be read, the live total reads `$0` until the session ends.

## 0.41.1 — 2026-12-13

- fix: assess a repository in /devcycle:review, remove Codex support and put CI behind one gate

devcycle's review can now assess a repository as a whole, Codex support is gone, and CI reports through one gate.

**Repository assessment (#595).** `/devcycle:review mode:assess` judges every part of a repository twice: whether it has earned its place (keep, watch, simplify, remove or consolidate), and how well it works against the criteria you confirm. The verdicts follow the repository's own tree, from the whole repository down to the smallest part that can be removed on its own, and go deeper only where a child could differ. Before reading branches the first pass could not open, the run asks, because each further round costs more. It can also inventory concepts with their owner and copies, re-check earlier audits and group findings into one-cycle tickets. The rules are in `references/assessment.md`; branch review and planning load nothing new. No assessment has been run yet, so #595 stays open until it is proven on a real repository.

**Codex support removed (#594).** The cross-model review and the `crossModelReview` setting no longer exist. A value still stored in `settings.json` is ignored, older state files and run records keep loading, and `/devcycle:doctor <file>` flags leftover mentions of the key. There is nothing to migrate.

**One CI gate (#576).** `CI passed` now reports on every pull request and push. Windows tests run on four shards, the slow driver tests run only weekly and on release runs, and a tree that already passed on Windows is not run there again. A merged prep pull request opens the release pull request by itself, and the back-merge goes through a pull request. A driver that finished before `--detach` checked on it is now reported correctly. The CI standard and the decision for each Windows driver test are recorded in `docs/decisions/`.

## 0.41.0 — 2026-12-11

- feat: Windows support outside the driver, a test-hygiene sweep and an always-on cost report

devcycle now runs on Windows outside the unattended driver, `/devcycle:maintain` can find weak tests in any repo, and every pull request reports what it adds to the plugin's always-on token cost.

**Windows outside the driver (#565, #570, #419, #562).** Every OS difference is now owned once, by `workflows/lib/platform.js`: process listing, process-tree signalling through Git for Windows' MSYS tools, command resolution and the Windows code that four modules each held. Scripts, hooks and workflows that spawned processes or built paths by hand go through it. The whole unit suite runs in the Windows CI job, and each remaining POSIX-only test skips with a reason that names the behaviour or the tracking issue. Git for Windows is a prerequisite, and a missing MSYS tool is reported by name. A tree kill never signals a pid whose start time it cannot confirm, and an unreadable listing reads as unknown, never as success. When `claude` resolves to an npm `.cmd` or `.bat` shim, its prompt now goes to the child on stdin: cmd.exe cut a multi-line prompt at its first newline and refused one over 8191 characters, so sweeps and review panels got a one-line prompt or none, with no error naming the cause. Known residue is recorded in `docs/known-issues.md`: a Windows SIGKILL stop can leave native grandchildren running, and the review panel's optional cross-model lens still passes its prompt to `codex` as an argument (#571).

**Test-hygiene sweep for `/devcycle:maintain` (#484, #572).** The maintain pass gains a `test-hygiene` sweep over thirteen test frameworks. It reports disabled and hollow tests, and, from the dead-code pass's candidates, obsolete and legacy tests. A test's subject is never called obsolete or deprecated while anything but tests still uses it. Redundant and restated-constant tests are reported too. An optional mutation mode runs StrykerJS or mutmut in a scratch copy only, under a third consent answer that a normal run never selects, and reports `mutation-blind-test` candidates. `scripts/generated-paths.mjs` becomes the single owner of test-path classification.

**devcycle's own test cleanup (#480, #573).** Running the sweep on devcycle itself deleted 124 tests that other tests already pin, dropped the dead `grouped-fork` entry from the plan-resume checker strategies, and corrected the planning spend in the planning-waves page to $38.21. The one pin lost is the short timeout of the merged-PR lookup used when a session resumes; it is accepted residue.

**Always-on token cost on every pull request (#463, #566).** `scripts/always-on-cost.mjs` measures the plugin's always-on token cost from `claude plugin details`, with an empty `CLAUDE_CONFIG_DIR` so a laptop and CI count alike, and the plugin-load job compares the pull request's head with its base. The figures go to the job summary and one warning appears when the head is higher. It never fails a build and no figure is stored: #463 asked for a failing check against a stored budget, and the maintainer chose a warning against the base instead. The Claude Code floor-raise and `--strict` bump policy is now written in `CONTRIBUTING.md`. The baseline is about 991 tokens offline.

## 0.40.1 — 2026-12-09

- fix(drive): keep the watching session's cache warm and show advisor use and usage credits

An unattended run now keeps the watching session's prompt cache warm, shows what its advisor did, and no longer waits out a usage limit it can continue through.

**Keep-alive for the watching session (#549, #561).** The session that starts an unattended run waits on `drive-execution.mjs --wait` and takes no turn, so on the 1-hour prompt-cache lifetime the cache expired and the turn that handled the run's end re-read the whole context uncached. `--wait` now returns early with `{"keepalive":true,…}` about 3 minutes before the cache would expire, and the session relays one line and re-arms it. The lifetime is read from the session's own latest cache write, not configured. The run's end always wins over a keep-alive, a read error never fails the wait, and it stays off under a 5-minute lifetime, without a session transcript, and while the driver waits out a usage limit. There is no new knob. The keep-alive firing against a live cache is unverified; no hours-long run has exercised it. A driver started before this update does not write the `waitKind` field, so its usage-limit wait is not suppressed.

**Advisor use and cap (#557, #558, #559).** Each advisor consultation in a driven session is now a `drive.log` line, and the session-end line, `--status` and the run record say how many consultations the session made and, where attributable, what they cost. The start-path advisor question gains **Allow up to N**: a run-wide cap. Once it is reached, later sessions start without `--advisor` and the run stops between sessions to ask whether to extend. The cap is checked between sessions, never mid-session, because the advisor runs server-side inside the same API request. #558 stays open for its remaining part.

**Usage credits (#520, #559).** A rejected usage limit no longer makes the driver wait when the session carried on to a result or the account is using credits, and the log says so. A limit without credits waits as before, and the log names why. Only the `overageStatus` signal is read, not `rateLimitType: overage`. The stream shapes come from documentation; no paid run has confirmed them.

## 0.40.0 — 2026-12-09

- feat(routing): climb to a stronger model only after a verified failure

devcycle now routes a task to a stronger model only after a verified failure, researches prior art in brainstorm, and holds a gate red that comes from the environment instead of rejecting good work.

**Escalation after a verified failure (#533, #521, #537).** Implementers no longer get a stronger model because a task lists many files or declares a dependency. They start on the fast tier and climb only after a verified failure: one effort level up, then the session tier, then your decision. Task reviewers start on the fast tier and follow their implementer's class. A rule may route a task before dispatch only if it passes a reliability bar frozen before any rule was fitted; the shipped rule set is empty, because the audit in `docs/audits/2026-12-04-model-routing-signals.md` found no evidence for the old signals. A driven run may consult an advisor after one question at the start. Changing the unattended run's model ceiling now clears the earlier advisor and escalation answers.

**Brainstorm researches prior art (#526, #550, #551, #552).** After brainstorm's own questions settle what you want, it writes at least two candidate approaches of its own, one of which departs from the obvious, and logs them. It then dispatches one `devcycle:researcher`, without asking, whose brief never contains those approaches. The researcher surveys how others solved the problem, labels each source (`docs`, `paper`, `repository`, `forum`, `blog`), quotes each claim and recommends nothing. Brainstorm revisits each approach, its own and found, with a reason, and the spec's Approaches table shows each one's origin and what research changed. The run record gains one `research-verdict` event (`dispatched`, `skipped` or `stopped`). No paid run has yet exercised this end to end, so the first brainstorm that researches is its first live test.

**Environmental gate reds are held, not rejected (#524, #543, #555).** A red green-gate is rerun once with a timeout. A red the parent commit shares is now a hold: the task keeps its accept and decision, and the ledger gets a `gate` line `held (environmental: red on base, …)` instead of a rejection. You answer a hold one of three ways: fix the environment, narrow the gate to the tests the decision names with `--narrow-test-cmd`, or turn the hold into an ordinary rejection with `--book-held`. Booking a hold is refused once the task has committed, and a held capture keeps its parent run. `wave-setup` and the driver read the gate event, and the `, environmental: red on base` suffix on a rejection and its `environmental red` band label are gone. Free-disk and load checks before the proof, and a gate run on the untouched base at pre-flight, were left out of this change on purpose.

## 0.39.0 — 2026-12-05

- feat(depth): reset sessions and subagents only once staying has cost more than a reset

devcycle now ends a session or subagent when carrying its context has cost more than starting fresh would, instead of at a fixed share of the window.

**Cost-based reset (#531, #487, #535).** A session or subagent keeps going until the extra cache-read cost it has carried, past the depth a fresh replacement would start at, reaches the cost of a reset, and never past 35% of its context window. One owner, `scripts/reset-rule.mjs`, answers for the depth probe, the hooks module's subagent limiter, the task scripts and wave setup. Reset cost and restart depth are measured per repository and stage from run records, with labelled fallback figures until five rows exist. When a price, window or reset cost is unknown, the previous 15% and 20% bands apply and the answer says so. Handoffs that clear to save context follow the rule; clears for bias control or a fresh session stay fixed, and the stage tool-call counters now only mean "delegate the rest".

**Subagent resets.** A subagent that resets writes a continuation file and is re-dispatched with it, outside the retry caps and at most twice per task per round. Under `subagentBudget: enforce`, reads are refused at 35% of the window, or at 20% on the fallback. Every session records which rule ended it, and `doctor` reports review rejects by implementer depth and session end rules.

**What this does not show.** The research behind the rule is in `docs/audits/2026-12-03-context-reset-research.md`. No paid replay benchmark has yet tested whether quality holds at the greater depths.

**Claude Code 2.1.336 (#535, #534).** Its strict plugin validation rejects a plugin with files in `bin/`, so `bin/devcycle-root` is gone and plugin scripts are named by their own root. CI now tests against 2.1.336.

## 0.38.0 — 2026-12-03

- feat(platform): stamp volatile Claude Code facts and judge subagent depth against its own window

Subagent depth is now judged against each subagent's own context window, and the Claude Code facts devcycle relies on are recorded with a source and a verification date.

**Subagent depth against its own window (#487, #529).** The dispatch sensor no longer applies fixed 150k and 200k token limits. It classes a subagent's depth as a share of that subagent's context window: the one Claude Code reports, else the pricing table's, else `unknown`. This is the same resolution the limiter uses. `agent-depth` and `agent-trace` rows record the window and where it came from, doctor counts unknown-window rows apart, and its text says that its depth bins are absolute token counts. A test holds every prose restatement of the bands to the constants. `drive-execution.mjs --wait` now installs its signal handlers before it registers the watcher. Rows recorded before this release were classed against the fixed limits.

**Context-depth audit (#487, #528).** `docs/audits/2026-12-02-context-depth-bands.md` measured the 15% over-budget and 20% hard-stop bands against local run data under rules frozen beforehand. No higher band met those rules, so the bands stay. This does not show that 15/20 is right.

**Volatile Claude Code facts (#461, #525).** Tool limits, model aliases, environment behaviour, substitution rules, prices and transcript fields each have one owner carrying a fallback, a source and a verified-at stamp, and `validate.mjs` fails when an owner lacks its stamp. One behaviour changes: an unset plugin option renders as the manifest's default on current Claude Code, so `resolve-knobs` now counts an option as chosen only when it differs from the fallback or the user settings file stores that value. This fixes a first-run configuration offer that was skipped.

**Platform sources and assumption register (#459, #460, #522, #523).** `references/platform-sources.md` owns the live sources for those facts, and `scripts/platform-sources.mjs` reports stale stamps and fetches allow-listed first-party pages, falling back offline. `docs/platform-assumptions/` records, for each load-bearing mechanism, the platform assumption behind it and when to re-test it.

## 0.37.0 — 2026-11-29

- feat(drive): approved escalations above the session's model and a release runbook

An unattended run can now be told once which tasks may run on a stronger model than the session's own, and the repo gains a maintainer release runbook that stops a release from losing a fixed issue.

**Approved escalations in unattended runs (#516, #518).** Every dispatch in an unattended run used to be capped at the model of the session that opted in, so running on Sonnet while letting a few large tasks use Opus meant switching the whole session or hand-editing `model=` on the `drive:` row. Execution start now predicts which of the plan's tasks would escalate above the session's model and asks one question naming each task, the model it would get and the routing predicate that fired; you approve all, some or none. The answer is recorded as an `escalate=` token on the `drive:` row and a ledger `user-decision` line, so the driver, every driven session and every later `/devcycle:continue` honour it without asking again. `model=` stays the session's own model from `depth-probe.mjs --json`, an approved task's implementer and reviewer escalate only when their own signals escalate them, every other dispatch stays capped with the clamp logged, and a token naming a family that does not rank above the session's grants nothing. The progress band, the driver log and the run's end name approved and capped escalations. The exemption is applied in `scripts/model-policy.mjs` where the ceiling already is, and `references/drive.md`, `references/model-routing.md` and the unattended playbook are updated together.

**Release runbook and scope report (#517).** A repo-local `release` skill (`.claude/skills/release/SKILL.md`) gives the maintainer the dev-to-main release flow in order, plus the issue and roadmap bookkeeping to do after a merge. `scripts/release-scope.mjs` is a read-only report of the PRs a release carries and the issues each closes or refs; with `--version` and `--release-pr` it exits 1 when a closing keyword is missing from the release PR's body. It reads the fetched `origin/dev`, so the answer does not depend on the checkout it runs from. `scripts/release-closing-refs.mjs` now finds each PR through the pull request GitHub associates with each commit, with the subject's trailing `(#n)` only as a fallback, which fixes the release PR that left a fixed issue out of its `Closes` list. The skill is tracked past the gitignore and held to a `validate.mjs` check and a line ceiling.

## 0.36.0 — 2026-11-29

- feat(maintain): add complexity and duplication hygiene sweeps and triage report recall

`/devcycle:maintain` gains three hygiene sweeps and a multi-sweep spine, and `triage-issues` now remembers its own reports.

**Multi-sweep hygiene spine (#478, #510).** The hygiene pass loops over every sweep `references/hygiene-sweeps.json` registers instead of hard-wiring dead code, so a new sweep is a registry entry plus a scanner or tool rather than a second spine. `scripts/hygiene-sweep.mjs` `run` covers every registered sweep in one pass, tags each candidate, row and cluster with its sweep, and writes one section, one set of `sweep-count` rows, one ratchet and one blame budget per sweep. The dead-code sweep behaves as before.

**Complexity sweep (#481, #511).** A measured `complexity` sweep reports cyclomatic complexity, nesting, parameter count and function and file length through lizard (and radon where it applies), compared against the repo's own linter thresholds, else the stack linter's documented default. Hotspots rank by complexity times churn; oversize generated files are read by header, and a stack with no complexity tool is reported as `not measured`. `scripts/generated-paths.mjs` now owns the generated, vendored and fixture path rule.

**Duplication sweep (#478, #513).** A single-source-of-truth sweep finds same-body function clones, repeated constants and repeated env-var reads with deterministic scanners, with `jscpd` registered as an optional adapter. A semantic signature index lets one judgment dispatch decide which clusters are real, every hygiene sweep is now judged in a single dispatch (ceiling 9 to 10, recorded in `docs/decisions/README.md`), and a language no scanner read is reported as unscanned, never clean.

**Triage recall (#509, #514).** `triage-issues` finds the last saved report from any checkout of the repo, adds a `show` verb that prints a cluster or its kickoff text, writes a version 2 data block, carries each issue's rank and each cluster's id across reruns so a delta compares like with like, scans the comparison base for fixes that already landed, and says in the report header when the checkout is behind `origin`. `issue-intake` carries each issue's `updatedAt` through. Version 1 reports still read.

## 0.35.1 — 2026-11-27

- fix: repair the Canary report, blast-radius gate reach and fast-tier planning prices

The daily Canary no longer fails when the bump-PR listing grows: it lists open PRs by number and branch only, then reads each Canary or Dependabot PR on its own, instead of one query that asked for every PR's comments and commits and exceeded GitHub's GraphQL node limit (run 46036526078).

The blast-radius gate now reaches the files a task's own gate reads or ratchets, so a task whose gate checks a file outside its Files block is no longer missed (#505).

Planning's projected cost now prices each fast-tier drafter and edge checker on the model the model policy runs it on, which is Sonnet 5.5 under an Opus or Sonnet session rather than Haiku 5.5. Projections of grouped and delegated planning rise (the benchmark's large delegated cut from $13.54 to $20.21), while inline and checkpointed projections do not move. `plan-strategy.mjs --sessionModel` now sets the fast-tier price too, so a Haiku session prices its fast dispatches at Haiku. The estimate stays uncalibrated (#504).

## 0.35.0 — 2026-11-26

- feat(models): one model-selection policy, drive band tiers, resume checkout gates and self-maintaining CI pins (#456, #429, #495)

One policy now chooses the model for every devcycle role, the drive band shows what each tier of a run is actually using, `/devcycle:continue` refuses to resume a cycle that belongs to another checkout, and CI's Claude Code versions maintain themselves.

**Model-selection policy (#456 slice 2, #494, #500).** `references/model-policy.json` and `scripts/model-policy.mjs` own the role table: which model the driver coordinator, session, implementer, task-reviewer, branch-review, walkthrough and planning drafters run on, the limits that escalate a tier, and the audit string every resolution records. A driven run's coordinator now runs the fast tier, and the model a cycle was opted in on becomes its ceiling rather than what the coordinator runs. `scripts/task-dispatch.mjs` and `scripts/drive-execution.mjs` make the dispatch decisions and the playbooks dispatch on what they print instead of applying the predicates by hand; planning reads its tiers from the same policy. `references/model-routing.md` keeps the knob arithmetic and renders the role table, which `scripts/validate.mjs` check 32 holds to the JSON. The audit that motivated it is kept at `docs/audits/2026-11-26-unattended-execution.md`.

**Drive band tiers (#456 slice 1, #498).** `.devcycle/drive-progress.json` moves to schema v2 and carries the driver session, the live driven session and each running dispatch with its role, model, effort, context and routing label, read from each tier's own transcript so the band shows the model that ran, not the one requested. The band draws them in cc-statusline's row shape and still draws a v1 file as before.

**Re-dispatch measurement (#407, #456).** A re-dispatch goes through `task-dispatch.mjs --reattempt` so each attempt has its own routing decision, intake routes the task reviewer, the run record's `drive` row names effort and estimated cost, and doctor splits re-dispatch by cause.

**Resume checkout gates (#429, #496).** `/devcycle:continue` now stops and asks when a cycle's branch already landed or the cycle belongs to another checkout, offering to close it, resume anyway, move it into the worktree that holds its branch (`scripts/move-cycle.mjs`), resume in its own checkout or leave it. State-file discovery labels other checkouts and stale ledgers.

**CI Claude Code versions (#495, #497).** `.github/claude-code/package.json` owns the floor and the current version CI tests against, read through `scripts/claude-code-versions.mjs`; Dependabot bumps the current pin weekly and opens its PRs into `dev`, and the daily Canary opens or updates a bump PR in place of its rolling issue.

**Known issues.** #494 stays open: the policy is shared, but planning does not yet run unattended under a driver. #456 stays open: the follow-up issues the audit drafted are not filed. #429 stays open: a state file with already-answered open questions is not yet surfaced on resume.

## 0.34.0 — 2026-11-22

- feat(maintain): verified hygiene sweep, write-issue and triage-issues skills, and shared issue folding (#478, #485, #489)

`/devcycle:maintain` now runs a verified code-hygiene sweep, the quality catalog holds code to a clearer standard, and two new standalone skills draft issues and triage a backlog. The sweep ships its dead-code part first; the rest of #478 stays open.

**Hygiene sweep (#478, sections A and B).** A registry (`references/hygiene-sweeps.json`) and an audit-only contract (`references/hygiene-sweeps.md`) define each sweep kind, and `scripts/hygiene-sweep.mjs` runs them with typed outcomes, so a check that was vacuous or failed can no longer read as a completed sweep. The dead-code sweep reads recorded `knip` and `tsc` output through adapters and adds CSS, Angular and static-asset scanners, tested against a fixture repository of decoys with a mutation check. `/devcycle:maintain` runs the sweep as part of its pass, a `finalize` step settles the outcome, resolution flags are tied to the confirmed run, and sweep-kind findings are kept when a pass finalized no sweep. The run record gains `sweep-count` and `sweep-consent` kinds.

**Quality criteria (#485).** `references/quality-criteria.md` splits the bundled "dead, unreachable, bloated, or undocumented code" bullet into separate criteria, sharpens duplication into duplicated logic, and adds a single-source-of-truth rule and a documentation standard, each naming its measuring source. Sweep-only method stays out of the catalog, which every planning run loads.

**Issue skills and shared issue folding (#488, #489, #490).** `skills/write-issue` drafts a verified, privacy-screened issue and files it only on your confirmation, and `skills/triage-issues` fetches the whole open backlog, ranks and clusters it into one-PR groups and reports a delta against the last run. `scripts/validate.mjs` allows `skills/<id>/SKILL.md` again as a thin pointer at one playbook. The pipeline both use now lives in `references/issue-folding.md`, and `scripts/issue-intake.mjs` checks the number of issues it fetched against GitHub's own count, so a silent truncation stops the run instead of ranking a partial backlog. Findings rank by Impact, then Severity, then Priority. The redaction screen gains `--source-repo`, which screens a draft for another repository against the private source repository's own identity terms. Doctor's issue drafts now carry write-issue's context section, so an agent that picks one up cold learns why it matters and how to prove it fixed.

**Records.** `docs/decisions/README.md` records the planning-overhaul closeout, keeping #443 and #442 open.

**Known issues.** #478 stays open: sections beyond the dead-code sweep are not built yet. #485 is advanced by this release; close it by hand if its remaining checklist is met.

## 0.33.0 — 2026-11-22

- feat(planning): observable, tier-routed and cost-gated planning, plus resume recovery after an uncontrolled stop (#442, #454)

Planning is now observable, routed by tier, cheaper to draft and gated on a projected cost, and a session cut short by a usage limit can be recovered instead of reconstructed by hand. The planning overhaul's benchmark gate (#442) is not met, so treat its cost figures as projections, not promises.

**Planning cost and routing (#449, #444, #445, #446, #448).** The dispatch sensor writes one priced `agent-cost` row per planning subagent stop with its role and model, `plan-stats` rows record spec and plan size, and the doctor gains a per-run "Planning breakdown" against the P1–P12 rubric. Planning dispatches are routed by tier, drafters use the new `devcycle:plan-drafter` agent and a shared context pack instead of re-reading the repo, and plans pin contracts (interfaces, failing tests, gate commands) rather than full implementation code. Drafters write one file per task, `plan-assemble.mjs` merges them, and `plan-check` gains per-draft, `proportion` and `crossTask` legs with a fast-tier edge checker and one repair round.

**Planning strategy and cost gate (#443, #447, #450).** The new `planningStrategy` knob chooses `status-quo`, `inline`, `grouped` or `checkpointed` planning, and `auto` picks one with the decision table in `plan-strategy.mjs` once the task cut exists. Grouped drafting is capped (three tasks per group, at most four concurrent drafters) and an interface lock checks consumers against producers verbatim. At the task-cut checkpoint the stage projects the cost of the rest of planning and asks against the advisory `planningBudgetUSD` knob; checkpointed inline planning can clear and resume from the stage log. The `plan-bench` harness replays a fixed corpus per strategy, and the fork arm (`grouped-fork`) is dropped because it never planned cheaper.

**Resume after an uncontrolled stop (#454).** `/devcycle:continue` now detects a stage that ended on a usage limit, inventories what each stage finished and what is unfinished, and offers recovery with a re-verify or redo step per item, reading transcripts only as a scoped fallback.

**Known issues.** The paid benchmark ran only partly (a DNS outage ended most replays), so the P1/P2/P3/P8 ship gate is not met: P8 fails on both large arms and five arm and size replays are unmeasured. The cost projection missed by +428.7% and −64.6% on the two large replays, so `planningBudgetUSD` is never enforced and `CALIBRATION` stays empty. The thresholds are the initial values. Two low findings from the last branch review were not recorded.

## 0.32.2 — 2026-11-18

- fix(review): dispatch one fresh-context reviewer per lens at single review depth

## 0.32.1 — 2026-11-13

- fix(drive): hold a driven coordinator's turn open, stop two finish-stage corrections and let the on-device driver pick its browser (#404, #431, #432, #430, #433, #421)

A driven cycle no longer loses a dispatch while an implementer waits on a background job, the finish stage stops asking for two corrections it needed nearly every cycle, and the on-device driver now picks the right browser itself.

**Driven coordinator (#404, #431, #432).** A driven coordinator now holds its turn open while dispatches run: the Stop hook tells it to wait with `--wait 590000` under the Bash tool's 600000 ms timeout, and the headless ceiling is lifted, so an implementer that ends its turn on a background capture no longer drops the dispatch. The dispatch guard refuses a driver-owned wave only at the execution stage, so an unattended request made at the start question is honoured mid-cycle. The one-Bash-call rule and the platform notes on the classifier blocking the detached driver, on-device driver JavaScript and hook-rewritten Bash are documented, and the four polling scripts share one synchronous sleep helper (`scripts/sleep.mjs`).

**Finish stage (#430, #433).** `redaction-check.mjs --own-repo` exempts the terms recorded as the checkout's own `owner/name`, so the `.devcycle` privacy screen no longer fails on this repo's own name when a draft is PR-bound; the finish playbook passes it. The finish stage removes this cycle's ephemeral `.devcycle` files without asking once the archive copy succeeded, and asks once, only about prior cycles' leftovers.

**On-device driver (#421).** `agents/on-device-driver.md` carries `list_connected_browsers`, `select_browser` and `switch_browser`. On a failed first navigation, or when several browsers are connected, the driver selects the single `onThisComputer: true` entry; when it cannot, it returns `blocked` and the coordinator asks you once. The main-thread browser guard keeps those tools the driver's alone.

**Known issues.** The decisions entry for #421 says the driver returns the list when the in-use browser is already on this computer, but the driver reports a plain `blocked` there. A dispatch that names a `deviceId` is obeyed even when it is not the one you chose, and deleting the dispatch-named-`deviceId` clause leaves every new test green. With four or more connected browsers there is no overflow rule for the ask, and your browser choice is not written to the stage log.

## 0.32.0 — 2026-11-11

- feat(planning): delegate large plans, allow interface-pinned tasks and scan blast radius (#329, #331, #335)

A large plan no longer has to pass through the planning session's own window, a task can describe its implementation in prose while its interfaces stay pinned, and posting a review to a pull request no longer clobbers the review you already have open.

**Delegated planning (#329).** A large plan can be written by delegated subagents and merged by a body-free splice with a placeholder and back-reference scan, so the planning session's context no longer carries every task body. `references/delegated-planning.md` owns the mechanism, and `playbooks/planning-waves.md` and `references/delegation.md` point to it.

**Interface-pinned tasks and the blast-radius scan (#331, #335).** A red-green task may declare `**Detail:** interface-pinned — <reason>` and describe its implementation in prose, as long as its interfaces, failing test code and gate commands stay pinned; `brief-completeness-check.mjs` checks the declaration and that some code is still pinned. `blast-radius-check.mjs --scan` is a new advisory mode that derives a task's Files block from repo referencers and says which extensions and directories it did not search, and findings now name the task that owns the file.

**PR posting (#305, #306, #307).** `pr-review-post.mjs` parks your pending review, posts, then restores it and verifies the restore, calling a truncated re-read unverified rather than lost and refusing to park a review that records no commit. A reply is skipped as already posted only when its id and normalized body both match, so a second, different reply on one thread is no longer dropped. `redaction-check --repo` lets a draft carry the destination repo's own name once you record it; machine-identity classes are never exempted.

**Pricing and tests (#410).** `scripts/pricing.mjs` prices `claude-fable-5-2` and corrects the Sonnet 5.5 cache-read rate from $0.20 to $0.10 per MTok. The `agent-cli` SIGTERM and `drive-execution` watchdog tests no longer race fixed kill budgets.

**Known issues.** The PR-posting restore check does not compare the pending review's summary body, and the redaction allowance store is written non-atomically (a truncated store blocks every `--repo` screen, failing closed).

## 0.31.0 — 2026-11-08

- feat(review-depth): make reviewDepth binding and gate the auto panel on risk and consent (#422)

`reviewDepth: single` now binds: the review panel refuses to start without a decision record that allows it, so a prose rule can no longer be skipped. `reviewDepth: auto`, the default, is now risk-based at every profile, with no size threshold and no special case for `profile=thorough`: it stays `single` unless the change matches a built-in risk signal (authentication and security code, hooks and guards, CI and release definitions, schema and migration files, secrets and credential material, dependency changes, process execution and destructive shell, weakened tests), and then it asks one question naming the signals, with a cost estimate, before any panel runs. A failed scan ends at `single` with the reason shown. A repo tunes the signals with `.claude/devcycle-risk.json`, adding its own and quieting built-in ones with a stated reason, and `/devcycle:doctor` lists every run where a panel ran that the knob did not allow. Measured over each repo's last 60 squash-merged branches with the built-in signals alone, `auto` asks on 26.7% of devcycle's branches (16 of 60), 20.0% of `private-1`'s (12 of 60) and 28.3% of `private-2`'s (17 of 60).

## 0.30.1 — 2026-11-06

- fix(continue): hand an opted-in unattended cycle to the driver before walking waves (#412)

`/devcycle:continue` now hands an opted-in unattended cycle to its driver instead of walking the waves itself.

**Drive step before the wave walk (#412).** When `wave-setup.mjs` answers `drive.action: start` (or `ask`, `gate`, `attach`) under `executionMode=unattended`, it returns `action: "drive"` with no wave, task or entry-line fields, so a manual walk has nothing to start from. `scripts/task-dispatch.mjs` also refuses to dispatch the waves of a state file a live driver owns unless the caller holds that driver's token, and `scripts/drive-lock.mjs` now owns the "lock names this state" and "holds the token" checks that `drive-result.mjs` and `drive-execution.mjs` each carried a copy of.

## 0.30.0 — 2026-11-06

- feat(plan-check): check briefs for unresolved citations and unrun pinned code, and hold an implementer that stops before its report

Plans and their briefs are now checked before anything is dispatched, and an implementer that stops before reporting is held instead of silently re-dispatched.

**Claim markers in every brief (#333).** The `(verified: <cmd>)` / `(assumption)` / `(unrun: <reason>)` grammar is now part of the fixed text of every dispatched brief and of `agents/implementer.md`, so implementer reports stop carrying unmarked `path:line` references and counts.

**`briefFacts` plan-check leg (#334, #314).** A plan fails when a task brief cites a path or `path:line` that does not exist in the working tree and that no task creates, or pins a fenced code block with no `(verified: <cmd>)` or `(unrun: <reason>)` marker on the nearest line above it. The Files-block reader skips annotations, globs, machine paths and directories, and cites root-level Delete and Rename entries. The fenced-block walker and the marker patterns are now shared by `task-files`, `authored-claims-check` and `citation-grammar`.

**Stub and guard legs (#321, #276).** Plan-check fails a red-green task that creates a source module with no stub for its test to import, and notes git commands the dispatch guard would deny an implementer.

**Held implementer stop (#404, #407).** A `SubagentStop` from an implementer that has not written its report is held, with the running capture it should wait on named in the reason; `capture-evidence` gains an in-flight marker and a bounded `--await`, and re-dispatch cost is attributed to the redispatched task in `doctor`.

**Review rounds and CI (#402, #403).** A review round stays open for a user decision made before its verdict is recorded. A release now closes the issues its PRs name, and a PR into `dev` fails CI when its body names no issue.

## 0.29.0 — 2026-11-01

- feat: add /devcycle:stop, version the cycle format, canary the latest Claude Code and stop leaked background load (#395)

You can now stop a cycle at any stage and resume it exactly where it left off, a devcycle upgrade no longer breaks a cycle that is mid-flight, and a run can no longer silently leak background processes.

**`/devcycle:stop`.** The new command records a stop request, a stop-guard hook honours it, and `/devcycle:continue` resumes from the recorded row without redoing finished work. A stopped branch review or on-device walk keeps what already finished, and the review panel keeps per-lens results. A new stage log (`scripts/stage-log.mjs`) journals intra-stage progress, and a process registry tracks running subagents, scripts, shells and monitors so a stop can end them. Stopped dispatches are stamped so the health check and watchdog do not read them as failures.

**Upgrade safety.** `scripts/cycle-format.mjs` versions the format of `.devcycle/state.md` and the ledger. A cycle written by an older plugin is migrated on resume; one written by a newer plugin is reported before anything else is trusted. A migration never runs beside a driver that may be running, an unreadable driver version stops the resume instead of guessing, and a driven session stops with a clear reason when the plugin updated under it. A renamed knob keeps its stored value, and `validate.mjs` holds the format to a recorded contract. A new daily canary workflow loads the plugin and runs the golden path against the latest Claude Code release, and re-runs a failed install before calling it a Claude Code break.

**Orphaned background load (#395).** `references/evidence.md` now gives verification one bounded form for background work that was measured under zsh, bash, dash and sh. The destructive-command hook denies a live `$(jobs -p)` kill, which kills nothing under zsh. `scripts/leftover-processes.mjs` finds leftover process groups; the finish stage reports them and a new PostToolUse hook reports them to the coordinator mid-cycle, once per run.

**Known issues.** Stopping a cycle whose driver already ended on its own still lists that driver's dead subagents as running and answers `resume: hold`.

## 0.28.3 — 2026-10-30

- fix: stop the task checkers bouncing valid work, route on-device FAILED items and fix four learn-tooling bugs (#384, #383, #381, #382, #390, #391, #275, #245, #246, #294, #277)

A driven run no longer waits on a question it has no one to ask, and the task checkers stop rejecting work that was valid.

**Unattended start and on-device routing (#384, #383, #381).** `executionMode=unattended` now starts the driver on its own, with no in-session question. A FAILED on-device item routes through a decision (a fix round or a waiver) before the cycle can finish: the finish guard fails closed on unparsed FAILED lines, keys on the verdict position, reads CRLF reports and scopes ledger decisions to the cycle. A delegated walkthrough counts as auto-ok for the on-device stage, and an unverified re-walk has a defined verdict.

**Checkers that bounced valid work (#382, #390, #391, #275).** `evidence-completeness-check` counts Karma runner summaries (colored, uncolored, dotted, focused, failed) and accepts a declared narrowed before/after pair. `task-verdict` reads `## Verdict:` headings and list markers, and an unparseable or missing findings file is logged as "no verdict" rather than a crash. `task-intake`, `task-commit`, `task-dispatch` and the other task scripts name every missing flag at once and answer `--help`. `run-record append` prints usage per kind, explains `attributedBy` and resolves the schema path from the running plugin. `read-section` resolves the apostrophe-hyphen slug and lists the sections on a miss.

**Learn tooling (#245, #246, #294, #277).** `dream.mjs --render-report` writes the report to its own dated file and prints only the path. The contradictions table renders both side shapes instead of `[object Object]`. `--lesson` resolves concern ids from `--match` output, and the `reviewing-the-branch.md` hint no longer overpromises. `--check-recurrence` gains an `unobserved` verdict, so "no journal event yet" is no longer read as "pattern stopped", and a culprit retires only behind a green check, never on `held`. A stale-lock reclaim in `file-lock` no longer removes a live lock.

## 0.28.2 — 2026-10-28

- fix(dispatch): detect a dead dispatch and bound the waits on it (#385, #330, #380)

A driven or walked session no longer treats a subagent that has ended as one still working (#385). When an implementer's turn ended on a denied tool call without writing its report, the session read "no report yet" as "still implementing" and slept on a 1200 s wakeup, and the driver's idle limit never fired because the wakeup kept producing stream events.

Three layers now catch a dead dispatch. A `SubagentStop` sensor marks a dispatch ended the moment its agent stops. `scripts/dispatch-health.mjs` classifies each in-flight dispatch from its transcript, and the coordinator runs it instead of sleeping on in-flight work. The driver also runs a watchdog that judges liveness from subagent-transcript activity and acts only once nothing else is live. A dispatch that ended without its report is redispatched once, then raised as a `needs-user` stop naming the task. A dispatch is never recorded dead while its transcripts or its output can be seen.

Every dispatch now reports elapsed time, tool-use count, time since last activity and last tool, and the drive band shows each task's health, including a distinct "quiet" and "ended without report" state (#330). Long non-task dispatches can append milestone lines to a progress log. A PreToolUse guard denies an unbounded `until`/`while ... sleep` poll loop in a guarded devcycle subagent, including one spelled through a wrapper or a `shell -c` string, and the implementer brief says to run long captures with a Bash timeout or in the background. In a concurrent wave an implementer's before/after captures narrow to the task's own test command, so a sibling's red tests no longer fail them; the coordinator's isolated green gate remains the whole-gate proof at commit. executing-waves' safety valve now applies to walked sessions as well, so they stop at a checkpoint on `hard-stop` (#380).

## 0.28.1 — 2026-10-28

- fix(pricing): price claude-haiku-5-5 and count observed inherited-model dispatches (#363, #273, #379)

`claude-haiku-5-5` is now a priced model, so doctor stops reporting its sessions as unpriced and costs them at the Haiku 5.5 rate with its 1M context window (#363, closing the duplicate reports #343, #361 and #378). Only the up-to-100K price tier is carried; sessions with larger prompts are costed at that tier and the gap is recorded in `docs/known-issues.md`.

Doctor's issue filer now checks for an already-open issue before it files one, and comments on that issue instead of opening a duplicate. The inherited-model finding now counts what the hooks module actually observed: dispatches of the agents a model knob governs (`implementerModel`, `taskReviewerModel`, `branchReviewModel`, `walkthroughModel`) that were spawned with no model override. It prints `observed=<a>/<b>`, alongside the self-reported figure when a cohort has both, and flags windows where the two disagree. The denominator covers every governed subagent, so a cohort of mostly overridden dispatches no longer reads as mostly inherited (#300, #312, #327, #362, #379, #273). The routing reference now says that only knob-governed dispatches can inherit a model (#295).

## 0.28.0 — 2026-10-25

- feat(drive): cut driven-run cost with a lean surface, explicit effort and a drive band (#372, #373, #375, #374)

An unattended run now costs fewer model turns and tells you less often. The session that started the
run used to relay every task outcome to you, each relay a model turn; the new `driveWatch` knob
(`end`, the default, `wave` or `all`) sets how much it relays, and at `end` only the run's end comes
through (#372). Progress shows instead on a band above the prompt, drawn by the hooks module from
`.devcycle/drive-progress.json`: the wave strip, the current wave's task rows with a rejection count,
and a banner for waiting on a usage limit, stopped for you, ended, or a driver that has gone silent.
It redraws on its own with no model turn, narrows to fit the terminal and clears once a completed
run's handoff is emitted.

Driven sessions start on a lean surface: only devcycle and superpowers load, with no MCP servers,
unless the new `drivePlugins` knob names more (a comma-separated list, or `all`), and the plugin list
is read once per detached start (#373). Their effort is explicit too: it is resolved at the start,
recorded as `effort=` on the `drive:` row, and passed through `CLAUDE_CODE_EFFORT_LEVEL`, with
`default` leaving it to Claude Code. A `max` set only in a settings file is skipped rather than
inherited, and a start that cannot resolve an effort stops and says why (#375).

The per-task coordinator work moves into scripts, a slice of #374. `task-intake` composes the
reviewer brief, `task-dispatch` fills the implementer brief's lessons, and `task-verdict` now owns the
green-gate commit, with the review-loop helpers they share in `review-loop.mjs`; a failed in-process
commit is reported with its verdict. `doctor` counts cost, depth and turns per model request instead
of per transcript record, counts each run's planned tasks once, and reports turns per stage and main
turns per task during execution, so its figures no longer overstate a request that logged several
records.

## 0.27.0 — 2026-10-24

- feat(verify): run the driver first and skip on-device when nothing renders

The execution stage's green gate now proves each task's own commit. `task-commit.mjs` commits the
task, runs the gate command in a scratch worktree checked out at that commit, and takes the commit
back if it fails, so a sibling task's half-finished edit can no longer fail a clean task (#324), and
a pass always belongs to the commit that landed (#336). Ignored `node_modules`, `.venv`, `venv` and
`vendor` directories are linked into that worktree, workspace packages included. The gate capture
names the commit, tree and parent it proved, plus any known limit: an editable Python install or a
linked `vendor` (a Composer path repository) that can read your checkout, or submodules, which the
worktree does not populate. `--subset-cmd` and the `deferred` result are gone; three new outcomes
take their place: `busy` (another gate is running; call again), `unproven-commit` (a failed proof of
a commit the branch has already moved past, or one already recorded, left for you to decide) and
`proof-unrunnable` (the proof could not run at all, e.g. a full disk: the commit is undone unless
already recorded, the task is not blamed and you decide).

`run-record.mjs`, `bump-version.mjs`, `dream.mjs` and `plan-check.mjs` now refuse an unrecognised
flag, and a value flag given no value, with a non-zero exit that names the flag. Before, an unknown
flag was dropped and a valueless one took the next flag as its value or fell back to a default: on
the release path a misspelled `--dry-run` wrote `plugin.json` and `CHANGELOG.md` for real, and a
malformed `--date` now fails before `plugin.json` is rewritten instead of after. `dream.mjs`
also refuses a modifier its subcommand does not take (`--lessons audit --profile thorough`), and
`run-record.mjs` refuses a stray argument instead of writing the row anyway. An empty session id
still records, and `dream.mjs --match` still accepts an empty file list. `scripts/cli-flags.mjs`
gains a `"repeat"` arity and an opt-in `requireValues` option for these four; no other script
changes behaviour.

Branch review now decides whether on-device applies: when execution recorded no checklist and
nothing in the branch's diff renders (visual UI only; CLI output, docs, CI and tests do not), the
cycle goes straight to finish through one clear, and the run record shows on-device as skipped
(#368). The on-device stage launches the app itself from the checklist's new `Launch:` and
`Ready:` lines and stops it again at the end, runs the browser driver first, and tags every item
`structural`, `agent-observable` or `needs-eyes`: structural reads that hold are ticked `(auto)`,
what the driver could only observe and every failure it saw come back as one batch of proposed
verdicts for one answer, and only `needs-eyes` items are asked one by one (#367, #323 for web
apps). Checklists also carry `Feasibility:` notes, give each axis of a verification matrix its own
item, and record each verdict as `passed`, `FAILED`, `waived` or `unverified` (#338). `auto` on
`onDeviceGate` and `reviewDepth` now means "pick for me": `onDeviceGate: auto` is that agent-first
walk at every profile, so `lean` no longer implies `auto-ok`, and `reviewDepth: auto` measures the
branch diff with the new `scripts/review-depth.mjs`, keeping `single` at `lean` and `panel` at
`thorough` and picking `panel` for a large diff at `standard`; the new value `reviewDepth: profile`
keeps the profile's row, and the review report gains a `Depth:` line. A cycle already in flight
asks its knob-change question once after the upgrade. `references/model-routing.md`'s
auditability list now names `model session (auto)` too (#296).

A plan task's `**Files:**` block now yields real repo paths. `scripts/task-files.mjs`, the one owner
of which files a task declares, expands brace lists (`src/lib/{a,b}.ts`), so `task-commit.mjs` no
longer reports `nothing-to-commit` for an accepted task and an unattended run no longer ends in a
false `needs-user` stop (#354). It strips line anchors (`scripts/doctor.mjs:565`) and no longer takes
prose that merely contains a `/` (`Keep/Drop`, `9a/9b`) for a file, which stops
`blast-radius-check.mjs` reporting referencers of a basename that is not a path.
`playbooks/planning-waves.md` states the path grammar for plan authors (one fragment of #285).

## 0.26.0 — 2026-10-16

- feat(cycle): review a spec's repo claims against live code before approval (#304)
- fix(drive): confirm unattended starts in the session and gate handoffs on readiness (#357, #355)

The brainstorm stage now has an independent check before it asks you to approve a spec: after the
spec is written and the claims lint passes, the new read-only `spec-reviewer` agent verifies every
statement the spec makes about the repository (paths, symbols, flags, counts, current behavior)
against the working tree, and its findings are fixed or surfaced first. It does not replace the
lint; the two catch different things (#304).

An unattended run now starts only on your answer in the session: the `executionMode` setting's
`unattended` value puts **Start unattended** first instead of skipping the question, so auto mode's
classifier sees your consent and no longer denies the start (#357). When a permission check denies
it anyway, the session prints a `!` line you can type to start it as your own command. Every
handoff now records when it is safe to `/clear`; `/devcycle:continue` warns before resuming a stage
whose previous session never reached its handoff, and no message names the clear while dispatched
work is still running (#355). The new `handoffNotification` setting (`off`, `terminal`, `push`,
`both`) tells you when a handoff is safe and when an unattended run stops for you.

## 0.25.0 — 2026-10-14

- feat: ask the execution style at execution start, make unattended runs watchable and resumable (#348, #349, #351)
- fix: remove intake-lint false positives and pin the evidence-capture contract (#281, #283, #282, #337, #75, #303)

Implementer reports stop bouncing on counts quoted in their evidence tail and on dotnet test
summaries. A plan now names its whole verification gate in its header;
`scripts/capture-evidence.mjs` writes every evidence capture from that command, implementer briefs
end with it, intake rejects a `cmd:` that differs from it and a red explained as pre-existing or
flaky without its reproduction file, and the green gate runs it. `scripts/plan-check.mjs` fails a
plan whose pinned gate omits a check the repo's required-checks manifest lists (#322). Implementers
lint their own reports before returning. The evidence contract is now version 2.

Unattended execution is now chosen at execution start: planning always hands off
`Clear + /devcycle:continue`, and `/devcycle:continue` asks whether to walk the waves or run them
unattended (#348, #349). The new `executionMode` setting (`ask`, `manual`, `unattended`) answers
for you. On **Unattended** the session starts the driver itself, prints an overview of the waves,
relays progress as it lands and emits the branch-review handoff at the end; run it again while a
driver runs and it attaches. Every driver end is resumable without lost progress: the driver
writes a result file, an interrupted or crashed run restarts on the next `/devcycle:continue`, and
a run that stopped for you becomes one question. The driver waits out a usage limit until its
reset, backs off from transient API failures, ends at once on an authentication failure, and keeps
its waits on the wall clock across sleep. New flags: `--stop`, `--status`, `--follow`, `--wait`;
`--detach` returns only once the driver holds its lock. The pre-flight refuses only tracked changes
a remaining task would overwrite, listing each with its task (#351), and a previous cycle's leftover
ledger is archived before a new one starts. Refusals name their remedy.

## 0.24.0 — 2026-10-11

- feat: run execution waves unattended, adopt Claude Code mods, and scope resume reads to sections

A hooks module, `hooks/devcycle-mod.mjs`, joins the four settings hooks (Claude Code 2.1.287 or
later). In a session that joined the active run it writes one `agent-trace` run-record row per
finished subagent turn through its Node sink, `hooks/mod-sink.mjs`; adds a budget note to a
subagent's next tool result once it passes 15% of its context window, then to every fifth one,
and under the new `subagentBudget: enforce` refuses reads at 20%; and shows the coordinator's
stage budget on the status line.
Doctor's new `mod-inactive` candidate and a COLLECTION GAP line catch a module that did not run.
CI's plugin-load job now runs on Claude Code 2.1.287 and 2.1.292, validates the marketplace and
the plugin manifest, and runs the module's tests with `claude plugin test`. devcycle's own
instructions file moved to `.claude/CLAUDE.md`.

**Execution waves can run unattended.** `scripts/drive-execution.mjs` starts one
`claude -p "/devcycle:continue --drive …"` session after another under a drive lock, writes one
`drive` run-record row per finished session, and stops on a drive-stop signal, a stall, churn, the
`--max-usd` spend cap (which holds as a total cap, killed sessions' subagent output included) or an
interrupt. Planning's close now offers the opt-in; the driver stands in for you at the wave-to-wave
gate only, and every other gate writes `.devcycle/drive-stop.json` and ends the session instead of
asking. A driven session starts only from the session that opted in. Doctor splits its At a glance table into driven and
manual cohorts and reports drive stops and stalls.

**The per-task cycle runs through scripts.** `task-dispatch`, `task-intake`, `task-verdict`,
`task-commit` and `wave-setup` append to a locked, idempotent ledger core and replace the
hand-written ledger steps in `executing-waves`: an implementer's report is checked and either
routed to review or bounced, a reviewer's verdict is read only from a real verdict line outside any
fenced block, and a commit carries an idempotent task trailer behind the coordinator's green gate.
Retries cap at 2 before the user is asked, review rounds cap at 3 and a failed green gate after an
accept now counts as a round, and `references/resume.md` gains the matching resume rows.

**The git guard stops denying data.** Quoted heredoc bodies and single-quoted text on a line that
never runs them are now read as data, so ledger and findings writes are no longer refused as "git
in a command substitution"; where the scanner and the shell could disagree the input still fails
closed, and `rtk git …` and `rtk proxy git …` are classified like the git they launch. While a
driver holds the drive lock the guard also denies branch-moving and tree-destroying git on the main
thread, joins backslash line continuations, resolves `-C`, `--git-dir` and `--work-tree`, and
denies a git whose subcommand comes from a substitution or variable. The guard's known gaps are
recorded in the drive docs.

**`/devcycle:continue` reads sections, not whole references.** A new fence-aware
`scripts/read-section.mjs` prints one heading's section of a reference, and `commands/continue.md`
and the fast path cite `references/*.md § <heading>` instead of whole files; the citation grammar,
context report, validator and stage meter understand the form, and a file read whole and by section
counts once. The fast path's context closure fell by about 41% (82,256 → 48,690 bytes).

**Closure growth is gated.** Every command's context closure is gated as an entry point, each
high-fan-in reference has its own byte budget, ratchet and fixture figures must equal their
recorded value, and files near a line ceiling are noticed. CI's Validate job summary now reports
each entry point's closure change against the PR base, and still does when Validate fails.
`.claude/CLAUDE.md` gains "Done means" and "Rules that fail late" sections.

## 0.23.0 — 2026-10-07

- feat(doctor): record subagent context depth, gate plans with one plan-check, and print overview tables in every doctor reply

**Every subagent's context depth is now recorded.** A new `SubagentStop` hook,
`hooks/dispatch-sensor.mjs`, writes one `agent-depth` run-record row for each subagent that a
cycle's own sessions run, when it finishes: its final context depth, model, tool uses and
duration, marked `warn` above 150k tokens and `breach` above 200k. A breach also records a
`depth-breach` event. The hook only observes — it never blocks a subagent and always exits 0.
These rows are their own record kind, separate from `dispatch`, so implementer dispatches are not
counted twice.

**The depth gate has its own probe.** The depth gate now runs `scripts/depth-probe.mjs`, which
reads one transcript's last usage record, instead of loading all of `doctor.mjs` to do the same
(`doctor.mjs --depth` still works). A model id that does not parse as a priced family version in
`scripts/pricing.mjs` is now measured against an assumed 1M window and labelled as assumed, instead
of being refused; wrapped ids (`[1m]`, Bedrock, Vertex) resolve to their model's window.

**Doctor reports agent depth per stage.** The doctor report gains an
`### Agent depth by stage (observed)` table — dispatches, median and maximum depth, and warn and
breach counts per stage — and a `sensor-inactive` finding when a run's planning stage produced a
plan but recorded no depth rows, which means the dispatch-sensor hook was not running.

**One plan gate.** Planning's self-review now runs a single command, `scripts/plan-check.mjs`, in
place of seven separate gate scripts (code blocks, brief completeness, blast radius, content
coupling, budget fixtures, wave disjointness and authored claims). It fails closed: a plan with no
`## Dispatch Map` is a finding, not a pass. On success it prints one line, plus a note count for
each check that has notes, and while a cycle is running it records a `gate-ran` event with its
pass or fail result. Each gate script still runs on its own.

**Fixes.** The budget-fixture gate (`scripts/budget-fixture-check.mjs`) now runs its check when
started through a symlinked path, such as the plugin cache or macOS's `/var`, where before it
silently skipped it (#147). Issue intake keeps the issues it fetched when its scratch directory
cannot be written, instead of failing (#184).

**Every doctor reply carries the overview tables (#302, #217).** `scripts/doctor-overview.mjs`
renders a per-version table and a per-stage table, plus per-version bullets for the
stage-by-version detail, and `scripts/doctor.mjs` prints them as `## Overview` directly after the
Highlights. `## Trend summary` moves to the end of the reply, just before the Actionability
question. Both blocks are carried byte for byte and are not gated behind the Actionability choice.
A version with fewer sessions than the floor reads "low n" in its Sessions cell, and a version with
unpriced requests gets a footnote and a withheld Δ rather than a $0 row. The `--issue-body` draft
gains a median line, and `--json` gains `unpriced`, `sessions` and `sessionsLowConfidence` on
`overview.versions.dearest.medianLeader`; every pre-existing `--json` key is unchanged. The table
helpers shared with the report moved into `scripts/doctor-format.mjs`, and the copy of
`doctor.mjs` that its tests install is now built from its import closure instead of a hand-kept
list that went stale whenever doctor gained a module (#236).

**Doctor no longer aborts at Node's default heap (#315).** `scripts/doctor.mjs` used to read every
transcript of the corpus into one map before summarizing, so a 4.3 GB corpus aborted at about 4 GB
of heap. It now groups transcript paths by owning session, reads one session at a time, summarizes
it for the current and (with `--since`) previous window in that single read, and drops its
records. Memory tracks the largest single session instead of the whole corpus; that bound is
recorded in `docs/known-issues.md`. A heap-capped regression test covers `--since`, and the
output for a given corpus is unchanged.

**Learned lessons.** Four execution lessons from the 2026-10-07 learn run were adopted, with their
promotion records (#319).

## 0.22.1 — 2026-10-03

- fix(config): route every knob through one resolver, land the maintenance store write path, price the 5.5 models, and cut the per-stage read closure

**Config channel: every knob now reaches the stage that reads it (C4, #308).** Claude Code
substitutes `${user_config.*}` only in commands, never in playbooks or references, so 8 of the
12 knobs could never reach the stages that read them. Commands are now the only knob readers:
the new `scripts/resolve-knobs.mjs` validates the values a command passes in, falls back to the
profile defaults for unset or unsubstituted ones, and prints one `knobs:` line.
`/devcycle:cycle` persists that line in `.devcycle/state.md`; `/devcycle:continue` re-resolves
it, asks before applying changed global values, remembers a declined set, and records a
mid-cycle change in the cycle's ledger. Every playbook reads `knobs:` instead of a placeholder.
`references/config.md` now covers only the knob channel; model tiers moved to the new
`references/model-routing.md`, and the dead first-run paths are gone. The five fixed-set knobs
declare `options` in the manifest, so `/plugin configure` shows them as pick-lists.
`validate.mjs` check 2 fails on any `${user_config.*}` outside `commands/`.

**Maintenance findings store write path (C3, #299; #185, #186, #197, #204, #243).**
`/devcycle:maintain` gets one real CLI entry point (`apply-pass`) that writes the findings
store without losing a title or deleting anything unconfirmed, validates each entry's severity
and affected files, and backfills the blank titles earlier passes left. The store collapses
onto a single dismissed-only lifecycle (stale `github-issue-N` shells and the
`resolved`/`origin` fields are retired; `dismiss` and `stranded` verbs added), the
`!docs/devcycle/` gitignore re-include is replaced by explicit per-surface entries, and
`CONTRIBUTING.md` now names which of `docs/known-issues.md`, the store, and GitHub owns which
kind of defect state (#204). A maintain pass also commits the store only from a dedicated
worktree, never onto the checked-out topic branch (#290, #289).

**Pricing for the 5.5 models and honest handling of unpriced ones (#301, #309).**
`scripts/pricing.mjs` prices `claude-opus-5-5` and `claude-sonnet-5-5` with per-model
cache-read rates, where doctor previously priced cache reads at a flat 0.1x input. A model
newer than anything priced in its family is estimated provisionally, reported on its own
PROVISIONAL PRICE line beside the measured total, and kept out of measured figures; cohorts
and deltas that exclude requests are marked inferred and their revert pairs skipped.
`unpriced-model` is a draftable `doctor --issue-body` slug.

**Per-stage read closure cut by owner citations and a stage table (C5, #310; #177-#182,
#193-#196, #208).** References now cite each other by owner name, with the citation grammar
stated once and enforced by `validate.mjs`. The stage-to-playbook dispatch moved out of prose
into `references/stages.json`, which `/devcycle:cycle` and `/devcycle:continue` route through,
reading only what the resumed stage needs. The findings document has its own playbook
(`playbooks/writing-the-findings-document.md`), Abstraction and Strengths moved into
`references/abstraction-and-strengths.md` so planning stops loading them, and restated rules
across the playbooks were reduced to pointers. `scripts/context-report.mjs` prints each entry
point's read closure, and every context-budget raise now needs a recorded decision. The
execution closure is about 15.4k words, roughly 400 over the 15k target.

## 0.22.0 — 2026-09-14

- feat(learn): add reinforcement thresholds, win consolidation, and routing advisories; harden devcycle's tier-1 pipeline (#171, #237, #280, #279, #201, #234, #89, #154, #202, #265)

**Dispatch model governance (#171).** `validate.mjs` gains check 23: every `Dispatch ...
devcycle:<agent>` instruction in `playbooks/*.md` and `commands/*.md` must have its enclosing
step or section name a governing model-tier rule (a `*Model` knob, `references/config.md`, or
an inline fast-tier/session-tier reference) — a dispatch site with no model directive used to
silently inherit the caller's model with nothing catching drift. Fixed 3 real ungoverned sites:
`executing-waves.md`, `taking-the-fast-path.md`, `sweeping-mechanical-changes.md`.

**Severity-weighted reinforcement thresholds.** Replaces the learn loop's uniform
confirmation-batching with asymmetric propose thresholds: culprit escalation is weighted by
cost × recurrence (expensive, repeatedly-detected culprits clear the gate sooner), while win
reinforcement must clear a strictly higher recurrence bar than culprits. Thresholds live in one
new `references/reinforcement-policy.md`, read by both the propose stage and its test; doctor's
actionability menu renders the candidates, and the cost path is profile-aware (`--profile`).

**Win consolidation lifecycle.** Win-kind lessons gain a consolidation lifecycle symmetric to
culprits' existing r3 graduation path, and lesson retirement now ties to graduation for both
kinds: a culprit retires only when held and at r3, a win retires only when consolidated (folded
into a playbook's default flow or a scaffold) — replacing the prior kind-blind r1/r2 +
10-run/90-day rule.

**Cost/savings routing advisories.** Feeds a measured cost/savings signal into dispatch routing
recommendations: per-task-class advisories in `references/routing-advisories.md`, gated by a
minimum-sample-size floor, advisory-only behind the existing model-tier human confirmation
point.

**Tier-1 pipeline guarantees (#237, #280, #279, #201, #234, #89, #154, #202, #265).** Fixes nine
self-guarantees that did not hold: `self-dev-check.mjs` (#237) tells the repo source tree apart
from the installed plugin cache and gates `finishing-the-cycle.md`'s finish step on it; a
`bin/devcycle-root` shim (#280) resolves `CLAUDE_PLUGIN_ROOT` at brief-dispatch time so
plugin-script paths expand correctly in dispatched shells; `model-pool.mjs`'s escalation
predicate (#279) is reachable instead of silently clamping to the fast tier; `validate.mjs`
(#201, #234) un-ignores audit reports so `.gitignore` can no longer silently veto one, and
`planning-waves.md` now requires an explicit allowlist line for a new `docs/<subdir>/`; the
review-panel fan-out cap test (#89, #154) asserts the limit actually handed to the limiter
instead of inferring concurrency from wall-clock timing; `reviewing-code.md`'s caller taxonomy
(#202) names `/devcycle:maintain` so its gates resolve; `pr-review-post.mjs` (#265) derives the
posting identity itself instead of trusting a caller-supplied `--login`, closing a
comment-attribution spoof.

## 0.21.0 — 2026-09-10

- feat(learn): add a symmetric dollar ledger, bound the corpus scan, and require independent win grounding (#266, #267, #268)

**Bounded learn-corpus planning.** Planning a `/devcycle:learn` run used to read every transcript
under `~/.claude/projects` in full before deciding which sessions to mine, so both memory and wall
clock grew with every session ever created on the machine. Planning now runs in two phases: it
ranks candidates from file metadata alone, then content-reads only the top of that ranking — the
cap plus a small margin, never the whole corpus — streaming each transcript record by record
instead of loading it whole. How many sessions a run mines is now a knob, `learnSessionCap`
(default 100), with `dream.mjs --plan --cap <n>` as its flag. A single session larger than 50 MB is skipped rather than read, and named in `--plan`'s new
`oversized` list; `--include-oversized` mines it anyway. `--plan` output also gains
`corpusResolution`, which says whether the corpus came from the repo's own project slug or from
the whole-root fallback scan, plus `readSessions` and `readFiles` counters for what the planning
pass actually opened, and it persists the corpus it resolved to
`<git-toplevel>/.devcycle/dreaming/corpus.json` so `--extract` can reach a session's files without
repeating the resolve — an entry whose transcript has since disappeared is re-resolved live rather
than trusted. `--cap`, `--max-sessions` and `--max-days` now refuse an empty, non-numeric or
negative value by name instead of silently coercing it, and each carries its own floor: `--cap`
refuses `0` as well, since a cap of nothing mines nothing, while `0` stays legal for
`--max-sessions` and `--max-days` — it is how the staleness knobs ask to be nudged after every
cycle. Mining dispatches are capped at 8 in flight, and a plan whose extraction would exceed
10 MB stops for confirmation before dispatching.
What the change does and does not establish is in `docs/design/README.md` §18; the paths that
stayed unbounded are in `docs/known-issues.md`.

**Symmetric dollar ledger (#267).** The learn report now prints a per-period dollar ledger
alongside its existing content: win-savings, culprit-cost, and a net score (savings minus cost)
for the period. Pricing lives in a new pure module, `scripts/impact-ledger.mjs`; win entries in
`references/culprits.json` declare which culprit-cost keys they `observe` (make them countable
against) and `prevent` (price their savings), and `dream.mjs` feeds the ledger real per-session
summaries. A win-kind lesson with no comparable culprit-id cost on record reports `unmeasurable`,
never `$0` — an unpriced key is unmeasurable, not free.

**Independent win grounding (#268).** A win-kind observation grounded only in the transcript of
the work it praises — the implementer's own execution-stage turn — is now rejected at
`dream.mjs`'s map stage, with a content-free reason (`winGroundingRejection`) and never the
record's subject or quote. A win grounded in an independent stage (branch-review, task-review,
on-device, the human, or any stage but `execution`) still passes through unchanged, and
culprit-kind grounding is untouched. `readAllObservations` now returns the rejected partition
alongside `total`/`unique`, and `--check-observations` reports it on the same surface.

## 0.20.1 — 2026-09-07

- fix(temp-dir): give every temp directory a self-cleaning owner (#257)
- fix(engine): bound agent-cli process groups, harden the git guard, review-panel refs and sweep worktrees (audit 2026-09-05 H1, H5, L2, L3, L4; #235, #242, #148)

**Self-cleaning temp directories (#257).** Fixtures created with `mkdtempSync` were never
removed, so every suite run left its scratch directories behind and the system temp directory
grew without bound. `scripts/temp-dir.mjs` now owns that lifetime: `makeTempDir()` creates the
directory, registers it, and arms one process-exit handler that removes each registered
directory inside its own try/catch, so an unremovable directory cannot change the process's
exit status. All 217 `tmpdir()`-rooted call sites across 47 suites moved onto it; the sites
nested inside an already-registered parent stay on `mkdtempSync` by design, since removing the
parent takes the child with it. Because a convention enforced only by review is how the count
reached 217 in the first place, `scripts/temp-dir-check.mjs` runs in CI and fails the build on
any raw call site — and aborts rather than reporting a confident pass when its scan finds no
files to read.

**Engine safety hardening (#235, #242, #148).** Closes the H1/H5/L2/L3/L4 findings from the
2026-09-05 whole-repo audit. The destructive-git hook no longer stops at the reviewer:
`block-reviewer-git-write.mjs` becomes `block-destructive-git.mjs`, sees through shell reserved
words and process substitution, guards the implementer origin, and denies `git stash` on the
main thread while a cycle is active (H1, #235). `agent-cli` bounds the whole process group
rather than the direct child, settles on exit with a drain grace, and rejects non-object
structured output (H5, L3). `review-panel` rejects dash-prefixed refs, passes
`--end-of-options`, and guards the reconciler summary read (L2). `mechanical-sweep` force-adds
gitignored targets, counts ignored collateral, and prunes stale worktrees (L4). Enforcement
scripts are now required to deny on ambiguity rather than pass (#242).

## 0.20.0 — 2026-09-06

- feat(planning): require a task's Files block to list the size baseline its edit trips (#255)
- fix(measurement): make run-record attribution and doctor honest (#210, #233, #254)
- docs(maintain): align the maintain command surface with shipped behaviour (#203, #204, #205, #206, #207)
- chore(findings): sweep 23 resolved maintenance-findings records the store could not retire itself

**Files-block size baselines (#255).** `incomplete-dispatch-brief` recurred five times after
its r2 prose retired: a dispatch brief's Files block kept omitting the budget fixture that the
brief's own mandated doc growth then tripped. `brief-completeness-check` now runs
`budget-fixture-check`'s `budgetFixtureGaps()` as a leg, and `requiredFixtures()` maps
`references/*.md` to `context-budget.json` too, closing the hatch where a references-only edit
grew a playbook's charged context budget with no gate demanding a bump.

**Measurement honesty (#210, #233, #254).** Closes the "measurement truth" cluster from the
2026-09-05 whole-repo audit: `run-record.mjs` gains a `review-reject` event kind so a rejecting
write path journals its culprit slug at write time instead of it being reconstructed after the
fact from report prose (#254); impact rows now key by culprit instead of conflating unrelated
causes that share a stage (#233); and `diffStats()` checks git's exit status instead of letting
a failed diff silently report as "zero changes" (#210). The workload sensor also now derives its
base by nearest ancestor merge-base rather than a fixed candidate order, and a per-version median
built from fewer than 3 sessions no longer anchors a trend.

**Maintain-surface doc alignment (#203, #204, #205, #206, #207).** `commands/maintain.md`'s
description now states shipped behaviour instead of a stale "Phase 1 … stops" framing, and owns
its `$ARGUMENTS` grammar and issue-folding policy rather than restating what
`playbooks/maintaining-the-repo.md` and `review.md` already own; `docs/routing.md` no longer
classes `/devcycle:maintain` read-only, though it writes a persistent, git-committed findings
store.

**Findings-store sweep.** The maintenance-findings store's open count was not trustworthy —
`resolved` is only reachable when a re-detection pass revisits a finding, so a finding whose
subject disappeared (issue closed, file deleted, code fixed) never transitioned and counted as
open forever. This pass swept 86 → 63 open records, each verified against the live repo or
GitHub. The engine gap itself is unfixed — closed-issue, vanished-subject, and staleness sweeps
are queued as a roadmap item.

## 0.19.0 — 2026-09-04

- feat(evidence-contract): harden the evidence-capture & verification contract (#143, #144, #150, #151, #230, #231, #232, #238)
- fix(maintain): harden the maintain engine's finding-ranking, cost rollup, and doc reconciliation (#251)
- docs(case-studies): record a dated matched-cohort payoff checkpoint (#250)
- docs(readme): merge the fuller pipeline story — parallelized subagents, on-device UI verification via claude-in-chrome, GitHub reconcile, and the doctor/learn loop — into the README opening (#248)
- docs(plugin): broaden the plugin.json description to match the README opening (#248)
- docs(learn): land 3 repo lessons, retire 1 held lesson, and file 15 pipeline-fault findings as GitHub issues #230–#244 (#247)

**Evidence-capture & verification contract (#143, #144, #150, #151, #230, #231, #232, #238).**
`evidence-completeness-check.mjs` no longer rejects a correct capture or lets a required check
get truncated out of a gate: it tolerates backtick-wrapped fields and prose inside `(exit N)`,
treats a compound cmd that runs the whole suite as non-narrow, and enforces a host-declared
required-checks manifest — clearable only through an explicit, reasoned `- Narrowing:` hatch.
Plan Files blocks that touch a budgeted surface must now also list the matching budget fixture
(`scripts/budget-fixture-check.mjs`), a new `contract-staleness-check.mjs` preflight warns when
an installed plugin cache predates the repo's evidence-contract version, and
`scripts/authored-claims-check.mjs` flags unverified line/count claims in specs, plans, and
reports. All four are wired into planning, execution, and `/devcycle:cycle`'s pre-confirmation
checks, with `references/evidence.md` as the one contract they cite.

**Maintain engine hardening (#251).** Finding selection now ranks by severity/confidence/passes
before applying the report cap, so a critical finding can no longer be crowded out by low ones.
The review panel threads a per-lens `costByLens` envelope through so a maintenance pass can
produce its cost receipt, and three prose contracts (dispatch-ceiling scope, cost-rollup shape,
audit-report doc-tracking) are reconciled against the code that implements them.

**Case-study checkpoint (#250).** A live `/devcycle:doctor` run over the full devcycle-tagged
corpus found the matched-cohort bar (n≥3 across two adjacent in-band versions) still uncleared,
so this records a dated checkpoint — current cohort sizes and what's still missing — instead of
publishing a payoff number the data doesn't support yet.

**Self-description refresh (#248).** The README opening and `plugin.json` description now name
parallelized subagent execution, on-device UI verification via claude-in-chrome, GitHub
reconcile, and the doctor/learn loop consistently, wherever devcycle is first encountered.

## 0.18.2 — 2026-09-03

- perf(review-panel): cap stage-1 fan-out at a churn-ranked chunk ceiling, dedup before verify, tier verifier tools, and trim per-run token cost (F1–F7)
- fix(pipeline-safety): harden the §3 batch — reviewer-git write hook, foreign-change gate, reproduction rule (#164, #165, #166, #167, #168)
- ci(validate): gate on the real Claude Code plugin-loader validator (#225)
- ci(validate): drop main from the push trigger so release CI stops going red (#226)

**Review-panel token economy (F1–F7).** The review panel no longer lets its stage-1 fan-out grow
without bound. `lenses × chunks` was multiplying full `claude` subprocesses on large diffs with no
ceiling on the chunk count (F1) — the "sudden spike" behind the thorough-cohort cost overruns. It
now selects the highest-churn chunks up to a profile-derived `maxChunks` ceiling, reviews those,
and names every deferred file in the coverage warning — the concrete implementation of the
playbook's Frontier contract, wiring engine and playbook back into step (F3). Verification, the
most expensive stage, now runs **after** dedup instead of before, so a defect reported by several
lenses (or recurring across chunks) is verified once rather than once per copy (F2). Verifiers are
tiered to `Read,Grep,Glob` and only armed with `Bash` when a finding genuinely needs code
execution (F4); the spec lens runs once over the whole diff rather than re-sending the spec on every
chunk (F5); stdout is compact and per-stage stderr is a bounded summary so orchestrator ingestion
no longer scales with fan-out (F6); and `run()` bounds its subprocess output buffer (F7).

**§3 batch safety (#164–#168).** The execution batch gains three guardrails: a `PostToolUse` hook
that blocks a reviewer subagent from mutating the tree through git, a foreign-change gate that
refuses to proceed when the working tree carries edits the task did not make, and a reproduction
rule so a claimed failure must be demonstrated before it is acted on.

**Release CI (#225, #226).** `validate` now gates on the real Claude Code plugin-loader validator
rather than the repo's own `validate.mjs` — catching manifest shapes the loader rejects but the
local check accepted. The push trigger no longer fires on `main`, so the release squash-merge stops
tripping a redundant, red CI run.

## 0.18.1 — 2026-09-02

- fix(review-panel): guard malformed lens envelopes, add a strengths channel, arm the verifier, and gate spec-splicing (#189, #190, #191, #192, #209)
- fix(doctor): store the report at a fixed absolute path instead of a cwd-relative one (#220)
- fix(doctor): draftable compliance candidates, workload-band coverage, and a commit-sensor collection gap (#215, #216, #218, #219)

**Review panel robustness (#189, #190, #191, #192, #209).** One malformed agent envelope no
longer takes down the whole review panel — `review-panel.js`'s `res.value` dereferences are
guarded so a single bad lens result is skipped rather than fatal (#189). The engine gains a
first-class channel for **Strength** findings the criteria catalog already mandated (#190), and
the adversarial verifier is given `Bash` so it can actually recompute a tool's own output as
`reviewing-code.md` requires (#191). Spec text is no longer spliced into every lens on every diff
chunk regardless of relevance (#192), and the severity-vocabulary coupling test now reads the file
it claims to guard (#209).

**Doctor telemetry (#215, #216, #218, #219, #220).** The doctor report is written to a fixed
absolute path rather than a `process.cwd()`-relative `.devcycle/doctor/`, so it lands in the same
place regardless of where doctor is invoked (#220). The PostToolUse commit-sensor now fires on
every post-planning, commit-bearing stage — not just execution — so a HEAD-advancing fix made in a
later committing stage no longer records zero workload (#219). Compliance candidates are now
draftable as issues (`--issue-body` accepts a compliance slug via a shared `COMPLIANCE_TYPES`
source of truth) (#216), inherited-model candidates expose which models the inherited dispatches
ran on and those models' corpus spend (#218), and `renderReport` surfaces an up-front COLLECTION
GAP warning — plus an honesty note for versions predating the commit-sensor hook — so an
under-collected corpus never reads as "no work" (#215, #219).

## 0.18.0 — 2026-08-30

- feat(review): add the PR review write-back path — produce, file, respond (#159)
- fix(review): resolve pr-review write-back defects (#159, #174, #175, #187, #188, #198, #199, #200)
- fix(maintain): delete resolved maintenance findings instead of retaining them

**Review write-back path (#159).** `/devcycle:review` and `/devcycle:reconcile` now close a loop
around a pull request. A standalone audit run (**produce**) can **file** its ranked findings back
onto an open PR as a single batched, diff-anchored review — opt-in, confirm-first, and read-only
toward code — via a new `scripts/pr-diff-anchor.mjs` anchoring module and a `review` route on
`scripts/pr-review-post.mjs`. `/devcycle:reconcile` (**respond**) triages a PR's own review
comments into fixes and consent-gated replies, and no longer surfaces the respond path when intake
yields no genuine review to answer. Both arms render every Claude-authored comment through one
shared comment-body contract, now owned by `references/review-comments.md`, so a filed finding and
a reconcile reply are indistinguishable in shape and origin.

**Write-back defect hardening (#174, #175, #187, #188, #198, #199, #200).** Seven defects found in
the write-back path above, fixed in one follow-up pass: `pr-diff-anchor` now accepts either a
`path` or `file` finding shape (#187, #188); `pr-review-intake` paginates all three PR-comment
reads instead of silently dropping anything past the first page (#174, #200), and exports its
`djb2` hash so `pr-review-post` shares it instead of carrying a duplicate; `pr-review-post`'s
dedup, cleanup, and count logic is hardened against re-posting and miscounting (#175, #198, #199,
#200).

**Maintenance findings no longer accumulate.** A maintenance finding that `/devcycle:maintain`
confirms resolved is now deleted from `docs/devcycle/maintenance-findings/` instead of kept
forever with `lifecycle: resolved` — the store only ever tracks what still needs work. Dismissed
findings are unaffected: they must persist so they are never re-flagged. Trade-off, accepted: a
resolved finding that later recurs re-enters as brand-new rather than flagged `regressed`, since
its prior record no longer exists to compare against.

## 0.17.3 — 2026-08-29

- fix(devcycle): harden pipeline-safety gates and doctor compliance cohorts (#105, #106, #107, #128, #141, #145)

**Pipeline-safety gate hardening (#157).** Four gates that could be silently routed around are now
enforced:

- **#105, #145** — `redaction-check.mjs` structurally could not pass when scanning the gitignored,
  local-only `.devcycle/` corpus, where machine-identity forms (absolute home paths, session ids,
  project dirs) are the expected shape, not a leak — so the hard failure made the finish gate
  route-around-able. A new valueless `--advisory-identity` flag downgrades the three
  machine-identity classes to a stderr advisory (exit 0) while deny-listed secret terms stay an
  unconditional hard fail, and an inline `redaction-allow` line marker exempts a single line. The
  finish stage passes `--advisory-identity` only on the `.devcycle` scan; the run-record-store scan
  stays a full hard gate.
- **#106** — a dispatch brief whose prose names a file another same-wave task edits is a hidden
  content coupling that neither the file-set wave-disjointness check nor blast-radius catches, so
  two concurrent implementers could race on the same content. A new `content-coupling-check.mjs`
  flags such a brief — cleared by a dependency or a `Content-coupling override` line — and is wired
  into planning's self-review.
- **#141** — a non-test referencer of a changed file that sat in no task's Files block was only a
  warning, so a co-change dependency in ordinary source could be silently omitted from a plan. The
  non-test branch now takes the same override-or-hard-fail path as the test-file case, labelled
  `(test)`/`(non-test)`, and the Blast-radius override clears any referencer pair.
- **#107** — the task-reviewer was documented as read-only yet required to persist a findings file
  it had no tool to write, so the requirement was enforced-then-skipped depending on which sentence
  a reader trusted. The reviewer now holds a `Write` grant scoped to its single gitignored
  `.devcycle/findings/<task-id>-round-<n>.md` file, and a step-5 gate confirms that file exists
  before a review verdict is logged.

**Doctor compliance cohorts (#128, #160).** `complianceCandidatesOf` now groups each session's
per-type compliance candidates into one corpus-wide cohort — keyed by type (and `requestKind` for
missing-workload) — carrying `sessions_sampled` = the distinct source-session count with the
occurrence field summed, instead of emitting N separate `sessions=1` lines. `versions` merges to the
known `[min..max]` (omitted when every contributing session lacked a version), and `onDevicePath`
collapses to the sorted distinct recorded paths. The Workload (observed) warning now sums
`sessions_sampled` across missing-workload cohorts rather than counting candidate lines.

**Config defaults in field descriptions (#158).** Claude Code's plugin config UI renders each
`userConfig` input empty rather than prefilling the declared `default`, so every field's description
now states its effective default. Values match the configuration reference; no behavior change.

## 0.17.2 — 2026-08-28

- fix(workload): make doctor missing-workload collection progressive and audit-safe (#139)

**Progressive workload collection (#139).** A new `PostToolUse(Bash)` hook,
`hooks/workload-sensor.mjs`, re-derives each run's `workload` record from `.devcycle/state.md` and
git on every commit in an active cycle, replacing the single finish-stage write that only fired when
the finish stage was reached. The finish-stage append is kept as a belt-and-suspenders final
refresh, harmless because the last-wins join collapses it onto what the sensor already wrote.
`scripts/doctor.mjs` now parses the commit and triage run-record lines and flags a committed cycle
that recorded no workload — never an audit-only or no-commit cycle, where a missing record stays
*workload-unknown*.

## 0.17.1 — 2026-08-27

- fix(config): use manifest type "number" so the plugin loads on update

**Patch — 0.17.0 could not load on update.** The 0.17.0 manifest declared
`userConfig.learnStalenessSessions` and `learnStalenessDays` with type `"integer"`, which
Claude Code's manifest validator rejects (it allows only `string` | `number` | `boolean` |
`directory` | `file`), so the plugin failed to load for anyone who updated. Both knobs are now
typed `"number"`. `scripts/validate.mjs` is hardened to reject any `userConfig` type outside the
allowed set, so an out-of-range type is caught in CI rather than at plugin-load time.

## 0.17.0 — 2026-08-27

- feat(devcycle): add the reconcile command and harden the learn/doctor loop

**`/devcycle:reconcile` (#132).** A new command surface plus the `receiving-review` playbook —
a stage that triages, fixes, and replies to PR review comments, backed by
`scripts/pr-review-intake.mjs`. Resolved-thread lookups correlate to REST ids rather than
guessing from position.

**Learning/doctor loop hardening (#133).** Eight items across four dependency-ordered waves,
per `docs/audits/2026-08-26-learning-doctor-loop-audit.md`:

- **#103** — script-stamp all three coordinator-written timestamps from the system clock
  instead of estimating them.
- **#104** — canonicalize the run-record toplevel across worktrees so a worktree cycle's
  records stop splitting across two repo slugs.
- **#127** — normalize "direction of travel" for profile/turn-count and stop anchoring on an
  n<3 cohort.
- **#128** — carry a session count on compliance candidates, matching version-regression
  candidates in the same report.
- **L1** — add a staleness nudge for `/devcycle:learn` (5 unmined sessions or 14 days,
  whichever comes first; configurable per repo).
- **L2** — add a `win` observation kind so the miner can file successes, not only culprits,
  with journal-reinforcement verification.
- **D1** — cite the changelog when explaining a non-promotion regression.
- **D2** — attribute and action detected wins in the doctor report.

## 0.16.1 — 2026-08-26

- fix(resume): find a gitignored .devcycle/state.md on first resume

## 0.16.0 — 2026-08-23

- feat(maintain): add read-only repo maintenance command (Phases 1-4)

Adds `/devcycle:maintain`, a read-only repo-maintenance avenue: an eighth command that assesses
a repo against today's quality criteria and stops — it never starts a cycle. Shipped in four
phases, each independently gated and merged (#120, #121, #123, #124).

**Phase 1 — command surface + reuse wiring.** `commands/maintain.md`, a routing entry
disambiguated from the other seven commands with its own scenario test, and
`playbooks/maintaining-the-repo.md` wrapping the existing review engine rather than a second one.

**Phase 2 — longitudinal lenses, graph-first orientation, gated depth.** An `abstraction`
review-charter lens judging whether existing complexity still earns its keep, a `history-inspector`
agent reading git history read-only, graph-first orientation with a deterministic pre-pass and
hotspot-scoped `--match`, a profile-gated depth ladder, and enforced fan-out ceilings (≤5 lenses /
≤6 dispatches, hard-stop at 20% depth).

**Phase 3 — GitHub issues as a second input.** `scripts/issue-intake.mjs` folds a repo's own open
issues into the same ranked-findings pipeline the lenses feed: decompose-before-classify (a bundled
issue splits into independently-true-or-false fragments), `[culprit:]`/`[doctor:]`-titled issues
excluded before decomposition, third-party text screened via redaction, and an `Origin` field
(`lens` / `github-issue #<n>`) that's provenance-only and never affects rank. Strictly read-only —
no `close`/`comment`/`edit`/`label` call anywhere in the code path, enforced as a code invariant.

**Phase 4 — persistence across runs.** Findings from both lenses and issues now persist in
`docs/devcycle/maintenance-findings/`, tracked per `docTrackingPolicy`, with lifecycle derived from
pass re-detection: `new` → `persisting` → `resolved`, or `regressed` on reappearance. A repo-local
identity scheme (known limitation: not resilient to a file rename between passes, verified to fail
loud rather than silently, not solved in v1) backs a `verifyMaintenance` sibling of the existing
`verify()`, a `lens-cost` run-record kind rolling per-lens spend into `doctor`'s workload-independent
cost views, and `--match` extended so a file with a persisting finding surfaces it on
`/devcycle:review`.

**Deliberately out of scope for v1:** a content-based identity scheme resilient to renames, and
charter-upgrading the five pre-existing quality-criteria lenses (dead-code, test-health,
architecture, docs, dependency) — gated on real-use evidence that their current charters
under-carry, not queued by default.

## 0.15.0 — 2026-08-21

- feat(doctor): trustworthy version-scoped candidates and workload-adjusted cost comparison

Makes `doctor`'s version and cost reporting trustworthy at face value, closing two issues where
the comparison methodology produced misleading conclusions (#113, #114).

**Version-scoped candidates with a temporal lifecycle (#113).** Candidates and issue-drafts now
carry the version range they were observed in, so a problem already fixed in a later version stops
generating fresh issues and a stale-issue guard marks existing drafts against the version they
belong to. Low-confidence, current-version culprits are scoped and labelled rather than surfaced as
if settled.

**Workload-adjusted cohort comparison (#114).** Version- and stage-cost comparisons now match
cohorts by workload signature (a diff-stat captured at cycle close) instead of comparing raw
per-session cost, removing the confound where a longer user-driven session read as devcycle being
less efficient. A new `workload` run-record kind and its diff-stat writer feed run-level
aggregation, a recency band, and the workload join in `doctor.mjs`.

**Report-layer honesty.** Every report metric is now tagged observed vs. derived, the raw observed
metric families are rendered, and the Cost-by-stage caption reflects the derived medians it actually
reports.

## 0.14.3 — 2026-08-21

- fix(pipeline): close the remaining audit batches — reuse, surface, robustness, instruction cost, and vocabulary

The last three of five batches remediating a 54-finding whole-repo audit. With this release **all
eleven remediation cycles are complete and no audit finding remains open.**

**Batch 3 — surface drift and script reuse.** The documented surface is reconciled with the shipped
one: the config table, the Use section, the delete-vs-close guidance, and a raft of stale
command/agent/hook references now describe what actually ships, not what an earlier version did
(F11, F12, F14–F18, F21, F22, F25, F44). Separately, five script components that had been
re-implemented beside an existing one are collapsed onto a single owner — plan-file parsing (written
three times), the schema validator copied into `validate.mjs`, per-script CLI flag parsing (now
`scripts/cli-flags.mjs`), and `doctor.mjs`'s duplicated cache-band sentence and `median` helper
(F31, F32, F37, F38, F39). Behaviour is unchanged; the duplication is gone.

**Batch 4 — robustness and instruction economy.** Five failure modes in devcycle's own scripts are
hardened — flag parsing that swallowed the next bare token, extension-less path handling, the
`.worktrees` walk, and more (F47, F50, F52, F53, F54, F55). The instruction surface is cut where it
had grown redundant, and several one-owner violations — two files describing the same rule — are
resolved so each rule has exactly one home (F40, F34, F35, F41, F42, F45, F27).

**Batch 5 — vocabulary.** Eight reference files and two playbooks still called a devcycle pipeline
*stage* a "skill", though devcycle has shipped none since 0.12.0, when `skills/` was dissolved into
`playbooks/`. The devcycle-stage sense of the word is swept to "playbook" across the live surface,
per-occurrence rather than globally — the same files use "skill" correctly in its upstream Claude
Code sense in adjacent sentences, and every such use is left intact (F46).

## 0.14.2 — 2026-08-20

- fix(pipeline): close the second audit batch — the browser guard and four unreachable pieces of machinery

The second of five batches remediating a 54-finding whole-repo audit. **The browser guard**
shipped in 0.14.1 denying everything, including the one agent it exists to admit: it compared
`agent_type` against the bare `"on-device-driver"` while the harness sends the plugin-namespaced
`"devcycle:on-device-driver"`, so the comparison could never match and the on-device stage could
not run at all. Both spellings are now pinned — not a prefix strip, which would widen the guard
to another plugin's same-named agent — and the guard fails closed on every stdin shape it can
receive, where a `null` body or a non-string `agent_type` used to exit 1 with no decision at all.
`hooks/hooks.json` is inside `validate`'s surface walk, and new assertions tie the allowlist
literal to the agent's frontmatter `name:` and to the plugin id, so a rename in any one of those
three files can no longer disarm the guard while the suite stays green. The fix was verified on
the running harness rather than deduced: under it the driver reaches the extension while the main
thread and a general-purpose subagent are both denied with their origins named, and with 0.14.1
restored the same driver making the same call is denied. **Four unreachable pieces of machinery**
are wired up or removed — the audit's headline class, code that ships, is tested, and is called by
nothing. `model-pool.mjs` gains a CLI and a caller; `dream --record-lifecycle` and
`--render-report`'s verification argument are named by the playbook that should invoke them;
`lessons.mjs`'s `planLanding` is exposed as `--plan-landing`, and the never-called `applyLanding`
is deleted along with the prose rule it implemented. **A reachability gate** stops the class from
returning: six golden-path legs assert that every shipped engine, subcommand, script, workflow and
agent is named or read by at least one surface file in its `${CLAUDE_PLUGIN_ROOT}` form — checking
importers rather than text, since being *named* is what let `model-pool.mjs` look reachable for the
whole period it had no caller. Each leg states its own boundary instead of implying an airtight
guarantee; the agent leg took three review rounds because the first two fixes closed the reported
instance rather than the class, which a mutually-naming pair of orphaned agents defeats.

## 0.14.1 — 2026-08-20

- fix(pipeline): close the first audit batch — verification engine, silent gates, release path, and workflow engines

The first of five batches remediating a 54-finding whole-repo audit, plus the last of the
learn-loop issue closeout. **The verification engine** stops executing authored shell: every r3
promotion's `- verify:` line used to run through `/bin/sh -c` on any `doctor` report or
`dream --check-recurrence`, so asking for a report over a freshly cloned repo ran that repo's
committed markdown — the audit's only critical finding. Execution is now opt-in behind an
explicit `--run-checks` flag and bounded by a timeout and a max buffer, a new `errored` verdict
keeps a broken harness from reading as a clean bill of health, and verification windows are
scored honestly with culprit ids matched as bare slugs. **Three silent gates** now check
something: the evidence-completeness gate was dispatched by a repo-relative path that resolves
to nothing from an installed plugin, so it never ran for any user; the plan linter discarded the
path it was handed and linted a default; and resume-check never performed the `root:` ownership
check it documented. A new `validate` check bans the repo-relative dispatch form across the
surface directories so the first class cannot return. **The release path** makes `!` the sole
major-bump trigger — the `BREAKING CHANGE:` trailer branch was unreachable, so a release PR
announcing a breaking change shipped a patch — and pins the tag and back-merge workflows against
a permissions widening or a lost retry cap. **The workflow engines** share one subprocess layer,
restoring a `--tools=` invariant lost between two copies, and cap stage-1 lens fan-out at four so
a chunked oversize diff no longer spawns lenses x chunks processes at once. **Pipeline guards**
close six learn-loop issues: a `PreToolUse` hook denies browser calls from anywhere but the
on-device driver, and the surface line and per-file byte budgets gain reviewed headroom.

## 0.14.0 — 2026-08-19

- feat(pipeline): learn-loop issue closeout — script fixes, mechanics hardening, and methodology gates

Closes the backlog of issues devcycle's own learn loop raised against itself, in three batches.
**Script fixes** repair seven learn-loop bugs in `scripts/*.mjs`: verification no longer records
an unmeasurable gate as held, observations dedupe by quote-hash and timestamp, the run record
gains a `partial` outcome, redaction offers a scoped, visible `--auto-redact`, and doctor
attribution and just-me scope filters are corrected. **Mechanics hardening** makes the pipeline
safer under load: the branch-review panel auto-chunks oversize diffs at file and hunk boundaries
instead of hitting a per-reviewer cap, the on-device driver batches its reads and saves evidence
to disk, before/after gate evidence must carry an `(exit N)` token, and implementer and reviewer
agents are barred from git commands that could clobber a sibling's working tree. **Methodology
gates** add three pre-flight checks: an authored-claims contract with a discriminating red-green
rule (so facts stated in plans and reviews are verified against source), a blast-radius gate that
greps a changed symbol's consumers and tests into the dispatch brief, and a brief-completeness
gate that enforces the required dispatch fields.

## 0.13.1 — 2026-08-16

- perf(lessons): deliver r2 lessons on demand and add a doc-tracking policy

Lessons a past cycle recorded are now fetched only when they actually apply to the diff at hand,
instead of never or always: `dream.mjs --match/--lesson` scores changed files against stored
lessons, and matched lessons ride into implementer briefs and the branch/audit reviewers as
return envelopes. A new `docTrackingPolicy` option and a `validate` guard also settle which
devcycle artifacts belong in git — lessons (and optionally promotions) are tracked for their
long-term value, while single-run plans and specs stay out of the repo to avoid bloat.

## 0.13.0 — 2026-08-15

- feat(learn): add the cross-session learning loop with verification and lifecycle

devcycle now learns from its own past runs. Every cycle journals the friction it hits against a
shared culprit vocabulary; `/devcycle:learn` mines that journal across sessions, dedups and
clusters recurring friction, and promotes a fix up a graduated ladder that a human Confirms before
anything lands. `/devcycle:doctor` renders the result as a document — a per-profile write-up with
its top culprit filed as an issue draft, and a verification scoreboard that measures whether each
promoted lesson actually held. Nothing is written without an explicit Confirm.

### The loop

- **Journaled friction, shared vocabulary.** Cycles record friction events keyed by a stable
  culprit-id drawn from one vocabulary, so the same problem is recognised across sessions and
  scored by impact rather than counted twice.
- **Journal-first mining with dedup and a Confirm ladder.** `/devcycle:learn` reads the journal,
  dedups by culprit-id, and walks candidates up an r0–r3 promotion ladder; a landed culprit-id is
  never re-proposed, and each run renders a report of what it found.
- **The profile as a document.** `/devcycle:doctor` renders the measured session profile as prose
  and files its top culprit as a ready-to-paste issue draft.
- **Verification and lifecycle.** A shared verification engine scores every promoted lesson as
  held / recurred / unmeasurable against real runs and routes candidates to escalation,
  retirement, or revert. Retirement and revert persist as lifecycle records that suppress
  re-proposal; a `resolved-in:` check watches whether a fix holds past the release that shipped it;
  and an always-loaded byte budget refuses lesson growth past an aggregate ceiling without a
  same-run retirement.

### Foundations

- **Trustworthy instrumentation.** A verifiable run-record captures per-run cost, model routing,
  and stage timings — the measured substrate the loop and the doctor read.

## 0.12.0 — 2026-08-07

- feat(surface): collapse to seven commands and rename audit, dream and distill

devcycle's command surface is now seven verbs, and the plugin ships no skill ids at all —
playbooks are loaded by path from the command that runs them. Three entry points were renamed.
Pre-1.0, so there are no aliases and no deprecation period: **update any saved prompt, wrapper
skill or repo `CLAUDE.md` that names an old id before upgrading.**

### Breaking — renamed commands

| Was | Now | What changed |
| --- | --- | --- |
| `/devcycle:audit` | `/devcycle:review` | Takes three scopes: `branch:<name>` (with an optional `base:<name>`), this whole repository, or a file set. A bare argument is now the *concern* to review, never guessed to be a branch. |
| `/devcycle:dream` + `/devcycle:distill` | `/devcycle:learn` | `distill` already ran `dream` as its step 0, so the two collapse into one. The single behaviour that differed — previewing without committing — is now `/devcycle:learn --preview`. |

The other five keep their names and their arguments: `/devcycle:cycle`, `/devcycle:continue`,
`/devcycle:verify`, `/devcycle:doctor`, `/devcycle:onboard`.

### Breaking — every `devcycle:*` skill id is gone

devcycle ships no skills. Fourteen `SKILL.md` files became twelve `playbooks/*.md` files (two
pairs merged), loaded by path from the command that runs them and listed in no roster — so
anything that invoked one by id must call the owning command instead. These ids no longer
resolve:

`devcycle:auditing-a-repo`, `devcycle:distilling-learnings`, `devcycle:doctor`,
`devcycle:dreaming-across-sessions`, `devcycle:executing-waves`, `devcycle:fast-path`,
`devcycle:finishing-the-cycle`, `devcycle:onboarding-a-repo`, `devcycle:planning-waves`,
`devcycle:reviewing-code`, `devcycle:reviewing-the-branch`, `devcycle:scoping-interview`,
`devcycle:sweeping-mechanical-changes`, `devcycle:verifying-on-device`.

Five changed identity in the move rather than just location: `scoping-interview` →
`playbooks/scoping-the-request.md`, `fast-path` → `playbooks/taking-the-fast-path.md`, `doctor` →
`playbooks/profiling-sessions.md`, `auditing-a-repo` merged into `playbooks/reviewing-code.md`,
and `dreaming-across-sessions` + `distilling-learnings` merged into
`playbooks/learning-from-sessions.md`.

### Also in this release

- refactor(surface): dissolve `skills/` into path-loaded `playbooks/`
- refactor(commands): collapse the command surface from eight verbs to seven
- refactor(routing): give the command surface one owner (`references/routing.md`) and a gate
- refactor(references): dedup the single-owner reference layer
- test(golden-path): assert the pipeline's wiring across every stage
- ci(workflows): pin runners, gate commit subjects, and scope checkout credentials
- docs: rewrite `DESIGN.md`, `README.md` and `CONTRIBUTING.md` to the shipped surface

This is the first of three cycles restructuring devcycle; the two that follow build on this
surface rather than changing it again.

Entries for 0.11.1 and earlier name the surface as it stood at the time and are left as
written.

## 0.11.1 — 2026-08-05

- ci(release): make main changeable only by checked pull request

## 0.11.0 — 2026-08-05

- feat(dream): add dreaming across sessions (#36)

## 0.10.1 — 2026-08-03

- fix(doctor): forward-fill skill attribution and correct scope docs

## 0.10.0 — 2026-08-03

- feat(devcycle): add onboarding-a-repo and distilling-learnings skills (#31)

## 0.9.2 — 2026-08-01

- perf(devcycle): act on the token audit's cost model, routing, and depth-gate findings (#29)

## 0.9.1 — 2026-07-31

- perf(devcycle): cut orchestrator context depth and delegate inline tool work to subagents (#27)

## 0.9.0 — 2026-07-29

- feat: unify every review surface on shared criteria and one review engine (#25)

## 0.8.1 — 2026-07-29

- docs(changelog): drop Unreleased entries already shipped in 0.8.0 (#24)

## 0.8.0 — 2026-07-28

- feat: add branch-scoped audits, a compact profile-driven pipeline, and sweep routing

## 0.7.0 — 2026-07-25

- feat: add trivial-change fast path plus audit-round triage and review improvements (#18)

## 0.6.1 — 2026-07-24

- fix(cycle): make the command model-invocable and halt for compact/clear at boundaries (#11)

## 0.6.0 — 2026-07-24

- feat(verifying-on-device): drive on-device structural checks with claude-in-chrome (#10)

## 0.5.0 — 2026-07-24

- feat: discover repo/implementation-scoped context docs via graphify-first, index-then-fetch fallback

## 0.4.1 — 2026-07-23

- fix: gitPolicy respects permission and branch push restrictions

## 0.4.0 — 2026-07-23

- feat: auto model selection, first-run config walkthrough, and pipeline composition fixes (#7)

## 0.3.0 — 2026-07-23

- ci: push branch before tag in release job and guard existing tags (#6)
- docs: rewrite README for comprehension (#5)
- feat: harden pipeline guardrails and pin execution strategy (#4)

## 0.2.3 — 2026-07-23

- chore(deps): bump actions/checkout (#1)

## 0.2.2 — 2026-07-23

- docs: add e2e dry-run report and complete install instructions (#3)

## 0.2.1 — 2026-07-22

- docs: fold unreleased 0.1.0 section into the 0.2.0 release notes (#2)

## 0.2.0 — 2026-07-22

- chore: ignore local execution artifacts and Finder metadata
- docs: finalize README and design appendix
- test: full scenario regression pass
- fix(scoping-interview): pin fallback batch shape and handoff stage naming
- docs: add coordinator-added binding checks to plan task 12
- feat: add review-panel and mechanical-sweep workflow scripts
- feat: add executing-waves skill with scenarios and upstream comparison
- feat: add reviewing-the-branch skill with scenarios and upstream comparison
- feat: add scoping-interview skill and cycle/continue commands
- feat: add verifying-on-device skill with scenarios and upstream comparison
- feat: add planning-waves skill with scenarios and upstream comparison
- docs: amend plan interfaces P6/P7/P9 per platform findings
- docs: record platform verification findings
- ci: add validation workflow, redaction guard, and dependabot
- feat: add implementer and read-only reviewer agents
- ci: add release automation (version bump, changelog, tag, GitHub release)
- feat: scaffold plugin and marketplace manifests
- fix: keep plan text clear of the redaction guard's own patterns
- docs: add v1 implementation plan (16 tasks, 8 waves, pinned interfaces)
- docs: add founding design docs and approved implementation spec

### Shipped components

- Skills: `scoping-interview`, `planning-waves`, `executing-waves`, `reviewing-the-branch`,
  `verifying-on-device` (each shipped with a superpowers upstream-comparison memo and a
  scenario-test suite under `tests/scenarios/`)
- Commands: `/devcycle:cycle`, `/devcycle:continue`
- Agents: `devcycle:implementer`, `devcycle:task-reviewer`, `devcycle:red-team-reviewer`
  (read-only tool allowlists on both reviewer agents)
- Workflows: `review-panel.js` (multi-lens branch review), `mechanical-sweep.js` (pilot-first
  bulk edits)
- CI: `validate.yml` (manifest/frontmatter/description-budget/redaction checks on PRs and
  `main`), `bump-version.yml` (conventional-commit-driven semver bump, changelog append, tag,
  and GitHub Release on merge to `main`)
