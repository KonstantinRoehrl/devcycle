# Reviewing the Branch

The whole-branch review gate between execution and finishing: one review of everything the
branch does, against the spec that ordered it, before on-device verification or finishing.

**Inputs** (from the execution handoff / `.devcycle/state.md`): the branch, the spec file path,
the ledger path (`.devcycle/ledger.md`). These three are all the review needs — the
fresh-context rule that makes that deliberate is owned by
`playbooks/reviewing-code.md`. One further read serves the handoff, not the
review: the `checklist:` line of `.devcycle/state.md`, which § Handoff's on-device decision reads.

This stage, and every agent it dispatches, reports per
`${CLAUDE_PLUGIN_ROOT}/references/output.md`.

Read this stage's lessons: `node "${CLAUDE_PLUGIN_ROOT}/scripts/dream.mjs" --lessons branch-review`. No store, no output.

## Configuration

Read every knob from the `knobs:` line per the knob channel
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/config.md knob-channel`
prints; none of the resolution is repeated here. What this stage consumes:

- `subagentModel` — routed per `${CLAUDE_PLUGIN_ROOT}/references/model-routing.md`. What it
  resolves to for the `branch-review` role — an explicit model id, binding, or the session tier — is
  what every rule below means by "the branch-review model". § Findings loop's fix dispatches pass the
  same setting to the call that prints their model.
- The **round cap** for the findings loop is 3.

## Engine selection

Read `${CLAUDE_PLUGIN_ROOT}/playbooks/reviewing-code.md` and follow it — every review runs
`single`, and the risk-lens question and the lens dispatch are its rules (§ 3).

Before that invocation, the coordinator matches this branch's lessons to what it changed —
`node "${CLAUDE_PLUGIN_ROOT}/scripts/dream.mjs" --match --stage branch-review --files "<the base..branch diff's changed files>"` —
and splices the matched lesson lines it prints (those lines alone, never a whole stage
section) into the reviewer's dispatch as an explicit known-lesson check: *does this diff
re-introduce any matched lesson's mistake?* A lesson line ends in its own `--lesson <id>`
pull hint, so the reviewer fetches the full record on demand instead of being handed it up
front; a concern line carries none and is self-contained, though `--lesson` also accepts its
bracketed id. A match that comes back empty adds no such block.

Invoke it with `scope: {ref: "<base>..<branch>"}`, the spec path as `specPath`, and this
stage's criteria — what the spec requires and forbids, plus the default criteria set — plus the
`resultDir` § Findings loop's step 1 names, and
record the engine line it returns **verbatim** in the report below, with its risk line. Round 1
runs § 3's `select` over the whole branch with `--caller cycle`, which rewrites `.devcycle/review/decision.json`; rounds 2..N reuse that record's engine and its `addedLenses` (key and charter, which each round's lens set includes — `playbooks/reviewing-code.md` § 3) and never ask again. In
cycle (the state file names a `run:`), append what the first round to finish ran once its engine returns:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/run-record.mjs" append --run <state.run> --kind event --event review-depth --stage branch-review --riskLenses <none|added|added-driven|skipped> --lensPlan <combined|full>
```

with the `riskLenses` and `lensPlan` values from the decision record.

**Dirty-tree backstop.** The reviewers this stage dispatches are read-only, and
`playbooks/reviewing-code.md` § 3's backstop checks the tree as each one returns. What a tree left
dirtier means, and that its verdict is discarded and re-run, is owned there.

Never plan a review around the built-in `code-review` skill: why is entry A-8 of
`docs/platform-assumptions/README.md`. It is an opportunistic fold-in only: if the
user has run it on the branch independently, fold its findings in through `propose-merges --from`
(`playbooks/reviewing-code.md` § 3) and record the engine as
`single + user-run code-review`.

## Spec-compliance layer

Review against the spec FILE, not just the diff — a branch can be internally clean, tests
green and diff tidy, and still fail its spec:

1. Read the spec file; enumerate what it requires and what it forbids.
2. Check every requirement against the branch as a whole, not only the changed lines.
3. File findings for anything the spec asks for that the branch does not deliver, and anything
   the branch does that the spec never asked for.
