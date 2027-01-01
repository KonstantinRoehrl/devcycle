# Planning Waves

The Planning stage. It checks that an approved spec can be built, then cuts it into tasks whose files do
not overlap, grouped into waves that run in parallel. You get a plan to approve, or a report of what blocks it.

## Projected cost and resume

At the task cut, planning prints the projected cost of the strategy the decision table chose,
before anything is drafted: tokens and dollars. The projection comes from
[`src/plan/plan-cost.mjs`](../../../src/plan/plan-cost.mjs) and is recorded as `est` on the
`drafting-plan` row of the stage log, beside `spent`, the planning dollars so far
(`plan-stats.mjs spent --state <state.md>` prints it). `plan-strategy.mjs --sessionModel <id>` prices
the session on the model the run uses.

The printed figure says whether it is calibrated, which is decided by the passes recorded in
[`src/plan/plan-cost.mjs`](../../../src/plan/plan-cost.mjs) (`CALIBRATION`, `isCalibrated`). It records
none yet, so every figure is labelled uncalibrated. `src/measure/cost-model-fit.mjs` reads each replay's
recorded estimate, so it still reports 0 of 2 passes within ±35%. Re-projected offline with fast dispatches
priced as the policy runs them, over the replays whose old figure reproduced, the `phase3` pass's worst miss
is +28.1%, but the large-entry pass's is still +428.7%, so the estimate stays advisory (decision log,
2026-11-27, which holds the method and the replays left out).

A depth probe runs after each `plan-group-<k>` under `checkpointed`, and after each `plan-draft-<n>`
under `inline` until it has checkpointed once. When its `reset:` answer is `reset` or
`reset-at-boundary`, planning logs `plan-checkpoint-<k>`, marks the state file `handoff: ready`
and emits a mid-stage handoff, `Session ended mid-planning: group <k> of <m>`, whose context action is
`Clear + /devcycle:continue`. Nothing asks the user to accept a checkpoint. The next session resumes from disk:
[`references/resume.md`](../../../references/resume.md) § Resuming at the recorded stage reads the
planning position that `src/plan/plan-resume.mjs` prints — the tasks still to draft, then `next`, the
post-draft step to continue at (`assemble`, `gate` or `present`) — and
the context pack that
[`references/delegated-planning.md`](../../../references/delegated-planning.md) § The context pack owns.

A session that ends with no checkpoint — a usage limit, an API error — resumes from the same position,
behind the recovery gate [`references/resume.md`](../../../references/resume.md) § The not-ready question owns:
[`scripts/recovery-inventory.mjs`](../../../scripts/recovery-inventory.mjs) shows each post-draft step as
done, re-verify or redo. An assembly counts as done only while its logged hash and a fresh re-assembly
both match the plan file, and the plan gate always reruns.

At handoff, [`src/plan/plan-stats.mjs`](../../../src/plan/plan-stats.mjs) prints the planning line, whose
format [`references/handoff.md`](../../../references/handoff.md) owns, and records `estUsd` (the
whole-stage estimate, `est` plus `spent`) and `coordinatorDepthPct` on its row. Doctor's `--json` then carries, under
`planning_breakdowns`, the run's `projection` error, `taskSizes` setting each task's line estimate beside
what its commit changed, `taskSizeSummary` with their totals, the estimate error, the counts above the
task-size bound and the tasks that grew past it, and the P5 row, coordinator depth at handoff, whose bar is `<= 15%`.

## Benchmarking planning strategies

