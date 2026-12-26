# Critical-path profile — where a cycle's time goes

Issue #789. Date 2026-12-26. Commands ran on the checkout at `135f5c00` (branch `perf/critical-path-789`), with devcycle 0.41.9 installed. This is offline evidence: no paid model call, and the only network call is the CI job listing. It builds no lever.

The levers, the dedicated profiling runs and the built-in-profiling decision are not decided here: their three sections hold the method only, until the paid runs exist.

## Sample and commands

| Item | Value |
| --- | --- |
| Machine | Apple M1 Pro, 10 cores (`sysctl -n machdep.cpu.brand_string hw.ncpu`) |
| Node | v26.4.0 (`node --version`) |
| Claude Code | 2.1.358 on this machine (`claude --version`); of the sampled runs, 30 recorded 2.1.358 and 8 recorded none (source F) |
| Plugin, installed | devcycle 0.41.9 (`~/.claude/plugins/installed_plugins.json`) |
| Plugin, in the sampled runs | 0.41.5: 8 runs, 0.41.6: 7, 0.41.7: 9, 0.41.8: 10, 0.41.9: 4 (source F) |

**The sample is 38 finished cycles** that started between 2026-12-23 and 2026-12-26: devcycle 23, web app A 13, app C 2 (source F). By changed lines: 5 under 300, 13 from 300 to 1,000, 20 above 1,000. The median run changed 1,045 lines in 24 files over 3.5 planned tasks.

Left out, with the reason:

