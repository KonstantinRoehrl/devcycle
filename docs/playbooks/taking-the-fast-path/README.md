# Taking the Fast Path

The short way through for a request that triage judged trivial or routine and you confirmed. One session
implements it, one reviewer reads it, and the repo's full checks run once. When the change turns out bigger, it goes
back to the full pipeline.

## What it costs

The target (#675) is at most 12M tokens and 20 minutes agent-active for a routine ticket.

**Sample: one.** One recorded run had `size: routine`: #685 (PR #698, devcycle 0.41.4), measured
before the steps were cut to the ones the playbook has now. No paid replay was run.

**Method.** The run's transcript, triage through finish (its first 38 model turns). Tokens are input,
cache write, cache read and output, per request. Agent-active is wall-clock minus user wait, as
`scripts/perf-mine.mjs` defines it. Steps were assigned by turn, so a turn that did two things counts
under its main one.

| Step | Turns | Tokens | Active s | What it caught |
| --- | --- | --- | --- | --- |
| Triage and setup | 9 | 0.91M | 95 | sized the ticket; one turn lost guessing a playbook path |
| Entry, reference reads, branch | 3 | 0.45M | 20 | read the repo's gate list twice, the first output was cut off |
| Implement and docs | 6 | 1.10M | 118 | the change itself |
| Evidence, report, risk scan, full checks (run 1) | 6 | 1.24M | 190 | red before, green after; scan empty both times; checks green |
| Commit and review | 3 | 0.64M | 119 | see the reviewer row |
| Task reviewer (subagent) | 8 | 0.55M | inside the row above | 1 medium, 3 low, 0 blocking; the medium one changed behaviour |
| Fix findings, full checks (run 2) | 2 | 0.46M | 151 | checks green |
| Close-out: state, stage row, notification, handoff block | 3 | 0.70M | 18 | nothing; asked for a clear the user declined (50 s wait) |
| Finish: preflights and a question | 1 | 0.24M | 8 | the question the medium finding raised |
| Finish: that rework, full checks (run 3) | 1 | 0.24M | 159 | checks green |
| Finish: commit, screens, PR, archive, report | 4 | 0.98M | 54 | screens clean |
| **Total** | **46** | **7.5M** | **930 (15.5 min)** | |

That run was already inside the target. The full check list ran three times, green each time, about
7 of the 15.5 minutes. Tokens went to depth, not to bookkeeping text: from the evidence step on,
every turn re-read 200k to 245k tokens, so a saved late turn is worth about 0.2M. The first turn
already carried 58k tokens of the user's own setup, about 2.2M over the run, which this playbook
cannot reduce. Older `fast-path` runs (before the routine tier) give only stage windows with user wait
included: 7.0 to 11.7 minutes for the fast path and 3.5 to 4.7 minutes for finish, over three runs.

**Step verdicts.**

| Step | Cost in that run | Caught | Verdict |
| --- | --- | --- | --- |
| Branch discipline | under 1 turn | nothing | Keep (mandatory); `review` also checks the branch |
| Before/after evidence | no turn of its own | proved the red | Keep; the report is generated |
| Risk scan, twice | under 1 s each | nothing | Keep both (mandatory gates); the second runs inside `review` |
| Full checks, 3 runs | about 7 min | nothing | Once, after the review |
| Task reviewer | 0.55M, 85 s | 4 findings, one changed behaviour | Keep |
| Status file, state, stage row | about 1 turn | nothing | One `close` call |
| Clear and notification before finish | 2 turns, 0.47M, 50 s wait | nothing | Removed unless the ceiling or fallback rule forces it |
| Handoff block | text in a turn | nothing | Keep, no longer a turn of its own |
| Finish stage | 6 turns, 1.46M | screens clean | Unchanged: shared with the full pipeline, and its screens are safety checks |

**Expected effect (estimate, arithmetic on one run, not a second run).** On that run's shape: about
8 fewer late turns, so roughly 5.7M tokens, and about 285 s less checking, so roughly 10.5 minutes.
Its behaviour-changing finding would now need the second review round, which adds up to 0.55M
tokens and 85 s, so about 6.3M and 12 minutes.

**Unverified.**

- That the trimmed tier meets the budget in a live run. The next routine cycle on the released
  version shows it.
- That it meets the budget in another repo, including the repo that ticket A of #675 comes from. A
  paid replay needs the user's go-ahead, so #675 stays open.
- No script checks that the full checks ran; that stays a playbook step.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — triage's "trivial or routine, after you confirm"
  branch, the short-path alternative to full-pipeline execution.
- Routine tier: when triage records `size: routine`, the same steps run with one commit per
  logical slice and a risk scan before the first commit and again inside `review`. A scan hit,
  or a second package, asks you to escalate to the full cycle or stay routine with the full lens
  review.
- Source: [`playbooks/taking-the-fast-path.md`](../../../playbooks/taking-the-fast-path.md) — what it does, step by step.
