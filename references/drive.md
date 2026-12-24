# Drive — what /devcycle:continue does with unattended execution

`commands/continue.md` § Execution resume reads this file one section at a time, at `stage:
execution` only. `scripts/wave-setup.mjs` decides the drive action and `scripts/drive-execution.mjs`
runs the driver; this file holds what the session does with each action, the two forms of the
state file's `drive:` row and who writes them. The authority rules are the decision log's
(`docs/decisions/README.md`, 2026-10-13 — Unattended execution).

An Other answer to any question in this file appends `user-correction-at-gate` to the cycle's run
record, except at the start path's escalation question (step 5), where Other is how the user picks
tasks; `references/ledger.md` owns the rule.

## Drive actions

With `drive.action: "attach"`, `wave-setup.mjs` computed no other gate: append this session's row
as § Execution resume says and act on nothing else beside the running driver. With any other
action, answer the gates § Execution resume names first, then act on `drive.action`:

| `drive.action` | What this session does |
| --- | --- |
| `attach` | A driver is running this cycle (`drive.lock` names its pid and log). Run steps 7–9 of the start path, with `--follow` given no `--since`, so it starts at the log's current end. |
| `ask` | One AskUserQuestion — how execution runs: **Start unattended** · **Walk the waves manually**. Write the row from the answer with `via=answer`, then run the start path or act as `manual`. |
| `start` | When `drive.writeRow` is `auto`, first write the `auto` row with `via=knob`. Then, when `drive.confirm` is true and this session has not already answered a start question, ask the start confirm, ONE AskUserQuestion: **Resume unattended** · **Walk the waves manually** · **Leave it stopped**, the last two as § Answering a stopped run says. Then run the start path. |
| `gate` | The last run stopped for a person. A settled stop with `drive.confirm` false asks nothing: write the `auto` row with `via=knob` when `drive.writeRow` is `auto`, then run the start path. Otherwise ask the stopped run's question; unless the answer left unattended, write the `auto` row first when the state file has none, then run the start path. |
| `manual` | When `drive.writeRow` is `manual`, write a `manual` row with `drive.writeVia` as its `via=`; on `one-wave`, say in one line that no driver starts because the run has one wave. Whenever this session writes a `manual` row, here or on a **Walk the waves manually** answer, it re-runs `wave-setup.mjs` and takes only `tasks`, `dispatchable`, `wave` and `entryLines` from it, its gates already answered. Then walk the waves in this session: the rest of § Execution resume, as without a driver. |
| `unavailable` | This machine cannot take the driver's lock, so no driver can start; only Windows reports it, and `drive.reason` says why. ONE AskUserQuestion naming `drive.reason`: **Walk the waves manually** · **Leave it stopped**. **Walk the waves manually** writes the `manual` row with `via=answer` (rewriting an `auto` row), marks the result handled as § Answering a stopped run says, then acts as `manual`. **Leave it stopped** ends the session with nothing written. |
| `none` | A driven session (`--drive`): `commands/continue.md` § Drive mode governs, and nothing here applies. |

