# Context-depth bands: 15% over budget, 20% hard stop (#487)

- Branch: `perf/depth-bands-487`
- Audited content sha: `1b37402` (cut from `dev`)
- Engine: single
- Depth: single (set)

## Terms

| Term | Meaning |
|---|---|
| depth (D) | input + cache write + cache read tokens of one request. `.15` means 15% of the model window; on a 1M window, 150k |
| over budget / hard stop | today's soft band (`.15`) and hard band (`.20`) |
| coordinator / subagent | the main session thread / an agent it dispatches |
| run (cycle) | one devcycle run record |
| SEEN | calibration data: runs started 2026-10-21 to 11-25, plus any run on a plugin version below 0.35.0 (109 runs) |
| CONFIRMATORY (CONF) | the deciding data, not analysed before the rules were frozen: runs started from 2026-11-26 on 0.35.0 or later, before the cut 2026-12-02T19:30Z (20 runs, 2 repositories) |
| pre-registration | rules, candidates and decision rule frozen before any outcome was computed |
| K | cost of one session reset in dollars: the new session's requests before its first productive one, plus the old session's requests after its last productive one. "Net" removes bookkeeping that would happen anyway |
| R | depth at the new session's first productive request |
| H | the highest allowed ceiling: compaction point (about 367k) minus the 95th percentile of depth growth up to the next point where the thread can stop cleanly, as a fraction of the window, rounded down |
| MH | Mantel-Haenszel risk difference: the difference in failure rate between deep and shallow work, compared within groups of similar task size and model |
| I_h / I_a | interruptions that need a person / automatic driver restarts |
| KM | Kaplan-Meier estimate, used because many threads are cut off before their natural end |

"Post-fix" marks figures from a rerun that fixed five code defects found by a second reader **after the deciding data had been seen**. Post-fix figures are primary wherever they restate a number.

## Answer

**Keep 15/20 for the coordinator and for subagents. A better setting is "not demonstrated". This does not show that 15/20 is right.** Both pairs come out INSUFFICIENT under the frozen rule. No candidate's verdict changed after the fixes.

### Unmet conditions

| Pair | Condition (frozen rule) | Needed | Observed on CONF (post-fix) |
|---|---|---|---|
| coordinator | quality sample | 50 per arm from 8 runs | shallow reference arm: 9 plan-gate units from 4 runs (deep arm at .30: 42 from 14) |
| coordinator | saving keeps its sign when every assumption is set to its least favourable end | saving above 0 | 0.00% (C1a-c); the exploratory turn rule -0.90% |
| coordinator | ceiling allows a raise | H above .20 | H = .10 |
| subagent | cost sample | 10 threads that differ, 10 sessions in the newly allowed range | 0 and 0 |
| subagent | cost or interruption gain | 5% saving, or 25% fewer I_h | saving 0.00% |
| subagent | quality sample | 50 deep passes from 8 runs | 1 pass from 1 run |
| subagent | ceiling allows a raise | H above .20 | H = .16 |
| both turn rules (T1, T2) | usable ceiling | H above .15 for the coordinator | degenerate at H = .10 |

### What would settle it

| Gap | Data or run that closes it |
|---|---|
| Coordinator quality | at least 50 plan-gate runs per arm from 8 or more runs; plan-gate failure is itself a weak proxy |
| Subagent cost and quality | depth-blocked passes in a deciding window (CONF has 0) and at least 50 implementer passes above .15 |
| Why a session ended | a logged record of which counter or band ended it. Without it the "a 30-call or 15-file counter would have fired anyway" reading removes the whole coordinator saving |
| Ceiling | shorter growth between a crossing and the next clean stopping point. More samples alone do not lift H above .20 |
| Causal quality and behaviour at higher bands | the paid replay benchmark of pre-registration section 6, **not run**: a frozen plan with large per-task file lists, current bands against one raised pair, same models and prices, blind review. Rough estimate (judgment): about $180 (range $150-300, more with Opus) for 20 driven cycles for cost and interruptions; $200-450 more for a 50-deep-passes-per-arm quality test; harness work excluded. Run-to-run cost spread of about 2x means 5 repeats resolve only large effects |

By the user's approval of the pre-registration, a case where cost favours a higher band but quality is insufficient keeps 15/20 and triggers no paid run.

## Method in brief

| Item | Value |
|---|---|
| Inventory SEEN / CONF | 109 / 20 run records; 5 / 2 repositories; main transcripts joined 1136 / 215; subagent transcripts 3175 / 501 |
| CONF versions | 0.35.0: 4 runs, 0.35.1: 8, 0.37.0: 8 |
| Repositories named here | devcycle, repo-A, repo-B (others only counted) |
| Subagent budget setting | `warn` on every run in both sets |
| Prices | `scripts/pricing.mjs` at `1b37402`, one table for all rows |
| Intervals | 90% cluster bootstrap by run, 10,000 resamples, seed 487 unless said otherwise |
| Main estimate | counterfactual replay: the same recorded work re-priced under each candidate. Replaying today's bands reproduces actual cost with 0.0000% error, post-fix too. This checks pricing only, not the splice arithmetic |
| Decision rule | pass needs (saving of at least 5% with I_h not higher, or I_h down 25% with cost not higher), the sign kept under the least favourable assumptions, quality non-inferiority (95% upper bound below +10 points), sample minimums, and a ceiling no higher than H |
| Not blind | an earlier local audit of 2026-11-24 (finding 8, plugin 0.32.0-0.33.0, 174 driven sessions) had already answered the same seven questions and recommended keeping 15/20. Its figures were treated as priors and cannot decide; its scripts were not found, so they are not re-runnable |