4. Cross-check the ledger: every task it records as committed must actually be on the branch,
   and nothing on the branch should lack a ledger trail. For a `no commit (untracked output)` line,
   the file its `ref=` names must exist instead.

## Findings loop (bounded by the round cap)

1. **Round 1 reviews the whole branch.** Log one `review-round` ledger event per round to
   `.devcycle/ledger.md`, in the shape the ledger defines, with `task=branch`, `outcome=round
   <n> (<engine>)`, and — this stage's binding use of that field — `ref=` set to the spec path
   recorded on the `spec:` line of `.devcycle/state.md`. Log it before the round's reviewers
   are dispatched, so a round that dies mid-flight still counts as spent, and log a
   `review-verdict` event for the round's outcome too, with the same `ref=`.

   **The next round finishes what a dead round started.** A `review-round` line with no later
   `review-verdict` under this spec path is a round that died: it stays spent. The round this entry
   opens logs its own line, runs the engine the dead line names, and reviews the dead round's scope,
   whichever round that was. Its round directory is `.devcycle/review/round-<d>`, `<d>` being one more
   than this cycle's `task=branch event=review-verdict` lines, so a dead round's results wait there for
   the round after it. A dead round's directory resumes from the lens set it saved: with
   `_lenses.json`, the engine dispatches only the lenses `missing` lists (`playbooks/reviewing-code.md`
   § 3), so only the missing lenses and verdicts run. With nothing to resume, remove the directory before
   logging the line, since an earlier cycle may have left one, and start from the full lens set. Once the engine returns, log the finished
   refutation for `<round>`, the ledger's round, per `${CLAUDE_PLUGIN_ROOT}/references/stage-log.md`:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/stage-log.mjs" log --state .devcycle/state.md --stage branch-review --key refutation-<round> --ref .devcycle/review/round-<d>`.

   **A round cut off among its fixes is finished first.** When the newest `task=branch` review line is
   a `review-verdict` and a round is left or granted, first fix its blocking findings, and `medium`
   ones the user did not leave, that have neither a `fix-<round>-<n>` in the stage log nor a commit on
   the branch, before the re-review. This spends no round. Edits a cut-off fix left in the tree stay,
   and a fresh implementer continues from them. This holds for every review, walked or driven. Read the
   log with `node "${CLAUDE_PLUGIN_ROOT}/scripts/stage-log.mjs" read --state .devcycle/state.md --stage branch-review`.

   **The ledger is the round counter, and the count is per cycle.** On entry — including every
   re-entry via `/devcycle:continue` after an `exhausted-unresolved` stop or `/clear` — count the
   `task=branch event=review-round` lines whose `ref=` equals this cycle's spec path; the round
   about to run is that count plus one. Scoping by spec path is what lets a fresh cycle start at
   round 1 in a repo whose ledger is never reset, so it takes the cycle's own dated-and-slugged
   spec path, and a real one: a state file reading `spec: none` cannot enter this stage at all
   (see **Inputs**) — on finding one, stop and say so.

   Within a cycle the count is never restarted. A session that finds it already at the cap
   opens no further round — it re-presents the outstanding blocking findings for a user
   decision, per 5's `exhausted-unresolved` row, and says so when the last round died with no verdict,
   which needs that decision even with no blocking finding open. Only the user may grant rounds beyond
   the cap, and only explicitly: record that as `task=branch event=user-decision outcome=review-cap extended
   to <n>`, treat `<n>` as the cap from then on, and note that granting it via Other also
   appends `user-correction-at-gate` — `references/ledger.md` owns both.