The start path is `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/drive.md the-start-path`
and the stopped run's question
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/drive.md answering-a-stopped-run`.

**The `drive:` row.** It takes exactly one of two forms:

- `- drive: auto model=<id> effort=<level|default> opted=<stamp> via=<answer|knob>[ advisor=<alias>[:<n>]~<ceilingFamily>|none~<ceilingFamily>][ escalate=<family>:<n>[,<n>…]@<hash>~<ceilingFamily>|none@<hash>~<ceilingFamily>]` — the waves run unattended;
- `- drive: manual chosen=<stamp> via=<answer|knob|one-wave>` — they are walked in an interactive session.

`<id>` and `<level>` are the `model` and `effort` that
`node "${CLAUDE_PLUGIN_ROOT}/scripts/depth-probe.mjs" --json` prints, never self-report. `model=` is the cycle's **ceiling**, the model it was opted in on. Each session's coordinator runs the policy's `coordinator` role under it (`references/model-routing.md` § Roles), resolved at every start and never written here. An `effort`
of `null` stops the start: write no row, and tell the user the `effortProblem` it prints beside it.
A row without `effort=` stays valid: the driver resolves it at each start and never writes it back.
`<stamp>` is `node "${CLAUDE_PLUGIN_ROOT}/scripts/stamp.mjs" now`. `via=answer` records the user's answer; `via=knob` records that the `executionMode` knob wrote the
row through `drive.writeRow`: a `manual` row, or an `auto` row when the knob is `unattended`
(`docs/decisions/README.md`, 2026-10-29 — The unattended knob starts the driver).
`via=one-wave` records that the plan has one wave, so there is no wave boundary for a driver to cross and the session walks it, whatever its model (2026-12-23 — A one-wave run is walked). A `via=one-wave` row decides nothing once the plan has more than one wave.

`escalate=` records the start path's escalation answer (step 5): `<family>:<n>,…` names the tasks whose escalated dispatches may run on that model family, one above `model=`'s, and `none` that the user allowed none; `<hash>` is the plan file's `escalationPlanHash` (`scripts/model-policy.mjs` owns the token's grammar and the hash). A token for another plan grants nothing, and the next start asks again; no token means not asked yet. `~<ceilingFamily>` binds the token to the family of the `model=` it was answered under, so a token under another ceiling, or one written without it, grants nothing. `model=` keeps its meaning: an approval never replaces it.

`advisor=` records the start path's advisor answer (step 4): `<alias>` is the family the run may consult, which the driver passes as `--advisor` (the `advisor-flag` row of `references/platform-sources.md` § Facts), `none` that the user declined. `<n>` is the run's consultation total at which later sessions start without `--advisor` and the driver stops `advisor-cap`, checked between sessions only (`scripts/model-policy.mjs` owns the grammar). `~<ceilingFamily>` binds either as in `escalate=`; unbound means not asked. The driver withholds an unknown, unbound or unavailable alias (`runAdvisor` in `scripts/model-policy.mjs`), saying why.

Only these write
the row: `drive.writeRow`; `ask`'s answer; an answer that starts the driver on a state file with no
`auto` row first writes the `auto` row with `via=answer` (**Resume unattended**, **Restart
unattended**); and **Walk the waves manually** — at a start confirm, at a stopped run, at an unavailable lock, or when the
start's sandbox approval is refused or a permission check denies it, each rewriting an `auto` row to `manual`; and the three start questions (§ The start path), which write through
`node "${CLAUDE_PLUGIN_ROOT}/scripts/drive-row.mjs"`, the one writer of an existing `auto` row's
`model=`, `effort=`, `advisor=` and `escalate=`; any change to `model=` clears `advisor=` and
`escalate=`. Otherwise write it by rewriting
the state file in full with the row added, in place of any `drive:` row it already has; every other rewrite carries it forward
(`references/resume.md` § The state file). A row decides whether the waves run unattended: once it
exists, a changed `executionMode` no longer changes that, but its live value still sets
`drive.confirm`.

## Answering a stopped run

`drive.gate` carries the stop's `reason`, `detail`, `task`, `settled` and `pendingDecision`. Ask ONE AskUserQuestion, its options per reason below. Every option set but the `base gate` row's also
offers **Walk the waves manually**, which rewrites the row to `manual` and walks as § Drive actions
says, and **Leave it stopped**, which ends the session with the result
left unhandled, so the next `/devcycle:continue` asks again.

| reason | The question, and how its answer is recorded |
| --- | --- |
| `drive.gate.settled` true: `knob-drift`, `foreign-state`, `resume-check`, `branch`, `depth-at-start`, `no-driver`, `not-opted-in` | Settled: this session's own gates just answered it, so the question is § Drive actions' start confirm, skipped when this session already answered a start question or `drive.confirm` is false. Then run the start path. |
| `needs-user` with `drive.gate.pendingDecision` set | The `pendingDecision` question of § Execution resume, asked here, or first in a manual walk; record `task=<n> event=user-decision outcome=task-<n>-review: <answer>`, which `references/resume.md` § Resuming a wave's per-task position reads as settling it. |
| `needs-user` or `sweep-fallback`, `task` set otherwise — a blocked implementer, a retry cap, a refused commit, a human-required step, a sweep fallback | The stop's `detail` as the question; record `task=<n> event=user-decision outcome=<answer>`. |
| `needs-user` whose `detail` starts `base gate` | The question `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/drive.md the-base-gate-question` prints, whose four options replace the two above. Record `task=drive event=user-decision outcome=<answer>`, carry the answer out in this session, and run the start path only once `base-proof.mjs` answers `proceed`. |
| `needs-user` or `sweep-fallback` with no `task` otherwise | The stop's `detail` as the question; record `task=drive event=user-decision outcome=<answer>`. Driver with no plugin version stops `needs-user`: restart Claude Code, then `/devcycle:continue`. |
| `scope-change` | The stop's `detail` as the question: whether the cycle goes back to brainstorm or planning. The answer rewrites `stage:` to that stage, so no driver starts; continue there as § Resume says. |
| `plugin-updated` | The stop's `detail`, with **Restart unattended** first. A session still on the old code would start another old driver, so the detail says to restart Claude Code before answering. Never settled: it must not restart on its own. |
| `cycle-format` | The stop's `detail`, with **Restart unattended** first once its cause is fixed. `references/resume.md` § The format row says what each message asks for. Never settled. |
| `stopped` | **Resume unattended** first. The user stopped the run with `--stop` or `/devcycle:stop`; it never restarts unasked. When `state.stopped` is set, the question also names its `position` and each `left` entry. |
| `advisor-cap` | The stop's `detail` as the question, never settled: **Allow N more** (`node "${CLAUDE_PLUGIN_ROOT}/scripts/drive-row.mjs" --state .devcycle/state.md --advisor <the row's alias> --advisor-cap <N>`, N 5 unless Other gives one) and **Continue without the advisor** (`--advisor none`) first. When the detail says the consultations could not be counted, **Allow without a cap** (`--advisor <the row's alias>`) replaces **Allow N more**, since `drive-row.mjs` refuses a cap on an uncountable run. Record `task=drive event=user-decision outcome=<answer>`. |
| `stalled`, `no-progress`, `environment`, any unlisted | The stop's `detail` (`stalled`: the last session's text; `no-progress`: two restarts in a row added no ledger line beyond a dispatch's start or ending), with **Restart unattended** first. |

Append each record as one ledger line with `ref=.devcycle/state.md`, in the shape `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/ledger.md the-event-line`
prints. **Resume unattended**, **Restart unattended**, **Allow N more**, **Allow without a cap**, **Continue without the advisor**, a settled stop and an answered `needs-user`
or `sweep-fallback` then run the start path, whose `--detach` marks the result handled. Every other
answer but **Leave it stopped** — **Walk the waves manually**, the `scope-change` answer — marks it
handled itself:
`node "${CLAUDE_PLUGIN_ROOT}/scripts/drive-execution.mjs" --mark-handled --state .devcycle/state.md`.

## The base-gate question

The plan's gate is red, or could not run, on the untouched base, so every task's commit would meet the
same red. ONE AskUserQuestion naming the command and what `detail` says, and for a gate that could not
run also why, from `.devcycle/evidence/base-gate.txt`:

- **Fix the environment** — the user fixes it.
- **Change the plan's gate** — edit the plan's `**Verification gate:**` line, for example to run suites one
  after another, or add a `**Proof paths:**` line, then run
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/plan-check.mjs" <plan>` on it. The edit lapses an `escalate=` approval.
- **The red is expected** — say that every task's commit still needs a green gate, so this fits only when
  the first task turns it green. Run
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/base-proof.mjs" --run <run id> --plan <plan> --accept-red`.
- **Leave it stopped** — end the session with nothing written.

