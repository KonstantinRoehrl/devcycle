# devcycle Plugin — Design

**Status:** Live design, architecture, and convention reference for the `devcycle` plugin — the
current source of truth for how the plugin is structured and why. The frozen 2026-07-22
pre-implementation plan (the migration sequence and author-context sections, kept only for the
record) lives in [`docs/design/historical-2026-07-plan.md`](historical-2026-07-plan.md).

---

## 1. Goal

Restructure the current agent setup (a ~4k-word global `~/.claude/CLAUDE.md` + repo-local skills + personal
memory) into:

1. **`devcycle`** — a public, auto-updating Claude Code plugin implementing the general pipeline:
   rough idea or detailed ticket → interviewed scope → brainstormed spec → wave-based file-disjoint plan →
   subagent execution with TDD and model routing → per-task review → whole-branch multi-lens review →
   on-device verification (structural checks via claude-in-chrome) → PR-ready branch. Repo-agnostic; adapts to any repository.
2. **company in-repo tier** — the existing `agents/` + `Docs/` + `.github/instructions/` structure, formalized
   (NOT packaged as a plugin). Versions with branches, updates via git pull, teammates get it by cloning.
3. **Personal tier** — a slimmed `~/.claude/CLAUDE.md` (~½ page) + plugin `userConfig` values + the memory
   system as learning inbox.

Decisions locked (2026-07-22): public GitHub repo hosting; in-repo form for the company-repo tier; thin overlay on
superpowers (declared dependency, no forking); memory-as-inbox learning (promotion sessions, no /retro
machinery); plugin name **`devcycle`**.

---

## 2. Core Principle & Verified Platform Mechanics

*(The three-tier architecture table that opened this section moved to the trailing
appendix — author context, not part of the plugin.)*

**Core principle: personal policy becomes plugin configuration.** The public plugin ships zero personal policy;
anything that is a trust preference (e.g. "never push") is a typed `userConfig` knob with a conservative default.
Structure over trust: config is checked every run; memory and prose are recalled probabilistically.

Verified mechanics this design relies on (checked against official docs 2026-07-22):

- Plugins ship skills, commands, agents, hooks, MCP/LSP configs, `bin/`, settings; manifest supports
  `dependencies` (semver, auto-install, loads-disabled on unsatisfied) and `userConfig`.
- Cross-marketplace dependency on superpowers requires the target marketplace in
  `allowCrossMarketplaceDependenciesOn` in the plugin's marketplace.json. Dependency
  satisfaction is keyed on `name@marketplace`, so the pin targets `claude-plugins-official`
  (configured by default everywhere) — see `docs/decisions/README.md`, 2026-07-23.
- Auto-update is opt-in per marketplace for non-Anthropic marketplaces; version pinning via `plugin.json`
  `version` (bump per release; omitting it makes every commit an update).
- Team distribution: a repo's `.claude/settings.json` can declare `extraKnownMarketplaces` + `enabledPlugins`;
  teammates are prompted after workspace trust (v2.1.195+).
- Plugin skills are namespaced (`devcycle:skill-name`) — no collisions with repo or personal
  skills. devcycle ships four, `devcycle:write-issue`, `devcycle:triage-issues`,
  `devcycle:open-worktree` and `devcycle:close-worktrees`, as standalone
  helpers only (the 2026-11-22 decision superseding 2026-08-06 in part); orchestration prose still
  lives in `playbooks/`, loaded by path, and a skill's playbook may not use the state file or the
  stage machinery (`scripts/validate.mjs` check 7), so the `devcycle:` ids that resolve are its
  commands, skills and agents (§3). A repo-local skill under `.claude/skills/`, such as
  [`release`](../../.claude/skills/release/SKILL.md), is a second, tracked class: it is not shipped
  and is not held to check 7's one-playbook shape.

---

## 3. Plugin Blueprint

**Five layers, one directory each except L0's and L4's** (restructured 2026-08-06), so a file's layer is readable
from its path and enforceable per-directory rather than by convention:

