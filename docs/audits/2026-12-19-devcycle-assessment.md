# devcycle assessment: promises, verdicts and target structure

- **Audited content:** `90902fe3` (origin/dev, checked out detached)
- **Branch:** none (detached at origin/dev)
- **Scope:** the whole repository, assessment mode
- **Engine:** `single`: five lens reviewers (`devcycle:red-team-reviewer`) plus three further readers, then refutation
- **Depth:** single (set)
- **Installed plugin:** 0.41.3. The audited repo is ahead of it: the #626 panel removal (#640) and #641 are not yet released.
- **PR:** none
- **Issue:** #596, step 03 of the overhaul tracked in #593
- **Date:** 2026-12-19

## 1. Summary

devcycle was judged against nine confirmed promises and four quality criteria, with an earned-place verdict for every feature, setting, rule and check. The lenses returned 139 findings. Refutation verified 107, corrected 31 and refuted 1. After merging repeats, **56 ranked findings** remain: 0 critical, 0 high, **34 medium, 22 low**. By earned-place word: **21 CONSOLIDATE, 21 SIMPLIFY, 7 REMOVE, 2 WATCH**, and 5 defects with no word. By Impact: 11 high, 23 medium, 22 low. Nothing is broken at the release level. The cost is accretion: one setting lives in 17 files, every ceiling move needs a decision-log line, and hot-path prose re-describes what scripts already do.

The five decisions that matter most for the overhaul:

1. **Make the safety net cheap before moving files.** Use a one-way budget gate without the decision-log mirror (A1), and pin structural anchors instead of sentences in golden-path (A2). Every restructure step pays for both today.
2. **Decide the learn loop (A11).** No promotion has landed since 2026-10-07. Cutting it to the journal, doctor's "did it hold" check and `--lessons` delivery also settles A23, A53, A54 and A55, and several open learn issues.
3. **Prune the settings first (A27, A28, A38), then render what remains from one owner (A4).**
4. **Fold `/devcycle:maintain` into review's assessment mode (A34).** This changes the scope of #598 and #602.
5. **Move the two git-safety rules that live only in prose into code (A12, A18)** before any restructure. Split #599 in two (unused scripts; the mechanical sweep), and move the learn cut to #604.

The target structure in #596 holds with adjustments (section 10).

## 2. Promises

Confirmed at the interview. Every earned-place verdict is measured against these.

- **P1:** One command turns a request of any maturity into a reviewed, tested change on its own branch.
- **P2:** The user decides at gates: questions come in batches, the spec and plan need approval, and no verdict is acted on unasked.
- **P3:** Files are the state: a cycle survives /clear, crashes and plugin updates, and resume redoes and overwrites nothing finished.
- **P4:** Evidence over claims: test-first, captured gate evidence, fresh-context reviewers.
- **P5:** Execution can run unattended and stops at the first thing needing the user.
- **P6:** Git safety: work is never destroyed, main is never pushed, and git and doc policy come from settings.
- **P7:** Cost honesty: devcycle measures its own token cost and learns from its sessions.
- **P8:** Standalone tools: review/assess, verify, reconcile, maintain, doctor, onboard, write-issue, triage-issues.
- **P9:** Repo-agnostic, built on unmodified superpowers.

Quality criteria confirmed: (a) instruction economy, per Anthropic's "Skill authoring best practices" and "Prompting best practices"; (b) one owner per concept; (c) hard rules live in hooks or scripts, and prose never restates a script; (d) abstraction, by the deletion test; (f) test and check hygiene.

## 3. Baseline figures

These are the "before" figures for the overhaul steps. Sources: `.devcycle/research/audit-baseline.md` (sizes, journeys, newcomer test) and `.devcycle/research/audit-usage.md` (run records).

### Size

| Area | Files | Lines | Notes |
| --- | --- | --- | --- |
| All tracked | 835 | 150,859 | |
| scripts/ | 171 | 39,795 | 86 CLI scripts, 84 modules. Largest: doctor 3,920 (99 exports), hygiene-test-units 1,567, validate 1,552 (37 checks), drive-execution 1,334, dream 1,240 |
| hooks/ | 18 | 3,068 | block-destructive-git.mjs 1,203 |
| workflows/ | 4 | 1,425 | mechanical-sweep.js 534 |
| commands/ | 10 | 758 | cycle.md 191 of its 192-line ceiling |
| playbooks/ | 17 | 3,134 | learning-from-sessions.md 327 of its 327-line ceiling |
| references/ | 37 | 4,741 | 31 prose (4,003) and 6 JSON (738) |
| agents/ | 8 | 499 | |
| skills/ | 2 | 27 | |
| tests/ | 338 | 78,850 | unit 73,746; mod 1,149; fixtures 3,955. 5,341 tests, 2 min wall, 420 s CPU |
| docs/ | 210 | 15,293 | decisions log 6,147 lines (227 entries, 1,026 `budget:` lines); 168 machine-written ledger files |

### Context cost

| Figure | Value |
| --- | --- |
| Always-loaded cost | 1,001 tokens (offline estimate) |
| On invoke | cycle ~3.6k, continue ~3.2k, implementer ~1.6k, task-reviewer ~1.3k, on-device-driver ~1.1k tokens |
| Entry-point closures (refs only) | cycle 117,218 B; continue 92,998 B; executing-waves 135,454 B; receiving-review 132,416 B; planning-waves 77,343 B; learning-from-sessions 67,339 B |
| Task-reviewer whole-file reads per round | 78,664 B (not budgeted: the closure budget has no agents/ entry) |
| Reference reads | 197 whole-file, 34 section reads; 47 whole-file reads name one section |
| Settings | 17 keys; each kept in 5 hand copies, 8 command invocations and 1 contract fixture |

### Journeys (one traced path each)

| Journey | Files opened | Grep-touched | Scripts the prose invokes | Prose files the model reads | Prose hops restating a script | Instruction and script disagree |
| --- | --- | --- | --- | --- | --- | --- |
| Stage transition (brainstorm → planning → execution) | 16 | 8 | 21 | 8 | 9 | 2 |
| Wave commit | 12 | 5 | 16 | 6 | 8 | 3 |
| Learn loop | 11 | 4 | 7 | 4 | 7 | 2 |

### Newcomer test