After either of the first two, run `base-proof.mjs` again without `--accept-red`, and ask again while it
does not answer `proceed`. A gate the foreground call cannot outlast runs in the background with `--await`
after it, as the base-proof step of `playbooks/executing-waves.md` says.

## The start path

In this order, never dispatching a task from this session:

1. **Settle the branch.** On the default or an integration branch, cut the topic branch and
   record it on `branch:` as `references/branch.md` § Committing requires, so the driver's
   pre-flight finds it.
2. **Clear what the last run left.** When `wave-setup.mjs` reported `ledgerSlot: "stale"`, run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger-slot.mjs" --state .devcycle/state.md --reset` and
   name the archive it prints. When it reported `state.stopped`, run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/stop-cycle.mjs" resume --state .devcycle/state.md`.
3. **Settle the ceiling.** When `drive.ceilingMismatch` is not null, ask ONE AskUserQuestion,
   whatever `drive.confirm` says: **Run under <live>** runs
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/drive-row.mjs" --state .devcycle/state.md --ceiling <drive.ceilingMismatch.live> --effort <the depth probe's effort>`
   and reruns `wave-setup.mjs` as § Execution resume runs it; a `null` effort stops the start
   instead, the row unchanged, as § Drive actions says. **Keep <row>** leaves the row. When
   `live` ranks above `row`, the question says the run will cost more.
