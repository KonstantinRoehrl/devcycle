# devcycle

A Claude Code plugin that turns a one-line feature, bug, or refactor description into a
verified, reviewed implementation on its own git branch. You type one command; devcycle asks
clarifying questions to scope and brainstorm the work, designs a spec with you (an independent
reviewer checks its claims against your code before you approve it), plans it as parallel tasks,
and implements them test-first with subagents running in parallel. It reviews the finished
branch against the spec and — when the change is visible on screen — launches the app and drives
it through claude-in-chrome first: what a browser can confirm structurally is checked off, what
it can only observe comes back as proposed verdicts you confirm in one answer, and only how it
looks and feels is asked item by item, since that verdict is yours, not a script's. A branch
with nothing on screen skips that stage.

Beyond building the change, devcycle closes the loop around a pull request: it reads a PR's
review comments and reconciles them into the right fixes and consented replies. And it
benchmarks its own runs and learns from past sessions, its learning report carrying a per-period
ledger that nets win savings against culprit cost, and a routing advisory that measures what each
model actually cost per accepted task — so the pipeline gets better the more you use
it.

Policy — what it may do with git, which models it runs — is configuration, not something you
re-explain each session. devcycle is built entirely on the [superpowers] plugin (a required
dependency): superpowers is the toolkit, devcycle is the guide for using it as a repeatable
pipeline. Brainstorming and debugging are upstream's, unmodified; devcycle adds the stages,
gates, and mechanics around them, and always runs planning and execution on its own compact
native engines. When others have likely solved your problem, or the design rests on facts
from outside your repo, brainstorm looks at how others solved it once it has its own approaches,
tells you so in one line, lets you stop it, and records in the spec what the research changed or
confirmed.

## Where to start

```mermaid
---
title: devcycle — where to start
accDescr: Command-level map of devcycle's ten slash commands. /devcycle:onboard scaffolds a new repo before the first cycle; /devcycle:cycle runs the guided pipeline through Scope/Design, Plan, Build, Review, and Ship; /devcycle:stop halts a running cycle at any stage and records where it was; /devcycle:continue resumes a stopped cycle; /devcycle:review, /devcycle:doctor, /devcycle:verify, /devcycle:learn, /devcycle:maintain, and /devcycle:reconcile each run standalone at any time; and two skills, write-issue and triage-issues, run on request in any repo.
---
flowchart LR
    CYCLE(["/devcycle:cycle"]):::tool
    CONT(["/devcycle:continue"]):::tool
    STOP(["/devcycle:stop"]):::tool
    ONBOARD(["/devcycle:onboard"]):::tool
    REVIEWCMD(["/devcycle:review"]):::tool
    DOCTOR(["/devcycle:doctor"]):::tool
    VERIFY(["/devcycle:verify"]):::tool
    LEARN(["/devcycle:learn"]):::tool
    MAINTAIN(["/devcycle:maintain"]):::tool
    RECONCILE(["/devcycle:reconcile"]):::tool

    ONBOARD -. "first, in a new repo" .-> CYCLE
    CYCLE --> SCOPE["Scope / Design"]:::stage
    SCOPE --> PLAN["Plan"]:::stage
    PLAN --> BUILD["Build"]:::stage
    BUILD --> REVIEW["Review"]:::stage
    REVIEW --> SHIP["Ship"]:::stage

    CONT -. "resumes wherever the cycle stopped" .-> PLAN
    STOP -. "halts a cycle, which continue resumes" .-> CONT

    REVIEWCMD -. "standalone, anytime" .-> SHIP
    DOCTOR -. "standalone, anytime" .-> SHIP
    VERIFY -. "standalone, anytime" .-> SHIP
    LEARN -. "standalone, anytime" .-> SHIP
    MAINTAIN -. "standalone, anytime" .-> SHIP
    RECONCILE -. "standalone, anytime" .-> SHIP

    classDef stage fill:#EEEDFE,stroke:#534AB7,color:#3C3489;
    classDef tool fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-dasharray:5 5;
    classDef structural fill:#F1EFE8,stroke:#5F5E5A,color:#444441;
```
Command-level only — for stage internals, see `docs/pipeline/`.