Another machine's data (issue comment of 2026-12-02; plugin 0.37.0, `warn`: 19 implementer passes, 14 above 150k, 5 blocked at 206, 185, 176, 171 and 172k, followed by a local 30/40 patch) is a separate **unverified** group. No export exists and it decides nothing.

## The seven measurements of #487

### M1: what a reset costs (measured)

| Figure (post-fix, old -> new) | SEEN | CONF |
|---|---|---|
| complete resets | 622 -> 653 | 100 -> 131 |
| successor sessions that never become productive | 253 -> 232 | 59 -> 38 |
| K net, median [90% interval] | $0.828 -> $0.860 [.78, .92] | $0.634 -> $0.702 [.64, .81] |
| K gross, median | $0.834 -> $0.861 | $0.641 -> $0.712 |
| R, median tokens | 90,429 -> 90,700 | 93,431 -> 95,407 |
| share of K: successor requests after the first / old session close-out / cold-start write | 52.7/33.9/12.7% -> 52.3/34.8/12.3% | 49.3/36.6/13.5% -> 53.2/34.6/11.7% |
| planning resets: n, K net | 92, $1.92 -> 115, $2.08 | 12, $1.45 -> 36, $1.98 |
| execution resets: n, K net | 394, $0.68 -> 402, $0.69 | 65, $0.58 -> 72, $0.61 |
| other resets: n, K net | 115, $0.78 (unchanged) | 21, $0.72 (unchanged) |
| subagent analogue: complete cases, K net | 19, $0.404 (unchanged) | 8, $0.445 (unchanged) |

Pre-fix descriptive figures, not restated after the fix (CONF): 12 requests before the first productive one (median); 66 s from session start to it; 61% of new sessions never regain the old session's end depth; for those that do, 23 requests and $0.705. K needs both sessions to be productive and is an upper estimate of what avoiding a reset saves, most so for planning and stage changes. The subagent figures rest on very few cases and decide nothing; no CONF blocked pass was depth-blocked.

### M2: cost per request against depth (partly measured; not rerun after the fixes, since it does not use the changed field)

Change in cost per request against the 50-100k bin within the same thread, US cents, CONF, 90% interval. A bin counts only with 10 sessions or more.

| Split | 100-150k | 150-200k | 200-300k | over 300k |
|---|---|---|---|---|
| coordinator, all | +0.31 [0.19, 0.41] | +0.88 [0.68, 1.09] | +1.69 [1.07, 2.21] | too few |
| subagent, all | +0.44 [0.29, 0.71] | +0.69 [0.37, 1.08] | no data | no data |
| coordinator, driven | -1.00 [-1.21, -0.82] | too few | too few | no data |
| coordinator, non-driven | +0.89 [0.74, 1.04] | +1.24 [1.00, 1.48] | +2.01 [1.39, 2.49] | too few |
| coordinator, planning | +1.23 [0.88, 1.59] | +1.66 [1.30, 2.06] | +2.69 [2.14, 3.13] | too few |
| coordinator, execution | -0.77 [-0.99, -0.57] | too few | weak | too few |
| execution implementer | +0.04 [-0.21, 0.29] | too few | no data | no data |

Coordinator levels in cents (total = cache read + 1h write + output): 50-100k 3.77 = 1.14 + 1.84 + 0.78; 100-150k 4.07 = 1.59 + 1.49 + 0.99; 150-200k 4.65 = 2.34 + 1.03 + 1.27; 200-300k 5.46 = 3.40 + 0.96 + 1.09. Depth in a thread moves with time and work phase, so this is not the causal cost of carrying more context.

### M3: what ends a session (partly measured; causes are inferred from transcripts)

| First matching cause | CONF all ends (215) | CONF needing a person (124) | SEEN all (1,134) | SEEN needing a person (634) |
|---|---|---|---|---|
| hard-stop band | 37 | 37 | 133 | 131 |
| over-budget stop | 13 | 13 | 15 | 14 |
| depth at start | 0 | 0 | 1 | 1 |
| 30-call / 15-file counter mentioned | 0 | 0 | 2 | 2 |
| structural handoff (wave or stage end) | 138 | 59 | 845 | 396 |
| needs user / scope | 16 | 12 | 69 | 63 |
| usage limit / interrupt / stall | 6 | 3 | 37 | 15 |
| unknown | 5 | 0 | 32 | 12 |

No CONF driven session ended for a depth reason. Counters are not logged. Reconstructed from tool calls (inferred), one was crossed in the final segment of 22 of 22 CONF and 30 of 32 SEEN depth-only ends.

### M4: interruptions and wall-clock per cycle (measured for driven, partly for manual)

| Per cycle | CONF (20) | SEEN (109) |
|---|---|---|
| I_h mean / median | 6.2 / 6 | 5.8 / 5 |
| I_a mean / median | 2.6 / 3 | 2.6 / 2 |
| depth as primary cause, I_h mean | 2.5 | 1.34 |
| depth as only cause, I_h mean | 1.1 | 0.28 |
| wall-clock kept, I_h mean seconds (lower bound) | 1,131 | 1,451 |
| wall-clock kept, I_a mean seconds (lower bound) | 378 | 823 |