2. **Blocking and `medium` findings re-open the loop.** **Blocking means `critical` or `high`** —
   `references/findings.md` owns the severity vocabulary, derives blocking from it and says which
   outcomes block. A round's blocking and `medium` findings go to a fix
   without a question, each to a fresh `devcycle:implementer` dispatch — brief = the finding plus
   the spec path; never the review conversation. A refuted finding gets none, and `low` findings are
   carry-overs from the round they are raised. A `suspected` finding says so in its brief, and its
   fix starts by reproducing it; when it cannot be reproduced, the implementer reports the commands
   and output and changes nothing. Immediately before each dispatch, run

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/model-policy.mjs" --role implementer --ceiling <this session's own model id> --knob "<subagentModel>" --failures <count>
   ```

   where `<count>` is the number of earlier fixes of this same finding that failed: the re-review
   still raised it, or the fix turned its round's gate red (`0` for a finding's first fix).
   Pass the printed `dispatch` as the Agent tool's `model` (no override only when it is `null`) and,
   unless the printed `effort` is `inherit`, that as its `effort`.

   It is an implementer dispatch bound by the same evidence contract every other
   one is, so the brief carries a minted task-id (`branch-fix-<round>-<n>`, `<n>` the finding's place,
   from 1, in `findings` of that round's `_refutation.json`, in the directory `refutation-<round>`'s
   `ref` names; 0 for a red gate no fix caused) and an `**Evidence:**` class line, and asks the
   implementer to check the fix against the repo conventions it touches, not just satisfy the finding's literal wording. When the user asks for
   `medium` findings to be left in this review, carry them over and log
   `task=branch event=user-decision outcome=medium findings carried over`.
3. **Rounds 2..N are narrow.** The fix-dispatch brief never instructs the implementer to
   commit; the coordinator commits each fix on receipt and logs `fix-<round>-<n>`
   (the task id's numbers) per `${CLAUDE_PLUGIN_ROOT}/references/stage-log.md`.
   **Each fix round is proven once.** With the round's fixes committed, start its whole gate in the background at the Bash tool's maximum background timeout:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/fix-round-gate.mjs" --round <round> --plan <the plan's path>
   ```

   With no plan, pass `--cmd "<the whole gate>"` instead. Never type the gate by hand, run it per fix
   or wait for a quieter machine. An uncommitted edit that is not the round's gets
   `--not-in-round <path>`, once per file: never commit it to get past a refusal, and ask the user when
   unsure whose it is. The next round closes only on `green` or `red`. `green` adds no finding. `red`
   is an open blocking finding of that round: each finding whose fix caused it is open again, whatever
   the re-review called it, and that finding's next fix brief names the `evidence` file (a red no fix
   caused gets a brief of its own). `unrunnable` proves nothing, so the stage does not end: the user
   decides how to get the gate running. `busy` means a call for this checkout is still running: call
   again once it returns.

   Beside the gate, re-run the same engine
   over the fix diff — `<this round's pre-fix HEAD>..<the fix commit>`, never an earlier
   execution-stage commit.
   The previous round's findings are re-checked through
   `--carry <the previous round directory>/_refutation.json`, with `--leave` naming the `medium` ones
   the user asked to leave. `--carry` drops a `refuted` one, so a reopened finding recorded that way goes
   into the next re-review's `_added.json` (`playbooks/reviewing-code.md` § 3).
   When the fixes changed nothing there is no diff, so no lens runs and the refutation reader
   alone judges the carried findings; it still counts as a round. A carried finding that comes back
   refuted is listed as fixed after a commit meant to fix it, and as refuted without one.
4. The loop ends as soon as a round leaves no blocking or `medium` finding open, a red gate included: verdict
   `resolved`, with any residue listed as carry-overs in the handoff. A `medium` finding the user
   asked to leave is such residue, not an open finding, here and in 5's table. Never close the gate on
   "fixed" without the re-review.
5. **What a round with open findings leads to, in `references/loops.md`'s status words:**

   | Situation | What happens |
   | --- | --- |
   | Blocking and medium findings open, rounds left | Fix both; one narrow re-review covers both. |
   | Only medium findings open, rounds left | Fix them; one narrow re-review follows. |
   | The re-review raises or repeats a medium finding, rounds left | The same rule applies. |
   | Cap reached, the last round finished, only medium findings open | `resolved`; they become carry-overs, with no question and no extension. |
   | Cap reached, a blocking finding open or the last round died | `exhausted-unresolved`: stop and report for a user decision, with no hand-off to on-device or finishing. |

**The cap bounds effort, never truth.** Reaching the cap does not convert an outstanding
blocking finding into a pass; `references/loops.md` owns that rule and
the vocabulary for each exhaustion outcome. Severity itself is not this stage's to adjust:
`references/findings.md` owns it, including what may and may not change it.