| Runs | Reason |
| --- | --- |
| 319 | recorded on a version before 0.41.5 (the command's own count) |
| 6 | never reached execution (the command's own count) |
| 5 | had no finish stage when read: still running or stopped, this profile's own cycle among them (source F; the command itself keeps them, 43 runs) |

The transcripts lack a background task's end in 17 of the 38 runs, one `thinkingDurationMs` in 1 run and one `toolInputStreamMs` in 1 run (source F).

**Commands and sources.** Run from the repo root. `.devcycle/perf/labels.json` maps each private repo to its anonymous label and stays local, as do all raw figures and the throwaway scripts named here.

| Source | What it is |
| --- | --- |
| T | `node scripts/perf-baseline.mjs timeline --since 0.41.5 --labels .devcycle/perf/labels.json --json` (without `--json` for the markdown report) |
| F | `node .devcycle/perf/finished.mjs`, a throwaway script: the finished runs of T, aggregated with `scripts/perf-layers.mjs`'s own functions |
| D | `node .devcycle/perf/deep.mjs`, a throwaway script over the same 38 runs: model, ceremony, harness, waiting and record figures, from `buildTimeline`, `criticalPath` and the raw transcripts |
| E | `node .devcycle/perf/extra.mjs`, a throwaway script: inferred time by lane, sessions per run, capture durations on disk |
| R | `node .devcycle/perf/reruns.mjs` and `between.mjs`, throwaway scripts, plus reading by hand |
| C | `node scripts/perf-baseline.mjs mine --since 0.40.0 --until 0.41.4 --json`, then `node .devcycle/perf/corrected.mjs` |
| P | `node scripts/perf-baseline.mjs timeline --run <id> --trace <file> --json`, once for each of the five longest and five median runs, summarized by the throwaway script `.devcycle/perf/picked.mjs` |
| G | `node .devcycle/perf/allpath.mjs`, a throwaway script over the same 38 runs: every critical-path piece, inside a stage window or not. It stops unless source T's stage rows come out again, and `agree.mjs` checks its rows against the Harness and Waiting tables |

`scripts/perf-mine.mjs` (`DEFINITIONS`) owns every timing definition; `timeline` prints them in its report, and this document restates none. Two sampled runs' sessions went on after T read them, so D, E, G and `inferred.mjs` cut every run at the end T saw (`.devcycle/perf/as-read.mjs`). Sources T, D, E, G, R and C read what earlier runs recorded, so the load while they ran does not change their figures. Load around each timed measurement is recorded in `.devcycle/perf/env.txt` and given with the figure.

## The critical path

T exited 0, which means every stage's critical-path rows add up to its wall-clock and its agent-active time equals `mine`'s. "Elapsed" is the path's length from a run's first record to its last; "agent-active" is the path's, added over the stages. **Unexplained: 0.1 % of all path time**, under the 10 % mark, so no gap needs closing on that count.

Per cycle (sources F and G; minutes, median / p90):

| Changed lines | Runs | Elapsed | Agent-active, in stages | Unexplained share | Inferred share | Path time in no stage | Path time waiting for the person | Work run during a user wait, in stages |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| all | 38 | 265.3 / 708.9 | 153.1 / 475.0 | 0.1 % | 43.1 % | 10.0 % | 35.5 / 350.9 | 0.2 / 34.2 |
| under 300 | 5 | 102.8 / 130.6 | 75.4 / 83.7 | 0.0 % | 11.0 % | 23.1 % | 14.9 / 37.5 | 0.0 / 0.6 |
| 300 to 1,000 | 13 | 239.4 / 588.9 | 136.3 / 464.7 | 0.1 % | 44.2 % | 10.3 % | 32.6 / 158.1 | 0.7 / 11.3 |
| above 1,000 | 20 | 368.0 / 948.8 | 194.8 / 513.9 | 0.1 % | 44.3 % | 9.2 % | 87.3 / 406.7 | 0.3 / 50.7 |

Per stage (source F; minutes, median / p90 over the runs that have the stage):

| Changed lines | Stage | Runs | Elapsed | Agent-active | Unexplained share | Inferred share |
| --- | --- | --- | --- | --- | --- | --- |
| all | brainstorm | 38 | 9.4 / 15.3 | 7.1 / 12.2 | 0.0 % | 2.2 % |
| all | planning | 38 | 8.6 / 34.0 | 7.3 / 31.1 | 0.0 % | 28.8 % |
| all | execution | 38 | 91.4 / 268.9 | 74.4 / 229.4 | 0.1 % | 64.1 % |
| all | branch-review | 38 | 56.3 / 384.9 | 46.1 / 206.4 | 0.2 % | 35.2 % |
| all | on-device | 38 | 0.0 / 19.6 | 0.0 / 19.1 | 0.0 % | 70.2 % |
| all | finish | 38 | 9.2 / 30.8 | 8.7 / 28.7 | 0.0 % | 16.9 % |
| all | diagnosis | 3 | 5.6 / 8.5 | 5.6 / 8.5 | 0.0 % | 0.0 % |
| under 300 | brainstorm | 5 | 11.4 / 24.1 | 7.8 / 20.4 | 0.0 % | 5.0 % |
| under 300 | planning | 5 | 5.4 / 12.2 | 3.0 / 11.5 | 0.0 % | 35.6 % |
| under 300 | execution | 5 | 17.6 / 36.7 | 17.6 / 36.7 | 0.0 % | 23.4 % |
| under 300 | branch-review | 5 | 24.0 / 52.4 | 22.7 / 51.9 | 0.0 % | 9.7 % |
| under 300 | on-device | 5 | 0.0 / 0.0 | 0.0 / 0.0 | no time | no time |
| under 300 | finish | 5 | 8.9 / 10.8 | 6.1 / 8.9 | 0.0 % | 2.0 % |
| under 300 | diagnosis | 1 | 8.5 / 8.5 | 8.5 / 8.5 | 0.0 % | 0.0 % |
| 300 to 1,000 | brainstorm | 13 | 8.4 / 11.8 | 6.9 / 10.7 | 0.0 % | 0.6 % |
| 300 to 1,000 | planning | 13 | 14.2 / 34.2 | 13.7 / 17.8 | 0.0 % | 17.2 % |
| 300 to 1,000 | execution | 13 | 84.7 / 178.3 | 74.3 / 152.3 | 0.0 % | 63.5 % |
| 300 to 1,000 | branch-review | 13 | 54.2 / 375.8 | 36.9 / 218.0 | 0.3 % | 43.1 % |
| 300 to 1,000 | on-device | 13 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 % | 0.0 % |
| 300 to 1,000 | finish | 13 | 8.9 / 22.1 | 8.7 / 22.0 | 0.0 % | 5.7 % |
| 300 to 1,000 | diagnosis | 2 | 4.6 / 5.6 | 4.6 / 5.6 | 0.0 % | 0.0 % |
| above 1,000 | brainstorm | 20 | 11.7 / 15.3 | 7.2 / 12.2 | 0.0 % | 2.1 % |
| above 1,000 | planning | 20 | 7.1 / 32.4 | 6.7 / 31.1 | 0.0 % | 36.7 % |
| above 1,000 | execution | 20 | 99.8 / 310.7 | 82.4 / 229.4 | 0.2 % | 65.6 % |
| above 1,000 | branch-review | 20 | 90.5 / 425.8 | 51.8 / 169.0 | 0.1 % | 32.3 % |
| above 1,000 | on-device | 20 | 0.0 / 76.5 | 0.0 / 19.1 | 0.0 % | 71.6 % |
| above 1,000 | finish | 20 | 10.9 / 42.5 | 9.6 / 28.7 | 0.0 % | 21.9 % |

**What "inferred" means for these figures.** The durations come from records; what is inferred is the route: which lane the path went into. Of the 100.0 inferred path hours (throwaway script `.devcycle/perf/inferred.mjs`), 45 % follow from a session link (the order of sessions is worked out from times), 45 % from a poll (no record says which work a `--wait` or `--await` call watched), 5 % from a wait between sessions and 5 % from other boundaries. 29 of the 38 runs have a driven session and the median run has 5 sessions (source E). Read execution's 64 % as "the route through sessions and polls is worked out", not as "64 % of the minutes are guessed". Path time outside every stage window, 10.0 % of all path time (9.5 points of it inside a session), is in no stage row of the table above, and so not in agent-active time either (source G).

**The path by layer and label** (source G; a run's time is all of its path pieces with that label, inside a stage window or not; the shares are of all path time of all 38 runs; "of it outside every stage" is in points of the same total; rows under 0.1 % are left out). `timeline` counts stage windows only and so reads lower for some labels: over these runs CI would read 0.7 % and typed prompts 1.4 % (source F).

| Layer | Label | Median minutes | p90 minutes | Share of path time | Of it outside every stage | Median, under 300 lines | Median, 300 to 1,000 | Median, above 1,000 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| person | between sessions | 3.8 | 152.2 | 17.7 % | 0.4 % | 0.2 | 1.2 | 9.6 |
| tools | other shell | 35.8 | 139.6 | 15.2 % | 0.4 % | 17.1 | 24.9 | 54.5 |
| tools | gate | 45.4 | 89.0 | 13.3 % | 0.0 % | 3.7 | 53.8 | 53.1 |
| person | answer | 7.3 | 197.4 | 11.1 % | 0.1 % | 1.9 | 7.3 | 10.7 |
| model | thinking | 20.7 | 46.5 | 7.5 % | 0.2 % | 9.6 | 15.8 | 29.0 |
| model | tool input | 22.1 | 39.7 | 7.1 % | 0.3 % | 10.1 | 20.3 | 28.2 |
| tools | tests and builds | 15.8 | 44.5 | 5.8 % | 0.2 % | 10.4 | 20.9 | 16.8 |
| tools | ci | 8.2 | 43.1 | 3.9 % | 3.2 % | 7.9 | 7.9 | 9.9 |
| person | prompt | 4.3 | 45.2 | 3.7 % | 2.3 % | 6.1 | 3.1 | 6.0 |
| tools | poll | 2.4 | 34.9 | 3.6 % | 0.2 % | 0.2 | 1.1 | 3.7 |
| harness | result to next request | 0.8 | 31.8 | 2.2 % | 0.0 % | 0.5 | 0.6 | 1.0 |
| model | first byte | 6.8 | 13.9 | 2.1 % | 0.1 % | 3.6 | 5.9 | 8.8 |
| harness | notice to next request | 0.3 | 1.7 | 1.7 % | 1.1 % | 0.2 | 0.3 | 0.2 |
| tools | devcycle script | 1.2 | 6.3 | 1.4 % | 0.9 % | 0.4 | 1.0 | 1.9 |
| harness | late notice | 0.5 | 13.7 | 1.0 % | 0.3 % | 0.0 | 0.5 | 0.8 |
| model | text | 0.9 | 8.9 | 0.8 % | 0.0 % | 0.5 | 0.7 | 1.2 |
| hooks | PostToolUse | 1.6 | 3.0 | 0.5 % | 0.0 % | 0.7 | 1.6 | 1.8 |
| tools | mcp | 0.0 | 2.6 | 0.2 % | 0.0 % | 0.0 | 0.0 | 0.0 |
| tools | read | 0.2 | 1.6 | 0.2 % | 0.0 % | 0.1 | 0.2 | 0.3 |
| tools | edit | 0.0 | 1.0 | 0.2 % | 0.0 % | 0.0 | 0.0 | 0.0 |
| harness | prompt to next request | 0.2 | 2.5 | 0.2 % | 0.0 % | 0.1 | 0.1 | 0.2 |
| unexplained | unexplained | 0.0 | 1.4 | 0.1 % | 0.0 % | 0.0 | 0.0 | 0.0 |
| harness | start-up | 0.3 | 0.7 | 0.1 % | 0.0 % | 0.2 | 0.4 | 0.3 |
| harness | driver hand-over | 0.1 | 0.6 | 0.1 % | 0.0 % | 0.0 | 0.1 | 0.1 |

"Other shell" is every shell command that is not a gate, a test or build, a poll, CI or a devcycle script, so it holds repo work done through the shell and anything else the label rules do not name.

**Five longest and five median runs** (source P; minutes; "top three" is the largest non-person path rows; it, "unexplained" and "inferred" are over the whole path, "agent-active" over the stages):

| Set | Run | Repo | Changed lines | Planned tasks | Elapsed | Agent-active | Unexplained | Inferred | Top three path rows (minutes) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| longest | `c98250e2` | app C | 1,351 | 5 | 1,350.6 | 284.5 | 0.0 % | 77 % | other shell 81.9, gate 45.7, thinking 33.3 |
| longest | `6906eba4` | devcycle | 2,660 | 2 | 954.9 | 550.8 | 0.0 % | 37 % | other shell 194.9, thinking 112.7, tool input 79.8 |
| longest | `0fe83187` | devcycle | 2,360 | 4 | 948.8 | 737.0 | 0.7 % | 45 % | other shell 161.7, result to next request 137.3, thinking 109.4 |
| longest | `65f28e4b` | devcycle | 1,427 | 3 | 708.9 | 212.5 | 0.0 % | 13 % | CI 47.8, other shell 44.3, thinking 36.6 |
| longest | `6ba97954` | devcycle | 1,383 | 3 | 661.7 | 147.8 | 0.0 % | 27 % | notice to next request 156.6, devcycle script 132.1, CI 81.3 |
| median | `6d587c82` | devcycle | 1,403 | 3 | 339.4 | 124.7 | 0.0 % | 56 % | other shell 53.5, thinking 41.3, gate 37.6 |
| median | `f3e2d084` | web app A | 2,341 | 5 | 324.2 | 233.8 | 0.0 % | 22 % | gate 59.3, other shell 50.8, tests and builds 37.7 |
| median | `0c1cc813` | web app A | 455 | 3 | 286.4 | 136.3 | 0.0 % | 74 % | gate 53.8, late notice 34.6, other shell 24.7 |
| median | `898e8c0e` | devcycle | 597 | 3 | 244.3 | 209.9 | 0.0 % | 13 % | gate 65.2, tests and builds 52.1, poll 41.0 |
| median | `0e1dad0c` | devcycle | 808 | 3 | 239.4 | 232.6 | 0.0 % | 42 % | gate 87.3, tests and builds 39.8, poll 34.9 |

`--trace` wrote one Chrome trace-event file per run to `.devcycle/perf/runs/`. Whether Perfetto loads them was not checked here.

## Layers

One part per row of the issue's table. Summed time adds every thread's time, so parallel work counts more than once; path time is time on the critical path. They stand in different columns and are never added to each other.

### Model

57.8 summed hours of model requests, 40.8 hours of them on the path, over the 38 runs (source D). Of the summed time: thinking 43.8 %, writing tool input 38.9 %, waiting for the first byte 12.4 %, other text 4.5 %, undivided 0.4 %.

| By role | Summed hours | Share of summed | Path hours | Share of path model time | Thinking share of its summed time |
| --- | --- | --- | --- | --- | --- |
| implementer | 16.8 | 29.1 % | 12.5 | 30.6 % | 44 % |
| red-team reviewer | 14.3 | 24.7 % | 6.6 | 16.2 % | 56 % |
| coordinator | 14.0 | 24.2 % | 12.0 | 29.4 % | 32 % |
| task reviewer | 6.3 | 10.9 % | 4.3 | 10.5 % | 50 % |
| driven coordinator | 3.1 | 5.4 % | 2.7 | 6.7 % | 32 % |
| spec reviewer | 1.8 | 3.1 % | 1.5 | 3.7 % | 37 % |
| general-purpose | 0.6 | 1.1 % | 0.4 | 0.9 % | 42 % |
| on-device driver | 0.6 | 1.0 % | 0.6 | 1.4 % | 24 % |
| researcher | 0.3 | 0.4 % | 0.2 | 0.4 % | 32 % |
| Explore | 0.1 | 0.1 % | 0.1 | 0.2 % | 37 % |

| By model, effort, context depth | Summed hours | Share of summed | Path hours | Share of path model time |
| --- | --- | --- | --- | --- |
| Sonnet 5.6 | 44.9 | 77.7 % | 30.6 | 75.0 % |
| Opus 5.6 | 12.9 | 22.3 % | 10.2 | 25.0 % |
| effort high | 55.1 | 95.3 % | 38.2 | 93.5 % |
| effort xhigh (implementers only) | 2.7 | 4.7 % | 2.6 | 6.5 % |
| context under 100k tokens | 19.0 | 32.8 % | 12.2 | 29.8 % |
| context 100k to 200k | 26.8 | 46.3 % | 18.7 | 45.8 % |
| context 200k to 400k | 11.5 | 19.8 % | 9.4 | 23.1 % |
| context above 400k | 0.6 | 1.0 % | 0.5 | 1.3 % |

**Requests.** A median run makes 619 model requests (p90 1,163), which is 178 per planned task (p90 413) (source D). Over 25,376 requests a request takes 8.2 summed seconds on average: first byte 1.02 s, thinking 3.59 s, tool input 3.19 s, text 0.37 s.

| Who | Model | Requests | Per run (mean) | Output tokens per request (mean) |
| --- | --- | --- | --- | --- |
| subagents | Sonnet 5.6 | 14,439 | 380 | 1,297 |
| coordinator sessions | Sonnet 5.6 | 7,178 | 189 | 691 |
| coordinator sessions | Opus 5.6 | 2,423 | 64 | 1,441 |
| subagents | Opus 5.6 | 1,336 | 35 | 1,777 |

### Ceremony

What the model writes into tool calls, split by what each call targets (source D; 40,505 calls, 22.5 summed hours of tool-input time). A shell command is classed by the first rule that names it, so a command that edits code through the shell is under "other shell commands".

| Target of the call | Calls | Share of tool-input characters | Summed hours | Share of tool-input time |
| --- | --- | --- | --- | --- |
| other shell commands (code, git, search, builds) | 14,911 | 27.2 % | 6.79 | 30.2 % |
| devcycle script calls (their arguments) | 4,602 | 13.0 % | 2.70 | 12.0 % |
| repo files (code, tests, docs) through Write and Edit | 2,791 | 12.3 % | 2.34 | 10.4 % |
| the state file, through the shell | 1,431 | 7.9 % | 1.87 | 8.3 % |
| subagent hand-back reports | 855 | 8.4 % | 1.69 | 7.5 % |
| other `.devcycle/` files, through the shell | 1,732 | 4.4 % | 1.02 | 4.5 % |
| read and search calls | 5,882 | 2.3 % | 0.80 | 3.6 % |
| subagent dispatch prompts | 861 | 3.4 % | 0.69 | 3.1 % |
| report files (Write, Edit and shell) | 986 | 5.7 % | 1.15 | 5.2 % |
| findings files (Write, Edit and shell) | 531 | 2.5 % | 0.50 | 2.2 % |
| evidence captures, ledger, briefs, spec claims (shell and files) | 1,544 | 4.1 % | 0.94 | 4.2 % |
| spec and plan documents, plan work files | 1,132 | 3.1 % | 0.78 | 3.4 % |
| plugin files read through the shell | 1,041 | 1.3 % | 0.32 | 1.4 % |
| the rest (questions, other tools, messages, `.devcycle/` files written directly) | 2,206 | 4.0 % | 0.91 | 4.0 % |

Repo files, other shell, read and search calls and other tools together hold 10.3 of the 22.5 hours. The other 12.2 hours (54 %) are devcycle's own bookkeeping: scripts, `.devcycle/` files, plans, reports and dispatches.

### Harness

Time between two steps that no model request, tool or other lane accounts for, and time in hooks (source D). Totals are over the 38 runs.

| What | Occurrences | Summed minutes | Path minutes | Path minutes per run (mean) |
| --- | --- | --- | --- | --- |
| tool result to the next request | 23,368 | 453.4 | 306.7 | 8.1 |
| notice to the next request | 856 | 270.9 | 232.0 | 6.1 |
| notice arriving after the work it reports (path only) | — | — | 134.4 | 3.5 |
| PostToolUse hooks | 34,675 | 105.0 | 68.3 | 1.8 |
| prompt to the next request | 1,143 | 30.4 | 24.2 | 0.6 |
| agent, command and session start-up (path only) | — | — | 12.4 | 0.3 |
| driver hand-over | 120 | 14.2 | 12.1 | 0.3 |
| PreToolUse hooks | 11,277 | 6.2 | 4.2 | 0.1 |
| SessionStart hooks | 67 | 1.3 | 1.3 | 0.0 |
| Stop hooks | 911 | 8.4 | 0.6 | 0.0 |

Permission waits: `unknown`. A transcript holds no record of them; the traces of the profiling runs do. Hook time counts only hooks whose record holds a duration.

### Waiting

The next section gives every wait kind.

### Gates

**Runs per task** (source F, `gateStats`): 981 gate calls (`capture-evidence`, `task-verdict`, `task-commit`, `base-proof`) name a task, over 261 task-and-run pairs: median 3 per task, p90 6. 720 of them come after a task's first call (median 18 per run, p90 34). That count includes the calls a task must make anyway (the after capture, the commit proof), so it is not the number of avoidable reruns. A median run has 1 failed gate run that later passed (p90 3); a gate run counts as failed only when the call itself failed, not when the command it captured did.

**Twenty reruns read by hand** (source R). A rerun here is a second or later call for the same run, task, script and phase: 258 of the 981 calls (150 after captures, 54 before captures, 30 red captures, 24 verdicts). Twenty were taken at even spacing in time and read, by one reader.

| Cause | Reruns of 20 |
| --- | --- |
| a sibling's files | 1 |
| a capture lost without evidence | 0 |
| a red result that was fixed (a test or assertion, or a before that failed for the wrong reason) | 3 |
| unattributed | 16 |

Of the 16 unattributed: 8 retook a capture after the task's own later change (self-review, a re-dispatch), 4 belong to a fix round after a review finding, 3 involve a call the git guard refused (two repeat a refused call, one was itself refused and never ran), and 1 followed a red browser run whose cause was not established. None of the four causes names a change made after the capture, which is the largest group here.

**Gate time on the path and target-repo time** (source G; path hours over each repo's runs):

| Repo | Runs | Path hours | Gate (devcycle's captures and proofs) | Tests and builds outside a capture | Median gate minutes per run | Median tests-and-builds minutes per run |
| --- | --- | --- | --- | --- | --- | --- |
| devcycle | 23 | 160.4 | 19.7 h (12.3 %) | 10.6 h (6.6 %) | 45.1 | 20.8 |
| web app A | 13 | 47.7 | 10.2 h (21.4 %) | 2.1 h (4.3 %) | 53.8 | 2.2 |
| app C | 2 | 23.8 | 0.8 h (3.5 %) | 0.7 h (3.0 %) | 24.7 | 21.2 |

A gate is mostly the target repo's own tests and build, run inside a capture or a proof. devcycle's own share of it is the wrapper: a fresh `capture-evidence.mjs` process costs 67 ms and `task-verdict.mjs` 102 ms on a small fixture (`node scripts/perf-baseline.mjs bench --json`, medians).

Capture files still on disk hold the captured command's duration (source E's first output, `.devcycle/perf/first/extra.out`, 2026-12-26 17:10 UTC; only files that had survived are counted, so this is not the sample):

| Repo | Capture | Files | Median s | p90 s |
| --- | --- | --- | --- | --- |
| devcycle | whole gate at commit | 8 | 403.6 | 742.9 |
| devcycle | early whole gate | 6 | 514.4 | 742.9 |
| devcycle | before / after | 7 / 7 | 2.8 / 3.1 | 37.3 / 105.3 |
| app C | whole gate at commit | 10 | 131.9 | 160.8 |
| app C | early whole gate | 7 | 160.8 | 306.6 |
| app C | before / after | 13 / 13 | 23.1 / 24.3 | 77.8 / 53.8 |

**The whole gate, part by part.** Each part of this repository's gate was run alone, three times, one after the other (throwaway script `.devcycle/perf/measure.sh`; wall time). The 1-minute load was 5 to 10 on 10 cores, except the second unit-suite run, which ended at 26.

| Part | Run 1 s | Run 2 s | Run 3 s | Median s | Exit |
| --- | --- | --- | --- | --- | --- |
| `node scripts/validate.mjs` | 0.6 | 0.6 | 0.6 | 0.6 | 0 |
| `node scripts/redaction-check.mjs` | 0.6 | 0.6 | 0.6 | 0.6 | 0 |
| `node scripts/duplication-check.mjs` | 1.3 | 1.3 | 1.3 | 1.3 | 0 |
| `node scripts/temp-dir-check.mjs` | 0.1 | 0.1 | 0.1 | 0.1 | 0 |
| `node scripts/ablate.mjs --promises` | 14.8 | 14.7 | 14.6 | 14.7 | 0 |
| `node --test tests/unit/*.test.mjs` | 210.8 | 235.9 | 219.2 | 219.2 | 0, 1, 0 |
| sum of the parts | 228.2 | 253.2 | 236.4 | 236.4 | |

The unit suite is 93 % of the gate. In the second run 1 of 6,104 tests failed (`tests/unit/task-dispatch.test.mjs`, "a brief that quotes the note's marker ..."); run alone it failed 10 of 100 times on this tree and 11 of 100 on a clean copy of `HEAD` (`.devcycle/evidence/8-flaky.txt`, local). The whole gate captured at commit took a median 404 s on devcycle (the table above), well over this 236 s; that the difference is load from parallel work is an assumption.

Windows CI's causes are issue #788's and are not repeated here.

### Hooks and scripts

`node scripts/perf-baseline.mjs bench --json`, 15 runs each after a warm-up, load average 4.8 / 18.2 / 51.7 at its start and 6.6 / 12.4 / 41.3 at its end (1, 5, 15 minutes). The machine had been busy shortly before, so read these as upper figures.

- 51 boundary scripts were timed; 12 were not (they need the network or `gh`, start sessions, read the person's whole corpus, need a cycle mid-way, or run a command the repo declares).
- The slowest scripts: `hygiene-sweep` 5,055 ms (p95 5,375), `duplication-check` 1,277 ms (1,322), `wave-setup` 270 ms (312), `task-commit` 223 ms, `resume-check` 218 ms, `task-intake` 193 ms. The first two scan this repository's own tree.
- A hook's normal path costs 34 to 61 ms as a fresh process; the slowest are `proceed-guard` on Stop, `dispatch-sensor` on SubagentStop and Stop, and `dispatch-guard` before an Agent call.
- A hook that acts costs more: `workload-sensor` after a commit 187 ms, `dispatch-sensor` on SubagentStop 173 ms, `leftover-sensor` 104 ms.
- A median run's hook time on the path is 1.6 minutes for PostToolUse, 0.5 % of path time (source G).

One `node --cpu-prof` profile of each of the three slowest scripts (`bench --only <script> --runs 1` with `NODE_OPTIONS=--cpu-prof`; self time summed by the throwaway script `.devcycle/perf/profiles.mjs`; load average 5.6 at the end):

| Script | Profiled process | Where its time goes |
| --- | --- | --- |
| `hygiene-sweep` | 5.3 s | 44 % waiting in `spawnSync` for child processes; the test scanners' `subjectsOf` 7 % and `onlyTestsUseDeprecated` 4 % |
| `duplication-check` | 1.3 s | 87 % in its `jaccard` paragraph comparison |
| `wave-setup` | 0.4 s | 84 % waiting in `spawnSync` for child processes |

### devcycle's own tests and CI

`node scripts/test-times.mjs suite --json`: **235.5 s wall time** on 10 cores for 272 files, 1,520 s of summed test time, so by that measure 65 % of the cores were busy on average and 35 % idle. 0 tests failed. The load was 14.4 at its start and 10.3 at its end (it did not fall under 6 while the run waited), so the wall time is an upper figure. Only top-level tests are counted. The number of processes the tests start is `unknown`: no command counts it.

| Slowest files | Summed test time s | Tests |
| --- | --- | --- |
| `block-destructive-git.test.mjs` | 234.8 | 224 |
| `drive-execution-sessions.test.mjs` | 76.2 | 20 |
| `drive-execution.test.mjs` | 70.3 | 81 |
| `lens-results.test.mjs` | 70.2 | 33 |
| `wave-setup-drive.test.mjs` | 69.4 | 35 |
| `task-commit.test.mjs` | 62.4 | 86 |
| `cycle-bench.test.mjs` | 55.2 | 31 |
| `perf-bench.test.mjs` | 55.0 | 17 |

The ten slowest files hold 51 % of the summed time and the twenty slowest 69 %.

CI, `node scripts/test-times.mjs ci --runs 20 --json`: medians over the newest 20 finished runs of `validate.yml`. The wait runs from the run's creation to the job's start, so it includes waiting for earlier jobs.

| Job | Wait s | Run s | Job runs |
| --- | --- | --- | --- |
| Windows unit tests, shard 3 of 4 | 54.5 | 452.5 | 12 |
| Windows unit tests, shard 4 of 4 | 54.5 | 336.0 | 12 |
| Windows unit tests, shard 1 of 4 | 64.0 | 333.0 | 12 |
| validate | 51.0 | 327.0 | 16 |
| Windows unit tests, shard 2 of 4 | 55.5 | 299.5 | 12 |
| changes | 3.0 | 44.0 | 17 |
| plugin loads (each of the two pinned Claude Code versions) | 63.0 | 18.0 | 17 |
| CI passed (waits for every job) | 484.0 | 11.0 | 20 |

A median CI run therefore ends about 8 minutes after it is created (the wait and run time of the last job). On the critical path, the shell commands classed as CI take a median 8.2 minutes per run and 43.1 at the p90, 3.9 % of all path time, and 3.2 of those 3.9 points are outside every stage (source G).

### Person

(Source F for questions and waits, G for path minutes; the person's own work is not timed, only what devcycle waited for.)

| Figure | Median | p90 |
| --- | --- | --- |
| Questions per run | 5 | 9 |
| Minutes waited per question | 0.5 | 5.3 |
| Minutes of other work during the waits, per run | 0.0 | 2.3 |
| Path minutes waiting for an answer, per run | 7.3 | 197.4 |
| Path minutes waiting for a typed prompt, per run | 4.3 | 45.2 |
| Path minutes between sessions, per run | 3.8 | 152.2 |

The person's rows are 32.5 % of all path time (between sessions 17.7, answers 11.1, prompts 3.7). Little other work runs during a question. **How much independent work was ready to run at those moments is `unknown`:** no command computes it.

## What the waiting is made of

A wait names the thread that waited, what kind of wait it was, and what the path was doing meanwhile (source D). Waits of different threads cover the same time (a session waits for an agent that waits for its own background command), so **rows must not be added**. Summed hours add every waiting thread; path hours are the path time that passed inside those waits.

| Who waited | For | Waits | Summed hours | Path hours | Path minutes per run (mean) | What the path was doing meanwhile |
| --- | --- | --- | --- | --- | --- | --- |
| session | a background task | 291 | 73.2 | 73.2 | 115.5 | gate 28 %, other shell 19 %, tests and builds 11 %, CI 10 %, poll 8 %, model thinking 7 %, tool input 6 % |
| driver command | a driven session | 96 | 50.1 | 50.1 | 79.1 | gate 39 %, other shell 16 %, thinking 10 %, tool input 8 %, tests and builds 7 % |
| session | an agent | 528 | 40.6 | 40.6 | 64.1 | other shell 32 %, thinking 17 %, gate 16 %, tool input 13 %, tests and builds 6 % |
| session | the person's answer | 240 | 26.1 | 26.1 | 41.2 | the person 99 % |
| driven session | a poll | 306 | 22.0 | 22.0 | 34.7 | gate 35 %, other shell 17 %, thinking 11 %, tests and builds 11 % |
| driver command | a poll | 87 | 11.7 | 10.5 | 16.6 | gate 24 %, other shell 22 %, between sessions 12 %, late notice 10 % |
| session | the person's prompt | 192 | 8.9 | 8.9 | 14.1 | the person 96 % |
| subagent | a poll | 170 | 6.4 | 6.2 | 9.8 | gate 40 %, other shell 27 %, late notice 18 % |
| session | a driven session | 24 | 4.6 | 4.6 | 7.3 | gate 38 %, tests and builds 19 %, other shell 10 % |
| session | the next session (the person) | 1 | 4.5 | 4.5 | 7.2 | between sessions 100 % |
| subagent | a moved blocking command (other shell) | 80 | 4.6 | 4.4 | 6.9 | other shell 82 % |
| driven session | an agent | 25 | 3.1 | 3.1 | 4.9 | other shell 34 %, gate 14 %, thinking 14 %, tests and builds 13 % |
| driven session | a moved gate command | 17 | 2.8 | 2.8 | 4.5 | gate 100 % |
| subagent | a background task | 24 | 2.6 | 2.5 | 3.9 | other shell 63 %, poll 13 % |
| subagent | a moved gate command | 39 | 1.9 | 1.9 | 3.0 | gate 99 % |
| subagent | a moved tests-and-builds command | 18 | 1.2 | 1.2 | 2.0 | tests and builds 46 %, other shell 19 %, gate 14 % |
| session | a moved blocking command (other shell) | 4 | 0.4 | 0.4 | 0.7 | other shell 100 % |
| session | a poll | 4 | 0.3 | 0.3 | 0.4 | gate 91 %, tool input 5 %, thinking 3 %, other shell 1 % |
| session | a moved gate command | 1 | 0.2 | 0.2 | 0.3 | gate 100 % |
| session | a moved CI command | 1 | 0.2 | 0.2 | 0.3 | CI 100 % |
| session | a moved devcycle script command | 1 | 0.1 | 0.1 | 0.2 | devcycle script 100 % |
| session | a moved tests-and-builds command | 2 | 0.1 | 0.1 | 0.1 | tests and builds 100 % |
| subagent | an agent | 4 | 0.1 | 0.1 | 0.1 | tool input 75 %, thinking 15 %, first byte 4 %, other shell 3 %, PostToolUse hooks 2 %, result to next request 1 %, text 1 % |
| subagent | a moved devcycle script command | 1 | 0.1 | 0.1 | 0.1 | devcycle script 100 % |
| driven session | the next session (the person) | 1 | 0.0 | 0.0 | 0.1 | between sessions 100 % |

Beside the waits, a notice that arrives after the work it reports costs 3.5 path minutes per run on average (the Harness table). Polls also end after the work they watched: summed over the 38 runs, 73 minutes late for driven sessions, 153 for the driver command and 78 for subagents.

So the waiting is not idle time with an unknown cause: a coordinator waits for gates, shell work, agents' model time, tests and CI, and for the person.

## Records devcycle keeps

One row per record devcycle writes under `.devcycle/`, `~/.claude/devcycle/` or the run record. **Writers and readers** were found by search over `scripts/`, `hooks/`, `workflows/`, the commands and the playbooks; a reader is named only where the read is in the code or a playbook instructs it. **Rows per cycle** is the median count of that run-record kind over the 38 runs (throwaway script `.devcycle/perf/rows.mjs`). **Model time** is the tool-input time of every call that names the record, reading and writing alike, median per cycle; **call time** is how long those shell calls ran, which for a gate includes the gate itself (source D). "None" model time means the model writes nothing for it; `unknown` means no command times it apart.

**What Claude Code already records.** Each session transcript holds `cost-state` (total cost, API, tool and wall duration, lines added and removed, usage per model), `api-request` records, `hook_success` attachments with `durationMs`, a foreground agent's result with `totalDurationMs`, `totalTokens` and usage (`docs/platform-notes.md`), and task notices with `subagent_tokens`, `tool_uses` and `duration_ms`. These transcript fields are undocumented (assumption: not re-checked against Claude Code's documentation here). Documented are the OpenTelemetry cost, token and active-time metrics and `total_cost_usd` in headless and status-line output, which Claude Code calls approximations (the issue's verified claim).

A "none" in the native column means no native record was found or is known; it is an assumption, not a search of Claude Code's documentation. So is every statement about what a transcript cuts or holds.

Verdicts are proposals. **Keep**: nothing else holds the fact, and something reads it. **Replace**: a native record holds it. **Derive**: a script can compute it from what is already recorded, when it is read. **Drop**: nothing reads it. Owning issues follow the overhaul step table in `docs/audits/2026-12-19-devcycle-assessment.md`; whether each is still open was not checked.

### Run record (`~/.claude/devcycle/runs/<repo>/<run>.jsonl`)

Appends the model writes by hand (`run-record.mjs append`) take, all kinds together, 4 s of model time and 5 s of call time per cycle (median 5 calls). Rows written inside a task script carry no separate time. Hook-written rows cost no model time and one hook process.

| Kind | Rows per cycle | Writer | Readers | Model / machine time per cycle | Native equivalent (documented?) | Verdict | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- |
| run | 1 | the model, `commands/cycle.md` | doctor, perf-mine, perf-timeline, cycle-position, hygiene-sweep | in the hand appends | none for the knobs and plugin version; model and effort are in the transcript (no) | keep | #603 |
| session | 5 | the model, `cycle.md` and `continue.md` | doctor, perf-mine, plan-stats, run-transcripts, stop-cycle, `hooks/lib/run-context.mjs` | in the hand appends | none links a cycle to its sessions | keep | #603 |
| stage | 7 | the model (`references/handoff.md`), `fast-path.mjs` | doctor, perf-mine | in the hand appends | none: Claude Code has no stages | keep | #603 |
| triage | 1 | the model, `cycle.md` | doctor, `run-record.mjs` | in the hand appends | none | keep | #603 |
| dispatch | 8 | `task-intake.mjs`, `task-verdict.mjs` | doctor | inside those scripts | agent result and SubagentStop for time and tokens (transcript no, hook yes); none for the task facts | keep the routing facts, derive the times | #603 |
| verdict | 4 | `task-verdict.mjs`, `task-commit.mjs` | doctor, `task-commit.mjs` | inside those scripts | none | keep | #606 |
| commit | 3 | `task-commit.mjs` | doctor | inside that script | `git log` (yes, git) | derive | #603 |
| event | 12 | task scripts, `dispatch-sensor`, `drive-execution`, the model at gates | doctor, journal, plan-stats | in the scripts, plus hand appends | none for gate and review outcomes; `depth-breach` follows from agent-depth | keep, derive `depth-breach` | #603 |
| workload | 9.5 | `hooks/workload-sensor.mjs` | doctor, perf-layers | none / 187 ms per landed commit | `git diff --numstat` from the base (yes, git) | derive | #603 |
| agent-depth | 22 | `hooks/dispatch-sensor.mjs` | doctor, perf-mine, plan-stats | none / 173 ms per SubagentStop, shared with agent-cost | usage in the subagent transcript (no) | derive | #603 |
| agent-cost | 22 | `hooks/dispatch-sensor.mjs` | doctor, plan-stats, cost-model-fit, dispatch-sensor | none / as above | `cost-state` per session (no); OTel cost metric with agent attribution (yes) | derive | #603 |
| agent-trace | 22 | the hooks module through `hooks/mod-sink.mjs` | doctor | none / 99 ms per subagent turn | overlaps agent-depth; transcript usage (no) | derive: fold into agent-depth | #603 |
| plan-stats | 1 | `plan-stats.mjs` at the planning handoff | doctor, perf-layers | inside that script | none | keep | #605 |
| session-end | 7 | `session-end.mjs` through `handoff-mark.mjs` and `stop-cycle.mjs` | doctor, reset-figures, proceed-guard, fast-path, session-end | handoff-mark: 2 s / 4 s | none for the recommendation; its cost inputs are in `cost-state` (no) | keep | #607 |
| reset-cost | 1 | `session-end.mjs` | reset-figures | inside handoff-mark | `cost-state` and first-request usage (no) | derive | #607 |
| drive | 2 | `drive-execution.mjs` | doctor, perf-mine, perf-timeline | none / in the driver | the driven session's own `total_cost_usd` (yes), which the row already uses | keep | #606 |
| lens-cost | 0 | the model in `/devcycle:maintain` | doctor | not in the sample | `cost-state` and agent-cost | derive | #602 |
| sweep-count | 0 | `hygiene-sweep.mjs` | hygiene-sweep | not in the sample | none | keep | #602 |
| sweep-consent | 0 | the model, `playbooks/maintaining-the-repo.md` | none found (search for `consentExecuting`, `consentCoverage`, `consentMutation` in `scripts/` and `hooks/`) | not in the sample | the answer is in the transcript (no) | drop | #602 |

### Cycle files (`.devcycle/`)

| Record | Writer | Readers | Model time / call time per cycle, median (s) | Native equivalent (documented?) | Verdict | Owner |
| --- | --- | --- | --- | --- | --- | --- |
| state file | the model through the shell, `stamp`, `drive-row`, `move-cycle`, `fast-path` | the guards and sensors, find-state-files, resume-check, the task scripts, the model | 162 (p90 292) / 143; 40 calls | none for the stage position | derive: scripts write it from the ledger and run record | #607 |
| ledger | task scripts and the model | resume-check, drive-execution, task scripts, the model | 16 (35) / 16; 7.5 calls | `git log` for commits only (yes, git) | keep | #606 |
| stage log | `stage-log.mjs` | `stage-log.mjs read` on re-entry, `move-cycle` | 0 (2) / 0; in 4 runs | none | keep | #607 |
| plan work files | `plan-assemble`, `plan-resume`, `interface-lock`, the drafters | plan-resume, plan-check, interface-lock, the drafters | 22 (110) / 4 | none | keep | #605 |
| spec claims | `spec-claims.mjs`, the model (`spec-verified.md`) | `spec-claims.mjs` check and approve | 4 (17) / 1 | none | keep | #605 |
| briefs and dispatch records | `task-dispatch`, `task-intake` | the dispatched agents, dispatch-health | 59 (119) / 29 | the dispatch prompt in the subagent transcript (no) | keep | #606 |
| report files | implementer agents | task-intake, evidence-completeness-check, authored-claims-check, reviewers | 109 (188) / 61; 30 calls | the agent's hand-back in the parent transcript (no) | derive: a script fills files, evidence lines and counts; the model writes deviations | #606 |
| evidence captures | `capture-evidence`, `base-proof`, `early-proof`, `task-commit` | evidence-completeness-check, task-verdict and the commit proof, dream | 84 (197) / 1,166, the captured commands included | the shell output in the transcript, cut when long (no) | keep | #606 |
| verdict, findings and loop status files | reviewer agents, task-intake, the coordinator | task-verdict, the fix implementer, the coordinator | 49 (112) / 26 | none | keep | #606 |
| progress logs | long dispatched agents | dispatch-health | `unknown` | none | keep | #606 |
| review round files under `.devcycle/review/` (lens set, per-lens results, merged findings, refutation verdicts, the paged diff) | `lens-results.mjs`, through `workflows/lib/result-store.js` and `review-diff.mjs` | `lens-results.mjs`, `recovery-inventory.mjs`, `cycle-position.mjs`, the lens agents and the refutation reader (the diff), the branch-review and receiving-review playbooks | not timed apart | the lens agent's hand-back in the parent transcript (no) | keep | #607 |
| review decision record | `review-risk.mjs` | `review-risk.mjs` confirm, the branch-review playbook | `unknown` | none | keep | #607 |
| proof run markers | `base-proof`, `early-proof`, `capture-evidence` | the same scripts | none / inside those scripts | none | keep | #606 |
| wave setup file | `wave-setup.mjs` | the coordinator (`playbooks/executing-waves.md` reads `detail`) | 4 (10) / 5 | none | keep | #606 |
| drive log, result, lock, progress, watcher file | the driver scripts | drive-watch, drive-result, wave-setup, task-dispatch, the hooks module | none / `unknown`, inside the driver | driven transcripts hold the log's content in part (no) | keep | #606 |
| stop record, requests and acknowledgements | stop-cycle, drive-signal, stop-guard | stop-guard, drive-execution, stop-cycle | none / `unknown` | none | keep | #607 |
| process registry (`processes.jsonl`) | `hooks/process-sensor.mjs` | stop-cycle, cycle-position | none / one hook process per matching call | none a script can read (assumption) | keep | #607 |
| answers | `hooks/answer-recorder.mjs` | hooks module, hold-answers | none / one hook process per question | the answer in the transcript (no) | keep: a guard stops the model writing it | #606 |
| agent windows | `hooks/mod-sink.mjs` | `hooks/dispatch-sensor.mjs` | none / one short process per new window | none found: the window reaches devcycle through the hooks module (`references/ledger.md`) | keep | #603 |
| sensor cursors (`workload-cursor.json`, `leftovers-reported.json`, walk marks) | the sensor or `on-device-launch` that owns each | the same hook; walk marks: `block-main-thread-browser` | none / inside the hook | none | keep; the workload cursor goes if workload is derived | #603 |
| on-device launch record | `on-device-launch.mjs` | the same script | `unknown` | none | keep | #607 |
| plugin manifest | `self-dev-check.mjs`, in devcycle's own repo | the same script | `unknown` | none | keep | #607 |
| repo instructions (`instructions.md`, only where the repo declares a command) | `repo-instructions.mjs`, on a confirmed short path | the coordinator (`playbooks/taking-the-fast-path.md`); the reviewer, whose payload `fast-path.mjs` writes | 0 / 0: the script ran in 1 run | none found | keep | #606 |
| ticket copy | issue intake, the model | fast-path, the agents | `unknown` | none | keep | #605 |

### Outside a cycle (`~/.claude/devcycle/`)

| Record | Writer | Readers | Model / machine time per cycle | Native equivalent (documented?) | Verdict | Owner |
| --- | --- | --- | --- | --- | --- | --- |
| `learnings/` reports | `dream.mjs` | `lessons.mjs` | none: written by `/devcycle:learn`, outside a cycle | none | keep | #604 |
| `redaction-allow.json` (a repo's own name, hashed, after the person confirmed it) | `redaction-check.mjs --allow-found-terms` | `redaction-check.mjs` | none: written only on a confirmed term | none | keep | #607 |
| `doctor/<repo>/` (revert candidates and history) | `doctor.mjs` | `doctor.mjs` | none: written by `/devcycle:doctor`, outside a cycle | none | keep | #603 |

Not listed per file: the `.lock` files the task scripts hold next to the ledger and the run record; the working files other commands keep under `.devcycle/` (issue triage and intake with their `issue-triage.json` pointer; pull-request review intake, reply drafts and snapshots; the sweep and pass files of `/devcycle:maintain`; the distilling state, corpus cache and reports of `/devcycle:learn`; the planning and cycle benchmarks); the copies of cycle files that `ledger-slot.mjs`, `fast-path.mjs` (`archive-*`) and `cycle-format.mjs` (`format-backup-*`) set aside; and `~/.claude/devcycle/test-scratch/`.

## Levers

No saving is claimed here yet; this is how each one will be computed.

- **A lever is one class of segments**, as `scripts/perf-path.mjs` (`LEVERS`) lists them. Its saving is the run's recorded length less the length of a replay in which every segment of the class keeps 75 %, 50 % or 0 % of its duration (`DEFINITIONS`, "What-if").
- **Per run first, then over runs**: the median and p90 of the per-run savings, from `timeline --since`.
- **Joint savings are replayed, never added.** Two levers can shorten the same stretch of path, or one can leave another's segments off the path. `--levers <id,…>` replays the named ones together.
- **What a replay does not model**: machine load, a cap on parallel agents, and work that would be done differently once something else is faster.
- A lever that drops a check is listed apart from one that keeps every check, with what that check caught in the sampled runs.

## Profiling runs

No run has been made. They start from the user's own session, never from a driven one, with a hard cap of $170 for everything paid.

- **Runner:** `scripts/cycle-bench.mjs` takes one ticket through a whole cycle in a scratch clone, on the full pipeline, the routine path or without devcycle, with the installed release. Each run starts from the same base commit.
- **Tracing:** every session exports spans to a collector on this machine (`scripts/perf-collect.mjs`). It keeps an allow-list of attributes; account identity and content are dropped before anything is written. `timeline --spans` compares the traces with the transcripts.
- **Order:** the tracing-overhead check first, then one routine-path run, one full run, the runs without devcycle, and the repeats, one at a time on a machine as quiet as possible.
- **Prediction test:** before the runs without devcycle start, the `devcycle` what-if of the two devcycle runs is written down and later compared with the real runs.
- **Reported per run:** ticket, path, versions, model, effort, elapsed and agent-active minutes, dollars, load, outcome, spread over repeats, runs dropped at the cap, and the independent review the runs without devcycle do not have.

## Built-in profiling

Not decided yet. The rule was fixed before any measurement: **profiling is built into devcycle only if it adds no time to a cycle.** That allows doctor to read finished transcripts when a person runs it, and keeps tracing a manual switch; it allows no new hook, record or tracing switched on by default. The decision will give the measured time to read one finished run and the time tracing adds to a cycle (the overhead per request and tool call times a cycle's counts).