| Task | Files opened | Places edited | What fails silently |
| --- | --- | --- | --- |
| Explain how a wave commits a task | 12 | 0 | First explanation 6 of 10 lines right. The playbook numbers gate before commit, the reverse of the script |
| Add a setting | 14 | 17 gate-forced files plus the reader (the repo's own list names 5) | No check proves the knob is read; config-changelog, the platform-notes knob count and roster order are unchecked |
| Add a stage | 14 | 9 gate-forced, 11 to work at runtime, about 17 for a complete stage | Run-record schema and `lessons.mjs` reject the new stage at runtime while every gate is green; plan-check, run-scope, workload-sensor, dream and doctor stage maps unchecked |

### Usage (294 run records, 2026-08-11 to 2026-12-19, one user)

| Figure | Value |
| --- | --- |
| Runs | 294 in 13 repos and 48 versions; 81% in two repos (devcycle 154, repo-A 85) |
| Stages reached | execution 267, planning 248, on-device 248 (144 skipped), branch-review 246, brainstorm 218, finish 163 (55%), scoping 26, diagnosis 21, audit 7, fast-path 4 |
| Short paths | fast-path 4 runs in 4 months; audit entry 8; routine and sweep 0 |
| Driven share | 171 of 267 execution runs (64%); 759 drive sessions; exits: handoff 598, stopped 116, budget 16 (all usage-limit waits) |
| Settings never changed | 4 model knobs `auto` in 287 of 288 headers; profile thorough 0 since October, lean 1; 10 of 17 settings never appear in a run header |
| Gate corrections | 151 `user-correction-at-gate` events, 74 at on-device |
| Spend | $1,215.9 agent cost since 2026-11-22; median run $10.52; branch review $375 (31%) |
| Learn loop | 0 promotions since 2026-10-07; of about 25 promoted lessons, 1 held |
| Command use in 7 weeks of transcripts | continue 2,262, cycle 228, write-issue 41, triage-issues 23, doctor 2, maintain 1, learn 1, review/verify/reconcile/onboard 0 |

## 4. Verdict tree

How to read a node: `Q` is the quality verdict, the highest severity of quality findings at or below the node. The braces name the criteria sets that judged it: `{ab}` instruction economy and one owner (L3, L3b), `{cd}` hard rules and abstraction (L4), `{f}` test and check hygiene (L5, L5b). A set missing from the braces was not checked at that node. `sound` means judged with no finding. `EP` is the earned-place word for the node itself, never computed from its children, with the lens that gave it. `disputed` prints both words. `(A12)` points to a ranked finding. Children of a node with no distinct verdict are not listed.

- **.** — Q medium {ab,cd,f} (A1–A34) · EP disputed: KEEP (L1: the P1 entry minted 294 runs in 13 repos) / SIMPLIFY (L3: the instruction layer as a whole loads whole files, A5)
  - **scripts/** — Q medium {cd,f}: god modules, crossed layers, copied facts (A7–A10, A46) · EP SIMPLIFY (L4: split into a CLI tier, lib/ and tools/, section 10)
    - **doctor.mjs** — Q medium {cd,f}: five jobs in 3,920 lines (A8) · EP SIMPLIFY (L4, L2b): split into corpus, analytics, render, issues
      - #renderReport — Q not checked · EP SIMPLIFY: three bulk sections are 90% of each report (A33)
      - #emitCandidates (depth-outlier) — Q not checked · EP SIMPLIFY: fires on 45–49% of sessions (A33)
      - #workloadAdjustedSteps, #matchableRuns — Q not checked · EP SIMPLIFY: 0 rows in all 6 reports (A24)
      - #formatReport — Q medium {f}: 12 tests assert only through dead code (A19) · EP REMOVE: main() never calls it (A19)
      - #toolCallsForDispatch — Q low {cd,f}: no caller (A19) · EP REMOVE (A19)
      - #outerLoop (resolved, turnaround) — Q not checked · EP REMOVE: keyed on a field no culprit carries (A44)
      - #compiledKnowledge — Q not checked · EP SIMPLIFY: contextCost is always null (A44)
      - #emitComplianceCandidates (C1) — Q low {c}: the hook enforces the MCP names (A44) · EP SIMPLIFY, keeping the bare tool names (A44)
      - #configDrift — Q not checked · EP KEEP (L2b): 41 changelog records, two prose callers
      - sensor-inactive and mod-inactive detectors — Q not checked · EP KEEP (L2b): sensor-inactive fired in 6–60 sessions per report
      - export surface (99 exports) — Q not checked · EP SIMPLIFY (L2): 74 test-only, 6 imported by nothing (A19, Leads)
    - **dream.mjs** — Q low {ab,f}: hand-kept subcommand list, 30% comments (A54) · EP disputed: SIMPLIFY (L1, L2: the learn loop, A11) / KEEP (L4: learn hub, layered hub → leaves)
      - #HANDLERS — Q not checked · EP KEEP (L2b): all 20 subcommands have a live prose caller
      - #SUBCOMMANDS — Q low {b,f} (A54) · EP CONSOLIDATE with #HANDLERS (A54)
      - planCorpus excludeSelf, `--run-checks` on `--plan`, test-only manifest fields — Q not checked · EP REMOVE (A54)
    - **promotions.mjs, lessons.mjs, lesson-match.mjs, reinforcement-policy.mjs, routing-advisories.mjs, impact-ledger.mjs, learn-report.mjs, journal.mjs** — Q low {cd}: non-atomic store writes, diverging culprit grammar, copied runs-dir root (A41, A46) · EP SIMPLIFY (L1, L2: cut what nothing feeds, A11)
    - **verification.mjs** — Q not checked · EP KEEP as owner of the recurrence verdicts (A23); its resolved-in consumer REMOVE (A44)
    - **validate.mjs** — Q medium {cd,f}: 37 checks in one block (A9); walks ignored files (A15) · EP KEEP (L2, L5: checks import the owners they check)
      - checks 15, 28, 33 (budget ratchet, log mirror, gate-rule globs) — Q medium {f} (A1) · EP SIMPLIFY; 28 and 33 CONSOLIDATE away (A1)
      - checks 16, 26 — Q sound {b,f} · EP KEEP (L2, L5): 16 only reserves a number; 26 imports citation-grammar
      - checks 20, 21 — Q low {cd} for 20: only greps for two words (A12) · EP KEEP (L2): 20 is history-inspector's only guard; 21 guards the release path
      - checks 1–5, 10, 12–14, 18, 22–24, 27, 29–32, 34–37 — Q sound {f} · EP KEEP (L2, L5): each guards a runtime owner
      - checks 8, 17 — Q sound {f} · EP WATCH (L5): naming style; a command-count literal raised 7→10 that never blocked
      - #fences — Q medium {f} (A15) · EP not checked
    - **budget-decisions.mjs** — Q medium {f} (A1) · EP SIMPLIFY: goes with check 28 (A1)
    - **drive-execution.mjs** — Q low {cd}: unreachable dollar cap; private transcript path (A42, A7) · EP KEEP (L1, L4: 171 of 267 execution runs driven); WATCH size (L4)
      - #judge, #walk — Q not checked · EP KEEP (L2b): every exit path has live evidence in 759 drive rows
      - #endRuleOf (valve exit) — Q not checked · EP WATCH (L2b, 2027-03-19)
      - Windows stop path, classifyTrackedChanges, D5 token refusal — Q not checked · EP KEEP (L2b)
      - `--max-usd` — Q not checked · EP SIMPLIFY: wire it or drop it (A42)
    - **wave-setup.mjs** — Q medium {cd}: #taskPosition is a second spec of resume.md's table (A25) · EP KEEP (composes resume at execution); #RETRY_CAP owner, SETTLED_REASONS copy CONSOLIDATE (A46)
    - **task-intake.mjs, task-verdict.mjs** — Q low {cd}: redeclare RETRY_CAP (A46) · EP KEEP (L5: task-intake runs both evidence lints)
    - **drive-signal.mjs#STOP_REASONS** — Q low {cd}: unexported, copied five times (A46) · EP CONSOLIDATE (A46)
    - **task-files.mjs** — Q medium {cd} (A13) · EP KEEP the seam, rename and move (L4: 28 importers)
      - #parseDispatchMap — Q medium {cd}: anchors on the first heading, phantom wave (A13) · EP CONSOLIDATE with plan-stats, plan-bench-corpus, brief-completeness-check (A13)
    - **plan-stats.mjs** — Q medium {cd}: works around the parser owner (A13) · EP CONSOLIDATE (A13)
    - **plan-strategy.mjs** — Q not checked · EP SIMPLIFY (L1): grouped, delegated and status-quo arms unused (A29)
    - **plan-bench.mjs, plan-bench-pass.mjs, plan-bench-score.mjs, plan-bench-corpus.mjs, cost-model-fit.mjs** — Q not checked (Leads) · EP disputed: REMOVE (L2) / SIMPLIFY by moving out of scripts/ (L1) (A20)
    - **plan-check.mjs** — Q low {ab}: a stage-list copy (A31) · EP not checked (Leads: the gate failed 148 of 242 runs)
    - **contract-staleness-check.mjs** — Q low {f} · EP CONSOLIDATE into self-dev-check (A39)
    - **self-dev-check.mjs, cycle-format.mjs** — Q not checked · EP KEEP (L1, L2): the stale-cache guard (#237) and the format migrations that carry P3
    - **run-record.mjs** — Q low {cd}: diverging culprit grammar, copied root (A46) · EP KEEP #validate (L4: 25 importers, used by check 13)
    - **depth-probe.mjs, dispatch-health.mjs, dispatch-cost.mjs, run-transcripts.mjs** — Q medium {cd}: transcript layout built six times (A7) · EP CONSOLIDATE into a transcript adapter (A7)
    - **model-policy.mjs** — Q low {cd}: imports plan-assemble for a hash (A10) · EP KEEP (L4: data owns, prose renders, check binds)
    - **model-pool.mjs** — Q not checked · EP follows A27 (Leads)
    - **resolve-knobs.mjs#ROSTER** — Q medium {ab}: "the fifth hand-kept copy" (A4) · EP CONSOLIDATE with config.md, plugin.json, docs (A4)
    - **hygiene-*.mjs (12 files)** — Q low {cd}: the only import cycle (A10) · EP disputed: WATCH (L1, L2: 0 sweep rows) / KEEP as a domain folder (L4)
      - hygiene-test-units.mjs — Q low {cd} (A34) · EP WATCH (L2b, L4, 2027-03-19)
      - hygiene-sweep.mjs#CHURN_WINDOW — Q low {c}: two owners claimed (A46) · EP CONSOLIDATE (A46)
    - **pr-review-post.mjs, pr-diff-anchor.mjs** — Q not checked · EP SIMPLIFY to one PR comment (A52)
    - **issue-intake.mjs, pr-review-intake.mjs#defaultRedactRunner** — Q low {cd}: byte-identical (A46) · EP CONSOLIDATE (A46)
    - **xref-check.mjs** — Q low {f}: a second parser for check 4 (A45) · EP CONSOLIDATE into validate (A45)
    - **citation-grammar.mjs, duplication-check.mjs, context-report.mjs** — Q low {cd}: five differing surface-directory lists (A46) · EP KEEP duplication-check, WATCH its scope (L5)
    - **shell-words.mjs** — Q low {cd} · EP WATCH (A56)
    - **risk-calibration.mjs, refresh-observed-models.mjs, release-scope.mjs** — Q not checked · EP KEEP (L2): each feeds a guard or the release skill
    - **routing-bar.mjs** — Q not checked · EP WATCH (L2, 2027-03-19)
    - **temp-dir.mjs, temp-dir-check.mjs, redaction-check.mjs** — Q sound {f} · EP KEEP (L2, L5): #257 leak incident; public repo
    - **cli-flags, is-main, atomic-write, jsonl, md-field, stamp** — Q sound {cd} · EP KEEP (L4): the existing core, 16–63 importers each
    - **depth-bands.mjs and the Node-free leaves** — Q sound {cd} · EP KEEP (L4): the closure is pinned by a test
  - **commands/** — Q medium {ab,cd} · EP KEEP (L4: thin commands holds with an adjustment)
    - **cycle.md** — Q medium {ab}: reads config.md whole for the resolver (A5); its stage enum is not the single source it claims (A31) · EP KEEP (L1: 228 invocations in 7 weeks)
      - #Resolve-knobs block — forced copy (platform) · EP CONSOLIDATE delivery (A4)
      - #preflight (contract-staleness-check) — EP CONSOLIDATE (A39)
    - **continue.md** — Q medium {ab,cd}: a hand-run resume sequence (A6); Drive mode loads on every resume (A5) · EP KEEP (L1: 2,262 invocations; resume is the normal path)
    - **stop.md** — Q not checked · EP KEEP (L1: 20 stop records in 5 repos)
    - **review.md** — Q low {ab}: `$ARGUMENTS` in grammar prose (A50) · EP KEEP (L1: its engine is also the audit stage's)
    - **maintain.md** — Q low {ab} (A50) · EP CONSOLIDATE with review's assessment mode (A34)
    - **learn.md** — Q not checked · EP SIMPLIFY (A11)
    - **verify.md** — Q low {ab} (A50) · EP WATCH (L1, 2027-03-01)
    - **reconcile.md** — Q not checked · EP WATCH (L1, 2027-03-01)
    - **onboard.md** — Q not checked · EP WATCH (L1, 2027-03-01)
    - **doctor.md** — Q not checked · EP KEEP (L1: P7's measuring tool)
  - **playbooks/** — Q medium {ab,cd} · EP KEEP (L4: one playbook per stage holds with an adjustment)
    - **executing-waves.md** — Q medium {ab}: narrates task-commit (A32); reads delegation.md whole (A5); restated rules (A48) · EP KEEP (L1: stage reached by 267 runs)
    - **planning-waves.md** — Q low {ab} (A48) · EP KEEP (L1: 248 runs)
      - #budget ask — EP REMOVE (A38)
    - **reviewing-code.md** — Q low {ab}: owns a write ban others restate (A48) · EP KEEP (L1)
    - **reviewing-the-branch.md** — Q medium {ab}: counts review rounds by hand (A32) · EP KEEP (L1: the "reviewed" in P1)
    - **finishing-the-cycle.md** — Q medium {ab,cd}: push decision in prose (A18); privacy screen narration (A32); hard-coded commit format (A17) · EP KEEP (L1: 163 runs)
    - **verifying-on-device.md** — Q medium {ab}: reads a `Depth:` line that no longer exists (A21) · EP KEEP (L1: on-device stage)
    - **learning-from-sessions.md** — Q medium {ab}: drifted verdict list (A23); shell chain (A32) · EP SIMPLIFY (A11)
    - **profiling-sessions.md** — Q medium {ab}: issue flow contradicts write-issue (A22) · EP KEEP (L1: doctor)
    - **maintaining-the-repo.md** — Q medium {ab}: reads hygiene-sweeps.md whole (A5) · EP CONSOLIDATE (A34)
    - **receiving-review.md** — Q low {ab} (A48, A50) · EP WATCH (L1, with reconcile)
    - **scoping-the-request.md** — Q low {ab}: anti-laziness table (A51) · EP KEEP (L1: 21 entries)
    - **sweeping-mechanical-changes.md** — Q low {ab} (A50) · EP REMOVE (A26)
    - **taking-the-fast-path.md** — Q medium {ab}: hard-coded commit format (A17) · EP WATCH (L1, 2027-02-15)
    - **writing-the-findings-document.md** — Q low {ab} (A48) · EP SIMPLIFY its PR write-back (A52)
    - **writing-issues.md, onboarding-a-repo.md** — Q sound {ab} · EP KEEP (L1: write-issue 41 invocations); onboarding follows onboard's WATCH
    - **triaging-issues.md** — Q low {ab}: untrusted-content rule without its owner (A48) · EP KEEP (L1)
  - **references/** — Q medium {ab,cd} · EP SIMPLIFY (L4: data and prose are not separated)
    - **config.md** — Q medium {ab,cd}: roster copy, resolver restated (A4); profile rows contradict the engine (A28); read whole by 7 commands (A5) · EP SIMPLIFY (L1, L2)
    - **resume.md** — Q medium {ab,cd}: table copies wave-setup (A25); read whole for a scripted check (A6) · EP CONSOLIDATE (A25)
    - **delegation.md** — Q medium {ab}: read whole per session and per review round (A5, A3) · EP SIMPLIFY (L3)
    - **ledger.md** — Q medium {ab}: its gate rule restated in 22 files; read whole at triage (A30) · EP KEEP as owner
    - **model-routing.md** — Q medium {ab}: prose for arithmetic scripts do (A5) · EP SIMPLIFY (L3)
    - **commit-convention.md** — Q medium {ab}: five contradicting copies (A17) · EP KEEP as owner
    - **stage-log.md, abstraction-and-strengths.md** — Q low {ab} (A5) · EP SIMPLIFY (L3b)
    - **hygiene-sweeps.md** — Q medium {ab,cd} (A5, A46) · EP SIMPLIFY (L3b)
    - **drive.md** — Q low {ab,cd} (A32, A46) · EP KEEP (L3: disclosed one section at a time)
    - **handoff.md** — Q low {ab} (A51) · EP KEEP (L3: single owner of the await gate and clear rule)
    - **findings.md, output.md, loops.md, checklist.md, platform-sources.md, reinforcement-policy.md, review-comments.md, brainstorm-research.md** — Q sound or low {ab} (checklist: A51) · EP KEEP (L3, L3b: single owners)
    - **assessment.md, brainstorm-ticket.md, plan-task-format.md, quality-criteria.md, sweep-execution.md, delegated-planning.md, first-run-config.md** — Q sound {ab} · EP KEEP (L3b); sweep-execution goes with A26, delegated-planning shrinks with A29
    - **impact-scoring.md** — Q sound {ab} · EP WATCH (L3b)
    - **README.md** — Q low {ab}: false mirror claim (A49) · EP KEEP
    - **stages.json** — Q medium {ab}: stage-enum copy (A31); execution note points at a copied table (A25) · EP KEEP (L1: stage dispatch as data)
      - #sweep — EP REMOVE (A26)
      - #fast-path (and the routine tier) — EP WATCH (L1, 2027-02-15)
      - #receiving-review — EP WATCH (L1, 2027-03-01)
    - **culprits.json, hygiene-sweeps.json, model-policy.json, model-tiers.json, platform-sources.json** — Q low {cd}: data inside the prose folder (section 10) · EP KEEP, move to data/
  - **.claude-plugin/plugin.json (settings)** — Q medium {ab}: the roster is kept by hand six times (A4); children not checked for quality · EP SIMPLIFY (L1: 17 settings, 10 never recorded)
    - profile — EP SIMPLIFY (A28)
    - gitPolicy, docTrackingPolicy — EP KEEP (L1: P6 names both)
    - implementerModel, taskReviewerModel, walkthroughModel, branchReviewModel — EP CONSOLIDATE or REMOVE (A27)
    - planningStrategy — EP SIMPLIFY (A29)
    - planningBudgetUSD — EP REMOVE (A38)
    - onDeviceGate, executionMode — EP KEEP (L1)
    - learnStalenessSessions, learnStalenessDays, learnSessionCap — EP CONSOLIDATE (A53)
    - driveWatch, drivePlugins, handoffNotification — EP WATCH (L1, 2027-03-01)
  - **hooks/** — Q medium {cd,f}: the git guard covers 4 of 7 Bash agents (A12) · EP KEEP (L2, L4)
    - **block-destructive-git.mjs** — Q medium {cd,f} (A12, A43) · EP KEEP (L2, L4: data-loss guard; prose alone failed in #165, #235)
      - #GUARDED_AGENT_TYPES — EP CONSOLIDATE (A12)
      - #substitutionTripwire — Q low {f} (A43) · EP KEEP (L2: the problem is precision)
      - #jobs-pids rule — EP KEEP (L2, defended)
    - **stop-guard.mjs** — Q sound {cd} · EP WATCH (L2, 2027-03-19)
    - **block-main-thread-browser.mjs, answer-recorder.mjs, leftover-sensor.mjs, process-sensor.mjs** — Q sound {cd} · EP KEEP (L2)
    - **workload-sensor.mjs** — Q low {ab}: stage-subset copy (A31) · EP KEEP (L2: 3,213 workload rows)
    - **dispatch-sensor.mjs** — Q not checked (Leads) · EP KEEP (L2: 6,044 agent-depth rows)
    - **devcycle-mod.mjs** — Q not checked · EP KEEP (L4); v1 progress format WATCH (L2b, after 2027-01-26)
    - **lib/run-scope.mjs** — Q medium {ab}: a stage list that differs (A31) · EP not checked
    - **lib/poll-guard.mjs** — Q low {cd}: a third shell tokenizer (A56) · EP not checked
  - **tests/** — Q medium {f} · EP KEEP (L4: mirrored tests largely hold)
    - **unit/golden-path.test.mjs** — Q medium {f}: pins sentences and tombstones (A2) · EP SIMPLIFY (L5)
    - **unit/validate.test.mjs** — Q medium {f}: copies the working tree 11 times (A15) · EP not checked
    - **unit/doctor.test.mjs, unit/doctor-report.test.mjs** — Q medium {f}: overwrite a real file in the home directory (A14); dead-path and repeated tests (A19, A47) · EP KEEP the behavioural clusters (L5b)
    - **unit/dream.test.mjs** — Q low {f} (A47, A55) · EP WATCH the mining clusters (L5b); KEEP the match and lesson cluster
    - **unit/block-destructive-git.test.mjs** — Q low {f} (A43) · EP KEEP (L5: 75 tests spawn the real hook)
    - **unit/risk-calibration.test.mjs** — Q low {f} (A36) · EP SIMPLIFY
    - **unit/review-assessment.test.mjs#all-hops** — Q low {f} (A1) · EP CONSOLIDATE into check 15 (A1)
    - **unit resume cluster (resume-check, find-state-files, spec-claims, cycle-format)** — Q sound {f} · EP KEEP (L5)
    - **mod/ (band, guard, meter, observer, notify)** — Q sound {f} (L5-F04 refuted) · EP KEEP (L5)
    - **fixtures/*budget*.json, fixtures/gate-rules.json** — Q medium {f} (A1) · EP SIMPLIFY; gate-rules budget rules CONSOLIDATE (A1)
    - **fixtures/run-record.schema.json** — Q low {ab,cd}: copies of stage enums and stop reasons (A31, A46) · EP KEEP (L2: owner for check 13)
  - **.github/workflows/** — Q medium {f} · EP KEEP (L5)
    - **validate.yml** — Q low {f}: one failure skips tests and the secret scan (A35) · EP KEEP (L5: plugin-load, ci gate); commit-convention job WATCH
    - **bump-version.yml** — Q medium {f}: the release cannot be re-run (A16) · EP KEEP (L2: check 21 guards its push)
    - **canary.yml#golden_path** — Q low {f} · EP REMOVE (A37)
    - **back-merge.yml** — Q sound {f} · EP KEEP (L5: fork-PR lookup tested by replay)
  - **docs/** — Q low {ab}: mirrors and restatements drift (A49) · EP not checked as a whole
    - **decisions/README.md** — Q not checked (Leads) · EP SIMPLIFY its budget mirror (A1)
    - **playbooks/*/README.md, design/README.md, configuration/README.md, pipeline/README.md** — Q low {ab} (A49, A4) · EP CONSOLIDATE (L3, L3b)
    - **platform-notes.md** — Q low {ab}: a stale pin and a drifted options list (A49, A4) · EP SIMPLIFY (L2)
    - **platform-assumptions/** — Q low {ab} (A49) · EP KEEP (L3b)
    - **devcycle/ (promotions, maintenance-findings, lessons)** — Q not checked · EP not checked (the store over-counts, section 8)
  - **agents/** — Q medium {ab,cd,f} · EP KEEP (L1)
    - **task-reviewer.md** — Q medium {ab}: about 79 KB of whole-file reads per round (A3) · EP KEEP (L1: 2,454 verdicts, 243 fail)
    - **red-team-reviewer.md** — Q medium {ab}: a stale standalone mode (A3) · EP KEEP (L1: the live branch-review engine, $269.6)
    - **implementer.md** — Q low {ab} (A48) · EP KEEP (L1)
    - **history-inspector.md** — Q medium {cd,f}: Bash without the git guard (A12) · EP not checked; dispatched only at thorough (A28)
    - **plan-drafter.md** — Q medium {cd,f} (A12) · EP SIMPLIFY with A29 (2 cost rows)
    - **on-device-driver.md** — Q medium {f} (A12) · EP KEEP (L1: hook-enforced browser owner)
    - **spec-reviewer.md** — Q low {ab}: reads model-routing for a choice it cannot act on (A5) · EP KEEP (L1: 160 of 170 reviews found issues)
    - **researcher.md** — Q not checked · EP WATCH (L1, 2027-02-15)
  - **skills/** — Q sound {ab} · EP KEEP (L1, L3: P8's most-used tools; pointers one level deep)
  - **workflows/** — Q low {cd} · EP SIMPLIFY (only lib/ remains once the sweep goes)
    - **mechanical-sweep.js** — Q sound {cd} · EP REMOVE (A26)
    - **lib/agent-cli.js** — Q not checked · EP KEEP (refutation: a shared runtime library for drive-execution and drive-surface)
    - **lib/platform.js** — Q low {cd}: core placed under one feature (A10) · EP KEEP (L4: deletion test) and CONSOLIDATE its placement (A10)
    - **lib/result-store.js** — Q low {cd} (A10) · EP SIMPLIFY
  - **README.md, CONTRIBUTING.md** — Q low {ab}: restate owned rules (A49) · EP not checked
  - **.claude/CLAUDE.md** — Q low {ab}: a citation gloss (A49) · EP KEEP (L3)
  - **types/** — Q sound {cd} · EP KEEP (L4: named by the plugin manifest)

## 5. Ranked findings

Ordered by Impact, then Severity, then Priority (`references/findings.md` § Ordering). Every finding was checked by a refutation reader. "Verified" means the reader confirmed it. "Corrected" names the detail the reader fixed, and the text below already uses the corrected figure. Each REMOVE and CONSOLIDATE lists the five earned-place points: (1) promise served, (2) evidence of need, (3) simpler or built-in route, (4) proportion, (5) the test that fails without it.

### Impact high

#### A1. Every budget-ceiling move needs a fixture edit and a decision-log line, and two checks police the copies
- **Severity:** medium · **Earned place:** SIMPLIFY; CONSOLIDATE for check 33, the gate-rules budget rules and the all-hops unit test
- **Impact:** high. Every restructure step moves instruction bytes, and each move, up or down, costs a fixture edit plus a `budget:` line.
- **Priority:** S–M, first. The restructure slices rest on it.
- **Locations:** `scripts/validate.mjs:103-106`, `scripts/validate.mjs:874`, `scripts/validate.mjs:911`, `scripts/validate.mjs:1447-1472`, `scripts/validate.mjs:1539-1543`, `scripts/budget-decisions.mjs`, `tests/fixtures/context-budget.json:24`, `tests/fixtures/surface-budget.json:6-7`, `tests/fixtures/gate-rules.json:4`, `tests/unit/review-assessment.test.mjs:80-90`, `docs/decisions/README.md`
- **What's wrong:** Each fixture stores the exact measured size (fast-path 58,965 of 58,965 B). Growing by 1 byte fails, and a cut larger than max(1%, 256 B) also fails until the fixture is lowered. Check 28 then demands a matching `budget:` line in the decision log. Check 33 keeps gate-rules.json's globs equal to sets validate.mjs already owns. A unit test gates all-hops ceilings that validate.mjs says are never gated.
- **Why:** The ratchet works in both directions, and each figure lives in three places (fixture, log, gate rules) held together by checks of checks.
- **Evidence:** Since 2026-10-01, 76 of 243 commits touched a budget fixture and 91 touched the log. 137 of 227 log entries carry budget lines: 1,026 lines, 17% of the log. The retired budgetFixtures plan leg failed 359 times in November. The gateRules leg has failed 0 times in 242 gate runs since 2026-11-28.
- **Measured against:** P7; `CONTRIBUTING.md` § One owner per concept; criterion (f), no checks of checks.
- **How to fix:** Keep one-way growth ceilings, regenerated by a script. Require a decision line only for a raise. Drop the log mirror, check 28, check 33 and the 3 budget gate rules. Fold the all-hops test into check 15 or drop it.
- **Earned place:** (1) P7, but only the growth arm serves it. (2) No need shown for the lower-on-cut rule or the per-move log line; the gateRules leg has never failed. (3) context-report and always-on-cost already diff against the PR base with no stored figure; the glob sets can be exported from one module. (4) A trim costs a fixture edit plus a log entry; 1,026 log lines. (5) budget-decisions.test.mjs, gate-rules-check.test.mjs, validate.test.mjs; without checks 28 and 33, check 15 still fails every unreviewed raise.
- **From:** L2-F01, L5-F01, L5-F02, L5-F12 · **Refutation:** corrected: L2-F01's "39 of 50 commits" is 39 fixture-touching commits since 2026-11-19 out of 117 (103 non-merge); of the last 50 commits, 21 touch a fixture.

#### A2. golden-path pins sentences, not behaviour
- **Severity:** medium · **Earned place:** SIMPLIFY
- **Impact:** high. Every instruction rewrite in #602–#607 breaks sentence pins. The file also pins the sweep 14 times and the finish push sentence.
- **Priority:** M; before any instruction restructure.
- **Locations:** `tests/unit/golden-path.test.mjs:494`, `:553`, `:562`, `:572`, `:521`, `:1136`, `:1186`, `:1393-2024`, `:2613`, `:2829`, `:2839`; `tests/unit/doctor-report.test.mjs:1478`, `:1835`, `:2641`; `CONTRIBUTING.md:19-23`
- **What's wrong:** About 45 "harvested" tests assert whole sentences verbatim. Tombstone tests assert that removed words stay gone. A ~600-line prose classifier carries its own tests and allowlist-staleness tests. doctor-report.test.mjs pins a playbook sentence, pins gate order by `indexOf`, and tests repoShape only against the live repo, where `.github/claude-code/package.json` already makes a second manifest.
- **Why:** The pins prove an instruction is present, not obeyed; `CONTRIBUTING.md:19-23` concedes the file proves no behaviour. A reflow fails them. The learn loop recorded the culprit `novel:golden-path-prose-regex-fragile-to-reflow` and retired it, yet the pins remain.
- **Evidence:** 3,121 lines, 186 tests; changed in 48 of 243 commits since 2026-10-01. The gate rule the classifier guards is used (151 correction events), so the need is real but the form is not.
- **Measured against:** criterion (f); `CONTRIBUTING.md` § The golden-path fixture.
- **How to fix:** Pin structural anchors (the section exists, the owner is cited, the script is invoked). Drop the tombstones. Drive repoShape with a fixture tree. Keep the writer↔parser round-trips at `doctor-report.test.mjs:1808` and `:2377`.
- **From:** L5-F03, L5b-F09 · **Refutation:** verified.

#### A3. Agents read whole playbooks and references on every dispatch
- **Severity:** medium (set by refutation: the finding measures cost only, not what the agents actually read) · **Earned place:** SIMPLIFY
- **Impact:** high. A recurring cost on the second most frequent dispatch, every review round.
- **Priority:** S.
- **Locations:** `agents/task-reviewer.md:22`, `:29`, `:36`, `:49`, `:73`, `:79`, `:84`; `agents/red-team-reviewer.md:9`, `:16`, `:24-26`; `playbooks/reviewing-code.md:148`, `:171`; `tests/fixtures/context-budget.json`; `references/README.md:61`
- **What's wrong:** Each task-reviewer dispatch, every round, reads executing-waves.md, reviewing-code.md, delegation.md, evidence.md and findings.md whole (78,664 B, about 20k tokens) to find a few lines in each, and executing-waves.md sends it on to delegation.md. red-team-reviewer opens with an identity ("You review one implementer's diff…") and a standalone mode no dispatch site uses; its only dispatchers are the lens and refutation sites in reviewing-code.md. It is told to read executing-waves.md and reviewing-code.md for that mode.
- **Why:** The closure budget has no agents/ entry, and `references/README.md:61` exempts agents from the citation-grammar check, so these reads are never measured.
- **Evidence:** 342 task-reviewer runs recorded (`hooks/block-main-thread-browser.mjs:51`); 2,454 verdicts in the run records.
- **Measured against:** criterion (a); Anthropic skill-authoring guidance (concise, progressive disclosure one level deep); `references/README.md` § Citation grammar.
- **How to fix:** Give each agent its payload by section read or in the brief. Drop red-team's standalone mode. Add agents/ to the closure budget.
- **From:** L3-F01, L3-F02 · **Refutation:** verified; L3-F01's severity lowered from high to medium by the refutation reader.

#### A4. The settings roster is kept by hand in six places, and the resolver block in eight commands
- **Severity:** medium · **Earned place:** CONSOLIDATE (config.md table, docs tables, platform-notes list and ROSTER into plugin.json `userConfig`)
- **Impact:** high. Every settings change in #600 and later pays 17 or more files today.
- **Priority:** M; after the settings prune (A27, A28, A38) so fewer keys move.
- **Locations:** `references/config.md:12-30`, `:74-77`, `:195`; `scripts/resolve-knobs.mjs:6`, `:19-35`; `.claude-plugin/plugin.json` (`userConfig`); `docs/configuration/README.md:62-78`; `docs/design/README.md:261-264`; `docs/platform-notes.md:102`, `:425-428`; `commands/cycle.md:33-50` and seven other commands
- **What's wrong:** config.md admits five hand-kept copies. platform-notes.md holds a sixth: its list of options-bearing knobs still names reviewDepth, omits planningStrategy and says "eight" where `:102` says "nine". design §7 lacks the comma-pool form config.md allows. The 17-line resolver block is copied into 8 commands. `config.md:12-30` restates the resolution order that resolve-knobs.mjs executes.
- **Why:** No copy is generated. golden-path checks only that key sets match, so values drift.
- **Evidence:** Retiring one knob (#641) touched 49 files, 8 of them commands. The newcomer test needed 17 gate-forced files to add a setting, where the repo names 5.
- **Measured against:** P6; `CONTRIBUTING.md` § One owner per concept; criterion (c).
- **How to fix:** Treat plugin.json `userConfig` as the owner. Render config.md's table, the docs tables and ROSTER from it, or check them value for value. Replace the resolution-order prose with a pointer to resolve-knobs.mjs. The command invocation stays, because the platform forces it. Probe whether `${user_config.KEY}` in hook commands (`docs/platform-notes.md:30-31`) offers a single delivery point.
- **Earned place:** (1) P6, policy from settings. (2) #641's 49 files; 17 files per new setting; drift already in design §7 and platform-notes. (3) One owner plus generated copies; the platform forces only plugin.json and the command text. (4) Six hand copies and 136 duplicated command lines for 17 keys. (5) golden-path C6 parity, resolve-knobs.test.mjs (six tests pin "17 shipped knobs"), validate check 29.
- **From:** L3-F12, L1-F13, L3b-F18, L2-F07 · **Refutation:** corrected (L1-F13): each entry point loads only its own 17-line copy; the 136 lines are a maintenance cost, not a per-entry load.

#### A5. Commands and playbooks load whole references to use one section
- **Severity:** medium · **Earned place:** SIMPLIFY
- **Impact:** high. A recurring context cost on cycle, continue and execution, the hot paths.
- **Priority:** M.
- **Locations:** `references/README.md:47`; `commands/cycle.md:30`, `commands/learn.md:10`, `commands/reconcile.md:13`, `commands/verify.md:12`, `commands/onboard.md:15`, `commands/review.md:40`, `commands/maintain.md:26`; `commands/continue.md:18-40`, `:71`; `playbooks/executing-waves.md:5`, `:8`, `:10`; `playbooks/maintaining-the-repo.md:51`, `:67`; `references/delegation.md:79`, `:138-140`, `:206-213`; `references/model-routing.md:12-62`, `:96`, `:110`; `references/hygiene-sweeps.md:160-176`; `references/stage-log.md:28-29`; `references/abstraction-and-strengths.md:55-78`
- **What's wrong:** There are 197 whole-file reference reads against 34 section reads, and 47 whole-file reads name a single `§`. Seven commands load config.md (14,359 B) to run a resolver whose section read prints 3,103 B. executing-waves.md reads delegation.md (229 lines) whole each session, measurement narrative included. model-routing.md (10,543 B), read at 8 sites, describes arithmetic that scripts perform ("Nothing runs model-pool.mjs by hand"). maintain reads hygiene-sweeps.md (22,677 B) whole for three sections. Five playbooks read stage-log.md whole for one row each; it still says "under either engine". continue.md's Drive mode (1,928 B) loads on every interactive resume. abstraction-and-strengths.md spends 24 lines arguing a three-sentence rule.
- **Why:** The section-read form exists (`read-section.mjs`), but most citations predate it.
- **Measured against:** criterion (a); Anthropic progressive-disclosure guidance; `references/README.md` § Citation grammar.
- **How to fix:** Use section reads for single-section citations. Move Drive mode into a drive.md section. Move narrative into docs/decisions. Trim the Strengths argument; reviewing-code.md still needs the file's Abstraction section.
- **From:** L3-F14, L3-F03, L3-F06, L3-F08, L3-F24, L3b-F07, L3b-F14, L3b-F17 · **Refutation:** corrected: execution also needs delegation.md § Read discipline and § One Bash call per response, not only the three sections L3-F06 named; the Drive mode section is 1,928 B, not 2.4 KB; there are 34 section reads, not 33. Earlier findings M19, wholesale-context-load-cc69c6ba and -ea00cec5 hold.

#### A6. Resume outside execution is a prose sequence the model runs by hand
- **Severity:** medium · **Earned place:** SIMPLIFY
- **Impact:** high. continue is the hot path: 2,262 invocations in 7 weeks, and 238 runs span 6 or more sessions.
- **Priority:** M.
- **Locations:** `commands/continue.md:41-117`, `:50-51`, `:120-124`; `references/resume.md`; `scripts/resume-check.mjs:96`, `:223`; `scripts/wave-setup.mjs:484`
- **What's wrong:** At execution, wave-setup.mjs runs the ownership check, resume-check, knob compare, branch check and depth probe in one call. For every other stage the model sequences the same steps from prose. Step 2 reads all of resume.md (23,431 B, 320 lines) to do by hand the ownership check that resume-check.mjs's ownershipOf performs one step later.
- **Why:** The composition was built for execution only. The always-loaded command carries the rest as prose with no executable form.
- **Measured against:** criterion (c); Anthropic guidance, prefer scripts for deterministic operations.
- **How to fix:** Extend wave-setup's composition into a stage-agnostic resume script, and shrink the command to invoking it. Keep the ownership check before the run-record append.
- **From:** L4-F24, L3-F04 · **Refutation:** verified.

#### A7. No module owns the Claude Code transcript layout
- **Severity:** medium · **Earned place:** CONSOLIDATE (depth-probe, dispatch-health, dispatch-cost, doctor, drive-execution, run-transcripts into one adapter)
- **Impact:** high. A precondition for the doctor split (A8) and for #603.
- **Priority:** M; before A8.
- **Locations:** `scripts/depth-probe.mjs:74`, `:80`, `:207`; `scripts/dispatch-health.mjs:98`, `:200`, `:417`; `scripts/dispatch-cost.mjs:75`; `scripts/doctor.mjs:1763-1768`; `scripts/drive-execution.mjs:491-497`; `scripts/run-transcripts.mjs:6`
- **What's wrong:** The undocumented `<slug>/<session>/subagents/agent-<id>.jsonl` path is built separately in six modules, and only drive-execution knows `subagents/workflows/<run>/`. depth-probe owns claudeProjectsDir and findTranscriptFiles, so dream, plan-bench and run-transcripts import the depth CLI module and its 17-file closure to find a folder.
- **Why:** A volatile platform dependency with no owner.
- **Measured against:** criterion (d), volatility isolation and dependency direction.
- **How to fix:** Extract a transcript adapter (section 10, `lib/core/claude/`) and import it everywhere.
- **Earned place:** (1) P7 and P5: cost measurement and drive accounting read transcripts. (2) One Claude Code layout change edits up to six modules; `CONTRIBUTING.md:229-230` already points authors at the wrong module (earlier docs-drift-9e797048 holds). (3) One adapter module. (4) A small module replaces six path builders. (5) The depth-probe and dispatch-health tests exercise the paths; none pins one owner.
- **From:** L4-F09 · **Refutation:** corrected: dispatch-health.mjs:13 also imports contextDepth and lastUsageOf from depth-probe, so it does not import it only to find a folder.

#### A8. doctor.mjs holds five jobs in 3,920 lines, and learn and plan import it to read a transcript
- **Severity:** medium · **Earned place:** SIMPLIFY
- **Impact:** high. Unblocks #603 and shrinks learn's and plan's import closures.
- **Priority:** L; after A7, A19 and A14.
- **Locations:** `scripts/doctor.mjs:27`, `:34`, `:476-2612`, `:977`, `:1256`, `:1764`, `:1773`, `:1880`, `:1922`, `:2686`, `:3026`, `:3710-3910`; importers `scripts/dream.mjs:13`, `scripts/plan-stats.mjs:20`, `scripts/plan-bench-score.mjs:6`, `scripts/refresh-observed-models.mjs:23`, `scripts/cost-model-fit.mjs:17`, `scripts/learn-report.mjs:5`
- **What's wrong:** 99 exports and a 42-file, 10.5k-line import closure over five jobs: a corpus library, analytics tables, report rendering, the gh outer loop with issue drafting, and a CLI that multiplexes `--drift`, `--depth`, `--issue-body` and `--json`. Six scripts import it only for the corpus layer, two of them only for `median`.
- **Why:** The corpus layer never got its own module. Deletion test: the corpus-reading complexity would reappear in all six callers (a real seam), but rendering and issue code never reach them.
- **Evidence:** 50 commits in 6 months, the most of any script. Earlier audits flagged it four times (god-module-a5198af0, -dbfdbdbe, M17, A-M5), and it grew from 3,313 to 3,920 lines since.
- **Measured against:** criterion (d).
- **How to fix:** Split into a corpus reader, analytics, a renderer and an issue drafter (section 10).
- **From:** L4-F01 · **Refutation:** corrected: the `:34` re-exports are not test-only; dream.mjs:13, plan-bench-score.mjs:6 and refresh-observed-models.mjs:23 import findTranscriptFiles through doctor.mjs.

#### A9. validate.mjs runs 37 checks inside one block, so no check can be tested alone
- **Severity:** medium · **Earned place:** SIMPLIFY
- **Impact:** high. The tools/ tier (section 10) and every check change rest on it.
- **Priority:** M; after A1 removes checks 28 and 33.
- **Locations:** `scripts/validate.mjs:51`, `:71`, `:108-1552`, `:1009`; `tests/unit/validate.test.mjs`
- **What's wrong:** All checks run as statements in one `import.meta.url` block, sharing one errors array and inline helpers; two helpers are exported. validate.test.mjs (2,699 lines) must spawn the whole script, and 11 of its cases copy the working tree.
- **Why:** A missing seam; earlier finding missing-seam-9fc76eca holds. 37 commits in 6 months.
- **Measured against:** criterion (d); `CONTRIBUTING.md` § One owner per concept.
- **How to fix:** One function per check in a registry that carries its number, inputs and test. Keep the property that checks import the owners they check (a strength). Check 16 is only a reserved number, not duplicate code.
- **From:** L4-F03 · **Refutation:** verified.

#### A10. Imports cross layers: execute, state and measure depend on each other, and core sits under a feature folder
- **Severity:** medium · **Earned place:** SIMPLIFY; CONSOLIDATE the placement of `workflows/lib/platform.js`
- **Impact:** high. The target structure's layering (section 10) cannot be reached without it.
- **Priority:** M; after A7, A8 and A26.
- **Locations:** `scripts/task-ledger.mjs:13`; `scripts/dream.mjs:13`; `scripts/model-policy.mjs:24`; `scripts/plan-check.mjs:105`; `workflows/lib/platform.js`; `workflows/mechanical-sweep.js:73`; `workflows/lib/agent-cli.js:17`; `workflows/lib/result-store.js`; `scripts/lens-results.mjs:15`; `scripts/hygiene-scanners.mjs:9`, `:277`; `scripts/hygiene-scanners-tests.mjs:10`
- **What's wrong:** execute→state has 20 file pairs and state→execute 18; plan→execute has 23, because the plan parser sits in execute. state imports measure (task-ledger → depth-probe resolveReset). learn imports the measure god module. config imports plan: model-policy takes a one-line hash from plan-assemble, which grows its closure from 9 to 33 files for 11 scripts and dispatch-sensor; plan-check defines the same hash again. 37 scripts import the OS layer from one feature's folder. result-store.js stays CommonJS under workflows/lib though only lens-results.mjs imports it. hygiene-scanners and hygiene-scanners-tests form the only import cycle.
- **Why:** No layering rule; modules landed where their first feature lived.
- **Measured against:** criterion (d), dependency direction; the #596 hypothesis.
- **How to fix:** Cut three edges: task-ledger→depth-probe (move the reset answer or pass it in), dream and plan-stats→doctor (through the corpus reader, A8), model-policy→plan-assemble (move the hash to core). Move platform.js and agent-cli.js to core once the sweep (A26) no longer `require()`s them. Fold result-store into lens-results. Move SOURCE_EXTENSIONS to generated-paths.mjs.
- **Earned place (platform.js placement):** (1) Every promise uses the OS layer, P9 most of all. (2) 37 importers point scripts/ at workflows/. (3) Place it in core. (4) 37 import paths, which check 4 would catch. (5) Its injectable `{platform, env}` tests cover both OS branches; none pins its placement.
- **From:** L4-F30, L4-F13, L4-F14, L4-F15, L4-F16 · **Refutation:** corrected: model-policy's import is at `:24`, not `:29`, and its closure measured 4,827 lines; lens-results.mjs:15 is result-store's only runtime importer (cycle-position.mjs:106 only names it in a comment); mechanical-sweep.js:73 and agent-cli.js:17 are the `require()` sites.

#### A11. The learn loop has landed no promotion since 2026-10-07
- **Severity:** medium · **Earned place:** SIMPLIFY
- **Impact:** high. About 2.6k script lines, roughly 2,500 test lines and a nudge at every finish. The decision also settles A23, A53, A54, A55 and several open learn issues (section 11).
- **Priority:** L. A precondition for A23, A53, A54, A55, the promotions half of A41 and the culprit-grammar row of A46.
- **Locations:** `commands/learn.md`; `playbooks/learning-from-sessions.md`; `playbooks/finishing-the-cycle.md:10-19`; `scripts/dream.mjs`, `promotions.mjs`, `lessons.mjs`, `lesson-match.mjs`, `reinforcement-policy.mjs`, `routing-advisories.mjs`, `impact-ledger.mjs`, `learn-report.mjs`; `tests/unit/dream.test.mjs`
- **What's wrong:** No promotion since 2026-10-07; the newest lessons write is 2026-10-27. `/devcycle:learn` ran once for real in 7 weeks of transcripts. Of about 25 promoted lessons doctor examined on 12-05, 1 held, 2 recurred, 2 were not adopted, and the rest were unobserved or unmeasurable. Only 3 of 354 culprit events match a lesson id. The playbook sits at its 327-line ceiling.
- **Why:** Capture depends on a manual command users do not run. Claude Code auto-memory already captures lessons in this user's sessions.
- **Measured against:** P7; the earned-place test; `.devcycle/research/audit-usage.md` § 6.
- **How to fix:** Keep the journal, doctor's "did it hold" check and the `--lessons`/`--match` delivery that 11 playbooks call. Cut the reinforcement and advisory machinery nothing feeds. Decide at the brainstorm.
- **From:** L1-F07, L2-F03 · **Refutation:** corrected: the eight listed scripts sum to 2,583 lines, not 3,384; 3.4k holds only with the playbook and verification.mjs counted.

### Impact medium

#### A12. Three Bash-holding agents can destroy the shared checkout: the git guard does not cover them
- **Severity:** medium · **Earned place:** CONSOLIDATE (history-inspector, plan-drafter, on-device-driver into `GUARDED_AGENT_TYPES`)
- **Impact:** medium. Exposure is low today (history-inspector runs only at thorough maintain; plan-drafter has 2 cost rows), but the harm is data loss, and a guard is weighed by harm, not frequency.
- **Priority:** S; first among the safety work.
- **Locations:** `hooks/block-destructive-git.mjs:99`, `:129`, `:146`; `agents/history-inspector.md:3`, `:12-15`; `agents/plan-drafter.md`; `agents/on-device-driver.md`; `scripts/validate.mjs:1113-1128`; `tests/unit/golden-path.test.mjs:2563`
- **What's wrong:** The guard covers four agents. history-inspector, plan-drafter (Bash and Write) and on-device-driver hold Bash without it, and the stash ban keys on an empty agent type. Probed: as history-inspector or plan-drafter, `git reset --hard HEAD~1` is allowed; as task-reviewer it is denied. history-inspector's read-only mandate is held only by check 20, which passes once the words "commit" and "push" appear.
- **Why:** The list was written for the execution and review agents, and golden-path pins it at four, so a new Bash agent arrives unguarded without a failing test.
- **Scenario:** During `/devcycle:maintain` the inspector runs `git checkout <old-sha>` or `git stash` in the user's checkout to read an old revision. HEAD or the uncommitted work changes under the user.
- **Measured against:** P6; criterion (c); `CONTRIBUTING.md` § Enforcement scripts deny on ambiguity.
- **How to fix:** Add the three agents, or invert the list so every devcycle agent is guarded unless exempted. Replace golden-path's count pin with a check that every Bash-holding agent is guarded.
- **Earned place:** (1) P6, work is never destroyed. (2) The probe allows a hard reset; the hook exists because prose bans failed before (#165, #235). (3) Extend the existing list; no new parser. (4) One entry per agent. (5) Add deny cases per agent to block-destructive-git.test.mjs; today only `golden-path.test.mjs:2563` pins the list.
- **From:** L4-F04, L5-F13, L4-F31 (agent contracts) · **Refutation:** verified by probe; the exposure note above is the refutation reader's.

#### A13. The plan parser reads a quoted Dispatch Map heading and merges a phantom wave
- **Severity:** medium · **Earned place:** CONSOLIDATE (parseDispatchMap with the anchors in plan-stats, plan-bench-corpus and brief-completeness-check)
- **Impact:** medium. A wrong wave plan reaches an unattended run.
- **Priority:** S.
- **Locations:** `scripts/task-files.mjs:451`; `scripts/brief-completeness-check.mjs:275`; `scripts/plan-stats.mjs:28-33`; `scripts/plan-bench-corpus.mjs:26-28`; `scripts/drive-execution.mjs:43`
- **What's wrong:** parseDispatchMap and brief-completeness-check anchor on the first `## Dispatch Map` heading. plan-stats and plan-bench-corpus anchor on the last, because "a plan may quote the heading earlier". Run by the refutation reader on a plan quoting the heading with `- Wave 4: Task 9` ahead of a real 3-wave map, parseDispatchMap returned waves 4, 1, 2, 3.
- **Why:** Two callers worked around the owner instead of fixing it.
- **Measured against:** criterion (d), one owner per concept.
- **How to fix:** Anchor on the last (or an unquoted) heading in the owner and in brief-completeness-check; drop the workarounds.
- **Earned place:** (1) P1 and P5: waves come from this map. (2) Executed; devcycle's own plans quote the heading. (3) Fix the owner and remove two workarounds. (4) A few lines. (5) No test covers a quoted heading; add one to the task-files tests.
- **From:** L4-F08 · **Refutation:** verified by execution.

#### A14. The doctor CLI tests overwrite the user's real revert-candidates file
- **Severity:** medium · **Earned place:** —
- **Impact:** medium. The learn loop and this audit read a file the tests rewrite.
- **Priority:** S; before #603 and before anyone trusts that file.
- **Locations:** `tests/unit/doctor.test.mjs:557` (the `run` helper, used at `:565-922`, `:1670`, `:2269`, `:2274`); `tests/unit/doctor-report.test.mjs:2145`, `:2311`, `:2322`; `scripts/doctor.mjs:3465`, `:3531`; `playbooks/learning-from-sessions.md:228`
- **What's wrong:** These tests spawn doctor with the real HOME and set neither DEVCYCLE_RUNS_DIR nor DEVCYCLE_DOCTOR_DIR. Every report run calls revertCandidates, so a unit-suite run overwrites `~/.claude/devcycle/doctor/revert-candidates.json`, which `/devcycle:learn` reads. The same runs read 9.7 MB of real run records.
- **Evidence:** During this audit a further reader's single run of doctor-report.test.mjs ended at 19:53:17; the file's mtime is 19:53:17, with empty candidates. No doctor has run since 2026-12-05, so the usage evidence's "nothing flagged for revert" is a test artifact.
- **Why:** The isolation env (`streamIsolation()`, `doctor.test.mjs:2975`) is applied to some spawns, not to the shared helper. Earlier finding undisclosed-write-3a7b5f8d (an unconditional write) holds.
- **Measured against:** criterion (f); P7.
- **How to fix:** Put streamIsolation()'s env into the shared helper and these spawns. Each spawn drops from about 220 ms to about 70 ms.
- **From:** L5b-F01 · **Refutation:** verified.

#### A15. validate scans gitignored files, and its tests copy the whole working tree
- **Severity:** medium · **Earned place:** —
- **Impact:** medium. Self-development gates fail on local drafts that CI never sees.
- **Priority:** S.
- **Locations:** `scripts/validate.mjs:160-167`, `:207-211`; `tests/unit/validate.test.mjs:967-1120`, `:1095-1097`
- **What's wrong:** The fence check walks every `.md` under the root, skipping only `.git` and `node_modules`. A gitignored `.devcycle/notes/x.md` with an odd fence count makes validate fail (shown in a scratch copy). devcycle's own cycles keep specs and plans in `.devcycle/` (9.8 MB here). validate.test.mjs copies the tree, untracked files included, 11 times and asserts the copy passes, so the unit suite fails too. Each copy costs about 1 s; the file took 52.6 s.
- **Measured against:** criterion (f), tests coupled to the live working tree.
- **How to fix:** Walk tracked files only (`git ls-files`) and copy a minimal fixture.
- **From:** L5-F05 · **Refutation:** verified. Earlier M21 holds.

#### A16. The release job cannot be re-run after a failed release call
- **Severity:** medium · **Earned place:** —
- **Impact:** medium. A release can be missing while the run is green.
- **Priority:** S.
- **Locations:** `.github/workflows/bump-version.yml:55-58`, `:68`, `:69`; `tests/unit/workflows.test.mjs:98-105`
- **What's wrong:** The job pushes the tag before `gh release create`. If the release call fails, a re-run finds the tag and exits 0 with "nothing to release". workflows.test.mjs pins that exit-0 path as the contract.
- **Measured against:** GitHub Actions guidance (idempotent re-runs); criterion (f), a test that locks in a defect.
- **How to fix:** On an existing tag, check `gh release view` and create the release when it is missing; change the test.
- **From:** L5-F06 · **Refutation:** verified. Earlier M2 holds.

#### A17. Five places hard-code Conventional Commits, overriding the repo's derived convention
- **Severity:** medium · **Earned place:** CONSOLIDATE (the five copies into `references/commit-convention.md`)
- **Impact:** medium. Wrong commit subjects in any repo not on Conventional Commits.
- **Priority:** S.
- **Locations:** `references/commit-convention.md:20-21`; `playbooks/taking-the-fast-path.md:41`; `playbooks/sweeping-mechanical-changes.md:85`; `playbooks/finishing-the-cycle.md:78-80`; `playbooks/maintaining-the-repo.md:200-204`; `playbooks/learning-from-sessions.md:313`; `playbooks/executing-waves.md:49-51`
- **What's wrong:** commit-convention.md derives the target repo's convention and falls back to Conventional Commits. Five places hard-code Conventional Commits anyway, and the derivation runs only in executing-waves' pre-flight, so the fast path and the sweep never derive it. In a repo with ticket-ID subjects they commit in a format that breaks its rules. Step 1 also sends readers to reviewing-code.md's Discovery bullet, a nested read.
- **Measured against:** P9; `CONTRIBUTING.md` § One owner per concept; Anthropic guidance, references one level deep.
- **How to fix:** Each site cites the owner's derived convention. Derive it once per cycle and record it so every committing path has it.
- **Earned place:** (1) P9. (2) The copies contradict the owner. (3) Point at the owner. (4) Five sentences. (5) No test checks that a path outside executing-waves derives the convention.
- **From:** L3-F09 · **Refutation:** verified.

#### A18. Finish decides in prose whether it may push and what the protected branch is
- **Severity:** medium · **Earned place:** disputed: CONSOLIDATE (L4: use isProtectedBranch and claude-settings) / SIMPLIFY (L3b: a script, not prose); the fix agrees
- **Impact:** medium. Reaching finish on the default branch is unlikely (refutation note), but a missed managed-policy path silently skips the clamp at every finish.
- **Priority:** S–M.
- **Locations:** `playbooks/finishing-the-cycle.md:40-53`; `scripts/branch-names.mjs:21`; `scripts/claude-settings.mjs:32`; `scripts/wave-setup.mjs:142`; `scripts/drive-execution.mjs:350`; `tests/unit/golden-path.test.mjs:570-576`
- **What's wrong:** The model reads up to four permission-settings files, one of them "any managed/enterprise policy file present on this platform" with no path, and pattern-matches deny rules against `git push`. It then follows branch.md's default-branch chain to apply "never push directly to the default branch". No hook or script enforces either half. isProtectedBranch exists but finish does not use it; claude-settings.mjs reads three of the files but is unexported and has no managed path. The only test pins the sentence.
- **Scenario:** A cycle that never cut a topic branch reaches finish with gitPolicy=push-allowed. origin/HEAD is unset, the model assumes `main` in a `master` repo, and pushes the release branch.
- **Mitigation:** wave-setup.mjs:142 and drive-execution.mjs:350 refuse to execute on a protected branch, so a normal cycle reaches finish on a topic branch.
- **Measured against:** P6; criterion (c); Anthropic guidance, prefer scripts for deterministic operations.
- **How to fix:** A finish-policy script returns the effective policy from claude-settings (with the managed path) and isProtectedBranch; the playbook acts on its verdict.
- **Earned place:** (1) P6, main is never pushed. (2) The rule rests on prose alone at every finish. (3) Two existing helpers. (4) A small script replaces about 15 prose lines. (5) branch-names.test.mjs covers isProtectedBranch; finish has only a sentence pin.
- **From:** L4-F05, L3b-F04, L5-F14, L4-F31 (finish clamp) · **Refutation:** verified.

#### A19. doctor keeps two dead functions alive with tests that cannot catch a shipped regression
- **Severity:** medium · **Earned place:** REMOVE (formatReport, toolCallsForDispatch and the tests that only reach them)
- **Impact:** medium. Removes tests that pin nothing the user sees, and makes A8 smaller.
- **Priority:** S; before A8.
- **Locations:** `scripts/doctor.mjs:1131`, `:1692`, `:1722`, `:2978`, `:3000-3002`; `tests/unit/doctor.test.mjs:18`, `:345`, `:732`, `:760`, `:777`, `:858`, `:1617`, `:1800`, `:1815`, `:1831`, `:1890`, `:1901`, `:2011`, `:2046`, `:2849`; `tests/unit/doctor-report.test.mjs:1313`, `:2235`, `:2253`
- **What's wrong:** formatReport, the plain-text renderer that renderReport replaced on 2026-08-14 (00292adf), has no production caller. Twelve tests assert only through it, plus the text half of `:760` and `:777`, some under misleading names ("the default text report renders the cohort table"). sessionDetailLines is kept as a declared duplicate until formatReport retires. toolCallsForDispatch has had no caller since the 2026-09-20 audit (A-M15); its only user is `doctor.test.mjs:2046`. Of doctor's 98 export names, 74 are imported only by tests and 6 by nothing.
- **Why:** The retirement was announced in a comment and never done; the tests keep the code alive.
- **Measured against:** criterion (d), deletion test; criterion (f), tests of dead code.
- **How to fix:** Delete both functions and their tests, fold sessionDetailLines, and keep the shipped-output coverage at `doctor-report.test.mjs:1207`. Trim test-only exports as part of A8.
- **Earned place:** (1) No promise: the user never sees formatReport's output. (2) No production caller (grep). (3) renderReport already covers it. (4) About 70 lines, a duplicated detail loop, a second cacheBandLine caller and 13 or more tests. (5) Nothing shipped fails without them; every-legacy-line-class (`doctor-report.test.mjs:1207`) pins the shipped lines.
- **From:** L2b-F03, L5b-F02, L2-F05, L4-F02, L5b-F03 · **Refutation:** corrected: 74 test-only exports, not 80 as L2-F05 counted.

#### A20. The plan-bench harness ships to every install with no runtime caller
- **Severity:** medium · **Earned place:** disputed: REMOVE (L2) / SIMPLIFY by moving it out of the shipped scripts/ (L1)
- **Impact:** medium. Removes shipped dev tooling and a consumer of 8 knobs; unblocks dropping `planningStrategy=status-quo` (A29).
- **Priority:** S.
- **Locations:** `scripts/plan-bench.mjs`, `scripts/plan-bench-pass.mjs`, `scripts/plan-bench-score.mjs`, `scripts/plan-bench-corpus.mjs`, `scripts/cost-model-fit.mjs`; `.claude-plugin/marketplace.json:8`; `CONTRIBUTING.md:127-129`; `scripts/plan-cost.mjs`
- **What's wrong:** 1,085 script lines (2,452 with tests, about 85 KB of tests). The last paid pass was 2026-11-22, with its exit not met. Its purpose, #442's acceptance, closed on 2026-11-24, and the pass data is gone (only manifest.json remains). It ships to every install (marketplace source `./`) and takes 8 knobs, so unrelated refactors (#565, the Codex removal, #625, #641) had to edit it.
- **Measured against:** P7, P9; the earned-place test.
- **How to fix:** Remove it and keep plan-cost.mjs's rates as constants with their provenance comment, or move the harness out of the shipped tree.
- **Earned place:** (1) P7, only as a dev benchmark. (2) Idle since 2026-11-22. (3) 84 live plan-stats rows measure planning cost for free. (4) 2,452 lines, edited by 5 unrelated refactors. (5) Only its own five test files fail.
- **From:** L2-F02, L1-F06 · **Refutation:** corrected: the family is 1,085 lines, not 1,264.

#### A21. The on-device fix round reads a `Depth:` line that #641 removed
- **Severity:** medium · **Earned place:** SIMPLIFY
- **Impact:** medium. On-device is the stage users correct most (74 of 151 corrections).
- **Priority:** S.
- **Locations:** `playbooks/verifying-on-device.md:195`; `playbooks/reviewing-the-branch.md:145-157`, `:166`
- **What's wrong:** The fix round takes its engine and depth from the branch-review report's `Engine:` and `Depth:` lines. Since #641 the report has `Engine:` and `Risk:`, and `reviewing-the-branch.md:166` says the fix round reads those. This is the last `Depth:` reference in the runtime layer.
- **Measured against:** criterion (a), consistent terminology.
- **How to fix:** Read `Engine:` and `Risk:`, as reviewing-the-branch.md states.
- **From:** L3b-F03 · **Refutation:** verified.

#### A22. Doctor's issue drafting contradicts write-issue on labels
- **Severity:** medium · **Earned place:** CONSOLIDATE (`profiling-sessions.md:185-238` into `playbooks/writing-issues.md`)
- **Impact:** medium. A doctor-filed and a write-issue-filed issue in one repo follow opposite label rules.
- **Priority:** S.
- **Locations:** `playbooks/profiling-sessions.md:165-238` (`:177`, `:187-197`, `:234`); `playbooks/writing-issues.md:47`, `:57`
- **What's wrong:** profiling-sessions restates the issue-filing flow that writing-issues owns (screen, duplicate check, two confirmations, `gh issue create`, labels). write-issue applies suggested labels when the user has push rights and confirms; doctor's flow says "Pass no --label, and create none".
- **Measured against:** `CONTRIBUTING.md` § One owner per concept.
- **How to fix:** profiling reads writing-issues' flow and keeps only its own parts: the `--issue-body` kinds, the Drafted: marker, and its duplicate rule with the reason.
- **Earned place:** (1) P8 and P7. (2) A live contradiction. (3) profiling already reads writing-issues § The context section by path (`:177`). (4) About 50 copied lines. (5) No test covers either label rule.
- **From:** L3b-F01 · **Refutation:** corrected: the duplicate-check differences are partly deliberate (`profiling-sessions.md:197` treats a reappearing closed issue as new evidence, and exact titles fit generated titles); only the label rule is a pure contradiction.

#### A23. The recurrence-verdict list is stated twice in prose and has drifted from the code
- **Severity:** medium · **Earned place:** CONSOLIDATE (both prose lists into `scripts/verification.mjs:96`)
- **Impact:** medium. A learn run following `learning-from-sessions.md:143` has no word for a failing r3 check.
- **Priority:** S; after A11, which may remove the verdicts.
- **Locations:** `playbooks/learning-from-sessions.md:141-151`, `:246`; `playbooks/profiling-sessions.md:102-114`; `scripts/verification.mjs:96`
- **What's wrong:** learning says "Five verdicts" (held, recurred, unobserved, errored, unmeasurable). profiling lists six, adding `broken`. The code maps failed to `broken`, and learning itself mentions "a broken or errored row" at `:246`.
- **Measured against:** `CONTRIBUTING.md` § One owner per concept.
- **How to fix:** One owner and pointers.
- **Earned place:** (1) P7. (2) The copies have drifted. (3) Point at the code owner. (4) Two glossaries. (5) No test ties the prose to VERDICT_BY_STATUS.
- **From:** L3b-F02 · **Refutation:** verified.

#### A24. The cost report's headline section has rendered no rows in any report
- **Severity:** medium · **Earned place:** SIMPLIFY
- **Impact:** medium. The model falls back to tables doctor itself calls untrustworthy.
- **Priority:** S.
- **Locations:** `scripts/doctor.mjs:2288`, `:2299`; `playbooks/profiling-sessions.md:54-60`
- **What's wrong:** The workload-adjusted step table under "At a glance" rendered 0 rows in all 6 reports on disk (2026-10-03 to 12-05). Each says "No matched cohorts", with 6–25 workload-bearing runs across 1–3 versions. A row needs at least two runs of one profile, kind and band on each of two adjacent releases, and releases ship about 12 a month. The playbook still says to lead from this section.
- **Measured against:** P7, P4.
- **How to fix:** Pool across the band, or drop the step table and lead with excessCost (91 EXCESS-COST lines on 11-29); repoint the playbook.
- **From:** L2b-F02 · **Refutation:** corrected: 6–25 runs across 1–3 versions, not 9–11 across 2–3.

#### A25. The per-task resume table is specified twice, in prose and in code
- **Severity:** medium · **Earned place:** CONSOLIDATE (`references/resume.md:261-312` with `scripts/wave-setup.mjs` taskPosition)
- **Impact:** medium. Every change to resume behaviour edits both.
- **Priority:** S–M.
- **Locations:** `references/resume.md:261-312`; `scripts/wave-setup.mjs:75-111`; `playbooks/executing-waves.md:270-271`; `references/stages.json:18`; `tests/unit/wave-setup.test.mjs:231`
- **What's wrong:** The table mapping a task's last ledger event to an action lives in resume.md and, row by row, in taskPosition. executing-waves names resume.md the owner of behaviour a script executes. The test checks that every event has a row plus one action, not that each row matches taskPosition.
- **Evidence:** 14 of wave-setup.mjs's 21 commits in 6 months also touched resume.md.
- **Measured against:** criterion (c); `CONTRIBUTING.md` § One owner per concept.
- **How to fix:** Render the table from taskPosition, or reduce resume.md to the `next` vocabulary and name the script as owner.
- **Earned place:** (1) P3. (2) Lockstep co-change, 14 of 21. (3) The script is the owner. (4) A 50-line prose table. (5) `wave-setup.test.mjs:231` checks rows exist, not that they match.
- **From:** L4-F06, L3-F05 · **Refutation:** corrected (L3-F05): the instructions do not contradict each other; `executing-waves.md:271` says wave-setup's `next` comes from that table. The duplication holds.

#### A26. The mechanical sweep is a second execution engine with no recorded use
- **Severity:** medium · **Earned place:** REMOVE (stage, workflow, playbook, reference and plan-task form)
- **Impact:** medium. About 1.6k lines and hot-path prose.
- **Priority:** M; after A2. Enables the platform.js move in A10.
- **Locations:** `references/stages.json:29`; `workflows/mechanical-sweep.js`; `playbooks/sweeping-mechanical-changes.md`; `references/sweep-execution.md`; `references/plan-task-format.md` (`**Execution:** sweep`); `playbooks/executing-waves.md` (§ Sweep-executed tasks); `commands/cycle.md`; `references/resume.md`; `tests/unit/mechanical-sweep.test.mjs`
- **What's wrong:** No sweep entry in 294 runs; one sweep task in 344 plans, from 2026-08-07. The feature keeps a 534-line workflow and a 907-line test, a playbook, a reference and a plan form. Its prose loads on hot paths (cycle.md 5 mentions, resume.md 8, executing-waves.md 5). A sweep task writes no run-record row, so use cannot be shown (Leads).
- **Measured against:** P1; the earned-place test.
- **How to fix:** Remove it. Keep `workflows/lib/agent-cli.js`, which drive-execution.mjs:15 and drive-surface.mjs:7 use. Keep the triage clause that routes bulk edits to ordinary wave tasks.
- **Earned place:** (1) P1, bulk edits only. (2) 0 of 294 runs; 1 task in 344 plans. (3) An ordinary wave task dispatching the implementer over the file list. (4) About 1.6k lines plus hot-path prose. (5) Only mechanical-sweep.test.mjs fails, plus golden-path's 14 sweep pins.
- **From:** L1-F01 · **Refutation:** corrected: agent-cli.js is a shared runtime library and stays, so about 1.6k lines go, not 2,600. Earlier M8 holds.

#### A27. The four model settings have never left `auto`
- **Severity:** medium · **Earned place:** CONSOLIDATE into one optional pin, or REMOVE (implementerModel, taskReviewerModel, walkthroughModel, branchReviewModel)
- **Impact:** medium. Four of 17 settings, each kept in 17 places.
- **Priority:** M; in #600.
- **Locations:** `.claude-plugin/plugin.json:53-71`; `references/model-routing.md:62`; `scripts/model-pool.mjs:36`; `scripts/resolve-knobs.mjs`
- **What's wrong:** All four read `auto` in 287 of 288 run headers (one `inherit`). They carry a pool grammar and ladders, and a pool on walkthrough or branch review collapses to its top entry anyway.
- **Measured against:** P7; the earned-place test.
- **How to fix:** One optional pin for all roles, or remove the four and route through model-policy.json.
- **Earned place:** (1) P7, cost control. (2) None: 287 of 288 `auto`. (3) model-policy.json's role table already routes every role. (4) Four keys, a pool grammar, ladders and model-pool arithmetic (Leads). (5) resolve-knobs.test.mjs and the model-pool tests fail, only on input users never set.
- **From:** L1-F02 · **Refutation:** verified; the evidence covers one user.

#### A28. The profile's thorough and lean columns are idle, and the table contradicts the engine
- **Severity:** medium · **Earned place:** SIMPLIFY
- **Impact:** medium. Removes a second engine path and the only dispatch of an unguarded agent (A12).
- **Priority:** M.
- **Locations:** `references/config.md:54-55`, `:112-124`, `:137-145`; `playbooks/planning-waves.md:16`, `:113`, `:219`; `playbooks/executing-waves.md:15-38`, `:147`; `references/evidence.md:61`; `playbooks/maintaining-the-repo.md:42-43`, `:97`; `playbooks/reviewing-code.md:214`
- **What's wrong:** thorough ran 54 times, all in August and September, and 0 since; lean ran once; standard 239 times. thorough keeps the upstream-overlay engine path and the history-inspector agent, dispatched only at thorough. The audit-depth row gives adversarial verification only at thorough, while reviewing-code runs it at every profile; `:124` still speaks of "each engine"; the maintenance-depth row is stated three times. The row values (round cap 2/3/5, evidence tail 10/20/50) are looked up by the model from prose.
- **Measured against:** P7, P9; criteria (b) and (c).
- **How to fix:** One rigor level plus the round-cap setting. resolve-knobs prints the derived values. Delete the contradiction and the restatements.
- **From:** L1-F03, L3-F10, L4-F23 · **Refutation:** verified; minor correction: the 13 files and 31 mentions count "thorough", and the phrase "upstream overlay" appears only twice.

#### A29. Three of five planning strategies are unused
- **Severity:** medium · **Earned place:** SIMPLIFY
- **Impact:** medium. Also removes plan-drafter, an unguarded Bash and Write agent (A12).
- **Priority:** M; after A20, whose baseline is the status-quo arm.
- **Locations:** `scripts/plan-strategy.mjs:31`, `:127-128`; `agents/plan-drafter.md`; `references/delegated-planning.md` (§ Grouped drafting)
- **What's wrong:** 84 plan-stats rows: inline 72, checkpointed 10, grouped 2, delegated 0, status-quo 0. plan-drafter has 2 cost rows. status-quo exists only as the benchmark's baseline.
- **Measured against:** P7; decision 2026-11-22 (Phase 3 exit not met).
- **How to fix:** Keep inline, checkpointed and split with spikes. Drop grouped, delegated and status-quo with their drafter briefs and group packing.
- **From:** L1-F04 · **Refutation:** verified.

#### A30. One gate rule is restated in 22 files, and triage reads a 22 KB file to learn two flags
- **Severity:** medium · **Earned place:** CONSOLIDATE (22 restatements into `references/ledger.md`)
- **Impact:** medium. A per-triage and per-resume read, and 22 copies to keep in step.
- **Priority:** M.
- **Locations:** `references/ledger.md` (§ The run record); `commands/cycle.md:87`; `commands/continue.md:16`; restatements in cycle, continue, review, executing-waves, planning-waves, scoping, sweeping, reviewing-code (×2), reviewing-the-branch, finishing, fast-path, receiving-review, verifying-on-device (×3), writing-the-findings-document, review-comments, drive, brainstorm-ticket, first-run-config, delegated-planning, resume, assessment, brainstorm-research
- **What's wrong:** "An Other answer appends user-correction-at-gate" is restated with a pointer in 22 files. To learn the event's flags, cycle.md reads all of ledger.md (22,284 B) on every triage, and continue.md reads its 10.2 KB run-record section on every resume.
- **Why:** `CONTRIBUTING.md`: "a pointer next to a retained copy is worse".
- **Measured against:** `CONTRIBUTING.md` § One owner per concept; criterion (a).
- **How to fix:** Let a script or the answer-recorder hook append the event, or read one section at the gate; drop the restatements.
- **Earned place:** (1) P2 and P7. (2) The rule is used (151 events) but restated 22 times. (3) One owner, one mechanism. (4) 22 copies and a 22 KB read per triage. (5) golden-path's classifier pins that the sentences exist (A2), not that the event is written.
- **From:** L3-F13 · **Refutation:** verified.

#### A31. Stage lists are kept by hand in nine places, and they disagree
- **Severity:** medium · **Earned place:** CONSOLIDATE (lists in stages.json, lessons.mjs, plan-check.mjs, run-scope.mjs, workload-sensor.mjs, the run-record schema, dream.mjs and doctor.mjs into one owner)
- **Impact:** medium. A new stage takes about 17 edits, and two runtime rejections stay invisible to every gate.
- **Priority:** M.
- **Locations:** `commands/cycle.md:145-147`; `references/stages.json`; `scripts/lessons.mjs:31-34`; `scripts/plan-check.mjs:26-27`; `hooks/lib/run-scope.mjs:6-7`; `hooks/workload-sensor.mjs:16-24`; `tests/fixtures/run-record.schema.json:38`, `:54`, `:157`, `:207`, `:264`; `scripts/dream.mjs:179`; `scripts/doctor.mjs:135`
- **What's wrong:** cycle.md calls its enum the single source of truth, but the lists disagree: run-scope and plan-check omit receiving-review and add maintain. Two concepts, the state-file stage and the run-record stage, share one name. In the newcomer test the run-record schema and lessons.mjs rejected a new stage at runtime while every gate was green.
- **Measured against:** `CONTRIBUTING.md` § One owner per concept; criterion (a), consistent terms.
- **How to fix:** Export the stage set from one module over stages.json and derive the other lists; name the two concepts apart.
- **Earned place:** (1) P1, P3. (2) The lists already differ; about 17 edits per stage. (3) Derive from stages.json. (4) Nine or more lists. (5) Check 27 and golden-path tie 4 lists to cycle.md; nothing ties the rest.
- **From:** L3-F11 · **Refutation:** corrected: the divergence has no live consequence today; nothing writes `stage: receiving-review` (`receiving-review.md:36` refuses unless the stage is done, `:176` writes done).

#### A32. The model does deterministic work by hand that scripts could print
- **Severity:** medium · **Earned place:** SIMPLIFY
- **Impact:** medium. Hot-path prose that drifts from its scripts.
- **Priority:** M.
- **Locations:** `playbooks/reviewing-the-branch.md:79-111`; `scripts/task-ledger.mjs:153`; `playbooks/finishing-the-cycle.md:83-110`, `:174`; `playbooks/executing-waves.md:15-38`, `:61-70`, `:164-197`; `playbooks/learning-from-sessions.md:298-304`; `references/drive.md:35`, `:46`, `:48`
- **What's wrong:** Branch review counts its rounds from ledger lines; execution rounds come from task-ledger.mjs and on-device rounds from on-device-routing.mjs. Finish's privacy screen opens with "Constraint 4 (`.devcycle/scope.md`) is a hard gate", a constraint number from one past cycle, embeds `node -e` one-liners and narrates run-record internals. executing-waves restates wave-setup's dispatchable rule and parts of task-commit, and its thorough-only deltas load at every profile. Learn's routing-advisory write is a 200-character shell chain plus a paragraph on why. drive.md spells out the `advisor=`/`escalate=` grammar that only drive-row.mjs writes, on every execution resume.
- **Evidence:** The baseline journeys found 9, 8 and 7 prose hops restating a script. executing-waves numbers the gate (step 6) before the commit (step 7), the reverse of task-commit's order.
- **Measured against:** criteria (a), (c); Anthropic guidance, prefer scripts for deterministic operations.
- **How to fix:** Scripts print what the model needs (the next round, the screen result, an `--out` flag for the advisory write); prose names the script and its outputs.
- **From:** L3b-F06, L3b-F05, L3-F07, L3b-F13, L3-F25 · **Refutation:** corrected (L3-F07): most of steps 6–7 maps statuses to actions the coordinator must take; the narration is at `:61-70` and parts of `:164-197`, less than the 40 lines claimed. L3-F25 gave drive.md itself the word KEEP.

#### A33. Three bulk sections make up 90% of every doctor report
- **Severity:** medium · **Earned place:** SIMPLIFY
- **Impact:** medium. A cost tool whose output runs to hundreds of thousands of tokens.
- **Priority:** M; in #603.
- **Locations:** `scripts/doctor.mjs:746-758`, `:2035`, `:3003`, `:3026`, `:3244`; `playbooks/profiling-sessions.md:13`, `:45-50`
- **What's wrong:** Per-session detail is 53% (847 KB of 1.59 MB on 11-29), the planning breakdown 25% (398 KB; about 40 lines per run of P1–P12 bars from the closed #442, mostly "unknown") and cost anomalies 12% (189 KB). The depth-outlier candidate fires on 45–49% of sessions (1,325 of 2,678 on 11-29; 492 of 1,098 on 12-05), each line n=1 at low confidence. main() prints the whole document and the playbook says to read it, though it splices only Highlights and Findings.
- **Measured against:** P7.
- **How to fix:** Per-session and per-run rows go to `--json` or a side file, and the report keeps one corpus line for each. Emit one aggregate depth-outlier line (count and the priciest N), or raise the threshold.
- **From:** L2b-F01, L2b-F06 · **Refutation:** verified (section bytes recomputed). Earlier M11 holds.

#### A34. Two commands assess a whole repo through the same engine
- **Severity:** medium · **Earned place:** CONSOLIDATE (`commands/maintain.md` and `playbooks/maintaining-the-repo.md` into `commands/review.md`'s assessment mode)
- **Impact:** medium. Changes the scope of #598 and #602.
- **Priority:** L.
- **Locations:** `commands/maintain.md`; `playbooks/maintaining-the-repo.md`; `commands/review.md`; `references/assessment.md`; `scripts/hygiene-*.mjs`; `references/hygiene-sweeps.md`; `scripts/hygiene-test-units.mjs:19-23`
- **What's wrong:** `/devcycle:maintain` and review's assessment mode both run a read-only whole-repo assessment through reviewing-code.md. maintain ran once in 7 weeks (2026-11-22). No sweep-count or sweep-consent row exists. Its findings store over-counts (44 fixed records still open). The hygiene sub-product is about 5.1k lines; hygiene-test-units.mjs, a 1,567-line hand-rolled parser over six languages with patterns marked "unconfirmed", has never run on a real repo.
- **Measured against:** P8; the earned-place test.
- **How to fix:** One whole-repo assessment entry: maintain's lenses, store and sweeps become a review mode. Decide the hygiene WATCH first.
- **Earned place:** (1) P8. (2) maintain once in 7 weeks; 0 sweep rows. (3) One entry and one engine. (4) Two commands, an over-counting store and about 5.1k hygiene lines. (5) hygiene-sweep*.test.mjs and maintain-issue-surface.
- **From:** L1-F09, L4-F17 · **Refutation:** verified (hygiene scripts 4,764 lines plus hygiene-sweeps.md 284).

### Impact low

#### A35. One failed CI step skips the unit suite and the secret scan
- **Severity:** low · **Earned place:** — · **Impact:** low: the PR gets no test or secret-scan signal until the first failure is fixed. · **Priority:** S.
- **Locations:** `.github/workflows/validate.yml:94`, `:109`, `:111`, `:124-133`
- **What's wrong:** Only the context-report step has `if: !cancelled()`. A validate.mjs failure (a 1-byte budget miss, say) skips the redaction, duplication, temp-dir and xref checks, the Linux unit suite and the gitleaks history scan.
- **Measured against:** GitHub Actions guidance; criterion (f). **How to fix:** `if: ${{ !cancelled() }}` on each independent step, or separate jobs.
- **From:** L5-F07 · **Refutation:** corrected: the separate windows job still runs the unit suite when it is selected. Earlier ci-gate-gap-9ad2c979 holds.

#### A36. A test hashes a script's bytes, so only the maintainer can make it green
- **Severity:** low · **Earned place:** SIMPLIFY · **Impact:** low. · **Priority:** S.
- **Locations:** `tests/unit/risk-calibration.test.mjs:14-16`, `:21`; `tests/fixtures/risk-calibration.json`; `scripts/risk-signals.mjs`
- **What's wrong:** Any edit to risk-signals.mjs, a comment included, fails the test until the fixture is regenerated over a corpus that includes two private repos.
- **Measured against:** criterion (f); P9. **How to fix:** Hash the BUILTIN_SIGNALS patterns, not the file bytes.
- **From:** L5-F11 · **Refutation:** verified.

#### A37. The daily canary runs a suite no Claude Code release can fail
- **Severity:** low · **Earned place:** REMOVE (the `golden_path` step) · **Impact:** low. · **Priority:** S.
- **Locations:** `.github/workflows/canary.yml:95-98`; `scripts/canary-report.mjs:182`
- **What's wrong:** golden-path only reads files and never starts `claude`. canary-report never reads the step, so a failure only turns the run red and opens nothing.
- **Measured against:** criterion (f), CI out of proportion. **How to fix:** Drop the step.
- **Earned place:** (1) Does not serve P9; there is no CLI dependency. (2) No need. (3) It already runs on every PR. (4) Cheap but pointless. (5) Nothing fails without it.
- **From:** L5-F08 · **Refutation:** verified.

#### A38. planningBudgetUSD gates planning on an uncalibrated projection
- **Severity:** low · **Earned place:** REMOVE (the setting and the budget ask) · **Impact:** low. · **Priority:** S; in #600.
- **Locations:** `.claude-plugin/plugin.json:90`; `playbooks/planning-waves.md` (§ Projected cost, budget and checkpoints); `scripts/plan-cost.mjs:37`; `docs/decisions/README.md:1313-1314`; `tests/unit/golden-path.test.mjs:3052`
- **What's wrong:** The 2026-11-22 decision measured the projection at +428.7% and −64.6% error, and `CALIBRATION.passes` is empty. The setting appears in no run header, and no row records a budget ask.
- **Measured against:** P7, cost honesty. **How to fix:** Remove it; keep printing the estimate.
- **Earned place:** (1) P7 nominally. (2) No need shown. (3) Printing the estimate already happens. (4) A gate on a figure off by up to 428%. (5) Only resolver tests and a golden-path prose pin.
- **From:** L1-F05 · **Refutation:** verified.

#### A39. A cycle preflight runs in every repo but only ever answers in devcycle's own
- **Severity:** low · **Earned place:** CONSOLIDATE (`scripts/contract-staleness-check.mjs` into `self-dev-check.mjs --preflight`) · **Impact:** low. · **Priority:** S.
- **Locations:** `commands/cycle.md:75-78`; `scripts/contract-staleness-check.mjs:43-49`; `scripts/self-dev-check.mjs:169-197`
- **What's wrong:** Everywhere else it prints "unknown" on each `/devcycle:cycle`, which cycle.md ignores. In devcycle's repo, self-dev-check `--preflight` in the same step already lists every installed file that differs from the source, evidence.md included.
- **Measured against:** P9; criterion (a). **How to fix:** Drop the checker and its preflight paragraph.
- **Earned place:** (1) P3 and P4, for self-development only. (2) Evidence: #238 only. (3) self-dev-check covers it. (4) A node spawn and a paragraph in every cycle in every repo. (5) Only contract-staleness-check.test.mjs fails.
- **From:** L1-F10, L2-F04, L5-F09 · **Refutation:** corrected (L5-F09): `golden-path.test.mjs:805-810` ties evidence.md's marker to evidence-completeness-check.mjs's CONTRACT_VERSION, not to this checker, which has a main guard (`:73`).

#### A40. Three run-record kinds have never been written
- **Severity:** low · **Earned place:** SIMPLIFY · **Impact:** low. · **Priority:** S.
- **Locations:** `playbooks/writing-the-findings-document.md:109`; `playbooks/receiving-review.md:172`; `tests/fixtures/run-record.schema.json`
- **What's wrong:** review-writeback, reconcile-reply and reconcile-resolve have 0 rows in 36,284; only schema and golden fixtures mention them. A standalone review owns no run, so review-writeback has nothing to append to.
- **Measured against:** P7; `references/ledger.md`. **How to fix:** Drop review-writeback; keep or drop the reconcile kinds with reconcile's WATCH.
- **From:** L1-F12 · **Refutation:** corrected: reconcile also runs in-cycle (`receiving-review.md:33-34`, `:176`), so a run exists for the reconcile kinds; only review-writeback has no run.

#### A41. The two tracked record stores write without atomic-write
- **Severity:** low · **Earned place:** CONSOLIDATE (into `scripts/atomic-write.mjs`) · **Impact:** low. · **Priority:** S.
- **Locations:** `scripts/promotions.mjs:99`, `:137`, `:160`; `scripts/maintenance-findings.mjs:96`
- **What's wrong:** A bare writeFileSync, while 29 files use atomic-write. An interrupted learn or maintain can leave a half-written record in a tracked `docs/devcycle/` file, which is then committed.
- **Measured against:** criterion (d), a shared policy bypassed. **How to fix:** Use atomic-write.
- **Earned place:** (1) P3. (2) Earlier failure-to-reuse-53b2269a still holds; the harm is a truncated tracked file. (3) atomic-write exists. (4) Four call sites. (5) No test interrupts a write.
- **From:** L4-F20 · **Refutation:** verified.

#### A42. The only dollar cap on an unattended run cannot be set
- **Severity:** low · **Earned place:** SIMPLIFY (wire it or drop it) · **Impact:** low; it gives false comfort. · **Priority:** S.
- **Locations:** `scripts/drive-execution.mjs:158`, `:424`, `:756-799`; `references/drive.md:127`; `docs/playbooks/executing-waves/unattended.md:302`
- **What's wrong:** drive.md starts the driver without `--max-usd`, and no setting or drive row carries it. All 16 "budget" exits were usage-limit waits. The docs advertise the cap.
- **Measured against:** P5, P7. **How to fix:** Put it on a setting or the drive row, or drop the four overBudget branches and `--max-budget-usd`.
- **From:** L2b-F11 · **Refutation:** verified.

#### A43. The git guard denies read-only commands that mention a file ending in -git
- **Severity:** low · **Earned place:** — (the hook is KEEP) · **Impact:** low; each denial costs a retry (4 in one review). · **Priority:** S.
- **Locations:** `hooks/block-destructive-git.mjs:1111`; `tests/unit/block-destructive-git.test.mjs:98`
- **What's wrong:** In a guarded dispatch, `n=$(wc -l < notes.txt); grep -c foo hooks/block-destructive-git.mjs` is denied, while the same command naming `block-main.mjs` is allowed. An escaped backtick followed by `git log` is denied too. The suite's substitution allow cases cover the main thread only. It fails safe.
- **Measured against:** `CONTRIBUTING.md` § Enforcement scripts deny on ambiguity. **How to fix:** Match git as a command word, not `\bgit\b` inside a path; add guarded-agent allow cases.
- **From:** L2-F06, L5-F15 · **Refutation:** corrected: the double-quoted `echo "… $(git log -1 …)"` and single-quoted backticks with `.git` text are allowed; those two cases were not reproduced.

#### A44. Doctor computes three things that nothing feeds
- **Severity:** low · **Earned place:** REMOVE (outerLoop resolved and turnaround); SIMPLIFY (compiledKnowledge, the C1 detector) · **Impact:** low. · **Priority:** S.
- **Locations:** `scripts/doctor.mjs:772-783`, `:2683`, `:2739`, `:2779-2787`; `scripts/verification.mjs:220`; `scripts/validate.mjs:838-842`; `references/culprits.json`; `hooks/hooks.json:5`
- **What's wrong:** (a) outerLoop's resolved and turnaround figures key off a `resolved-in:` field that 0 culprits carry and nothing writes, so resolved is always 0, yet validate polices the field. (b) compiledKnowledge's contextCost has been null for every row since 2026-08-15. (c) The C1 main-thread-browser detector has found 0 cases in all 6 reports since the hook began enforcing the MCP tool names.
- **Measured against:** P7; criterion (c). **How to fix:** Remove (a) and its validator. Replace (b) with a lesson count per rung. Narrow (c) to the bare `computer` and `javascript_tool` names the hook's matcher does not see.
- **Earned place (a):** (1) P7, a learn-loop metric. (2) No producer in 4 months; `CONTRIBUTING.md:371` describes a manual habit never exercised. (3) The filed count from gh already gives the funnel. (4) Two consumers, a validator and four test files. (5) Only tests feeding fixtures exercise it.
- **From:** L2b-F04, L2b-F05, L2b-F07 · **Refutation:** corrected: the "No data yet" note prints in markdown only when there are no rows; the hook matches only `mcp__claude-in-chrome__.*`, so the detector must keep the bare names (refutation severity note).

#### A45. xref-check is mostly a second parser for check 4
- **Severity:** low · **Earned place:** CONSOLIDATE (sub-checks 2 and 3 into validate) · **Impact:** low. · **Priority:** S.
- **Locations:** `scripts/xref-check.mjs:19`, `:89`; `scripts/validate.mjs:285`
- **What's wrong:** Sub-check 1 re-parses `${CLAUDE_PLUGIN_ROOT}` paths that check 4 already resolves. Sub-check 2 finds 5 relative links, all in the design README and CONTRIBUTING. Sub-check 3 has 3 section citations. The CI step "Check cross-references between docs and code" does not scan docs/ beyond those files.
- **Measured against:** criterion (f), checks that repeat another. **How to fix:** Fold sub-checks 2 and 3 into validate, or widen the corpus to docs/.
- **Earned place:** (1) P9, weakly. (2) No caught defect found. (3) check 4 plus a docs link walk. (4) Cheap to run, but a second parser. (5) check 4 still holds the runtime surface without it.
- **From:** L5-F10 · **Refutation:** corrected: 5 links, not 4. Earlier gate-blind-spot-e648ad7e and M15 hold.

#### A46. Seven small shared facts each have several hand-kept copies
- **Severity:** low · **Earned place:** CONSOLIDATE, each into one exported owner · **Impact:** low each, but #601's core library is made of them. · **Priority:** M; in #601.
- **Locations and copies:**
  - Stop reasons: `references/drive.md:72`, `scripts/wave-setup.mjs:57` (SETTLED_REASONS), `scripts/drive-signal.mjs:15` (STOP_REASONS, unexported; its test reads it by regex at `tests/unit/drive-signal.test.mjs:86`), `tests/fixtures/run-record.schema.json:462-463`, `commands/continue.md:31-34`, `tests/unit/drive-execution-sessions.test.mjs:19`. 15 of drive.md's 16 commits co-change with drive-execution.mjs.
  - RETRY_CAP: `scripts/wave-setup.mjs:47` (exported), `scripts/task-intake.mjs:39`, `scripts/task-verdict.mjs:39`, `references/resume.md:292-294`. Grown from two copies at the earlier audit.
  - Churn window: `scripts/hygiene-sweep.mjs:90` (CHURN_WINDOW) and `references/hygiene-sweeps.md:223-224`, while `playbooks/maintaining-the-repo.md:98` says the agent owns it (`agents/history-inspector.md:21-23`).
  - Culprit-id grammar: `scripts/run-record.mjs:20` caps a novel slug at 6 segments; `scripts/promotions.mjs:31` and `scripts/lessons.mjs:46` accept any length, so a long id is valid to the store and rejected by the journal (minting path not traced). Earlier A-H1 holds.
  - Runs-dir root: `scripts/run-record.mjs:53-55`, `scripts/doctor.mjs:977-978`, `scripts/journal.mjs:9-10`. None honours CLAUDE_CONFIG_DIR, which `scripts/claude-settings.mjs:28` honours for transcripts.
  - Redaction runner: `scripts/issue-intake.mjs:51` and `scripts/pr-review-intake.mjs:207` are byte-identical and spawn a bare `node`, because redaction-check.mjs runs at import; 7 scripts lack a main guard.
  - Surface directory lists: `scripts/citation-grammar.mjs:15` (3 dirs), `scripts/duplication-check.mjs:19` (5), `scripts/xref-check.mjs:19` (6), `scripts/context-report.mjs:18`, `scripts/validate.mjs:883`; `tests/fixtures/gate-rules.json` declares globs none of them read.
- **Measured against:** criteria (c), (d); `CONTRIBUTING.md` § One owner per concept. **How to fix:** Export each from one module in the core library.
- **Earned place:** (1) P3, P5, P7: each fact feeds resume, drive or measurement. (2) The culprit grammar and the directory lists already differ; RETRY_CAP grew a copy. (3) Export and import. (4) Small per fact. (5) Tests read STOP_REASONS by regex; no parity test elsewhere.
- **From:** L4-F07, L4-F10, L4-F11, L4-F12, L4-F19, L4-F21, L4-F22 · **Refutation:** corrected (L4-F07): the schema path is `tests/fixtures/run-record.schema.json:462-463`, and a sixth copy sits at `drive-execution-sessions.test.mjs:19`.

#### A47. The doctor and dream suites repeat tests and pin internals
- **Severity:** low · **Earned place:** CONSOLIDATE the repeats; REMOVE the pins; SIMPLIFY the drift scaffolding; WATCH the corpus-parity copy · **Impact:** low; makes #603's test rewrite smaller. · **Priority:** M; with A8 and A11.
- **Locations:** `tests/unit/doctor.test.mjs:106`, `:760`, `:927`, `:1283`, `:1296-1368`, `:2279`, `:2287`, `:2326`, `:2429`, `:2433`, `:2611`, `:2946-3062`, `:3163-3204`; `tests/unit/doctor-report.test.mjs:1799`, `:2479-2598`; `tests/unit/dream.test.mjs:517`, `:769`, `:962`, `:969`, `:987`, `:1036`, `:1177`, `:1712`, `:1799`, `:2143`, `:3243`, `:3255-3285`
- **What's wrong:** Heading order and the `--json` overview are asserted at two layers, parametrised three times over one render path. Ten dream CLI spawns plus five refusals test one `present.length > 1` guard. parseArgs is asserted whole at `:106`, in subsets three more times, and from a second file. Six tests pin an arity, a removed field, a source comment, deleted identifiers, exports dream already imports statically, and a count of compliance types. About 70 lines of importClosure/installDoctor scaffolding carry 3 tests of their own. The summarizeCorpus parity check compares against a frozen copy that calls the same summarizeSession.
- **Measured against:** criterion (f), tests that repeat another or pin internals. **How to fix:** One CLI wiring test per contract, one argv table, delete the pins, assert expected session sets directly.
- **Earned place:** (1) P7. (2) A wiring contract needs one test. (3) Unit tests already cover each contract. (4) About 10 spawns per assertion; about 1.3 s of dream spawns. (5) Every contract stays covered.
- **From:** L5b-F04, L5b-F05, L5b-F06, L5b-F07, L5b-F08, L5b-F12 · **Refutation:** corrected: dream-subcommands.test checks the combination guard with one pair (`:31`), not table-wide; `doctor.test.mjs:1395` asserts a CLI diagnostic a configDrift unit test cannot show, so it stays.

#### A48. Prose rules are restated beside their owners
- **Severity:** low · **Earned place:** CONSOLIDATE, each copy into its owner · **Impact:** low each; together they inflate every hot-path file. · **Priority:** M.
- **Locations and copies:**
  - Claim marker (owner `references/evidence.md` § Authored claims): `playbooks/executing-waves.md:94-98`, `agents/implementer.md:92-93`; red-stub rule at `references/plan-task-format.md:39-41`.
  - Reviewer write ban (owner `playbooks/reviewing-code.md:176-177`, which says agents do not restate it): `agents/task-reviewer.md:14-27`, `agents/red-team-reviewer.md:10-14`; the never-revert list at `agents/implementer.md:70-75`; the no-commit NEVER at `agents/implementer.md:60` and `playbooks/executing-waves.md:119`. The hook enforces all of it.
  - Untrusted-content rule (owner `references/delegation.md:125-134`): `playbooks/triaging-issues.md:11`, `playbooks/writing-issues.md:13` without naming the owner; `playbooks/receiving-review.md:17-19`, `references/review-comments.md:9-10`, `references/issue-folding.md:3` with a pointer.
  - State-file shape (owner `references/resume.md` § The state file): `commands/cycle.md:122-124`, `playbooks/planning-waves.md:196`, `references/branch.md:13-16`, `references/resume.md:112-116`, `:187-190`, `playbooks/scoping-the-request.md:42-48`; `playbooks/taking-the-fast-path.md:75` and `playbooks/sweeping-mechanical-changes.md:125` name cycle.md as the owner.
  - Handoff labels (owner `references/handoff.md:69-73`): `playbooks/planning-waves.md:106`, `playbooks/executing-waves.md:217`; knob-channel glosses at `playbooks/planning-waves.md:211-212`, `commands/continue.md:99-100`, `commands/cycle.md:57-58`; `playbooks/reviewing-the-branch.md:112` restates "blocking".
  - Reply-posting contract (owner `references/review-comments.md:79-96`): `playbooks/receiving-review.md:28-30`, `:80-81`, `:160-163`, `:169-171`, `:185-188`.
  - On-device verdict lines (owner `references/checklist.md:154-168`): `playbooks/verifying-on-device.md:123-131`, `:197-202`.
  - `playbooks/writing-the-findings-document.md` says three times that branch review never reaches it (`:4-5`, `:28-30`, `:56-58`) and restates config's audit-report row (`:22-25`).
- **Measured against:** `CONTRIBUTING.md` § One owner per concept; criterion (c) for the hook-enforced rules. **How to fix:** Delete the copies; keep a pointer only where the reader must act.
- **Earned place:** (1) Each rule serves P2–P6 and has an owner. (2) Copies already name wrong owners and restate hook-enforced rules. (3) Pointers. (4) Dozens of sentences across hot-path files. (5) duplication-check did not catch these paraphrases; no test checks them.
- **From:** L3-F15, L3-F16, L3-F17, L3-F18, L3-F19, L3b-F08, L3b-F09, L3b-F10, L3b-F16 · **Refutation:** verified.

#### A49. Contributor docs restate owners and drift from them
- **Severity:** low · **Earned place:** CONSOLIDATE (docs link to owners) · **Impact:** low; costs nothing at runtime, taxes every playbook edit. · **Priority:** M.
- **Locations:** `docs/playbooks/*/README.md` (17 pages, 1,280 lines); `docs/pipeline/README.md:299-308`; `references/README.md:4`; `CONTRIBUTING.md:85-95`, `:118-133`; `.claude/CLAUDE.md:21-30`, `:38-39`; `docs/design/README.md:248-249`, `:520`, `:529-533`; `README.md:277-303`; `docs/platform-assumptions/sources.md:13-16`; `docs/platform-notes.md:173-177`
- **What's wrong:** The per-playbook pages paraphrase their playbooks and lag them (receiving-review 08-29 against 11-18; verifying-on-device 11-13 against 12-19; finishing 11-13 against 11-25). references/README.md claims a roster mirror that no README has. CONTRIBUTING restates the citation grammar before naming its owner. The design README still says reviewing-code owns "the depth line" (now the risk line) and restates severity and the engine shape. README's Go deeper section retells hygiene sweeps and hand-keeps "eleven legs" (correct today). platform-notes § (c) still pins `workflows/review-panel.js`, removed in #640; check 37 checks a stamp's presence, never its age.
- **Measured against:** `CONTRIBUTING.md` § What belongs in docs/ and § One owner per concept. **How to fix:** Link to owners, generate counts, and cut the per-playbook mirrors to one-line links.
- **Earned place:** (1) P9, for newcomers. (2) Mirrors lag; one false claim, one stale pin. (3) Links. (4) 1,280 lines of mirrors. (5) xref-check checks links only; no test catches drift.
- **From:** L3-F26, L3-F27, L3-F28, L3b-F19, L3b-F20, L2-F08 · **Refutation:** verified; the Go deeper heading is at `README.md:222`, not `:237`. Earlier docs-drift-19e85f96 holds.

#### A50. Runtime text carries history, unreadable design ids and stale terms
- **Severity:** low · **Earned place:** SIMPLIFY · **Impact:** low. · **Priority:** M; with the instruction standard (#597).
- **Locations:** `references/config.md:142-145`; `references/delegation.md:79`, `:138-140`, `:206-213`; `commands/cycle.md:68-70`, `:127-128`; `references/handoff.md:40-46`; `references/ledger.md:63`, `:84`; `playbooks/learning-from-sessions.md:115`, `:128`, `:202`, `:233`; `references/delegated-planning.md:51`; `references/reinforcement-policy.md:53`; `playbooks/profiling-sessions.md:72-74`; `references/checklist.md:119-122`; `references/model-routing.md:68-79`; `playbooks/sweeping-mechanical-changes.md:99`; `playbooks/taking-the-fast-path.md:49`; `playbooks/receiving-review.md:25`; `commands/maintain.md:17`, `commands/review.md:21`, `commands/verify.md:38`, `:40`
- **What's wrong:** Incident narrative and measurements sit in runtime text ("Known gap (§M7)", corpus figures, records "before 2026-12-18"). Runtime text cites ids from uncommitted specs (D1, D4, D-5, "doctor's P6", "the spec's § 2"). model-routing uses "orchestrator" and "coordinator" as two roles, while handoff and delegation use "orchestrator" for the coordinator (93 against 11 uses). Two playbooks name a review panel #640 removed. receiving-review numbers sections §6.0–§6.6 and §10 from a former design document. `$ARGUMENTS` sits inside grammar prose, so the user's text is substituted into those sentences.
- **Measured against:** criterion (a); Anthropic skill-authoring guidance (avoid time-sensitive information; consistent terminology). **How to fix:** Move history to docs/decisions, replace ids with the rule, use one term per role, name sections, and keep `$ARGUMENTS` only where substitution is meant.
- **From:** L3-F21, L3b-F12, L3-F22, L3b-F15, L3b-F21, L3-F23 · **Refutation:** corrected (L3b-F15): "red-team" is not a retired name (reviewing-code.md still dispatches `devcycle:red-team-reviewer`); only "panel" is stale. Earlier argument-interpolation-f5a5c612 holds.

#### A51. Some over-prompting written for older models remains
- **Severity:** low · **Earned place:** disputed: SIMPLIFY (L3b) / WATCH (L3) · **Impact:** low. · **Priority:** S.
- **Locations:** `references/checklist.md:114`, `:127-132`; `playbooks/executing-waves.md:52`, `:119`, `:164`; `agents/implementer.md:60`; `playbooks/finishing-the-cycle.md:77`; `playbooks/reviewing-the-branch.md:7`, `:82`, `:100`, `:123`, `:137`; `references/handoff.md:125`, `:145-150`; `playbooks/scoping-the-request.md:69-93`; `playbooks/sweeping-mechanical-changes.md:31`, `:46`, `:75`, `:85`, `:88`, `:148`; `references/sweep-execution.md:19`, `:22`, `:27`; `playbooks/verifying-on-device.md:108`, `:179`; `playbooks/writing-the-findings-document.md:39`; `playbooks/profiling-sessions.md:151`
- **What's wrong:** Capitalised emphasis aimed mostly at hook-enforced or gating rules, an anti-rationalisation paragraph, and two "Rationalization | Reality" tables. About 620 "never" across the markdown, counted case-insensitively; resume.md has 34 in 320 lines. The layer is otherwise clean (0 CRITICAL, MUST, IMPORTANT or ALWAYS; a strength).
- **Measured against:** Anthropic prompting guidance: aggressive language and anti-laziness prompting cause overtriggering on current models. **How to fix:** Plain statements; drop the tables; keep prohibitions the hook does not enforce.
- **From:** L3-F20, L3b-F11 · **Refutation:** corrected (L3-F20): the 618 figure holds only when counted case-insensitively.

#### A52. The PR write-back path is unused machinery
- **Severity:** low · **Earned place:** SIMPLIFY to a single PR comment · **Impact:** low. · **Priority:** M; in #607.
- **Locations:** `playbooks/writing-the-findings-document.md` (§ Filing the findings to the PR); `scripts/pr-review-post.mjs`; `scripts/pr-diff-anchor.mjs`; `tests/unit/pr-review-post.test.mjs`
- **What's wrong:** No `/devcycle:review` invocation in 49 days and no review-writeback row. The path carries 693 lines, diff anchoring, pending-review merge/park/restore and a 41,815-byte test.
- **Measured against:** P8; the earned-place test. **How to fix:** Post the findings document with `gh pr comment`.
- **From:** L1-F11 · **Refutation:** verified.

#### A53. Three learn-staleness settings drive a nudge that has not changed behaviour
- **Severity:** low · **Earned place:** CONSOLIDATE (two staleness settings into one threshold; the cap into the playbook default) · **Impact:** low. · **Priority:** S; after A11. If the nudge goes, all three go.
- **Locations:** `.claude-plugin/plugin.json:107`; `playbooks/finishing-the-cycle.md` (§ Learn staleness nudge)
- **What's wrong:** None was ever recorded as changed, and learn ran once in 7 weeks despite the nudge.
- **Measured against:** P7; the earned-place test.
- **Earned place:** (1) P7's nudge. (2) None changed. (3) One threshold. (4) Three roster rows, each copied into 8 command blocks, for a nudge that forces nothing. (5) resolve-knobs and dream `--staleness` tests.
- **From:** L1-F08 · **Refutation:** verified.

#### A54. dream.mjs keeps dead options, a hand-kept subcommand list and a 30% comment layer
- **Severity:** low · **Earned place:** REMOVE (dead options and fields); CONSOLIDATE (SUBCOMMANDS into HANDLERS); SIMPLIFY (comments) · **Impact:** low. · **Priority:** S; after A11, which may moot it.
- **Locations:** `scripts/dream.mjs:175-176`, `:349-371`, `:564`, `:597-598`, `:829`, `:858`, `:862-864`, `:1221`; `tests/unit/dream.test.mjs:368`, `:588`, `:596`, `:621`; `tests/unit/dream-subcommands.test.mjs:13-25`; `tests/unit/golden-path.test.mjs:2090`
- **What's wrong:** planCorpus's excludeSelf is false at every call site and only tests pass it. `--plan` tolerates `--run-checks`, which nothing reads. Three manifest fields are read only by tests yet go to the learn model. SUBCOMMANDS is a hand-kept literal of the 20 HANDLERS keys, held by a test that regex-extracts it from source. 375 of 1,240 lines (30%) are comments, with 27 citations to an untracked spec.
- **Measured against:** criteria (a), (b), (f). **How to fix:** Delete the dead option, flag and fields; derive the list from HANDLERS; trim comments to non-obvious constraints. Keep the pre-v0.12 self-attribution arms unless other installs' transcripts are known to lack the old id.
- **Earned place (removals):** (1) No promise; test or compatibility only. (2) No live caller. (3) Deletion is the fix. (4) Small, each kept with a paragraph of justification. (5) Only `dream.test.mjs:368`, `:588`, `:596-621`.
- **Earned place (SUBCOMMANDS):** (1) P8, the learn CLI. (2) The copy only fixes message order. (3) `Object.keys(HANDLERS)`. (4) Three places for one set. (5) `dream-subcommands.test.mjs:23` fails only on drift between the copies.
- **From:** L2b-F08, L2b-F09, L2b-F10 · **Refutation:** corrected: the self-attribution arms were argued from this machine's checkpoint, while `dream.mjs:349-352` keeps the id for other installs; `dream.mjs:1221` notes golden-path C3 leg 1 (`golden-path.test.mjs:2090`) also reads the literal.

#### A55. The learn-loop test clusters stand or fall with the learn loop
- **Severity:** low · **Earned place:** WATCH · **Impact:** low. · **Priority:** with A11.
- **Locations:** `tests/unit/dream.test.mjs:93-1357`, `:1430-3228` (mining, promotions writer, observations, render and landing); `tests/unit/doctor-report.test.mjs:746-830`, `:1285-1315`, `:1898-2135`
- **What's wrong:** About 2,500 behavioural lines that can fail, for a subject that has landed no promotion since 2026-10-07; the doctor sections they render read mostly "unobserved" or "unmeasurable".
- **Condition:** if A11 cuts the promotion machinery, these go with it; keep the `--match`, `--lesson`, `--lessons` cluster (`dream.test.mjs:1919-2045`, `:3295`). Re-look at #604's brainstorm.
- **From:** L5b-F10, L5b-F11 · **Refutation:** verified.

#### A56. Three shell tokenizers each get every quoting fix
- **Severity:** low · **Earned place:** WATCH · **Impact:** low. · **Priority:** with #601.
- **Locations:** `scripts/shell-words.mjs:1`; `hooks/block-destructive-git.mjs:412`; `hooks/lib/poll-guard.mjs:48`
- **What's wrong:** Quoting and heredoc fixes land three times. Merging is not free: the guard denies on ambiguity, which the lenient shellSegments does not.
- **Condition (proposed here; the lens gave none):** if another quoting fix lands in more than one tokenizer, extract a shared lexer with a policy per caller. Re-look at #601.
- **From:** L4-F18 · **Refutation:** corrected: shell-words' header scopes "one owner" to scripts, and the other two live in hooks, so its claim is not false as written.

### Preconditions between findings

- **A1 and A2 before any instruction restructure.** Without them, every file move pays a fixture edit, a log line and broken sentence pins.
- **A11 (the learn verdict) decides** A23, A53, A54 and A55, the promotions half of A41 and the culprit-grammar row of A46. The dream test clusters (L5b-F10) and doctor's learn sections (L5b-F11) earn their place only if learn does.
- **A7, A19 and A14 before A8.** The doctor split needs the transcript adapter, less dead code, and tests that do not touch the real home directory.
- **A8 before A10's doctor edge.** dream and plan-stats stop importing doctor once the corpus reader exists.
- **A26 before A10's platform.js move.** The CommonJS constraint goes with the sweep.
- **A20 before A29.** status-quo is the benchmark's baseline.
- **A28 and A29 shrink A12.** history-inspector is dispatched only at thorough, and plan-drafter only by the grouped and delegated arms. A12 stays needed for on-device-driver and any future Bash agent.
- **The settings prune (A27, A28, A38) before A4,** so fewer keys move when the roster gets one owner.
- **A34 depends on the hygiene WATCH** (no recorded sweep by 2027-02-15 or 2027-03-19).

## 6. Strengths

Confidence for every row: verified by the lens that reported it. Strengths do not pass through refutation. `CHECKED` entries feed only the verdict tree and are not listed here. Rows are ordered by location.

### Defended KEEPs

| Title | Location | Why it matters | Measured against |
| --- | --- | --- | --- |
| Policy settings that are used | `.claude-plugin/plugin.json:31` (gitPolicy, docTrackingPolicy) | P6 names both; `open-pr` in 288 of 289 headers | P6 |
| Spec review pays for itself | `agents/spec-reviewer.md:1` | 160 of 170 reviews returned findings checked against live code ($77.5) | P4 |
| Resume is the normal path | `commands/continue.md:1` | 2,262 invocations in 7 weeks; 238 runs span 6+ sessions | P3, P5 |
| Doctor is P7's measuring tool | `commands/doctor.md:1` | Reports from 10-03 to 12-05 | P7 |
| review shares the audit engine | `commands/review.md:1` | Removing the command saves about 68 lines; the engine stays | P8 |
| Stop is hook-enforced | `commands/stop.md:1`, `hooks/stop-guard.mjs` | 20 stop records in 5 repos | P2, P5 |
| A data-loss guard in a hook | `hooks/block-destructive-git.mjs:1` | Born of a dispatch that destroyed an uncommitted diff; prose alone failed (#165, #235); denies on ambiguity; agent prose points at it | P6, P4; criterion (c) |
| The jobs-pids rule, challenged | `hooks/block-destructive-git.mjs:1179` | Denies a working bash idiom, but the replacement is portable and the zsh helper leak is real; 22 cases | P5, P9 |
| One-rule hooks | `hooks/hooks.json` (block-main-thread-browser, answer-recorder, workload-sensor, dispatch-sensor) | Each has its own test and costs 42–52 ms per call; 3,213 workload rows and 6,044 agent-depth rows feed doctor | P2, P5, P7 |
| Leak sensors | `hooks/leftover-sensor.mjs:1`, `hooks/process-sensor.mjs` | Leaked helpers have filled the disk before | P5 |
| The live review engine | `references/stages.json:20` (branch review) | The "reviewed" in P1; $375, 31% of spend; #625 scales it to the diff | P1, P4 |
| On-device and its auto verdicts | `references/stages.json:24` | 74 of 151 gate corrections happen there; auto-ok used in every Nov–Dec run | P4, P2 |
| Single owners in references | `references/handoff.md:120`, `references/findings.md:11`, `references/output.md:1`, `references/loops.md:3`, `references/checklist.md:3`, `references/platform-sources.md:51`, `references/reinforcement-policy.md:57`, `references/review-comments.md:79`, `references/brainstorm-research.md:60` | Each owns one concept others point at; most are read one section at a time | `CONTRIBUTING.md` § One owner per concept |
| drive.md read section by section | `references/drive.md:29` | 4 section reads, 0 whole-file reads on the hot path | Anthropic progressive disclosure |
| Format migrations | `scripts/cycle-format.mjs:69` | Carry "survives plugin updates" in 246 lines; check 29 holds the contract | P3 |
| Doctor's drift mode | `scripts/doctor.mjs:861` | 41 changelog records, two prose callers; tells "nothing to check" from "clean" | P8 |
| Sensor-health detectors | `scripts/doctor.mjs:838` | sensor-inactive fired in 6–60 sessions per report | P7 |
| The drive lifecycle | `scripts/drive-execution.mjs:750`, `:868`, `:1157` | Every exit path has live evidence in 759 rows; one process owns the lifecycle; the Windows stop path runs on the Windows CI job | P5, P3, P9 |
| Policy as code | `scripts/model-policy.mjs:457` | One module over model-policy.json; its prose table is checked by check 32 | criterion (c), (d) |
| Guards that feed tests | `scripts/refresh-observed-models.mjs:1`, `scripts/risk-calibration.mjs:1`, `scripts/release-scope.mjs:1` | Unpriced-model guard; the risk-lens question's rate cap; the release skill | P7, P2, P6 |
| One run-record validator | `scripts/run-record.mjs:98` | 25 importers plus 4 hooks; validate imports it (earlier F32 fixed) | criterion (d) |
| The stale-cache guard | `scripts/self-dev-check.mjs:169` | Inert elsewhere; 154 of 294 runs are on devcycle itself | P4, P9 |
| The plan parser seam | `scripts/task-files.mjs:1` | 28 importers; earlier F31 converged here (rename and move it) | criterion (d) |
| Temp-dir discipline | `scripts/temp-dir.mjs:1`, `scripts/temp-dir-check.mjs` | Incident #257, about 60 GB a day of leaked fixtures; 0 new dirs after this audit's runs | criterion (f) |
| Checks that guard runtime owners | `scripts/validate.mjs:1009`, `:1113`, `:1131` | Check 16 only reserves a number, 26 reuses citation-grammar, 20 is history-inspector's only guard, 21 guards the release path | criterion (b), P6 |
| Secret and privacy scans | `scripts/redaction-check.mjs:1` | gitleaks reads history; redaction-check covers home paths and session ids | P9 |
| The existing core | `scripts/cli-flags.mjs` and is-main, atomic-write, jsonl, md-field, stamp | 16–63 importers each; none imports a non-utility | criterion (d) |
| The Node-free core | `scripts/depth-bands.mjs` and pricing, md-field-core, drive-row-core, advisor-cost-text | The hooks module's no-Node rule is pinned by `devcycle-mod-closure.test.mjs` | criterion (c) |
| Most-used standalone tools | `skills/write-issue/SKILL.md:1`, `skills/triage-issues` | 41 and 23 invocations in 7 weeks; 13–14-line pointers | P8 |
| Git guard tests | `tests/unit/block-destructive-git.test.mjs:437` | 75 tests spawn the real hook and name every deny-on-ambiguity class | P6 |
| Doctor coverage tests | `tests/unit/doctor-report.test.mjs:1207`, `:559`; `tests/unit/doctor.test.mjs:202`, `:649`, `:3088` | Pin shipped metrics by value, attribution miscounts, pricing ("absent, not zero"), the outer loop and the #315 OOM | P7 |
| Security-boundary tests | `tests/unit/dream.test.mjs:2046`, `:666`; `tests/unit/doctor.test.mjs:2242` | No `verify:` execution without `--run-checks`; no field-line forgery in committed markdown | P6, P7 |
| Lesson delivery tests | `tests/unit/dream.test.mjs:1919` | `--match`/`--lessons` are called by 11 playbooks at runtime | P7 |
| Resume tests | `tests/unit/spec-claims.test.mjs:250` and resume-check, find-state-files, cycle-format fixtures | Behavioural red/green tests for #541/#627 | P3 |
| Hooks-module tests | `tests/mod/guard.test.ts:11`, `tests/mod/observer.test.ts:157` | Drive the module through test events on both CI pins; pin #620 and the discarded budget setting | P5, P6 |
| Release-path tests | `tests/unit/workflows.test.mjs:61` | The fork-PR lookup is tested by replaying the workflow's own jq | criterion (f) |
| Real-loader CI | `.github/workflows/validate.yml:177` | 0.17.0 shipped a manifest the loader rejected | P9 |
| Required-check gate | `.github/workflows/validate.yml:300` | ci-gate.mjs lists exactly which jobs may skip | criterion (f) |
| The OS layer | `workflows/lib/platform.js:1` | Deletion test: process-platform branches, Windows escaping and the real-CLI test guard would reappear in 37 scripts | criterion (d) |
| Hooks-module types | `types/index.d.ts:1` | Named by plugin.json's `types` field | platform layout |

### WATCH items

| Item | Location | Condition | Re-look |
| --- | --- | --- | --- |
| reconcile and its stage | `commands/reconcile.md:1`, `references/stages.json` (receiving-review) | No reconcile run → retire it or make it opt-in | 2027-03-01 |
| verify (standalone) | `commands/verify.md:1` | No standalone use → keep it in-cycle only | 2027-03-01 |
| onboard | `commands/onboard.md:1` | Still unused → trim to its unique part (doc-tracking `.gitignore`, the Test: line); overlaps `/init` | 2027-03-01 |
| Fast path, routine tier and brainstorm-ticket | `references/stages.json:28` | trivial plus routine under 5% of the first 40 triaged cycles on a release with #625 → merge or retire the tiers | 2027-02-15 |
| driveWatch, drivePlugins, handoffNotification | `.claude-plugin/plugin.json:136` | Record them in the run header; any left at default across 50 runs → remove | 2027-03-01 |
| Brainstorm research | `agents/researcher.md:1` | Keep if research changes specs | 2027-02-15 |
| Hygiene sweeps (12 scripts, ~5k lines) | `scripts/hygiene-sweep.mjs:1` | No recorded sweep → remove, or cut to the dead-code sweep, or fold into the merged assessment (L4 would keep it as a domain folder) | 2027-02-15 (L1), 2027-03-19 (L2) |
| Test-hygiene framework rows | `scripts/hygiene-test-units.mjs:26` | No maintain pass runs the test-hygiene sweep → cut to the JS row family | 2027-03-19 |
| stop-guard on every tool call | `hooks/stop-guard.mjs:1` | Once the stop command records a row: none appears → cut the hook back to drive-only | 2027-03-19 |
| Routing bar and its corpus | `scripts/routing-bar.mjs:1` | No rule passes the bar → remove routing-bar, routing-tasks.csv and qualifiedRules | 2027-03-19 |
| The valve exit | `scripts/drive-execution.mjs:806` | valve, ceiling and fallback all stay at 0 → drop the label branch and the resolveReset call | 2027-03-19 |
| Band v1 progress format | `hooks/devcycle-mod.mjs:486` | Drop v1 and move the band fixture to v2 | after 2027-01-26 |
| impact-scoring.md | `references/impact-scoring.md:39` | A playbook starts reading it, or it drifts from impact-ledger.mjs → move its internals to code comments | next assessment (no date given) |
| duplication-check scope | `scripts/duplication-check.mjs:19` | README and docs/ stay outside its corpus | next assessment (no date given) |
| Checks 8 and 17 | `scripts/validate.mjs:1015` | Naming style; a command-count literal raised 7→10 that never blocked | next assessment (no date given) |
| commit-convention CI job | `.github/workflows/validate.yml:300` | PRs are squash-merged, so commit subjects never reach a release | next assessment (no date given) |
| drive-execution.mjs size | `scripts/drive-execution.mjs:1157` | 1,334 lines, 27 commits in 6 months | next assessment (no date given) |

### Forced and generated copies

| Copy | Label | Requirement or source |
| --- | --- | --- |
| The resolve-knobs invocation in 8 commands (`commands/cycle.md:33`) | forced | Platform: `${user_config.KEY}` substitutes only in command text (`references/config.md:34-35`, `docs/platform-notes.md` § (a)); check 2 confines placeholders there |
| Agent `tools:` allowlists (`agents/red-team-reviewer.md:4`) | forced | Platform agent frontmatter; makes reviewers read-only by construction; check 20 |
| Skill frontmatter `name`, `description` (`skills/write-issue/SKILL.md:11`) | forced | Platform skill frontmatter |
| `types/index.d.ts` | forced | Named by plugin.json `types` |
| State-file shape in `tests/fixtures/cycle-format-contract.json` | forced (L3's label) | The format-migration contract, check 29. A repo requirement, not a platform one |
| Stage-entry text (`scripts/stage-entry.mjs`, `resume-check.mjs` output) | generated | From `references/stages.json` |
| Section reads (`read-section.mjs` output) | generated | Prints the owner's own text |
| Plan-check legs and override forms (`playbooks/planning-waves.md:157`) | generated | `plan-check.mjs --help` |
| Evidence-class excerpt spliced into briefs | generated | The coordinator copies it from `references/evidence.md` § Preloading |
| Doctor directory (`playbooks/profiling-sessions.md:133`) | generated | A `node -e` call prints doctorDir() |

### Patterns to keep

| Pattern | Location | Why it matters |
| --- | --- | --- |
| Data owns, prose renders, a check binds | `scripts/model-policy.mjs:457`, `references/model-routing.md` § Roles, check 32 | The right shape for every prose table that restates data (A4, A25, A31) |
| Checks import the owners they check | `scripts/validate.mjs:8` | Each check enforces the live definition; keep it in any split (A9) |
| Capitalised emphasis retired | commands, playbooks, references, agents, skills | 0 CRITICAL, MUST, IMPORTANT or ALWAYS in 9.2k lines |
| History out of runtime reads | `references/handoff.md:155` | All 5 runtime citations of the decision log are bare owner mentions |
| Consistent configuration terms | the instruction layer | "knob" 209 times against 20 "setting" and 26 "option" |
| The one-Bash-call rule has one owner | `references/delegation.md:215` | Still needed below Claude Code 2.1.353 (CI floor 2.1.287) |
| Hooks import scripts, never the reverse | `hooks/` | A one-way dependency the target structure keeps |
| Tests isolated from home, skips explained | `tests/unit/dream.test.mjs:66`, `tests/unit/helpers.mjs:33` | The model for fixing A14 |
| Stage dispatch is data | `references/stages.json:1` | cycle.md and resume.md name it and restate no stage entry |

## 7. Concept inventory

Merged from L3's inventory, L3b's extension and L4's CONSOLIDATE findings. Labels: `harmful` is a second authoritative statement of one fact; `forced` is repetition the platform requires (the requirement is named); `generated` is produced from the owner. Only harmful copies became findings (the last column).

| Concept | Owner | Copies (label) | Finding |
| --- | --- | --- | --- |
| Settings roster | `.claude-plugin/plugin.json` `userConfig` (forced: the platform manifest) | `scripts/resolve-knobs.mjs` ROSTER (harmful); `references/config.md` § The knob roster (harmful); `docs/configuration/README.md:62-78` (harmful); `docs/design/README.md` §7 (harmful, drifted); `docs/platform-notes.md:425-428` options list (harmful, drifted); resolver invocation in 8 commands (forced: `${user_config.KEY}` substitutes only in command text) | A4 |
| Resolution order | `scripts/resolve-knobs.mjs` | `references/config.md:12-30` (harmful) | A4 |
| Stage enum | `commands/cycle.md:147` | `references/stages.json` keys (harmful, check 27); `scripts/lessons.mjs:31`, `scripts/plan-check.mjs:26`, `hooks/lib/run-scope.mjs:6`, `hooks/workload-sensor.mjs:22`, `tests/fixtures/run-record.schema.json` ×5, `scripts/dream.mjs:179`, `scripts/doctor.mjs:135`, `docs/pipeline/README.md` (all harmful; two differ) | A31 |
| State-file shape | `references/resume.md` § The state file | `tests/fixtures/cycle-format-contract.json` (forced per L3: the format contract, check 29); `commands/cycle.md:123-124`, `playbooks/planning-waves.md:196`, `references/branch.md:13-16`, `playbooks/scoping-the-request.md:42-48` (harmful); `playbooks/taking-the-fast-path.md:75`, `playbooks/sweeping-mechanical-changes.md:125` (harmful: name the wrong owner) | A48 |
| Severity vocabulary | `references/findings.md` § Severity | `playbooks/reviewing-the-branch.md:112`, `docs/design/README.md:529-533` (harmful) | A48, A49 |
| Untrusted-content rule | `references/delegation.md:125-134` | `playbooks/triaging-issues.md:11`, `playbooks/writing-issues.md:13`, `playbooks/receiving-review.md:17`, `references/review-comments.md:9`, `references/issue-folding.md:3` (harmful) | A48 |
| One-Bash-call rule | `references/delegation.md` § One Bash call per response | `playbooks/executing-waves.md:118` (a pointer, not a copy) | — |
| Model roles | `references/model-policy.json`, `model-tiers.json` | `references/model-routing.md` § Roles table (harmful per L3, bound by check 32; L4 calls it the pattern to keep); `agents/history-inspector.md:43`, `agents/spec-reviewer.md:43` (harmful reads) | A5 |
| Commit convention | `references/commit-convention.md` | `playbooks/taking-the-fast-path.md:41`, `playbooks/sweeping-mechanical-changes.md:85`, `playbooks/finishing-the-cycle.md:79`, `playbooks/maintaining-the-repo.md:203`, `playbooks/learning-from-sessions.md:313` (harmful, contradict) | A17 |
| Conventional Commit grammar in CI | none | `.github/workflows/validate.yml:248`, `:291`, `scripts/bump-version.mjs:32` (harmful; two scope charsets) | earlier finding only |
| Branch discipline | `references/branch.md` | `references/resume.md:112-116`, `:187-190`; executing-waves step 7 narrative (harmful) | A48, A32 |
| Citation grammar | `references/README.md` § Citation grammar | `CONTRIBUTING.md:85-95`, `.claude/CLAUDE.md:38` (harmful) | A49 |
| Handoff labels and clear rule | `references/handoff.md` | `playbooks/executing-waves.md:217`, `playbooks/planning-waves.md:106`, `docs/pipeline/README.md:230-236` (harmful) | A48 |
| Evidence classes and claim marker | `references/evidence.md` | `references/plan-task-format.md:39-41`, `playbooks/executing-waves.md:96-98`, `agents/implementer.md:92-93` (harmful); the § Preloading excerpt in briefs (generated) | A48 |
| Knob channel | `references/config.md` § Knob channel | `playbooks/planning-waves.md:211-212`, `commands/continue.md:99-100`, `commands/cycle.md:57-58` (harmful) | A48 |
| Profile rows | `references/config.md` § The profile | `references/config.md:137-141`, `playbooks/maintaining-the-repo.md:43` (harmful); the audit-depth row contradicts `playbooks/reviewing-code.md` § 4 | A28 |
| Reviewer write ban | `playbooks/reviewing-code.md:176` | `agents/task-reviewer.md:14-27`, `agents/red-team-reviewer.md:10-14`, `agents/implementer.md:70-75` (harmful; the hook enforces it) | A48 |
| user-correction-at-gate | `references/ledger.md` § The run record | 22 restatements (harmful) | A30 |
| Per-task resume table | `references/resume.md:261-312` | `scripts/wave-setup.mjs:75` taskPosition (harmful; L4 proposes the script as owner); `references/stages.json:18` note (harmful) | A25 |
| Stage dispatch | `references/stages.json` | `stage-entry.mjs` and `resume-check.mjs` output (generated) | — |
| Section reads | the owning reference | `read-section.mjs` output (generated) | — |
| Recurrence verdicts | `scripts/verification.mjs:96` | `playbooks/learning-from-sessions.md:141-151` (harmful, drifted), `playbooks/profiling-sessions.md:102-114` (harmful) | A23 |
| Issue-filing flow | `playbooks/writing-issues.md` | `playbooks/profiling-sessions.md:185-238` (harmful; contradicts on labels) | A22 |
| PR thread resolution | `references/review-comments.md` § The reply-posting contract | `playbooks/receiving-review.md:28-30`, `:80-81`, `:160-163`, `:169-171`, `:185-188` (harmful) | A48 |
| On-device verdict lines | `references/checklist.md` § Verdicts | `playbooks/verifying-on-device.md:123-131`, `:197-202` (harmful) | A48 |
| Churn window | `scripts/hygiene-sweep.mjs:90` CHURN_WINDOW | `references/hygiene-sweeps.md:223-224` (harmful); `agents/history-inspector.md:21-23` with `playbooks/maintaining-the-repo.md:98` (harmful: a competing owner claim) | A46 |
| Plan-check leg count | `scripts/plan-check.mjs:29` LEGS | `README.md:289` (harmful, correct today) | A49 |
| Stamp statuses | `references/platform-sources.md` § Stamp | `docs/platform-assumptions/sources.md:13-16` (harmful) | A49 |
| Single engine shape | `playbooks/reviewing-code.md` § 3 | `docs/design/README.md:248-249` (harmful) | A49 |
| Audit-report tracking row | `references/config.md` § Doc tracking | `playbooks/writing-the-findings-document.md:22-24` (harmful) | A48 |
| Doctor directory | `scripts/doctor.mjs` doctorDir() | `playbooks/profiling-sessions.md:133` (generated) | — |
| Stop reasons | none exported (`scripts/drive-signal.mjs:15`) | `references/drive.md:72`, `scripts/wave-setup.mjs:57`, `tests/fixtures/run-record.schema.json:462-463`, `commands/continue.md:31-34`, `tests/unit/drive-execution-sessions.test.mjs:19` (harmful) | A46 |
| RETRY_CAP | `scripts/wave-setup.mjs:47` | `scripts/task-intake.mjs:39`, `scripts/task-verdict.mjs:39`, `references/resume.md:292-294` (harmful) | A46 |
| Runs-dir root | `scripts/run-record.mjs:53-55` | `scripts/doctor.mjs:977-978`, `scripts/journal.mjs:9-10` (harmful) | A46 |
| Transcript layout | none | `scripts/depth-probe.mjs:207`, `scripts/dispatch-cost.mjs:75`, `scripts/dispatch-health.mjs:98`, `scripts/doctor.mjs:1763`, `scripts/drive-execution.mjs:491`, `scripts/run-transcripts.mjs:6` (harmful) | A7 |
| Culprit-id grammar | none (`scripts/run-record.mjs:20` in practice) | `scripts/promotions.mjs:31`, `scripts/lessons.mjs:46` (harmful, diverge) | A46 |
| Surface directory lists | none (`tests/fixtures/gate-rules.json` declares globs nobody reads) | `scripts/citation-grammar.mjs:15`, `duplication-check.mjs:19`, `xref-check.mjs:19`, `context-report.mjs:18`, `validate.mjs:883` (harmful, differ) | A46 |
| Dispatch Map anchor | `scripts/task-files.mjs#parseDispatchMap` | `scripts/plan-stats.mjs:28-33`, `scripts/plan-bench-corpus.mjs:26-28`, `scripts/brief-completeness-check.mjs:275` (harmful, anchor differently) | A13 |
| Dream subcommand set | `scripts/dream.mjs` HANDLERS | SUBCOMMANDS literal `:829` (harmful) | A54 |
| Redaction runner | none | `scripts/issue-intake.mjs:51`, `scripts/pr-review-intake.mjs:207` (harmful, identical) | A46 |
| Budget figures | `tests/fixtures/*budget*.json` | `docs/decisions/README.md` `budget:` lines (harmful, check 28); `tests/fixtures/gate-rules.json` globs (harmful, check 33); `tests/unit/review-assessment.test.mjs` all-hops gate (harmful) | A1 |
| Shell tokenizing | `scripts/shell-words.mjs` (for scripts) | `hooks/block-destructive-git.mjs:412`, `hooks/lib/poll-guard.mjs:48` (different invariants; WATCH) | A56 |

## 8. Earlier audits

Every earlier finding the run used was re-checked at `90902fe3` and marked holds, fixed or moot. The full per-record table, fixed and moot rows included, is in `.devcycle/research/audit-earlier.md`. Fixed and moot records count as strengths of the work since; they are not repeated here.

| Source | holds | fixed | moot | unverified | total |
| --- | --- | --- | --- | --- | --- |
| Maintenance findings store (94 records) | 30 | 44 | 8 | 12 | 94 |
| Tracked `docs/audits/` reports | 3 | 9 | 0 | 10 | 22 |
| 2026-09-05 whole-repo audit (36 of 64 rechecked) | 14 | 12 | 2 | 8 | 36 |
| 2026-09-20 abstraction audit (12 of 31) | 5 | 6 | 0 | 1 | 12 |
| 2026-08-19 plugin review (17 of 54) | 0 | 16 | 0 | 1 | 17 |

**Lifecycle gap:** no store record carries a `lifecycle` field, so all 94 count as open. The 52 records that are fixed (44) or moot (8) at HEAD still count as open in the store, so it over-counts.

Every `holds` finding:

| Earlier id | Source | Evidence at HEAD (short) | Covered by |
| --- | --- | --- | --- |
| argument-interpolation-f5a5c612 | store | `$ARGUMENTS` in grammar prose in 3 commands | A50 |
| ci-gate-gap-9ad2c979 | store | secret scan skipped after an earlier failure | A35 |
| docs-drift-19e85f96 | store | 17 docs/playbooks mirrors lag their playbooks | A49 |
| docs-drift-9e797048 | store | CONTRIBUTING sends authors to doctor for findTranscriptFiles | A7 |
| docs-drift-cdb961a7 | store | docs/README.md has no link to docs/devcycle/ | none |
| expired-mandate-ffdba6a8 | store | docs/comparisons ships a stale superpowers baseline | none |
| failure-to-reuse-53b2269a | store | store writers bypass atomic-write | A41 |
| gate-blind-spot-c0d1eca0 | store | duplication-check excludes README and docs/ | WATCH (duplication-check) |
| gate-blind-spot-e648ad7e | store | no check resolves links under docs/ | A45 |
| god-module-a5198af0 | store | doctor.mjs still imported for helpers | A8 |
| god-module-dbfdbdbe | store | doctor.mjs grew to 3,920 lines | A8 |
| hot-path-cost-561c5bcd | store | workload-sensor runs git before its cursor check | none |
| misplaced-owner-6c8d799d | store | cost helpers live in doctor.mjs | A8 |
| missing-seam-9fc76eca | store | validate.mjs checks share one block | A9 |
| restated-content-189f7064 | store | untrusted-content rule in 7 files | A48 |
| test-coverage-gap-8bbe9c22 | store | notify tests return early | none: holds in code, but the consequence was refuted (L5-F04): only the floor pin skips |
| test-coverage-gap-b894b390 | store | workflow SHA pins are not format-guarded | none |
| undisclosed-write-3a7b5f8d | store | doctor writes revert-candidates.json on every report | A14 |
| unguarded-duplication-3d630384 | store | Conventional Commit grammar in 3 places, two scope charsets | none |
| unguarded-duplication-87c18203 | store | RETRY_CAP copies | A46 |
| unguarded-duplication-b3c1de76 | store | surface directory lists differ | A46 |
| unpinned-dependency-5cacc303 | store | superpowers dependency has no version | none |
| unrecorded-duplication-38cef452 | store | run-record re-exports gitToplevel | none |
| unrecorded-duplication-47199368 | store | 6 test files still run `git init` inline | none |
| unrecorded-duplication-664fb82d | store | foreign-change-check defines its own normalizePath | none |
| unrecorded-duplication-b593c82b | store | duplication-check and xref-check dir lists differ | A46, A45 |
| unreproducible-identity-a12f62e9 | store | record id hashes a field the format does not store | none |
| unusable-export-689792a7 | store | evidence-completeness-check runs at import | A46 |
| wholesale-context-load-cc69c6ba | store | 195–197 whole-file reference reads | A5 |
| wholesale-context-load-ea00cec5 | store | continue.md always carries Drive mode | A5 |
| depth-bands S5 | docs/audits | a manual resume may override a stop (a decision, not a defect) | none |
| depth-bands S7 | docs/audits | `doctor-planning.mjs:208` hard-codes 150000 | none |
| depth-bands S11 | docs/audits | `plan-strategy.mjs:27` hard-codes 150000 | none |
| M2 | 2026-09-05 | release publish not idempotent | A16 |
| M7 | 2026-09-05 | unknown culprit keys labelled `unclassified` | none (related to A11) |
| M8 | 2026-09-05 | second workflow engine for the sweep | A26 |
| M9 | 2026-09-05 | planning gate as 11 CLIs | none (A20, A29 shrink it) |
| M11 | 2026-09-05 | half the doctor report unconsumed | A33 |
| M15 | 2026-09-05 | xref-check is a second parser | A45, A46 |
| M16 | 2026-09-05 | wave-disjointness answers ok on a plan with no map | none |
| M17 | 2026-09-05 | doctor.mjs mixed responsibilities | A8 |
| M19 | 2026-09-05 | config.md loaded whole by 23 files | A5 |
| M21 | 2026-09-05 | validate tests copy the working tree | A15 |
| M22 | 2026-09-05 | dream tests read real home data | disputed: L5 found the REPO_ROOT runs read only the tracked ledger; the real-home coupling is in doctor's tests (A14) |
| M23 | 2026-09-05 | golden-path prose pins | A2 |
| L5 | 2026-09-05 | Conventional Commit scope charset ×3 | none (= unguarded-duplication-3d630384) |
| L6 | 2026-09-05 | docs/comparisons ships stale | none (= expired-mandate-ffdba6a8) |
| A-H1 | 2026-09-20 | culprit-id grammar copies diverge | A46 |
| A-M5 | 2026-09-20 | measurement core reached through the big module | A8 |
| A-M11 | 2026-09-20 | runtime corpus spelled four times | A46 |
| A-M15 | 2026-09-20 | toolCallsForDispatch never wired | A19 |
| A-L11 | 2026-09-20 | defaultRedactRunner twice | A46 |

## 9. Leads

Metric-only observations, unranked and not refuted. None decides a verdict until a consequence or deletion test confirms it.

- **The plan gate fails most runs** (L2-F09, `scripts/plan-check.mjs:51`): 148 of 242 runs since 2026-11-28; blastRadius is 109 of the 148 failing legs in December. gate-ran records no fix-or-override outcome, so no leg's precision can be judged. An earlier measurement put the stem/hop rule at 0 true and 577 false.
- **doctor may need a manual heap flag** (L2-F10, `scripts/doctor.mjs`): by an earlier record it exits 134 at the default heap on the 4.3 GB corpus. Not run here.
- **The sweep leaves no trace** (L2-F11, `workflows/mechanical-sweep.js:1`): no recorded run; a sweep task writes no run-record row.
- **model-pool follows the model settings** (L2-F12, `scripts/model-pool.mjs:36`): its arithmetic runs only for a set model knob, and all four read `auto` (A27).
- **hygiene-test-units is unexercised** (L2b-F12, `scripts/hygiene-test-units.mjs:26`): 1,567 lines landed in one commit (12bd493d, 2026-12-11); no maintain pass has run since, so the 13 framework rows and 6-language resolvers are backed only by fixtures.
- **The decision log is one 6,147-line file** (L3-F29, `docs/decisions/README.md`): 227 entries; nothing at runtime reads it.
- **Two ceilings sit at their current maxima** (L3-F30, `tests/fixtures/surface-budget.json`): commandMax 192 against cycle.md's 191, playbookMax 327 against learning-from-sessions.md's 327.
- **dispatch-sensor loads 66 files on every subagent stop** (L4-F25, `hooks/dispatch-sensor.mjs:13`): 10,156 lines; cutting model-policy's plan-assemble import removes 4. Load time not measured.
- **About 1,280 test lines cover dev-only tooling** (L5-F16, `tests/unit/plan-bench-pass.test.mjs`): the plan-bench family and cost-model-fit; they go with A20.
- **Most doctor exports are test-only** (L5b-F13, `scripts/doctor.mjs`): 74 imported only by tests and 6 by nothing (the lens counts 103 exports; the baseline counts 99); dream has 24 test-only and 4 unimported. #603 will rewrite most of the 436 doctor and doctor-report tests; doctor-report's coverage test at `:1207` is the pattern that survives.

## 10. Target structure (a proposal to test at the brainstorm and spec gates)

This section proposes; it decides nothing. It is built from L4's `TARGET:` items (L4-F26 to F32, all verified by refutation) and its `TARGET-CUT` strength.

### The hypothesis in #596, element by element

| Element | Verdict | Evidence |
| --- | --- | --- |
| Thin `commands/` | holds with adjustment | 8 of 10 commands are 23–69 lines; cycle.md (191) and continue.md (184) hold real procedure. The 17-line resolver invocation is platform-forced in 8 commands, so "thin" means "the resolver invocation plus a pointer". A6 would move continue's procedure into a script. (L4-F26) |
| One playbook per stage | holds with adjustment | brainstorm and diagnosis enter superpowers skills, and their devcycle notes live in cycle.md; audit shares reviewing-code.md with `/devcycle:review`. Add a devcycle note owner for the superpowers stages. (L4-F27) |
| `references/` prose-only, data separated | does not hold today; holds with adjustment as a target | 6 JSON files (738 lines) sit in references/, and a prefixed mention pulls them into closures (hygiene-sweeps.json, 24,346 B, into maintain's). stages.json stores procedure as JSON strings (the on-device note, 423 characters). The roster is hand-kept data (A4). Constraint: culprits.json is vocabulary the model must read, so the rule is "data in a data folder, read by the model only when it is vocabulary". Moving costs 25 script path literals and 16 prose citations; check 4 catches misses. (L4-F28) |
| `src/core` with domain folders | holds with adjustment | Entry scripts must stay runnable as `node scripts/<name>.mjs`: prose invokes 59 scripts 243 times, plus 127 bare mentions, 24 CI references, 231 test files and 83 docs files, and installed copies resolve scripts in the versioned cache. Only the 111 library modules move freely. platform.js and agent-cli.js stay CommonJS while mechanical-sweep.js requires them (moot after A26). The hooks module needs a Node-free sub-folder. (L4-F29) |
| Dependencies point towards core | does not hold today | execute, state and measure import each other; config imports plan; learn imports the measure god module; 37 scripts import a feature folder; one import cycle. Three edges must be cut (A10). (L4-F30) |
| Hard rules live in hooks or scripts | holds for the costliest rules, with gaps | Held: destructive git, browser use, answer integrity, the stop, poll loops, ceilings, the Node-free closure, the role table bound by check 32. Gaps: agent Bash contracts (A12), the finish push clamp (A18), profile lookups (A28), non-execution resume (A6). Lockstep prose and script pairs: the resume table (A25), stop reasons and the churn window (A46). (L4-F31) |
| Mirrored tests | holds largely | 164 of 170 scripts have a test named for them. A move needs `**` in the CI glob (`node --test tests/unit/*.test.mjs` in CLAUDE.md, CONTRIBUTING.md and validate.yml) and edits to 231 test files with literal script paths. (L4 strength) |
| (missing) a dev-only tier | add it | About 3k lines no installed plugin runs (the plan-bench family, cost-model-fit, refresh-observed-models, risk-calibration, release and CI scripts, canary, always-on-cost, context-report, temp-dir-check, validate and its helpers) ship to every install, because marketplace.json installs source `./`. Runtime prose describes validate checks users never run. (L4-F32) |

### The proposed cut (L4 TARGET-CUT)

- **`scripts/`** stays the CLI tier: the 59 entry scripts prose invokes, unchanged names, each reduced to parsing flags, calling a library and printing.
- **`lib/core/`**: cli-flags, is-main, atomic-write, file-lock, jsonl, stamp, md-field, md-sections, semver, shell-words, temp-dir, byte-tail, sleep, git-identity, tree-hash, generated-paths, doc-paths, plus platform.js and agent-cli.js moved from workflows/lib. `lib/core/pure/` holds the Node-free leaves (depth-bands, pricing, md-field-core, drive-row-core, advisor-cost-text), so the hooks-module constraint becomes a directory rule. `lib/core/claude/` holds the volatile platform adapters: claude-settings, the new transcript module (A7), request-collapse, model-pool, platform-limits.
- **`lib/cycle/`** (state and formats): cycle-format, run-record with its readers, plan-format (task-files renamed), task-ledger, stage-log, stage-entry, ledger-slot, handoff-mark, cycle-position, resume-check, recovery-inventory, find-state-files, move-cycle, and one stop-reason and retry-cap table.
- **`lib/config/`**: resolve-knobs, model-policy (with the hash moved to core), assumption-register, platform-sources and platform-facts, claude-code-floor and claude-code-versions.
- **Domain folders**, each depending only on core, cycle and config: `plan/`, `execute/`, `measure/` (doctor split into corpus, analytics, render and issues), `learn/`, `review/` (lens-results with result-store folded in), `hygiene/` (already standalone).
- **`tools/`**, outside the runtime path: validate split into one file per check, the check scripts, release and CI scripts, plan-bench (if kept), cost-model-fit, refresh-observed-models, risk-calibration.
- **`data/`**: culprits, stages (split into data plus a prose note per stage), model-policy, model-tiers, hygiene-sweeps, platform-sources.
- **Edges to cut:** task-ledger → depth-probe.resolveReset; dream and plan-stats → doctor (through the corpus reader); model-policy → plan-assemble.

### For the user to decide

- **Compatibility rule.** (1) Running cycles: state files carry format 2, and cycle-format migrates older ones; does the restructure keep format 2, or bump it with a migration? (2) Stored settings: Claude Code keeps stored values for removed settings; should resolve-knobs ignore them, warn, or refuse, and for how many releases? (3) Entry-script paths written into plans and briefs by older versions. (4) Historical run records doctor reads (for example review-depth rows).
- **Numeric targets.** Baselines from section 3, with candidate figures to confirm or replace:

| Measure | Baseline | Candidate |
| --- | --- | --- |
| Places to edit to add a setting | 17 gate-forced, plus the reader | ≤ 4 (owner, reader, test, changelog) |
| Places to edit to add a stage | about 17 | ≤ 6 |
| Settings | 17 | set by #600 |
| Whole-file reference reads naming one section | 47 of 197 | 0 |
| Task-reviewer reads per round | 78,664 B | a budgeted figure once agents/ is in the closure budget |
| Closures: cycle, continue, executing-waves | 117 KB, 93 KB, 135 KB | per entry point |
| Prose hops restating a script, per journey | 9, 8, 7 | 0 |
| Runtime scripts | 39,795 lines | minus the dev-only tier (about 3k) and the removals |
| Largest module | doctor.mjs, 3,920 lines | a ceiling per module |
| Always-loaded cost | 1,001 tokens | hold or lower |

## 11. Slices

One-cycle tickets, dependencies first, each mapped to the overhaul step it fits. A slice that matches an open issue names it. A finding split across slices is marked "(part)".

| # | Title | Findings | Target issue | Depends on | Size |
| --- | --- | --- | --- | --- | --- |
| S1 | Safety net: a one-way budget gate, structural golden-path anchors, tracked-file walks, isolated doctor tests | A1, A2, A14, A15, A36 | #597 | — | L |
| S2 | Instruction-writing standard from criteria (a)–(c), applied to the listed violations | A50, A51 | #597 | — | M |
| S3 | Split validate.mjs into one function per check; fold xref-check into it | A9, A45 | #597 | S1 | M |
| S4 | Git safety in code: guard every Bash agent; decide finish's push in a script | A12, A18, A43 | new issue | — | M |
| S5 | Release and CI: a re-runnable release, independent CI steps, no golden-path canary | A16, A35, A37 | new issue | — | S |
| S6 | Remove unused scripts and dead doctor code | A19, A20, A39, A40, A42, A44 | #599 (part 1) | S1 | M |
| S7 | Remove the mechanical sweep | A26 | #599 (part 2) | S1 | M |
| S8 | Prune the settings: model settings, profile columns, planningBudgetUSD; record the WATCH settings in the run header | A27, A28, A38 | #600 (overlaps #553's setting prune) | S1, S6 | L |
| S9 | One owner for the settings roster and the stage lists | A4, A31, A5 (part: commands' config.md reads) | #601 (part 1) | S8 | L |
| S10 | Core library: transcript adapter, run-record readers, plan-format parser, shared constants, layer edges | A7, A10 (part), A13, A25, A41, A46, A56 | #601 (part 2) | S7 | L |
| S11 | One owner per prose rule | A17, A30, A48, A49 | #601 (part 3) | S1, S2 | M |
| S12 | Repo health: fold maintain into review's assessment mode; settle the hygiene WATCH | A34, A5 (part: hygiene-sweeps.md) | #602 | S1 | L |
| S13 | Measurement, structure: split doctor | A8, A10 (part: doctor edge), A47 (part: doctor) | #603 (part 1) | S1, S6, S10 | L |
| S14 | Measurement, content: cut the report to what is read | A22, A24, A33 | #603 (part 2) | S13 | M |
| S15 | Learning: decide and cut the learn loop | A11, A23, A32 (part: advisory write), A47 (part: dream), A53, A54, A55 | #604 | S13 | L |
| S16 | Planning: drop the unused strategy arms; measure the plan-gate lead | A29 | #605 | S6 | M |
| S17 | Execution: agent payloads and execution prose | A3 (part: task-reviewer), A5 (part: executing-waves, delegation, model-routing), A32 (part: executing-waves, drive.md) | #606 | S1, S2 | L |
| S18 | Review, verification, finish and resume | A3 (part: red-team), A5 (part: continue, resume, stage-log, abstraction), A6, A21, A32 (part: round counter, privacy screen), A52 | #607 | S1, S4, S10 | L |
| S19 | Close: re-measure the baseline against the targets; docs and limits against regrowth | — (section 3 baseline; A1's one-way gate) | #608 | all | M |

**#599 must be split.** The removals exceed one cycle. Removing unused scripts and dead doctor code (S6) and removing the sweep, whose prose sits on three hot paths and in 14 golden-path pins (S7), are two cycles. The learn cut (A11) is larger than both and belongs in #604; the maintain merge (A34) belongs in #602. Several other overhaul issues also split: #597 into three slices, #601 into three, #603 into two.

**Open issues this assessment changes:**
- **#553** (prune the config knobs and replace the stage meter): its setting prune overlaps S8 and should move there; its stage-meter part is unaffected.
- **#598** (maintain detects accretion and stale findings): its scope depends on S12. If maintain merges into review's assessment mode, the detection lands there. The hygiene WATCH (no sweep ever recorded) questions adding detection to an unused command. It should also retire the 52 fixed or moot store records (section 8).
- **#478, #482, #483** (more maintain sweeps): they extend a feature with no recorded run. Hold them until the hygiene WATCH resolves, or fold them into S12.
- **#503, #530, #628** (new doctor report content): land them after S13 and S14, with tables in `--json` rather than the markdown report (A33).
- **#172** (cost-anomaly cohort): rests on cohort matching that A24 shows never fills.
- **#548, #546, #278**: moot if S15 cuts the promotion and reinforcement machinery. **#624** stays relevant, because lesson delivery is kept. **#285, #340**: re-check against the cut.
- **#502** (effort per role): with A27, per-role choices live in model-policy.json, not in settings.
- **#568** (re-test the per-line verified marker): overlaps A48's claim-marker copies.
- **#621** (scripts' usage not discoverable): related to A32; coordinate with S17 and S18.
- **#622** (plan-check defects surface late): related to the plan-gate lead; S16.
- **#464–#466** (eval suites): the behavioural alternative to golden-path's sentence pins; relevant to S1.
- **#576** (CI rebuild): its PRs merged into dev, and A35 still holds at HEAD, so S5 is new work.

No open issue matches S4 or S5; each needs a new issue. After this document, the remaining step is to offer drafts of the new issues through the write-issue flow, filing nothing unasked.

## 12. Coverage statement

**What was read, and by whom.**
- Research before the lenses: the structure map, the baseline (three traced journeys and the newcomer test, run in a scratch copy, plus size figures), usage evidence from 294 run records and the doctor reports on disk, earlier-audit re-checks, and the 69 open issues.
- **L1** features and settings (earned place): commands, stages, settings, agents, skills, and the learn, maintain, review and sweep features.
- **L2** rules, checks and scripts (earned place): validate's checks, hooks, and scripts' earned place. **L2b**, a further reader: doctor's report sections, dream's internals, drive-execution's internals, part of hygiene-test-units, tests/mod.
- **L3** instruction layer (criteria a, b): commands, agents, hot-path playbooks and references. **L3b**, a further reader: the 12 playbooks and 17 references L3 judged only by greps and sizes, the README body, docs/design, platform-notes and platform-assumptions.
- **L4** code structure (criteria c, d): scripts, hooks, workflows, the import graph and the #596 hypothesis.
- **L5** tests and checks (criterion f): validate, budget fixtures, golden-path, CI workflows, mod tests, git guard tests. **L5b**, a further reader: doctor.test.mjs, doctor-report.test.mjs, dream.test.mjs.
- The three further readers exceed the engine's lens count, an exception `references/assessment.md` owns; the user chose to open all three branches.
- This document was assembled from the lens results, refutation verdicts and research files only. The assembler read no source code.

**Refutation.** Every ranked finding (139) was checked. Because of the count, refutation was split into two readers by severity band, high and medium (51 verdicts) and low (88), rather than the engine's single reader. 107 were verified, 31 corrected, 1 refuted. Leads, `UNOPENED` items and strengths were not refuted. The five `TARGET` items L4-F26 to F29 and F32 were refuted and feed section 10 only; L4-F30 and F31 also carry concrete defects and are ranked under A10, A12 and A18.

**Refuted:** L5-F04 (the hooks-module notify tests cannot fail in CI). CI run 50523087913 on dev shows the four tests skip only under the floor pin 2.1.287 and run with assertions under 2.1.336.

**Limits.**
- The usage evidence comes from one user and about 10 active repos; 81% of runs are in two repos. Settings evidence cannot tell "left at default" from "set to the default", and 10 of 17 settings are never recorded.
- Transcript command counts cover 7 weeks (2026-11-01 to 2026-12-19). Standalone commands write no run record, so their use is visible only in transcripts.
- doctor was not run (heap risk); doctor figures come from the six reports on disk, the newest from 2026-12-05.
- The doctor CLI tests overwrite the real `~/.claude/devcycle/doctor/revert-candidates.json` (A14). One further reader's test run did so during this audit, so that file is not evidence, and its "nothing flagged" figure in the usage research is void. A real doctor run restores it.
- Earlier-audit marks: 32 rows were not rechecked (unverified), and about 84 findings in the untracked earlier audits were not looked at.
- Strengths carry their lens's verification only.

**Remaining `UNOPENED` items.**
- L2b-F13: doctor.mjs's summarizeSession (`:1256-1460`), readRunRecords (`:977-1100`), attributeForwardFill (`:942`) and the issue-draft section (`:3580-3920`) were not judged line by line; hygiene-test-units.mjs's resolver half (`:939-1567`) was sampled; `tests/mod/harness.ts` was not read, and `tests/mod/*.test.ts` were judged by titles and fixtures.
- L5-F18: the unit suite's wall time and the Windows shard time were not measured, and CI run history was not fetched.
- The branches L2-F13, L3-F31 and L5-F17 left unopened were opened by L2b, L3b and L5b.

**Not checked:** doctor.mjs's session summary, run-record reader, forward-fill attribution and issue-draft internals; the resolver half of hygiene-test-units.mjs; `tests/mod/harness.ts`; unit-suite and Windows-shard timing; the plan-checker family's individual scripts (blast-radius-check, brief-*, interface-lock and others) beyond structure; issue-triage*.mjs, on-device-*.mjs, stop-cycle.mjs, recovery-inventory.mjs, move-cycle.mjs, session-end.mjs, reset-*.mjs and advisor-use.mjs individually; `hooks/mod-sink.mjs` and hooks/lib beyond run-scope and poll-guard; `workflows/lib/agent-cli.js` internals; docs/comparisons, docs/case-studies, docs/known-issues.md, docs/routing.md, docs/configuration/config-changelog.md and CHANGELOG.md; the repo-local `.claude/skills/` release skill; the earned place of the docs/devcycle ledgers.

## 13. Suggested sequencing

S4 → S5 → S1 → S2 → S3 → S6 → S7 → S8 → S9 → S10 → S11 → S12 → S13 → S14 → S15 → S16 → S17 → S18 → S19.


## 14. Findings approval (2026-12-19)

Decided by the user at the findings gate of #596. This section overrides the verdicts and slices above where they differ.

| Verdict | Findings | Decision |
| --- | --- | --- |
| REMOVE | A19, A20, A44, A54 (dead code and dev-only tools) | Approved |
| REMOVE | A26 (mechanical sweep) | Approved. Checked again at the gate: 0 sweep entries and 0 sweep rows in 294 runs; in the plan files, the only task that ever ran with `**Execution:** sweep` is in the 2026-08-07 block-e plan. The other plans only quote the field. A sweep task inside a wave writes no run-record row, so plan files are the only evidence. |
| REMOVE | A38 (planningBudgetUSD) | Approved |
| REMOVE | A37 (golden-path canary job) | Approved |
| CONSOLIDATE | A27, A53, A4 (settings: one owner, fewer knobs) | Approved |
| CONSOLIDATE | A34 (maintain and review's assessment mode) | **Approved in the reverse direction.** Review's assessment mode folds into `/devcycle:maintain`, not the other way round. maintain's scope question asks whether an assessment runs as well. S12 and #598/#602 follow this direction. |
| CONSOLIDATE | A7, A13, A25, A31, A41, A46 (core library facts) | Approved |
| CONSOLIDATE | A17, A22, A23, A30, A48, A49 (one owner per prose rule) | Approved |
| CONSOLIDATE | A12, A18 (git safety into code) | Approved |
| CONSOLIDATE | A39 (preflight into self-dev-check) | Approved |
| CONSOLIDATE | A45 (xref-check into validate) | Approved |
| CONSOLIDATE | A47 (doctor and dream test dedupe) | Approved |
| SIMPLIFY | A11 (learn loop) | **Not cut: kept on a WATCH.** Condition: if no promotion lands by 2027-03-01, cut it to the core: the journal, doctor's "did it hold" check and `--lessons`/`--match` delivery. Until then, S15 cuts nothing from the loop itself. A23 (verdict drift), A53 (one staleness setting) and A54 (dead options, the hand-kept subcommand list, the comment layer) are still fixed as approved. Only A55, the learn-loop test clusters, follows the WATCH. #546, #548 and #278 stay open. |

Slice changes that follow:
- **S12** becomes "Repo health: fold review's assessment mode into maintain; maintain's scope question decides whether an assessment runs", target #602, and #598's detection lands in maintain.
- **S15** becomes "Learning: record the WATCH condition for 2027-03-01; fix A23 and A54 only". It stays in #604 at a smaller size, S or M.
