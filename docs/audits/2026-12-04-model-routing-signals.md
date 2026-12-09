# Audit: model-routing escalation signals (#533) and the drive-row ceiling (#521)

- Audited branch: `dev`
- Audited sha: `59dd63b1fd1e8b7b7193bef3aab11309f86732fb`
- Engine: single
- Depth: single (set)

## Answer first

1. **No current signal is shown to predict a task that a stronger model would rescue.** devcycle's
   history can label 1463 implementer tasks. Tasks flagged only for a dependency show no sign of
   being harder. More than 5 files does not predict first-review findings; it does predict more
   blocked dispatches and extra rounds, on Sonnet, with no evidence that a stronger model removes them.
2. **External research does not fill the gap.** The sources read support some signals as predictors
   of difficulty for any model. None measures that a stronger class helps more on a signal a plan
   task shows before dispatch.
3. **The history cannot support a fitted rule.** Signals chose the model, so there is no
   counterfactual; the task reviewer and the planning drafter have no usable quality label at all.
4. **On measured implementer cost, asking up front does not pay.** Moving a flagged task from Sonnet
   to Opus costs about $0.5 more; removing every first-round failure on flagged tasks would save about
   $0.05.
5. **#521 is real**, and the fix its acceptance describes would keep a stale approval alive.

## Criteria

Confirmed by the maintainer before the sweep:

- **Evidence per signal.** Each current and candidate signal has a named source or devcycle
  measurement, or is marked unproven.
- **Sound measurement.** Labelled data is reproducible, is not both fitted and judged on the same
  tasks, and states its bias.
- **Correctness and one owner.** Signal logic and the escalation question behave as documented; no
  routing rule is restated in a second place.
- **Docs, tests, cost.** Docs match the code, tests are meaningful, the dollar effect of routing is
  stated.

Roles in scope: implementer, task reviewer, planning drafter and repair. #494 (driver policy) is out.
#521 is folded into this cycle.

## Rules in force today and what backs them

| Rule | Owner | Backing found |
| --- | --- | --- |
| Implementers start on the fast tier | `references/model-policy.json` | Measurement, `docs/decisions/README.md` 2026-08-01; this audit adds nothing against it |
| Implementer: more than 5 files escalates | `references/model-policy.json:32` | Difficulty only (S12; local F3). No class differential |
| Implementer: any declared dependency escalates | `scripts/model-policy.mjs:131` | None found, externally or locally |
| Implementer: unspecified steps escalate | `scripts/model-policy.mjs:132` | Underspecification hurts (S13); the evidenced remedy is asking. Locally untestable (1 firing) |
| Implementer: retry after a rejected round escalates | `scripts/model-policy.mjs:133` | Vendor guidance for re-running failures with more effort (S3). Local data too small and selected |
| Task reviewer: over 400 lines or 5 files escalates | `references/model-policy.json:40` | None found; no label exists |
| Drafter: code-pinned, new abstraction, over 5 files, cross-package | `scripts/model-policy.mjs:186-195` | Vendor opinion for design work (S4, S5) only; no label exists |
| Branch review and walkthrough on the session tier | `references/model-policy.json` | Vendor effort curve on defect search (S3) is consistent |

When the new mapping is designed, each of its rules is added to a table of this shape.

## Sources read

Fetched 2026-12-04. Results are the authors' own; none was reproduced.

