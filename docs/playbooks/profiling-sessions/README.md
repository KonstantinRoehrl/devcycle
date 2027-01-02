# Profiling Sessions

What `/devcycle:doctor` runs. `src/measure/doctor.mjs` measures what sessions cost, how deep their context got and which
models they used; the playbook ranks what to fix. `--drift <path>` instead lists settings a file names that no longer
exist.

`/devcycle:doctor --run <id>` reports the sessions of one run alone, and `--run current` takes the run from this
checkout's state file. The report's scope line says how many of the run's sessions were read (the others have no
transcript left) and how many also belong to another run; such a shared session is counted whole. A session still in
progress counts in the figures and is marked as in progress.

## Reading the report

**Token counts the report could not read.** When a transcript entry's usage block lacks a token count doctor prices,
holds a token count it does not know, or sits on an entry that is not an assistant's, the report adds one caveat
starting `TOKEN FIELDS:` that says the cost shown may be too low. `--json` carries under `usage_field_gaps` how many entries
are affected, which fields and entry types, and which Claude Code versions wrote them.

**Claude Code's own total.** Claude Code writes a running cost total into each session's transcript. The report shows
it beside doctor's figure, and the difference as "not explained": what Claude Code counted and doctor did not. Doctor still
prices every request itself, because that total has no split by stage, agent or date. The table holds the sessions with the
largest difference, `--json` every session (`sessions[].secondTotal`) and the sums (`second_totals`). Unlike the report's
measured total, doctor's figure here includes any provisional estimate for a model the price table lacks. A session is not
compared when it has no total ("no second total"), when a date window cuts it, or when it went on after its last total. Part of
a difference is expected: background calls that leave no transcript entry, and the advisor's calls in sessions from before it
was removed. A caveat starting `COST RECORD:` means Claude Code changed the entry, so doctor could not read it; one starting
`INCOMPLETE SECOND TOTAL:` means Claude Code had no price for a model it ran.

**Findings by where they were caught.** When a run held a review or a gate, the report adds this
section after the stage costs: per plugin version and catch point (task review, branch review, on-device,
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

**What the text report holds.** The text is capped so it can be read in full, at most 320 lines
however large the corpus is: the caveats, the check against Claude Code's own total, the newest matched steps, the Overview and Trend summary,
and the top rows of each list, with a one-line-per-figure appendix. A cost rise or drop is listed only
where both versions have three sessions. `REPORT_CAPS` in `src/measure/doctor-report.mjs` sets each list's length,
and a capped list ends with how many rows it left out and the `--json` key that has them. Only `--json` has every per-session row,
the per-run workload and outcome figures (`runs`), the per-version tables (`version_profile_cohorts`,
`stage_by_version`, `version_cohorts`), the planning breakdown (`planning_breakdowns`), and the
depth-outlier and unpriced-model candidates (`candidates`).

**Long Haiku 5.5 prompts.** A Haiku 5.5 request with more than 100,000 prompt tokens costs five times as much per token, and
doctor prices each request by its own length. A cost row that holds only the sum of several requests and was written before its
model had a price stays unpriced when that sum is above the limit.

**What a problem cost.** A culprit or win row shows the sum of what could be priced, out of how many
occurrences when that is not all of them, and how much of it is a stage average (estimated) or was
priced when read (repriced). A row with nothing priced reads "unmeasurable".
[`references/impact-scoring.md`](../../../references/impact-scoring.md) owns those rules.

**Models the price table lacks.** A model missing from `src/core/pure/pricing.mjs` is excluded from every
dollar figure and reported on its own line. One not older than every priced model in its family is
instead priced provisionally at that family's newest price, shown as `≈$… provisional` beside the
measured total and never folded into it. Cohort and version rows that include such requests carry an
`inferred` note in `--json`, and a revert comparison involving them is skipped and listed in the report.
A cost move between two versions that includes them is neither a rise nor a drop: `--json` keeps its
figures and the reason under `withheld_version_changes`. A matched step between such versions shows
"not compared" for its cost change, and `--json` keeps its figure under `matched_steps`, marked
`unpriced`. `--json` carries the estimate as
`totals.provisional` and the skipped comparisons as `revert_skipped`; `doctor --issue-body unpriced-model` drafts the issue asking for the missing rows.

**Inherited-model counts.** The `inherited-model` compliance candidate counts, per run, the
knob-governed subagents (`KNOB_GOVERNED_AGENTS` in `src/measure/doctor-corpus.mjs`) the hooks module saw spawned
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
- Source: [`playbooks/profiling-sessions.md`](../../../playbooks/profiling-sessions.md) — what it does, step by step.
