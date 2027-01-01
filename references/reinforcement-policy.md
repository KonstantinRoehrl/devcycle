# Reinforcement policy — the bars the learn loop reinforces on

The single owner of the numeric thresholds devcycle's learn loop reads when it decides to
escalate a culprit or reinforce a win, and of what each verdict on a promoted lesson means. A playbook, command, or script that needs one of these
numbers names this file and does not restate it.

Every threshold lives here, in one machine-readable block, so no dollar amount, percentile, or
count is ever written twice. Code and tests read the block through
`scripts/reinforcement-policy.mjs`; nothing hardcodes a copy.

## The fields

- **`severityPercentile`** — the cost percentile that marks a culprit "severe", strictly inside
  `(0, 100)`.
- **`culpritRecurrenceBar`** — how many independent runs must name a culprit before it escalates.
- **`winRecurrenceBar`** — how many independent runs must ground a win before it reinforces.
- **`graduationRuns`** — how many runs a reinforced entry survives before it graduates out of the
  probationary set.
- **`minPricedKeysForPercentile`** — the smallest corpus of priced keys from which a cost
  percentile may be derived. Below it, the derived cutoff degrades to `null` (read downstream as
  the recurrence bar) rather than a `$0` fast-track — a missing cost is never coerced to zero.
- **`routingAdvisoryConfidence`** — the two-sided level the routing-advisory bootstrap reports its
  cost-ratio interval at. A conventional statistical setting, not a sample-size bar: a cell that
  cannot separate from its comparator at this level reports `unresolved` and its interval, never a
  weakened recommendation.
- **`routingAdvisoryResamples`** — how many whole-dispatch resamples that bootstrap draws. It fixes
  the interval's own precision, not any property of the data; the run is seeded, so the same
  corpus yields the same interval every time.
- **`routingAdvisoryComparatorFloor`** — how many dispatches a `(requestKind, model)` cell must
  hold before it may serve as its class's comparator. This one *is* a sample-size bar: the
  comparator is chosen by a point estimate and only the ratio is bootstrapped, so a two-row
  comparator's own thinness never enters any interval and its near-constant denominator makes
  every ratio in its class look narrow and far from 1.0. A cell below the floor is still reported
  as a row and named as floor-excluded, never dropped; a class with no eligible cell reports
  `no-comparator` and says why. The floor is on comparator eligibility only — the compared cell
  needs none, because a thin compared cell does produce an interval that spans 1.0 and says so.

## Why the win bar is strictly higher than the culprit bar

The two bars are deliberately asymmetric, and `parsePolicy` throws unless
`winRecurrenceBar > culpritRecurrenceBar`. An unnecessary culprit escalation is cheap and loud:
it surfaces, a human reverts it, and the cost is one wasted round. An under-evidenced win
reinforcement is the opposite — it fails quietly and late, teaching the loop a lesson that was
never really earned, and nothing surfaces it. So the win side demands more corroboration than
the culprit side, and an edit that flattens the asymmetry fails the gate loudly instead of
shipping a silently weakened bar.

## Verdicts

What `scripts/verification.mjs` says about each promoted lesson. A friction lesson is meant to stop its
culprit-id from coming back, a win lesson to make its id come back. Only runs of the lesson's own repository
count. One record per culprit is scored, the newest on the highest rung that no retirement or revert closed;
`notScored` lists the others and why.

- `held` — it works: a friction's id has reached the journal at some date and not since the lesson landed, a win's
  id has come back since, or an r3 check passes. For a friction it still cannot prove that the pattern
  stopped where nothing journals it.
- `recurred` — a friction's id came back after the lesson landed, even where an r3 check passes or was not run.
- `not-adopted` — a win's id has not come back since the lesson landed.
- `broken` — an r3 check that now fails.
- `errored` — an r3 check that could not run to completion (a timeout, an output overflow, a spawn failure): a broken
  harness, never a verdict on the lesson.
- `unobserved` — runs were observed, but a friction's id has never reached the journal at any date, so the
  journal says nothing either way.
- `unmeasurable` — either no run was observed since the lesson landed, or runs were observed but none of them
  carries a culprit, or an r3 check was skipped or cannot be run. The scoreboard's `detail` says which.

**Never report `unobserved`, `unmeasurable` or `errored` as `held`**: a matcher that could not fire is not a clean
bill of health, and a harness that broke is not a measurement.

## The machine block

These values are initial assumptions to calibrate, not measured optima. Revise them here, in this
block, and the readers pick up the new numbers with no code change.

<!-- reinforcement-policy:begin -->
```json
{
  "severityPercentile": 60,
  "culpritRecurrenceBar": 2,
  "winRecurrenceBar": 3,
  "graduationRuns": 3,
  "minPricedKeysForPercentile": 3,
  "routingAdvisoryConfidence": 0.95,
  "routingAdvisoryResamples": 20000,
  "routingAdvisoryComparatorFloor": 5
}
```
<!-- reinforcement-policy:end -->

## Consumers

`scripts/reinforcement-policy.mjs` parses this block and exposes it to the rest of the plugin;
`scripts/validate.mjs` reads it on every run and fails the gate if the block goes missing or any
invariant breaks. Any other reader goes through `scripts/reinforcement-policy.mjs` rather than
re-parsing the file.
