# The ledger — where progress is written

The single owner of the ledger's *write* format: its preamble records and its per-event line, which
`references/handoff.md` and the stage playbooks point at. `references/resume.md` owns reading
position back *out* of it, `references/evidence.md` report and verdict shapes.

## The preamble

Single source of truth for progress, at `.devcycle/ledger.md` — one ledger, never a second.
`playbooks/executing-waves.md` creates the file, before any per-event line, with these three
records at the top, each written once, in this order:

```
Plan: `<the plan path this stage was handed>`
Run: `<the state file's run: id>`
Branch: `<topic branch>` (cut from `<integration or default branch>` at `<sha>`)
```

`Run:` ties the ledger to this cycle's run, so a previous cycle's slot is told apart even when it
named the same plan. `Branch:` is recorded once that playbook's pre-flight has the topic branch,
and its commit-convention pre-flight step appends a fourth line,
`Commit-convention:`, once its derivation runs —
`references/commit-convention.md` owns that line's format. Then one appended line per event, in the
shape § The event line gives.

## The event line

One appended line per event, all four fields required, exactly this shape:

```
- [<ISO-8601 UTC>] task=<id> event=<dispatched|report-received|review-round|review-verdict|dispatch-ended|gate|committed|user-decision> outcome=<short> ref=<commit-sha|file|none>
```

The leading `[<ISO-8601 UTC>]` bracket is the output of `node "${CLAUDE_PLUGIN_ROOT}/scripts/stamp.mjs" now`,
taken when the entry is appended — never a narrated or estimated time.
A task script (§ Task scripts) appends one more token after `ref=`, `key=<id>/<event>/<round>/<retry>`:
`<round>` is the review round (0 before the first), `<retry>` the dispatch's retry index for that
task. A line without it stays valid, and a reader that does not know it ignores it. A change to this line's shape or to the `Plan:` and `Run:` headers needs a format bump (`references/resume.md` § The format row), which `scripts/validate.mjs` check 29 enforces.

Beside their `review-round` and `review-verdict` lines, the review fix rounds of `task=branch` and `task=reconcile`
also have these, `ref=` their round counter's: `event=gate outcome=round <r> red at <sha>`, one per red gate,
written by `scripts/fix-round-gate.mjs`; `event=gate outcome=round <r> reopened <refs>`, the findings that red gate reopened, comma-separated
as the re-review's `_refutation.json` references them; and `event=user-decision outcome=gate repair of round <r> granted`, the user's grant of
one more repair. `task=reconcile` also logs `event=committed outcome=fix-<round>-<n> covers <places>` per committed fix,
`<n>` and `<places>` (space-separated) as `references/stage-log.md`'s `branch-review` row has them. Its `ref=` is the
reconcile run's own id (`playbooks/receiving-review.md` § Intake), so no run reads another's lines.
A plan task can also have `event=gate outcome=red (own tests: exit <s>)` or `… (own tests: no test ran)`,
a try of a commit under a `walk=session` row (§ Task scripts).

## The run record

A second, machine-readable log of the same run — `scripts/run-record.mjs`'s append-only JSONL,
never read by this file's own reader (`references/resume.md`) and never reading the ledger back.
A reader accepts a row with a field missing or retired and never rewrites a record, so a record
written by an older version stays readable after an update.
`references/evidence.md` § Why the evidence lives in files is also why these
two logs never merge. One row per write site, not a restatement of `data/run-record.schema.json`'s field shapes:

| kind | written | by |
| --- | --- | --- |
| `run` | once, after config resolution, before any confirmation; it holds every `knobs:` setting and the session's `claudeCodeVersion`, `sessionModel`, `sessionEffort` and HEAD as `baseCommit` (each `unknown` if unreadable). The same call adds the repo's linked worktrees to `worktrees.ndjson` beside the run records (`src/core/worktree-record.mjs`), which is no run record | `commands/cycle.md` |
| `session` | once per real Claude Code session — cycle start, and the top of every `/devcycle:continue`; `driven` (`--driven`, stamped from the drive token when not passed) says whether a driver started it, and `scripts/doctor.mjs` expects a `session-end` row only where it is false | `commands/cycle.md`, `commands/continue.md` |
| `stage` | at every stage boundary | `references/handoff.md` |
| `dispatch` | one row per implementer or reviewer dispatch, written when its report or verdict comes back, never at dispatch time | `task-intake.mjs`, `task-verdict.mjs` |
| `verdict` | once per review round, at step 5 (after `event=review-verdict`) — never at step 4, before review | `task-verdict.mjs`, `src/execute/task-commit.mjs` |
| `commit` | once per task commit, at step 7; `proof` is `early` when the run that decided the gate started before the commit, else `fresh` with why in `freshReason` (§ Task scripts); both are absent on a commit found already proven. `lines` is what the commit changed, added plus deleted, review fixes included and renames unpaired, absent when git could not say; a reviewer `dispatch` row's `diffLines` is one review round's uncommitted diff | `task-commit.mjs`, run in-process by `task-verdict.mjs` on an accepted verdict |
| `drive` | once per driven session, at its end, carrying the session's resolved `effort` and its `costUsd` as reported, or `costUsdEstimated` when the session reported none; read by `scripts/doctor.mjs`; `endRule` names what ended the session — `table` at the wave boundary, the reset rule (`ceiling` or `fallback`) at a valve exit or a `depth-at-start` stop, else its exit reason; the `advisor*` fields are only on older records | `src/execute/drive-execution.mjs` |
| `session-end` | at every walked `--ready` mark and at a `/devcycle:stop` | `scripts/session-end.mjs`, called by `scripts/handoff-mark.mjs` and `scripts/stop-cycle.mjs` |
| `reset-cost` | once per session that began with `/devcycle:continue` resuming the cycle, at its first walked `--ready` | `scripts/session-end.mjs` |
| `findings` | per review pass (§ The findings row) | `scripts/finding-rows.mjs`, `scripts/pr-findings.mjs` |
| `guard-denial` | once per git-guard denial, poll-loop and `$(jobs -p)` ones too, in a session that joined the run — rule, stage, who ran it and the git subcommand, never the command; a question to the user is none | `hooks/block-destructive-git.mjs` |
| `triage` | once per cycle, once triage settles its verdicts, carrying `size` when the confirmation took a short path, and the never revised guesses `expectedFiles` and `expectedPackages`, `unknown` when left out | `commands/cycle.md` |
| `workload` | per commit in a non-audit cycle's commit stages, by hand at a hooks-off finish, never where `references/branch.md` § Committing records none; the last row is the run's size, `baseCommit` its diff base | `hooks/workload-sensor.mjs`, `playbooks/finishing-the-cycle.md` |
| `agent-depth` | once per subagent, on its unheld `SubagentStop`, from a session with a `session` row in the run `.devcycle/state.md` names | `hooks/dispatch-sensor.mjs` |
| `agent-cost` | one row per released `SubagentStop`, under the same agentId as the agent's `agent-depth` row | `hooks/dispatch-sensor.mjs` |
| `plan-stats` | once, at the planning handoff — spec and plan byte sizes, `fenceShare` and `nonTestFenceShare`, task and wave counts, the plan `strategy`, drafter count, `subagentUsd`, `specReview`, `estUsd` and `coordinatorDepthPct` | `playbooks/planning-waves.md` |
| `agent-trace` | once per finished subagent turn in a session with a `session` row in the run — the hooks module's view of that subagent, under the same agentId as its `agent-depth` row; a continued agent writes another; `windowSource` is as on `agent-depth`, null when no window is known; `peakBand` is null then, and for a turn with no measured step; `warned`, `refused`, `endRule` and `costBeforeFirstEdit` are optional legacy fields that nothing reads | `hooks/devcycle-mod.mjs`, through `hooks/mod-sink.mjs` |
| `event` | once per occurrence of an event named in the list below | the list below names the writer of each event |

**`dispatch`** rows: one per implementer dispatch, written at step 4 when its report is received (a missing or bounced
report writes one too, with `outcome: rejected`), and one per reviewer dispatch, written at step 5 when its verdict is
read. Nothing is written at dispatch time, and a reset writes no row. A second row for the same task, `role`, round and
retry is not written.
- Both carry the routing facts `tier`, `effort` and `ceiling` and the task facts `files`, `newFiles`, `deps`,
  `depCount`, `steps`, `stepsUnspecified` and `evidenceClass`, and `estimatedLines` when the plan's task states an
  estimate.
- `rung` appears on implementer rows only.
- `diffMeasured` appears on reviewer rows only, with `diffLines` and `diffFiles` when it is true.
- `advisor` appears only on older records.
- `dispatchModel`, the alias sent, only when the dispatch overrode the model.
- `requestedModel` only when `--model` or a set knob asked for one.

**`session-end`** rows hold the stage the state file holds then (`done` for the finishing session), the rule that
decided (`cost`, `ceiling`, `fallback`, `table` for a fixed row, `stopped`), the recommended action, the depth,
`carried`, the reset cost and its source, the close-out cost and the model that prices it, and whether the session
auto-compacted (`carried` restarts at any compaction).
- A `started` mark records `table` and `reset`, the driver's sessions being the clear; a `stopped` mark records
  `stopped` and `continue`.
- Optional: `endedStage` and `turns`, the stage open at this mark and this session's main-thread requests on it so far
  (absent on a driver start, a stop or a stage never marked `--pending`), and `expectedCarry`, the dollars the next
  stage was expected to add (absent when no stage change was priced).
- The row records the recommendation, not the person's choice.
- A session appends one for every distinct ending. `src/measure/reset-figures.mjs` takes the last per session and stage,
  and for turns the last with `turns` per session and `endedStage`; `scripts/doctor.mjs`'s rule table takes the last
  per session.

**`reset-cost`** rows hold the session's start-up cost up to its first work call (a state-file edit before its
`--pending` mark is a gate's, not work), the depth there as `restartDepth`, its model, the stage that mark printed, and
`againstContinue` when the run's last `session-end` row from another session is at that stage and recommended
`continue`, which a `stopped` row never counts as.
- No mark, no row: a resume that goes straight to the driver runs no mark and does no work, so it leaves only its
  `session-end` row.
- `src/measure/reset-figures.mjs` takes the repository's reset cost from these rows and the `session-end` close-out costs.
  Both rows' dollars are at standard speed.

**`agent-depth`** is a kind separate from `dispatch`, so an implementer dispatch is never counted twice.
- `depth` is classed by the bands `src/core/pure/depth-bands.mjs` owns against the subagent's window: the one Claude Code
  reported (the hooks module hands it over through `hooks/mod-sink.mjs` in `.devcycle/agent-windows/<run>.jsonl`), else
  the pricing table's or assumed one for the model, else the class is `unknown`, which writes no `depth-breach` event.
- Optional `window` and `windowSource` (`platform`, `pricing`, `assumed`) record the window used.

**`agent-cost`** rows:
- The token fields and `usd` cover only what the agent spent since its earlier `agent-cost` rows in the run, and
  `continuationOf` is the number of those rows.
- `usd` is null when that spend cannot be priced, and only then does `measurement` say why: `unpriced-model:<id>`,
  `no-priced-turns` or `missing-transcript` for this transcript, `earlier-row-unpriced` when only an earlier row lacked
  a price.
- A planning agent's row (one with a `role`) also carries `sourcePrints`, the number of its Bash calls that printed a
  source file, and `reads`, the estimated tokens it read per path.
- The roles `drafter`, `checker` and `repair` and the fields `codePinned`, `newAbstraction`, `maxFiles`,
  `crossPackage` and `round` are only on older records.

The events, each with its writer:
- `gate-fail` / `gate-pass-clean` (`task-commit.mjs`): once per green-gate run that rejects the round or records the
  commit, at step 6. A record from before the per-commit proof may also carry the retired
  `gate-deferred-foreign-change`.
- `review-reject` (`task-verdict.mjs`): once per `needs-changes` round, at step 5, carrying that round's first `Culprit`
  slug and `--attributedBy coordinator`.
- `user-correction-at-gate` (every in-cycle surface that asks): carries `--culprit` (§ A correction at a gate).
- `depth-breach` (`hooks/dispatch-sensor.mjs`): alongside every `agent-depth` row marked `breach`.
- `gate-ran` (`src/plan/plan-check.mjs`): once per run of that script, carrying `result: pass|fail`, on `fail` `legs`
  — the failing plan-check legs as a comma list — and `planDigest`, the first 12 hex of the checked plan's sha256, so
  doctor's P9 skips an identical rerun.
- `spec-review` (`commands/cycle.md`): once per brainstorm spec-claims review, carrying `result: pass` for a clean report
  and `fail` for findings, and `specSource: drafted|ticket` for where the spec came from.
- `review-depth` (`playbooks/reviewing-the-branch.md`): once per in-cycle branch review, once round 1's engine returns,
  carrying `riskLenses: none|added|added-driven|skipped` for whether lenses were added for a risk signal (`skipped`
  when the user left them out) and `lensPlan: combined|full` for the lens plan `select` returned. An older record may
  also carry `reviewDepth`, `depthKnob`, `consent` and `panel`.
- `stop-request` (`drive-execution.mjs`): once per stop request the driver finds on disk before starting a session,
  with no `drive` row, since no session ran.
- `advisor-cap` (no writer now): on older records only.
- `research-verdict` (`references/brainstorm-research.md`): when brainstorm's research verdict settles, and again on a
  later stop or request.
- `fix-round-gate` (`scripts/fix-round-gate.mjs`): carries `result: pass|fail`.

## A correction at a gate

`user-correction-at-gate` is an `event` row, appended at any AskUserQuestion the user answers via "Other":
`run-record.mjs append --run <id> --kind event --stage <stage> --event user-correction-at-gate --culprit <the nearest culprits.json slug, else novel:<slug>> --attributedBy coordinator`.
The coordinator chooses the slug from what the correction was about: the stage and the slug only, never the
typed text. **A gate appends it exactly when a run record exists at that moment.** So a run-bearing command's
stages append (`commands/cycle.md` mints the record, `commands/continue.md` resumes it), a standalone command's
gates have no run to append to, a gate reached before the mint has none yet, and a surface reachable both ways
appends only on the entry where the run exists — so a run carrying no `user-correction-at-gate` event says
nothing about gates outside that boundary.

## The findings row

What one review pass found, as counts per severity and outcome, never a finding's text.
`caughtAt` names where it was caught: `task-review`, `branch-review`, `on-device` or `pull-request`.
A `counts` key is `<severity>-<outcome>`, the severity as in `references/findings.md` § Severity:

- `fixed` — the finding was fixed.
- `deferred` — confirmed and left unfixed.
- `refuted` — checked and found to be no defect.
- `unverified` — nobody confirmed it and nobody fixed it. It is shown, and left out of the cost per
  confirmed finding, which counts `fixed` and `deferred`.

Empty `counts` mean the pass found nothing. A pass that could not be derived is written with `counts`
`null`; that or no row means it was not recorded, never that it was clean. A re-review's numbered note
that an earlier finding is resolved is not counted.
`unobserved` is the number of on-device items nobody could observe, and `pass` tells one pull-request
reconcile from another. A changed pass is appended, never rewritten, so a reader takes the newest row
per `caughtAt`, `task`, `round` and `pass`.

A `low` that a branch review defers and a re-review raises again carries no reference to the earlier
one, so it is counted in both rounds: `deferred` in the first, and again with the later round's outcome.

## Task scripts

The execution stage's per-step writes, one script call each. A script appends a ledger line or a
run-record row only while holding a `<file>.lock` next to its target — a lock whose holder's pid is
gone or reused is reclaimed — and skips a line whose key, or a row whose identifying fields, already
exist, so a re-run after a crash adds nothing twice while the next round or retry still appends.
Each prints one JSON object (`ok`, `action`, `appended` — the keys it wrote and `rr:<kind>` per
run-record row — `depthBand` and `depthReset`) and exits non-zero only on a usage (2) or environment (3) error. A usage error names every missing required
flag at once; `--help` answers `action: "usage"` with the script's `required` and `optional` flags, exit 0.

- `node "${CLAUDE_PLUGIN_ROOT}/src/execute/base-proof.mjs" --run <run-id> --plan <path> [--accept-red | --await]`, once before the
  first dispatch: proves the plan's `**Verification gate:**` at `HEAD` as the commit gate does, its capture
  `.devcycle/evidence/base-gate.txt`. Its lines carry the reserved id `base` and end in `<key>`, a hash of the
  gate and its `**Proof paths:**`, so a changed gate is proven again and a resume is not: `task=base event=gate`
  `outcome=base green (<key>)`, `base skipped (<path>, <key>)` (red only over paths wave 1's one task creates, each
  written with a `/` or a `.` or after `cd` or a directory flag; a later task's path blocks it however written),
  `base red (exit <s>, <key>)` or `base unrunnable (<key>)`; and `event=user-decision outcome=base red accepted (<key>)`,
  the user's answer, which a driven session may not give. `action` is `proceed`, `base-red` or
  `proof-unrunnable`; with no gate, or once an implementer was dispatched, it proceeds and writes nothing.
  `--await` waits for a proof running in another call and answers with its result, kept in
  `.devcycle/evidence/base-gate.run.json`, or with `wait` while it still runs.
  The commit gate reads no `base` line.
- `node "${CLAUDE_PLUGIN_ROOT}/src/execute/task-dispatch.mjs" --run <run-id> --task <id> --role implementer|reviewer [--round <n> | --reattempt] [--steps-unspecified] [--orchestrator <id>] [--model <alias|id>]`,
  the brief on stdin, immediately before each dispatch: writes it to
  `.devcycle/briefs/<id>-<role>[-round-<n>].md` (an implementer's with its matched lessons in `**Lessons:**`,
  and a warning when a migration restarted the task), appends `dispatched` or `review-round`, each recording the policy's audit string as
  `outcome=model <…>` (`references/model-routing.md` § Roles), with that path as `ref=`, and keeps the dispatch's start
  time, which an implementer's `dispatch` row takes. A reviewer dispatch refuses any round but the
  task's next, and first moves aside a findings file already at that round's path. An explicit `--model` above the cycle's ceiling exits 3 and writes nothing. The result's routing fields are `model`, `dispatchModel`, `effort` (`inherit`, or the level to pass to the Agent tool), `rung` (null for a reviewer) and `modelOutcome`. `--reattempt` reads no
  stdin: it re-sends the saved brief of the task's open round (a reviewer) or latest
  `dispatched` round (an implementer) at the next retry. An implementer sent after an
  attempt that wrote no report since it started finds an `## Earlier attempt` section last in its
  brief, holding that attempt's uncommitted files, captures and transcript end; each dispatch
  replaces it, and a reviewer's brief never has one. An implementer brief whose task resolves a
  gate carries, after the composed text, its `**Gate command:**` line, which cites
  `references/evidence.md` § File-backed evidence for the before/after rule. The dispatch record also
  names the session (`sessionId`), and `--capture-cmd "<cmd>"` (implementer only) adds to the brief
  a `**Capture command:**` line and the `- Narrowing:` line its capture needs. It
  refuses (exit 2, writing nothing) when the state file beside the ledger gives the waves to the
  driver — a `drive: auto` row, or none under a recorded `executionMode=unattended` — and the
  caller lacks that live driver's token, at `stage: execution` or a stage outside the enum; the
  driver walks execution alone, so any other stage proceeds. It reads the recorded `knobs:` line,
  never the live knob. At `stage: execution` it also refuses the cycle's first implementer while the gate
  has no green, skipped or accepted `base` line for its current key. A `follow-decision`
  step writes its own line, but any implementer or reviewer it dispatches goes through this script,
  because `hooks/dispatch-guard.mjs` denies one whose brief it did not prepare or whose model it did
  not route.