4. **Ask about the advisor.** When `drive.advisorOffer` is not null, ask ONE AskUserQuestion: may the
   run consult a `<drive.advisorOffer.family>` advisor, whose tokens bill at that family's rates (the
   `advisor-availability` row of `references/platform-sources.md` § Facts)? The options are **Allow** · **Allow up to N** · **No advisor**, and the question says the cap bounds the
   advisor's bill to at most one session's overshoot. **Allow** runs
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/drive-row.mjs" --state .devcycle/state.md --advisor <drive.advisorOffer.family>`,
   **Allow up to N** the same with `--advisor-cap <N>`, N being 5 unless the user's Other answer gives a
   positive whole number, and **No advisor** the same with `--advisor none`.
5. **Ask which tasks may use a stronger model.** `wave-setup.mjs`'s `drive.escalation` is not null
   only when a qualified rule lists a task. Then ask ONE AskUserQuestion, whatever `drive.confirm`
   says: it is a cost decision the knob cannot answer. Name the session's model family
   (`drive.escalation.sessionModel`), the stronger one (`drive.escalation.family`), and each of
   `drive.escalation.tasks` with its `reasons`, the rules' plain words. Options: **Allow all** ·
   **Allow none** · and, with no more than two candidates, **Allow task <n> only** for each; with
   more, Other takes task numbers, and a number that is not a candidate is left out. Run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/drive-row.mjs" --state .devcycle/state.md --escalate <drive.escalation.family>:<the allowed tasks, comma-separated>@<drive.escalation.planHash>`,
   or `--escalate none@<drive.escalation.planHash>` when it allows none.
6. **Start the driver.** Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/drive-execution.mjs" --check-sandbox`
   first. When it prints `{"sandboxed":true}`, run the start below outside the sandbox through the
   Bash tool's sandbox override, which asks the user to approve it. The start, `<drive.plugins>`
   being `wave-setup.mjs`'s `drive.plugins`:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/drive-execution.mjs" --state .devcycle/state.md --detach --plugins <drive.plugins>`.
   - It prints `{"pid":<n>,"log":".devcycle/drive.log","logOffset":<n>}` once the driver holds
     its lock and has marked the previous result handled: keep `logOffset`, then mark the handoff
     ready:
     `node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff-mark.mjs" --state .devcycle/state.md --ready --action started`.
   - The approval is refused or the override unavailable: print
     `node "<plugin root>/scripts/drive-execution.mjs" --state "<absolute state path>" --detach --plugins <drive.plugins>`
     for a terminal that is not a Claude Code session, and offer **Walk the waves manually**, whose
     answer marks the result handled as § Answering a stopped run says.
   - The start is denied by a permission check, the auto-mode classifier included: print, for the
     user to type in this session,
     `! node "<absolute plugin root>/scripts/drive-execution.mjs" --state "<absolute state path>" --detach --plugins <drive.plugins>`,
     say that a command typed with `!` runs as the user's own, and offer **Walk the waves
     manually**. When the user runs it, its JSON lands in the conversation: take `logOffset` from
     it, mark the handoff ready as above, and continue at step 7.
   - Any non-zero exit: report its message (exit 3 is a refusal, and it names the remedy) and stop.
     The result stays, so the next `/devcycle:continue` retries or asks again.
