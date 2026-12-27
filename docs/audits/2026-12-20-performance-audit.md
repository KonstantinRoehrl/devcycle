# Performance audit — the timing baseline for the overhaul

Overhaul step 03c of #593, issue #650. Date 2026-12-20. `dev` is at `4f921195`. `mine` and `bench` were run on the checkout at `290e6565` (branch `chore/performance-audit-650`, five commits ahead of `dev`), installed plugin 0.41.4; the two capture replays below were run earlier, at `7d450d21`.

This audit is the timing baseline that overhaul steps 09–14 (#602–#607) cite and re-measure against with `node scripts/perf-baseline.mjs mine` and `bench`. It fixes no finding: every finding goes to its owning step, and a trivial one is marked a quick-fix candidate for a later short cycle. It is offline evidence only: no paid run, no headless `claude -p` session, no `--debug` session. A figure with no record reads `unknown`, never 0.

**Environment** (recorded in `.devcycle/perf/env.txt`, local and not committed; the bench's own header carries the same machine, Node and Claude Code lines):

| Item | Value |
| --- | --- |
| Machine | Apple M1 Pro, 10 cores (`sysctl -n machdep.cpu.brand_string hw.ncpu`) |
| Node | v26.4.0 (`node --version`) |
| Claude Code | 2.1.353 (`claude --version`) |
| Plugin, installed | devcycle 0.41.4 (`~/.claude/plugins/installed_plugins.json`) |
| Load average (1, 5, 15 min), bench run 1 | 2.79, 3.50, 7.30 at its start; 5.97, 7.28, 8.31 at its end |
| Load average, bench repeat run | 4.54, 6.71, 8.04 at its start; 20.22, 20.70, 14.41 at its end |

**How quiet the machine was.** Both bench runs started at a 1-minute load average under 5 on 10 cores; the repeat run's load climbed to 20 by its end, from other sessions on the shared machine. The two runs agree: 15 of the 20 hooks' active medians are within 1.25× of each other, the widest gap is 2.7× (an acting hook that answers with a denial, `block-main-thread-browser.mjs`, 38.1 ms against 102.3 ms), and 46 of the 50 timed scripts are within 1.25× (the widest gap is 1.45×) (verified: a node comparison over `.devcycle/perf/bench.json` and `bench-repeat.json`). Hook and script figures are still read as a range between the two runs, not as one number. The two capture replays were run on a loaded machine (load average 4 to 147 and 5 to 103; the load at each step is in the raw files named below), so those figures carry that load.

## How to re-measure

Commands (run from the repo root, on a machine as quiet as it can be made, one at a time):

```text
mkdir -p .devcycle/perf
node scripts/perf-baseline.mjs bench --json > .devcycle/perf/bench.json
node scripts/perf-baseline.mjs bench --json > .devcycle/perf/bench-repeat.json
node scripts/perf-baseline.mjs mine --since 0.40.0 --labels .devcycle/perf/labels.json --bench .devcycle/perf/bench.json --json > .devcycle/perf/mine.json
node scripts/perf-baseline.mjs mine --since 0.40.0 --labels .devcycle/perf/labels.json --bench .devcycle/perf/bench.json > .devcycle/perf/mine.md
```

`labels.json` maps each private repo's slug to its anonymous label (`web app A`, `web app B`, `small CLI`); it stays local. `mine` needs the corpus under `~/.claude/devcycle/runs` and the transcripts those run records name. If it runs out of memory, set `NODE_OPTIONS=--max-old-space-size=12288`; it did not here. `bench` takes about three and a half minutes.

The per-cycle table and the hook shares below are sums over a run's stages of one field of `mine.json`, then the median over runs, with the same median `mine` uses (the average of the two middle values for an even sample). To reproduce them:

```text
node -e '
const m = JSON.parse(require("fs").readFileSync(".devcycle/perf/mine.json", "utf8"));
const med = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const sum = (r, f) => Object.values(r.stages).reduce((t, s) => t + f(s), 0);
const hooks = m.runs.map((r) => sum(r, (s) => s.machine.hooksMs));
const wall = m.runs.map((r) => sum(r, (s) => s.wallMs));
const active = m.runs.map((r) => sum(r, (s) => s.agentActiveMs));
console.log("hooks per cycle", med(hooks) / 1000, "s");
console.log("hooks share of wall-clock", 100 * med(hooks.map((h, i) => h / wall[i])), "%");
console.log("hooks share of agent-active", 100 * med(hooks.map((h, i) => h / active[i])), "%");'
```

Replay procedure for a wave (the two waves in this audit were replayed this way):

1. Take the run's plan and ledger: the wave's base commit, each task's `**Files:**` and the plan's `**Verification gate:**`. Write each task's pinned test command by the rule in `references/plan-task-format.md` § The task block (**Test command**): the task's own tests and those of its files' direct importers, never the gate.
2. Copy the checkout's working tree into a scratch directory, without `.git` and without `node_modules` (`rsync -a --exclude .git --exclude node_modules <checkout>/ <scratch>/`), and symlink each original `node_modules` into the copy. Read the commit the copy is at from the checkout's `.git/HEAD` and the ref file it names, never by running git against that repository. The copy is at the checkout's current commit, not at the wave's base, so label every replayed figure "replay at `<sha8>`; wave base `<base8>`".
3. Time each pinned command and each segment of the gate three times with `/usr/bin/time -p sh -c '<cmd>'`, one at a time, recording `uptime` before each; keep the median. The whole-gate figure is the median over reps of the sum of its segments, each segment run on its own so a red segment does not hide the timing of the ones after it.
4. Count each task's capture runs in the implementer transcripts and give every run beyond the nominal two (before and after) one cause: sibling pollution (#660), lost without evidence such as `ENOBUFS` (#653), or unattributed. Each rerun is credited once.
5. Remove the scratch directory.

## Definitions

`scripts/perf-mine.mjs` (`DEFINITIONS`) owns every definition. `mine` prints them first in every report (`node scripts/perf-baseline.mjs mine --since 0.40.0`, the `## Definitions` section); this audit restates none of them. The one rule the wait figures rest on, quoted: "A `user` record Claude Code writes when a background task or agent finishes (`origin.kind` of `task-notification`) is not a prompt, and neither is a tool result or a meta record." Where a figure below depends on another definition (the union that makes agent work, the attended and unattended split, "columns sum, agent work does not"), it names the bullet.

## The measuring instrument

The first version of `mine` and `bench` over-counted: it read a background task's completion as a person's prompt, so hours of unattended work landed in user wait; it added concurrent work up as if serial and printed a negative agent work in three stages; and it timed only twelve of the scripts a stage runs. The branch review of this cycle caught it. The repairs are two commits: `e6cc6a6a` (`scripts/perf-mine.mjs`: prompts, wait clipped to the stage window, the union that makes agent work, the attended and unattended split) and `290e6565` (`scripts/perf-bench.mjs`: every offline boundary script timed, each hook proved to act on an acting input). Every figure in this audit was regenerated from the repaired instrument; none was carried over from the first version. What is still not known is in the coverage statement.

## The sample

The sample is every run on 0.40.0 or later that reached execution: **44 runs** (`node scripts/perf-baseline.mjs mine --since 0.40.0` prints the count, the by-repo split and the exclusions under "Sample"). By repo: devcycle 21, web app A 18, web app B 4, small CLI 1. By plugin version: 0.40.0 4, 0.40.1 6, 0.41.0 6, 0.41.1 3, 0.41.2 10, 0.41.3 11, 0.41.4 4. Run start dates run from 2026-12-09 to 2026-12-20. The run records name 186 attended and 193 unattended (driven) session rows (verified: a count over the 44 run records' `session` rows by their `driven` flag).

The sample includes this audit's own cycle (`25ef260293c84a15`) and one more devcycle run on 0.41.4 (`2fab2dc120fc57da`); neither had reached its finish stage when mined, so their later stages are partial. `mine` has no flag to leave a run out; dropping both moves the execution medians to a user wait of 403 s, agent-active of 4519 s and agent work of 474 s, and leaves the hook figure at 78 s per cycle (verified: a node median over `mine.json` without those two run ids). The figures below keep all 44.

Excluded: 266 runs below 0.40.0 and 3 that never reached execution. Runs with a missing transcript: 0. Transcript records that could not be placed: 0 (both from `mine`'s "Sample" section). Stages whose agent work is unknown: 0 of 248; stages with negative agent-active time or a user wait above wall-clock: 0 of 248 (verified: a node scan of `mine.json`).

## Per stage

Each cell is median / p90 over the runs where it is known, with n. Source: `.devcycle/perf/mine.json` and `mine.md`, from the commands in "How to re-measure". User wait is a person's wait (the `task-notification` rule above); agent-active is wall-clock minus user wait; agent work is the stage's wall-clock outside the union of the waits and every measured item (the "Agent work" bullet of the printed definitions), less the hooks sum.

**Superseded: the review-round, agent-work and overlap figures, and finding 3.** They read recorded subagent durations, which were inflated; `docs/audits/2026-12-26-critical-path-profile.md` says where the time goes. Corrected medians for 0.40.0 to 0.41.4 (**n=50 runs**; `node scripts/perf-baseline.mjs mine --since 0.40.0 --until 0.41.4 --json`, then a per-run sum over stages): per cycle, review rounds 1925 s (p90 4594 s) and agent work 3096 s (p90 11634 s). No bench file was given, so this agent work has no hook time taken off, unlike the figures it replaces (hooks a median 78 s per cycle there). The per-cycle figures are over all 50. Per stage, review rounds / agent work: brainstorm 233 s / 465 s (n=40), planning 0 s / 539 s (n=50), execution 646 s / 610 s (n=50), branch-review 929 s / 592 s (n=50), on-device 0 s / 0 s (n=50), finish 0 s / 135 s (n=42). Overlap factor, median / p90: brainstorm 1.00 / 1.04 (n=40), planning 1.00 / 1.37 (n=48), execution 1.64 / 2.09 (n=50), branch-review 1.52 / 2.00 (n=50), on-device 1.23 / 1.65 (n=8), finish 1.03 / 2.14 (n=36), audit 2.72 / 2.72 (n=1). The sample has six more runs than this audit's 44; the per-cycle wall-clock and agent-active medians read the same as below (15463 s and 8753 s).

| Stage | Wall-clock | User wait | Agent-active | Agent work (superseded) |
| --- | --- | --- | --- | --- |
| brainstorm | 1255 s / 2946 s (n=34) | 371 s / 1769 s (n=34) | 692 s / 1201 s (n=34) | 235 s / 829 s (n=34) |
| planning | 728 s / 3416 s (n=44) | 44 s / 2175 s (n=44) | 703 s / 1981 s (n=44) | 513 s / 1505 s (n=44) |
| execution | 6400 s / 20652 s (n=44) | 321 s / 10042 s (n=44) | 4537 s / 14093 s (n=44) | 569 s / 6664 s (n=44) |
| branch-review | 3115 s / 33844 s (n=42) | 227 s / 31813 s (n=42) | 1311 s / 4891 s (n=42) | 286 s / 2866 s (n=42) |
| on-device | 0 s / 953 s (n=42) | 0 s / 118 s (n=42) | 0 s / 689 s (n=42) | 0 s / 638 s (n=42) |
| finish | 202 s / 1254 s (n=35) | 28 s / 230 s (n=35) | 153 s / 1254 s (n=35) | 119 s / 587 s (n=35) |
| audit | 4812 s / 4812 s (n=1) | 334 s / 334 s (n=1) | 4478 s / 4478 s (n=1) | 1678 s / 1678 s (n=1) |
| diagnosis | 413 s / 1035 s (n=4) | 149 s / 305 s (n=4) | 220 s / 817 s (n=4) | 189 s / 759 s (n=4) |
| scoping | 411 s / 519 s (n=2) | 239 s / 365 s (n=2) | 172 s / 190 s (n=2) | 155 s / 175 s (n=2) |

Machine and model items, one column each. **Every cell here is summed over concurrent work**: parallel implementers and parallel reviewers add up, so a cell can exceed the stage's wall-clock and none of it is time on the critical path (the "Columns sum, agent work does not" bullet). Hooks are the bench's no-op-path figure per call times the call count (run 1).

| Stage | Hooks | Scripts | Capture | Dispatch | Start-up | Hand-off | Driven model | Review rounds (superseded) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| brainstorm | 10 s / 14 s (n=34) | 2 s / 5 s (n=34) | 0 s / 0 s (n=34) | 3 s / 5 s (n=34) | 0 s / 0 s (n=34) | 0 s / 0 s (n=34) | 45 s / 71 s (n=34) | 309 s / 1383 s (n=34) |
| planning | 5 s / 22 s (n=44) | 0 s / 28 s (n=44) | 0 s / 0 s (n=44) | 0 s / 43 s (n=44) | 0 s / 12 s (n=44) | 0 s / 0 s (n=44) | 144 s / 507 s (n=44) | 0 s / 0 s (n=44) |
| execution | 35 s / 78 s (n=44) | 3795 s / 10017 s (n=44) | 1462 s / 6168 s (n=44) | 10 s / 25 s (n=44) | 14 s / 35 s (n=44) | 0 s / 0 s (n=44) | 375 s / 812 s (n=44) | 606 s / 1595 s (n=44) |
| branch-review | 18 s / 46 s (n=42) | 20 s / 73 s (n=42) | 27 s / 1055 s (n=42) | 22 s / 46 s (n=42) | 6 s / 11 s (n=42) | 0 s / 0 s (n=42) | 92 s / 251 s (n=42) | 1486 s / 10051 s (n=42) |
| on-device | 0 s / 6 s (n=42) | 0 s / 17 s (n=42) | 0 s / 0 s (n=42) | 0 s / 0 s (n=42) | 0 s / 6 s (n=42) | 0 s / 0 s (n=42) | 0 s / 22 s (n=42) | 0 s / 0 s (n=42) |
| finish | 2 s / 3 s (n=35) | 2 s / 16 s (n=35) | 0 s / 0 s (n=35) | 0 s / 0 s (n=35) | 0 s / 11 s (n=35) | 0 s / 0 s (n=35) | 4 s / 22 s (n=35) | 0 s / 0 s (n=35) |
| audit | 99 s / 99 s (n=1) | 0 s / 0 s (n=1) | 0 s / 0 s (n=1) | 239 s / 239 s (n=1) | 0 s / 0 s (n=1) | 0 s / 0 s (n=1) | 378 s / 378 s (n=1) | 17781 s / 17781 s (n=1) |
| diagnosis | 2 s / 9 s (n=4) | 0 s / 1 s (n=4) | 0 s / 0 s (n=4) | 0 s / 0 s (n=4) | 0 s / 0 s (n=4) | 0 s / 0 s (n=4) | 29 s / 48 s (n=4) | 0 s / 0 s (n=4) |
| scoping | 3 s / 3 s (n=2) | 0 s / 0 s (n=2) | 0 s / 0 s (n=2) | 0 s / 0 s (n=2) | 0 s / 0 s (n=2) | 0 s / 0 s (n=2) | 14 s / 17 s (n=2) | 0 s / 0 s (n=2) |

How concurrent each stage is: the sum of its item columns (scripts, capture, dispatch, start-up, hand-off, driven model, review rounds; not hooks, which have no interval) divided by the time those items cover outside the person's waits (`busyMs` minus user wait in `mine.json`). 1.00 means the items ran one after another; above 1, they ran at the same time. Medians over the runs where both are known.

| Stage | Overlap factor (median / p90), superseded: see the note under "Per stage" | Runs |
| --- | --- | --- |
| brainstorm | 1.04 / 2.39 | 34 |
| planning | 1.00 / 1.08 | 42 |
| execution | 1.66 / 2.09 | 44 |
| branch-review | 2.43 / 8.00 | 42 |
| on-device | 1.29 / 1.84 | 8 |
| finish | 1.00 / 2.14 | 29 |
| audit | 6.81 / 6.81 | 1 |
| diagnosis | 1.00 / 1.00 | 4 |
| scoping | 1.00 / 1.00 | 2 |

Attended and unattended, from `mine`'s second table. The two classes overlap in time (an attended session stays open while the driver's sessions run), so they do not add to the stage; an unattended wait is the gap before a prompt the driver injected, not a person.

| Stage | Attended span | Attended wait | Attended active | Unattended span | Unattended wait | Unattended active | Wait between sessions |
| --- | --- | --- | --- | --- | --- | --- | --- |
| brainstorm | 1180 s / 2129 s (n=34) | 371 s / 982 s (n=34) | 692 s / 1201 s (n=34) | 0 s / 0 s (n=34) | 0 s / 0 s (n=34) | 0 s / 0 s (n=34) | 0 s / 0 s (n=34) |
| planning | 728 s / 2041 s (n=44) | 17 s / 144 s (n=44) | 703 s / 1981 s (n=44) | 0 s / 0 s (n=44) | 0 s / 0 s (n=44) | 0 s / 0 s (n=44) | 0 s / 2152 s (n=44) |
| execution | 5128 s / 17907 s (n=44) | 135 s / 1888 s (n=44) | 4537 s / 14093 s (n=44) | 4322 s / 11593 s (n=44) | 0 s / 0 s (n=44) | 4322 s / 11593 s (n=44) | 25 s / 6254 s (n=44) |
| branch-review | 1379 s / 6611 s (n=42) | 14 s / 514 s (n=42) | 1310 s / 4891 s (n=42) | 15 s / 25 s (n=42) | 0 s / 0 s (n=42) | 15 s / 25 s (n=42) | 163 s / 31813 s (n=42) |
| on-device | 0 s / 694 s (n=42) | 0 s / 11 s (n=42) | 0 s / 689 s (n=42) | 0 s / 0 s (n=42) | 0 s / 0 s (n=42) | 0 s / 0 s (n=42) | 0 s / 95 s (n=42) |
| finish | 177 s / 1254 s (n=35) | 13 s / 183 s (n=35) | 153 s / 1254 s (n=35) | 0 s / 0 s (n=35) | 0 s / 0 s (n=35) | 0 s / 0 s (n=35) | 0 s / 160 s (n=35) |
| audit | 4812 s / 4812 s (n=1) | 334 s / 334 s (n=1) | 4478 s / 4478 s (n=1) | 0 s / 0 s (n=1) | 0 s / 0 s (n=1) | 0 s / 0 s (n=1) | 0 s / 0 s (n=1) |
| diagnosis | 413 s / 1035 s (n=4) | 149 s / 305 s (n=4) | 220 s / 817 s (n=4) | 0 s / 0 s (n=4) | 0 s / 0 s (n=4) | 0 s / 0 s (n=4) | 0 s / 0 s (n=4) |
| scoping | 411 s / 519 s (n=2) | 239 s / 365 s (n=2) | 172 s / 190 s (n=2) | 0 s / 0 s (n=2) | 0 s / 0 s (n=2) | 0 s / 0 s (n=2) | 0 s / 0 s (n=2) |

Observations:

- Execution is not mostly a person's wait. Its wall-clock median is 6400 s against a user wait of 321 s (p90 10042 s) and agent-active of 4537 s; the attended wait is 135 s at the median and the wait between sessions 25 s (p90 6254 s). Branch-review is the same: wall-clock 3115 s, user wait 227 s median but 31813 s at p90, the days a branch review can sit open.
- (Superseded figures: see the note under "Per stage".) Agent work in execution is 569 s (p90 6664 s) and in branch-review 286 s, and both are floors, not measures of how long the agent worked: `dispatch-health --wait` and the proof inside `task-verdict` are boundary scripts, so their intervals count as machine items, and the implementers' own coding during them falls inside those intervals (assumption: from the definition of a boundary script and the 2702 s a cycle that `dispatch-health` calls sum to; the instrument cannot separate an implementer's work from the coordinator's wait on it).
- (Superseded figures: see the note under "Per stage".) In the serial stages (overlap factor about 1: brainstorm, planning, finish) agent work reads straight: planning 513 s of 703 s agent-active, brainstorm 235 s of 692 s, finish 119 s of 153 s.
- The audit, diagnosis and scoping rows are n=1, n=4 and n=2: shown for completeness, not read.

Per cycle (summed over a run's stages; the summed items are over concurrent work, labelled again in the table). Source: `mine.json`, by the snippet in "How to re-measure".

| Per cycle (sum over a run's stages) | Median | p90 | Runs |
| --- | --- | --- | --- |
| Wall-clock | 15463 s | 65565 s | 44 |
| User wait | 4662 s | 46429 s | 44 |
| Agent-active | 8753 s | 26448 s | 44 |
| Agent work (superseded) | 2500 s | 11232 s | 44 |
| Hooks | 78 s | 204 s | 44 |
| Scripts | 3892 s | 10413 s | 44 |
| Capture | 1594 s | 7188 s | 44 |
| Dispatch latency | 35 s | 139 s | 44 |
| Session start-up | 25 s | 72 s | 44 |
| Driver hand-off | 0 s | 0 s | 44 |
| Driven model | 666 s | 1762 s | 44 |
| Review rounds (superseded) | 2419 s | 20746 s | 44 |

## Hooks

`bench` times each hook as a fresh process, one at a time, with a cycle at execution joined by the fixture session (active) and a repo with no cycle (idle). Run 1 is `bench.json`, the run `mine --bench` charged; the repeat run is `bench-repeat.json`, run right after. **Path** says what the active call did: `no-op` is the early return a normal call takes (it wrote nothing and decided nothing), `acts` is a call that wrote a file or gave a decision. `mine` charges every call at its no-op figure, so the hook cost per cycle below is the no-op path; the acting paths follow in their own table.

| Hook | Event and tool | Path | Active, run 1 (median / p95) | Idle, run 1 | Driven, run 1 | Output bytes | Active, repeat run |
| --- | --- | --- | --- | --- | --- | --- | --- |
| block-destructive-git.mjs | PreToolUse Bash | no-op | 41.5 / 43.8 ms | 40.5 / 44.7 ms | 63.6 / 67.9 ms | 0 | 40.1 / 43.1 ms |
| stop-guard.mjs | PreToolUse Bash | no-op | 33.8 / 35.4 ms | 34.0 / 36.5 ms | unknown | 0 | 34.8 / 36.5 ms |
| block-destructive-git.mjs | PreToolUse Bash (commit) | no-op | 40.5 / 44.3 ms | 38.1 / 40.8 ms | 65.9 / 69.1 ms | 0 | 40.6 / 43.6 ms |
| stop-guard.mjs | PreToolUse Bash (commit) | no-op | 34.8 / 36.1 ms | 33.4 / 36.2 ms | unknown | 0 | 33.9 / 35.0 ms |
| workload-sensor.mjs | PostToolUse Bash | no-op | 49.5 / 53.4 ms | 35.5 / 37.7 ms | unknown | 0 | 49.2 / 54.4 ms |
| process-sensor.mjs | PostToolUse Bash | no-op | 33.3 / 36.3 ms | 33.8 / 37.2 ms | unknown | 0 | 33.9 / 36.8 ms |
| leftover-sensor.mjs | PostToolUse Bash | no-op | 32.9 / 35.5 ms | 34.0 / 35.9 ms | unknown | 0 | 33.3 / 36.4 ms |
| answer-recorder.mjs | PreToolUse Write | no-op | 34.3 / 35.8 ms | 34.1 / 36.8 ms | unknown | 0 | 33.4 / 35.7 ms |
| stop-guard.mjs | PreToolUse Write | no-op | 33.4 / 36.7 ms | 34.0 / 36.3 ms | unknown | 0 | 34.4 / 35.7 ms |
| stop-guard.mjs | PreToolUse Read | no-op | 34.0 / 34.6 ms | 34.1 / 36.4 ms | unknown | 0 | 33.9 / 36.7 ms |
| stop-guard.mjs | PreToolUse Agent | no-op | 34.4 / 37.7 ms | 33.5 / 36.4 ms | unknown | 0 | 37.1 / 44.0 ms |
| stop-guard.mjs | PreToolUse AskUserQuestion | no-op | 34.6 / 36.4 ms | 34.6 / 47.2 ms | unknown | 0 | 35.1 / 36.5 ms |
| process-sensor.mjs | PostToolUse Agent | no-op | 36.9 / 50.3 ms | 37.8 / 51.7 ms | unknown | 0 | 33.8 / 35.0 ms |
| answer-recorder.mjs | PostToolUse AskUserQuestion | acts | 55.2 / 63.5 ms | 49.2 / 55.7 ms | unknown | 0 | 46.8 / 83.7 ms |
| block-main-thread-browser.mjs | PreToolUse mcp navigate | acts | 38.1 / 49.5 ms | 41.3 / 49.9 ms | unknown | 315 | 102.3 / 224.0 ms |
| stop-guard.mjs | PreToolUse mcp navigate | no-op | 36.9 / 39.4 ms | 36.6 / 39.4 ms | unknown | 0 | 47.5 / 61.4 ms |
| process-sensor.mjs | Stop | no-op | 45.7 / 50.5 ms | 47.2 / 57.3 ms | unknown | 0 | 46.7 / 54.4 ms |
| dispatch-sensor.mjs | Stop | no-op | 82.9 / 102.5 ms | 86.3 / 124.5 ms | unknown | 0 | 64.6 / 69.3 ms |
| proceed-guard.mjs | Stop | no-op | 78.7 / 116.1 ms | 69.9 / 114.1 ms | unknown | 0 | 57.8 / 61.3 ms |
| dispatch-sensor.mjs | SubagentStop | no-op | 129.8 / 277.1 ms | 96.8 / 203.5 ms | unknown | 0 | 68.0 / 107.8 ms |

The acting path of every hook: each hook on an input that makes it act, in an active repo of its own. A hook that did not do what the last column says fails the bench, so none of these is the time of an early return. An acting hook runs 1.1 to 4.4 times its no-op time (the leftover sensor 144.8 ms acting against 32.9 ms no-op; the workload sensor 134.0 against 49.5; the dispatch sensor on SubagentStop 210.6 against 129.8); how many of a cycle's calls act is not recorded, so `mine`'s hook figure is a floor on the calls that act.

| Hook | Input | Run 1 (median / p95) | Repeat run | Proof the bench checks |
| --- | --- | --- | --- | --- |
| workload-sensor.mjs | PostToolUse Bash (a commit landed) | 134.0 / 210.5 ms | 109.0 / 118.4 ms | wrote a workload row to the run record |
| process-sensor.mjs | PostToolUse Bash (a background shell started) | 59.3 / 69.0 ms | 53.6 / 67.2 ms | recorded the shell in processes.jsonl |
| process-sensor.mjs | Stop (a recorded shell is gone) | 64.1 / 71.4 ms | 52.3 / 54.0 ms | retired the missing shell in processes.jsonl |
| dispatch-sensor.mjs | SubagentStop (an agent with a transcript) | 210.6 / 285.9 ms | 166.5 / 173.6 ms | wrote an agent-depth row to the run record |
| leftover-sensor.mjs | PostToolUse Bash (past its 30 s throttle) | 144.8 / 230.9 ms | 91.4 / 92.0 ms | wrote leftovers-reported.json for the run |
| stop-guard.mjs | PreToolUse Read (during a /devcycle:stop) | 58.1 / 101.0 ms | 40.6 / 42.0 ms | denied the call and wrote its stop-ack line |
| block-destructive-git.mjs | PreToolUse Bash (git stash in a live cycle) | 52.8 / 75.7 ms | 41.9 / 43.9 ms | denied the call |
| proceed-guard.mjs | Stop (at a Continue boundary, no mark run) | 83.7 / 118.4 ms | 59.5 / 61.0 ms | blocked the stop |
| block-main-thread-browser.mjs | PreToolUse mcp navigate (main thread) | 44.3 / 67.2 ms | 34.2 / 36.4 ms | denied the call |
| answer-recorder.mjs | PostToolUse AskUserQuestion (an answer) | 53.0 / 61.9 ms | 44.8 / 46.8 ms | wrote .devcycle/answers.jsonl |
| answer-recorder.mjs | PreToolUse Write (to answers.jsonl) | 38.0 / 40.9 ms | 34.2 / 36.0 ms | denied the call |

Per tool event the tool call waits for every matching hook, so an event costs the parallel critical path of that one call; the sum and the slowest hook alone are for comparison.

| Event | Hooks | Sum (median) | Slowest (median) | Parallel, run 1 (median / p95) | Parallel, repeat run |
| --- | --- | --- | --- | --- | --- |
| PreToolUse | block-destructive-git.mjs, stop-guard.mjs | 75.3 ms | 41.5 ms | 42.3 / 44.5 ms | 42.4 / 45.1 ms |
| PostToolUse | workload-sensor.mjs, process-sensor.mjs, leftover-sensor.mjs | 115.6 ms | 49.5 ms | 51.4 / 53.5 ms | 50.5 / 54.4 ms |
| PreToolUse | answer-recorder.mjs, stop-guard.mjs | 67.8 ms | 34.3 ms | 35.1 / 37.6 ms | 35.7 / 53.4 ms |
| PreToolUse | stop-guard.mjs | 34.0 ms | 34.0 ms | 33.7 / 37.7 ms | 36.0 / 42.6 ms |
| PostToolUse | process-sensor.mjs | 36.9 ms | 36.9 ms | 45.7 / 61.3 ms | 34.3 / 35.7 ms |
| PostToolUse | answer-recorder.mjs | 55.2 ms | 55.2 ms | 52.2 / 66.2 ms | 142.9 / 224.4 ms |
| PreToolUse | block-main-thread-browser.mjs, stop-guard.mjs | 75.0 ms | 38.1 ms | 40.0 / 44.7 ms | 55.1 / 78.2 ms |
| Stop | process-sensor.mjs, dispatch-sensor.mjs, proceed-guard.mjs | 207.3 ms | 82.9 ms | 126.9 / 167.9 ms | 65.8 / 74.2 ms |
| SubagentStop | dispatch-sensor.mjs | 129.8 ms | 129.8 ms | 80.5 / 115.3 ms | 64.3 / 72.6 ms |

Calls per cycle: the hook-call counts per run, median and p90 over the 44 runs (from `mine`):

| Event | Matcher | Script | Median | p90 | Runs |
| --- | --- | --- | --- | --- | --- |
| PreToolUse | `mcp__claude-in-chrome__.*` | block-main-thread-browser.mjs | 0 | 80 | 44 |
| PreToolUse | `Bash` | block-destructive-git.mjs | 723.5 | 1715 | 44 |
| PreToolUse | `Write|Edit` | answer-recorder.mjs | 65 | 144 | 44 |
| PreToolUse | `*` | stop-guard.mjs | 1047.5 | 2501 | 44 |
| PostToolUse | `Bash` | workload-sensor.mjs | 723.5 | 1715 | 44 |
| PostToolUse | `Agent|Bash|Monitor|TaskStop` | process-sensor.mjs | 757.5 | 1768 | 44 |
| PostToolUse | `Bash` | leftover-sensor.mjs | 723.5 | 1715 | 44 |
| PostToolUse | `AskUserQuestion` | answer-recorder.mjs | 9 | 16 | 44 |
| SubagentStop | `*` | dispatch-sensor.mjs | 21 | 55 | 44 |
| Stop | `*` | process-sensor.mjs | 18.5 | 48 | 44 |
| Stop | `*` | dispatch-sensor.mjs | 18.5 | 48 | 44 |
| Stop | `*` | proceed-guard.mjs | 18.5 | 48 | 44 |

Hook cost per cycle, where `mine` charges the slowest matching hook per event times its calls, with run 1's figures: **78 s median per cycle (p90 204 s)**, which is 0.55 % of a run's wall-clock and 0.90 % of its agent-active time (the median over runs of each run's ratio; the ratio of the two medians gives 0.50 % and 0.89 %). Charged with the repeat run's figures it is 77 s (0.54 % and 0.88 %) (verified: the snippet in "How to re-measure", on `mine.json` and the same command run with `--bench .devcycle/perf/bench-repeat.json`). The hooks are summed over concurrent transcripts, so against wall-clock the ratio can only overstate, and it is still under 1 %. The three events that make the sum, as arithmetic over the tables above and the call counts (not a `mine` output): PostToolUse Bash 51.4 ms × 723.5 calls = 37 s, PreToolUse Bash 42.3 ms × 723.5 calls = 31 s, and the `*` stop-guard alone on the 324 calls that are not Bash (1047.5 − 723.5) at 33.7 ms = 11 s. A stress bound, assuming every Bash call took the slowest acting path of its event (144.8 ms for PostToolUse, 52.8 ms for PreToolUse): about 153 s per cycle, 1.0 % of wall-clock and 1.8 % of agent-active time; the real figure lies between 78 s and that.

**devcycle's marginal cost against another plugin's hook on the same event: partly known, mostly `unknown`.** The transcripts record each hook's duration (`hook_success` attachments, 1540 transcripts scanned), but most records name a hook only as "command hook N", and the plugin that owns it is not in the record, so those stay unattributed. The figures come from a one-off local scan saved in `.devcycle/perf/hook-durations.json` (local, not committed; no committed script produces it, an assumption that the scan was not kept). Two recorded hooks carry a command that shows they are not devcycle's, both from other plugins: a PostToolUse shell script (median 61 ms over 3911 calls, p95 259 ms) and a PreToolUse command-line hook (median 21 ms over 6481 calls, p95 50 ms). Against devcycle's own bench figures on the same events (recorded versus bench, so not the same instrument; assumption: the other hooks match Bash): devcycle's PostToolUse Bash path is 51.4 ms (run 1) to 50.5 ms (repeat), below the other plugin's 61 ms, so on that event devcycle adds nothing to the critical path while that hook is present; its PreToolUse Bash path is 42.3 ms against the other plugin's 21 ms, so devcycle sets the critical path there and its marginal cost is the 21 ms between them, up to its whole 42 ms if the other hook were absent. Nothing is claimed for an event where an unattributed hook is the slower one: the slowest unattributed PostToolUse and Stop hooks (median 54 ms over 27341 calls, and 418 ms over 1029 calls) may or may not be devcycle's. What would close the rest: a plugin-name field on the recorded hook, or a bench run with only devcycle enabled against one with the other plugins enabled.

The hooks module (nine handlers, in process):

| Handler | In process, run 1 (median / p95) | Repeat run |
| --- | --- | --- |
| turn.start | 0.054 ms / 0.253 ms | 0.052 ms / 0.291 ms |
| session.end | 0.000 ms / 0.002 ms | 0.001 ms / 0.003 ms |
| agent.spawn | 0.002 ms / 0.008 ms | 0.002 ms / 0.007 ms |
| turn.step | 0.004 ms / 0.012 ms | 0.005 ms / 0.014 ms |
| tool.call | 0.021 ms / 0.082 ms | 0.026 ms / 0.084 ms |
| turn.complete | 0.007 ms / 0.159 ms | 0.007 ms / 0.012 ms |
| session.start | 0.001 ms / 0.005 ms | 0.001 ms / 0.226 ms |
| ui.render | 0.014 ms / 0.032 ms | 0.013 ms / 0.031 ms |
| session.measure | 0.000 ms / 0.002 ms | 0.001 ms / 0.002 ms |

| Mod-sink mode | Fresh process, run 1 (median / p95) | Repeat run |
| --- | --- | --- |
| check-joined | 60.8 / 82.3 ms | 47.9 / 51.7 ms |
| append | 115.5 / 137.6 ms | 92.8 / 95.2 ms |

The harness's own dispatch around the module: `unknown` (not measurable offline). How often the two mod-sink modes run in a cycle: `unknown` (no per-mode count is recorded in transcripts).

## Boundary scripts

Per script: the bench's fresh-process median and p95 (run 1 and the repeat run), and the census from `mine`: calls in the sample, calls per cycle, the summed time per cycle, and the mined per-call time (the `tool_use` record to its `tool_result`, from `mine.json`'s `runs[].scripts`). The calls-per-cycle and summed columns are medians over all 44 runs, a run with no call counting as 0. The summed time is over concurrent work, not critical-path time. The mined time includes the tool round trip, so it reads about 0.5–2 s for a script whose fresh process takes 35–230 ms: the cost of a call is mostly the call, not the script (assumption: the round trip is the difference, not measured separately). The bench runs each script against a small fixture, so a script that scans a tree (`duplication-check`, `hygiene-sweep`) is timed on devcycle's own source and not on a real repo's size. `capture-evidence` is the capture component, kept out of the other scripts' census by `mine`'s capture row. `nope` is a call to a script of that name found in one transcript.

| Script | Bench, run 1 (median / p95) | Bench, repeat run | Calls in the sample | Calls per cycle (median) | Summed per cycle (median) | Per call, mined (median / p90) |
| --- | --- | --- | --- | --- | --- | --- |
| authored-claims-check | 41.3 / 52.3 ms | 35.4 / 38.2 ms | 928 | 18 | 18.9 s | 0.49 s / 2.47 s |
| blast-radius-check | 42.0 / 53.5 ms | 37.0 / 38.8 ms | 9 | 0 | 0.0 s | 0.79 s / 2.57 s |
| capture-evidence | 94.3 / 128.9 ms | 68.9 / 70.9 ms | 0 | 0 | 0.0 s | unknown |
| contract-staleness-check | 47.9 / 81.9 ms | 35.1 / 37.0 ms | 0 | 0 | 0.0 s | unknown |
| cross-task-check | not a boundary script in the bench | unknown | 1 | 0 | 0.0 s | 0.32 s / 0.32 s |
| dead-export-check | 101.9 / 159.1 ms | 83.4 / 86.0 ms | 0 | 0 | 0.0 s | unknown |
| depth-probe | 61.4 / 78.4 ms | 49.7 / 52.9 ms | 173 | 3 | 3.0 s | 0.68 s / 1.78 s |
| dispatch-health | 86.7 / 150.5 ms | 59.9 / 63.3 ms | 675 | 13 | 2702.4 s | 136.21 s / 590.54 s |
| doctor | not benched (reason below) | unknown | 0 | 0 | 0.0 s | unknown |
| dream | not benched (reason below) | unknown | 109 | 2 | 1.6 s | 0.69 s / 1.98 s |
| drive-execution | not benched (reason below) | unknown | 202 | 4 | 8.2 s | 1.46 s / 5.02 s |
| drive-row | 61.5 / 81.4 ms | 47.5 / 48.5 ms | 32 | 1 | 0.8 s | 0.96 s / 2.71 s |
| drive-signal | 46.3 / 50.9 ms | 40.7 / 44.6 ms | 41 | 0.5 | 0.1 s | 0.35 s / 1.10 s |
| duplication-check | 1557.9 / 2304.7 ms | 1528.6 / 9566.4 ms | 0 | 0 | 0.0 s | unknown |
| evidence-capture | not a boundary script in the bench | unknown | 1 | 0 | 0.0 s | 0.15 s / 0.15 s |
| evidence-completeness-check | 56.4 / 68.2 ms | 57.5 / 68.8 ms | 76 | 1 | 0.6 s | 0.51 s / 4.69 s |
| find-state-files | 74.5 / 92.7 ms | 80.7 / 94.2 ms | 142 | 3 | 7.2 s | 1.00 s / 10.76 s |
| foreign-change-check | 46.5 / 51.1 ms | 51.5 / 70.8 ms | 21 | 0 | 0.0 s | 0.48 s / 13.50 s |
| git-policy | 46.7 / 64.4 ms | 46.3 / 47.7 ms | 1 | 0 | 0.0 s | 0.06 s / 0.06 s |
| graph-availability | 38.5 / 47.0 ms | 35.8 / 38.1 ms | 0 | 0 | 0.0 s | unknown |
| handoff-mark | 51.2 / 54.7 ms | 48.1 / 50.2 ms | 400 | 8 | 8.3 s | 0.78 s / 2.11 s |
| hygiene-sweep | 4115.9 / 4286.2 ms | 4279.8 / 12571.7 ms | 0 | 0 | 0.0 s | unknown |
| interface-lock | 44.3 / 46.6 ms | 49.0 / 50.3 ms | 2 | 0 | 0.0 s | 0.44 s / 0.52 s |
| issue-intake | not benched (reason below) | unknown | 0 | 0 | 0.0 s | unknown |
| issue-triage | not benched (reason below) | unknown | 0 | 0 | 0.0 s | unknown |
| ledger-slot | 50.8 / 53.4 ms | 53.9 / 56.3 ms | 19 | 0 | 0.0 s | 0.80 s / 3.00 s |
| leftover-processes | 75.4 / 78.2 ms | 78.3 / 83.6 ms | 0 | 0 | 0.0 s | unknown |
| lens-results | 64.3 / 66.7 ms | 66.4 / 69.1 ms | 166 | 3.5 | 2.8 s | 0.72 s / 1.85 s |
| maintenance-findings | 66.8 / 70.3 ms | 67.5 / 69.6 ms | 0 | 0 | 0.0 s | unknown |
| model-policy | 46.5 / 52.2 ms | 49.1 / 56.7 ms | 12 | 0 | 0.0 s | 0.54 s / 1.45 s |
| move-cycle | 74.9 / 78.2 ms | 75.1 / 82.2 ms | 0 | 0 | 0.0 s | unknown |
| nope | not a boundary script in the bench | unknown | 1 | 0 | 0.0 s | 0.07 s / 0.07 s |
| on-device-launch | not benched (reason below) | unknown | 23 | 0 | 0.0 s | 2.91 s / 9.09 s |
| on-device-routing | 54.0 / 56.0 ms | 52.7 / 54.6 ms | 8 | 0 | 0.0 s | 0.88 s / 2.07 s |
| plan-assemble | 50.3 / 52.4 ms | 52.4 / 54.6 ms | 9 | 0 | 0.0 s | 2.57 s / 3.19 s |
| plan-check | 139.5 / 154.8 ms | 155.1 / 164.7 ms | 125 | 0 | 0.0 s | 0.65 s / 1.22 s |
| plan-resume | 47.6 / 55.2 ms | 51.3 / 55.2 ms | 5 | 0 | 0.0 s | 0.40 s / 0.94 s |
| plan-stats | 101.6 / 105.5 ms | 106.2 / 115.3 ms | 2 | 0 | 0.0 s | 0.70 s / 0.70 s |
| plan-strategy | 48.8 / 50.5 ms | 48.6 / 50.6 ms | 11 | 0 | 0.0 s | 0.35 s / 0.58 s |
| platform-sources | not benched (reason below) | unknown | 0 | 0 | 0.0 s | unknown |
| pr-diff-anchor | not benched (reason below) | unknown | 0 | 0 | 0.0 s | unknown |
| pr-review-intake | not benched (reason below) | unknown | 0 | 0 | 0.0 s | unknown |
| pr-review-post | not benched (reason below) | unknown | 0 | 0 | 0.0 s | unknown |
| pricing | not a boundary script in the bench | unknown | 1 | 0 | 0.0 s | 6.51 s / 6.51 s |
| read-section | 35.8 / 40.4 ms | 35.5 / 36.8 ms | 877 | 15 | 12.0 s | 0.47 s / 1.55 s |
| recovery-inventory | 72.6 / 74.5 ms | 74.2 / 76.7 ms | 2 | 0 | 0.0 s | 1.35 s / 2.28 s |
| redaction-check | 40.7 / 44.0 ms | 39.8 / 42.9 ms | 16 | 0 | 0.0 s | 1.21 s / 3.43 s |
| resolve-knobs | 34.8 / 35.9 ms | 35.9 / 37.9 ms | 310 | 6 | 12.3 s | 1.97 s / 4.02 s |
| resume-check | 152.9 / 174.2 ms | 159.3 / 170.8 ms | 87 | 2 | 2.3 s | 1.43 s / 2.46 s |
| review-depth | not a boundary script in the bench | unknown | 24 | 0 | 0.0 s | 0.70 s / 1.69 s |
| review-loop | not a boundary script in the bench | unknown | 1 | 0 | 0.0 s | 0.71 s / 0.71 s |
| review-risk | 93.3 / 101.8 ms | 95.1 / 101.0 ms | 5 | 0 | 0.0 s | 1.03 s / 6.64 s |
| run-record | 44.3 / 46.9 ms | 44.6 / 50.2 ms | 488 | 9.5 | 12.1 s | 0.85 s / 2.67 s |
| self-dev-check | 37.8 / 39.1 ms | 37.9 / 40.1 ms | 5 | 0 | 0.0 s | 0.94 s / 1.93 s |
| spec-claims | 43.5 / 44.5 ms | 46.2 / 48.3 ms | 15 | 0 | 0.0 s | 0.44 s / 1.36 s |
| stage-entry | 37.4 / 39.5 ms | 37.2 / 39.3 ms | 2 | 0 | 0.0 s | 0.55 s / 0.61 s |
| stage-log | 56.5 / 58.9 ms | 55.3 / 61.2 ms | 92 | 1 | 0.5 s | 0.64 s / 1.27 s |
| stamp | 34.0 / 36.5 ms | 33.6 / 36.2 ms | 226 | 4.5 | 4.5 s | 0.61 s / 2.36 s |
| stop-cycle | 76.5 / 79.4 ms | 74.8 / 79.2 ms | 35 | 0 | 0.0 s | 1.52 s / 10.72 s |
| task-commit | 206.8 / 239.3 ms | 194.4 / 208.7 ms | 37 | 0 | 0.0 s | 0.90 s / 271.87 s |
| task-dispatch | 75.9 / 81.1 ms | 77.9 / 87.3 ms | 467 | 7.5 | 5.6 s | 0.54 s / 2.42 s |
| task-files | not a boundary script in the bench | unknown | 1 | 0 | 0.0 s | 0.31 s / 0.31 s |
| task-intake | 150.0 / 158.6 ms | 149.9 / 162.8 ms | 451 | 8 | 6.4 s | 0.60 s / 2.42 s |
| task-ledger | not a boundary script in the bench | unknown | 9 | 0 | 0.0 s | 0.76 s / 2.06 s |
| task-verdict | 94.8 / 101.0 ms | 92.5 / 97.9 ms | 337 | 6 | 804.9 s | 119.60 s / 332.03 s |
| ticket-readiness | 45.3 / 47.0 ms | 44.5 / 47.5 ms | 7 | 0 | 0.0 s | 0.39 s / 1.04 s |
| wave-setup | 225.6 / 238.0 ms | 234.3 / 256.8 ms | 270 | 5 | 6.3 s | 1.27 s / 2.69 s |
| xref-check | 56.6 / 106.8 ms | 52.6 / 54.3 ms | 1 | 0 | 0.0 s | 0.06 s / 0.06 s |

The bench times **50** of the boundary scripts, each warmed up once and run 15 times, every run exiting 0 (a script that exits non-zero on any run is listed with its reason and no time instead): authored-claims-check, blast-radius-check, capture-evidence, contract-staleness-check, dead-export-check, depth-probe, dispatch-health, drive-row, drive-signal, duplication-check, evidence-completeness-check, find-state-files, foreign-change-check, git-policy, graph-availability, handoff-mark, hygiene-sweep, interface-lock, ledger-slot, leftover-processes, lens-results, maintenance-findings, model-policy, move-cycle, on-device-routing, plan-assemble, plan-check, plan-resume, plan-stats, plan-strategy, read-section, recovery-inventory, redaction-check, resolve-knobs, resume-check, review-risk, run-record, self-dev-check, spec-claims, stage-entry, stage-log, stamp, stop-cycle, task-commit, task-dispatch, task-intake, task-verdict, ticket-readiness, wave-setup, xref-check. Ten are listed as not benched, each with its reason:

- doctor: its time is the size of the person's whole ~/.claude corpus, which the bench must not read; on a fixture corpus it times an empty one
- dream: its time is the size of the person's whole ~/.claude corpus, which the bench must not read; on a fixture corpus it times an empty one
- drive-execution: starts claude sessions
- issue-intake: needs gh and the network
- issue-triage: needs gh and the network
- on-device-launch: starts a claude session
- platform-sources: needs the network
- pr-diff-anchor: needs gh and the network
- pr-review-intake: needs gh and the network
- pr-review-post: needs gh and the network

Eight scripts that `mine` found in transcripts are not boundary scripts in the bench: `cross-task-check`, `evidence-capture`, `nope`, `pricing`, `review-depth`, `review-loop`, `task-files`, `task-ledger`. Their mined time is in the table, with no bench figure.

## The capture component

`mine`'s capture row (printed under "Capture component"): 1474 capture calls, median 13 s, p90 267 s per call; the capture time is 21.9 % of agent-active time over the known stages. That percentage divides capture time summed over concurrent implementers by agent-active wall-clock, so it is not a share of any one thread's time and is not read as one. `mine` computes the capture component globally; the per-task figures below come from local scans, not from `mine`.

Two waves were replayed. Both ran on 0.41.3, before #653 shipped.

**Replay at `a2903b57` (web app A's checkout); wave base `9ecacdf1`** (verified: the `# devcycle-proof:` line in the gate evidence of the first wave-1 commit names it as that commit's parent, and the second and third wave-1 commits name the first and second as theirs). The wave: run `504d67a7`, an unattended wave of three concurrent refactor tasks, a fourth task in wave 2. Its gate's shape: format check, lint, dead-code check, a production build with the guards, the unit suite (about 4000 specs, a headless browser), and a browser suite (12 specs). The replay tree is the later state of that checkout (the files the wave edited have since moved), so the pinned commands name the specs at their current location, and the gate is red in the replay (one or two unit specs and between one and about six browser specs fail on every rep, so the segments below ran to the end but the gate does not pass).

Capture runs per task in the implementer transcripts (source: `.devcycle/perf/replay-webapp.md`, local and not committed, from the capture calls in each implementer's transcript):

| Task | Capture runs | Nominal | Reruns | Credited to #653 | Credited to #660 | Unattributed | Capture-call time, recorded |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 (first dispatch) | 7 | 2 | 5 | 0 | 0 | 5 | 1423 s |
| 2 | 5 | 2 | 3 | 0 | 0 | 3 | 1316 s |
| 3 | 9 | 2 | 7 | 2 | 3 | 2 | 3108 s |
| 1 (redispatch) | 2 | 2 | 0 | 0 | 0 | 0 | 730 s |
| Total | 23 | 8 | 15 | 2 | 3 | 10 | 6577 s |

The brief put task 3 at 8 captures; the transcript shows 9 capture runs, the first a 25 s run that failed on the format check (the brief's 8 are the later runs). The recorded total (6577 s) matches `mine`'s capture time for the run's execution stage (6583 s) to 6 s (verified: node over `mine.json`, run `504d67a7`, `stages.execution.machine.captureMs` reads 6583352 ms).

Causes, with their evidence:
- Credited to #653 (lost without evidence): two task-3 runs ended with `spawnSync sh ENOBUFS` and no capture file (verified: the transcript's capture result reads `ended without writing`, and `ENOBUFS` appears on five lines of the same transcript).
- Credited to #660 (sibling pollution): the first task-3 run ended after 25 s with a 588-byte capture file, and the same format check warned on a sibling task's untracked test file a minute later (assumption: the same file ended the first run); one full after-run failed two unit specs that belong to task 2's files; a later after-run failed the browser suite's type check on the same sibling test file (verified: the sibling's test file shows in task 3's `git status` and in task 1's own transcript).
- Unattributed: the rest. Two task-3 reruns (a seven-spec browser failure under load, and a one-spec navigation timeout that passes alone) look like contention but nothing in the record proves a sibling caused them, and one of the failing browser specs also fails in a quiet replay, so they are left unattributed. All of tasks 1 and 2's reruns are unattributed: their capture output was overwritten by the next run, and no `ENOBUFS` or sibling-owned file appears in their results (verified: `grep -c ENOBUFS` on their transcripts reads 0).

Replay timings (3 reps, median; the load average at each step's start is in `.devcycle/perf/replay-webapp.raw`, local):

| Command | Reps (s) | Median | Exit statuses |
| --- | --- | --- | --- |
| Task 1 pinned (its own specs and its importers', 122 specs) | 19.4, 17.8, 16.8 | 17.8 s | 0, 0, 0 |
| Task 2 pinned (its own specs and its importers', 370 specs) | 156.5, 156.6, 155.7 | 156.5 s | 0, 0, 0 |
| Task 3 pinned (its own specs and its importers', 274 specs) | 21.0, 42.2, 24.3 | 24.3 s | 0, 0, 0 |
| Gate: format check | 4.9, 18.9, 9.0 | 9.0 s | 0, 0, 0 |
| Gate: lint | 5.5, 21.0, 9.2 | 9.2 s | 0, 0, 0 |
| Gate: dead-code check | 1.3, 3.6, 2.0 | 2.0 s | 0, 0, 0 |
| Gate: production build with guards | 13.2, 32.6, 20.5 | 20.5 s | 0, 0, 0 |
| Gate: unit suite | 308.7, 328.8, 333.5 | 328.8 s | 1, 1, 1 |
| Gate: browser suite | 50.6, 41.4, 178.1 | 50.6 s | 1, 1, 1 |
| Whole gate (sum of segments per rep, median) | 384.2, 446.1, 552.4 | **446.1 s** | red |

The hand-written `--cmd` of the three first dispatches: task 3 ended with the format check, lint, dead-code check, the production build, three verification scripts and the unit suite narrowed with ten `--include` paths, no browser suite; task 1 ended with the full unit and browser suites after two narrowed attempts; task 2 passed its command from a file. None was the pinned command above: the plan carried no `**Test command:**` pin (it predates the pin), so the harness captured the whole gate and the implementer narrowed by hand, once per rerun.

**Replay at `7d450d21` (this checkout); wave base `489844fc`.** The wave: run `fa4f05690f54220f`, the cycle of #653, four tasks (tasks 1, 2 and 4 concurrent, task 3 in wave 2), plan `docs/superpowers/plans/2026-12-20-concurrent-wave-capture.md`, whose tasks carry pinned `**Test command:**` lines (source: `.devcycle/perf/replay-devcycle.md`, local and not committed).

| Task | Capture runs | Reruns beyond its class's own captures | Credited | Capture-call time, recorded |
| --- | --- | --- | --- | --- |
| 1 | 5 (before, red, three after) | 2 | 0 to #653, 0 to #660, 2 unattributed | 226 s |
| 2 | 2 | 0 | none | 115 s |
| 4 | 2 | 0 | none | 46 s |
| 3 | 3 (before, red, after) | 0 | none | 278 s |
| Total | 12 | 2 | 2 unattributed | 665 s |

Task 1's two extra after-runs: one reran after the unit suite showed a win32-skips test naming the new test's skip reason, the next after a macOS `sed -i` typo; both are the task's own work (unattributed).

| Command | Reps (s) | Median | Exit statuses |
| --- | --- | --- | --- |
| Task 1 pinned | 61.9, 42.9, 95.9 | 61.9 s | 0, 0, 0 |
| Task 2 pinned | 74.9, 61.6, 90.4 | 74.9 s | 0, 0, 0 |
| Task 3 pinned | 16.2, 16.2, 19.4 | 16.2 s | 0, 0, 0 |
| Task 4 pinned | 18.8, 27.7, 23.9 | 23.9 s | 0, 0, 0 |
| Gate: `validate.mjs` | 0.3, 0.6, 0.4 | 0.4 s | 0, 0, 0 |
| Gate: `redaction-check.mjs` | 0.4, 0.8, 0.7 | 0.7 s | 0, 0, 0 |
| Gate: `duplication-check.mjs` | 1.3, 1.4, 3.1 | 1.4 s | 0, 0, 0 |
| Gate: `temp-dir-check.mjs` | 0.1, 0.1, 0.1 | 0.1 s | 0, 0, 0 |
| Gate: `xref-check.mjs --strict` | 0.1, 0.1, 0.1 | 0.1 s | 0, 0, 0 |
| Gate: `node --test tests/unit/*.test.mjs` | 244.6, 391.3, 286.0 | 286.0 s | 1, 1, 1 |
| Gate: `claude plugin test .` | 2.0, 8.3, 1.8 | 2.0 s | 0, 0, 0 |
| Whole gate (sum of segments per rep, median) | 248.7, 402.5, 292.3 | **292.3 s** | red |

The unit suite exits 1 in the replay tree because the copy has no `.git` (the failing assertion reads a git exit status of 128 where 0 is expected); it ran to completion, so its time is the suite's. `claude plugin test .` ran in the replay tree.

**The step 8 arithmetic** (each input labelled `recorded` from the transcripts or `replay` from the tables above; the formulas are the brief's; the capture-evidence overhead is this audit's bench run 1, 0.094 s):

| Quantity | Web app A wave | devcycle wave |
| --- | --- | --- |
| v0.41.3 capture minutes (recorded) | 1423 + 1316 + 3108 + 730 = 6577 s (109.6 min) | 226 + 115 + 46 + 278 = 665 s (11.1 min) |
| Capture-evidence overhead per capture (bench, run 1) | 0.094 s | 0.094 s |
| Post-#653 per task: 2 × pinned median (replay) + 2 × overhead | task 1: 35.7 s; task 2: 313.2 s; task 3: 48.8 s; the task-1 redispatch: 35.7 s; total 433.4 s | task 1: 124.0 s; task 2: 150.0 s; task 3: 32.6 s; task 4: 48.0 s; total 354.6 s |
| Saved by #653 against the recorded minutes, summed over implementers | 6577 − 433.4 = 6143.6 s (102.4 min) | 665 − 354.6 = 310.4 s (5.2 min) |
| #660's remaining saving: reruns credited × replayed time | 3 reruns × task 3's pinned median 24.3 s = 72.9 s after #653 (3 × the 446.1 s gate = 1338.4 s if they stayed gate-shaped; recorded 25 + 424 + 166 = 615 s) | 0 reruns credited, 0 s |
| #661's saving: (tasks − 1) × baseline capture + (tasks − 1) × whole gate | wave of 3: 2 × 66.3 s (mean pinned median 66.2 s + overhead) + 2 × 446.1 s = 132.6 + 892.2 = 1024.8 s (17.1 min) | wave of 3: 2 × 53.7 s + 2 × 292.3 s = 107.3 + 584.6 = 691.9 s (11.5 min) |
| **Saved by #653 on the critical path** (the wave ends when its slowest task does) | **1865 s (31.1 min)**: wave 1 5136 s (task 1's 85.6 min) falls to 3965 s (task 2 becomes the slowest), a saving of 1171 s; the redispatch's 1368 s (22.8 min) falls to 674 s, a saving of 694 s | `unknown`: the per-task dispatch durations were not recorded for this wave |

The critical-path row takes each task's recorded dispatch duration (85.6, 82.8 and 63.1 minutes in wave 1, 22.8 in the redispatch; `.devcycle/perf/replay-webapp.md`), removes the task's recorded capture time and adds back the modelled post-#653 capture time, then reads the wave's end as its slowest task. It assumes the rest of a task's time is unchanged, one run, and replay medians taken on a loaded machine at a later checkout. The summed figure (6144 s) is over three concurrent implementers and is not wall-clock; the devcycle wave's recorded captures were already pinned by hand (its implementers wrote the pinned command as their own `--cmd`), so #653 leaves little there, and its 310 s difference mixes replay noise (loads from 4.7 to 103) with real narrowing, so it is not read as a measured saving.

## Findings

Ranked by the time a change would save **on the critical path** of a cycle. Only the capture component has that figure measured, on one replayed run; for every other finding the critical-path saving is `unknown`, and those are ranked below the measured ones. Two figures sit side by side in every entry and are never mixed: the **summed** seconds per cycle (the per-cycle median, summed over concurrent transcripts, an upper bound on what any change to that item could save, not a wall-clock figure) and the saving **on the critical path**. Within the unmeasured group the order is by the summed figure, which orders the upper bounds and says nothing about the order of the real savings. A cycle is a run; a cycle's figures are the per-run medians over the 44 runs. A wait is not devcycle machine time and is not a saving (finding 2).

| Rank | Finding | Summed over concurrent work, per cycle | Saving on the critical path | Quick-fix candidate |
| --- | --- | --- | --- | --- |
| 1 | Capture runs the whole gate and reruns it | 1594 s (p90 7188 s) | 1865 s on the one replayed web wave pair (modelled); `unknown` elsewhere | no |
| 2 | `dispatch-health --wait` is waiting | 2702 s | 0 s (a wait for implementers) | no |
| 3 | Review rounds (superseded, see below) | 2419 s (p90 20746 s) | `unknown` | no |
| 4 | Per-commit proofs run serially inside `task-verdict` | 805 s | `unknown` | no |
| 5 | Script calls beyond waits and proofs | 149 s | `unknown` | no |
| 6 | Hook invocations as separate fresh processes | 78 s (p90 204 s) | `unknown` | no |
| 7 | Session start-up and dispatch latency | 60 s | `unknown`, not separable offline | no |
| 8 | A silent PostToolUse Bash sensor is waited for | at most 11.7 s (inside finding 6) | `unknown` | yes |
| 9 | `find-state-files.mjs` has a heavy tail | 7.2 s | `unknown` | no |
| 10 | Stop and SubagentStop sensors | at most 4.0 s (inside finding 6) | `unknown` | no |
| 11 | The hooks module and its sink | `unknown` (how often the sink runs is not recorded) | `unknown` | no |
| 12 | The answer recorder | at most 1.3 s (inside finding 6) | `unknown` | no |
| 13 | `capture-evidence.mjs` itself | 0.2 s per task | 0 s | no |

**1. Capture runs the whole gate and reruns it** — component: `capture-evidence.mjs` calls inside implementer dispatches. Summed over concurrent implementers: per call 13 s median, 267 s p90 (1474 calls in the sample); per cycle 1594 s median (p90 7188 s) over 23 calls per cycle (a run and its `--await` polls both count). It fires at least twice per task, and an implementer waits on its capture. On the critical path: the wave waits for its slowest task, so the saving is the slowest task's, not the sum. Measured on the one replayed web wave pair (run `504d67a7`): a modelled **1865 s (31 min)** saved on the critical path against 6144 s summed (the step 8 arithmetic above), by pinning the task's own test command (#653, shipped but not yet in the 0.41.3 sample); the sample-wide critical-path figure is `unknown`, because the per-task dispatch durations are known for that one wave only. Remedy: pin the task's own test command (#653), isolate siblings (#660), capture the baseline once per wave (#661). Quick-fix candidate: no. Owner: step 13 (#606).

**2. `dispatch-health --wait` is waiting, not machine time** — component: `dispatch-health.mjs`. Per call 136 s median, 591 s p90 (675 calls), 13 calls and **2702 s per cycle** summed (median over runs); the call is capped by the tool ceiling and re-issued, so a long dispatch costs several coordinator turns. It is the coordinator waiting for an implementer, off devcycle's machine budget and not a saving: **0 s** on the critical path. It also hides the implementers' own work inside its interval (see the observations on agent work). Remedy: none for the time; the repeated turns are a token cost for the cost audits. Quick-fix: no. Owner: step 13 (#606).

**3. Review rounds** — **Superseded:** the figures below rest on inflated recorded durations; the corrected ones are in the note under "Per stage", and `docs/audits/2026-12-26-critical-path-profile.md` gives each reviewer role's share of the model time on the critical path. Component: reviewer dispatches in the run record (`agent-depth` rows). Summed over concurrent reviewers: 2419 s per cycle median (p90 20746 s); in branch-review the items overlap by a factor of 2.43 (median; p90 8.00), so a large part of that sum ran at the same time. The offline record does not say how much of the stage a remedy would remove, so the saving on the critical path is `unknown`; the review-chunking spike is #651. Quick-fix: no. Owner: step 14 (#607).

**4. Per-commit proofs run serially inside `task-verdict`** — component: `task-verdict.mjs` calls that commit in the same call (`scripts/task-verdict.mjs`'s header: an accepted verdict commits in the same call, which runs the whole gate in an isolated worktree; the call's length is the proof's, an assumption from that header). Per call 120 s median, 332 s p90 (337 calls); 6 calls and **805 s per cycle** summed. The coordinator issues these calls one at a time, but the implementers of the other tasks keep working during each, so how much of the 805 s is on the critical path is `unknown`; at least the last proof of each wave is. Remedy: run the independent tasks' proofs concurrently and reuse one baseline (#661); a 3-task wave replays at 2 × 446 s of whole gate on web app A and 2 × 292 s on devcycle (the step 8 arithmetic, summed). Quick-fix: no. Owner: step 13 (#606).

**5. Script calls beyond waits and proofs, each a round trip** — component: the other boundary scripts, 114 calls per cycle summing to 149 s (median over runs, without `dispatch-health`, `task-verdict` and `task-commit`; verified: a node median over `mine.json`'s `runs[].scripts`), about 1.3 s a call mined against 35–230 ms of process time. The largest by summed time: `authored-claims-check` 18 calls (18.9 s), `resolve-knobs` 6 (12.3 s), `run-record` 9.5 (12.1 s), `read-section` 15 (12.0 s), `handoff-mark` 8 (8.3 s). Summed over transcripts; the critical-path saving is `unknown`. Remedy: merge consecutive calls into one (a `--batch` mode), and have the playbooks read a section once. Quick-fix: no. Owners: step 12 (#605) for `authored-claims-check`, `read-section` and `resolve-knobs` (planning), step 13 (#606) for `task-intake`, `task-dispatch`, `wave-setup`, `handoff-mark`, step 10 (#603) for `run-record`.

**6. Hook invocations as separate fresh processes** — component: all twelve hook registrations. 78 s per cycle summed (p90 204 s), 0.55 % of wall-clock; the largest are PostToolUse Bash (the three sensors, 51.4 ms, 723.5 calls), PreToolUse Bash (`block-destructive-git.mjs` with `stop-guard.mjs`, 42.3 ms, 723.5 calls) and the `*` `stop-guard.mjs` (1047.5 calls, 33.7 ms). The tool call waits for every matching hook, so each is on the critical path of the thread that makes the call; across concurrent threads the saving is `unknown`. Remedy: a long-lived process the hooks talk to, or merge the stop-guard into the one Bash hook; finding 8 is the cheap part. Quick-fix: no. Owner: step 10 (#603).

**7. Session start-up and dispatch latency** — components: start-up 25 s per cycle (p90 72 s) and dispatch latency 35 s per cycle (p90 139 s), both from `mine`, summed over sessions and dispatches. Neither is separable offline from the harness's own cost; the remedy is `unknown`. Quick-fix: no. Owner: step 13 (#606).

**8. A silent PostToolUse Bash sensor runs as a separate process on every Bash call and is waited for** — component: `workload-sensor.mjs` on PostToolUse. It prints nothing and nothing else reads what it writes in the same event (verified: no output or decision line in the script, `grep -c "console.log\|process.stdout\|decision\|additionalContext" hooks/workload-sensor.mjs` reads 0, its bench output bytes are 0; `grep -rln workload-cursor hooks scripts tests commands playbooks references` finds the sensor itself and `scripts/perf-bench.mjs`, which only removes the cursor file to force the sensor's acting path). It is the slowest of the three PostToolUse Bash hooks (49.5 ms active median in run 1, 49.2 ms in the repeat), so the event's path falls to the next-slowest hook, `process-sensor.mjs` (33.3 ms and 33.9 ms): 723.5 Bash calls per cycle × (16.2 ms or 15.3 ms) = at most **11.7 s or 11.1 s per cycle**, summed over every transcript; the critical-path saving is `unknown`, and the sensor's acting path (134.0 ms, when a commit lands) saves more per call where it fires. `process-sensor.mjs` is not a candidate: it writes `.devcycle/processes.jsonl`, which `dispatch-sensor.mjs` reads on Stop and SubagentStop (verified: `grep -n processes.jsonl hooks/dispatch-sensor.mjs`), so an async write could land after that read; `leftover-sensor.mjs` prints an `additionalContext` report (verified: `grep -n additionalContext hooks/leftover-sensor.mjs`). Remedy: `async: true` on `workload-sensor.mjs` in `hooks/hooks.json` (assumption: the platform's `async` field behaves as the design assumed, to be checked against the Claude Code docs before the change; `hooks/hooks.json` carries no `async` field today, verified: `grep -n async hooks/hooks.json` prints nothing). Quick-fix candidate: **yes**, one line in one file with no behaviour change beyond speed, provided that check passes. Owner: step 10 (#603), the sensors.

**9. `find-state-files.mjs` has a heavy tail** — component: `find-state-files.mjs`. Per call 1.00 s median, 10.8 s p90 (142 calls; bench 74.5 ms in run 1 and 80.7 ms in the repeat, in a small tree); 3 calls and 7.2 s per cycle summed. The tail is a tree walk of a large checkout (assumption: not profiled). Remedy: cache the walk's result for the session. Quick-fix: no. Owner: step 14 (#607), resume.

**10. Stop and SubagentStop run three and one sensors** — component: `process-sensor.mjs`, `dispatch-sensor.mjs`, `proceed-guard.mjs` on Stop (parallel path 126.9 ms in run 1 and 65.8 ms in the repeat; 18.5 calls per cycle) and `dispatch-sensor.mjs` on SubagentStop (80.5 ms and 64.3 ms; 21 calls). Per cycle 2.3 s or 1.2 s plus 1.7 s or 1.4 s: at most 4.0 s, summed. The turn ends after them, but the saving on the critical path is `unknown`. Remedy: merge the two Stop sensors. Quick-fix: no. Owner: step 10 (#603).

**11. The hooks module and its sink** — component: the nine `$` handlers (0.001 to 0.054 ms median in process, nothing to gain) and the sink's two modes as fresh processes (check-joined 48–61 ms, append 93–116 ms across the two bench runs). How often the sink runs per cycle is `unknown` (not recorded). Saving `unknown`. Quick-fix: no. Owner: step 10 (#603).

**12. The answer recorder** — component: `answer-recorder.mjs` on PreToolUse `Write|Edit` (65 calls per cycle; it adds 1.4 ms to the event's 33.7 ms stop-guard path in run 1 and nothing in the repeat, at most 0.1 s per cycle) and PostToolUse `AskUserQuestion` (9 calls; 52.2 ms in run 1, 142.9 ms in the repeat, at most 1.3 s). Not a finding by size. Quick-fix: no. Owner: step 10 (#603).

**13. `capture-evidence.mjs` itself** — 94 ms per capture in run 1 and 69 ms in the repeat (bench), two per task: 0.2 s per task, not a finding by size; recorded because it is the component the step 8 arithmetic adds back. Saving 0 s. Owner: step 13 (#606).

Only finding 1 carries a saving measured on the critical path (1865 s, one run, modelled). The others are upper bounds summed over concurrent work; none of them may be added together or read as wall-clock.

## Hypotheses settled

**Do hooks matter per call across the sample, against #650's "under 1 %"?** Per call, no: a hook costs 33–130 ms on its no-op path (up to 211 ms acting) and an event's parallel path 34–127 ms (run 1). Per cycle, the hooks cost 78 s: 0.55 % of wall-clock and 0.90 % of agent-active time (medians of per-run ratios), under 1 % on both. The figure charges the no-op path of every call; if every Bash call took the slowest acting path of its event the bound is 1.0 % and 1.8 % (the stress bound above). Hooks are not the lever; finding 8 is the only quick one.

**What capture cost does #653 leave?** On the web wave, the recorded 6577 s of capture-call time falls to a modelled 433.4 s once each task captures with its own pinned command (summed over implementers; the critical-path saving is 1865 s), leaving the whole-gate proofs at commit (finding 4) and the sibling reruns (#660: 72.9 s after #653). On devcycle's own wave, which already narrowed by hand, the modelled 354.6 s against the recorded 665 s is within the replay's noise. #653 removes most of the capture cost where a plan lacked a pin; what remains is the serial proof at commit.

## Coverage statement

Everything below reads `unknown` or carries a stated limit, with what would close it.

- **Agent work in execution and branch-review is a floor.** It is computed in all 248 stages, but the waiting scripts (`dispatch-health --wait`, the proof inside `task-verdict`) are machine items whose intervals cover the implementers' own work. Closes with a per-thread attribution of subagent work in `mine`.
- **The capture share of agent-active time (21.9 % as printed):** capture time summed over concurrent implementers over wall-clock agent-active time, not a share of one thread's time. Closes with a per-task capture component (next bullet).
- **`mine` computes the capture component globally, not per execution task.** The per-task rows (capture runs, reruns and their causes, capture-call time, dispatch durations) come from local, uncommitted scans: `.devcycle/perf/replay-webapp.md` and `replay-webapp.raw` for the web wave, `.devcycle/perf/replay-devcycle.md` and `replay-devcycle.raw` for the devcycle wave. A later step cannot re-derive them from a committed command. Closes with a per-task capture section in `mine`.
- **The capture replay copies a later tree and times with `/usr/bin/time`.** It does not replay at each task's base commit through `capture-evidence.mjs`: the copy is at the checkout's later commit and each command is timed by `/usr/bin/time -p sh -c`, so the replayed times are the cost of that later tree's gate, not of the wave's code, and exclude `capture-evidence.mjs`'s own streaming (its bench figure, 94 ms, is added separately in the arithmetic). Closes with a replay of each task at its base commit through `capture-evidence.mjs`, which needs git against the web app's repository (not run: read-only outside this repo).
- **devcycle's hook cost against another plugin's on the same event:** the transcripts do not name the plugin behind a recorded hook, and the other plugin's durations come from the local scan `.devcycle/perf/hook-durations.json` (1540 transcripts; local, uncommitted). Closes with a plugin-name field on the hook record, or an isolated bench with the other plugins disabled.
- **The harness's own dispatch around the hooks module, and how often the mod sink runs:** not measurable offline. Closes with a `--debug` session (not run: this audit is offline) or a per-mode counter in the sink.
- **How many hook calls take the acting path:** `mine` charges every call at the no-op figure; the acting figures are in the bench but the per-cycle count of acting calls is not recorded.
- **Hooks in a driven (unattended) session other than the git guard:** `bench` times only the git guard driven. Closes with a driven fixture for the other hooks.
- **Script times at real size:** the bench times 50 of 60 boundary scripts against a small fixture, so a script that scans a tree is timed on devcycle's own source, not on a large repo. Ten are not benched: five need `gh` and the network and one the network (the spec's exemption), two start `claude` sessions (the spec's exemption), and `doctor` and `dream` time the size of the person's whole `~/.claude` corpus (the one place the bench is stricter than the spec). Eight scripts `mine` finds in transcripts are not boundary scripts in the bench (listed above).
- **The web app A wave's own code:** its replay is at the checkout's later commit, with the files the wave edited since moved and the gate red. Closes with a copy of the wave's base tree (`9ecacdf1`), which needs git against that repository (not run: read-only outside this repo).
- **Replay load:** every replay step's load average is recorded and ran from 4 to 147 (web) and 5 to 103 (devcycle); the medians over three reps damp but do not remove it. Closes with a quiet machine.
- **Causes of 10 of the 15 web-wave reruns:** unattributed (their capture output was overwritten). Closes with a record of each capture's exit and reason at write time, which #653's streamed capture file now keeps.
- **The wall-clock saving of every finding but the capture component:** the per-task windows the run record holds only as dispatch rows are known for one replayed wave. Closes with a per-task window record in the run record.
- **Two unfinished runs are in the sample** (named above); their stages are partial. `mine` has no exclusion flag.