| CONF stage | I_h | depth primary | depth only |
|---|---|---|---|
| planning | 42 | 33 | 22 |
| execution | 32 | 12 | 0 |
| branch review | 20 | 1 | 0 |
| on-device | 15 | 1 | 0 |
| finish | 13 | 2 | 0 |
| brainstorm, audit | 2 | 1 | 0 |

Forced against recommended (CONF depth interruptions): 37 hard-stop, 13 over-budget. Manual gaps over 30 minutes are excluded from wall sums. The wall figure for depth-only planning boundaries is unreliable (17 of 22 successors never register a productive request, probably the same classifier miss the post-fix corrected in M1). The post-fix report does not restate M3 or M4, and the two were not compared.

### M5: quality at depth (not measurable for implementers above 200k; INSUFFICIENT elsewhere)

| Implementer passes by depth at last edit | SEEN passes / with verdict / rejected | CONF |
|---|---|---|
| below 150k | 701 / 669 / 22 (3.3%) | 107 / 99 / 4 (4.0%) |
| 150-200k | 9 / 4 / 2 | 3 / 1 / 0 |
| 200k and above | 0 | 0 |

Same-brief re-dispatch pairs cannot be used: fresh agents start at nearly the same depth, and only one SEEN pair straddles 150k (a fix round). Deep passes have much larger briefs (median 13 files against 4), nearly all carried the finish-up note, and 5 of 9 SEEN deep passes have no verdict.

Coordinator (plan-gate failure by depth at plan write, post-fix; failure rate deep / reference):

| Set | ceiling | units deep / reference | rates | MH | 95% upper | verdict |
|---|---|---|---|---|---|---|
| CONF | .21 | 22 / 9 | .545 / .556 | .007 | .192 | INSUFFICIENT |
| CONF | .30 to .40 | 42 / 9 | .548 / .556 | -.010 | .156 | INSUFFICIENT |
| SEEN | .16 | 20 / 74 | .550 / .622 | -.080 | .081 | INSUFFICIENT |
| SEEN | .21 | 134 / 74 | .590 / .622 | -.032 | .088 | PASS (calibration only) |
| SEEN | .30 | 265 / 74 | .626 / .622 | .006 | .121 | FAIL |
| SEEN | .35 | 282 / 74 | .617 / .622 | -.004 | .111 | FAIL |
| SEEN | .40 | 285 / 74 | .621 / .622 | .001 | .115 | FAIL |

SEEN does not decide. A gate failure is mostly the normal fix loop and retries deepen the session. Plan-review findings by depth are not measurable (no structured record). Quality at 300-400k: not measurable.

### M6: how many requests are left (described; prediction partly)

| Median requests | SEEN | CONF |
|---|---|---|
| subagent requests per task (implementer + reviewer) | 30 | 35 |
| coordinator per task (complete waves) | 20 | 21 |
| coordinator per wave | 31 | 27 |
| coordinator per run: planning / execution | 73 / 138 | 142 / 170 |

| Remaining after first .15 crossing, KM median (crossings) | SEEN | CONF |
|---|---|---|
| coordinator, all | 23 (344), 90% interval [21, 25] | 47 (82), [24, 47]; heavily cut off, naive median 21 |
| coordinator, execution | 6 (26) | 3 crossings only |
| coordinator, other | 17 (157) | 18 (38) |
| coordinator, planning | not reached | not reached |
| subagent | 5 (324) | 4 (30) |

- Execution forecast refit on SEEN: requests per wave = 21.5 + 5.83 x tasks (r .72). Prior figure: 22.5 + 5.6 (r .79). On SEEN, applied to a point inside a wave, it is much worse than the stage median (error 18 against 6 requests at the crossing). On CONF it cannot be scored (1 point).
- Wrong-decision rate of that forecast is not below the stage median's (nearly no scorable point had more requests left than break-even), so the condition to keep T1 is unmet. The test is weak: 40-63% of points are unknown.
- Which fires first at .15, counter or band (CONF, 252 thread-stage units, inferred): counter first or only 96, band first or only 32, same request 6, neither 118. In driven execution the band never fired first.

### M7: subagent against coordinator (measured; never blended)

| End depth past band | SEEN | CONF |
|---|---|---|
| subagent passes past .15 / .20 / .30 | 354 of 3271 (10.8%) / 34 / 12 | 30 of 507 (5.9%) / 0 / 0 |
| coordinator threads with peak past .15 / .20 / .30 | 344 of 1133 / 151 / 28 | 82 of 215 / 42 / 5 |
| driven coordinator threads past .15 | 23 of 446 | 0 of 81 |
| execution implementers blocked, of which by depth | 38 of 933, 1 | 8 of 139, 0 |

Planning agents are the deepest subagents (39.5% of SEEN and 10.3% of CONF passes past .15). No refusals appear anywhere, as expected under `warn`. Context citation in blocked reports is a text heuristic.

## M8: anchored handoffs (added to scope by the user)

An anchor is a mechanically written list of open obligations, touched files and next action. None is built, so only the possible reach is measured: share of coordinator cost spent on state and search requests (lower), plus re-reads (upper), before a new session becomes productive.

| Post-fix, old -> new | SEEN | CONF |
|---|---|---|
| resumed sessions | 770 -> 791 | 136 -> 157 |
| lower / upper reach | 17.96/19.06% -> 18.64/19.94% | 14.76/15.38% -> 19.12/21.32% |
| 90% interval lower; upper | 17.9-19.4; 19.0-20.9 (new) | 17.2-20.8; 18.8-23.5 (new) |
| K with anchors: incl. carried / requests only | .427/.473 -> .444/.497 | .398/.435 -> .431/.482 |
| verdict | BUILD -> BUILD | BUILD -> BUILD |

