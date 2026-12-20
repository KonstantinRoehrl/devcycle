# Performance audit — the timing baseline for the overhaul

Overhaul step 03c of #593, issue #650. Date 2026-12-20. `dev` is at `4f921195`; measured on the checkout at `7d450d21` (branch `chore/performance-audit-650`, two commits ahead of `dev`), installed plugin 0.41.4.

This audit is the timing baseline that overhaul steps 09–14 (#602–#607) cite and re-measure against with `node scripts/perf-baseline.mjs mine` and `bench`. It fixes no finding: every finding goes to its owning step, and a trivial one is marked a quick-fix candidate for a later short cycle. It is offline evidence only: no paid run, no headless `claude -p` session, no `--debug` session. A figure with no record reads `unknown`, never 0.

**Environment** (recorded in `.devcycle/perf/env.txt`, local and not committed):

| Item | Value |
| --- | --- |
| Machine | Apple M1 Pro, 10 cores (`sysctl -n machdep.cpu.brand_string hw.ncpu`) |
| Node | v26.4.0 (`node --version`) |
| Claude Code | 2.1.353 (`claude --version`) |
| Plugin, installed | devcycle 0.41.4 (`~/.claude/plugins/installed_plugins.json`) |
| Load average (1, 5, 15 min) before the bench, run 1 | 23.78, 38.20, 32.11; at its end 66.53, 46.13, 35.78 |
| Load average before the bench, repeat run | 65.77, 46.31, 35.90; at its end 29.32, 41.54, 35.56 |

**The machine was not quiet.** The brief asked for a quiet machine; it was shared with other Claude sessions running their own test suites, and the 1-minute load average ran from 4 to 189 on 10 cores across this audit. Every replay figure below carries its own load average. A figure measured at a load average above about 10 is inflated by an unknown amount; the medians over three reps damp one outlier, not a steadily loaded machine. The two bench runs differ by 1.5–3× for the same hook (the repeat run was the loaded one), so hook and script figures are read as a range between the two runs, never as one number.

## How to re-measure

Commands (run from the repo root, on a machine as quiet as it can be made, one at a time):

```text
mkdir -p .devcycle/perf
node scripts/perf-baseline.mjs bench --runs 15 --json > .devcycle/perf/bench.json
node scripts/perf-baseline.mjs bench --runs 15 > .devcycle/perf/bench.md
node scripts/perf-baseline.mjs mine --since 0.40.0 --labels .devcycle/perf/labels.json --bench .devcycle/perf/bench.json --json > .devcycle/perf/mine.json
node scripts/perf-baseline.mjs mine --since 0.40.0 --labels .devcycle/perf/labels.json --bench .devcycle/perf/bench.json > .devcycle/perf/mine.md
```

`labels.json` maps each private repo's slug to its anonymous label (`web app A`, `web app B`, `small CLI`); it stays local. `mine` needs the corpus under `~/.claude/devcycle/runs` and the transcripts those run records name. If it runs out of memory, set `NODE_OPTIONS=--max-old-space-size=12288`; it did not here.

Replay procedure for a wave (the two waves in this audit were replayed this way):

1. Take the run's plan and ledger: the wave's base commit, each task's `**Files:**` and the plan's `**Verification gate:**`. Write each task's pinned test command by the rule in `references/plan-task-format.md` § The task block (**Test command**): the task's own tests and those of its files' direct importers, never the gate.
2. Copy the checkout's working tree into a scratch directory, without `.git` and without `node_modules` (`rsync -a --exclude .git --exclude node_modules <checkout>/ <scratch>/`), and symlink each original `node_modules` into the copy. Read the commit the copy is at from the checkout's `.git/HEAD` and the ref file it names, never by running git against that repository. The copy is at the checkout's current commit, not at the wave's base, so label every replayed figure "replay at `<sha8>`; wave base `<base8>`".
3. Time each pinned command and each segment of the gate three times with `/usr/bin/time -p sh -c '<cmd>'`, one at a time, recording `uptime` before each; keep the median. The whole-gate figure is the median over reps of the sum of its segments, each segment run on its own so a red segment does not hide the timing of the ones after it.
4. Count each task's capture runs in the implementer transcripts and give every run beyond the nominal two (before and after) one cause: sibling pollution (#660), lost without evidence such as `ENOBUFS` (#653), or unattributed. Each rerun is credited once.
5. Remove the scratch directory.

## Definitions

`scripts/perf-mine.mjs` (`DEFINITIONS`) owns these; `mine` prints them with every report, and this audit and the decision entry cite them and never restate them. Quoted from the report `mine` printed:

> ## Definitions
>
> - **Run window per stage.** The union of the intervals of every `stage` row of that run and stage, each from `startedAt` to `endedAt`. A stage often has several overlapping rows, so rows are never summed. Wall-clock is the union's length.
> - **Session placement.** A transcript record goes to the stage whose window contains its timestamp. A session is attended or unattended by its `session` row's `driven` flag, and its span (first record to last) is cut to each stage's windows.
> - **User wait.** The gap before a user prompt (a `user` record with text, not a tool result and not meta) or before the answer to an `AskUserQuestion`, measured from the previous `user` or `assistant` record of the same transcript. A session's first record has no wait. The gaps between the main sessions of a stage count as user wait too, except inside a `drive` row's window. A wait over 20 minutes is also listed as idle.
> - **Agent-active.** Wall-clock minus user wait.
> - **Agent-active, split three ways.**
>   1. **devcycle machine time**, each item its own column: (a) hooks, the slowest matching hook per event times its calls, filled in by the bench and unknown here; (b) boundary scripts, every `Bash` call running a script under the installed plugin root, from the `tool_use` record to its `tool_result`; (c) `capture-evidence.mjs` calls, kept out of (b); (d) dispatch latency, an `Agent` call to the subagent transcript's first record and its last record to the result; (e) session start-up, a session's first record to its first assistant record; (f) driver hand-off, a gap between two sessions that falls inside a `drive` row's window.
>   2. **devcycle-driven model time.** The generation time of an assistant turn (its timestamp minus the previous record's) whose every tool call targets devcycle: a plugin script, a read or write under the plugin or `.devcycle/`, an `AskUserQuestion`, or a `devcycle:` skill. A turn with any other tool call, or none, is agent work. Review rounds, the wall time of the reviewer dispatches from the run record's `agent-depth` rows, are their own sub-row.
>   3. **Agent work.** The remainder: agent-active minus every known machine item, devcycle-driven model time and review rounds.
> - **Unknown is never zero.** A figure whose source record is missing reads `unknown` (`null` in JSON). A zero means the source was read and held none. Aggregates count only the runs where a figure is known.
>

## The sample

The sample is every run on 0.40.0 or later that reached execution: **42 runs** (the brainstorm measured 40; two runs have been added since, an assumption, not checked). By repo: devcycle 20, web app A 17, web app B 4, small CLI 1. By plugin version: 0.40.0 4, 0.40.1 6, 0.41.0 6, 0.41.1 3, 0.41.2 10, 0.41.3 11, 0.41.4 2. Run start dates run from 2026-12-09 to 2026-12-20. The run records name 177 attended and 180 unattended (driven) session rows (verified: a count over the 42 run records' `session` rows by their `driven` flag).

Excluded: 266 runs below 0.40.0 and 3 that never reached execution. Runs with a missing transcript: 0. Transcript records that could not be placed: 0.

## Per stage

Each cell is median / p90 over the runs where it is known, with n. Source: `.devcycle/perf/mine.json`, from the command in "How to re-measure". The table is split in two for width.

**Not read as stated: agent work and the machine sums.** `mine` printed a negative agent-work figure in three stages (execution −5316 s median, branch-review −876 s, audit −14049 s; verified: `.devcycle/perf/mine.md`). The remainder cannot be negative, so the items it subtracts are overcounted. Two mechanisms are visible. First, machine time recorded inside concurrent implementer transcripts is summed as if it ran one after another: the one run replayed here (web app A, 0.41.3) has three implementers at once and a stage agent-active time of 680 s against 6583 s of capture time. Second, some boundary scripts are waits, not compute: `dispatch-health` has 627 calls at a 136 s median because its `--wait` mode polls a dispatch until it needs acting on. Agent work therefore reads `unknown` below, and the capture share of agent-active time that `mine` prints (44.7 %) rests on the same denominator and is not carried. The scripts and capture columns are read as time the coordinator or an implementer spent inside those calls, summed over concurrent transcripts, not as time on the critical path. Fixing the instrument is a finding (step 10, #603).

| Stage | Wall-clock | User wait | Agent-active | Attended session time | Unattended session time |
| --- | --- | --- | --- | --- | --- |
| brainstorm | 1194 s / 2946 s (n=32) | 341 s / 1769 s (n=32) | 692 s / 1200 s (n=32) | 1097 s / 2129 s (n=32) | 0 s / 0 s (n=32) |
| planning | 728 s / 3416 s (n=42) | 44 s / 2175 s (n=42) | 703 s / 1968 s (n=42) | 728 s / 1997 s (n=42) | 0 s / 0 s (n=42) |
| execution | 6400 s / 19681 s (n=42) | 5567 s / 16888 s (n=42) | 948 s / 3120 s (n=42) | 4744 s / 14993 s (n=42) | 4149 s / 10986 s (n=42) |
| branch-review | 3216 s / 33844 s (n=40) | 2102 s / 31813 s (n=40) | 1060 s / 3256 s (n=40) | 1379 s / 6611 s (n=40) | 15 s / 24 s (n=40) |
| on-device | 0 s / 953 s (n=40) | 0 s / 118 s (n=40) | 0 s / 689 s (n=40) | 0 s / 694 s (n=40) | 0 s / 0 s (n=40) |
| finish | 202 s / 1254 s (n=33) | 40 s / 250 s (n=33) | 153 s / 1045 s (n=33) | 177 s / 1254 s (n=33) | 0 s / 0 s (n=33) |
| audit | 4812 s / 4812 s (n=1) | 335 s / 335 s (n=1) | 4477 s / 4477 s (n=1) | 4812 s / 4812 s (n=1) | 0 s / 0 s (n=1) |
| diagnosis | 413 s / 1035 s (n=4) | 165 s / 312 s (n=4) | 201 s / 817 s (n=4) | 413 s / 1035 s (n=4) | 0 s / 0 s (n=4) |
| scoping | 411 s / 519 s (n=2) | 239 s / 365 s (n=2) | 172 s / 190 s (n=2) | 411 s / 519 s (n=2) | 0 s / 0 s (n=2) |

| Stage | Hooks | Scripts | Capture | Dispatch | Start-up | Hand-off | Driven model | Review rounds | Agent work |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| brainstorm | 13 s / 18 s (n=32) | 2 s / 5 s (n=32) | 0 s / 0 s (n=32) | 3 s / 5 s (n=32) | 0 s / 0 s (n=32) | 0 s / 0 s (n=32) | 45 s / 71 s (n=32) | 309 s / 1383 s (n=32) | unknown |
| planning | 7 s / 22 s (n=42) | 0 s / 28 s (n=42) | 0 s / 0 s (n=42) | 0 s / 43 s (n=42) | 0 s / 12 s (n=42) | 0 s / 0 s (n=42) | 144 s / 471 s (n=42) | 0 s / 0 s (n=42) | unknown |
| execution | 37 s / 96 s (n=42) | 3304 s / 9787 s (n=42) | 1462 s / 6168 s (n=42) | 9 s / 24 s (n=42) | 14 s / 35 s (n=42) | 0 s / 5 s (n=42) | 366 s / 758 s (n=42) | 606 s / 1507 s (n=42) | unknown |
| branch-review | 24 s / 60 s (n=40) | 19 s / 73 s (n=40) | 27 s / 1055 s (n=40) | 22 s / 46 s (n=40) | 6 s / 11 s (n=40) | 0 s / 0 s (n=40) | 98 s / 251 s (n=40) | 1486 s / 6256 s (n=40) | unknown |
| on-device | 0 s / 10 s (n=40) | 0 s / 17 s (n=40) | 0 s / 0 s (n=40) | 0 s / 0 s (n=40) | 0 s / 6 s (n=40) | 0 s / 0 s (n=40) | 0 s / 22 s (n=40) | 0 s / 0 s (n=40) | unknown |
| finish | 2 s / 4 s (n=33) | 2 s / 11 s (n=33) | 0 s / 0 s (n=33) | 0 s / 0 s (n=33) | 0 s / 8 s (n=33) | 0 s / 0 s (n=33) | 4 s / 22 s (n=33) | 0 s / 0 s (n=33) | unknown |
| audit | 127 s / 127 s (n=1) | 0 s / 0 s (n=1) | 0 s / 0 s (n=1) | 239 s / 239 s (n=1) | 0 s / 0 s (n=1) | 0 s / 0 s (n=1) | 378 s / 378 s (n=1) | 17781 s / 17781 s (n=1) | unknown |
| diagnosis | 3 s / 13 s (n=4) | 0 s / 1 s (n=4) | 0 s / 0 s (n=4) | 0 s / 0 s (n=4) | 0 s / 0 s (n=4) | 0 s / 0 s (n=4) | 29 s / 48 s (n=4) | 0 s / 0 s (n=4) | unknown |
| scoping | 4 s / 4 s (n=2) | 0 s / 0 s (n=2) | 0 s / 0 s (n=2) | 0 s / 0 s (n=2) | 0 s / 0 s (n=2) | 0 s / 0 s (n=2) | 14 s / 17 s (n=2) | 0 s / 0 s (n=2) | unknown |

Observations that hold regardless of the defect:

- Execution's wall-clock median is 6400 s against a 948 s agent-active median: most of an execution stage is the user's wait (5567 s median, with unattended session time of 4149 s median), not agent work.
- Per cycle (summed over a run's stages), the median machine items are hooks 109 s (p90 266 s), scripts 3719 s (p90 9936 s, mostly waits and proofs, see the findings), capture 1647 s (p90 7188 s), dispatch latency 32 s, session start-up 25 s, driver hand-off 0 s; driven model time 678 s and review rounds 2635 s (verified: a per-run sum over `mine.json`'s `stages`).
- The audit stage row is n=1 and the scoping and diagnosis rows n=2 and n=4; they are shown for completeness, not read.

## Hooks

`bench` times each hook as a fresh process, one at a time, with a cycle at execution joined by the fixture session (active) and a repo with no cycle (idle). Run 1 is `bench.json`, the run `mine --bench` charged; the repeat run is `bench.md`, run right after under a different load.

| Hook | Event and tool | Active, run 1 (median / p95) | Idle, run 1 | Driven, run 1 | Output bytes | Active, repeat run (median / p95) |
| --- | --- | --- | --- | --- | --- | --- |
| block-destructive-git.mjs | PreToolUse Bash | 51.9 / 64.6 ms | 54.6 / 65.5 ms | 77.8 / 82.0 ms | 0 | 160.3 ms / 241.5 ms |
| stop-guard.mjs | PreToolUse Bash | 37.7 / 45.3 ms | 44.9 / 47.8 ms | unknown | 0 | 86.9 ms / 105.7 ms |
| block-destructive-git.mjs | PreToolUse Bash (commit) | 50.6 / 87.1 ms | 66.3 / 95.2 ms | 72.9 / 100.0 ms | 0 | 99.2 ms / 127.9 ms |
| stop-guard.mjs | PreToolUse Bash (commit) | 37.6 / 40.8 ms | 38.2 / 43.6 ms | unknown | 0 | 87.1 ms / 115.2 ms |
| workload-sensor.mjs | PostToolUse Bash | 53.8 / 62.3 ms | 37.9 / 42.8 ms | unknown | 0 | 117.3 ms / 129.7 ms |
| process-sensor.mjs | PostToolUse Bash | 36.3 / 40.3 ms | 37.3 / 38.9 ms | unknown | 0 | 75.8 ms / 83.8 ms |
| leftover-sensor.mjs | PostToolUse Bash | 39.7 / 52.1 ms | 37.0 / 41.0 ms | unknown | 0 | 84.6 ms / 101.3 ms |
| answer-recorder.mjs | PreToolUse Write | 37.1 / 42.8 ms | 36.1 / 38.1 ms | unknown | 0 | 90.0 ms / 127.8 ms |
| stop-guard.mjs | PreToolUse Write | 37.5 / 42.2 ms | 37.2 / 39.7 ms | unknown | 0 | 85.1 ms / 95.6 ms |
| stop-guard.mjs | PreToolUse Read | 40.6 / 48.2 ms | 38.5 / 41.6 ms | unknown | 0 | 84.3 ms / 96.5 ms |
| stop-guard.mjs | PreToolUse Agent | 86.2 / 119.6 ms | 89.0 / 132.8 ms | unknown | 0 | 84.4 ms / 94.1 ms |
| stop-guard.mjs | PreToolUse AskUserQuestion | 79.0 / 129.9 ms | 74.7 / 84.1 ms | unknown | 0 | 85.7 ms / 140.8 ms |
| process-sensor.mjs | PostToolUse Agent | 70.7 / 85.6 ms | 70.2 / 82.2 ms | unknown | 0 | 85.4 ms / 114.3 ms |
| answer-recorder.mjs | PostToolUse AskUserQuestion | 102.4 / 162.4 ms | 95.9 / 153.2 ms | unknown | 0 | 110.4 ms / 129.7 ms |
| block-main-thread-browser.mjs | PreToolUse mcp navigate | 76.7 / 94.3 ms | 79.4 / 183.9 ms | unknown | 315 | 71.3 ms / 80.8 ms |
| stop-guard.mjs | PreToolUse mcp navigate | 83.8 / 144.3 ms | 75.5 / 93.1 ms | unknown | 0 | 76.8 ms / 90.5 ms |
| process-sensor.mjs | Stop | 95.1 / 178.8 ms | 96.5 / 139.4 ms | unknown | 0 | 76.4 ms / 89.2 ms |
| dispatch-sensor.mjs | Stop | 222.1 / 325.8 ms | 141.8 / 213.7 ms | unknown | 0 | 119.0 ms / 124.2 ms |
| proceed-guard.mjs | Stop | 193.5 / 245.6 ms | 118.9 / 206.1 ms | unknown | 0 | 143.1 ms / 196.6 ms |
| dispatch-sensor.mjs | SubagentStop | 165.8 / 220.0 ms | 131.0 / 142.9 ms | unknown | 0 | 149.7 ms / 200.2 ms |

Per tool event the tool call waits for every matching hook, so an event costs the parallel critical path; the sum and the slowest hook alone are for comparison.

| Event | Hooks | Sum (median) | Slowest (median) | Parallel critical path, run 1 (median / p95) | Parallel, repeat run |
| --- | --- | --- | --- | --- | --- |
| PreToolUse | block-destructive-git.mjs, stop-guard.mjs | 89.7 ms | 51.9 ms | 55.9 / 60.2 ms | 105.2 ms / 140.8 ms |
| PostToolUse | workload-sensor.mjs, process-sensor.mjs, leftover-sensor.mjs | 129.8 ms | 53.8 ms | 64.6 / 65.9 ms | 194.0 ms / 312.9 ms |
| PreToolUse | answer-recorder.mjs, stop-guard.mjs | 74.6 ms | 37.5 ms | 46.0 / 50.0 ms | 92.5 ms / 111.2 ms |
| PreToolUse | stop-guard.mjs | 40.6 ms | 40.6 ms | 40.7 / 58.4 ms | 87.4 ms / 114.9 ms |
| PostToolUse | process-sensor.mjs | 70.7 ms | 70.7 ms | 69.6 / 78.5 ms | 77.5 ms / 87.7 ms |
| PostToolUse | answer-recorder.mjs | 102.4 ms | 102.4 ms | 98.0 / 108.4 ms | 103.0 ms / 156.1 ms |
| PreToolUse | block-main-thread-browser.mjs, stop-guard.mjs | 160.5 ms | 83.8 ms | 79.2 / 100.8 ms | 71.2 ms / 78.9 ms |
| Stop | process-sensor.mjs, dispatch-sensor.mjs, proceed-guard.mjs | 510.7 ms | 222.1 ms | 173.7 / 192.1 ms | 161.0 ms / 171.9 ms |
| SubagentStop | dispatch-sensor.mjs | 165.8 ms | 165.8 ms | 165.1 / 227.9 ms | 141.2 ms / 177.9 ms |

Calls per cycle: the hook-call counts per run, median and p90 over the 42 runs (from `mine`):

| Event | Matcher | Script | Median | p90 | Runs |
| --- | --- | --- | --- | --- | --- |
| PreToolUse | `mcp__claude-in-chrome__.*` | block-main-thread-browser.mjs | 0 | 80 | 42 |
| PreToolUse | `Bash` | block-destructive-git.mjs | 686 | 1715 | 42 |
| PreToolUse | `Write|Edit` | answer-recorder.mjs | 59.5 | 133 | 42 |
| PreToolUse | `*` | stop-guard.mjs | 976.5 | 2501 | 42 |
| PostToolUse | `Bash` | workload-sensor.mjs | 686 | 1715 | 42 |
| PostToolUse | `Agent|Bash|Monitor|TaskStop` | process-sensor.mjs | 716.5 | 1768 | 42 |
| PostToolUse | `Bash` | leftover-sensor.mjs | 686 | 1715 | 42 |
| PostToolUse | `AskUserQuestion` | answer-recorder.mjs | 9 | 16 | 42 |
| SubagentStop | `*` | dispatch-sensor.mjs | 21 | 55 | 42 |
| Stop | `*` | process-sensor.mjs | 19 | 48 | 42 |
| Stop | `*` | dispatch-sensor.mjs | 19 | 48 | 42 |
| Stop | `*` | proceed-guard.mjs | 19 | 48 | 42 |

Hook cost per cycle, where `mine` charges the slowest matching hook per event times its calls with run 1's figures: **109 s median per cycle (p90 266 s)**, which is 0.7 % of the median run's wall-clock (15061 s) and 2.6 % of its agent-active time (4226 s) (verified: per-run sums over `mine.json`). Using the repeat run's slower figures for the largest events (PreToolUse Bash 105.2 ms × 686 calls, PostToolUse Bash 194.0 ms × 686 calls, the `*` stop-guard 87.4 ms × 976 calls) gives 72 s, 133 s and 85 s, so the same cycle costs roughly 290 s on a loaded machine: a range of 109–290 s per cycle, 0.7–1.9 % of wall-clock (assumption: the three largest events dominate the sum).

**devcycle's marginal cost against another plugin's hook on the same event: partly known, mostly `unknown`.** The transcripts record each hook's duration (`hook_success` attachments, 1540 transcripts scanned), but most records name a hook only as "command hook N", and the plugin that owns it is not in the record, so those stay unattributed. Two recorded hooks carry a command that shows they are not devcycle's, both from other plugins: a PostToolUse shell script (median 61 ms over 3911 calls, p95 259 ms) and a PreToolUse command-line hook (median 21 ms over 6481 calls, p95 50 ms). Against devcycle's own bench figures on the same events (recorded versus bench, so not the same instrument): devcycle's PostToolUse Bash path is 64.6 ms (run 1) to 194.0 ms (repeat), level with or slower than the other plugin's 61 ms hook, and its PreToolUse Bash path is 55.9 to 105.2 ms against the other plugin's 21 ms, so devcycle sets or shares the critical path on those two events and its marginal cost there is up to its whole path (the other hook runs in parallel inside it). Nothing is claimed for an event where an unattributed hook is the slower one: the slowest unattributed PostToolUse and Stop hooks (median 54 ms over 27341 calls, and 418 ms over 1029 calls) may or may not be devcycle's. What would close the rest: a plugin-name field on the recorded hook, or a bench run with only devcycle enabled against one with the other plugins enabled.

The hooks module (nine handlers, in process):

| Handler | In process (median / p95) |
| --- | --- |
| turn.start | 0.130 ms / 1.235 ms |
| session.end | 0.001 ms / 0.006 ms |
| agent.spawn | 0.004 ms / 0.011 ms |
| turn.step | 0.011 ms / 0.366 ms |
| tool.call | 0.047 ms / 0.196 ms |
| turn.complete | 0.014 ms / 0.025 ms |
| session.start | 0.001 ms / 0.010 ms |
| ui.render | 0.026 ms / 0.078 ms |
| session.measure | 0.001 ms / 0.004 ms |

| Mod-sink mode | Fresh process (median / p95) |
| --- | --- |
| check-joined | 195.8 / 341.2 ms |
| append | 308.1 / 447.6 ms |

The harness's own dispatch around the module: `unknown` (not measurable offline). How often the two mod-sink modes run in a cycle: `unknown` (no per-mode count is recorded in transcripts).

## Boundary scripts

Per script: the bench's fresh-process median and p95 (where realistic arguments are pinned), and the census from `mine`: calls in the sample, calls per cycle, and the mined per-call time (the `tool_use` record to its `tool_result`). The mined time includes the tool round trip, so it reads about 0.5–2 s for a script whose fresh process takes 50–260 ms: the cost of a call is mostly the call, not the script (assumption: the round trip is the difference, not measured separately). `capture-evidence` is the capture component, kept out of the other scripts' census by `mine`.

| Script | Bench, fresh process (median / p95) | Calls in the sample | Calls per cycle (median) | Per call, mined (median / p90) |
| --- | --- | --- | --- | --- |
| authored-claims-check | unknown (no realistic arguments are pinned for authored-claims-check.mjs) | 871 | 18 | 0.47 s / 2.17 s |
| blast-radius-check | unknown (no realistic arguments are pinned for blast-radius-check.mjs) | 8 | 0 | 0.79 s / 2.57 s |
| capture-evidence | 226.4 / 293.1 ms | 1393 | 23 | 13.22 s / 271.32 s |
| contract-staleness-check | unknown (no realistic arguments are pinned for contract-staleness-check.mjs) | 0 | 0 | unknown |
| cross-task-check | not a boundary script in the bench | 1 | 0 | 0.32 s / 0.32 s |
| dead-export-check | unknown (no realistic arguments are pinned for dead-export-check.mjs) | 0 | 0 | unknown |
| depth-probe | 128.6 / 205.5 ms | 166 | 4 | 0.65 s / 1.52 s |
| dispatch-health | unknown (no realistic arguments are pinned for dispatch-health.mjs) | 627 | 13 | 135.62 s / 590.41 s |
| doctor | unknown (reads the person's whole ~/.claude corpus) | 0 | 0 | unknown |
| dream | unknown (reads the person's whole ~/.claude corpus) | 101 | 2 | 0.66 s / 1.74 s |
| drive-execution | unknown (starts claude sessions) | 195 | 4 | 1.41 s / 4.99 s |
| drive-row | unknown (no realistic arguments are pinned for drive-row.mjs) | 32 | 1 | 0.99 s / 2.71 s |
| drive-signal | unknown (no realistic arguments are pinned for drive-signal.mjs) | 40 | 1 | 0.35 s / 1.14 s |
| duplication-check | unknown (no realistic arguments are pinned for duplication-check.mjs) | 0 | 0 | unknown |
| evidence-capture | not a boundary script in the bench | 1 | 0 | 0.15 s / 0.15 s |
| evidence-completeness-check | unknown (no realistic arguments are pinned for evidence-completeness-check.mjs) | 74 | 1 | 0.50 s / 4.69 s |
| find-state-files | 187.5 / 273.0 ms | 135 | 3 | 0.99 s / 10.62 s |
| foreign-change-check | unknown (no realistic arguments are pinned for foreign-change-check.mjs) | 21 | 0 | 0.48 s / 13.50 s |
| git-policy | unknown (no realistic arguments are pinned for git-policy.mjs) | 1 | 0 | 0.06 s / 0.06 s |
| graph-availability | unknown (no realistic arguments are pinned for graph-availability.mjs) | 0 | 0 | unknown |
| handoff-mark | 125.4 / 141.7 ms | 383 | 8 | 0.77 s / 2.02 s |
| hygiene-sweep | unknown (no realistic arguments are pinned for hygiene-sweep.mjs) | 0 | 0 | unknown |
| interface-lock | unknown (no realistic arguments are pinned for interface-lock.mjs) | 2 | 0 | 0.52 s / 0.52 s |
| issue-intake | unknown (needs gh and the network) | 0 | 0 | unknown |
| issue-triage | unknown (needs gh and the network) | 0 | 0 | unknown |
| ledger-slot | unknown (no realistic arguments are pinned for ledger-slot.mjs) | 19 | 0 | 0.80 s / 3.00 s |
| leftover-processes | unknown (no realistic arguments are pinned for leftover-processes.mjs) | 0 | 0 | unknown |
| lens-results | unknown (no realistic arguments are pinned for lens-results.mjs) | 155 | 3 | 0.73 s / 1.78 s |
| maintenance-findings | unknown (no realistic arguments are pinned for maintenance-findings.mjs) | 0 | 0 | unknown |
| model-policy | unknown (no realistic arguments are pinned for model-policy.mjs) | 9 | 0 | 0.46 s / 1.45 s |
| move-cycle | unknown (no realistic arguments are pinned for move-cycle.mjs) | 0 | 0 | unknown |
| on-device-launch | unknown (starts a claude session) | 23 | 0 | 2.91 s / 9.09 s |
| on-device-routing | unknown (no realistic arguments are pinned for on-device-routing.mjs) | 8 | 0 | 1.11 s / 2.07 s |
| plan-assemble | unknown (no realistic arguments are pinned for plan-assemble.mjs) | 9 | 0 | 2.57 s / 3.19 s |
| plan-check | 380.4 / 506.8 ms | 125 | 0 | 0.65 s / 1.22 s |
| plan-resume | unknown (no realistic arguments are pinned for plan-resume.mjs) | 5 | 0 | 0.40 s / 0.94 s |
| plan-stats | unknown (no realistic arguments are pinned for plan-stats.mjs) | 2 | 0 | 0.70 s / 0.70 s |
| plan-strategy | unknown (no realistic arguments are pinned for plan-strategy.mjs) | 11 | 0 | 0.35 s / 0.58 s |
| platform-sources | unknown (needs the network) | 0 | 0 | unknown |
| pr-diff-anchor | unknown (needs gh and the network) | 0 | 0 | unknown |
| pr-review-intake | unknown (needs gh and the network) | 0 | 0 | unknown |
| pr-review-post | unknown (needs gh and the network) | 0 | 0 | unknown |
| pricing | not a boundary script in the bench | 1 | 0 | 6.51 s / 6.51 s |
| read-section | 85.9 / 106.5 ms | 832 | 15 | 0.45 s / 1.47 s |
| recovery-inventory | unknown (no realistic arguments are pinned for recovery-inventory.mjs) | 1 | 0 | 0.42 s / 0.42 s |
| redaction-check | unknown (no realistic arguments are pinned for redaction-check.mjs) | 16 | 0 | 1.21 s / 3.43 s |
| resolve-knobs | 84.6 / 92.1 ms | 292 | 6 | 1.90 s / 3.96 s |
| resume-check | 560.4 / 784.8 ms | 84 | 2 | 1.43 s / 2.42 s |
| review-depth | not a boundary script in the bench | 24 | 0 | 0.71 s / 1.69 s |
| review-loop | not a boundary script in the bench | 1 | 0 | 0.71 s / 0.71 s |
| review-risk | unknown (no realistic arguments are pinned for review-risk.mjs) | 2 | 0 | 1.46 s / 1.46 s |
| run-record | 115.4 / 144.8 ms | 458 | 10 | 0.77 s / 2.39 s |
| self-dev-check | unknown (no realistic arguments are pinned for self-dev-check.mjs) | 5 | 0 | 0.94 s / 1.93 s |
| spec-claims | unknown (no realistic arguments are pinned for spec-claims.mjs) | 15 | 0 | 0.44 s / 1.36 s |
| stage-entry | 89.1 / 115.4 ms | 2 | 0 | 0.61 s / 0.61 s |
| stage-log | 144.0 / 265.8 ms | 87 | 1 | 0.63 s / 1.63 s |
| stamp | unknown (no realistic arguments are pinned for stamp.mjs) | 211 | 4 | 0.58 s / 2.28 s |
| stop-cycle | unknown (no realistic arguments are pinned for stop-cycle.mjs) | 27 | 0 | 0.96 s / 10.62 s |
| task-commit | unknown (no realistic arguments are pinned for task-commit.mjs) | 33 | 0 | 0.80 s / 271.74 s |
| task-dispatch | unknown (no realistic arguments are pinned for task-dispatch.mjs) | 433 | 7 | 0.52 s / 1.62 s |
| task-files | not a boundary script in the bench | 1 | 0 | 0.31 s / 0.31 s |
| task-intake | unknown (no realistic arguments are pinned for task-intake.mjs) | 422 | 8 | 0.57 s / 2.01 s |
| task-ledger | not a boundary script in the bench | 8 | 0 | 0.76 s / 2.06 s |
| task-verdict | unknown (no realistic arguments are pinned for task-verdict.mjs) | 314 | 6 | 117.66 s / 331.27 s |
| ticket-readiness | unknown (no realistic arguments are pinned for ticket-readiness.mjs) | 5 | 0 | 0.39 s / 1.04 s |
| wave-setup | 622.9 / 773.6 ms | 255 | 5 | 1.24 s / 2.29 s |
| xref-check | unknown (no realistic arguments are pinned for xref-check.mjs) | 0 | 0 | unknown |

## The capture component

Two waves were replayed. Both ran on 0.41.3, before #653 shipped.

**Replay at `a2903b57` (web app A's checkout); wave base `9ecacdf1`** (verified: the `# devcycle-proof:` line in the gate evidence of the first wave-1 commit names it as that commit's parent, and the second and third wave-1 commits name the first and second as theirs). The wave: run `504d67a7`, an unattended wave of three concurrent refactor tasks, a fourth task in wave 2. Its gate's shape: format check, lint, dead-code check, a production build with the guards, the unit suite (about 4000 specs, a headless browser), and a browser suite (12 specs). The replay tree is the later state of that checkout (the files the wave edited have since moved), so the pinned commands name the specs at their current location, and the gate is red in the replay (one or two unit specs and between one and about six browser specs fail on every rep, so the segments below ran to the end but the gate does not pass).

Capture runs per task in the implementer transcripts (verified: `.devcycle/perf/replay-webapp.md`, from the capture calls in each implementer's transcript):

| Task | Capture runs | Nominal | Reruns | Credited to #653 | Credited to #660 | Unattributed | Capture-call time, recorded |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 (first dispatch) | 7 | 2 | 5 | 0 | 0 | 5 | 1423 s |
| 2 | 5 | 2 | 3 | 0 | 0 | 3 | 1316 s |
| 3 | 9 | 2 | 7 | 2 | 3 | 2 | 3108 s |
| 1 (redispatch) | 2 | 2 | 0 | 0 | 0 | 0 | 730 s |
| Total | 23 | 8 | 15 | 2 | 3 | 10 | 6577 s |

The brief put task 3 at 8 captures; the transcript shows 9 capture runs, the first a 25 s run that failed on the format check (the brief's 8 are the later runs). The recorded total (6577 s) matches `mine`'s capture time for the run (6583 s) to 6 s.

Causes, with their evidence:
- Credited to #653 (lost without evidence): two task-3 runs ended with `spawnSync sh ENOBUFS` and no capture file (verified: the transcript's capture result reads `ended without writing`, and `ENOBUFS` appears on five lines of the same transcript).
- Credited to #660 (sibling pollution): the first task-3 run ended after 25 s with a 588-byte capture file, and the same format check warned on a sibling task's untracked test file a minute later (assumption: the same file ended the first run); one full after-run failed two unit specs that belong to task 2's files; a later after-run failed the browser suite's type check on the same sibling test file (verified: the sibling's test file shows in task 3's `git status` and in task 1's own transcript).
- Unattributed: the rest. Two task-3 reruns (a seven-spec browser failure under load, and a one-spec navigation timeout that passes alone) look like contention but nothing in the record proves a sibling caused them, and one of the failing browser specs also fails in a quiet replay, so they are left unattributed. All of tasks 1 and 2's reruns are unattributed: their capture output was overwritten by the next run, and no `ENOBUFS` or sibling-owned file appears in their results (verified: `grep -c ENOBUFS` on their transcripts reads 0).

Replay timings (3 reps, median; the load average at each step's start is in `.devcycle/perf/replay-webapp.raw`):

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

**Replay at `7d450d21` (this checkout); wave base `489844fc`.** The wave: run `fa4f05690f54220f`, the cycle of #653, four tasks (tasks 1, 2 and 4 concurrent, task 3 in wave 2), plan `docs/superpowers/plans/2026-12-20-concurrent-wave-capture.md`, whose tasks carry pinned `**Test command:**` lines.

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

**The step 8 arithmetic** (each input labelled `recorded` from the transcripts or `replay` from the tables above; the formulas are the brief's):

| Quantity | Web app A wave | devcycle wave |
| --- | --- | --- |
| v0.41.3 capture minutes (recorded) | 1423 + 1316 + 3108 + 730 = 6577 s (109.6 min) | 226 + 115 + 46 + 278 = 665 s (11.1 min) |
| Capture-evidence overhead per capture (bench, run 1) | 0.226 s | 0.226 s |
| Post-#653 per task: 2 × pinned median (replay) + 2 × overhead | task 1: 36.0 s; task 2: 313.4 s; task 3: 49.1 s; the task-1 redispatch: 36.0 s; total 434.4 s | task 1: 124.3 s; task 2: 150.2 s; task 3: 32.9 s; task 4: 48.2 s; total 355.5 s |
| Saved by #653 against the recorded minutes | 6577 − 434.4 = 6142.6 s (102.4 min), summed over implementers | 665 − 355.5 = 309.5 s (5.2 min) |
| #660's remaining saving: reruns credited × replayed time | 3 reruns × task 3's pinned median 24.3 s = 72.9 s after #653 (3 × the 446.1 s gate = 1338.4 s if they stayed gate-shaped; recorded 25 + 424 + 166 = 615 s) | 0 reruns credited, 0 s |
| #661's saving: (tasks − 1) × baseline capture + (tasks − 1) × whole gate | wave of 3: 2 × 66.4 s (mean pinned median 66.2 s + overhead) + 2 × 446.1 s = 132.8 + 892.2 = 1025.0 s (17.1 min) | wave of 3: 2 × 53.8 s + 2 × 292.3 s = 107.5 + 584.5 = 692.0 s (11.5 min) |

The saved figures are summed over implementers, not wall-clock: the three first dispatches ran concurrently, so the wave's wall-clock saving is bounded by the longest task's captures (task 1's 1423 s of 85.6 minutes in the web wave). The devcycle wave's recorded captures were already pinned by hand (its implementers wrote the pinned command as their own `--cmd`), so #653 leaves little there; the 309.5 s difference mixes replay noise (loads from 4.7 to 103) with real narrowing, so it is not read as a measured saving.

## Findings

Ranked by time saved per cycle: the median seconds per cycle times the fraction the remedy removes. Every fraction is labelled `judgment` or reasoned; a cycle is a run, and a cycle's figures are the per-run medians over the 42 runs. A wait is not devcycle machine time and is not ranked as a saving (finding 8).

**1. Capture runs the whole gate and reruns it** — component: `capture-evidence.mjs` calls inside implementer dispatches. Per call 13 s median, 271 s p90 (1393 calls in the sample); per cycle 1647 s median (p90 7188 s) over 23 calls per cycle (a run and its `--await` polls both count). It fires at least twice per task. It is on the critical path: an implementer waits on its capture, and the wave waits for its slowest task. Remedy: pin the task's own test command (#653, shipped but not yet in the 0.41.3 sample), isolate siblings (#660), capture the baseline once per wave (#661). Saving 1647 s × 0.5 = **824 s per cycle** (judgment; measured 0.93 on the web wave and 0.47 on devcycle's, two waves only). Quick-fix candidate: no. Owner: step 13 (#606).

**2. Per-commit proofs run serially inside `task-verdict`** — component: `task-verdict.mjs` calls that commit in the same call (`scripts/task-verdict.mjs`'s header: an accepted verdict commits in the same call, which runs the whole gate in an isolated worktree; the call's length is the proof's, an assumption from that header). Per call 118 s median, 331 s p90 (314 calls); 6 calls per cycle; **836 s per cycle** (median over runs). On the critical path: the coordinator blocks on each. Remedy: run the independent tasks' proofs concurrently and reuse one baseline (#661); a 3-task wave replays at 2 × 446 s of whole gate on web app A and 2 × 292 s on devcycle. Saving 836 s × 0.5 = **418 s per cycle** (judgment; the formula (tasks − 1) / tasks is 0.67 for a 3-task wave and the sample has waves of one). Quick-fix: no. Owner: step 13 (#606).

**3. A silent PostToolUse Bash sensor runs as a separate process on every Bash call and is waited for** — component: `workload-sensor.mjs` on PostToolUse. It prints nothing and nothing else reads what it writes in the same event (verified: no output or decision line in the script, `grep -c` reads 0, its bench output bytes are 0; only the script itself reads its `workload-cursor.json`). It is the slowest of the three PostToolUse Bash hooks (53.8 ms active median in run 1, 117.3 ms in the repeat), so the event's parallel path of 64.6 ms to 194.0 ms falls to the next-slowest hook, `leftover-sensor.mjs` (39.7 ms and 84.6 ms): 686 Bash calls per cycle × (24.9 ms to 109.4 ms) = 17–75 s per cycle, midpoint **46 s**. `process-sensor.mjs` is not a candidate: it writes `.devcycle/processes.jsonl`, which `dispatch-sensor.mjs` reads on Stop and SubagentStop (verified: grep), so an async write could land after that read; `leftover-sensor.mjs` prints an `additionalContext` report. Remedy: `async: true` on `workload-sensor.mjs` in `hooks/hooks.json` (assumption: the platform's `async` field behaves as the design assumed, to be checked against the Claude Code docs before the change). Quick-fix candidate: **yes**, one line in one file with no behaviour change beyond speed, provided that check passes. Owner: step 10 (#603), the sensors.

**4. Script calls beyond waits and proofs, each a round trip** — component: the other boundary scripts, 117 calls per cycle summing to 143 s (median over runs), about 1.2 s a call mined against 50–260 ms of process time. The largest: `authored-claims-check` 18 calls (17.4 s), `read-section` 15 (12.4 s), `run-record` 10 (12.0 s), `resolve-knobs` 6 (11.2 s), `handoff-mark` 8 (8.0 s). On the critical path: each blocks the coordinator. Remedy: merge consecutive calls into one (a `--batch` mode), and have the playbooks read a section once. Saving 143 s × 0.3 = **43 s per cycle** (judgment). Quick-fix: no. Owners: step 12 (#605) for `authored-claims-check`, `read-section` and `resolve-knobs` (planning), step 13 (#606) for `task-intake`, `task-dispatch`, `wave-setup`, `handoff-mark`, step 10 (#603) for `run-record`.

**5. Hook invocations as separate fresh processes** — component: all twelve hook registrations. 109 s per cycle (p90 266 s), the largest being the `*` `stop-guard.mjs` (976 calls, 40.7 to 87.4 ms), `block-destructive-git.mjs` with `stop-guard.mjs` on Bash (686 calls, 55.9 to 105.2 ms) and the three PostToolUse Bash sensors (686 calls). On the critical path: the tool call waits for every matching hook. Remedy: a long-lived process the hooks talk to, or merge the stop-guard into the one Bash hook; finding 3 is the cheap part. Saving 109 s × 0.3 = **33 s per cycle** (judgment, overlapping finding 3, not additive with it). Quick-fix: no. Owner: step 10 (#603).

**6. Stop and SubagentStop run three and one sensors** — component: `process-sensor.mjs`, `dispatch-sensor.mjs`, `proceed-guard.mjs` on Stop (parallel path 173.7 ms run 1, 161.0 ms repeat; 19 calls per cycle) and `dispatch-sensor.mjs` on SubagentStop (165 ms; 21 calls). Per cycle 19 × 0.17 + 21 × 0.17 = 6.8 s. On the critical path (the turn ends after them). Remedy: merge the two Stop sensors; saving 6.8 s × 0.3 = **2 s per cycle** (judgment). Quick-fix: no. Owner: step 10 (#603).

**7. The answer recorder runs on every Write and Edit** — component: `answer-recorder.mjs` on PreToolUse `Write|Edit` (92.5 ms parallel in the repeat run, 60 calls per cycle = 5.5 s) and PostToolUse `AskUserQuestion` (103 ms, 9 calls = 0.9 s). It fires on every write to decide whether the write is an answer record. Remedy: lazy (a narrower matcher or a cheap path check before the node start). Saving 6.4 s × 0.5 = **3 s per cycle** (judgment). Quick-fix: no. Owner: step 10 (#603).

**8. `dispatch-health --wait` is waiting, not machine time** — component: `dispatch-health.mjs`. Per call 136 s median, 590 s p90 (627 calls), 13 calls and **2499 s per cycle** (median over runs); the call is capped by the tool ceiling and re-issued, so a long dispatch costs several coordinator turns. It is the coordinator waiting for an implementer, off devcycle's machine budget and not a saving: ranked at **0 s**. Remedy: none for the time; the repeated turns are a token cost for the cost audits. Quick-fix: no. Owner: step 13 (#606).

**9. The measuring instrument over-counts and reports a negative remainder** — component: `scripts/perf-mine.mjs`. Agent work is negative in three stages (finding above), concurrent transcripts are summed serially, and wait scripts and proof gates are charged as machine time. Every later step that re-measures reads wrong figures until it is fixed. Time saved per cycle: none directly; it gates trusting every other row. Remedy: count each concurrent transcript against its own window, charge `--wait` calls to a wait column, and split `task-verdict` into its review and proof parts. Quick-fix: no. Owner: step 10 (#603), this script.

**10. Review rounds** — component: reviewer dispatches in the run record. 2635 s per cycle median (p90 11877 s), the wall time of the dispatches, on the critical path. The offline record does not say how much of it a remedy would remove, so the saving is `unknown`; the review-chunking spike is #651. Quick-fix: no. Owner: step 14 (#607).

**11. `find-state-files.mjs` has a heavy tail** — component: `find-state-files.mjs`. Per call 0.99 s median, 10.6 s p90 (135 calls; bench 129–187 ms median across the two runs, in a small tree); 3 calls and 5.1 s per cycle. The tail is a tree walk of a large checkout (assumption: not profiled). Remedy: cache the walk's result for the session. Saving at most 5.1 s × 0.5 = **2.5 s per cycle** (judgment). Quick-fix: no. Owner: step 14 (#607), resume.

**12. Session start-up and dispatch latency** — components: start-up 25 s per cycle (p90 72 s) and dispatch latency 32 s per cycle (p90 97 s), both from `mine`. Neither is separable offline from the harness's own cost; the remedy is `unknown`. Quick-fix: no. Owner: step 13 (#606).

**13. The hooks module and its sink** — component: the nine `$` handlers (0.001 to 0.13 ms median in process, nothing to gain) and the sink's two modes as fresh processes (check-joined 112–196 ms, append 181–308 ms across the two bench runs). How often the sink runs per cycle is `unknown` (not recorded). Saving `unknown`. Quick-fix: no. Owner: step 10 (#603).

**14. `capture-evidence.mjs` itself** — 226 ms per capture (bench), two per task: 0.5 s per task and not a finding by size; recorded because it is the component the step 8 arithmetic adds back. Saving 0 s. Owner: step 13 (#606).

Findings 1–2 carry about 1240 s of the ranked 1340 s per cycle (finding 5 overlaps finding 3 and is not added); the rest is a few tens of seconds each.

## Hypotheses settled

**Do hooks matter per call across the sample, against #650's "under 1 %"?** Per call, no: a hook costs 40–220 ms and an event's parallel path 41–194 ms (the two bench runs). Per cycle, the hooks cost 109 s (0.7 % of the median run's wall-clock, so "under 1 %" holds for wall-clock) and 2.6 % of agent-active time (4226 s); on a loaded machine up to about 1.9 % of wall-clock. The "under 1 %" figure holds against the whole run and does not hold against the time the agent is active. Hooks are not the lever; finding 3 is the only quick one.

**What capture cost does #653 leave?** On the web wave, the recorded 6577 s of capture-call time falls to a modelled 434.4 s once each task captures with its own pinned command (the saving is 93 %, summed over implementers), leaving the whole-gate proofs at commit (finding 2) and the sibling reruns (#660: 72.9 s after #653). On devcycle's own wave, which already narrowed by hand, the modelled 355.5 s against the recorded 665 s is within the replay's noise. #653 removes most of the capture cost where a plan lacked a pin; what remains is the serial proof at commit.

## Coverage statement

Everything below reads `unknown`, with what would close it.

- **Agent work, every stage:** the remainder is negative under the current counting. Closes with the instrument fix (finding 9) and a re-run of `mine`.
- **The capture share of agent-active time (44.7 % as printed):** rests on the same denominator. Closes with the same fix.
- **devcycle's hook cost against another plugin's on the same event:** the transcripts do not name the plugin behind a recorded hook. Closes with a plugin-name field on the hook record, or an isolated bench with the other plugins disabled.
- **The harness's own dispatch around the hooks module, and how often the mod sink runs:** not measurable offline. Closes with a `--debug` session (not run: this audit is offline) or a per-mode counter in the sink.
- **Hooks in a driven (unattended) session other than the git guard:** `bench` times only the git guard driven. Closes with a driven fixture for the other hooks.
- **48 of 60 boundary scripts' fresh-process time:** 38 have no pinned realistic arguments; the rest need the network, start a `claude` session or read the person's whole `~/.claude` corpus (the reasons are in the scripts table). Closes by pinning arguments per script, in step 10 (#603).
- **The web app A wave's own code:** its replay is at the checkout's later commit, with the files the wave edited since moved and the gate red; the replayed times are the cost of that tree's gate, not of the wave's code. Closes with a copy of the wave's base tree (`9ecacdf1`), which needs git against that repository (not run: read-only outside this repo).
- **Replay load:** every replay step's load average is recorded and ran from 4 to 147 (web) and 5 to 103 (devcycle); the medians over three reps damp but do not remove it. Closes with a quiet machine.
- **Causes of 10 of the 15 web-wave reruns:** unattributed (their capture output was overwritten). Closes with a record of each capture's exit and reason at write time, which #653's streamed capture file now keeps.
- **The wall-clock saving of findings 1–2:** only summed time is known; critical-path time needs the per-task windows, which the run record holds only as dispatch rows. Closes with the instrument fix.
- **Quiet bench:** both bench runs were taken at a load average of 24–66, so hook and script figures are a range, not a point. Closes with a quiet re-run of `bench` (about two minutes).