Those ten commands and two skills — `write-issue` and `triage-issues`, which run when you ask for
an issue to be written or the backlog triaged — are devcycle's entire surface; everything else it
ships is machinery they load. The full stage-level pipeline is in [`docs/pipeline/`](docs/pipeline/README.md).

Two of the standalone commands form a review write-back path around a pull request:
`/devcycle:review` **produces** a ranked findings document and can **file** those findings back
onto an open PR, and `/devcycle:reconcile` **responds** to a PR's own review comments — triaging
them into fixes and consent-gated replies. Both post through one shared comment-body shape, so
what Claude files and what it replies look the same on the PR. Run on the whole repository with
`mode:assess`, `/devcycle:review` assesses it instead of auditing it: which features, settings,
rules and instructions have earned their place, and how well each part works, judged from the whole
repository down to the smallest part worth a separate verdict. Only if you pick
slices at its interview are the findings also grouped into one-cycle tickets that name any open
issue they match.

The two skills work in whichever repo you are in: `write-issue` drafts a verified, screened issue
in the repo it belongs to and files it only on your confirmation, and `triage-issues` turns a
repo's open backlog into a ranked, clustered report, verified on the up-to-date base, without ever
acting on GitHub (a rerun, via `carry`, keeps unchanged issues' ranks and cluster ids and scans every issue for a landed fix); it also answers lookups (`show`) against its last report from any worktree of the
repo. `triage-issues` shares `/devcycle:maintain`'s issue-folding pipeline; `write-issue` checks its claims against the code.

Contributors will find one more skill tracked in this repo, `.claude/skills/release/`; it is for maintaining devcycle and is not installed (see [`CONTRIBUTING.md`](CONTRIBUTING.md#releasing)).

- [Install](#install)
- [Use](#use)
- [Troubleshooting](#troubleshooting)
- [Go deeper](#go-deeper)

## Install

```
claude plugin marketplace add KonstantinRoehrl/devcycle
claude plugin install devcycle@devcycle
```

devcycle depends on the [superpowers] plugin. Installing devcycle installs it
automatically from the official Claude Code plugin directory; afterwards
`claude plugin list` shows both `devcycle` and `superpowers` as enabled.

Requires Claude Code 2.1.354 or later, the first release that runs Sonnet 5.6, which devcycle picks for
unattended sessions and for the first attempt at each planned task. On an earlier release its hooks module also stays off.

devcycle's hooks and scripts run on [Node.js](https://nodejs.org/), so `node` must be on the `PATH` Claude Code starts with. Without it every Bash call is blocked in every project where the plugin is enabled, because the hook that stops destructive git commands blocks a call it cannot check.

On Windows, devcycle also needs [Git for Windows](https://gitforwindows.org/): its commands run in the Bash tool, the on-device stage launches the app through Git for Windows' `sh`, and stopping or listing processes uses its `ps` and `kill`. When devcycle cannot find one of them, it stops and names the missing tool; set `CLAUDE_CODE_GIT_BASH_PATH` to Git for Windows' `bin\bash.exe` if it is installed somewhere unusual.

CI tests every change on two exact Claude Code versions, the floor above and a current release, both
declared in `.github/claude-code/package.json`. The daily canary opens a bump PR into `dev` when a
newer release passes, and when one breaks devcycle; see
[`CONTRIBUTING.md` § Before opening a PR](CONTRIBUTING.md#before-opening-a-pr).

**What the hooks module can see.** Besides its settings hooks, devcycle ships a hooks module
(`hooks/devcycle-mod.mjs`) that Claude Code runs in-process: it sees your sessions' prompts, tool
calls and tool results, it is not sandboxed, and `claude plugin validate <plugin directory>` lists
every hook it registers and every engine call it makes. In every session it looks for a
`.devcycle/state.md` in the working directory or a parent; where that file names an active run, it
runs a short Node check (`node hooks/mod-sink.mjs check-joined`) to learn whether this session
joined the run. Beyond that it acts only in a session that joined an active devcycle run, where
what it writes are run-record rows of ids, counts and enum values. In any session it also relays the
terminal notification `scripts/handoff-mark.mjs` asks for (`handoffNotification`). In auto mode it
approves one Bash command without the classifier's check: the start of devcycle's own unattended
driver, only for the session's own cycle once you opted it in to unattended execution, and not when
the start has to leave Claude Code's Bash sandbox. To tell whether a stopped run is still waiting for
you, it reads the driver's last result, your recorded answers and the ledger beside that cycle's
state file. Every other command, and any call your own rules
or hooks decided, is left to Claude Code
([when it applies, and what is untested](docs/playbooks/executing-waves/unattended.md#when-devcycle-approves-its-own-start)).
In a joined
session it checks the one file `.devcycle/drive-progress.json` beside the state file about every 300
ms (reading it only when it changed) to draw the drive band above the prompt while an unattended run's
driver is running or an ended run awaits `/devcycle:continue`; that file is written by the
unattended-run driver, and the band spends no model turn. The band shows the driver session (the
session whose `--wait` is live), the live driven session, which runs on the coordinator model under the cycle's ceiling, and each running dispatch, each with its
model, effort and context use; to know the driver session, each `--wait` writes its session id,
pid and process start time to `.devcycle/drive-watcher.json` beside the state file and removes
them when it exits.

In a session whose repo has an active devcycle cycle, a hook (`hooks/answer-recorder.mjs`) records your answers to the questions the agent asks you. After each `AskUserQuestion` call it appends the question text and your answer, typed text included, to `.devcycle/answers.jsonl` beside the state file, and, in the cycle's ledger, writes the decision line when a question about a held task gate names that task and your answer is one of its three options (a narrowing also needs its command). It sends nothing anywhere, and the file stays in the gitignored `.devcycle/`. It also refuses an agent's `Write` or `Edit` to that file.

The browser guard (`hooks/block-main-thread-browser.mjs`) refuses Claude in Chrome calls from anything but devcycle's browser driver only while the repo has an active cycle, or, for at most four hours, in the session running `/devcycle:verify`. Everywhere else Claude in Chrome works as it does without devcycle. devcycle also limits what its review and drafting agents may change with `Write` and `Edit`, in a cycle and outside one: the task reviewer only findings files (any task's or round's), the plan drafter only draft task files (any run's), and the red-team and spec reviewers no file at all. A shell redirect is not covered.

For the on-device verification stage's agent pass, also install the claude-in-chrome
plugin — Claude Code's integration with your own Chrome (without it, the stage still launches
the app, but every checklist item falls to you).

## Use

Start a cycle with a description of any maturity — a one-liner is fine:

```
/devcycle:cycle add CSV export to the report page
```

What to expect: devcycle first judges how developed your description is (a rough idea starts
with a scope interview; a detailed ticket skips ahead). Questions come in small batches with
concrete options to pick from, never one-at-a-time trickles. You approve the spec, then the
plan (a request can [leave triage and the spec to the agent](docs/pipeline/README.md#delegating-triage-and-the-spec)
for one cycle); implementation, testing, and review then run without you; at the end you get a branch
(and, for UI work, a short walkthrough of the running app: one batch of proposed verdicts to
confirm, then the items only your eyes can judge).

The pipeline saves its position to files under `.devcycle/` at every stage boundary, so it
survives `/clear`, compaction, and new sessions — resume any time with `/devcycle:continue`.
How the stages hand off and how the state file is verified against the live checkout is covered in
[`docs/pipeline/`](docs/pipeline/README.md).

Some stage boundaries stop the pipeline and ask you to clear: run `/clear` and then
`/devcycle:continue`, or open a fresh session where it asks for one. A few boundaries are fixed;
outside those, a boundary stops for a clear only when the reset rule — which weighs the cost of
carrying the session on, the next stage included, against the cost of starting fresh — says so, and otherwise the same
session carries on. [`references/handoff.md`](references/handoff.md) holds the table of
boundaries.

Execution can also walk its waves without you: when `/devcycle:continue` resumes at execution it
asks whether to run them unattended, unless the `executionMode` setting already says (`unattended`
starts the driver with no question, `manual` walks them), then starts a driver that gives each wave, the branch review and finish a fresh session, watches it, and stops before an on-device check and at the
first thing that needs you — see [running execution unattended](docs/playbooks/executing-waves/unattended.md).
With `executionMode` at `ask` (the default) or `unattended`, a one-wave plan is walked in the session with no question and no driver.
A band above the prompt shows the run's progress without spending a model turn.

Every handoff records when it is safe to `/clear`; resuming before it warns you, and the
`handoffNotification` setting can notify you in your terminal or push a notification when it is.
If a session ends without reaching its handoff — a usage limit, an API error, a laptop that died —
`/devcycle:continue` says so, names the cause when it can, and shows what is already done, what it
re-checks and what it redoes before any stage work, so finished work is neither redone nor overwritten.

**Add `.devcycle/` to the target repo's `.gitignore`** — none of it belongs in git history.
What devcycle attempts to commit *outside* that directory is `docTrackingPolicy`'s call.

Every setting has a working default, so devcycle runs without any configuration. The full
configuration surface is in [`docs/configuration/`](docs/configuration/README.md).

## Troubleshooting

- **devcycle shows "failed to load"** in `claude plugin list` — the [superpowers]
  dependency is missing or disabled. It normally installs automatically from the
  official plugin directory (`claude plugin install superpowers@claude-plugins-official`
  re-resolves it); once present and enabled, both plugins load.
- **Two copies of superpowers listed** — you had superpowers installed from its own
  marketplace before installing devcycle, and the dependency pulled in the official-directory
  copy as well. Both work; keep one, e.g.
  `claude plugin uninstall superpowers@superpowers-marketplace`.
- **A configured option has no effect, or a literal `${user_config.KEY}` string appears** — an
  option nothing substituted reaches the entry command as its default or as that literal, and
  `scripts/resolve-knobs.mjs` resolves either per [`docs/configuration/`](docs/configuration/README.md).
  Set the option in `/plugin configure`. Configured and still ignored under
  `claude --plugin-dir`? That load never sees configured values —
  [`docs/platform-notes.md`](docs/platform-notes.md) § (h).
- **Every Bash call is blocked, in projects without a cycle too** — Claude Code cannot start the hook
  that checks git commands, most often because `node` is not on its `PATH`. Install Node.js or fix the
  `PATH`, then restart Claude Code; `claude plugin disable devcycle@devcycle` lifts the block meanwhile.
- **A command fails on a path that starts with `/scripts/`** — a plugin script was named
  with `${CLAUDE_PLUGIN_ROOT}` in text that reached a shell, where that token is empty: Claude Code
  substitutes it into the plugin's command and agent content, and no shell has it. A dispatch brief
  is a file nothing substitutes into, so it names a plugin script as
  `"{{devcycle-root}}/scripts/<name>.mjs"`, quotes included, and `scripts/task-dispatch.mjs`
  replaces the placeholder with the installed plugin root when it saves the brief. The quotes are
  load-bearing: a plugin root containing a space is otherwise word-split.
- **Updated devcycle mid-cycle?** `/devcycle:continue` handles it. If the update changed how a cycle's files are written, it migrates them, keeps the originals in `.devcycle/format-backup-*`, and tells you what changed. If your files are newer than the installed plugin, it stops and tells you to update. An unattended run stops at its next session and tells you to restart Claude Code.
- **Source edits don't show up after reinstalling** — the plugin cache is keyed by
  version, and reinstalling the same version does not refresh it. Bump the version or
  uninstall and reinstall.

## Go deeper

[`docs/`](docs/README.md) is the documentation hub — the design, the full pipeline, every
playbook, the configuration surface, the decision log, and the full inventory of what the
plugin ships. Start there.

- Design rationale and architecture: [`docs/design/`](docs/design/README.md)
- Decision log: [`docs/decisions/`](docs/decisions/README.md)
- What each mechanism assumes about models and Claude Code, and when to re-test it: [`docs/platform-assumptions/`](docs/platform-assumptions/README.md)
- Where live Claude Code facts come from, and how a stamp is checked against your installed version: [`docs/platform-assumptions/sources.md`](docs/platform-assumptions/sources.md)
- The Claude Code facts devcycle relies on, each with its fallback, source and verified stamp: [`references/platform-sources.md`](references/platform-sources.md) § Facts, with probe-backed ones in [`docs/platform-notes.md`](docs/platform-notes.md), each section stamped
- How the coordinator delegates and keeps its own context small:
  [`references/delegation.md`](references/delegation.md)
- Open defects: [`docs/known-issues.md`](docs/known-issues.md)
- Release history: [`CHANGELOG.md`](CHANGELOG.md)
- Contributing, including the golden-path fixture that holds the pipeline's wiring together and the promise proof (`scripts/ablate.mjs`) that shows each promise's guard goes red without its rule, and the standard every instruction file is written to (§ Writing instructions):
  [`CONTRIBUTING.md`](CONTRIBUTING.md). `scripts/doctor.mjs` re-measures devcycle's own token
  profile from a local Claude Code session corpus, which is how the cost claims are kept honest
  rather than assumed; it reads each run's workload from records the `hooks/workload-sensor.mjs`
  commit-sensor writes as a cycle commits ([`references/branch.md`](references/branch.md)
  § Committing says when nothing is recorded), not from a single finish-stage step, and reports agent
  depth per stage from the per-subagent depth rows `hooks/dispatch-sensor.mjs` writes whenever a
  cycle's own session sees a subagent finish. The hooks module (`hooks/devcycle-mod.mjs`) adds an
  `agent-trace` row per finished subagent turn, which doctor cross-checks against those depth rows.
  The same sensor prices each finished subagent into an `agent-cost` row, and with the `plan-stats` row
  the planning handoff writes, doctor prints a per-run Planning breakdown: dollars by planning role,
  each drafter's turns and model, source-file prints, a tier-fit flag, a `task sizes:` line setting each
  task's estimate beside the lines its commit changed, and the P1–P12 planning rubric.
  Planning picks its drafting strategy from the task cut (a decision table in `scripts/plan-strategy.mjs`):
  small cuts draft inline, wide loosely coupled ones through grouped `devcycle:plan-drafter` dispatches
  held to an interface lock, which read a shared context pack and `references/plan-task-format.md` rather
  than the whole planning playbook. `scripts/plan-bench.mjs` replays past specs through headless planning,
  once per `planningStrategy` arm, and scores each replay on that rubric
  ([`docs/playbooks/planning-waves/README.md`](docs/playbooks/planning-waves/README.md) § Benchmarking
  planning strategies).
  At the task cut planning also prints a projected dispatch, token and dollar figure
  (`scripts/plan-cost.mjs`, which prices each fast-tier dispatch on the model the model policy runs it on),
  and can clear and resume mid-planning from disk, past the drafting too, since the assembly, the checker
  and repair rounds and the plan gate are logged as each finishes (`scripts/plan-resume.mjs`); the figure
  is labelled uncalibrated until a benchmark pass calibrates it
  ([`docs/playbooks/planning-waves/README.md`](docs/playbooks/planning-waves/README.md) § Projected cost and
  resume).
  The depth gate runs `scripts/depth-probe.mjs`, which asks `scripts/reset-rule.mjs` whether carrying the session, through the next stage at a stage change, costs more than a reset, and
  measures one transcript without loading doctor. Every `/devcycle:doctor` cost-analysis reply
  carries a per-version and per-stage overview, rendered by `scripts/doctor-overview.mjs` from
  the same tables as the full report. A step that needs one section of a shared reference loads
  only that section, through `scripts/read-section.mjs`.
- `scripts/dispatch-health.mjs` — tells a running dispatch from one that ended without its report,
  for the coordinator, the driver's watchdog and the drive band. `scripts/task-next.mjs` is the
  coordinator's one call after each dispatch: it takes a finished agent's next step, and with `--wait`
  a driven coordinator waits on its dispatches inside its turn.
- Developing devcycle itself: `scripts/self-dev-check.mjs` guards the case where the repo under
  work *is* this plugin's own source, so the pipeline runs from the installed copy while the
  deliverable belongs in the repo. `/devcycle:cycle` records what the installed copy holds when the
  run starts — by content hash, via `scripts/tree-hash.mjs` — and the finish stage fails when an
  expected deliverable is absent from the branch or the installed copy was written to during the
  run. It is inert in every other repo.
- `/devcycle:maintain`'s hygiene sweep: `scripts/hygiene-sweep.mjs` runs every sweep
  `references/hygiene-sweeps.json` names in one pass, its pinned tools and the built-in scanners, into
  `.devcycle/maintain/`, fetching a
  pinned tool through `npx` when the repo has none, one verification dispatch confirms each
  candidate before it ranks, and one judgment dispatch reviews the judgment-routed kinds. The dead-code
  and duplication sweeps ship in it; its coverage statement names, per scanner, the source files that scanner does not read, and `run --ref` reads the findings store for the judgment at that ref. A tool that can run repo code runs only on that pass's consent. Beside
  them, the complexity sweep measures every function with lizard (radon as its Python
  fallback) against the repo's own linter thresholds and ranks files by complexity × churn; a
  complex but stable file goes on a watch list rather than being verified. The test-hygiene sweep reports disabled, hollow, redundant, obsolete and legacy tests, and `hygiene-sweep.mjs mutate` adds the tests StrykerJS or mutmut show would not notice the code changing, in a scratch copy of the tracked files on a separate consent. The plugin-only checks run only in devcycle's own source (`self-dev-check.mjs --is-source`).
- The evidence-and-verification contract's gates: planning runs `scripts/plan-check.mjs` in its
  self-review — one fail-closed gate over thirteen legs, including the gate-rules,
  authored-claims, task-size and untracked-output checks (each task estimates its changed lines, and one above the bound
  says why it stays whole), which also runs on each drafted task and on the plan assembled from them — and, in
  devcycle's own source, `scripts/self-dev-check.mjs --preflight` warns when the installed plugin's
  contract predates the repo's. A host repo can declare plan-time gate rules in
  `tests/fixtures/gate-rules.json` (files a task that touches or creates matching paths must also
  list), which the `gateRules` leg holds every task to; without the file the leg passes with a
  note. A host repo can declare its whole-gate checks in the
  required-checks manifest `tests/fixtures/required-gate-checks.json` — a committed JSON array of
  substrings every convention whole-gate command must contain, enforced by plan-check against the
  plan's gate commands and by `scripts/evidence-completeness-check.mjs` against each capture's
  `cmd:`, and a no-op when absent, keeping the plugin
  repo-agnostic. Every capture is written by `scripts/capture-evidence.mjs`, which runs the task's
  gate command, or the task's own test command, and streams its output into the capture as it runs, so a capture's header, the report's `cmd:` and the command run cannot drift apart and a crashed run keeps what it printed. The
  contract itself lives in
  [`references/evidence.md`](references/evidence.md).

[superpowers]: https://github.com/obra/superpowers