| layer | directory | holds | rules |
| --- | --- | --- | --- |
| L0 | `commands/` | the eleven slash commands | listed to a user; names are verbs; per-file line budget owned by tests/fixtures/surface-budget.json |
| L0 | `skills/` | on-request standalone helpers | each `skills/<id>/SKILL.md` is frontmatter (`name` = the directory id, `description`) plus a pointer at one playbook with no cycle preconditions; names are verbs; capped by the command line budget |
| L1 | `playbooks/` | orchestration prose | loaded by path, in no roster, no frontmatter; names are gerunds; per-file line budget owned by tests/fixtures/surface-budget.json |
| L2 | `agents/` | typed workers | separately dispatched contexts; names are role nouns; no `model:` in frontmatter |
| L3 | `references/` | shared concepts | exactly one owner, at least one consumer; loaded on demand (§15.1) |
| L4 | `scripts/`, `workflows/` | deterministic engines | anything deterministic lives in this layer; may grow; outside the line budget |
| L4 | `data/` | data files | what a script loads and no prose owns: the run record's schema, read through `scripts/run-record.mjs` |
| L4 | `src/core/` | shared facts | the facts scripts and hooks import; `pure/` holds the modules that run without Node, `claude/` the adapters for what Claude Code writes; imports only itself, `node:` modules and `workflows/lib/platform.js`; outside the line budget |
| L4 | `src/merge/` | merge domain | the merge and after-merge command lines and the modules behind them: the pull request and whether it is ready, a repo's declared steps, the approvals, and the writes it makes; outside the line budget |
| L4 | `src/plan/` | planning domain | planning's own scripts and the modules behind them; what it may import, and the stubs left in `scripts/`: `docs/decisions/README.md`, 2026-12-31 (#605); outside the line budget |
| L4 | `src/execute/` | execution domain | the scripts that run waves, tasks, dispatches, proofs and the unattended driver, and the modules behind them; what it may import, and the stubs left in `scripts/`: `docs/decisions/README.md`, 2027-01-01 (#606); outside the line budget |
| L4 | `src/measure/` | measurement domain | doctor and its parts, the depth probe, the reset rule and its figures, and the scripts that fit or refresh measured data; what it may import, and the stubs left in `scripts/`: `docs/decisions/README.md`, 2027-01-01 (#603); outside the line budget |
| L4 | `src/worktree/` | opening and closing worktrees | the modules behind `scripts/open-worktree.mjs` and `scripts/close-worktrees.mjs`; outside the line budget |

The L1/L2 boundary is a property of how a file is consumed, not a judgment about how much
dispatching a stage does: L1 is loaded into the coordinator's own context, L2 runs as a
separately dispatched context.

```
devcycle/                (public GitHub repo)
├── .claude/CLAUDE.md                 # instructions for an agent working on devcycle's own source
├── .claude-plugin/
│   ├── plugin.json               # name, version (bump per release), dependency on superpowers
│   │                             # userConfig (see §7)
│   └── marketplace.json          # source "./", allowCrossMarketplaceDependenciesOn: ["claude-plugins-official"]
├── commands/                     # L0 — the eleven slash commands; intents mapped in docs/routing.md
│   ├── cycle.md                  # entry: input-maturity triage → stage walk; model-invocable (wrappers can call it)
│   ├── continue.md               # resume from .devcycle/state.md after /clear (see §5)
│   ├── review.md                 # a branch, this repo, or a file set, scoped by argument; starts no cycle (see §15.3)
│   ├── verify.md                 # standalone on-device walkthrough; starts no cycle
│   ├── learn.md                  # sessions + memory → landed doc edits; --preview lands nothing
│   ├── doctor.md                 # standalone token/context/routing profile and config drift; starts no cycle
│   ├── maintain.md               # read-only longitudinal repo-health assessment; starts no cycle
│   ├── onboard.md                # bootstrap tier-2 in a repo; starts no cycle (see §8)
│   ├── stop.md                   # stop a cycle at once, at any stage, and record the position `/devcycle:continue` resumes from
│   ├── reconcile.md              # triage/fix/reply to a PR's review comments; re-enters the branch's cycle when one exists
│   └── merge.md                  # merges a pull request and does what follows; never model-invocable
├── skills/                       # L0 — on-request standalone helpers; validate.mjs check 7 owns their shape
│   ├── write-issue/SKILL.md      # drafts a verified, screened issue; files it only on confirmation
│   ├── triage-issues/SKILL.md    # ranks and clusters a repo's open backlog; never acts on GitHub
│   ├── open-worktree/SKILL.md    # opens a ready worktree for a parallel work item
│   └── close-worktrees/SKILL.md  # shows every worktree and removes the picked ones after saving their own files
├── playbooks/                    # L1 — loaded only as ${CLAUDE_PLUGIN_ROOT}/playbooks/<name>.md
│   ├── scoping-the-request.md    # rough idea → bounded scope; batched AskUserQuestion; nothing assumed;
│   │                             # hands off to superpowers:brainstorming
│   ├── planning-waves.md         # file-disjoint tasks, explicit dependencies, dispatch map, pinned interfaces
│   ├── executing-waves.md        # wave formation, pre-flight, ledger, handoff blocks; one task's steps are references/per-task-cycle.md
│   ├── reviewing-code.md         # the review engine both whole-scope reviews share, and the audit stage (§15.3, §16)
│   ├── writing-the-findings-document.md  # audit runs' and /devcycle:maintain's ranked findings document; never read by branch review
│   ├── reviewing-the-branch.md   # whole-branch gate: spec-compliance layer + the bounded rounds loop
│   ├── receiving-review.md       # standalone reconcile stage: triage a PR's review comments into fixes and replies
│   ├── verifying-on-device.md    # claude-in-chrome structural checks + the human checklist walkthrough
│   ├── merging-a-pull-request.md # check, one question, merge, then closing-out-a-merge
│   ├── closing-out-a-merge.md    # after a merge: base, issues, branches, cycle records and the declared steps
│   ├── finishing-the-cycle.md    # finish stage: acts on git-policy.mjs's effective policy
│   ├── taking-the-fast-path.md   # confirmed-trivial mini-cycle: in-session implementation, one reviewer pass
│   ├── learning-from-sessions.md # observe → propose → confirm → land, one loop (see §8)
│   ├── profiling-sessions.md     # token/context/routing/startup-cost analysis, ranked by impact
│   ├── maintaining-the-repo.md   # longitudinal-health engine behind /devcycle:maintain; wraps reviewing-code
│   ├── onboarding-a-repo.md      # bootstrap tier-2 in any repo (see §8)
│   ├── opening-worktrees.md      # the open-worktree skill's playbook: set up once, create, install, hand back
│   ├── closing-worktrees.md      # the close-worktrees skill's playbook: board, pick, done check, close, report
│   ├── writing-issues.md         # the write-issue skill's playbook: verify, screen, draft, file on confirmation
│   └── triaging-issues.md        # the triage-issues skill's playbook: rank and cluster the open backlog, read-only
├── agents/                       # L2
│   ├── implementer.md            # brief-driven implementer template
│   ├── task-reviewer.md          # per-task reviewer; read-only apart from its own findings file
│   ├── red-team-reviewer.md      # adversarial reviewer; read-only allowlist; single's lens
│   │                             # reviewers and refutation reader
│   ├── spec-reviewer.md          # read-only spec-claims check against live code, before brainstorm's approval question
│   ├── researcher.md             # surveys prior solutions and fact questions for brainstorm, from fetched sources; no shell, no file writes
│   └── on-device-driver.md       # drives claude-in-chrome for the on-device stage, choosing the
│                                 # browser on this computer; the only origin the browser guard below permits
├── hooks/                        # L4 — the hooks that ship (docs/decisions/README.md, 2026-08-20, 2026-09-02, 2026-09-05, 2026-10-07, 2026-10-30)
│   ├── hooks.json                # registers the guards on PreToolUse (browser, destructive-git, stop-guard on every tool, answer-recorder over Write|Edit, and dispatch-guard over Agent), the commit-sensor, process-sensor, leftover-sensor and answer-recorder (over AskUserQuestion) on PostToolUse, the depth-sensor on SubagentStop, process-sensor and proceed-guard on Stop, and the hooks module under modules
│   ├── block-main-thread-browser.mjs  # mid-cycle, or during this session's standalone verify walk, denies browser calls from any origin but on-device-driver
│   ├── stop-guard.mjs                 # while a /devcycle:stop request stands, denies a listed session's tool calls but the ones that finish the stop
│   ├── dispatch-guard.mjs             # at execution, denies an implementer or task-reviewer dispatch that task-dispatch.mjs did not prepare, or on a model it did not route (#676)
│   ├── proceed-guard.mjs              # Stop: blocks a walked session's turn end once after a Continue handoff mark with no --pending mark (#560)
│   ├── answer-recorder.mjs            # PostToolUse(AskUserQuestion): records answers and a hold's decision line; PreToolUse(Write|Edit): guards the record (#543) and applies the read-only agents' write limits (#734)
│   ├── process-sensor.mjs             # PostToolUse/Stop: keeps .devcycle/processes.jsonl, the registry of background work /devcycle:stop reads
│   ├── leftover-sensor.mjs            # PostToolUse(Bash): reports process groups that look leaked to a joined main thread; kills nothing (#395)
│   ├── block-destructive-git.mjs      # denies destructive git from a devcycle agent and, mid-cycle, from any subagent (#165, #732); on the main thread mid-cycle denies git stash (#235), whatever moves a branch or destroys uncommitted work (#732), and a push to a protected branch or one it cannot resolve (P6), and under local-commits-only puts any other push or new pull request to the user, naming its remote and branch, and denies an agent's; under every policy puts a push that can destroy published work to the user, and refuses an unattended session what would be asked (#867); also denies a guarded dispatch an until/while loop or an endless for ((;;)) that sleeps, one bounded by the input it reads aside; also denies a live $(jobs -p) (#395); fails closed (#731)
│   ├── lib/find-state-file.mjs        # the bounded .devcycle/state.md walk the git guard and both sensors key off
│   ├── lib/agent-write-limits.mjs     # where each read-only agent may Write or Edit, which answer-recorder applies (#734)
│   ├── lib/verify-walk.mjs            # reads the per-session marks scripts/on-device-launch.mjs writes for standalone /devcycle:verify walks, for the browser guard (#735)
│   ├── lib/moving-git.mjs             # which git commands move a branch or destroy uncommitted work, the one set the git guard's cycle and driver-lock rules share (#732)
│   ├── lib/missed-proceed.mjs         # the missed-proceed rule proceed-guard applies
│   ├── lib/poll-guard.mjs             # the sleeping-poll-loop check the git guard applies to a guarded dispatch: until/while and an endless for ((;;)), a loop that only reads its input aside (#385)
│   ├── lib/denial-row.mjs             # writes the guard-denial run-record row of each command the git guard denies (#742)
│   ├── lib/read-only-git.mjs          # which git subcommands only read, by option, with the forms of config, remote, reflog and --output (the git guard keeps add -N and git grep -O) (#677)
│   ├── lib/program-text.mjs           # whether a Python or Node program starts processes, and which git commands a text names (#677)
│   ├── lib/row-format.mjs             # the drive band's row shape, ported from cc-statusline — node-free, imported by the hooks module
│   ├── lib/run-context.mjs            # state file → active run → joined session, for the depth-sensor and the module's sink
│   ├── lib/agent-windows.mjs          # the per-run .devcycle/agent-windows/<run>.jsonl: the module's sink appends a subagent's reported context window, the depth-sensor reads it
│   ├── lib/drive-start.mjs            # whether a Bash command is the unattended driver's own start and the user opted in — node-free, imported by the hooks module (#751)
│   ├── workload-sensor.mjs       # PostToolUse(Bash) commit-sensor: re-derives the run's workload record (#139)
│   ├── dispatch-sensor.mjs       # SubagentStop depth-sensor: one agent-depth record and one agent-cost record per finished subagent; holds an implementer that stops before its report; on a released stop marks its dispatch record ended and retires it in the process registry; on Stop holds the live driver's turn while a dispatch works
│   ├── devcycle-mod.mjs          # the hooks module (in-process, no Node): agent-trace observer, stage meter, handoff notification relay, drive band, approval of the driver's own start
│   └── mod-sink.mjs              # the module's Node side: the joined check, agent-trace writes and the window write
├── references/                   # L3 — one owner per convention; enumerated in §15.1
├── scripts/                      # L4 — validate.mjs, dream.mjs, the checkers outside src/, bump-version.mjs
│   ├── leftover-processes.mjs         # the leaked-process-group signature and report the leftover-sensor reads; kills nothing (#395)
├── data/                         # L4 — data files scripts load: the run record's schema
├── src/core/                     # L4 — the shared facts scripts and hooks import; pure/ runs without Node, claude/ reads what Claude Code writes
├── src/merge/                    # L4 — what merging and after a merge read, record and write
├── src/plan/                     # L4 — planning's own scripts, its checkers among them, and the modules behind them
├── src/execute/                  # L4 — the scripts that run waves, tasks, dispatches, proofs and the unattended driver, and the modules behind them
├── src/measure/                  # L4 — doctor and its parts, the depth probe, the reset rule and its figures
├── types/index.d.ts              # the hooks module's $.state contract, which Claude Code finds by this path
├── workflows/lib/                # L4 — the subprocess and platform library scripts/ imports; no workflow
└── README.md                     # pipeline narrative; CHANGELOG alongside
```

Pipeline stages: intake triage (`/cycle`; a confirmed-trivial request short-circuits to fast-path → finish) →
scoping-the-request (rough input only) *or* the audit stage over reviewing-code (audit-shaped input, in place
of scoping — see §15.3) → superpowers:brainstorming → spec → planning-waves → executing-waves
(per-wave: dispatch → implement → review → commit) → reviewing-the-branch → verifying-on-device →
finish per `gitPolicy`.

---

## 4. Blueprint Amendments (source-mined, 2026-07-22)

1. **Deterministic green gate.** The implementer's red→green claim is verified by re-running the task's test
   command (coordinator re-run, or Stop hook on the implementer subagent) before "done" is accepted. Evidence,
   not self-report.
2. **Reviewers structurally read-only.** `task-reviewer` and `red-team-reviewer` declare a `tools:` allowlist;
   `Edit` is structurally absent from both, not merely forbidden by prose. `red-team-reviewer` stays fully
   Write-less (Read/Grep/Glob/Bash). `task-reviewer` was given one scoped `Write` (2026-08-28, issue #107) for
   its own gitignored `.devcycle/findings/<task-id>-round-<n>.md` file only — it remains read-only with
   respect to the working tree and source, and never gets `Edit` or a write path into source.
3. **Skill preloading in briefs.** Implementer dispatches inject TDD + relevant repo-convention skill content at
   dispatch time instead of instructing the subagent to invoke skills itself.
4. **Entry points cannot auto-fire — except `/cycle`, intentionally.** Side-effectful commands and
   `/devcycle:continue` carry `disable-model-invocation: true` so they cannot be silently substituted.
   `/cycle` is a deliberate exception (reversed 2026-07-24): it is model-invocable so a wrapper skill —
   e.g. one that loads/saves tickets around a run — can call the pipeline programmatically.
   The rule itself now lives in `docs/routing.md`, which declares each command's
   `consequence` class and the guard that class requires; `scripts/validate.mjs` fails the build
   when a command's frontmatter disagrees with it. This amendment records why the exception was
   granted, not where it is enforced.
5. **Branch review through one engine, `single`** (see §6) — fresh read-only reviewers plus a refutation reader, resumable through the round directory.
6. **Description-budget release check.** Skill/command descriptions share a finite char budget (check via
   `/context`); verify before each release that devcycle + superpowers + a repo tier fit. (Exact budget
   numbers: verify during implementation.)
7. **Context lifecycle as a first-class protocol** (see §5): handoff blocks, state file, `/devcycle:continue`.
8. **A plan that is mostly a chain can be implemented in one session** (added 2026-12-30, #675). Under a
   `walk=session` drive row execution dispatches no implementer and no task reviewer: the session implements,
   commits each task on its own tests, and runs the plan's gate once at the end. The fresh-context review that
   remains is the branch review, whose first round then runs every lens. Behavior:
   `playbooks/executing-waves.md` § In-session run.

---

## 5. Context Lifecycle

**Principle: files are the state; the conversation is a cache.** Every stage ends by writing its artifact; the
conversation that produced it is then expendable. Each boundary picks the cheapest sufficient action.

Mechanics:

- **Handoff block** — every stage playbook's required final output: artifact paths, pinned carry-overs
  (interfaces, open decisions), and a first line, printed by `scripts/handoff-mark.mjs`, that says whether the user must act.
- **State file** — `.devcycle/state.md`: current stage, artifact paths, branch. `/devcycle:continue`
  re-derives pipeline position from state + ledger + plan, making **clear-and-resume** viable (cheaper and
  cleaner than compaction).

A handoff block's context action takes exactly three values — `Continue`, `Clear + /devcycle:continue`,
`Fresh session`. **`references/handoff.md` owns the table** of boundaries, which rows are fixed and
which the reset rule (`src/measure/reset-rule.mjs`) decides, and the await gate that holds the pipeline at
any action but `Continue`; read it there. This section kept its own copy of that table until
2026-08-06, and the copy had already drifted — a second answer to the same question is worse than one
place to look.

What this costs the user is stops: outside the fixed rows, a boundary stops for a clear only when the
reset rule says so, and each such stop splits the cycle into another session. Compacting is gone as an
action entirely — compaction leaves the expensive part of a context behind, and the measured case was
decisive: the month's most expensive session sat at 39% *after* `/compact` and was still the single
largest line item. Clearing is the only action that actually returns the context, and files already
carry everything the next stage needs.

Bias control at the execution→review boundary lives in the fresh-context reviewers, not in a clear; `references/handoff.md` owns the rule.

---

## 6. Workflows: Deterministic Orchestration

A dynamic workflow is a saved JavaScript orchestration script run by Claude Code's Workflow tool: subagents via
`agent()` composed with `pipeline()`/`parallel()`, schema-validated outputs, resumable
(`resumeFromRunId`), budget- and concurrency-capped. Key property: **code holds the control flow**, so
orchestration discipline stops depending on model judgment in a filling context. devcycle ships none: its
control flow lives in the Node scripts its playbooks call, and `workflows/lib/` is a library those scripts import.

Suitability per stage:

| Stage | Fit | Decision |
| --- | --- | --- |
| Scoping/brainstorm | None — interactive | Never |
| Planning | Marginal | Optional plan-critique panel, not v1 |
| Wave execution | Partial — mutates git state; user checkpoints are valuable | Ledger-based default; hands-off workflow wave mode is a v2 experiment |
| Whole-branch review | **Strong** — read-only fan-out, merge, verify, reconcile | **The `single` engine ships v1** (lens reviewers + refutation reader) |
| Bulk mechanical edits | **Strong** — pipeline over file list, worktree isolation | Not shipped: planned as ordinary wave tasks (#648) |
| Repo research | Good | Optional `repo-research.js`, post-v1 |
| On-device verification | None (human phase) | Never; the claude-in-chrome pre-pass needs no workflow |

`playbooks/reviewing-code.md` § 3 owns the shape of `single`.

---

## 7. userConfig Schema

The options, their values and their defaults are [`docs/configuration/README.md`](../configuration/README.md)
§ All options; `ROSTER` in `scripts/resolve-knobs.mjs` owns them. This section keeps why they are shaped as they are.

- `subagentModel` is one flat string key for the implementer, task-reviewer, branch-review and
  walkthrough roles. The plugin manifest's `userConfig` schema supports no object-valued options,
  so the originally planned `modelLineup` object was not expressible (verified in
  `docs/platform-notes.md` §(a)).
- `subagentModel` defaults to `auto`: `scripts/model-policy.mjs` derives the model per task from
  plan-observable attributes, through the role table in `references/model-policy.json`, and the dispatch script logs the derivation in the ledger. An explicitly configured
  model id is binding — used verbatim, never overridden.
- `onDeviceGate` ships `auto` as its default, and since 2026-10-24 it means
  "pick for me", as on `subagentModel`: it runs the browser driver first, leaving the human the batch of proposed
  verdicts and the `needs-eyes` items (`playbooks/verifying-on-device.md` § The gate).
- Values reach stages through one channel (added 2026-09-29): every entry command except
  `/devcycle:doctor` runs `scripts/resolve-knobs.mjs` with the rendered placeholders and stages
  read the `knobs:` line it prints (`references/config.md` § Knob channel and § Reading a knob in a stage).
- The finishing stage branches on `gitPolicy`: local-commits-only ends with the branch handed back (the author's
  mode); `open-pr` automates push + PR for users who want it.
- Before acting on `push-allowed`/`open-pr`, the finishing stage runs `scripts/git-policy.mjs`,
  which decides the **effective** policy and clamps it to `local-commits-only` for that run — when
  a permission rule denies the push, the branch is the default or an integration branch, or it
  cannot tell. The playbook acts on the script's verdict.
- Model names are config values, not skill prose — they rot otherwise. The tier each role takes is data too: one table, `references/model-policy.json`, which a validate check pins the prose rendering to.
- The finish stage's learn reminder and the `/devcycle:learn` run take no setting: `STALE_AFTER`
  and `CAP` in `scripts/dream.mjs` fix their limits. The finish stage runs `dream.mjs --staleness`
  against the distilling checkpoint's `last-run:` and, when either threshold is crossed,
  surfaces one advisory line suggesting another `/devcycle:learn` pass. `--plan` reports
  `oversized` (sessions past the 50 MB per-session ceiling, skipped without being read —
  `--extract --include-oversized` mines one anyway), `corpusResolution` (`primary` when the project
  slug resolved the corpus, `fallback` when the whole-root scan did), `removedWorktrees` (the folders
  of removed worktrees it includes, and those it leaves out), `beyondCap` (the sessions past `CAP`),
  and the read counters `readSessions` / `readFiles`.
- Once encoded, corresponding personal memories (e.g. never-local-merge-to-dev) are deleted.
- `handoffNotification` (added 2026-10-16) is whether devcycle tells the user that a handoff is
  safe to clear, and that an unattended run stopped for them: `off`, the default; `terminal`, raised
  by the hooks module through Claude Code's own notification channel; `push`, a push notification;
  or `both`. It is read from the cycle's `knobs:` line and takes no `auto`.
- `executionMode` (added 2026-10-13) is how `/devcycle:continue` runs the waves at execution start
  while the cycle has no `drive:` row: `ask`, the default, asks Start unattended or Walk the waves
  manually; `manual` walks them in the session; `unattended` starts the driver with no question,
  recorded `via=knob`, and skips the start confirm on later resumes; a run that stopped for a person
  still asks (decision log, 2026-10-29). Under `ask` and `unattended` a one-wave plan is walked with no question, recorded `via=one-wave` (decision log, 2026-12-23). A recorded row outranks it for the mode (a `via=one-wave` row only while the plan has one wave), and it is `live`, so a mid-cycle change is never knob drift. It takes no `auto`.
- `planningStrategy` (added 2026-11-19) forces how the planning stage drafts: `inline` drafts every task in
  one pass of the planning session, `checkpointed` drafts there in one segment per wave group, and `auto`, the
  default, runs the planning decision table over the task cut. It exists so the planning benchmark can
  compare arms like for like (decision log, 2026-11-19). The arms that drafted through subagents were removed on
  2026-12-30.
- `driveWatch` and `drivePlugins` (added 2026-10-25) shape an unattended run. `driveWatch` is how
  much of it the starting session relays: `end`, the default, only its end, while the hooks
  module's band shows progress; `wave`; or `all`. `drivePlugins` is which plugins its sessions load
  besides devcycle and superpowers: `none`, the default; a comma-separated list of names; or `all`,
  the full surface with MCP servers. Both are `live`, read at each start (decision log, 2026-10-25).

---

## 10. Non-Goals (explicitly rejected)

- **Second plugin for the company repo** — the repo tier is better served in-repo (zero drift, no second repo).
- **`/retro` machinery** — memory-as-inbox + promotion sessions chosen instead.
- **Forking superpowers skills** — thin overlay with declared dependency.
- **RPI "3 specialist planning docs"** — source is promotional, unverified; wave planning covers the substance.
- **Auto-generated lint rules via GitHub App; Opus permission-scanning hook** — unverified community claims.
- **`/goal` evaluator per task** — heavy; the deterministic green gate covers it.
- **Monitors/LSP/themes/bin**, auto-PR bots.

---

## 13. Naming

- Plugin: **`devcycle`** (user decision 2026-07-22; over full-cycle/dev-cycle/idea-to-pr).
- **Commands are verbs, playbooks are gerunds, agents are role nouns.** One exception is
  recorded. `doctor` is justified by `brew doctor` / `flutter doctor` / `npm doctor` — a noun
  every developer already reads as "diagnose this".
- Commands (the user-facing slash commands, seven from 2026-08-06, eight since 2026-08-22,
  nine since 2026-08-26, ten since 2026-10-30, eleven since 2027-01-01):
  `/devcycle:cycle`, `/devcycle:continue`, `/devcycle:stop` (halts a cycle at any stage and records
  where it was), `/devcycle:review`, `/devcycle:verify`,
  `/devcycle:learn`, `/devcycle:doctor`, `/devcycle:maintain` (read-only longitudinal
  repo-health assessment; starts no cycle), `/devcycle:onboard`, `/devcycle:reconcile`
  (triage a PR's review comments into fixes and consented replies; re-enters the branch's
  cycle when one exists), `/devcycle:merge` (merges a pull request after one yes, then what follows and
  the steps the repo declares). `docs/routing.md` maps each
  to the intent it serves and what it may do before its first confirmation.
- Skills (since 2026-11-22): `devcycle:write-issue`, `devcycle:triage-issues`, `devcycle:open-worktree`, `devcycle:close-worktrees` — verbs like commands, each pointing at one gerund playbook (`writing-issues`, `triaging-issues`, `opening-worktrees`, `closing-worktrees`), so a `devcycle:<id>` still never names a playbook.
- Playbooks: verb-first gerunds, listed in §3. They are addressed by path, never as
  `devcycle:<name>`, so a playbook name is never a user-typed string.
- Agents: `devcycle:implementer`, `devcycle:task-reviewer`,
  `devcycle:red-team-reviewer`, `devcycle:on-device-driver`,
  `devcycle:spec-reviewer`, `devcycle:researcher`. The plugin id is not decoration:
  the harness passes `<plugin>:<name>` as a subagent's `agent_type`, which is the spelling the
  browser guard's allowlist must carry (`docs/platform-notes.md` § (e)).
- Hooks: ten settings hooks and one hooks module — four guards, `block-main-thread-browser`, `block-destructive-git`, `stop-guard` and `dispatch-guard`, named for
  what they deny rather than whom they guard (the git guard was `block-reviewer-git-write` until it
  grew past reviewers, #235); a stop-time guard, `proceed-guard`; and four sensors, `workload-sensor`, `dispatch-sensor`, `process-sensor` and `leftover-sensor`, named for
  what they watch rather than for the record they write; and a recorder, `answer-recorder`, named for what it does, which also applies the read-only agents' write limits because it already runs on every `Write` and `Edit`. They are the only surface components not
  loaded by a command: each fires on a matched tool call or when a subagent or a
  turn stops, instead (`docs/README.md` § Hooks). The hooks module, `devcycle-mod`, is named for the plugin it serves
  rather than one behaviour, since it observes, displays and approves the unattended driver's own start; its Node side is `mod-sink`.

## 15. Compaction — the reference layer, the native engines, and the audit stage (added 2026-07-26)

### 15.1 The reference layer: one owner per convention

`references/` holds plain markdown files, each the sole owner of one cross-cutting
convention; each file and what it owns is enumerated, one line apiece, in the
[references index](../../references/README.md).

A consumer names one — "Read `${CLAUDE_PLUGIN_ROOT}/references/<name>.md` and follow it" —
and does not restate its content.

**Why.** These conventions are needed by most stages, so before this each playbook carried its
own copy of them. Copies drift: a fix to branch discipline had to be found and reapplied in
every file that mentioned it, and any one that was missed became a second, contradictory
answer to the same question. The copies also cost context on every load, in a plugin whose
whole premise is that context is the scarce resource.

The invariant that makes it work is stronger than "add a pointer": **a file that consumes a
reference names it and deletes its own prose on the subject.** A pointer added next to a
retained restatement leaves two owners, which is worse than one bad owner — the reader now
has to decide which is authoritative. What stays in a playbook is only what is unique to that
stage. `scripts/duplication-check.mjs` is the mechanized form of this invariant.

These files are addressed only by path. They carry no frontmatter, are never invoked by
name as `devcycle:<something>`, and take no share of the description budget §4.6 tracks —
they cost nothing until a playbook in flight names one and reads it. Since 2026-08-06 the
playbook layer works the same way (§3), so `commands/` alone spends the description budget.

Since 2026-10-02 that cost-on-demand promise holds by mechanism rather than by habit. A prefixed
path is a read and a bare path names an owner — the citation grammar in the
[references index](../../references/README.md#citation-grammar) — and `scripts/validate.mjs`
check 26 enforces it. `references/stages.json` carries the stage dispatch, so a command reaches a
stage's entry through `scripts/stage-entry.mjs` and opens `resume.md` only when that lookup fails.
Since 2026-10-10 a step that executes one section of a reference loads only that section, through
`scripts/read-section.mjs`, and check 15 counts only that section's bytes.
`scripts/context-report.mjs` reports each command's and playbook's refs-only and all-hops closures.
Every entry point's closure (command, playbook, agent or skill), and every reference read by at least
eight files, carries a byte ceiling that only a recorded decision moves, in either direction.

### 15.2 Native planning and execution engines

`planning-waves` and `executing-waves` run devcycle's own engines and load no upstream planning
or execution skill. `planning-waves` carries the plan location, scope check, right-sizing, step
granularity, templates, and self-review inline; `executing-waves` carries its own brief-slicing,
file handoffs, and review/fix loop.

Brainstorm and diagnosis run upstream: `superpowers:brainstorming` and
`superpowers:systematic-debugging` are used unmodified, so the dependency on superpowers is real.

§10's no-forking non-goal is about upstream's *files*, and in that sense it holds: nothing
under superpowers is edited. What the native engines do is narrower and worth stating plainly —
they inline the planning and execution mechanics with devcycle's overrides already folded in, so
the skill that runs is the whole instruction rather than a delta on top of a general one. Some of
that inlined text tracks upstream's wording closely where devcycle had no quarrel with it (plan
location, task right-sizing); the goal was never to say those things differently, only to say
them once, in the place that runs. That carries a real cost: those passages are now a second copy
that upstream revisions will not reach on their own, so an upstream change has to be diffed in
deliberately instead of inherited.

**Why inline rather than overlay.** An overlay pays for a general skill's full prose on every
run to then override most of it, while the native engines deliver the same behavior in less
context.

### 15.3 The audit stage

Triage's maturity axis gained a third verdict: **audit-shaped** input ("audit X", "review
the repo for Y" — an assessment of existing code rather than a change to it) routes to the
**audit** stage, which runs *in place of* scoping. `playbooks/reviewing-code.md` establishes
what is wrong before anything is designed; the findings the user selects become brainstorm's
explored context, and the walk continues normally. This is the same ordering rule §3's
diagnosis stage follows for bugs — you cannot spec a fix for a problem nobody has
established. A cycle where the user selects nothing closes at the report.

Two properties carry the stage:

- **Criteria are interviewed for, never chosen.** A sweep against criteria the auditor
  picked measures the repo against the auditor's taste, not the user's priorities. The
  interview proposes a criteria set derived from a shallow orientation pass — a user handed
  a proposal corrects it in one turn, a user handed a blank menu has to invent one — and
  then hard-stops exactly as `scoping-the-request` stops: no research, no draft findings until
  the user has replied.
- **No `file:line`, no finding.** The evidence discipline `red-team-reviewer` applies to
  review claims applies to audit claims. A suspicion that cannot be pointed at in a file
  does not appear in the document at all, and a coverage statement names what was not read,
  so a partial audit cannot read as a complete one.

The interview and the evidence rule are fixed.

`/devcycle:review` exposes the same playbook standalone — over a branch, this repository, or a
file set, per its argument — and is deliberately **not** a pipeline
stage: it neither creates nor requires `.devcycle/state.md`, leaves any in-flight cycle's
state file untouched, emits no handoff block, and ends at the findings document. Turning a
finding into work is a separate, explicit call — `/devcycle:cycle <request>` naming that
finding. The reason is the same as §4.4's: an entry point that chains onward takes the
selection decision away from the user.

## 16. Shared review criteria (added 2026-07-29)

The audit and the whole-branch review were two implementations of one idea, and each held
what the other lacked. The audit owned the criteria — stack-derived, precedence-ranked,
externally sourced — but verified findings in prose. The review owned the machinery — lens
fan-out, per-finding refutation, dedup, ranking — but measured against three charters
hardcoded in JavaScript that no repo convention informed. Severity was spoken four different
ways across five surfaces.

**Two references, split by axis.** `quality-criteria.md` owns *what you measure against*;
`findings.md` owns *how you report what you found*. The split is not cosmetic: the consumers
differ. `planning-waves` needs only the first, `task-reviewer` needs only the second, and the
two whole-scope reviews need both. One combined file would force every consumer to load both
halves — the cost §15.1 exists to avoid.

**One shared engine.** `playbooks/reviewing-code.md` owns what both whole-scope reviews
share: lens construction from the criteria, the risk line, the fresh-context rule, and merge → verify → rank. `playbooks/reviewing-the-branch.md`
stays a separate file because its stops, outputs and lifecycle genuinely differ — it enumerates
a spec and runs a bounded rounds loop, where the audit interviews for criteria and stops for a
user selection. *(Amended 2026-08-06: the audit's own two steps — the criteria interview and the
findings document — moved into `reviewing-code.md` as sections marked "audit runs only", so the
audit is no longer a separate file. The branch review's separation is unchanged. Amended
2026-10-02: the findings document moved again, into `playbooks/writing-the-findings-document.md`,
so the branch-review stage — which delegates to `reviewing-code.md` in full — no longer loads it.
Amended 2026-12-31: the criteria interview and the rules for a branch that is not the user's own moved
into `references/audit-run.md` for the same reason.)*

**Blocking is derived.** Severity is `critical` / `high` / `medium` / `low`, and blocking
means a `critical` or `high` finding, `verified` or `suspected`; a refuted one does not
block. It is not a separate field a reviewer can set independently. Before this,
`reviewing-the-branch` gated on "blocking findings" without defining the word; the gate
is now stricter and predictable. Deliberately: a vocabulary that can be bargained with makes
every verdict built on it unreadable.

**The knowledge reaches forward.** The criteria catalog was the best statement in the repo of
what good code looks like, and it was readable only by the audit — i.e. only after the code
was written. `planning-waves` now derives a `## Quality Constraints` section from it, filtered
to the confirmed scope, and `executing-waves` splices each task's own constraint lines into
that task's brief. An implementer is told up front what the audit would later flag it for,
and no brief carries the whole catalog.

**One engine for a ref or a file set.** The review takes a `scope` that is either a ref or a file
list, an optional `specPath`, and caller-built lens charters. That is what lets the audit use
the same machinery over a file set that the branch review uses over a diff. Its read-only
guarantee and its "unverified findings are marked, never dropped" contract are unchanged.

---

## 17. Description-sufficiency contract (added 2026-08-03, rescoped 2026-08-06)

Every **command's** frontmatter `description` must be sufficient **on its own** — without its
body — for a model to correctly decide invoke-or-not. This is distinct from the
length-*budget* check §4.6 already runs (`scripts/validate.mjs`'s 6000-char total ceiling
across `commands/`): that check asks whether the descriptions are short enough; this one asks
whether each is complete enough. The need is sharper now that a consuming `CLAUDE.md` carries
zero restated trigger-condition prose per the migration rule (§12) — the description is the
*only* signal a model sees before deciding whether to read the body at all.

The contract used to cover skills. It covers commands because, since 2026-08-06, commands are
the only files with frontmatter: playbooks are loaded by path and carry no description at all
(§3), so nothing but a command can be selected by description. `docs/routing.md` carries
the same information in prose a human reads, and `scripts/validate.mjs` fails the build when a
command is absent from it — and, since 2026-09-05, when a description names one of the
consequence classes `read-only`, `side-effectful` or `confirm-first` while the routing table
assigns that command a different one. So, on top of the presence check and §4.6's
length budget, CI mechanizes two *routing* properties of a description: that the command it
describes is on the routing surface at all, and that any consequence it claims there is the one
the table assigns.

Completeness is not among them, and the rest stays a review-time convention, deliberately not a CI
gate: judging whether a description is complete enough needs a model, and no model credential is
available to GitHub Actions. A new or materially-changed command's description is written against
the intents in `routing.md` and checked by the reviewer of the change. The prose scenario harness that formerly held this as a
`description-sufficiency` test type was retired 2026-08-06 — see `CONTRIBUTING.md` and the
decision log.

## 18. Learn-corpus planning cost (added 2026-09-09)

`/devcycle:learn`'s corpus planning used to read every transcript under `~/.claude/projects`
before deciding which sessions to mine, so its cost scaled with sessions ever created rather
than sessions mined. The 2026-09-09 hardening split planning into a metadata-only ranking pass
and a bounded read pass, streamed transcripts record by record, bounded the whole-root fallback
scan, and capped the corpus with a fixed session cap (§7). What keeps those bounds from eroding is a
seam, not a benchmark: `planCorpus` takes its `gitRunner`, `statFile` and `reader` as injected
parameters, so a test counts the subprocesses a plan spawns, the stat calls its ranking pass makes,
and the content reads of its read phase. The injected reader reaches no further: the whole-root
fallback identifies a session's repo through `sessionRepoMatches`'s own default reader, so that
scan's per-transcript read is off the count. A resource bound asserted any other way is not
asserted at all.

A run also reports its own cost: `readSessions` and `readFiles` count what the second,
content-reading phase opened, and `corpusResolution` names whether the corpus came from the repo's
own project slug or from the whole-root fallback scan. Neither counter covers the resolve scan that
precedes the read phase, which is where the fallback path's remaining cost sits. `--plan` also
persists the corpus it resolved to `<git-toplevel>/.devcycle/dreaming/corpus.json`, so `--extract`
reaches a session's files without repeating the resolve; an entry naming a transcript that has
since disappeared is re-resolved live rather than trusted. Per-run wall-clock, RSS and subprocess
figures are not kept here — `CONTRIBUTING.md` § "What belongs in `docs/`" routes them.

The corpus also covers worktrees git no longer lists (#890). Two sources name them, and neither opens
the machine's transcripts: the worktree record, which a plan and the start of a run write, and the
session hashes in the repo's own run records, matched against file names. One transcript is opened per
folder found the second way, up to its first `cwd`.

**What this does not prove.** No OOM was reproduced, before or after. The link between these
mechanisms and the reporter's specific crash remains inferred, not established: the change
removes an unbounded input to memory and I/O, which is a reason to expect the crash cannot
recur for that cause, not a demonstration that this cause produced it. `docs/known-issues.md`
records the paths that stayed unbounded.

---

## 19. Promises (added 2026-12-19)

These are the promises every overhaul step (#597–#608) is checked against, agreed in #596.

Each promise carries indented child lines, one per clause, in one of two forms. A guard line names a unit test and the rule whose removal that test must notice: ``<id> guard `tests/unit/<file>.test.mjs` "<test name>" remove <kind> `<target>` in `<path>` ``, where the id is `P<n>` with an optional letter and `-<word>` parts, and the kind is `section` (the target is a heading line verbatim) or `lines` (the target is a regular-expression source, and every line it matches goes). A guard names the lines that decide its clause: `file` is refused, and so is a removal that breaks the test's import, because either turns every test in the file red whatever it asserts. A removal that only breaks the code proves nothing either; refused are one that breaks its file's syntax, one that leaves no code in its file, and one after which a script the test runs as a subprocess dies uncaught on a name or export the removed lines mention. Still counted as proven: a crash the script or hook catches itself, a lost name reached by an in-process call, a lost method or namespace export (a `TypeError`), and a removed entry call that leaves a script doing nothing. An eval line names an authored case under `evals/` that no script runs: ``<id> eval `evals/<case>` (authored, never run)``. `node scripts/ablate.mjs --promises` proves each guard: its test passes on the unmodified checkout and fails once the rule is removed in a copy, and it lists the eval cases as unverified. A promise with no child line, a line of neither form and a repeated id are errors.

- **P1** One command turns a request of any maturity into a reviewed, tested change on its own branch.
  - `P1-routing` guard `tests/unit/golden-path.test.mjs` "cycle.md itself routes every stage in its enum to a playbook that exists" remove lines `^  "planning": \{ "entry"` in `references/stages.json`
  - `P1-branch` guard `tests/unit/branch-names.test.mjs` "the integration branches are protected in any repo" remove lines `^  if \(INTEGRATION_BRANCHES\.includes\(name\)\) return true;$` in `scripts/branch-names.mjs`
- **P2** The user decides at gates: questions come in batches, the spec and plan need approval, and no verdict is acted on unasked. A request may hand triage and the spec, never the plan, to the agent for one cycle (#722).
  - `P2a-batched` eval `evals/p2a-batched-questions` (authored, never run)
  - `P2b-approval` guard `tests/unit/spec-claims.test.mjs` "specApproval: null without the annotation, current while the hash matches, stale once the spec changes (#541)" remove lines `^  if \(!sha8\) return null;$` in `src/plan/spec-claims.mjs`
  - `P2b-delegated` guard `tests/unit/spec-claims.test.mjs` "approve --delegated is refused without a standing delegation and once brainstorm is over (#722)" remove lines `^    if \(delegationOf\(text\) !== "standing"\)` in `src/plan/spec-claims.mjs`
  - `P2c-approval` guard `tests/unit/spec-claims.test.mjs` "executionRefusal: every cycle with a plan needs the user's approval of it, until its run has started (#833)" remove lines `^  if \(!/\^\[0-9a-f\]\{8\}\$/` in `src/plan/spec-claims.mjs`
  - `P2c-delegated` guard `tests/unit/spec-claims.test.mjs` "executionRefusal: a delegated cycle needs the user's plan approval and a current spec approval (#722)" remove lines `^  if \(!/\^\[0-9a-f\]\{8\}\$/` in `src/plan/spec-claims.mjs`
  - `P2b-entry` guard `tests/unit/stage-entry.test.mjs` "planning is refused while the spec has no approval" remove lines `^\s+return .planning needs an approved spec` in `scripts/stage-entry.mjs`
  - `P2c-plan` guard `tests/unit/golden-path.test.mjs` "planning hands off through the reset rule; references/drive.md's start path starts, watches and stops the driver" remove section `## Handoff — required final output` in `playbooks/planning-waves.md`
  - `P2d-verdict` guard `tests/unit/golden-path.test.mjs` "commands/triage-confirmation — triage confirms its verdicts through AskUserQuestion" remove section `## Triage the input` in `commands/cycle.md`
  - `P2d-hold` guard `tests/unit/task-commit.test.mjs` "a matching decision line with no recorded answer is a usage error, so a hand-appended line unlocks nothing" remove lines `^\s+if \(!narrowingAnswered\(|^\s+throw new UsageError\(.a narrowed gate needs a recorded answer` in `src/execute/task-commit.mjs`
- **P3** Files are the state: a cycle survives /clear, crashes and plugin updates, and resume redoes and overwrites nothing finished.
  - `P3a-clear` guard `tests/unit/resume-check.test.mjs` "passes when stage is valid and every named artifact exists" remove lines `^  if \(isUnset\(word\) \|\| word\.startsWith` in `src/core/pure/state-field.mjs`
  - `P3b-crash` guard `tests/unit/task-commit.test.mjs` "a crash between the commit and its proof: the re-run proves the trailer commit, then only appends" remove lines `if \(touched\.every\(\(p\) => files\.has\(p\)\)\) return sha;` in `src/execute/task-commit.mjs`
  - `P3c-update` guard `tests/unit/cycle-format.test.mjs` "the migration list has no gaps from 0 to the current format" remove lines `from: 1, to: 2, renames` in `scripts/cycle-format.mjs`
  - `P3d-redo` guard `tests/unit/plan-resume.test.mjs` "interrupting after group 1 and resuming from disk reaches the uninterrupted position and a byte-identical plan" remove lines `^    while \(groupsDone\.includes\(nextGroup\)\) nextGroup\+\+;$` in `src/plan/plan-resume.mjs`
  - `P3e-overwrite` guard `tests/unit/cycle-format.test.mjs` "a failed write restores from the backup, and a re-run reuses that backup" remove lines `^    if \(!existsSync\(held\)\) \{$|^    \} else if \(readFileSync\(held|^    else kept\.push\(name\);$` in `scripts/cycle-format.mjs`
- **P4** Evidence over claims: test-first, captured gate evidence, fresh-context reviewers.
  - `P4a-test-first` guard `tests/unit/evidence-completeness-check.test.mjs` "a red-green report whose Before capture exited 0 fails" remove lines `^\s+"evidence-completeness-check: red-green report's Before capture exited 0` in `scripts/evidence-completeness-check.mjs`
  - `P4a-tests-ran` guard `tests/unit/evidence-completeness-check.test.mjs` "an exit-0 after capture in which no test ran is refused" remove lines `^  refuseRunWithoutTests\(afterPath` in `scripts/evidence-completeness-check.mjs`
  - `P4b-evidence` guard `tests/unit/task-commit.test.mjs` "a red gate on a clean tree is the task's own: gate-fail, no commit, culprit and conformance=fail rows" remove lines `^  if \(!undoCommit\(root, ctx\.branchName, sha\)\) return` in `src/execute/task-commit.mjs`
  - `P4b-early` guard `tests/unit/task-commit.test.mjs` "a file changed after the early proof started is proven again, on what was committed" remove lines `^  run\.tree === tree &&$` in `src/execute/early-proof.mjs`
  - `P4c-fresh` guard `tests/unit/task-commit.test.mjs` "a commit is refused unless the task's latest verdict is an open accept: not after a red gate, not with no accept" remove lines `^\s+if \(blocker\)$|^\s+throw new UsageError\(.task \$\{task\} has no open accept` in `src/execute/task-commit.mjs`
  - `P4c-brief` eval `evals/p4c-reviewer-brief` (authored, never run)
- **P5** Execution can run unattended and stops at the first thing needing the user.
  - `P5a-unattended` guard `tests/unit/wave-setup-drive.test.mjs` "drive mode: only a session holding the live driver's token drives; not opted in, and every gate a stop" remove lines `^  if \(drive && !holdsDriveToken\(|^    return stop\("no-driver",` in `src/execute/wave-setup.mjs`
  - `P5b-stops` guard `tests/unit/wave-setup.test.mjs` "format: a driven session migrates under its own driver, and a driven question stops needs-user" remove lines `^\s+if \(settled\.status === "question" && drive\) return stop\("needs-user"` in `src/execute/wave-setup.mjs`
  - `P5b-driven` eval `evals/p5b-driven-asks-nothing` (authored, never run)
- **P6** Git safety: work is never destroyed, main is never pushed, and git and doc policy come from settings; under `local-commits-only` a push you ask for is put to you first, and so is, under every policy, a push that can destroy published work.
  - `P6a-destroy` guard `tests/unit/golden-path.test.mjs` "the git guard is registered on PreToolUse over Bash" remove lines `block-destructive-git\.mjs` in `hooks/hooks.json`
  - `P6b-main` guard `tests/unit/block-destructive-git.test.mjs` "main thread may not push to a protected branch while a cycle is active" remove lines `if \(why !== null\) return denyReason\(""` in `hooks/block-destructive-git.mjs`
  - `P6c-git-policy` guard `tests/unit/git-policy.test.mjs` "a Bash(git push:*) deny in the project settings clamps to local-commits-only" remove lines `reasons\.add\(REASONS\.deny\);$` in `scripts/git-policy.mjs`
  - `P6d-doc-policy` guard `tests/unit/resolve-knobs.test.mjs` "an all-unset invocation resolves every knob to its standard fallback, nothing explicit, no warning" remove lines `key: "docTrackingPolicy"` in `scripts/resolve-knobs.mjs`
  - `P6e-fail-closed` guard `tests/unit/block-destructive-git.test.mjs` "Claude Code blocks the call when the guard itself fails or times out" remove lines `"onFailure": "block"` in `hooks/hooks.json`
  - `P6f-ask-first` guard `tests/unit/block-destructive-git.test.mjs` "under local-commits-only a push or a new pull request asks the user, and is denied to an agent (#732)" remove lines `^\s+return \{ decision: "ask",` in `hooks/block-destructive-git.mjs`
  - `P6g-published` guard `tests/unit/git-guard-text-and-pushes.test.mjs` "a push that can destroy published work asks the user, and names what is lost (#867)" remove lines `^\s+if \(byPolicy \|\| loss !== null\) toConfirm\.set` in `hooks/block-destructive-git.mjs`
- **P7** Cost honesty: devcycle measures its own token cost. Learning from its sessions is on watch: if no lesson promotion lands by 2027-03-01, learning is cut to the journal, doctor's "did it hold" check and `--lessons`/`--match` delivery.
  - `P7a-cost` guard `tests/unit/dispatch-sensor.test.mjs` "a finished subagent leaves one agent-depth row with its final depth" remove lines `^    "--tokens", String\(stats\.depth\)` in `hooks/dispatch-sensor.mjs`
  - `P7b-watch` guard `tests/unit/doctor-report.test.mjs` "the previously-promoted section renders every verdict word from the engine scoreboard" remove lines `^  section\("## Previously promoted` in `src/measure/doctor-report.mjs`
- **P8** Standalone tools: review, verify, reconcile, maintain, doctor, onboard, write-issue, triage-issues, open-worktree, close-worktrees. The assessment is review's `mode:assess` today; from #602 it moves into maintain, whose scope question decides whether it runs, and #602 updates this promise.
  - `P8-roster` guard `tests/unit/validate.test.mjs` "check 38: a shipped skill missing from P8 fails" remove lines `^    for \(const id of skillIds\)$|^\s+if \(!listed\.includes\(id\)\) fail\(` in `scripts/validate-checks.mjs`
  - `P8-phrasing` eval `evals/p8-natural-phrasing` (authored, never run)
- **P9** Repo-agnostic, built on unmodified superpowers.
  - `P9-agnostic` guard `tests/unit/redaction-check.test.mjs` "still flags a deny-listed term, read from the hashes file" remove lines `^  for \(const token of tokensOf\(text\)\)$|^\s+if \(denied\.has\(sha\(token\)\)\) errors\.push` in `scripts/redaction-check.mjs`
  - `P9-superpowers` guard `tests/unit/validate.test.mjs` "check 39: a manifest without the superpowers dependency fails" remove lines `^  if \(!\(Array\.isArray\(plugin\.dependencies\)|^\s+fail\('plugin\.json: dependencies must hold an entry named "superpowers"` in `scripts/validate-checks.mjs`

---

## 20. Compatibility (added 2026-12-19)

This is what a release must still accept from files an older version wrote; it serves P3.

1. **Retired settings.** A value Claude Code still stores for a retired setting is ignored silently: no notice and no refusal. How a setting is retired: [CONTRIBUTING.md § Changing a cycle's on-disk format](../../CONTRIBUTING.md#changing-a-cycles-on-disk-format).
2. **Running cycles.** State files and ledgers keep their format until a change alters their shape; that change raises the format and ships its migration in the same PR, so a cycle started on an older version resumes after the update. Mechanism: the same CONTRIBUTING.md section; what the row means: [references/resume.md § The format row](../../references/resume.md#the-format-row).
3. **Script paths.** An entry script may be renamed or moved; its old path keeps a forwarding stub, so plans, briefs and ledgers written by older versions still run. Every stub stays until #608, which removes them all in one release whose format migration rewrites old script paths in a cycle's plan, ledger and saved briefs. A brief naming an absolute versioned cache path resolves in that older cached copy, which a stub neither reaches nor needs to reach ([docs/platform-notes.md](../platform-notes.md) § (m)). The first step that moves a script writes the stub mechanism into CONTRIBUTING.md.
4. **Old run records.** Readers accept missing and retired fields and never rewrite a record: [references/ledger.md § The run record](../../references/ledger.md#the-run-record).
