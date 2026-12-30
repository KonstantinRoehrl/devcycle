# Profiling Sessions

The standalone command `/devcycle:doctor`'s playbook: profile session cost, context depth, and
model routing, then rank what to fix — entered directly, never as a stage of the guided cycle,
and it starts no cycle.

The playbook never walks transcripts itself; it runs `scripts/doctor.mjs` and reads the finished
report it prints, filling in exactly two marked sections — Highlights and the ranked findings —
and changing nothing else in the rendered document. With no flags the script scans every
transcript under `~/.claude/projects` (`$CLAUDE_CONFIG_DIR/projects` when set) carrying a
`devcycle:`-prefixed attribution id; `--all` widens that to every transcript, tagged or not;
`--since`/`--until` narrow the measurement window within each kept session. A separate
`--drift <path>` mode takes precedence over all of that: it skips cost analysis entirely and flags
stale `userConfig` references in a target file against `docs/configuration/config-changelog.md`.

Interpretation, not transcription, is the playbook's real job: it leads from the report's
workload-adjusted, matched-cohort `## At a glance` figures as the headline, treats the full
historical corpus as supporting evidence, and assigns severity and dollar-impact rank to the
script's unranked candidate lines using the shared findings vocabulary. It also renders the
`## Previously promoted — did it hold` section's verdicts (`held`/`recurred`/`unobserved`/`errored`/
`unmeasurable`/`broken`) straight from the run-record journal via the verification engine, never
by re-running the mining loop, and every run with at least one finding persists to
"YYYY-MM-DD-report.md" in the fixed doctor directory — resolved via "node -e \"import('${CLAUDE_PLUGIN_ROOT}/scripts/doctor.mjs').then(m=>console.log(m.doctorDir()))\"" (DEVCYCLE_DOCTOR_DIR if set, else "~/.claude/devcycle/doctor"). An optional, fully skippable actionability step can draft
a GitHub issue (with write-issue's agent-context section appended below the script's draft,
screened, checked against the open issues of the same title upstream — a hit is
offered a comment instead — and gated by two separate confirmations before anything is posted) or
hand back a `/devcycle:cycle` entry-point string — the playbook itself never starts one.

Two blocks the script renders ride in every cost-analysis reply byte for byte (`--depth` and `--drift` print neither): `## Overview` — a per-version and a
per-stage table over settled sessions, followed by a bullet per stage with its per-version medians, and the notes that read them — and `## Trend summary`, three
lines on cost, stages and how far to trust them. The playbook splices nothing into either and
never rebuilds a figure; it moves the Trend summary to the end of the reply, just ahead of the
actionability step. A version whose requests include an unpriced model is flagged ⚠ with its Δ
withheld, and a corpus that cannot name a direction says `undetermined`.

**Findings by where they were caught.** When a run held a review or a gate, the report adds this
section after Outcome: per plugin version and catch point (task review, branch review, on-device,
pull request), the findings by severity and by outcome, the passes and those that found nothing, the
reviewers' cost and the cost per confirmed (fixed or deferred) finding, with how many of the runs
those two cost figures cover. Below the table are the valid pull-request comments, counted as
missed, and how many gate runs came back red. It cannot see a defect that got past every check. A
run with no recorded pull-request reconcile reads "not known", and a review whose findings could not
be derived, or that left no findings row, reads "not recorded"; neither means zero. A run with such
a review is left out of that catch point's cost columns. A task review is checked by task and round.
Of a branch review or a fast path, a round that no stage boundary or close saw goes unnoticed among
recorded ones. "None recorded" beside a gate means no gate run was recorded, such as when no fix
round was needed. A finding count is neither good nor bad by itself. `--json` carries the same
figures as `findings_by_catch_point`.

**Stages without a run record.** A session with no run record is booked from its transcript: each
turn takes the last command tag before it. A subagent carries no tag of its own, so it takes the
stage the main thread was in when it dispatched it, and one with no dispatch found stays
unattributed. Stage totals are therefore not comparable with reports from before that change.

**What the text report holds.** The text is capped so it can be read in full, at most 300 lines
however large the corpus is: the caveats, the five newest matched steps, the Overview and Trend
summary, six stages of this window, the four newest catch-point rows, eight culprits and compliance signals, three
wins, five cost rises and five drops (only where both versions have three sessions), three runs dearer
than their peers, five promoted lessons, and a one-line-per-figure appendix. A capped list ends with
how many rows it left out and the `--json` key that has them. Only `--json` has the per-session rows,
the per-run workload and outcome figures (`runs`), the per-version tables (`version_profile_cohorts`,
`stage_by_version`, `version_cohorts`), the planning breakdown (`planning_breakdowns`), and the
depth-outlier and unpriced-model candidates (`candidates`).