`planningStrategy` forces how planning drafts: `inline` drafts
every task in one pass, `checkpointed` drafts in segments, and `auto` runs the decision table. A pass runs
`inline` by default; `--arms inline,checkpointed` runs both. The replay benchmark (#449) runs the same specs
through each arm and scores each run against the P1–P12 planning rubric doctor's `--json` carries, so a
planning change is measured before it ships. Everything it reads and writes stays under the
gitignored `.devcycle/plan-bench/`:

- `manifest.json` — `{"entries": [{id, size, repoPath, baseSha, specPath, tasks?, execute?}]}`.
  `size` is `small`, `medium` or `large`. `tasks`, the planned task count the estimate prices, defaults
  by size, and `execute` defaults to true for `medium`, whose plans are also executed so P2 and P10 are
  measured. `node src/plan/plan-bench-corpus.mjs` proposes one from this repo's archived cycles as
  `manifest.proposed.json`; rename it once you have checked it.
- `answers/<id>.json` — `{"prompt"?, "answers": [{match, reply}]}`. A headless session cannot ask,
  so a gate ends the session with its question as text; the first unused answer whose `match` (a
  case-insensitive regular expression) finds the question is sent back on the same session, and
  each listed answer is used once. Without a file, one standing answer matches every gate, so it
  confirms triage and takes the recommended option at every later gate too.
- `passes/<pass>/<id>--<arm>/` — each replay's legs, state file, run record, transcripts and
  `outcome.json`, and per pass `results.md`, the P1–P12 table.

`node src/plan/plan-bench.mjs estimate` prints what a pass would cost and a go-ahead token. Both
`estimate` and `run` first refuse (exit 2, naming the entry) a pass whose repo, `baseSha` or spec
is missing, or whose pass id already holds a run, so a pass is never started that would die after
spending: pick a new `--pass` to rerun.
`run --go-ahead <token>` spends money, so it runs only with the token of an estimate the user
approved: it refuses past `--budget` (default $150) and stops spending once the budget is gone. The
estimate prices each arm at the measured median planning dollars per task (`src/plan/plan-cost.mjs`), so
one `small`, one `medium` and one `large` entry at their default sizes estimates $38.84, under the default
budget, and is not refused. A pass estimated above `--budget` is refused, and the refusal names the two ways
forward: a smaller corpus (fewer `--entries`, a smaller `size` or `tasks`) or an explicit `--budget` above
the estimate, which is the user's decision, not the harness's. A median is not an upper end, so the estimate
can sit below the true cost of a large cut: the current estimate for the large `checkpointed` cut is $16.80
(12 tasks at 1.4), while the `phase3-p2-large` replay spent $38.21 planning 20 tasks under a since-removed arm. `run` also refuses to
start in a driven (unattended) session, where `DEVCYCLE_DRIVE_TOKEN` is set (`estimate` stays allowed),
and refuses when the installed plugin list cannot be read, since the arm could then not be forced.
`PLAN_BENCH_STUB_ONLY=1` makes `run` refuse the real `claude` and demand `--claude <stub>`; the tests set
it, so no test can launch a paid pass however it is started. `--leg-timeout <seconds>` (default 7200)
kills a leg that outlives it and records its replay as an `error`. A leg that never reports its cost, one
killed at that timeout or one that ends with no result event, is charged the spend cap it ran under, which is the
budget still unspent, so a pass that loses a leg stops there and its total stays within `--budget`. Each replay plans in a scratch clone
on `dev` at `baseSha`, so execution cuts its own topic branch as in a real repo, with no remote to push to, loaded with `--plugin-dir` on the checkout under test, so
nothing it does touches the source repo, and its leg environment drops the driver variables
(`DEVCYCLE_DRIVE_TOKEN` and the nested-run ones). A replay that cannot start is recorded as an `error`
outcome and the pass carries on. A replay is capped at 8 legs when it only plans and 14 when it also
executes, and an executing replay whose last two execute legs moved neither the state file nor the
ledger ends `stalled`. A plan leg that ends at a mid-planning checkpoint (a ready planning handoff with no plan, after the leg logged a `plan-checkpoint-<k>` key) is followed by a fresh `/devcycle:continue` leg, not scored a NO-GO, and only a plan-only replay is prompted to stop at the planning handoff: the cycle records the prompt as its `request:`, and an executing replay's later legs would honour that stop. A leg a usage limit stopped (a rejected `rate_limit_event`; or, in a leg that ended in an error or with no result, an `api_retry` still waiting for a limit's reset, or an error result whose text names the limit; an error result with a stated status other than 429 is no limit whatever else it reported; all read by [`scripts/usage-limit.mjs`](../../../scripts/usage-limit.mjs)) is waited out to its reset plus a minute and its session resumed, and it does not count toward the leg cap; a limit with no reset, one more than 6 hours off, or a fourth in one replay ends the replay `rate-limited`. A leg that ended because the API could not be reached has its session resumed after five minutes, at
most three times a replay. A leg Claude Code flags as an error only because auto mode could not check
one of its actions is read as finished: that action did not run, the session went on without it, and
the replay is scored as it ended. A resumed session reports its running total, so a resumed leg is
counted as what that total grew by. Each replay directory also keeps its run's `stage-log.jsonl`. `score --pass <pass>` re-scores a finished pass for free, counting only the replays the pass started, and
flags in the Outcome column a replay whose state file's `knobs:` line resolved a `planningStrategy` other
than its arm (`arm-mismatch`) or none (`arm-unverified`; the run record does not carry that knob), and
`node src/measure/cost-model-fit.mjs --runs <runs dir>` fits each role's startup floor F, turns t, reads r
and output o from the `agent-cost` rows a pass collected. [`docs/platform-notes.md`](../../platform-notes.md) § (r)
records how a headless session is driven through its gates.

[`src/plan/plan-cost.mjs`](../../../src/plan/plan-cost.mjs) owns every figure a pass prices with, but the
two readers use different ones: `estimate` reads the per-task rates (`PLANNING_RATES` and
`EXECUTION_RATE`, which `src/plan/plan-bench.mjs` imports) and the projection at the task cut reads the
token profile and drafting shape (`PROFILE` and `DRAFT_SHAPE`). The per-task rates were refit on 2026-11-22 from the
benchmark's scored replays (decision log, same date). The two stay separate until a benchmark pass fits one
from the other, and until then the projection is labelled uncalibrated. `node src/measure/cost-model-fit.mjs --rates <dir> [--json]`
searches `<dir>` recursively for `results.json`, one pass per file found, and reports each arm's
planning dollars per task, each replay's projection error and a calibration verdict. A pass's error is its worst replay's, the signed miss of
largest magnitude, so misses of opposite sign cannot cancel the way they would in a median. That verdict does
not set the projection's `calibrated` flag, which reads the passes recorded in
[`src/plan/plan-cost.mjs`](../../../src/plan/plan-cost.mjs) (`CALIBRATION`).

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — where Planning sits, between Brainstorm and
  Execution.
- Source: [`playbooks/planning-waves.md`](../../../playbooks/planning-waves.md) — what it does, step by step.
