# Critical-path profile — where a cycle's time goes

Issue #789. Written on 2026-12-26 and 2026-12-27. Commands ran on branch `perf/critical-path-789` with devcycle 0.41.9 installed. The sample figures are offline evidence, with the CI job listing as their only network call; the profiling runs were paid model calls. It builds no lever.

**In short.** Of single classes of time, gate runs, review agents and repeated gate runs save the most in replay, and all three drop a check. Of the classes that keep every check, thinking, waiting for the person and writing bookkeeping calls lead by median. Waiting between one session and the next has a small median and a long tail, and is the largest single row of the critical path. The target is half of a cycle's elapsed time, 116 minutes ([The target](#the-target)). All 13 classes that keep every check, removed entirely, leave a median run at 110.2 minutes in replay; halved, they leave 183.1; and without the waits between sessions the other 12, removed entirely, leave 137.2. So in replay the target is within reach without dropping a check only if nearly all of that time goes ([Levers](#levers)). Profiling is built into devcycle only as reading finished transcripts ([Built-in profiling](#built-in-profiling)).

## Sample and commands

| Item | Value |
| --- | --- |
| Machine | Apple M1 Pro, 10 cores (`sysctl -n machdep.cpu.brand_string hw.ncpu`) |
| Node | v26.4.0 (`node --version`) |
| Claude Code | 2.1.358 on this machine (`claude --version`); of the sampled runs, 30 recorded 2.1.358 and 8 recorded none |
| Plugin, installed | devcycle 0.41.9 (`~/.claude/plugins/installed_plugins.json`) |
| Plugin, in the sampled runs | 0.41.5: 8 runs, 0.41.6: 7, 0.41.7: 9, 0.41.8: 10, 0.41.9: 4 |

**The sample is 38 finished cycles** that started between 2026-12-23 and 2026-12-26: devcycle 23, web app A 13, app C 2. By changed lines: 5 under 300, 13 from 300 to 1,000, 20 above 1,000. The median run changed 1,044.5 lines in 24 files over 3.5 planned tasks (`--table sample`).

| Left out | Runs |
| --- | --- |
| outside the version range | 319 |
| that started after --as-of | 3 |
| that never reached execution | 6 |
| that never reached a finish stage | 5 |

The transcripts lack a background task's end in 17 of the 38 runs, one `thinkingDurationMs` in 1 run and one `toolInputStreamMs` in 1 run.

**Commands.** Run from the repo root. `--as-of` pins what is read, so a command gives the same figures for as long as this machine keeps the run records and transcripts. `.devcycle/perf/labels.json` maps each private repo to its anonymous label and `.devcycle/perf/captures.json` each label to its evidence directories; both stay local, as do the transcripts, the capture files and the profiling runs' directories.