**What a problem cost.** A culprit or win row shows the sum of what could be priced, out of how many
occurrences when that is not all of them, and how much of it is a stage average (estimated) or was
priced when read (repriced). A row with nothing priced reads "unmeasurable".
[`references/impact-scoring.md`](../../../references/impact-scoring.md) owns those rules.

**Models the price table lacks.** A model missing from `scripts/pricing.mjs` is excluded from every
dollar figure and reported on its own line. One not older than every priced model in its family is
instead priced provisionally at that family's newest price, shown as `≈$… provisional` beside the
measured total and never folded into it. Cohort and version tables that include such requests carry
an `(inferred: …)` mark, and a revert comparison involving them is skipped and listed in the report.
A cost move between two versions that includes them is neither a rise nor a drop: `--json` keeps its
figures and the reason under `withheld_version_changes`. A matched step between such versions shows
"not compared" for its cost change, and `--json` keeps its figure under `matched_steps`, marked
`unpriced`. `--json` carries the estimate as
`totals.provisional` and the skipped comparisons as `revert_skipped`; `doctor --issue-body unpriced-model` drafts the issue asking for the missing rows.

**Inherited-model counts.** The `inherited-model` compliance candidate counts, per run, the
knob-governed subagents (`KNOB_GOVERNED_AGENTS` in `scripts/doctor.mjs`) the hooks module saw spawned
with no model override, printed `observed=<n>/<m>`; `<m>` is every governed subagent traced, in runs
where none inherited too, and an observed-only cohort with none inherited and no self-report
disagreement raises no candidate. `sessions=<n>` on an observed figure counts the runs that traced a
governed subagent, not only those where one inherited. A run with no such trace falls back to the coordinator's own
`modelSource` count, printed `inherited=<n>/<m>`, or `self-reported=<n>/<m>` beside an observed pair,
in which case the model breakdown reads `ran on (observed subagents only)`.
The two are never summed. Either is an exposure count, not a verdict: with a default subagent model
configured, a dispatch without an override resolves to that default on purpose.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — devcycle's guided cycle; `doctor` sits outside
  it as a standalone entry point.
- Source: [`playbooks/profiling-sessions.md`](../../../playbooks/profiling-sessions.md) — the
  behavior spec this page summarizes.

```mermaid
---
title: profiling-sessions — mode split through report and optional actionability
accDescr: Playbook-internal flowchart of the profiling-sessions playbook, from the config-drift-versus-cost-analysis mode split, through running doctor.mjs, splicing its two marked sections and carrying its two overview blocks verbatim, to the persisted report and the optional, fully skippable actionability offer.
---
flowchart TD
    MODE{"config-drift mode requested?"}:::stage
    MODE -->|"yes — --drift &lt;path&gt;"| DRIFT("Resolve config-changelog.md; print file:line findings"):::stage
    DRIFT --> DRIFTOUT(["findings printed — no report file"]):::tool
    MODE -->|no| RUN("Run doctor.mjs over the scoped transcript corpus"):::stage
    RUN --> SPLICE("Splice Highlights + ranked findings into the two marked sections only"):::stage
    SPLICE --> CARRY("Carry the Overview and Trend summary blocks verbatim; Trend summary last in the reply"):::stage
    CARRY --> PERSIST[("<doctor dir>/YYYY-MM-DD-report.md — only when findings exist")]:::structural
    PERSIST --> ACT{"findings worth acting on?"}:::stage
    ACT -->|"yes, optional"| OFFER("Offer per finding: skip / draft issue (two gates) / /devcycle:cycle entry point"):::stage
    ACT -->|no| DONE(["report delivered"]):::tool
    OFFER --> DONE

    classDef stage fill:#EEEDFE,stroke:#534AB7,color:#3C3489;
    classDef tool fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-dasharray:5 5;
    classDef structural fill:#F1EFE8,stroke:#5F5E5A,color:#444441;
```

Playbook-internal — for where profiling sits relative to the pipeline, see
[docs/pipeline/](../../pipeline/README.md).