| # | Source | Read depth | What it supports |
| --- | --- | --- | --- |
| S1 | [Choosing the right model](https://platform.claude.com/docs/en/about-claude/models/choosing-a-model) | full page | "Tuning effort is often a better lever than switching models"; start cheap and upgrade for specific gaps, or start capable; an evaluation set matters most |
| S2 | [Effort](https://platform.claude.com/docs/en/build-with-claude/effort) | selected sections | Sonnet 5.5 agentic coding: start at `medium` when well specified, `high` for harder or longer |
| S3 | [Optimizing for cost and intelligence](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence) | trade-off sections; footnotes unread | Run low, re-run only failures higher; needs a trustworthy failure signal; on a SWE-bench Pro subset Opus 5.5 at low (87.4%, $0.12 per solved task) is about Sonnet 5.5 at high (87.6%, $0.11); vendor-internal, "directional" |
| S4 | [Model and effort in Claude Code](https://claude.com/blog/claude-model-and-effort-level-in-claude-code) | condensed rendering, not verbatim | Choose by failure type: missing knowledge calls for a bigger model, missing diligence for more effort; no measurements |
| S5 | Claude Code docs: [costs](https://code.claude.com/docs/en/costs), [subagents](https://code.claude.com/docs/en/sub-agents), [model configuration](https://code.claude.com/docs/en/model-config) | search extracts only | Sonnet for most coding; Opus for complex architectural decisions |
| S6 | [Triage](https://arxiv.org/abs/2604.07494) | full paper | **No empirical results.** A proposed protocol: effect sizes over p-values, a 50-task pilot with a cost gate and a signal gate, and a break-even condition (light-tier pass rate above the cost ratio) |
| S7 | [SWE-Router](https://arxiv.org/abs/2607.00053) | full paper | Routing after a few cheap turns beats prompt-only routing on 100 held-out instances (Route-AUC); AUROC barely moves; needs a trained value head |
| S8 | [TwinRouterBench](https://arxiv.org/abs/2605.18859) | main text | Per model call, not per task. Hand-written rule routers fail 38 of 40 and 39 of 40 SWE trajectories; an LLM asked to predict difficulty flagged 7 of 147; identical prefixes flip about 1 run in 3 in repeats |
| S9 | [RouteLLM](https://arxiv.org/abs/2406.18665), [repository](https://github.com/lm-sys/RouteLLM) | method, results, limits | Not coding agents. High-capacity routers do worse than random on little data; calibrate on your own traffic; judge against a random router |
| S10 | [FrugalGPT](https://arxiv.org/abs/2305.05176) | method; result tables unread | Not coding. Cascades need a learned reliability score and in-distribution labels |
| S11 | [Code for Machines](https://arxiv.org/abs/2601.02200) | abstract and extracts | LLM refactoring breaks healthy code less (15% to 30% relative), more so for the stronger model tested, so not evidence that unhealthy code needs a stronger class |
| S12 | [SWE-bench Verified difficulty analysis](https://jatinganhotra.dev/blog/swe-agents/2025/04/15/swe-bench-verified-easy-medium-hard.html) | blog, 2025 models | Gold-patch lines, hunks and files rise with human-rated difficulty, lines far more than files; multi-file tasks resolve less often. No cheap-versus-strong contrast |
| S13 | [Ambig-SWE](https://arxiv.org/abs/2502.13069) | abstract only | Underspecified issues hurt; interaction recovers much of the loss |

Not read: Anthropic's multi-agent engineering posts, the advisor docs, independent effort-versus-class
studies, review diff-size literature, studies of retries, dependencies or cross-package scope, and
the rule-router repositories. "No evidence" below rests on that narrow search.

## Evidence per candidate signal

| Candidate | External | devcycle history | Verdict |
| --- | --- | --- | --- |
| Declared dependency | none | no sign of being harder | **unproven**; remove |
| File count above 5 | difficulty only (S12) | no effect on first-review findings; blocked or extra rounds up on Sonnet | **difficulty hint**, class benefit unproven |
| Diff lines and files (review) | difficulty of patches, not of reviews | no label | **unproven** |
| Unspecified steps | hurts any model (S13) | 1 firing | **unproven** as a class signal |
| Rejected round (retry) | supports re-running failures (S3, effort) | too small, selected | **plausible**, unproven for class |
| Green-gate red | tests are the failure signal S3 assumes | counted as retry today | plausible escalation trigger; the prose does not say so |
| Creates a new file | none | Sonnet failures up within repo and month and within cycle | **best local candidate**; exploratory, about 140 uncorrected tests, no class contrast |
| Evidence class green-green | tests enable cheap-first (S3) | 0 of 76 Sonnet failures (F2) | lowers risk; no use for escalation |
| 7 or more steps; bug request | none | weak, intervals near zero | **unproven** |
| Brief or task length, existing file size, test files, directory count, number of dependencies | none or weak (S11) | nothing consistent | **unproven** |
| New abstraction, cross-package, code-pinned | vendor opinion (S4, S5) | not persisted | **unproven** |
| Task kind (mechanical, design, debugging) | step-level only (S8), vendor guidance | request kind only | **unproven** |
| Partial trajectory of a cheap attempt | weak support (S7) | not recorded | not reachable by rules |

**Raise effort before class?** Vendor evidence only (S1, S3): restore any lowered effort, then try
the next class at its default effort. Above the cheap class's default, the stronger class at low or
medium effort can be the better buy (S3). No independent study was read.

**Try cheap and escalate on rejection?** Supported in direction (S3: low then re-run failures about
97% at $0.17 a task against 95.3% at $0.29 all-high), but that is effort rather than class, judged by
tests rather than an LLM review, and composed offline.

## Measurement on devcycle's history

### Method

Existing run records, ledgers, plan files and transcripts from all local repos (8 with labelled
tasks); aggregates only. Implementer dispatches were joined to the round-1 verdict on run and task.
Task facts were re-derived from surviving plan files, matched to a run by the overlap of each task's
file list with its commit, using the repo's own plan parsers; 54 came from the implementer's brief.
The model is measured for 982 tasks and self-reported for 481 (973 of 974 agree where both exist).

| Step | Tasks |
| --- | --- |
| implementer dispatch rows | 2227 |
| distinct run and task | 1871 |
| numeric plan task | 1746 |
| with a round-1 verdict | 1741 |
| model family resolvable | 1595 |
| facts available: **labelled** | **1463** (203 cycles) |

Failure: **F1** round-1 blocking findings; **F2** F1 or conformance fail, green-gate red included;
**F3** F2, or a blocked or rejected dispatch, or more than one round, or never committed.

| Model that ran | n | F1 | F2 | F3 |
| --- | --- | --- | --- | --- |
| Sonnet | 969 | 5.4% | 10.7% | 16.3% |
| Opus | 460 | 7.8% | 11.1% | 22.4% |
| Fable | 32 | 21.9% | 21.9% | 28.1% |

A current signal was present on 56% of Sonnet, 97% of Opus and all Fable tasks.

### The two main signals, Sonnet tasks

Differences are percentage points with 95% intervals. "Repo × month" and "within cycle" are
Mantel-Haenszel strata.

| Comparison | Raw rates | Repo × month | Within cycle |
| --- | --- | --- | --- |
| dependency only vs no signal, F1 | 5/239 (2.1%) vs 34/427 (8.0%) | −3.0 [−6.2, +0.0] | +0.1 [−3.5, +4.5] |
| dependency only vs no signal, F2 | 16/239 (6.7%) vs 52/427 (12.2%) | −4.2 [−8.8, +0.8] | +3.7 [−1.9, +10.0] |
| dependency only vs no signal, F3 | 18/239 (7.5%) vs 83/427 (19.4%) | −9.1 [−13.9, −3.8] | −0.8 [−7.2, +6.5] |
| over 5 files vs 5 or fewer, F1 | 13/303 (4.3%) vs 39/666 (5.9%) | +1.3 [−1.6, +4.3] | not separately reported |
| over 5 files vs 5 or fewer, F2 | 36/303 (11.9%) vs 68/666 (10.2%) | +3.1 [−1.4, +7.8] | +7.0 [+1.2, +13.1] (cycle × evidence class) |
| over 5 files vs 5 or fewer, F3 | 57/303 (18.8%) vs 101/666 (15.2%) | +5.8 [+0.7, +11.3] | +8.8 [+3.1, +15.0] |

The raw "dependency-only tasks fail less" gap comes from cycles that held no such task. The sound
reading is **no evidence they are harder**.

The one Sonnet-versus-Opus contrast in favour of a signal: over 5 files, F1 +8.3 [+0.4, +16.4] by
repo × month; it falls to +2.7 [−9.3, +12.9] by repo × version and is −3.1 pooled.

### Other facts

- **Any new file**, Sonnet: F1 +3.2 [+0.5, +6.5] by repo × month; within cycle F1 +4.7, F2 +7.2, F3
  +9.7, all intervals above zero.
- **Discrimination is weak.** Univariate AUC within Sonnet is 0.39 to 0.60. A logistic model fitted
  on months up to 2026-10 and judged on later ones reaches 0.56 to 0.65 with no better Brier score
  than the base rate, which itself drifted (Sonnet F1 10.7% to 2.4%).
- **The current rule as a flag** has balanced accuracy 0.39 to 0.47 on Sonnet, against 0.50 for never
  escalating; the gap below 0.50 largely disappears under stratification.
- **Reviewers:** no label for a missed defect; run records hold no reviewer dispatch row; the 400-line
  limit fired too rarely to judge. **Drafters:** no facts persisted, no verdict attributable.

### Label bias and data problems

- Outcomes exist only for the model that ran, and signals chose it.
- On a Sonnet session the session tier is the fast tier; the per-task ceiling is not recorded, so
  session and model effects cannot be separated.
- Month is a severe confounder (F1 by month 12.6%, 10.9%, 8.7%, 1.7%, 11.5% from August to December
  while Sonnet's signal share rose from under a third to about three quarters). The reviewer that
  labels changed too.
- Re-derived facts disagree with the signals recorded at dispatch on the over-5-files flag for 43 of
  617 checkable tasks, and those fail F1 more often (6/42 against 7/212 where both agree). Using the
  recorded facts keeps the dependency and file-count conclusions. Brief-derived facts agree poorly.
- Tasks that could not be given facts fail more (F1 11.4% against 6.5%).
- About 140 comparisons were run with no multiplicity correction.

### #533's own counts

1136 `auto` implementer dispatches, 640 with a signal, 296 on the dependency alone: not exactly
reproducible. Surviving ledgers hold about 400; ledgers plus transcripts give 1078 dispatches, about
660 to 700 fired and 334 on dependencies only. The large dependency-only share is corroborated. In
851 local plan tasks only 362 read exactly `none`.

### Dollars

257 tasks have every implementer dispatch priced (nearly all 2026-11 and 2026-12, all committed).

| Group | n | USD per accepted task |
| --- | --- | --- |
| Sonnet, no signal | 71 | 0.44 |
| Sonnet, dependency only | 79 | 0.45 |
| Sonnet, over 5 files | 91 | 0.64 |
| Opus (all signalled) | 16 | 1.59 |

Opus 5.5 is twice Sonnet 5.5 per token. A first-round failure on a signalled Sonnet task adds about
$0.57; those fail F2 9.6% of the time. So escalating costs about $0.5 and can save about $0.05; it
would break even only if a failure cost about $5. This excludes reviewer rounds, coordinator turns,
latency and escaped defects.

## Proposed reliability measure (to be frozen before any rule is fitted)

This is a proposal for the spec; it is not yet pre-registered.

- **Fixture:** one anonymised row per first-round implementer task: cycle and repo ordinals, version
  band, month, model family and how it was determined, session ceiling family, file count, new files,
  dependency declared and count, evidence class, step count, request kind, reviewer family, F1, F2,
  F3, implementer and reviewer cost. No text, paths, names, run ids or shas.
- **Split:** everything up to 2026-12-04 has now been looked at and is fit-only. A held-out judgement
  needs cycles started after the rule and threshold are committed. Split by cycle.
- **Measure:** F2 rate of flagged minus unflagged fast-tier tasks, stratified, with a cycle bootstrap;
  F1 and F3 alongside; compare with escalating at random at the same share.
- **Ship threshold for any up-front rule:** at least 200 flagged and 200 unflagged held-out Sonnet
  tasks with 30 flagged failures; risk ratio at least 2 with a lower bound above 1.5; at most 20%
  flagged; and, to justify the dollars, a randomised comparison showing the stronger class removes
  more failure than premium divided by retry cost (about 50 points or more at today's prices).
- **Consequence:** no up-front rule can meet this on existing data. #533's acceptance ("the shipped
  mapping meets the threshold on a committed labelled fixture") is satisfiable now only by a mapping
  whose claim is modest, such as "no pre-dispatch fact places a task above the session's model", with
  the fixture showing that the removed signals fail the bar. That choice is the spec's to make.

## Findings

Ranked by impact, then severity, then priority. Origin is `lens` for all; confidence is `verified`
after an independent refutation pass unless stated.

### High impact

**F1. A declared dependency escalates a task although nothing shows it is harder**
- Severity: high · Confidence: verified (reworded after refutation) · Category: correctness
- Location: `scripts/model-policy.mjs:131`
- What's wrong: any `**Dependencies:**` value other than `none` escalates; it is about half of all
  fired signals and most plan tasks carry one.
- Why: the line describes wave order, not difficulty. It was added to lift a task to the session tier
  and, since #516, also puts it above the session.
- Measured against: #533 acceptance; the local comparison above; no external source.
- Impact: high, it removes the largest share of useless start questions. Priority: first, S.
- Verify: `resolveRole` with `{files: 2, deps: "Task 1"}` under a Sonnet and an Opus ceiling.
- Fix direction: drop the signal. Effort: S (policy module, tests, prose).

**F2. The up-front escalation costs more than it can save on current data**
- Severity: high · Confidence: verified for implementer cost and first-round caught failures
- Category: cost · Location: `scripts/model-policy.mjs:128`, `scripts/wave-setup.mjs:300-326`
- What's wrong: the start question asks to pay about double for tasks whose failures cost far less.
- Why: signals are thresholds with no measured failure lift near the break-even.
- Measured against: S3 and S6 break-even; the dollar table above.
- Impact: high, it decides whether the start question should exist. Priority: first with F1, M.
- Verify: recompute from `agent-cost` rows and `scripts/pricing.mjs`.
- Fix direction: separate "fast or session" from "ask above the session"; let the second need
  evidence from a failure, or a rule that has met the bar above. Effort: M.

**F3. A `/model` switch leaves the old ceiling in force, and the obvious fix keeps the old approval (#521)**
- Severity: high · Confidence: verified
- Category: correctness · Location: `scripts/model-policy.mjs:105-106,119`,
  `scripts/wave-setup.mjs:302-312`, `scripts/drive-execution.mjs:353`, `scripts/task-dispatch.mjs:225`
- What's wrong: any `drive: auto` row beats `--orchestrator` and the live transcript, so dispatches
  and the escalation question use the row's model. This also holds outside the driver: a leftover row
  at a later stage resolves a reviewer to the row's model. If `model=` is rewritten and `escalate=`
  kept, a row with `model=` Sonnet and `escalate=fable:2` grants Fable, two families up, and the
  question is not asked again.
- Why: the row is never compared with the live model, and the token is bound to the plan hash and task
  list, not to the ceiling it was answered under.
- Measured against: `references/model-routing.md` § The ceiling; `references/drive.md` (one family
  above `model=`).
- Impact: high, the user pays for a model they switched away from. Priority: with F1 and F2, M.
- Verify: `ceilingFrom` with an Opus row and a Sonnet orchestrator; the token case above.
- Fix direction: report a mismatch from `wave-setup.mjs`, ask, rewrite `model=`, clear `escalate=`
  whenever the ceiling changes, re-check `effort=`; add the writer to `references/drive.md`'s list and
  a driven-mode stop. #521's acceptance line "`escalate=` left as it was" should not be followed.
  Effort: M.

**F4. Routing cannot be re-measured from the durable records**
- Severity: medium · Confidence: verified · Category: observability
- Location: `tests/fixtures/run-record.schema.json`, `scripts/task-intake.mjs:171-178`
- What's wrong: dispatch rows store no file count, dependency, new-file count, signal list or ceiling,
  and current code writes no reviewer dispatch row. Labelling needed untracked plans and expiring
  transcripts and lost tasks non-randomly.
- Why: the signals survive only as free text in ledger lines that are archived and cleaned up.
- Measured against: `references/findings.md` evidence discipline on derived metrics.
- Impact: high, every future rule depends on it. Priority: before any held-out judgement, M.
- Verify: read a `dispatch` row. Fix direction: persist the facts, the resolved tier, the ceiling,
  and reviewer dispatches. Effort: M.

### Medium impact

**F5. The pre-start question cannot offer escalations that happen later, then says they were refused**
- Severity: medium · Confidence: verified · Category: correctness
- Location: `scripts/wave-setup.mjs:321`, `scripts/task-dispatch.mjs:256-263`, `references/drive.md:159`
- What's wrong: prediction fixes retry and unspecified steps to false and looks only at implementers.
  A later retry or a large review is capped and reported as "not allowed" though never asked.
- Why: the question is answered once, against facts that do not exist yet.
- Measured against: `references/drive.md` § The start path and § When the run ends.
- Impact: medium. Priority: depends on F2's outcome, S.
- Verify: `escalate=opus:1,3` and reject task 2. Fix direction: ask about what the policy can place
  above the session at all, or word the cap honestly. Effort: S.

**F6. More than 5 files is a difficulty hint, not a shown reason for a stronger model**
- Severity: medium · Confidence: verified · Category: evidence
- Location: `references/model-policy.json:32`
- What's wrong: no effect on first-review findings; more blocked dispatches and extra rounds; no
  stable contrast showing a stronger model avoids them.
- Measured against: the tables above; S12.
- Impact: medium. Priority: decide with F2, S.
- Verify: recompute the strata. Fix direction: at most "fast or session", never "above the session"
  on this alone, and label it. Effort: S.

**F7. The reviewer limits and drafter signals have no evidence either way**
- Severity: medium · Confidence: verified · Category: evidence
- Location: `references/model-policy.json:40,90`, `references/delegated-planning.md:65-67`
- What's wrong: no label exists; drafter facts are supplied by hand and not persisted.
- Measured against: #533's "each rule cites a source or measurement".
- Impact: medium. Priority: with F4, S.
- Fix direction: label them unproven defaults, record the facts, and keep them from asking above the
  session. Effort: S.

**F8. A failed commit-time test run counts as a rejected review**
- Severity: medium · Confidence: verified · Category: docs-vs-reality
- Location: `scripts/task-dispatch.mjs:233`, `scripts/task-commit.mjs:217`
- What's wrong: `review-verdict outcome=rejected (green gate: exit N)` sets the retry signal, even for
  an environmental red.
- Why: only missing or unparseable findings are excluded.
- Measured against: `references/model-routing.md` § Model tiers ("returned blocking findings").
- Impact: medium. Priority: S; related to the open environmental-red work.
- Fix direction: choose, then make code and prose agree. Effort: S.

**F9. A pinned model id is dispatched as its family alias**
- Severity: medium · Confidence: verified · Category: docs-vs-reality
- Location: `scripts/model-policy.mjs:160`, `references/model-routing.md:17`
- What's wrong: a pin of an older id records that id and dispatches the alias, so another version runs.
- Why: the Agent tool takes aliases only.
- Measured against: `references/model-routing.md` ("verbatim"); `references/platform-sources.md`.
- Impact: medium. Priority: independent of #533, S. Fix direction: state the limit and record both.

### Low impact

**F10. Routing is derived in more than one place** — severity low, verified.
`references/model-routing.md:56-64` restates the limits that check 32 does not guard;
`:117-125` documents two outcome forms with no producer; `playbooks/sweeping-mechanical-changes.md:27-31`
derives the sweep model in prose; `scripts/plan-cost.mjs:59` fixes `crossPackage` to false while
real dispatches get it by hand. Measured against: `CONTRIBUTING.md` § One owner per concept. Fix
while replacing the signals. Effort: S.

**F11. The dependency signal is a case-sensitive string test** — severity low, verified.
`scripts/task-ledger.mjs:80-90`: `None`, `none.`, `n/a` fire. Moot if F1 removes the signal.

**F12. A configured pool can ask about a family a task would not use** — severity low, verified.
`scripts/model-policy.mjs:77-92`: pool `sonnet,opus,fable` on a Sonnet session names Fable, a
one-signal task runs Opus. Fix with the signal ladder. Effort: S.

**F13. The unspecified-steps flag is not persisted and cannot be evaluated** — severity low, verified.
`scripts/task-dispatch.mjs:294`: a reset re-attempt re-derives signals without it; it fired once in
the surviving ledgers. Remove it or record it. Effort: S.

**F14. A failed `git diff` routes the reviewer to the fast tier** — severity low, verified, hard to
reach. `scripts/task-dispatch.mjs:185-200` reads failure as 0 lines; a missing list fails safe to the
session tier. Effort: S.

**F15. A ceiling with no dispatch alias inherits the coordinator** — severity low; the resolution is
verified, the inheritance inferred. `scripts/model-policy.mjs:35`. Effort: S.

**F16. #533's acceptance names the wrong document** — severity low, verified. `docs/routing.md` maps
intents to commands. Model routing is described in `references/model-routing.md`,
`docs/configuration/README.md` and `docs/playbooks/executing-waves/unattended.md`.

## Strengths

- **One pure resolver, limits in a data file** (`scripts/model-policy.mjs:146`). Dispatch, start
  prediction, driver and planning cost ask it. Keep it as the only seam. Verified.
- **The approval token is narrow** (`scripts/model-policy.mjs:62-92`): plan hash, task list, a family
  above the ceiling, `model=` untouched. Add the ceiling to what binds it. Verified.
- **The role table is rendered from the data and gated both ways** (`scripts/model-policy.mjs:233-257`,
  validate check 32). Extend the same guard to the predicates. Verified.
- **Every resolution records why** (`references/model-routing.md` § Auditability), which is what made
  history re-readable. Verified.
- **Cost and actual model are script-measured per agent** (`hooks/dispatch-sensor.mjs`). Verified.
- **A reviewer process failure does not escalate the implementer** (`scripts/task-dispatch.mjs:233`).
  Verified.

## Coverage

Read: the routing modules, their consumers, `references/model-routing.md`, parts of
`references/drive.md`, the tests named by the code map, and the external sources above. Thin or not
read: `wave-setup.mjs` was not run end to end; most of `docs/design`, `docs/comparisons` and
`README.md`; individual assertions in several test files, so test meaningfulness is only partly
judged; the decision log's bodies beyond the entries named; effort level and per-task ceiling in the
history; planning-role outcomes; user-set pools in history. The GitHub issues' claims were checked
only where a finding or figure names them.

## Suggested sequencing

F4 (record the facts) comes before any held-out judgement. F1, F2 and F6 are one design decision.
F3 can land independently but shares `predictEscalation` with F2 and F5.

## Second research round (2026-12-04, during brainstorm)

Asked for by the maintainer before any design: read what the first round left out, the advisor tool
included. Results are the authors' own; none was reproduced; "vendor" marks a vendor's own measurement.

| # | Source | Read depth | What it supports |
| --- | --- | --- | --- |
| S14 | [Advisor tool, API](https://platform.claude.com/docs/en/agents-and-tools/tool-use/advisor-tool) | when-to-use, how it works, best practices, compatibility | The executor decides mid-task when to consult a stronger advisor that reads the whole transcript; for coding, an early call after orientation and a final one before done; "Sonnet executor at medium effort with an Opus advisor achieves intelligence comparable to Sonnet at default effort, at lower cost" (vendor); advisor must rank at or above the executor |
| S15 | [Advisor in Claude Code](https://code.claude.com/docs/en/advisor) | full page | Session-wide (`/advisor`, `advisorModel`, `--advisor`); subagents inherit it with their own pairing check; no per-subagent setting found in the subagents docs; experimental; Anthropic API and Anthropic-managed AWS/GCP only; needs feature-flag fetching; a Fable session has nothing above it |
| S16 | [The advisor strategy](https://claude.com/blog/the-advisor-strategy) | full post, charts unread | SWE-bench Multilingual, Sonnet + Opus advisor: +2.7 points over Sonnet alone and 11.9% lower cost per task (vendor; 5 trials of 300) |
| S17 | [Multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system) | full | Opus lead with Sonnet workers; a model upgrade beat doubling the token budget (older pair, research not coding; vendor) |
| S18 | [Claude Code best practices](https://code.claude.com/docs/en/best-practices), [model config](https://code.claude.com/docs/en/model-config) | most of each | Raise effort when correctness hinges on easily-missed cases (find every reader, unfamiliar code); `max` overthinks; `opusplan` is a fixed phase rule; `fallbackModel` is availability only |
| S19 | [Aider architect/editor](https://aider.chat/2024/09/26/architect.html) | benchmark table | Splitting plan from edit gains even with the same model (Sonnet 3.5: 77.4% to 80.5%); single-file edits; no costs |
| S20 | Cursor router blog, Copilot auto selection, Amp oracle, Cline plan/act | blog or docs, some extracts | Learned per-turn routers trained on user behaviour (vendor numbers only); oracle and plan/act are user-invoked role splits; nothing transferable to pre-dispatch facts |
| S21 | [Agent Psychometrics](https://arxiv.org/abs/2604.00594) | tables | An LLM reading the problem statement predicts per-agent task success at AUC 0.786 held out (0.696 on an unseen benchmark); difficulty, not which class helps |
| S22 | [Do LLMs know what they are capable of?](https://arxiv.org/abs/2512.24661) | abstract | Self-rated success is overconfident, better than random, not better in larger or reasoning models |
| S23 | [Scrouting](https://arxiv.org/abs/2608.04804) | abstract | A cheap context hand-off let the cheaper fixer match the best single model at about a fifth of the cost; a no-router ablation tied the router, so the gain was the context, not the routing |
| S24 | [Strong-weak collaboration](https://arxiv.org/html/2505.20182v1) | first part of HTML | Weak-first escalating on an invalid patch gave no gain; strong-first plans near strong-only at ~60% cost |
| S25 | [Timeout cascades](https://arxiv.org/abs/2611.24324) | HTML | Small first, large on timeout, empty patch, syntax error or failed tests: 73.4% vs 71.2% large-only at 16.4% lower cost, equal to an oracle router (one run, open weights) |
| S26 | [ARIA](https://arxiv.org/abs/2610.13870) | abstract | Learned consultation of a stronger model recovers 44–81% of the gap at under half the cost; triggers on execution evidence, not self-assessment |
| S27 | [Prompt-induced waste](https://arxiv.org/abs/2608.01347) | appendix N (preregistered) | 25 hard SWE-bench tasks: Sonnet 5 high vs low 19 vs 12 solved (7 rescues, 0 regressions, p=0.016), rescues were cross-module completeness; Opus 5 effort did not help; Opus low beat Sonnet low and cost less per solve; an evidence-triggered rule fired on 64–68% and did not beat static arms |
| S28 | [What effort level should I choose?](https://arxiv.org/abs/2610.34491) | abstract | Top effort costs up to 42x on easy tasks for nothing; start low and escalate after a verified failure matches or beats fixed top effort |
| S29 | [Can AI models direct each other?](https://arxiv.org/abs/2603.26458) | abstract | Strong manager with weak worker 62% vs strong single 60%; weak manager hurts |
| S30 | SmartBear/Cisco review study; [Bigger isn't always better](https://arxiv.org/abs/2606.15689) | summary page; extracted text | Human review effectiveness falls past ~400 LOC (vendor, weak); LLM review F1 collapses with diff size (n=150, confounded); neither fixes a threshold |
| S31 | [Agent trajectory study](https://arxiv.org/html/2606.16988) | one section | Edited-file count correlates lightly with failure, milder for newer models; a proxy for localisation difficulty |

**What changed against the first round.** Escalation after a verified failure (tests, empty patch,
timeout) now has measured support (S25, S26, S28), and S27 shows raising effort rescues Sonnet-class
cross-module misses but not Opus-class. The advisor (S14–S16) moves the "stronger model" decision from
before dispatch to the executor's own decision points, which sidesteps the prediction problem, at
session rather than task granularity. Text-read difficulty is predictable (S21) but does not say which
class helps, and self-rating is overconfident (S22). Still no evidence for dependency, new-file,
new-abstraction or the 400-line/5-file thresholds.