7. **Print the overview** from `wave-setup.mjs`'s `overview`:
   `<W> waves · <T> tasks · <C> committed — next: wave <w>`, then one line per wave,
   `wave <w>: tasks <ids> (<c>/<n> committed)`.
8. **Arm the watches.** The end:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/drive-execution.mjs" --wait --state .devcycle/state.md`
   as a background Bash task; when it returns, early on a keep-alive or at the end, follow
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/drive.md when-the-run-ends`.
   Progress, per `wave-setup.mjs`'s `drive.watch`: at `end`, arm nothing more and tell the user in
   one line that the band above the prompt shows the run (its header carries step 9's advisor total),
   and `driveWatch` `wave` or `all` relays it here instead. Otherwise arm
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/drive-execution.mjs" --follow --state .devcycle/state.md --since <logOffset> --level <drive.watch>`
   under `Monitor` with its maximum timeout. Relay each line it prints to the user as one line,
   without its ` @<offset>` tail; a `wait:` line names when the run resumes, and is relayed once; at `--level all` that includes each advisor consultation line.
   On each expiry, re-arm it with `--since` set to the last line's `@<offset>`. Where neither tool
   exists, print `tail -f .devcycle/drive.log` and that Ctrl-C stops watching, never the driver.
9. **Stand down.** Edit no file, commit nothing, walk no wave. When the user asks where the run is, run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/drive-execution.mjs" --status --state .devcycle/state.md`
   and summarise it. Its `advisor` totals the run (the running session only while live): `calls`,
   `countUnknown`, `costUsd`, `unmeasured` (sessions not fully measured). If `unmeasured` > 0, `costUsd`
   0 is cost unknown (never say $0.00), else say "at least". When the user asks to stop the run, run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/drive-execution.mjs" --stop --state .devcycle/state.md`:
   the run ends `stopped`. Exit 1 means the signal was not delivered: report its message — the
   driver stops before its next session.

## When the run ends

When the `--wait` JSON carries `"keepalive": true`, the run is still going and only the prompt
cache needed a turn: relay one line, *Run still going: <progress>*, re-arm the identical
`--wait` as a background Bash task and do nothing else (no follow restart, no handoff mark, no state
write, no question, no `wave-setup.mjs`), at every `driveWatch` level. `scripts/drive-watch.mjs`
owns when it fires.

Otherwise, when the `--wait` task returns, stop any follow monitor. When its JSON's `capped` lists tasks, tell the user in one line that they ran on the session's model because they were not allowed a stronger one. Then act on the `next` its JSON carries:

- `branch-review` — the run is complete. Read `${CLAUDE_PLUGIN_ROOT}/references/handoff.md`, emit its
  execution → branch-review block, then
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/drive-execution.mjs" --mark-handled --state .devcycle/state.md`.
- `resume-stage` — the run left execution: emit the handoff into the stage the state file names, then the same command.
- any other — rerun `wave-setup.mjs` as § Execution resume runs it and act on its new
  `drive.action`. A resumable end restarts through the start path, with no start confirm when this
  session answered a start question or `drive.confirm` is false, and with one otherwise when it
  only attached. A stop for a person is a `gate`; when `drive.gate.settled` is false, first run
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff-mark.mjs" --state .devcycle/state.md --ready --action stopped --reason '<one apostrophe-free line you write from drive.gate.detail>'`
  (omit `--reason` when `drive.gate.detail` is empty), then read
  `${CLAUDE_PLUGIN_ROOT}/references/handoff.md` and relay the `notify:` lines as it says. After a
  `--stop` this session ran, report it and end instead; the next `/devcycle:continue` asks.

**Watching shares the account's limits.** Every `Monitor` expiry, relayed line and keep-alive (about
one an hour while the run goes on, none while the driver waits out a usage limit) is a turn, and one the usage limit rejects can leave the follow unarmed or the `--wait` unhandled. The driver runs
on; the next `/devcycle:continue` resumes it. A long wait for a usage-limit reset is reported once,
with its resume time, never polled.