**BUILD is mechanical and contingent.** It holds under every reading allowed by the frozen text. It does not survive the analyst's own stricter alternatives, which are outside the frozen readings:

| CONF alternative (post-fix) | lower / upper | verdict if used |
|---|---|---|
| state class narrowed | 15.5 / 17.8% | BUILD |
| requests only, no carried tokens | 16.3 / 18.0% | BUILD |
| strict command segments | 8.9 / 10.7% | BUILD |
| strict, first cold write excluded | 4.6 / 6.5% | PAID TEST FIRST |
| all conservative choices together | 2.6 / 4.4% | NOT DEMONSTRATED |

Before the fix the last two read 4.4/4.8% and 2.1/2.5%, both NOT DEMONSTRATED. Most reach is state handling: before the fix, class S was $47 of the window requests, search and re-reads about $4 together. Post-fix split by stage (lower reach within the stage): execution 23.8%, planning 22.1%, other 14.2%; driven 29.7%, non-driven 17.0%.

Loss proxies (pre-fix, regex based, unvalidated, CONF): 81.7% of anchor strings from the old session reappear before the new one is productive; 4.4% of resets have a repeated question; no repeated completed action. Reappearance does not show that an obligation was kept.

**Proposal:** a follow-up issue to build anchored handoffs and re-measure. Nobody has filed it. Anchors never change the adopted band; rerunning the replay with reduced K gives post-fix savings of 9.7-10.7% for the coordinator candidates and no changed verdict.

## P2: ceilings

| Role | SEEN | CONF recompute | Final |
|---|---|---|---|
| coordinator | .10 (planning decides, growth 95th percentile 259k) | .15 (other, 210k); planning .20, optimistic | **.10** |
| subagent, pass end cut by the note counted as cut off (matches the frozen text; post-fix primary) | .16 (205.5k) | not reached (22% survive) | **.16** |
| subagent, that tie counted as complete (original reading) | .21 (149.8k) | not reached | .21 |
| subagent, forked agents that start above the level dropped (post-hoc, optimistic; either tie reading) | .32 (42.7k) | .33, sample minimum unmet | not binding |

Since H at or below .20 means no raise, no raise is adoptable for either role. Under the earlier .21 one subagent candidate (S2) was allowed, and under .32 the .30 pair too; both stayed INSUFFICIENT. The .21 figure rests on forked agents that inherit parent context (the one nearest the percentile starts at 349k and ends at 499k). The subagent sample on CONF covers 8 runs, below the minimum of 10. Execution implementers alone do not meet the minimum.

## Candidates, including the losers (CONF, post-fix)

Coordinator total under today's bands: $378.93. Subagent total: $259.52. Saving is against C0.

| Id | Soft / hard: coordinator; subagent | Coordinator saving % [90%] | I_h per cycle (C0 6.20) | SEEN saving % | least favourable % | Subagent saving % | Verdict |
|---|---|---|---|---|---|---|---|
| C0 | .15/.20; .15/.20 | baseline | 6.20 | - | - | baseline | keep |
| C1a | .25/.30; unchanged | 12.13 [6.37, 17.40] | 5.30 | 1.89 | 0.00 | - | INSUFFICIENT (cost part TIE) |
| C1b | .30/.35; unchanged | 12.38 [7.23, 17.28] | 5.25 | 2.21 | 0.00 | - | INSUFFICIENT (TIE) |
| C1c | .30/.40; unchanged | 12.38 [7.23, 17.28] | 5.25 | 2.39 | 0.00 | - | INSUFFICIENT (TIE) |
| C2a | .25/.30; same | as C1a | as C1a | as C1a | as C1a | 0.00 | INSUFFICIENT |
| C2b | .30/.35; same | as C1b | as C1b | as C1b | as C1b | 0.00 | INSUFFICIENT |
| C2c | .30/.40; same | as C1c | as C1c | as C1c | as C1c | 0.00 | INSUFFICIENT |
| S1 | unchanged; .30/.35 | - | - | - | - | 0.00 | INSUFFICIENT |
| S2 at .16 | unchanged; one note at H | - | - | - | - | 0.00 | INSUFFICIENT |
| S2 at .21, at .32 | earlier and post-hoc H | - | - | - | - | 0.00 | INSUFFICIENT |
| T1, T1b | forecast-based reset | not computed: degenerate at H = .10; T1 also dropped by the forecast condition | | | | - | not adoptable |
| T2 (c = .5, 1, 2), T2b | reset once accumulated re-read cost reaches c x K | not computed: degenerate at H = .10 | | | | - | not adoptable |
| T2 forced at .30 (**exploratory**) | as T2, c = 1 | 12.92 [7.45, 17.87] | 5.30 | 1.28 | -0.90 | - | decides nothing |
| R400 (reference) | no depth reset; auto-compaction near 367k | 14.17 | not restated | not restated | not restated | 0.00 | not selectable |
| K knob | only if strata choose differently | - | - | - | - | - | not triggered: no passing value |

Reading the coordinator saving:

