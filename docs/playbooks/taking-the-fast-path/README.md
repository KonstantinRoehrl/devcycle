# Taking the Fast Path

Triage's short in-session alternative to the full pipeline, entered only after triage has judged
the request trivial (a strict checklist, any doubt on any criterion means not trivial) or routine,
and the user has confirmed via the AskUserQuestion gate — this playbook never re-litigates that
verdict, it only executes what it already implies.

Instead of the full scoping → brainstorm → planning → execution → branch-review → on-device
walk, it runs a single in-session pass. The ceremony that gets dropped is subagents, the plan file,
and wave ledger entries — every guardrail that isn't ceremony still binds, evidence discipline
included. The mini-cycle is seven steps:

1. **Branch discipline.** Read the committing rule in `references/branch.md` and never implement on
   the default or an integration branch.
2. **Implement in-session**, following `.devcycle/instructions.md` when triage wrote it, and produce
   the before/after evidence the triage-determined class requires with `capture-evidence.mjs --task
   fast` (`.devcycle/evidence/fast-before.txt` and `fast-after.txt`). A `convention` change's command
   also runs every check the repo lists in `tests/fixtures/required-gate-checks.json`.
3. **Escalation valve.** If implementation reveals the change isn't trivial after all, stop and
   re-enter the normal pipeline at scoping or brainstorm.
4. **Commit** with a subject in the repo's own convention, scoped per `references/commit-convention.md`,
   running `git add -N` first on any newly created file.
5. **Light review.** `fast-path.mjs review` writes `.devcycle/reports/fast.md` from the captures and
   the diff, checks it the way the reviewer will, and prints what exactly one
   `devcycle:task-reviewer` dispatch needs. A second round follows a reject, or a later commit that
   changes behaviour; its reviewer reads the fix's diff and checks the first round's findings. 2
   rounds is the cap. When devcycle cannot tell from the after capture whether a test ran, `review`
   prints a `test-proof:` line, and the accept has to quote a line that shows one did.
6. **Full checks, once**, after every finding and question is settled: the repo's documented list,
   and at least the touched package's whole test command, lint and format check.
7. **Close.** `fast-path.mjs close` refuses a `resolved` status the findings file or the later commits
   do not support, or one that lacks the proof `review` asked for, and refuses on another branch, on a rewritten reviewed commit or, where it would
   move on to finish, on uncommitted tracked files. It writes the status file, the `stage` row and
   `stage: finish`, and prints the handoff block; a rerun prints that block again. The walk goes
   straight on to `playbooks/finishing-the-cycle.md` unless the context ceiling (or the fallback
   bands) forces a clear.

No step shrinks because the change is small: a one-line change still gets its own topic branch,
its own evidence files, and its own single reviewer dispatch — the moment it stops being small,
step 3's valve applies rather than a push to the finish line. This path is the one
`references/delegation.md` exempts from delegate-by-default, since working in-session — rather than dispatching
an implementer subagent — is the entire point of taking it.

## What it costs

The target (#675) is at most 12M tokens and 20 minutes agent-active for a routine ticket.

**Sample: one.** One recorded run had `size: routine`: #685 (PR #698, devcycle 0.41.4), measured
before the trim on this page. No paid replay was run.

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
- Source: [`playbooks/taking-the-fast-path.md`](../../../playbooks/taking-the-fast-path.md) — the
  behavior spec this page summarizes.