- `node "${CLAUDE_PLUGIN_ROOT}/src/execute/dispatch-health.mjs" [--record] [--stopped <task>] [--json] [--wait <ms>]`
  while dispatches are in flight: one line per in-flight dispatch of this session — state, elapsed
  time, tool uses, idle, last tool and next action; with `--record`, appends
  `dispatch-ended` (`outcome=without output (<role>)`, the dead dispatch's record as `ref=`) for a
  dispatch that ended without its output, a quiet one `--stopped` names, or one that never started.
  `--wait <ms>` (1 to 590000, under the Bash tool's maximum timeout) prints once a line's action is
  not `wait`, nothing is in flight or `<ms>` has passed.
- `node "${CLAUDE_PLUGIN_ROOT}/src/execute/task-next.mjs" --run <run-id> [--wait <ms>] [--subject <task>=<subject>]… [--trailers "<lines>"] [--status <task>=complete|blocked]… [--ledger <path>]`
  after each Agent call: takes the next step this session's dispatches owe. A finished implementer gets
  intake with `--compose-review`; a finished reviewer's verdict runs in its own process
  (`src/execute/verdict-step.mjs`, one per checkout), as a commit's gate can outlast a Bash call. `action` is
  that step's, a `dispatch-health.mjs --record` action with its `line`, `need-status`, `need-subject`,
  `step-died`, `wait` or `idle`; `running` names a step left running and `inFlight` lists the other dispatches.
  A subject is passed once and kept in `.devcycle/subjects/<task>.txt`. Without `--wait` it waits only
  for a verdict.
- `node "${CLAUDE_PLUGIN_ROOT}/src/execute/task-intake.mjs" --run <run-id> --task <id> --status complete|blocked [--report <path>] [--agent-type <type>] [--model <id>] [--model-source explicit|inherited] [--agent-id <id>] [--compose-review]`
  (`--model` an id, never a tier word) once the implementer's envelope returns, against the task's latest `dispatched` line.
  Unset: `.devcycle/reports/<id>.md`, `devcycle:implementer`, and that dispatch's routed model (`explicit`; if inherited, pass `--model`).
  `status: blocked` appends `report-received outcome=blocked` (action `needs-user`);
  a missing report, or one with no `- Evidence:` line, appends `outcome=rejected (missing report file)` (`missing-report`);
  a report failing `authored-claims-check.mjs` or `evidence-completeness-check.mjs --task <id>` (its
  `cmd:` held to the task's gate through this ledger's plan) appends `outcome=rejected (intake bounce)` with its findings file as `ref=` (`bounce`); a clean one appends
  `outcome=complete` (`review`), whose result carries the reviewer's `reviewModel`, `reviewDispatchModel`, `reviewEffort` and `reviewDecision`, and `earlyProof` (the early proof, below). Each of these writes the `dispatch` row. With
  `--compose-review`, `review` also composes the reviewer brief and runs the reviewer dispatch above
  in-process, adding `reviewBriefPath`, `findingsPath` and `reviewRound`; a `review-round` for that
  round already after the latest `report-received` makes it write nothing and print those paths. The brief
  asks for proof that a test ran when the after capture does not say (`references/evidence.md` § Whether a test ran).
- `node "${CLAUDE_PLUGIN_ROOT}/src/execute/task-verdict.mjs" --run <run-id> --task <id> [--round <n>] [--findings <path>] [--evidence-class red-green|green-green|convention] [--subject "<subject>" [--plan <path>] [--test-cmd "<cmd>"] [--trailers "<lines>"] [--culprit <slug>]]`
  once the reviewer's envelope returns, against that round's `review-round` line (exit 2 once a later
  task line it did not write acted on it). Unset: the latest round, its findings path, the plan's evidence
  class and, for a commit, the ledger's plan and the task's gate. An absent findings file appends
  `review-verdict outcome=rejected (missing findings file)`, and one that yields no verdict (no
  `Verdict:` outside a fenced quote — a whole-file fence is none — two that disagree, `needs-changes`
  lacking a valid `Culprit:`, `accept` with a critical or high finding)
  `outcome=rejected (unparseable findings file: <reason>)`, `<reason>` one of `no verdict line`,
  `conflicting verdicts`, `needs-changes without a valid culprit`, `accept lists a blocking finding`,
  `accept without proof that a test ran` (`references/evidence.md` § Whether a test ran);
  both answer `missing-findings` with that `reason` and the `expected` verdict form;
  else `outcome=accepted`
  or `rejected (blocking <n>)`, the `verdict` row and, on `needs-changes`, the `review-reject` event row (`accepted` /
  `rejected`). A rejected round 3 writes the exhausted-unresolved status `references/resume.md` reads;
  either script returns `needs-user` at a retry cap. Given `--subject`
  (`references/commit-convention.md` § The task commit), an `accepted` verdict runs that commit
  in-process and prints its result, the verdict's own fields under `verdict`; another commit flag
  without it is a usage error.

The early proof (`src/execute/early-proof.mjs`): a `review` result of intake puts the task on the cycle's waiting
list, and the first task there gets one run of its gate, detached, on an unreferenced commit of `HEAD` plus its
changed **Files:** as they then are, its capture `.devcycle/evidence/<id>-early-gate.txt`. A task stays on the
list until its commit lands or its round is rejected, by a reviewer or a red gate (a findings file with no
verdict rejects nothing). The next run is tried at each intake, landed commit and rejection. `earlyProof`
speaks of the reporting task: `{started: true, sha, pid}` or `{started: false, reason}`, with `queued: true`
once it is on the list. No gate, no changed Files, a `**Proof paths:**` line that does not parse or a
snapshot git cannot make keeps it off; a commit proof running, another task's run still usable on this `HEAD`, a run of this report already
started or a process that cannot be launched only delays or withholds its run. A task whose run died or could
not run is not started again for that report. A checkout holds one run. The commit gate takes it as its
proof's first run, waiting while it runs, only when task, tree, parent, gate command and proof paths all equal
the commit's, and never under `--narrow-test-cmd`; any other commit ends the run and proves afresh, and the
run's task keeps its place on the list. A commit that waits says so on stderr and records its process on the
run: a run still unfinished once that process is gone is cancelled and proven afresh, so a hung one holds one
call, not every retry. `stop-cycle.mjs finalize` cancels whatever runs and empties the list.
The run record's `freshReason` says why no early run served a commit, the first that applies winning:
`narrowed` (narrowed gate), `rerun` (early run red, the rerun decided), `run-lost` (it died, could not run or
was given up), `gate-changed` (other gate or proof paths), `overtaken` (other parent), `content-changed` (other
tree), `waiting` (on the list, no run yet), `not-queued` (not on the list). It is absent with `proof: early`
and in older records.

A red green gate (`task-commit.mjs`) runs its proof once more on the same commit; green then
commits after a `gate outcome=retried (red, then green)` line. A red that persists rejects its round as
`rejected (green gate: exit <s>)` only where the proof ran, the script took the commit back, and the red
is the task's own. It is held instead when the same command also runs red on the gate commit's parent
and it names nothing that the task's commit or **Files:** holds and that parent lacks: the script writes
`gate outcome=held (environmental: red on base, exit <s>)`, returns action `gate-environmental` and writes
no `review-verdict` line, so the accept, any user decision after it and the round all stand, and the
capture keeps the parent's run after the proof line: a `# devcycle-proof-parent:` line, a
`# devcycle-proof-parent-cmd:` line and its output, so the proof line still follows the task commit's
own `# exit` line and a held capture proves nothing. A missing path neither of those holds does not
count. A command names each of its words, split at blanks, quotes and shell operators, without a
`--flag=` or `VAR=` opening or a `::test` or `:line` selector, read from the root and from each
directory a `cd`, `--prefix`, `-C`, `--cwd` or `--dir` gives, one at a time. A directory counts, also one
above a **Files:** entry, a Go `dir/...` pattern names its directory, and a wildcard is missing only when
it matches nothing on the parent. Not read, so a new file named only that way can read environmental:
`pushd`, a `cd` opening a `bash -c` or `sh -c` script, a chained `cd a && cd b`, a brace pattern and a
Python dotted module (`tests.test_new`). Called alone after a hold, `--book-held` turns the task's
latest hold into that rejection, round-3 exhaustion included; a usage error once the task has
committed since the hold. `--narrow-test-cmd "<cmd>"` runs only
while a `user-decision` line whose outcome ends with `narrowDecision`'s text (`scripts/review-loop.mjs`)
is newer than the task's latest verdict. It also needs an answer `hooks/answer-recorder.mjs` recorded in
`.devcycle/answers.jsonl` after that verdict, its question naming `task-<n>-review` and its answer
`Narrow the gate: <cmd>`, and a `<cmd>` that keeps or extends the plan gate's segments
(`narrowCommandProblem`, `scripts/review-loop.mjs`); a hand-appended line alone unlocks nothing; `--test-cmd` must be the task's own gate (`gateCommand`). The hook appends one record per
AskUserQuestion call and, for a hold's answer, the keyed `user-decision` line `task-<n>-review: <label>`
(a narrowing's ending as above), `ref=.devcycle/answers.jsonl`; `src/execute/hold-answers.mjs`
owns which answers decide. Limits: another plugin's PreToolUse hook can pre-answer AskUserQuestion, and
a deliberate Bash write to the answers file is not stopped. A narrowed run writes `gate outcome=narrowed (plan gate: <the plan's gate
command>)` before `committed`, and its capture carries a `# devcycle-proof-narrowed: plan gate=<the
plan's gate command>` line. The escalation ladder climbs on every rejection a red gate writes, and
counts a review round once (`distinctRejections` in `src/execute/task-ledger.mjs`).

A task whose plan block carries an `**Untracked output:**` line has nothing to commit. In place of the
commit and its gate, `task-commit.mjs` checks that the declared file exists, is not empty and is ignored
by git, and that no tracked file changed (by ctime) since the task's first `dispatched` line, leaving out
the **Files:** of the plan's other uncommitted tasks. It then appends `committed outcome=no commit
(untracked output)` with that file as `ref=`, writes no run-record row and returns `recorded`; a repeat
call returns the same and adds nothing. A failed check returns `output-check-failed` with a `reason` and
writes nothing; the same call completes the task once the cause is fixed. A tracked file deleted before
the task started still counts, having no ctime. So does a submodule git's diff names, whose directory
time says nothing about the files inside it.

Under a `manual` `drive:` row with `walk=session` the session implements each task itself, so
`task-commit.mjs` asks for no accept and runs no plan gate. `--test-cmd` is the task's own command, a
`convention` task's or else the one its plan block names (`taskTestCommand`, `src/execute/task-files.mjs`);
a task with neither is a usage error unless its output is untracked, and so are `--narrow-test-cmd` and
`--book-held`. A task that is not `green-green` or `convention` also needs a finished `before` capture
that is red, or a green one beside a red `red` capture, and a green `after`; an untracked output, which nothing
proves, needs in any class a green `after` of `--test-cmd`. Else the action is
`evidence-missing` with a `reason`. In either case a finished red `after` is a try instead, whatever the `before`
holds: nothing is committed, and the call writes the red-try line below with the capture as its `ref=`. The commit
is proven as above, with no early proof and no parent run.
A red takes the commit back and writes `gate outcome=red (own tests: exit <s>)`; a green that shows no test ran
(`references/evidence.md` § Whether a test ran) does the same, as `(own tests: no test ran)`. Either returns
`own-tests-red`, or `needs-user` once the task has `ROUND_CAP` (`scripts/review-loop.mjs`) such lines since its latest
`user-decision`; it rejects no round. At that count every later call answers `needs-user` and commits nothing until
such a `user-decision` line is on the ledger. With no `dispatched` line, an untracked output's check counts
tracked changes since the ledger's latest `committed` or `task=base` line.