- It is entirely removed manual depth-only resets, in planning. Post-fix C1a changes planning cost by -27.6%, execution by +0.3%.
- If a counter would have fired at the same boundary anyway, the saving is zero. This one assumption decides the joint test. Without it the pre-fix joint setting was -3.73% (not re-tabulated post-fix).
- Before the fix, savings depended on how never-productive successors were treated (C1a 10.74% base against 6.01% if nothing is dropped). Post-fix both give 12.13%.
- I_h falls about 15%, short of the 25% arm.
- Replay says nothing about quality.
- The second reader claimed the classifier defect would lower C1a from 10.7% to 9.5%. The rerun gives 12.13%. The claim was **not reproduced** and the effects of the two relevant fixes were not separated.

Single-assumption rows (pre-fix, not restated): C1a is 4.55% if only half the re-derivation is avoided, 9.52% with all writes priced at 5 minutes, 13.07% if manual users never follow the band. SEEN savings stay near 2%, same sign.

## Hypotheses

| Id | Claim | Verdict |
|---|---|---|
| H1 | reset cost is mostly re-derivation requests, not the cold-start write | **Supported against the cold write** (11.7% of K on CONF). **"Mostly re-derivation" is not clearly a majority:** successor requests after the first are 53.2% [49.2, 56.6], the interval spans 50%; frozen readings give 52.5-56.4%. Before the fix they straddled 50% (45.4% to 52.3%), tie-like. With close-out added the share is well over 80% |
| H2 | cost per request rises with depth, driven by cache read | **Mixed.** Supported for pooled coordinator, non-driven, planning and pooled subagents. Opposite sign for driven and execution coordinators. Flat for execution implementers up to 150k. The rise in the read part follows from cache-read pricing |
| H3 | depth causes a minority of interruptions | **Supported.** Depth is primary in 50 of 124 CONF (40.3% [32.9, 47.9]), 146 of 634 SEEN (23.0%); depth only: 17.7% and 4.9% |
| H4 | under `warn` the 15% note precedes most depth-blocked implementer passes | **INSUFFICIENT.** CONF has 0 depth blocks. SEEN's 6 depth blocks (all roles) all noted at 15-17% and ended below 20%, but no local implementer pass reached 20%, so there is no contrast. The unverified other-machine blocks above 200k would not fit that pattern on a 1M window (window unverified) |
| H5 | at the first 150k crossing, fewer requests remain than break-even | **Holds overall, margin much smaller than first reported.** The pre-registered break-even is frozen at the crossing depth and ignores later growth: CONF 196.5 requests against a median 47 remaining. A **post-hoc** growth-aware version gives 76 against 47 [24, 47]; SEEN 68 against 23. Execution on SEEN 65 against 6; "other" CONF 66.5 against 18. Planning cannot be read either way (median not reached). Against the published cold-write-only break-evens (14 or 23 requests) it would not hold for the coordinator overall |
| H6 | depth or elapsed requests do not predict the remainder; task count beats the stage median in execution only | **Partly.** Task count in execution not confirmed (worse in-sample; not scorable on CONF). At the first crossing depth plus elapsed gains little (CONF interval includes 0; SEEN now excludes it). At later boundaries it cuts error from 13 to 4 requests on CONF, against H6, possibly only because the comparator is a constant fitted at the crossing |
| H7 | implementer passes ending at 150-300k are rejected at most 10 points more often | **Not testable.** At most 4 deep passes per arm; all are 150-200k. This hypothesis rests on judgment first; the cited papers bear on it only indirectly (one includes a current 1M model but varies compaction thresholds) |
| H8 | main-thread 1h cache rarely misses; subagent 5m misses are rare and cheaper than 1h writes | **Supported** in both sets. CONF: coordinator misses 12 of 8,373 requests, subagent 33 of 10,101; 5m writes are $58.3 [42.3, 74.9] cheaper than 1h. "Rare" had no pre-set number |
| H9 | raised coordinator bands change little in driven execution | **Descriptively consistent.** No CONF driven execution thread reached .15; the depth past the bands sits in planning and manual sessions |
| H10 | a resume loses information (re-reads, repeated work) | **Inconclusive.** Literal re-reads and repeated calls are rare (3.6% of CONF resumes re-read a repo file before becoming productive; planning most, 16.2%). These are lower bounds; dropped obligations are not measurable. One source (CliffCompaction) does report extra re-reads after compaction, so the hypothesis is not without support |
| H11 | a forecast-free break-even rule costs no more than a forecast rule | **Not testable.** Both rules are degenerate at H = .10, and the forecast could not be scored on the deciding data. The forecast-free rule has **no rent-or-buy guarantee**: its threshold (c = 1) is justified only under renewal assumptions that were not established |

## Price check

`scripts/pricing.mjs` against the official pricing page, 2026-12-02, US dollars per million tokens:

| Model | input | 5m write | 1h write | cache read | output | pricing.mjs |
|---|---|---|---|---|---|---|
| Opus 5.5 | 4 | 5 | 8 | 0.20 | 20 | matches |
| Sonnet 5.5 | 2 | 2.50 | 4 | 0.10 | 10 | matches |
| Haiku 5.5, prompt up to 100k | 0.10 | 0.125 | 0.20 | 0.01 | 0.50 | matches |
| Haiku 5.5, prompt over 100k | 0.50 | 0.625 | 1 | 0.05 | 2.50 | **tier not carried** |

The missing tier understates SEEN by $1.18 of $4,347 (0.03%) and CONF by nothing. Opus and Sonnet 5.5 have no long-context tier. Models absent from the analysed rows were not checked.