## In a driven session

Each of these is a `needs-user` stop (`references/drive.md` § A driven session), its `--detail`
naming the finding or lens, with no `--task`:

- The cap is reached with a blocking finding open, or the last round died with no verdict at the cap
  (a failed lens or refutation reader included). Write the report first; the detail opens
  `review cap reached:`, in place of any stop below that leaves no round to run.
- A lens fails its second attempt, or the refutation answer is refused a second time.
- A fix comes back blocked, or the same finding's fix turns its round's gate red a third time.
- A round's gate answers `unrunnable`; the detail gives its `reason`.

Before repeating a step an earlier session stopped at, read the user's answer: the newest
`event=user-decision` line of `task=branch` or `task=drive`.

## Review report

```markdown
## Branch review report
- Engine: <single | single + user-run code-review>
- Risk: <the risk line `playbooks/reviewing-code.md` § 4 names>
- Signals: <the select call's note, or none>
- Branch: <base>..<branch>
- Spec: <path>
- Rounds: <n> of <cap>
- Findings:
  1. [severity] <symptom first, plain language — what goes wrong, then the mechanism>
- Carry-overs: <non-blocking findings accepted as residue, or "none">
- Refuted: <findings the reader disproved, each with its reason, or "none">
- Verdict: <one of `${CLAUDE_PLUGIN_ROOT}/references/loops.md`'s three values — never an ad-hoc `pass`>
```

The engine line records what actually ran, and its value is one of the two above — no
variants. The risk line says whether the risk scan asked for extra lenses and what the answer was, worded per
`playbooks/reviewing-code.md` § 4. `[severity]` is one of the four values `references/findings.md` defines; the
carry-overs line covers `low` findings, and `medium` ones left at the cap or by the user's
decision.

Write the report to `.devcycle/reports/branch-review.md`, replacing any earlier one:
`playbooks/verifying-on-device.md`'s fix round reads its `Engine:` and `Risk:` lines.

## Handoff

When the gate passes, decide where the cycle goes next. **Skip on-device only when both signals
agree:** the state file's `checklist:` reads `none` (no task reported on-device items), and
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/checklist.md applicability`,
applied over `<base>..<branch>`, returns `nothing renders (<reason>)`. A checklist path means
on-device without a trace; a trace that finds a rendered surface, or any doubt, means on-device
too.

**On a skip:**

Run the boundary call of `${CLAUDE_PLUGIN_ROOT}/references/handoff.md` once:
`--completed branch-review --next finish --skipped on-device`, which leaves this stage's `stage` line and
on-device's skipped one, with
`--set 'checklist=none — on-device not applicable (<reason>)'`. The block is this stage's; on-device emits
none. `--artifact`: the review report location, the branch, and `on-device: none (no rendered surface)`.
`--carry-over`: the accepted non-blocking findings (or `none`), then
`on-device skipped: <reason>`. The context action is
the reset rule's for the `branch-review → finish (no rendered surface)` row, and the block carries
no `Start the fresh session …` line.

**Otherwise,** run it with `--completed branch-review --next on-device` — the stage the next session
resumes at — adding, when the state file's `checklist:` reads `none`,
`--set 'checklist=none — trace found a rendered surface (<surfaces>); on-device generates one'`, and:

- Artifacts: the review report location and the branch
- Carry-overs: the accepted non-blocking findings (or `none`), followed by `Start the fresh
  session on <model>.` — this stage's job, because the on-device session's model is chosen by
  whoever launches it. `<model>` is whatever the `knobs:` line's `subagentModel`
  resolves to for the `walkthrough` role per `${CLAUDE_PLUGIN_ROOT}/references/model-routing.md`, named
  by its present id.

An `exhausted-unresolved` verdict at the cap still emits this stage's block — the outcome IS
the stage result. Run the call with `--next branch-review --outcome blocked`, so the cycle resumes here
rather than at on-device, with the review report as its
artifact, the outstanding blocking findings as its carry-overs, and the stop-for-a-user-decision
outcome stated in the block. The block reports a stop; it never reports a pass.