| Id | Command | Gives |
| --- | --- | --- |
| R | `node scripts/perf-baseline.mjs report --since 0.41.5 --as-of 2026-12-26T17:06:00Z --labels .devcycle/perf/labels.json --table <name>` | the tables over the sample; each place below names its `--table`, and without the flag all of them print |
| D | `node scripts/perf-baseline.mjs report --since 0.41.5 --as-of 2026-12-26T11:31:00Z --table target` | the target's figures as they stood when the design was written |
| P | `node scripts/perf-baseline.mjs report --passes .devcycle/cycle-bench/passes --table <name>` | the tables over the profiling runs |
| C | `node scripts/perf-baseline.mjs report --captures .devcycle/perf/captures.json --as-of 2026-12-27T11:27:00Z` | how long captured commands ran, from the capture files still on disk ([Gates](#gates)) |
| T | `node scripts/perf-baseline.mjs timeline --run <id>` | one run; `--trace <file>` writes a trace of it |

Other commands are given where their figures are. A figure read or timed by hand is marked so. `scripts/perf-mine.mjs` (`DEFINITIONS`) owns every timing definition and `timeline` prints them; the notes here say how to read a table.

## The target

The speed work aims to halve a cycle's median elapsed time, counted as each run's stage wall-clock added up (`DEFINITIONS`, "Target measure"). When the target was chosen that median was 232 minutes over the 36 runs that had reached execution, finished or not, so the target is **116 minutes** (source D: 231.9 minutes, with 153.1 agent-active; its 35 finished runs alone read 236.1). On the pinned sample (R, `--table target`):

| Measure | Median minutes | Half of it |
| --- | --- | --- |
| Stage wall-clock summed per run, finished runs | 238.5 | 119.2 |
| Agent-active, the same runs | 153.1 | 76.5 |
| Critical-path length, first record to last (second view) | 265.3 | 132.7 |
| Stage wall-clock, every run that reached execution, finished or not (the target) | 236.1 | 118.0 |
| Agent-active, every run that reached execution | 164.3 | 82.2 |

The last two rows count every run that reached execution, as the first reading did, so progress against 116 is read from them. The other rows, the sizes below and every replay are over finished runs only, whose half is 119.2. The critical path's length, first record to last, is a second view. It also counts time that no stage window covers (before the first stage row, between stages and after the last), so it is longer than the stage sum, 265.3 against 238.5 minutes, and half of it, 132.7, is a looser mark than the target.

| Changed lines | Runs | Median stage wall-clock | Median agent-active | Median path length |
| --- | --- | --- | --- | --- |
| all | 38 | 238.5 | 153.1 | 265.3 |
| under 300 | 5 | 81.2 | 75.4 | 102.8 |
| 300 to 1,000 | 13 | 227.8 | 136.3 | 239.4 |
| above 1,000 | 20 | 344.8 | 194.8 | 368.1 |

## The critical path

R exits 0, which means every stage's critical-path rows add up to its wall-clock and its agent-active time equals `mine`'s. **Unexplained: 0.1 % of all path time**, under the 10 % mark, so no gap needs closing on that count.

Per cycle (`--table cycle`; minutes are median / p90 over runs, shares are of all the runs' path time):

| Changed lines | Runs | Path length | Stage wall-clock | Agent-active | Unexplained share | Inferred share | Path time in no stage | of it inside a session | Path time in the person's lane | Work run during a user wait |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| all | 38 | 265.3 / 708.9 | 238.5 / 633.4 | 153.1 / 475.0 | 0.1 % | 43.1 % | 10.0 % | 9.5 % | 35.5 / 350.9 | 0.2 / 34.2 |
| under 300 | 5 | 102.8 / 130.6 | 81.2 / 92.5 | 75.4 / 83.7 | 0.0 % | 11.0 % | 23.1 % | 23.1 % | 14.9 / 37.5 | 0.0 / 0.6 |
| 300 to 1,000 | 13 | 239.4 / 588.9 | 227.8 / 551.2 | 136.3 / 464.7 | 0.1 % | 44.2 % | 10.3 % | 9.2 % | 32.6 / 158.1 | 0.7 / 11.3 |
| above 1,000 | 20 | 368.1 / 948.8 | 344.8 / 878.5 | 194.8 / 513.9 | 0.1 % | 44.3 % | 9.2 % | 9.0 % | 87.3 / 406.7 | 0.3 / 50.7 |

Per stage (`--table stages`; minutes, median / p90 over the runs that have the stage):

| Changed lines | Stage | Runs | Stage wall-clock | Agent-active | Unexplained share | Inferred share |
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
| under 300 | on-device | 5 | 0.0 / 0.0 | 0.0 / 0.0 | unknown | unknown |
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

**What "inferred" means for these figures.** The durations come from records; what is inferred is the route, that is which lane the path went into. 29 of the 38 runs have a driven session and the median run has 5 sessions. Of the 100.0 inferred path hours (`--table inferred`):

| What led the path into the stretch | Hours | Share of inferred path time |
| --- | --- | --- |
| a link: session | 45.4 | 45.4 % |
| a wait: poll | 44.8 | 44.8 % |
| a wait: between sessions | 4.6 | 4.6 % |
| a wait: driven session | 2.1 | 2.1 % |
| another boundary | 2.0 | 2.0 % |
| a wait: background task | 0.7 | 0.7 % |
| a wait: agent | 0.4 | 0.4 % |
| a wait: prompt | 0.1 | 0.1 % |

Read execution's 64 % as "the route through sessions and polls is worked out", not as "64 % of the minutes are guessed". Path time outside every stage window, 10.0 % of all path time (9.5 points of it inside a session), is in no stage row above, and so not in agent-active time or in the target's measure.

**The path by layer and label** (`--table path`). A run's time is all of its path pieces with that label, inside a stage window or not; shares are of all path time of all 38 runs; "of it outside every stage" is in points of the same total; rows under 0.1 % are left out. The priority share labels each minute once without following any link, as a cross-check on the path.

| Layer | Label | Median minutes | p90 minutes | Share of all path time | Share labelled by priority | of it outside every stage | Median minutes, under 300 lines | Median minutes, 300 to 1,000 lines | Median minutes, above 1,000 lines |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| person | between sessions | 3.8 | 152.2 | 17.7 % | 17.7 % | 0.4 % | 0.2 | 1.2 | 9.6 |
| tools | other shell | 35.5 | 139.3 | 15.1 % | 14.7 % | 0.4 % | 16.5 | 24.8 | 54.4 |
| tools | gate | 45.4 | 89.0 | 13.3 % | 12.6 % | 0.0 % | 3.7 | 53.8 | 53.1 |
| person | answer | 7.3 | 197.4 | 11.1 % | 11.0 % | 0.1 % | 1.9 | 7.3 | 10.7 |
| model | thinking | 20.7 | 46.5 | 7.5 % | 9.2 % | 0.2 % | 9.6 | 15.8 | 29.0 |
| model | tool input | 22.1 | 39.7 | 7.1 % | 8.2 % | 0.3 % | 10.1 | 20.3 | 28.2 |
| tools | tests and builds | 15.7 | 44.5 | 5.7 % | 5.5 % | 0.2 % | 10.4 | 20.8 | 16.8 |
| tools | ci | 8.2 | 43.1 | 3.9 % | 3.9 % | 3.2 % | 7.9 | 7.9 | 9.9 |
| person | prompt | 4.3 | 45.2 | 3.7 % | 3.5 % | 2.3 % | 6.1 | 3.1 | 6.0 |
| tools | poll | 2.4 | 34.9 | 3.6 % | 3.3 % | 0.2 % | 0.2 | 1.1 | 3.7 |
| wait | API retries | 0.0 | 51.6 | 3.0 % | 2.4 % | 1.2 % | 0.0 | 0.0 | 0.0 |
| model | first byte | 6.8 | 13.9 | 2.1 % | 2.4 % | 0.1 % | 3.6 | 5.9 | 8.8 |
| tools | devcycle script | 1.2 | 6.3 | 1.4 % | 1.4 % | 0.9 % | 0.4 | 1.0 | 1.8 |
| harness | late notice | 0.5 | 13.7 | 1.0 % | 0.0 % | 0.3 % | 0.0 | 0.5 | 0.8 |
| model | text | 0.9 | 8.9 | 0.8 % | 1.0 % | 0.0 % | 0.5 | 0.7 | 1.2 |
| wait | usage limit | 0.0 | 0.0 | 0.7 % | 0.7 % | 0.0 % | 0.0 | 0.0 | 0.0 |
| hooks | PostToolUse | 1.6 | 3.0 | 0.5 % | 0.4 % | 0.0 % | 0.7 | 1.6 | 1.8 |
| tools | refused call | 0.2 | 2.1 | 0.4 % | 0.3 % | 0.0 % | 0.2 | 0.2 | 0.2 |
| tools | mcp | 0.0 | 2.6 | 0.2 % | 0.2 % | 0.0 % | 0.0 | 0.0 | 0.0 |
| harness | result to next request | 0.6 | 1.5 | 0.2 % | 0.2 % | 0.0 % | 0.2 | 0.6 | 0.7 |
| tools | read | 0.2 | 1.6 | 0.2 % | 0.1 % | 0.0 % | 0.1 | 0.2 | 0.3 |
| unexplained | unexplained | 0.0 | 1.4 | 0.1 % | 0.0 % | 0.0 % | 0.0 | 0.0 | 0.0 |
| wait | background task | 0.0 | 0.0 | 0.0 % | 0.5 % | 0.0 % | 0.0 | 0.0 | 0.0 |
| wait | agent | 0.0 | 0.0 | 0.0 % | 0.3 % | 0.0 % | 0.0 | 0.0 | 0.0 |

A `refused call` is a tool call that did not run: a hook, a permission rule, auto mode or the person refused it, whatever it asked for. "Other shell" is every shell command that is not a gate, a test or build, a poll, CI or a devcycle script, so it holds repo work done through the shell and anything else the label rules do not name. `timeline --since` counts stage windows only, and so reads lower for labels that fall outside them.

**Five longest and five median runs** (`--table picked`; "top three" is the largest path rows that are not the person's; minutes):

| Set | Run | Repo | Changed lines | Planned tasks | Path length | Agent-active | Unexplained | Inferred | Top three path rows (minutes) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| longest | `c98250e2` | app C | 1351 | 5 | 1350.6 | 284.5 | 0.0 % | 77.0 % | other shell 81.9, gate 45.7, thinking 33.3 |
| longest | `6906eba4` | devcycle | 2660 | 2 | 954.9 | 550.8 | 0.0 % | 37.5 % | other shell 194.1, thinking 112.7, tool input 79.8 |
| longest | `0fe83187` | devcycle | 2360 | 4 | 948.8 | 737.0 | 0.7 % | 44.5 % | other shell 156.5, API retries 133.6, thinking 109.4 |
| longest | `65f28e4b` | devcycle | 1427 | 3 | 708.9 | 212.5 | 0.0 % | 13.2 % | ci 47.8, other shell 43.2, thinking 36.6 |
| longest | `6ba97954` | devcycle | 1383 | 3 | 661.7 | 147.8 | 0.0 % | 27.3 % | API retries 161.8, devcycle script 132.1, ci 81.3 |
| median | `6d587c82` | devcycle | 1403 | 3 | 339.4 | 124.7 | 0.0 % | 55.6 % | other shell 53.2, thinking 41.3, gate 37.6 |
| median | `f3e2d084` | web app A | 2341 | 5 | 324.2 | 233.8 | 0.0 % | 21.9 % | gate 59.3, other shell 50.7, tests and builds 37.7 |
| median | `0c1cc813` | web app A | 455 | 3 | 286.4 | 136.3 | 0.0 % | 74.4 % | gate 53.8, late notice 34.6, other shell 24.7 |
| median | `898e8c0e` | devcycle | 597 | 3 | 244.3 | 209.9 | 0.0 % | 13.5 % | gate 65.2, tests and builds 52.1, poll 41.0 |
| median | `0e1dad0c` | devcycle | 808 | 3 | 239.4 | 232.6 | 0.0 % | 42.3 % | gate 87.3, tests and builds 39.8, poll 34.9 |

`timeline --run <id> --trace <file>` writes one Chrome trace-event file for a run. Whether Perfetto loads them was not checked here.

## Layers

One part per row of the issue's table. Summed time adds every thread's time, so parallel work counts more than once; path time is time on the critical path. They stand in different columns and are never added to each other.

### Model

57.8 summed hours of model requests, 40.8 hours of them on the path, over the 38 runs. Of the summed time: thinking 43.8 %, writing tool input 38.9 %, waiting for the first byte 12.4 %, other text 4.5 %, undivided 0.4 % (`--table model`).

| Role | Summed hours | Share of summed | Path hours | Share of path model time | Thinking share of its summed time |
| --- | --- | --- | --- | --- | --- |
| devcycle:implementer | 16.8 | 29.1 % | 12.5 | 30.6 % | 44.4 % |
| devcycle:red-team-reviewer | 14.3 | 24.7 % | 6.6 | 16.2 % | 56.2 % |
| coordinator | 14.0 | 24.2 % | 12.0 | 29.4 % | 32.2 % |
| devcycle:task-reviewer | 6.3 | 10.9 % | 4.3 | 10.5 % | 49.7 % |
| driven coordinator | 3.1 | 5.4 % | 2.7 | 6.7 % | 32.4 % |
| devcycle:spec-reviewer | 1.8 | 3.1 % | 1.5 | 3.7 % | 37.1 % |
| general-purpose | 0.6 | 1.1 % | 0.4 | 0.9 % | 41.8 % |
| devcycle:on-device-driver | 0.6 | 1.0 % | 0.6 | 1.4 % | 24.1 % |
| devcycle:researcher | 0.3 | 0.4 % | 0.2 | 0.4 % | 32.3 % |
| Explore | 0.1 | 0.1 % | 0.1 | 0.2 % | 36.6 % |

| Model, effort or context depth | Summed hours | Share of summed | Path hours | Share of path model time |
| --- | --- | --- | --- | --- |
| claude-sonnet-5-6 | 44.9 | 77.7 % | 30.6 | 75.0 % |
| claude-opus-5-6 | 12.9 | 22.3 % | 10.2 | 25.0 % |
| effort high | 55.1 | 95.3 % | 38.2 | 93.5 % |
| effort xhigh | 2.7 | 4.7 % | 2.6 | 6.5 % |
| context 100k to 200k | 26.8 | 46.3 % | 18.7 | 45.7 % |
| context 200k to 400k | 11.5 | 19.8 % | 9.4 | 23.1 % |
| context 400k or more | 0.6 | 1.0 % | 0.5 | 1.3 % |
| context under 100k tokens | 19.0 | 32.8 % | 12.2 | 29.8 % |

**Requests** (`--table requests`). A median run makes 619 model requests (p90 1,163), which is 178 per planned task (p90 413). Over the 25,378 requests a request takes 8.2 summed seconds on average: first byte 1.02 s, thinking 3.59 s, tool input 3.19 s, text 0.37 s.

| Who | Model | Requests | Per run (mean) | Output tokens per request (mean) |
| --- | --- | --- | --- | --- |
| subagents | claude-sonnet-5-6 | 14439 | 380 | 1297 |
| coordinator sessions | claude-sonnet-5-6 | 7180 | 189 | 691 |
| coordinator sessions | claude-opus-5-6 | 2423 | 64 | 1441 |
| subagents | claude-opus-5-6 | 1336 | 35 | 1777 |

### Ceremony

What the model writes into tool calls, split by what each call is about (`--table ceremony`; 40,506 calls, 22.5 summed hours of tool-input time). A shell command is classed by the first rule that names it, so a command that edits code through the shell is under "other shell commands".

| What the call is about | Calls | Share of tool-input characters | Summed hours | Share of tool-input time |
| --- | --- | --- | --- | --- |
| other shell commands (code, git, search, builds) | 14911 | 27.2 % | 6.8 | 30.2 % |
| devcycle script calls (their arguments) | 4602 | 13.0 % | 2.7 | 12.0 % |
| repo files through Write and Edit | 2791 | 12.3 % | 2.3 | 10.4 % |
| state file | 1513 | 8.0 % | 1.9 | 8.4 % |
| subagent hand-back reports | 855 | 8.4 % | 1.7 | 7.5 % |
| other .devcycle files | 1884 | 6.3 % | 1.3 | 5.9 % |
| report files | 986 | 5.7 % | 1.2 | 5.1 % |
| read and search calls | 5882 | 2.3 % | 0.8 | 3.6 % |
| subagent dispatch prompts | 861 | 3.4 % | 0.7 | 3.1 % |
| findings files | 531 | 2.5 % | 0.5 | 2.2 % |
| evidence captures | 891 | 1.7 % | 0.4 | 1.8 % |
| spec and plan documents | 865 | 1.6 % | 0.4 | 1.8 % |
| plan work files | 268 | 1.5 % | 0.4 | 1.6 % |
| other tools | 1709 | 1.1 % | 0.4 | 1.6 % |
| plugin files | 1041 | 1.3 % | 0.3 | 1.4 % |
| ledger | 305 | 1.1 % | 0.2 | 1.0 % |
| briefs and dispatch files | 304 | 1.1 % | 0.2 | 1.0 % |
| the rest: questions to the person; spec claims; messages between agents; answers | 307 | 1.4 % | 0.3 | 1.3 % |

Repo files, other shell, read and search calls and other tools together hold 10.3 of the 22.5 hours. The other 12.2 hours (54 %) are devcycle's own bookkeeping: scripts, `.devcycle/` files, plans, reports and dispatches.

### Harness

Time between two steps that no model request, tool or other lane accounts for, and time in hooks (`--table harness`). Totals are over the 38 runs; late notices and start-up exist on the path only. A request the API did not answer is a wait, not harness time, and is in [the waits](#what-the-waiting-is-made-of).

| What | Occurrences | Summed minutes | Path minutes | Path minutes per run (mean) |
| --- | --- | --- | --- | --- |
| late notice | - | - | 134.4 | 3.5 |
| hook PostToolUse | 34676 | 105.1 | 68.3 | 1.8 |
| result to next request | 23376 | 49.4 | 32.2 | 0.8 |
| notice to next request | 854 | 20.9 | 13.5 | 0.4 |
| start-up | - | - | 12.4 | 0.3 |
| driver hand-over | 119 | 14.2 | 12.1 | 0.3 |
| prompt to next request | 1143 | 10.0 | 6.8 | 0.2 |
| hook PreToolUse | 11278 | 6.2 | 4.2 | 0.1 |
| hook SessionStart | 67 | 1.3 | 1.3 | 0.0 |
| between hooks | 1219 | 1.1 | 0.6 | 0.0 |
| hook Stop | 911 | 8.4 | 0.6 | 0.0 |
| hand-back | 829 | 0.2 | 0.0 | 0.0 |
| notice delivery | 28 | 0.3 | 0.0 | 0.0 |

Permission waits are `unknown` for the sample: a transcript holds no record of them. The traces of the profiling runs do ([Profiling runs](#profiling-runs)). Hook time counts only hooks whose record holds a duration.

### Waiting

[The waits](#what-the-waiting-is-made-of) have their own section.

### Gates

**Runs per task** (`--table gates`): 938 gate calls (`capture-evidence`, `task-verdict`, `task-commit`, `base-proof`) name a task, over 261 task-and-run pairs: median 3 per task, p90 6. A call that was refused and never ran is not one of them. 677 of them come after a task's first call (median 18 per run, p90 32). That count includes the calls a task must make anyway (the after capture, the commit proof), so it is not the number of avoidable reruns. A median run has 0 failed gate calls that later passed (p90 1); a gate call counts as failed only when the call itself failed, not when the command it captured did.

**Why a gate call is repeated.** A rerun here is a second or later call for the same run, task, script and phase: 221 of the 938 (142 after captures, 36 before captures, 24 verdicts, 19 red captures). The command gives each one cause by rule (`DEFINITIONS`, "Rerun cause"):

| Cause by rule | Reruns of 221 |
| --- | --- |
| a sibling's files | no rule can tell |
| a capture lost without evidence | 3 |
| a red result that was fixed | 33 |
| unattributed | 185 |

Read by hand, none of the 3 is a capture that ran and lost its evidence: one was cut off when its agent was stopped, one call's edit script failed before the capture, and one was refused by `capture-evidence` itself (not a git repository).

**Twenty reruns read by hand**, by one reader: the 20 the command lists, picked at even spacing in time.

| Cause, by hand | Reruns of 20 |
| --- | --- |
| a sibling's files | 1 |
| a capture lost without evidence | 0 |
| a red result that was fixed (a test or assertion, or a before that failed for the wrong reason) | 3 |
| unattributed | 16 |

The sibling's case is a red capture that went green with no edit by its own agent, while another implementer was editing the failing store and its spec in the same checkout. Of the 16 unattributed: 9 retook a capture after the task's own later change (self-review, reformatting, an added file, a re-dispatch), 5 belong to a fix round after a review finding, 1 followed a capture the agent killed as hung, and 1 followed a call whose shell command failed before the script ran. So 4 of the 20 have one of the design's causes, and a change made after the capture, which is none of them, is the largest group. The rules see only exit statuses and missing report lines, so they do not replace the reading: of the 3 here that they call a fixed red result, the reading agrees on 1, and it finds 2 they miss. For most reruns the cause stays unknown.

**Gate time on the path and target-repo time** (`--table gates`; path hours over each repo's runs):

| Repo | Runs | Path hours | Gate calls on the path | Tests and builds outside a gate call | Median gate minutes per run | Median tests-and-builds minutes per run |
| --- | --- | --- | --- | --- | --- | --- |
| app C | 2 | 23.8 | 0.8 h (3.5 %) | 0.7 h (2.9 %) | 24.7 | 20.9 |
| devcycle | 23 | 160.4 | 19.7 h (12.3 %) | 10.6 h (6.6 %) | 45.1 | 20.8 |
| web app A | 13 | 47.7 | 10.2 h (21.4 %) | 2.1 h (4.3 %) | 53.8 | 2.2 |

The gate column holds devcycle's captures and commit proofs **with the target repo's own tests and build running inside them**. A transcript records a capture's exit status, not how long the captured command ran, so the path cannot be split that way. The capture files do record it, so here is the target repo's own part, apart from devcycle's proof work (C):

| Repo | Capture | Runs | Median s | p90 s |
| --- | --- | --- | --- | --- |
| devcycle | before | 14 | 2.9 | 48.3 |
| devcycle | after | 13 | 3.1 | 59.7 |
| devcycle | red | 10 | 1.3 | 80.3 |
| devcycle | whole gate at commit | 2 | 401.7 | 429.3 |
| devcycle | early whole gate | 8 | 403.6 | 742.9 |
| devcycle | base whole gate | 1 | 365.2 | 365.2 |
| web app A | before | 1 | 2.0 | 2.0 |
| web app A | after | 3 | 21.6 | 306.0 |
| web app A | whole gate at commit | 2 | 466.5 | 469.5 |
| web app A | early whole gate | 2 | 248.2 | 485.3 |
| web app A | base whole gate | 1 | 500.1 | 500.1 |
| app C | before | 17 | 23.1 | 77.8 |
| app C | after | 17 | 24.3 | 53.8 |
| app C | red | 3 | 6.3 | 6.9 |
| app C | whole gate at commit | 5 | 143.6 | 154.0 |
| app C | early whole gate | 7 | 160.8 | 306.6 |
| app C | base whole gate | 2 | 101.8 | 138.2 |

A row counts runs, not files. A commit that used the gate run started during review writes that run into its own gate file too; it is counted once, as the early run, so "whole gate at commit" holds only the runs made at commit time, and devcycle's two are one task's red run and its rerun. A proof that ran again gives two runs: app C's two base runs are a red one of 138.2 s and a green one of 65.4 s.

Only files that survive are read, many of them from after the sample and this issue's own among them, so these are not the sample's figures, and a later reading loses the files rewritten since. devcycle's wrapper around such a command costs 67 ms for a fresh `capture-evidence.mjs` process and 102 ms for `task-verdict.mjs` on a small fixture (`node scripts/perf-baseline.mjs bench --json`, medians), which says nothing about what a proof costs in a large repo.

How long the gate calls ran (`--table gates`). `task-verdict.mjs` commits and proves the whole gate in the same call when given the commit arguments, so commit proofs are partly in its row:

| Repo | Script | Phase | Calls | Median s | p90 s |
| --- | --- | --- | --- | --- | --- |
| devcycle | capture-evidence | after | 270 | 54 | 219 |
| devcycle | capture-evidence | before | 175 | 38 | 180 |
| web app A | capture-evidence | after | 108 | 37 | 284 |
| devcycle | task-verdict | - | 98 | 262 | 812 |
| web app A | capture-evidence | before | 92 | 46 | 311 |
| devcycle | capture-evidence | red | 71 | 6 | 82 |
| web app A | task-verdict | - | 51 | 432 | 712 |
| web app A | capture-evidence | red | 32 | 45 | 223 |
| app C | capture-evidence | after | 13 | 8 | 208 |
| app C | capture-evidence | before | 10 | 8 | 16 |
| app C | task-verdict | - | 8 | 105 | 1200 |
| devcycle | task-commit | - | 7 | 205 | 1460 |
| app C | capture-evidence | red | 2 | 5 | 7 |
| app C | task-commit | - | 1 | 271 | 271 |

**The whole gate, part by part.** Each part of this repository's gate was run alone, three times, one after the other, and timed by hand (wall time). The 1-minute load was 5 to 10 on 10 cores, except the second unit-suite run, which ended at 26.

| Part | Run 1 s | Run 2 s | Run 3 s | Median s | Exit |
| --- | --- | --- | --- | --- | --- |
| `node scripts/validate.mjs` | 0.6 | 0.6 | 0.6 | 0.6 | 0 |
| `node scripts/redaction-check.mjs` | 0.6 | 0.6 | 0.6 | 0.6 | 0 |
| `node scripts/duplication-check.mjs` | 1.3 | 1.3 | 1.3 | 1.3 | 0 |
| `node scripts/temp-dir-check.mjs` | 0.1 | 0.1 | 0.1 | 0.1 | 0 |
| `node scripts/ablate.mjs --promises` | 14.8 | 14.7 | 14.6 | 14.7 | 0 |
| `node --test tests/unit/*.test.mjs` | 210.8 | 235.9 | 219.2 | 219.2 | 0, 1, 0 |
| sum of the parts | 228.2 | 253.2 | 236.4 | 236.4 | |

The unit suite is 93 % of the gate. In the second run 1 of 6,104 tests failed (`tests/unit/task-dispatch.test.mjs`, "a brief that quotes the note's marker ..."); run alone it failed 10 of 100 times on this tree and 11 of 100 on a clean copy of `HEAD` (`.devcycle/evidence/8-flaky.txt`, local). On devcycle a `task-verdict` call took a median 262 s (p90 812) and a `task-commit` call 205 s (p90 1,460), against 236 s for the parts run alone; that the long calls owe their length to load from parallel work is an assumption.

Windows CI's causes are issue #788's and are not repeated here.

### Hooks and scripts

`node scripts/perf-baseline.mjs bench --json`, 15 runs each after a warm-up, load average 4.8 / 18.2 / 51.7 at its start and 6.6 / 12.4 / 41.3 at its end (1, 5, 15 minutes). The machine had been busy shortly before, so read these as upper figures.

- 51 boundary scripts were timed; 12 were not (they need the network or `gh`, start sessions, read the person's whole corpus, need a cycle mid-way, or run a command the repo declares).
- The slowest scripts: `hygiene-sweep` 5,055 ms (p95 5,375), `duplication-check` 1,277 ms (1,322), `wave-setup` 270 ms (312), `task-commit` 223 ms, `resume-check` 218 ms, `task-intake` 193 ms. The first two scan this repository's own tree.
- A hook's normal path costs 34 to 61 ms as a fresh process; the slowest are `proceed-guard` on Stop, `dispatch-sensor` on SubagentStop and Stop, and `dispatch-guard` before an Agent call.
- A hook that acts costs more: `workload-sensor` after a commit 187 ms, `dispatch-sensor` on SubagentStop 173 ms, `leftover-sensor` 104 ms.
- A median run's hook time on the path is 1.6 minutes for PostToolUse, 0.5 % of path time (`--table path`).

One CPU profile of each of the three slowest scripts (`bench --only <script> --runs 1` with `NODE_OPTIONS=--cpu-prof`, load average 5.6 at the end), summed by `node scripts/perf-baseline.mjs profile --dir <profiles> --script <script>`:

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

A median CI run therefore ends about 8 minutes after it is created (the wait and run time of the last job). On the critical path, the shell commands classed as CI take a median 8.2 minutes per run and 43.1 at the p90, 3.9 % of all path time, and 3.2 of those 3.9 points are outside every stage (`--table path`).

### Person

The person's own work is not timed, only what devcycle waited for (`--table person`).

| Figure | Median | p90 |
| --- | --- | --- |
| Questions per run | 5 | 9 |
| Minutes waited per question | 0.5 | 5.3 |
| Minutes of other work during the waits, per run | 0.0 | 2.3 |
| Minutes of a question on the path while a task was ready, per run | 0.0 | 0.6 |
| Path minutes waiting for an answer, per run | 7.3 | 197.4 |
| Path minutes waiting for a typed prompt, per run | 4.3 | 45.2 |
| Path minutes between sessions, per run | 3.8 | 152.2 |

The person's rows are 32.5 % of all path time (between sessions 17.7, answers 11.1, typed prompts 3.7). Little other work runs during a question, and a question seldom held the path while a task was ready to start. That last figure is rough in both directions: the run record says neither which tasks a task needs nor which wave the plan holds it for, so a task with dependencies never counts as ready and one held for a later wave does. A branch-review fix is not counted while execution runs, since it did not exist yet.

## What the waiting is made of

A wait names the thread that waited, what kind of wait it was, and what the path was doing meanwhile (`--table waits`). Waits of different threads cover the same time (a session waits for an agent that waits for its own background command), so **rows must not be added**. Summed hours add every waiting thread; path hours are the path time that passed inside those waits.

| Who waited | For | Waits | Summed hours | Path hours | Path minutes per run (mean) | What the path was doing meanwhile |
| --- | --- | --- | --- | --- | --- | --- |
| session | background task | 292 | 73.2 | 73.2 | 115.5 | tools: gate 28 %; tools: other shell 19 %; tools: tests and builds 11 %; tools: ci 10 %; tools: poll 8 %; model: thinking 7 %; model: tool input 6 % |
| driver command | driven session | 96 | 50.1 | 50.1 | 79.1 | tools: gate 39 %; tools: other shell 16 %; model: thinking 10 %; model: tool input 8 %; tools: tests and builds 7 %; tools: poll 5 %; wait: API retries 4 % |
| session | agent | 529 | 40.6 | 40.6 | 64.1 | tools: other shell 32 %; model: thinking 17 %; tools: gate 16 %; model: tool input 13 %; tools: tests and builds 6 %; wait: API retries 4 %; model: first byte 3 % |
| session | answer | 240 | 26.1 | 26.1 | 41.2 | person: answer 99 %; tools: gate 0 %; tools: other shell 0 %; model: tool input 0 %; model: thinking 0 %; tools: ci 0 %; tools: tests and builds 0 % |
| driven session | poll | 306 | 22.0 | 22.0 | 34.7 | tools: gate 35 %; tools: other shell 17 %; tools: tests and builds 11 %; model: thinking 11 %; model: tool input 9 %; wait: API retries 3 %; model: first byte 3 % |
| driver command | poll | 87 | 11.7 | 10.5 | 16.6 | tools: gate 24 %; tools: other shell 22 %; person: between sessions 12 %; tools: tests and builds 10 %; harness: late notice 10 %; model: thinking 5 %; tools: poll 5 % |
| session | prompt | 192 | 8.9 | 8.9 | 14.1 | person: prompt 96 %; tools: ci 2 %; model: thinking 1 %; tools: gate 1 %; model: tool input 0 %; model: first byte 0 %; tools: tests and builds 0 % |
| subagent | poll | 170 | 6.4 | 6.2 | 9.8 | tools: gate 40 %; tools: other shell 27 %; harness: late notice 18 %; tools: tests and builds 7 %; tools: poll 3 %; model: thinking 2 %; model: tool input 1 % |
| session | driven session | 24 | 4.6 | 4.6 | 7.3 | tools: gate 38 %; tools: tests and builds 19 %; tools: other shell 10 %; model: thinking 9 %; tools: poll 8 %; model: tool input 7 %; model: first byte 3 % |
| session | between sessions | 1 | 4.5 | 4.5 | 7.2 | person: between sessions 100 % |
| subagent | API retries | 35 | 4.9 | 4.4 | 6.9 | wait: API retries 79 %; tools: other shell 16 %; tools: poll 2 %; tools: refused call 1 %; wait: computer asleep 1 %; person: prompt 0 %; tools: tests and builds 0 % |
| subagent | other shell | 80 | 4.6 | 4.4 | 6.9 | tools: other shell 82 %; wait: API retries 6 %; tools: tests and builds 3 %; model: thinking 2 %; tools: gate 2 %; model: tool input 1 %; person: prompt 1 % |
| driven session | agent | 25 | 3.1 | 3.1 | 4.9 | tools: other shell 33 %; tools: gate 14 %; model: thinking 14 %; tools: tests and builds 13 %; model: tool input 12 %; model: first byte 5 %; harness: late notice 3 % |
| session | API retries | 18 | 3.1 | 3.1 | 4.9 | wait: API retries 98 %; wait: computer asleep 2 %; model: first byte 0 %; model: tool input 0 % |
| driven session | gate | 17 | 2.8 | 2.8 | 4.5 | tools: gate 100 % |
| subagent | background task | 24 | 2.6 | 2.5 | 3.9 | tools: other shell 63 %; tools: poll 13 %; model: thinking 8 %; model: tool input 5 %; tools: tests and builds 4 %; model: first byte 2 %; tools: gate 2 % |
| subagent | gate | 39 | 1.9 | 1.9 | 3.0 | tools: gate 99 %; model: tool input 1 %; model: thinking 0 %; model: first byte 0 %; tools: other shell 0 %; hooks: PostToolUse 0 %; harness: notice to next request 0 % |
| session | usage limit | 3 | 1.5 | 1.5 | 2.4 | wait: usage limit 100 % |
| subagent | tests and builds | 18 | 1.2 | 1.2 | 2.0 | tools: tests and builds 46 %; tools: other shell 19 %; tools: gate 14 %; tools: poll 13 %; model: thinking 4 %; model: tool input 2 %; harness: late notice 1 % |
| driven session | API retries | 6 | 1.1 | 1.1 | 1.8 | wait: API retries 100 %; tools: gate 0 %; tools: refused call 0 %; harness: result to next request 0 % |
| subagent | usage limit | 5 | 0.5 | 0.5 | 0.8 | wait: usage limit 100 %; tools: other shell 0 % |
| session | other shell | 4 | 0.4 | 0.4 | 0.7 | tools: other shell 100 % |
| session | poll | 4 | 0.3 | 0.3 | 0.4 | tools: gate 91 %; model: tool input 5 %; model: thinking 3 %; tools: other shell 0 %; model: first byte 0 %; harness: late notice 0 %; tools: refused call 0 % |
| session | gate | 1 | 0.2 | 0.2 | 0.3 | tools: gate 100 % |
| session | ci | 1 | 0.2 | 0.2 | 0.3 | tools: ci 100 % |
| session | devcycle script | 1 | 0.1 | 0.1 | 0.2 | tools: devcycle script 100 % |
| session | tests and builds | 2 | 0.1 | 0.1 | 0.1 | tools: tests and builds 100 % |
| subagent | agent | 4 | 0.1 | 0.1 | 0.1 | model: tool input 75 %; model: thinking 15 %; model: first byte 4 %; tools: other shell 2 %; hooks: PostToolUse 2 %; harness: result to next request 1 %; model: text 1 % |
| subagent | computer asleep | 4 | 0.1 | 0.1 | 0.1 | wait: computer asleep 100 %; tools: other shell 0 % |
| subagent | devcycle script | 1 | 0.1 | 0.1 | 0.1 | tools: devcycle script 100 % |
| driven session | between sessions | 1 | 0.0 | 0.0 | 0.1 | person: between sessions 100 % |
| driven session | usage limit | 2 | 0.0 | 0.0 | 0.0 | tools: other shell 76 %; wait: usage limit 24 % |
| session | computer asleep | 3 | 0.0 | 0.0 | 0.0 | wait: computer asleep 78 %; model: tool input 21 %; model: text 1 % |

Beside the waits, a notice that arrives after the work it reports costs 3.5 path minutes per run on average (the Harness table). Polls also end after the work they watched: summed over the 38 runs, 73 minutes late for driven sessions, 153 for the driver command and 78 for subagents.

So the waiting is not idle time with an unknown cause: a coordinator waits for gates, shell work, agents' model time, tests and CI, for the API when it does not answer, and for the person.

## Records devcycle keeps

One row per record devcycle writes under `.devcycle/`, `~/.claude/devcycle/` or the run record. **Writers and readers** were found by hand, by search over `scripts/`, `hooks/`, `workflows/`, the commands and the playbooks; a reader is named only where the read is in the code or a playbook instructs it. **Rows per cycle** is the median count of that run-record kind over the 38 runs. **Model time** is the tool-input time of every call that names the record, reading and writing alike, median per cycle; **call time** is how long those shell calls ran, which for a gate includes the gate itself (both from `--table records`). "None" model time means the model writes nothing for it; `unknown` means no command times it apart.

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
| dispatch | 8 | `task-intake.mjs`, `task-verdict.mjs` | doctor, perf-layers | inside those scripts | agent result and SubagentStop for time and tokens (transcript no, hook yes); none for the task facts | keep the routing facts, derive the times | #603 |
| verdict | 4 | `task-verdict.mjs`, `task-commit.mjs` | doctor, `task-commit.mjs`, perf-report | inside those scripts | none | keep | #606 |
| commit | 3 | `task-commit.mjs` | doctor | inside that script | `git log` (yes, git) | derive | #603 |
| event | 12 | task scripts, `dispatch-sensor`, `drive-execution`, the model at gates | doctor, journal, plan-stats, perf-report | in the scripts, plus hand appends | none for gate and review outcomes; `depth-breach` follows from agent-depth | keep, derive `depth-breach` | #603 |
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
| state file | the model through the shell, `stamp`, `drive-row`, `move-cycle`, `fast-path` | the guards and sensors, find-state-files, resume-check, the task scripts, the model | 162 (p90 292) / 143; 40.5 calls | none for the stage position | derive: scripts write it from the ledger and run record | #607 |
| ledger | task scripts and the model | resume-check, drive-execution, task scripts, the model | 16 (35) / 16; 7.5 calls | `git log` for commits only (yes, git) | keep | #606 |
| stage log | `stage-log.mjs` | `stage-log.mjs read` on re-entry, `move-cycle` | 0 (2) / 0; in 4 runs | none | keep | #607 |
| plan work files | `plan-assemble`, `plan-resume`, `interface-lock`, the drafters | plan-resume, plan-check, interface-lock, the drafters | 22 (110) / 4 | none | keep | #605 |
| spec claims | `spec-claims.mjs`, the model (`spec-verified.md`) | `spec-claims.mjs` check and approve | 4 (17) / 1 | none | keep | #605 |
| briefs and dispatch records | `task-dispatch`, `task-intake` | the dispatched agents, dispatch-health | 59 (119) / 29 | the dispatch prompt in the subagent transcript (no) | keep | #606 |
| report files | implementer agents | task-intake, evidence-completeness-check, authored-claims-check, reviewers | 109 (188) / 61; 30.5 calls | the agent's hand-back in the parent transcript (no) | derive: a script fills files, evidence lines and counts; the model writes deviations | #606 |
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

**How to read the figures.** A lever is one class of segments, as `scripts/perf-path.mjs` (`LEVERS`) lists them, and `DEFINITIONS` ("What-if") says how its saving is replayed. A cell is the median / p90, over the 38 runs, of the critical-path minutes a run saves when the class keeps 75 %, 50 % or nothing of its duration (the 25 %, 50 % and 100 % columns). "Agent-active saved" keeps the person's time as recorded. "Inferred share" is the part of the class's path time reached over an inferred link: the duration is recorded, the route to it is worked out. Savings of several classes are replayed together, never added. A replay does not model machine load, a cap on parallel agents, or work done differently; the [prediction test](#prediction-test) shows how far off that can be. Owning issues were read by hand from the open issues (`gh issue list --state open`) on 2026-12-27; #811 to #818 were filed that day for the levers that had none.

**Levers that keep every check** (`--table levers`; critical-path minutes saved per cycle):

| Lever | What is shortened | 25 % | 50 % | 100 % | Agent-active saved at 100 % | Inferred share | Matched path hours | Owning issue |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `thinking` | Model thinking | 5.2 / 11.6 | 10.1 / 23.3 | 19.7 / 45.0 | 18.8 | 27.5 % | 17.3 | #502 (subagent roles only) |
| `user-questions` | Waiting for the person to answer | 3.7 / 64.9 | 7.4 / 129.8 | 14.7 / 259.7 | 0.0 | 0.0 % | 34.3 | #722 (triage and spec questions), #494 (planning) |
| `bookkeeping-input` | Writing tool calls for devcycle's state, scripts and dispatches | 3.4 / 5.8 | 6.8 / 11.7 | 13.4 / 23.3 | 13.0 | 24.3 % | 9.5 | #811 |
| `tests-and-builds` | Tests and builds | 3.7 / 11.0 | 7.3 / 20.7 | 12.5 / 37.3 | 12.5 | 37.1 % | 13.3 | #812 |
| `ci` | Waiting for CI | 2.1 / 10.8 | 4.0 / 21.5 | 8.0 / 42.8 | 0.0 | 3.1 % | 9.1 | #576 (devcycle's own CI only) |
| `code-input` | Writing tool calls that read or edit repo code | 1.9 / 3.5 | 3.8 / 7.1 | 7.5 / 14.1 | 7.4 | 26.2 % | 5.6 | #814 |
| `first-byte` | Model time to first byte | 1.7 / 3.5 | 3.4 / 7.0 | 6.8 / 14.0 | 6.2 | 29.5 % | 5.0 | #811 |
| `between-sessions` | Waiting between one session and the next | 0.9 / 38.0 | 1.9 / 76.1 | 3.8 / 152.2 | 0.0 | 100.0 % | 41.1 | #813 |
| `hooks` | Hooks | 0.4 / 0.8 | 0.9 / 1.6 | 1.7 / 3.1 | 1.6 | 22.8 % | 1.2 | #815 |
| `devcycle-scripts` | devcycle's own scripts | 0.3 / 1.6 | 0.6 / 2.5 | 1.2 / 5.0 | 1.1 | 15.4 % | 3.3 | #816 |
| `late-notices` | Notices that arrive after the work they report | 0.1 / 3.4 | 0.2 / 6.9 | 0.5 / 13.7 | 0.4 | 99.8 % | 2.2 | #817 |
| `start-up` | Agent, command and session start-up | 0.1 / 0.2 | 0.1 / 0.3 | 0.3 / 0.7 | 0.3 | 14.5 % | 0.2 | #818 |
| `driver-hand-over` | The driver handing over between sessions | 0.0 / 0.1 | 0.1 / 0.3 | 0.1 / 0.6 | 0.1 | 49.2 % | 0.2 | #606 |

**Levers that drop a check.** What the check caught is counted over the same 38 runs (`--table caught`):

| Lever | What is shortened | 25 % | 50 % | 100 % | Agent-active saved at 100 % | Inferred share | Matched path hours | Owning issue | What the check caught |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `gates` | Gate runs | 10.6 / 20.2 | 19.4 / 39.8 | 35.4 / 76.4 | 35.4 | 70.8 % | 30.7 | #661 | 4 commits rejected by the whole gate (one in each of 4 runs). The command also counts 13 failed gate calls that later passed, in 12 runs; read by hand, none is a check finding a defect (4 stopped at the background time limit, 3 stopped or killed otherwise, 5 where another command in the same shell call failed, 1 refusal by `capture-evidence` itself). Those two counts miss red results that were fixed where the call itself did not fail, such as a capture whose command went red. By the rerun rules 33 reruns followed a red result that was fixed; of the 20 reruns read by hand, 3 did (a test or assertion, or a before that failed for the wrong reason), and the rules, which also named 3 of the 20, had 1 of them right |
| `review-agents` | Review agents | 7.2 / 22.2 | 14.2 / 40.1 | 27.0 / 69.0 | 27.0 | 35.0 % | 26.5 | #680, #691 (record what review catches before cutting it) | task review: 18 rejections in 13 runs (11 of them a plan defect), over 168 verdict rounds; spec review: 32 fails in 39 reviews; branch review: `unknown`, the run record holds no findings (#691) |
| `repeated-gates` | Gate runs of a task after its first | 8.0 / 16.4 | 14.4 / 32.2 | 26.3 / 53.8 | 26.3 | 72.6 % | 22.7 | #661, #660 | the same records; how many of them a first run would have caught is `unknown` |

**Top three.** Among the levers that keep every check, by median at 100 %: `thinking` (19.7 minutes), `user-questions` (14.7) and `bookkeeping-input` (13.4), with `tests-and-builds` (12.5) close behind. Over all levers: `gates` (35.4), `review-agents` (27.0) and `repeated-gates` (26.3), each of which drops a check, and the last is a part of the first. A median ranks `between-sessions` low (3.8), but it matches more path hours than any other lever, and its p90 is 152.2 minutes.

**Waits between sessions** (`--table between`):

| Path time between sessions, by the stage it falls in | Runs | Hours | Share of it |
| --- | --- | --- | --- |
| branch-review | 13 | 20.3 | 49.3 % |
| on-device | 5 | 11.1 | 27.0 % |
| execution | 23 | 7.1 | 17.3 % |
| finish | 6 | 1.5 | 3.7 % |
| outside every stage | 14 | 1.0 | 2.5 % |
| planning | 3 | 0.0 | 0.1 % |

The execution driver starts the next session by itself only while a cycle is in execution: at a wave handoff or a mid-wave depth valve, after a crash or a dead dispatch, and after waiting out a transient failure's backoff, a usage limit's reset or a silent session (`scripts/drive-execution.mjs`, `judge`). Past execution, the next session starts when the person comes back. None of the sample's 41.1 hours lies between two sessions the driver started (`--table between`). A driver's own waits can still be booked in the person's lane: full-2b's 180.0 minutes between sessions are six 30-minute backoffs with no person present ([Profiling runs](#profiling-runs)).

**Against the target** (`--table halving`). Each row is one joint replay that shortens only what lies inside a stage window and takes the saving from the run's stage wall-clock; 116 minutes is the target and 119.2 half of this sample's median.

| Replayed together | Share | Stage minutes saved (median / p90) | Stage minutes left (median / p90) | Runs at least halved | Agent-active minutes left (median / p90) |
| --- | --- | --- | --- | --- | --- |
| the three largest that keep every check (`thinking`, `user-questions`, `bookkeeping-input`) | 25 % | 10.7 / 64.9 | 231.9 / 552.3 | 0 | 145.9 / 457.0 |
| the three largest that keep every check (`thinking`, `user-questions`, `bookkeeping-input`) | 50 % | 21.3 / 129.6 | 225.4 / 539.5 | 0 | 138.8 / 443.2 |
| the three largest that keep every check (`thinking`, `user-questions`, `bookkeeping-input`) | 100 % | 41.8 / 258.9 | 185.2 / 515.3 | 3 | 124.6 / 419.2 |
| all 13 that keep every check | 25 % | 28.0 / 99.7 | 210.6 / 522.0 | 0 | 139.1 / 442.3 |
| all 13 that keep every check | 50 % | 54.8 / 199.5 | 183.1 / 493.3 | 0 | 123.4 / 410.6 |
| all 13 that keep every check | 100 % | 107.6 / 398.0 | 110.2 / 358.1 | 21 | 95.7 / 347.5 |
| all 13 without `between-sessions` | 100 % | 90.2 / 293.1 | 137.2 / 468.0 | 13 | 95.7 / 347.5 |
| all 13 without `between-sessions`, and `gates` | 100 % | 133.2 / 321.1 | 91.7 / 384.1 | 24 | 54.2 / 305.4 |
| all 13 without `between-sessions`, and `repeated-gates` | 100 % | 119.6 / 320.8 | 101.0 / 397.3 | 21 | 70.8 / 318.0 |
| all 13 without `between-sessions`, and `review-agents` | 100 % | 100.6 / 324.6 | 127.4 / 459.8 | 14 | 86.7 / 295.2 |
| all 13 and `gates` | 100 % | 157.8 / 460.1 | 70.1 / 296.8 | 33 | 54.2 / 305.4 |
| all 13 and `repeated-gates` | 100 % | 141.1 / 445.9 | 82.1 / 309.4 | 31 | 70.8 / 318.0 |
| all 13 and `review-agents` | 100 % | 117.9 / 430.9 | 96.9 / 306.5 | 23 | 86.7 / 295.2 |
| all 13, `gates` and `review-agents` | 25 % | 43.5 / 126.4 | 195.0 / 496.2 | 0 | 125.3 / 409.0 |
| all 13, `gates` and `review-agents` | 50 % | 85.1 / 242.2 | 156.4 / 446.9 | 0 | 99.3 / 352.5 |
| all 13, `gates` and `review-agents` | 100 % | 165.9 / 470.8 | 56.6 / 254.2 | 35 | 46.8 / 260.1 |

- With every check kept, the 13 classes hold all the time the replay can take, and it reaches the target only if nearly all of that time goes: all 13 removed entirely leave 110.2 minutes, 95.7 of agent-active time, and 21 of 38 runs at least halved; at 50 % they leave 183.1 and no run is halved. Not all 13 are needed. The same command replays every 12 of them:

| Left out of the 13 that keep every check | Stage minutes left at 100 % (median / p90) |
| --- | --- |
| `thinking` | 128.7 / 406.7 |
| `user-questions` | 127.8 / 483.2 |
| `bookkeeping-input` | 123.6 / 378.6 |
| `tests-and-builds` | 114.0 / 364.9 |
| `ci` | 113.8 / 358.9 |
| `code-input` | 116.7 / 378.4 |
| `first-byte` | 116.9 / 368.4 |
| `between-sessions` | 137.2 / 468.0 |
| `hooks` | 111.5 / 360.1 |
| `devcycle-scripts` | 112.2 / 361.2 |
| `late-notices` | 112.3 / 358.2 |
| `start-up` | 110.4 / 359.0 |
| `driver-hand-over` | 110.3 / 358.2 |

  So any one of `tests-and-builds`, `ci`, `hooks`, `devcycle-scripts`, `late-notices`, `start-up` or `driver-hand-over` can be left as recorded and the median stays under 116. With `thinking`, `user-questions`, `bookkeeping-input`, `code-input`, `first-byte` or `between-sessions` left in, it does not; `code-input` and `first-byte` miss by under a minute, and would pass against 119.2. Removing all or nearly all of a class is not realistic for most of them (assumption), so the levers that keep every check do not by themselves show a way to half.
- With every check kept, the waits between sessions have to be shortened: without them the other 12 leave 137.2 minutes even when removed entirely. With a check dropped that no longer holds: without them, the other 12 and `gates` leave 91.7 and with `repeated-gates` 101.0, while with `review-agents` they leave 127.4, over the target.
- With one check-dropping lever added at 100 %, the median run is well under the target: 70.1 minutes with `gates`, 82.1 with `repeated-gates`, which keeps each task's first gate run, and 96.9 with `review-agents`. No replayed set reaches it at 25 or 50 %. What each check caught is in the table above.

The same sets on the critical path's length, the second view, against half of its median (132.7):

| Replayed together, at 100 % | Path minutes saved | Path minutes left | Runs at least halved |
| --- | --- | --- | --- |
| the three largest that keep every check (`thinking`, `user-questions`, `bookkeeping-input`) | 58.2 / 334.6 | 208.7 / 562.1 | 4 |
| all 13 that keep every check | 120.7 / 439.6 | 114.1 / 359.5 | 25 |
| all 13 without `between-sessions` | 107.7 / 383.8 | 142.6 / 471.1 | 16 |
| all 13 without `between-sessions`, and `gates` | 147.1 / 420.5 | 92.6 / 387.2 | 27 |
| all 13 without `between-sessions`, and `repeated-gates` | 137.6 / 415.0 | 105.6 / 400.4 | 24 |
| all 13 without `between-sessions`, and `review-agents` | 116.1 / 407.9 | 131.7 / 464.9 | 18 |
| all 13 and `gates` | 186.1 / 486.1 | 74.3 / 300.4 | 36 |
| all 13 and `repeated-gates` | 166.6 / 477.6 | 87.1 / 313.0 | 35 |
| all 13 and `review-agents` | 129.7 / 466.1 | 106.2 / 307.2 | 26 |
| all 13, `gates` and `review-agents` | 195.4 / 512.6 | 63.3 / 257.8 | 36 |

**What no lever covers** (`--table unmatched`). No lever that keeps every check matches 38.6 % of all path time: other shell 15.1 %, gate runs 13.3 % (only the check-dropping levers match them), polls 3.6 %, API retries 3.0 % and usage limits 0.7 %, among smaller rows. 20.0 % is matched by no lever at all. Changes this replay cannot express, such as work run side by side or done differently, are not ranked.

**Issues filed for the levers that had no fitting open one**, on 2026-12-27:

- #811 `perf(cycle): run several bookkeeping steps in one script call, so the model makes fewer requests and writes less` (`bookkeeping-input`, `first-byte`). Nearest: #374, an input for an audit of turn counts, and #606, a restructure that does not aim at speed.
- #812 `perf(waves): run tests outside the gate only as widely as the task needs` (`tests-and-builds`). Nearest: #538, a note on one kind of plan command.
- #813 `perf(drive): start the next session without the person outside the execution stage too` (`between-sessions`). Nearest: #494, planning only, and #607, a restructure that does not aim at speed.
- #814 `perf(waves): cut what the model writes into calls that read or edit repo code` (`code-input`).
- #815 `perf(hooks): cut the time hooks add to a cycle` (`hooks`).
- #816 `perf: shorten the devcycle script calls a cycle waits on` (`devcycle-scripts`).
- #817 `perf(waves): shorten the gap between background work ending and the waiting session seeing it` (`late-notices`).
- #818 `perf(drive): cut session and agent start-up time` (`start-up`).

## Profiling runs

**What ran.** `scripts/cycle-bench.mjs` took one ticket through a whole cycle in a scratch clone, on the full pipeline, the routine path or without devcycle, with the installed release. All runs started from commit `95b4bd8b`, one at a time, from the user's own session. Every session was traced to a collector on this machine (`scripts/perf-collect.mjs`), which keeps an allow-list of attributes and drops account identity and content before anything is written. The tickets are #684 (routine size) and #763 (ten small defects, a full cycle).

**Versions, model, effort** (P, `--table runs` and `--table models`): Claude Code 2.1.358 and devcycle 0.41.9 in every run. The runner's own sessions ran on Opus 5.6, the unattended driver's sessions on Sonnet 5.6, subagents on both. Every request was at effort high, except 14 at xhigh in full-2b. No person was present: the runner gave one standing answer at every gate, so a wait for a person on these paths is the runner's answer delay, a usage limit or a gap between sessions, never a user.

**Per run** (P, `--table runs`):

| Run | Ticket | Path asked | Outcome | Elapsed | Agent-active | Dollars | Load | Changed lines / files |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| routine-1 | ticket-684 | routine | done | 25.8 | 23.3 | 3.35 | 7.4 / 41.0 | 145 / 4 |
| full-1 | ticket-763 | full | done | 173.6 | 125.5 | 30.97 | 2.9 / 3.2 | 454 / 33 |
| plain-684 | ticket-684 | plain | done | 7.7 | 7.8 | 1.27 | 1.7 / 5.9 | 144 / 4 |
| plain-763 | ticket-763 | plain | done | 22.2 | 22.3 | 3.95 | 4.0 / 5.2 | 536 / 47 |
| routine-2 | ticket-684 | routine | done | 13.5 | 11.3 | 3.91 | 2.2 / 5.6 | 164 / 6 |
| full-2 | ticket-763 | full | error | 28.1 | 25.9 | 6.70 | 2.4 / 2.6 | 0 / 0 |
| full-2b | ticket-763 | full | error | 343.4 | 159.3 | 17.54 | 2.9 / 4.7 | 372 / 33 |
| routine-3 | ticket-684 | routine | wrong-path | 18.8 | 16.9 | 5.28 | 2.0 / 2.6 | 240 / 4 |
| full-3 | ticket-763 | full | done | 111.9 | 109.6 | 31.91 | 2.6 / 3.3 | 398 / 32 |
| full-2c | ticket-763 | full | done | 91.9 | 89.8 | 26.34 | 2.4 / 1.8 | 386 / 32 |
| routine-3b | ticket-684 | routine | wrong-path | 23.6 | 21.6 | 5.78 | 1.7 / 5.7 | 189 / 5 |
| routine-3c | ticket-684 | routine | done | 16.9 | 14.2 | 2.89 | 3.1 / 6.6 | 138 / 3 |

`routine-3b` was run on 2026-12-27 to replace `routine-3`, and `routine-3c` later that day to replace `routine-3b`. The machine was busy during `routine-3c`: its five-minute load average was 22.8 at the end (its `outcome.json`; the table gives the one-minute figure), so its times may read high; by how much was not measured. The two runs without devcycle show more agent-active than elapsed time: they have no run record, so they are read as one stage from the first to the last timestamp of the transcript, which counts a few seconds of records that the path does not.

The runs that did not finish on their path count toward dollars only, never toward a median or a spread:

- **routine-3 and its replacement routine-3b**: triage placed the ticket at brainstorm and did not offer the routine path (run records), so each went through planning and execution and was ended when execution handed over to branch review. Two of five attempts on one ticket went this way. A finding about how triage varies, not repeats of the routine path.
- **full-2**: auto mode could not check one Bash call, which Claude Code reports as an error on a finished turn, and the runner ended the run. Fixed in `447df305`; full-2b replaced it.
- **full-2b**: the API was unreachable (`ENOTFOUND`) during execution. The runner's session that was waiting on the unattended driver failed on it. The driver kept retrying and got through; its path holds 180.0 minutes between sessions and 9.0 minutes of API retries (`--table pass-waits`). The runner then ended the run on its own session's error. It resumes such a session since `dcd48cda`; full-2c replaced full-2b.

**Spread over repeats** (P, `--table spread`):

| Path and ticket | Finished runs | Elapsed, minutes | Agent-active, minutes | Dollars |
| --- | --- | --- | --- | --- |
| routine, #684 | 3 | 13.5 to 25.8, median 16.9 | 11.3 to 23.3, median 14.2 | 2.89 to 3.91, median 3.35 |
| full, #763 | 3 | 91.9 to 173.6, median 111.9 | 89.8 to 125.5, median 109.6 | 26.34 to 31.91, median 30.97 |
| plain, #684 | 1 | 7.7 | 7.8 | 1.27 |
| plain, #763 | 1 | 22.2 | 22.3 | 3.95 |

So both the routine and the full path have the three finished repeats the design asked for, the routine path after two attempts that took the wrong path; three is not enough for a distribution. The routine medians of elapsed and agent-active time are `routine-3c`'s own figures, taken under the high load noted above.

On both the routine and the full path, one run owes much of its extra length to delays the others did not have (P, `--table delays`):

- **routine-1.** Its task reviewer ran a shell command holding `cat > /dev/null` with nothing to read. The `cat` waited on standard input until the shell tool's 10-minute limit moved the command to the background; the reviewer's own process listing then shows it idle, with no CPU time (read by hand). That wait is 10.0 of the 12.3 minutes between routine-1 and routine-2. routine-1 also ran while other work took the load from 7.4 to 41.0; whether load explains any of the other 2.3 minutes was not measured.
- **full-1.** It holds a 46.7-minute wait for a usage limit, without which it replays at 126.8 minutes. The timeline reads that wait as a typed prompt, because the runner sent one once the limit reset. Its path also holds 8.5 minutes in a `SubagentStart` hook, which belongs to another plugin on this machine and which Claude Code records as cancelled (read by hand).

Per stage, the three finished full runs differ most in execution and branch review (`--table stage-spread`; agent-active minutes): brainstorm 5.1 to 7.2, planning 8.1 to 11.8, execution 39.4 to 76.0, branch review 22.3 to 48.3. Scoping and diagnosis, which not every run records, hold at most 5.9 and 2.1. The three routine runs spend theirs in the fast path: 23.0, 11.0 and 13.8.

**Cost** (P, `--table cost`). $139.94 of the $170 cap was spent: $139.89 on the twelve runs and $0.05 on the overhead check. No run was dropped at the cap. full-2b has a cost record for 14 of its 15 sessions, so its $17.54 is what the legs and the driver reported. The runs before `routine-3b` were made with an earlier runner: it added a resumed session's running total once per leg, so it counted high (routine-1's legs add to $4.17 where the session cost $3.35), and its watch did not count the session running beside the driver, so it could also count low. `d696b384` fixed both before `routine-3b`; a leg that goes on after its driver is still held only by the cap it started with (`docs/known-issues.md`).

**What the runs without devcycle did not have.** No independent review: each was one session with no subagent, with no spec, plan or reviewer. Whether they meet the design's definition of finished (the ticket's acceptance criteria and every gate in `CONTRIBUTING.md` § Before opening a PR, committed) is only partly known. By hand, each run's diff was applied to `95b4bd8b` without `docs/superpowers/`, and `validate.mjs`, `duplication-check.mjs` and the unit suite passed for both runs without devcycle and for routine-1, routine-2, full-1, full-3 and full-2c. routine-3c's diff was not applied or checked this way. `redaction-check.mjs`, `temp-dir-check.mjs`, `ablate.mjs --promises`, `claude plugin validate`, `claude plugin test` and `gitleaks` were not run on any of them, the acceptance criteria were not checked one by one, and no one judged the changes. The runner itself checks only that a commit was made. routine-1's and full-1's results are kept as the local branches `bench/684-doctor-subagent-stage` and `bench/763-ten-small-defects`. So the difference in time and dollars is not the price of the same result.

**Tracing overhead.** `node scripts/cycle-bench.mjs overhead` ran 5 pairs of sessions with tracing off and on, 10 tool calls each: a median **-23.9 ms per tool call** and -21.7 ms per request, pairs from -137.7 to +288.1 ms (`node scripts/perf-baseline.mjs overhead --pass .devcycle/cycle-bench/passes/overhead-1`, and `--table cost`). The noise between pairs exceeds the effect. Times a cycle's tool calls (`--table models`), the median reads as -19 to -22 seconds on a finished full run (793 to 900 calls) and -1.2 to -1.5 seconds on a finished routine run (50 to 64 calls): no measurable time added. It does not show that tracing adds none: at the worst pair's figure, 900 calls would add 4.3 minutes.

**Traces against transcripts** (P, `--table traces`). A request span is joined to the transcript's request by response id or request id, and a permission wait to its tool call by id (`DEFINITIONS`, "Trace comparison"). A request is not compared when the transcript does not set its first byte apart or no span carries its id; which of the two, request by request, was not checked.

| Run | Requests in the transcripts | Requests compared | Median first byte, trace less transcript, ms | Permission wait, summed s | Permission wait on the path, s | Hook time in the trace, s | Hook time in the transcripts, s | Sessions traced | Driver traced | Span write error |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| routine-1 | 35 | 34 | -475 | 121 | 50 | 27 | 13 | true | no driver | none |
| full-1 | 593 | 575 | -204 | 930 | 147 | 1926 | 690 | true | true | none |
| plain-684 | 11 | 10 | -204 | 34 | 12 | 5 | 1 | true | no driver | none |
| plain-763 | 25 | 24 | -470 | 195 | 42 | 16 | 4 | true | no driver | none |
| routine-2 | 41 | 40 | -492 | 155 | 38 | 29 | 12 | true | no driver | none |
| full-2 | 46 | 45 | -489 | 256 | 78 | 32 | 6 | true | no driver | none |
| full-2b | 430 | 427 | -206 | 691 | 86 | 288 | 141 | true | true | none |
| routine-3 | 84 | 83 | -223 | 137 | 48 | 43 | 12 | true | no driver | none |
| full-3 | 552 | 536 | -176.5 | 1193 | 215 | 300 | 84 | true | true | none |
| full-2c | 501 | 490 | -235.5 | 1016 | 151 | 255 | 87 | true | true | none |
| routine-3b | 81 | 79 | -287 | 172 | 51 | 49 | 16 | true | no driver | none |
| routine-3c | 31 | 29 | -304 | 120 | 39 | 19 | 8 | true | no driver | none |

- The transcript's time to first byte reads 0.2 to 0.5 seconds per request longer than the trace's. Which is right was not established; if the trace is, the `first byte` figures above are upper figures.
- The traces hold 2 to 5 times the hook time the transcripts record.
- Permission wait is in the traces only: 930 to 1,193 summed seconds on a finished full run, 147 to 215 of them on the path, with no person there. That it is mostly auto mode checking each action is an assumption. No lever covers it.
- The unattended driver's sessions were traced in all four runs that had a driver, and no run reports a span write error. The session started each driver itself, not the runner.

### Prediction test

`.devcycle/cycle-bench/predictions.json` was written on 2026-12-26 at 22:06 UTC, after routine-1 and full-1 and before either run without devcycle. It replays each with the `devcycle` change at 100 %: everything is removed except reading and editing repo files, tests and builds, and the run's last gate. What is left is what the replay says the ticket takes without devcycle. Measured saving is the devcycle run's elapsed time less the plain run's (P, `--table prediction`; minutes).

| Run | Elapsed | Predicted saving | Predicted without devcycle | Measured without devcycle | Measured saving | Saving over-predicted by |
| --- | --- | --- | --- | --- | --- | --- |
| routine-1 | 25.8 | 24.2 | 1.6 | 7.7 | 18.1 | 6.1 (34 % of measured) |
| full-1 | 173.6 | 158.0 | 15.6 | 22.2 | 151.4 | 6.6 (4 % of measured) |

- **The replay made in advance over-predicted both savings by about 6 minutes.** It left the routine ticket 1.6 minutes where the plain run took 7.7, and the full ticket 15.6 where it took 22.2.

That change has since been corrected: it dropped shell commands that read or edit repo files, which the plain runs also needed. The figures below use the corrected change and **were computed after the measured times were known**, so they describe the correction and test nothing.

| Run | Elapsed | Predicted saving | Predicted without devcycle | Measured without devcycle | Measured saving | Saving over-predicted by |
| --- | --- | --- | --- | --- | --- | --- |
| routine-1 | 25.8 | 12.9 | 12.9 | 7.7 | 18.1 | -5.2 (-29 % of measured) |
| full-1 | 173.6 | 154.2 | 19.3 | 22.2 | 151.3 | 2.9 (2 % of measured) |
| routine-2 | 13.5 | 5.4 | 8.1 | 7.7 | 5.8 | -0.4 (-7 % of measured) |
| full-3 | 111.9 | 73.3 | 38.6 | 22.2 | 89.7 | -16.3 (-18 % of measured) |
| full-2c | 91.9 | 67.2 | 24.8 | 22.2 | 69.7 | -2.6 (-4 % of measured) |
| routine-3c | 16.9 | 9.4 | 7.5 | 7.7 | 9.3 | 0.2 (2 % of measured) |

| Run | Longest single path piece | Its minutes | Elapsed without it | Predicted saving without it | Measured saving without it | Saving over-predicted by (negative: under) |
| --- | --- | --- | --- | --- | --- | --- |
| routine-1 | tools, other shell | 10.0 | 15.8 | 12.9 | 8.1 | 59 % |
| full-1 | person, prompt | 46.7 | 126.8 | 107.5 | 104.6 | 3 % |

- The corrected change leaves routine-1 12.9 minutes against 7.7 measured, because it now keeps the 10-minute command that hung, and full-1 19.3 against 22.2. With the two runs' delays taken out, it over-predicts their savings by 59 % (routine-1) and 3 % (full-1).
- On the other finished runs it predicts the savings of routine-2, full-3 and full-2c 4 to 18 % too small, with the largest miss 16.3 minutes, on full-3, and the saving of routine-3c 2 % too large. routine-3c's elapsed time, and so its measured saving, was taken under the high load noted above.
- So read a saving in [Levers](#levers) as an estimate that can be several minutes off in either direction, not as a measurement or a bound. A few minutes are little against a full run and large against a routine one.

## Built-in profiling

The rule was fixed before any measurement: **profiling is built into devcycle only if it adds no time to a cycle.** That allows doctor to read finished transcripts when a person runs it, and keeps tracing a manual switch; it allows no new hook, record or tracing switched on by default.

**Time to read one finished run** (`timeline --run`, three times each, timed by hand at a 1-minute load of 7.4 on 10 cores):

| Run | Seconds |
| --- | --- |
| routine-2 | 0.14, 0.13, 0.13 |
| full-3 | 0.52, 0.48, 0.49 |
| the longest run of the sample (`c98250e2`) | 0.85, 0.88, 0.86 |

It runs when a person asks, outside any cycle, so it adds no time to a cycle.

**Time tracing adds to a cycle:** not measurable, a median -23.9 ms per tool call with pairs from -137.7 to +288.1 ms ([Profiling runs](#profiling-runs)).

**Decision:**

- **Yes** to reading finished transcripts: the critical path and the what-if figures are built into doctor, in #628.
- **No** to tracing switched on by default, and no new hook or record. The measurement does not show that tracing adds no time, so it stays a manual switch, for a figure only traces hold (permission wait, full hook time).

To revisit when a measurement on a quiet machine, with enough pairs to bound the effect, shows that tracing adds no time.