Platform facts (docs, 2026-12-02): on a native 1M window the default `auto` compaction setting is 400K and compacts near 367k; the 1h cache lifetime applies to the main conversation on a subscription within plan usage, otherwise 5 minutes. Local writes agree (coordinator all 1h, subagents all 5m). SEEN has 144 coordinator and 84 subagent requests above 367k (up to 499k) on Claude Code 2.1.309-2.1.332: versions before 2.1.334 default to the full 1M, which matches the docs. So the 367k assumption does not describe much of SEEN. The version that introduced the default was not independently verified here.

## Recorded conflicts between sources

| Topic | Conflict | Note after second-reader checks |
|---|---|---|
| break-even requests | 14 / 6 / 4 at 150 / 300 / 400k (#487, 5m writes) against 23 / 9 / 6 (1h writes) against 51 at 150k (earlier local audit, includes re-derivation) | different cost definitions |
| cold 55k start on Opus 5.5 | "at most $0.28" (#487) against $0.44 with a 1h write | list-price arithmetic |
| cost against depth | minimum at 100-150k across sessions; falling within sessions to 150-200k (earlier local); rising per request (docs and this M2) | the linear rise follows from cache-read pricing; the Bai paper should not be cited for it |
| subagent band | 3 of 701 execution traces (earlier audit) against 14 of 19 passes past 150k (other machine, unverified) against 168 of 302 planning traces | different roles and sources |
| platform against bands | default compaction about 367k is roughly twice 15/20; a .40 hard value is unreachable on defaults | older versions and other window settings differ |
| depth and quality (papers) | flat across 160-380k compaction thresholds (Salle, low power) against recall loss with 100-200k of padding (Martin and Roger); smaller budgets against reset or summary losing repairs (CliffCompaction arXiv 2609.26779, Compact-Bench arXiv 2610.31710); delayed compression helping (Satish) against context management halving cost (Lindenbauer) | the second reader found the CliffCompaction and Satish readings overstated, and Compact-Bench's support for H10 and M8 weaker than first written. Salle varies compaction thresholds, not depth. None tests current Claude at 1M with reset against stay: **the literature picks no number** |
| source of today's numbers | the code comment's $ per 1k output minimum (15.1k at 100-150k, 40.7k past 300k) is cited to the comment and to the 2026-08-01 decision | no 15.1k figure was found in the decision entry; that half of the citation looks weak. The figures are cross-session and are not evidence here |
| price in an older audit | Sonnet 5.5 cache read $0.20 (2026-10-05 audit) | stale; `pricing.mjs` has $0.10 |

## Sites that carry or depend on the bands

"Checked" means the line was read again on `1b37402` for this report; "map" means taken from the earlier mapping pass at the same sha.

| Site | What it holds | Status |
|---|---|---|
| `scripts/depth-bands.mjs:21-27` | `OVER_BUDGET 0.15`, `HARD_STOP 0.2`, band function | checked |
| `hooks/devcycle-mod.mjs:15, :36-41, :220` | subagent limiter texts derived from the constants; deny at hard stop | checked |
| `hooks/dispatch-sensor.mjs:29-33` | separate absolute 150000 / 200000 | checked; missing from #487 |
| `scripts/drive-execution.mjs:19, :302` | refuses a coordinator model whose session start is already over budget | checked; #487 cites stale lines |
| `scripts/wave-setup.mjs:449` | driven start stops at over budget **or** hard stop | checked |
| `commands/continue.md:140, :168-172` | manual resume stops at over budget or hard stop; user may override | checked |
| `playbooks/planning-waves.md:98-101` | planning checkpoints and clears at over budget | checked |
| `playbooks/executing-waves.md:203-205` | only hard stop ends mid-wave; two unknown readings count as hard stop | checked |
| `references/delegation.md:58` | owner of the rule, numbers restated in prose | checked |
| `references/handoff.md:166-169` | hard stop overrides the handoff table | checked |
| `playbooks/maintaining-the-repo.md:223-224` | restates "20%" | checked |
| `scripts/doctor.mjs:309-310` | absolute depth bins | checked |
| `scripts/doctor.mjs:1481-1483, :2892-2894` | text saying bands are a window fraction | checked |
| `scripts/doctor.mjs:2860-2862, :3259` | text and column titles with 150k / 200k | checked |
| `scripts/doctor-planning.mjs:208-209` | planning bars 150000 tokens and 15% | checked |
| `scripts/plan-strategy.mjs:26` | `inputCapTokens: 150000` | checked (link to the band not traced) |
| `tests/unit/golden-path.test.mjs:632` | literal pin on the "15% / 20%" prose; #487 cites a stale line | checked |
| `tests/unit/drive-execution.test.mjs:950-953` | 55,000 start; a .30 soft band would admit a 200k-window model it must refuse | map |
| other tests: `depth-bands`, `doctor`, `dispatch-sensor`, `wave-setup`, `task-ledger`, `doctor-planning`, `tests/mod/limiter.test.ts` | numeric fixtures | map |
| `scripts/depth-probe.mjs`, `scripts/task-ledger.mjs`, `hooks/mod-sink.mjs`, run-record schema, `.claude-plugin/plugin.json`, `references/config.md`, `docs/` pages and decisions | read, print, validate or describe the bands | map |

Semantics are stricter than "finish at the next boundary" in three places: manual resume, planning, and driven start all stop at 15%.

## Findings: code and docs

Found while mapping; independent of the band decision. A fresh second reader tried to refute each and refuted none. **None is tracked in an issue.** #499 is related only to planning depth breaches; #527 does not list S10. #487's own table omits the dispatch-sensor copy and cites stale lines. All have origin `lens`. Ordered by impact, then severity, then priority.

### High impact

**S3. Dispatch sensor misclassifies depth on 200k windows**
- Severity: medium. Confidence: verified. Category: correctness. Location: `hooks/dispatch-sensor.mjs:29-33`
- What: warn and breach are fixed at 150k and 200k tokens, and compare with `>` where the band function uses `>=`.
- Why: an independent copy that does not import `depth-bands.mjs` or scale by window. On a 200k window the real bands are 30k and 40k, so deep agents read as `ok`. A band change would not move it.
- Measured against: one owner per concept. Impact: high, removes a second source of truth that feeds recorded rows. Priority: first, S1 and S2 report its output; effort S (this file, its test, schema note).
- Verify: classify a 45k depth on a 200k window with both functions. Fix: derive the class from the shared constants and the window, or rename the rows as absolute.

**S6. Band prose can drift from the constants unnoticed**
- Severity: medium. Confidence: verified. Category: tests. Location: `tests/unit/golden-path.test.mjs:632`, `references/delegation.md:58`
- What: the test matches the literal "15% ... 20%" in prose and is not derived from the constants.
- Why: with the constants set to .30/.35 on a scratch copy, 909 tests ran with 10 failures, none from this golden-path check, and `validate.mjs` passed.
- Measured against: one owner per concept. Impact: high, any future band change depends on it. Priority: before any band change; effort S.
- Verify: repeat the scratch change. Fix: build the expected sentence from the exported constants, and cover the other restatements.

### Medium impact

**S1. Doctor report text hard-codes 150k and 200k**
- Severity: medium. Confidence: verified. Category: reporting. Location: `scripts/doctor.mjs:2860-2862, :3259`
- What / why: the agent-depth description and column titles repeat the sensor's numbers as literals, so they mislead on other windows and after any change.
- Measured against: one owner per concept. Impact: medium. Priority: after S3; effort S.
- Verify: grep the file for `150k`. Fix: generate the text from the sensor's or the shared constants.

**S2. Doctor says its depth bands are a window fraction; they are absolute**
- Severity: medium. Confidence: verified. Category: reporting. Location: `scripts/doctor.mjs:1481-1483, :2892-2894` against `:309-310`
- What / why: the disclosure and appendix text claim "a fraction of the model's context window" while the bins are fixed token counts.
- Measured against: documentation matches behaviour. Impact: medium, readers draw wrong conclusions across models. Priority: with S1; effort S.
- Verify: render a report with a 200k-window model. Fix: correct the text or make the bins fractional.

**S4. Planning has no mid-drafting depth probe outside two strategies**
- Severity: medium. Confidence: verified. Category: behaviour. Location: `playbooks/planning-waves.md:98-101`
- What: the probe during drafting is specified only for `checkpointed` and `inline`.
- Why: other drafting strategies can deepen the coordinator past the bands with no instruction to check.
- Measured against: the depth rule in `references/delegation.md`. Impact: medium, planning is where coordinator depth concentrates (M7, H9). Priority: effort S, playbook text; confirm intent first.
- Verify: trace each strategy's drafting steps for a probe call. Fix: add the probe to the remaining paths or state why none is needed.

### Low impact

All rows: impact low (local accuracy, little compounding gain). Category: reporting (S5, S10), consistency (S7, S11), design (S9). Measured against: one owner per concept (S7, S11), documentation matches behaviour (S5, S10), the depth rule in `references/delegation.md` (S9).

| Id | Title | Severity / confidence | Location | What and why | Fix direction | Priority and effort | Verify |
|---|---|---|---|---|---|---|---|
| S5 | Manual resume stop is overridable | low / verified | `commands/continue.md:168-172` | the stop at over budget ends with "resuming anyway is the user's explicit call", so the band is advisory here, unlike the driven stop | decide whether intended; document one semantics | decision only; S | read both sites |
| S7 | Planning bars carry their own 150000 and 15% | low / verified | `scripts/doctor-planning.mjs:208-209` | band-derived thresholds that a band change would not move | derive or document as independent | with S3; S | change constants, rerun report |
| S9 | On a 200k window the 15% note sits below the startup floor | low / verified | `scripts/depth-bands.mjs:21`, `references/delegation.md:76-77` | 30k is under the measured 32,711 median start of a general-purpose agent, so it is over budget before working | use tokens above fixed overhead, or exempt | design question; M | probe a fresh agent on a 200k window |
| S10 | Platform note is stale | low / verified | `docs/platform-notes.md:592-596` | says `pricing.mjs` has no Haiku 5.5 row; it is priced now | update the note | any time; S | check `pricing.mjs` |
| S11 | Another independent 150000 | low / verified literal; link to the band suspected | `scripts/plan-strategy.mjs:26` | `inputCapTokens: 150000` repeats the soft band's token value | derive it or name why it is separate | with S7; S | trace its use |

Two further low items were confirmed by the second reader but the persisted record does not itemise them, so they are **not ranked and not actionable as written**: S8 (some test pins are missing from the site map) and S12 (some line citations in the audit inputs are wrong). Known stale citations in #487 itself: `drive-execution.mjs:45,284` and `golden-path.test.mjs:614`.

**Suggested sequencing:** S3, then S1 and S2 (they describe the sensor's rows); S6 before any change to the band numbers; then S7 with S11; S4, S5, S9 and S10 independently.

## Strengths

**One code owner for the band constants, with limiter texts derived from it.** Location: `scripts/depth-bands.mjs:21-22`, `hooks/devcycle-mod.mjs:36-41`. Why it matters: the note and deny texts follow a band change automatically; losing this would add more copies like S3. Confidence: verified. Measured against: one owner per concept.

## Deviations and post-hoc steps

| Step | When | Effect |
|---|---|---|
| Frozen rules approved; M8 and P1-P4 approved (section 9.1); the fixed .35 cap replaced by H, fallback .35 | before any outcome statistic | part of the frozen text |
| Readings of five ambiguities (predecessor definition, productive edit, overlapping stage rows, which verdict is "next", set membership) | before outcomes; chosen by the analysing agent, **not separately approved by the user** | each has an alternative run as sensitivity where computable; a verdict flip would count as TIE. Replay did not run the alternatives |
| Logic fixes made on SEEN before CONF (M3 counter regex, an added over-budget rule, M5 gate detection) | before CONF | M5 change moved SEEN coordinator from INSUFFICIENT to FAIL |
| Transcript filter fix (`--test`, `--help` matched anywhere in a command) | **after CONF seen** | M6 figures moved; M1, M2, M5 identical; no H value or T1 condition changed |
| Same filter fix in M3 | **after CONF seen** | boundary counts moved slightly (CONF depth ends with an eligible boundary 47/50 -> 50/50); no cause, I_h or H3 figure moved |
| Five second-reader defects fixed and rerun (post-fix): missed nested plan drafts in M1 and in M8; coordinator "depth at write" absent on CONF; subagent cut-off convention; replay skipping a cold-gap rewrite; replay quality column and verdict being fixed strings | **after CONF seen** | the figures above; subagent H .21 -> .16; coordinator savings about 12% instead of about 10-11%; no verdict changed |
| Exploratory or post-hoc runs: T2 forced at .30; subagent H without forked agents; growth-aware break-even; never-productive "drop nothing"; M8 alternative classifications | mostly after CONF | none decides |
| A Bash-read variant of the H10 re-read measure | after CONF | judged invalid and not used |

## Figures that disagree and could not be reconciled

| Item | Values |
|---|---|
| planning break-even at the crossing | 315 requests (M6, both sets) against 577.5 SEEN and 579 CONF (post-fix, frozen at crossing). The change in planning K ($1.92 -> $2.08) does not explain it. CONF overall: 221 (M6) against 196.5 (post-fix) |
| effect of the draft-classifier defect | second reader: CONF reset pairs 100 -> 133, planning 12 -> 38, K net .63 -> .71, C1a saving down to 9.47%. Rerun: 131, 36, .702, C1a up to 12.13% |
| never-productive removable successors | second reader: 18 of 22 -> 1 of 22; consistent with the rerun but not recounted |

## Coverage

Read for this report: the frozen pre-registration with amendments; the post-fix results; both filter-fix notes; the headline and verdict sections of the M1, M2, M3, M5, M6 and replay results; the second-reader findings with refutation limits; the band-site map. **Not read in full for this report:** the documentation audit and the five literature notes (only their headings; paper claims are taken from the pre-registration as limited by the second reader), M1 and replay split tables, M2's SEEN and sensitivity tables. This report was written by one pass and has not itself been reviewed.

Not measured, not done or not checked, as recorded by the inputs:

- Not measurable: quality at 200-400k for implementers; plan-review findings by depth; information lost by a reset; why a person cleared; the human cost of an interruption; whether the model saw or obeyed a note or a counter; behaviour under different bands; subscription usage-limit weighting; ledgers of deleted worktrees; the other machine's data.
- 200k-window models: no candidate was evaluated. Other window sizes and user-set compaction windows are not covered. The effect of 15/20-derived pins under new values was listed, not replayed.
- Replay: splice, carry, insert and compaction arithmetic has no independent check or unit test, including the new cold-gap rewrite. T1 at .30 and the other T2 thresholds at .30 were not run. Alternative readings were not replayed. Splits by role, driven, model and repository are not tabulated.
- Post-fix: the wider alternative plan-file set was not run; the K column split and inserted wall-clock constants were not recomputed; S2 at .16 had a reduced joint search and no per-assumption rows; M5 descriptive outputs and per-split M1 tables were not compared; some post-fix prose was not regenerated; M2 was not rerun.
- Unfixed filters: one in M5 (drops some plan-check calls) and the narrow script match that misses some depth outputs. Neither is quantified.
- Hand checks were small and mostly SEEN; no CONF M1 or M3 row was hand-checked; subagent rows and loss proxies were not hand-checked; boundary mapping from ledger times is not validated.
- The independent M2 recomputation checks computation, not the model specification. The second reader reproduced M1's K and both original H values.
- No multiplicity correction. CONF spans a version regime change (0.35.0 routing) and is not perfectly blind: the user may have seen live depth readings.
- Alternatives the sources suggest (compaction instead of reset, per-subagent compaction windows, tool-result clearing, token-based thresholds, rewind, smaller session re-load) were out of scope and not evaluated.
- #493, referenced by an issue comment, was not re-verified. Parts of earlier local audits and some decision entries were not read by the mapping pass.
