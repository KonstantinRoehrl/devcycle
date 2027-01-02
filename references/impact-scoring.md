# Impact scoring

The single owner of how devcycle quantifies what a culprit cost. A playbook, command, or agent
that needs any of this names this file and does not restate it.

## The formula

For one key over one window:

    own(event)        = Σ usd over the agent-cost rows the re-dispatched agent wrote between its dispatch's
                        start and that agent's next dispatch
    attributed(event) = own(event) when a re-dispatch has such rows, else the estimate
                        costByStage[stage] / (non-reviewer dispatches whose startedAt falls in that stage's window)
    pricedImpact      = Σ attributed(event), over every priced event matching the key
    impact            = pricedImpact when every matching event is priced, else null

`impact` is money: the summed cost of every occurrence. It already scales with frequency, so it
is never multiplied by frequency again — that would yield dollars×count and make the rendered
figure meaningless. An event priced by the stage average counts as `estimated`: every event but a
re-dispatch with its own rows. A re-dispatch outside every stage window can still have its own cost.

Always rendered with what stands behind it, never as a bare unitless score: `$X.XX`, then
` from N of M` when only N of the M occurrences are priced, then `(E estimated, R repriced)`.
Tables rank by `pricedImpact`; per-session medians, deltas and trends read `impact`, so a partial
sum never compares against a whole one.

## What "unmeasurable" means, and why it is not zero

A row with no priced event reads `unmeasurable`, never `$0`. An event is unpriced when:

- one of its own cost rows has no `usd`;
- or, with no own row, its stage has no dispatches inside its window or no cost recorded, so there
  is no per-dispatch cost to attribute.

A row with some events priced and some not keeps its priced sum in `pricedImpact`, and its `impact`
is null. A matcher that cannot fire must never read as a clean bill of health.

## Repriced rows

An agent-cost row written before `src/core/pure/pricing.mjs` had its model carries `usd: null` and
`measurement: unpriced-model:<model>`. Once the table has that exact model, the row is priced from
its token counts when it is read, the flat cache-write count at the 5-minute rate, and marked
`repriced`. The record on disk is not rewritten. Those counts are the sum of the row's requests, so for a model
priced by prompt length the row is repriced only when its tier is certain: one request, or a sum within the
lower tier's limit. Otherwise it stays unpriced.

## The grouping key

The key is the culprit-id when the event carries one, else `(event, stage)`. A run written by a
version whose writers journal the culprit (`references/per-task-cycle.md` steps 5–6,
`references/ledger.md`'s `event` row) keys by culprit; an older run keys by `(event, stage)` and
renders as unattributed. The formula is unchanged either way.

## The win ledger

The symmetric half of the formula, owned here and implemented in `scripts/impact-ledger.mjs`: one
period carries a single net figure by pricing wins against the same per-occurrence cost the culprit
side already computes. An entry in `references/culprits.json` may declare two optional fields,
both absent by default — `prevents` only on a win (`kind: "win"`); without them nothing changes:

- `observes` — the derived `<event>:<stage>` keys this entry classifies (any kind). Doctor finds a
  key's entry by slug, then by `observes`, so `re-dispatch:execution` reads as `redispatched-task`.
  On a win it also makes the win countable: the journal names win *events*
  (`first-round-accept:execution`), the vocabulary win *slugs* (`first-round-clean-accept`), and
  `observes` joins them. Without it a win counts only by slug and `novel:<slug>`.
- `prevents` — the culprit keys a held win avoids paying for. Its savings is `occurrences ×
  mean(cost-per-occurrence over every prevented key)` — the **mean**, not the sum, so declaring
  more prevented keys never inflates the figure.

Cost-per-occurrence is measured over a **baseline window that ends at the period's end and extends
backwards past the period's start** — so it contains the period as its most-recent slice and, as far
as the corpus scan's cap reaches, the history before it. Pricing a win inside the period alone would
drive a successful win's baseline toward zero occurrences and the metric would punish success; the
cap bounds how far back the baseline reaches, so the report prints the baseline's resolved span
beside the figures and a savings number is always read against the window that produced it. Both
windows are anchored to the candidates file's period end, so a stale candidates file — or sessions
that arrive after it was written — never leaks past the printed span into either total.

A win whose savings cannot be priced — no occurrences in the period, no `prevents`, or any prevented
key unpriced in the baseline, partly priced included — renders `unmeasurable`, never `$0`; one such unpriced win makes the
whole period's win savings, and so its net, unmeasurable. A period with **no held wins at all** is a
different case: its win savings is an empty sum, a true `0`, so the net is `−cost` rather than
`unmeasurable` — the absence of wins is a measured zero, not missing data.

A key on the `unattributed` sentinel is excluded from both the savings and cost totals **and from
the poison set** — it counts only into `excluded.events`. Because such a key is unmeasurable by
construction, letting it poison the total to null would render the net unmeasurable in most real
periods, so it is dropped before the sticky-unmeasurable fold rather than folded into it.

## The severity cutoff

The reinforcement gate reads the same per-occurrence cost from one more consumer. `culpritCostByKey`
(`scripts/impact-ledger.mjs`) folds the baseline into a culprit-only map — non-win, non-`unattributed`,
measurable keys only — of each culprit's `costPerOccurrence`, so an unpriced key is simply absent, never
`$0`. `scripts/verification.mjs`'s `verify()`/`classifyCandidate` then take a percentile over those
values as the severity cutoff a culprit's `costPerOccurrence × recurrences` must clear before it
escalates. The percentile itself lives in `references/reinforcement-policy.md`, not restated here;
below its `minPricedKeysForPercentile` priced keys the cutoff degrades to `null` (read downstream as
the recurrence bar), never a `$0` fast-track.

## Signals that are derived, not written

Four signals are reconstructed from records that already exist, rather than journaled a second
time. Same-round `verdict` lines collapse to the latest before any of this fires — the reviewer's
`conformance = "pass"` line followed by the green gate's own `conformance = "fail"` line for that
round is one event, not two (the same collapse `qualitySignals` documents and both share):

| Signal | Derived from | Stage |
| --- | --- | --- |
| `review-reject` | a `verdict` line with `blockingCount > 0` or `conformance = "fail"` | `"execution"` |
| `first-round-accept` | a `verdict` line with `round = 1`, `blockingCount = 0`, `conformance = "pass"` | `"execution"` |
| `re-dispatch` | a non-reviewer `dispatch` line with `retryIndex > 0`; each event carries `cause` — `fix-pass` (the previous attempt of the same task and agent type has a `dispatch` row), `redo` (it has none) or `unknown` (a run older than `REDISPATCH_CAUSE_SINCE` in `src/measure/doctor-corpus.mjs`); both causes score, and the report prints the split with the vintage break | the stage active at `startedAt`, else `"unattributed"` |
| `escalation` | among one `taskId`'s non-reviewer `dispatch` lines: any with `tier = "escalated"`, or, where none records a `tier`, `model` differing across them | the stage of the first of those lines, else `"unattributed"` |

`"unattributed"` is a sentinel, not a member of the schema's stage enum or a `costByStage` key —
no stage window ever matches it, so the event has no stage average: unless it is a re-dispatch with
cost rows of its own, it is unpriced, never `$0`.

An explicit `review-reject` event beats the derived one: a run whose `events` carry any explicit
`review-reject` derives none from its verdict lines, so a run written by a version that journals
rejections at the writer is never double-counted, while an older run keeps its derived ones.
