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

Read every knob from the `knobs:` line as
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/config.md reading-a-knob-in-a-stage`
prints; none of the resolution is repeated here. What this stage consumes:

- `subagentModel` — routed per `${CLAUDE_PLUGIN_ROOT}/references/model-routing.md`. What it
  resolves to for the `branch-review` role — an explicit model id, binding, or the session tier — is
  what every rule below means by "the branch-review model". § Findings loop's fix dispatches pass the
  same setting to the call that prints their model.
- `reviewFixes` — which findings get a fix, per § Findings loop's step 2; `medium` when the line lacks it.
- The **round cap** for the findings loop is 3.

## Engine selection

Read `${CLAUDE_PLUGIN_ROOT}/playbooks/reviewing-code.md` and follow it — every review runs
`single`, and the risk-lens question and the lens dispatch are its rules (§ 3). The first review
follows them as written. **Every re-review runs one reviewer**, keyed `combined`, whose charter holds
every lens charter of the first review, `addedLenses` included, then the refuter, whatever the diff's
size or the risk signals. A round that finishes a first review that died keeps its own lens set.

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
runs § 3's `select` over the whole branch with `--caller cycle`, which rewrites `.devcycle/review/decision.json`; rounds 2..N reuse that record's engine and never ask again. Once the first review's lenses have returned, and never earlier, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/accepted-findings.mjs" --dir <resultDir>`: it adds the findings of accepted tasks, which no round has read, and a path in its `from` goes to every `propose-merges` of the round as `--from`. In
cycle (the state file names a `run:`), append what the first round to finish ran once its engine returns:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/run-record.mjs" append --run <state.run> --kind event --event review-depth --stage branch-review --riskLenses <none|added|added-driven|skipped> --lensPlan <combined|full>
```

with the `riskLenses` and `lensPlan` values from the decision record.

**After an in-session run** (the state file's `drive:` row carries `walk=session`), round 1's `select` takes `--lensPlan full`, since no task reviewer read any of its commits.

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
   logging the line, since an earlier cycle may have left one, and start from the round's own lens set
   (§ Engine selection). Once the engine returns, log the finished refutation for `<round>`,
   the ledger's round, as
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/stage-log.md the-rule && node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/stage-log.md branch-review`
   print:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/stage-log.mjs" log --state .devcycle/state.md --stage branch-review --key refutation-<round> --ref .devcycle/review/round-<d>`.

   **A round cut off among its fixes is finished first.** When the newest `task=branch` review line is
   a `review-verdict`, first fix its findings that step 2 groups (by the choices logged for it, asking only what
   no line answers, and with `--include` the refs of step 3's `reopened` line of that round) and that no `fix-<round>-<n>` in the stage log
   covers and no commit on the branch fixes (a commit older than that line fixes none of its refs), before the re-review, also when no re-review follows, except at the cap with a blocking finding
   open and no round granted. A group is done when every finding of it is covered by a logged fix, so log
   a committed fix that has no line; step 3 then finishes the round. This spends no round. Edits a
   cut-off fix left in the tree stay, and a fresh implementer continues from them. Read the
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
2. **Only an open `critical` or `high` finding opens another round.** Those are **blocking**;
   `references/findings.md` owns the severity vocabulary, derives blocking from it and says which
   outcomes block. At the cap with a blocking finding open, that round's findings get no fix until the user
   grants another round, and its `medium` ones are listed. A `medium` finding gets one fix, also in the last
   round, and under `all` so does a `low` one. One the re-review still finds is a carry-over and gets no
   second fix. A refuted finding gets none.

   **The fix value says which findings get a fix:** `reviewFixes`, or the value in the newest `review fixes:`
   line of this spec path.

   | Value | Fixed |
   | --- | --- |
   | `high` | `critical` and `high` |
   | `medium` | those and `medium` |
   | `all` | those and `low` |
   | `none` | nothing |
   | `ask` | what the user chooses, below |

   A finding it leaves out is a carry-over from the round it is raised. When the user names a value for this
   review, log `task=branch event=user-decision outcome=review fixes: <value>`, like every line below with the
   round counter's `ref=`. `/devcycle:reconcile` and an on-device fix round take no value and pass no `--fix`;
   the user has chosen each item there, so a finding `blockingLeft` names there is not asked about and is not open. The script groups the findings to fix by the files they share:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/lens-results.mjs" fix-groups --dir <the round directory> [--leave <ref>[,<ref>…]] [--include <ref>[,<ref>…]] [--fix <value>]
   ```

   **Under `ask`,** run it with `--fix ask` once the round is judged, except at the cap with a blocking finding
   open. With `open` empty, ask nothing. Otherwise list each `open` finding by number, severity and symptom, and
   ask ONE AskUserQuestion: **Critical and high** · **Medium and up** · **All** · **None**, each with its `choices`
   agent count, Other naming the findings to fix. Log the answer before any dispatch. One of the four is logged as
   the line above and holds for the rest of the review. Named findings are logged as
   `task=branch event=user-decision outcome=review fixes of round <round>: <their refs>`, run as
   `--fix none --include <their refs>` and hold for that round; a later round asks again.

   **When `blockingLeft` names a finding,** except at the cap with a blocking finding open, show each before any
   dispatch and ask ONE AskUserQuestion:
   **Fix them**, logged as named findings, with those already chosen · **Accept them as known leftovers**, logged as
   `task=branch event=user-decision outcome=blocking findings accepted of round <round>: <their refs>`. An accepted one
   is a carry-over and no longer open. Without an answer the review is `exhausted-unresolved`.

   Print its `summary` before dispatching. Then dispatch one fresh `devcycle:implementer` per group,
   with one brief that lists the group's findings and the spec path and asks for an outcome per finding;
   never the review conversation. A `suspected` finding says so in the brief, and its fix starts by
   reproducing it; when it cannot be reproduced, the implementer reports the commands and output and
   changes nothing. Immediately before each dispatch, run

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/model-policy.mjs" --role implementer --ceiling <this session's own model id> --knob "<subagentModel>" --failures <count>
   ```

   where `<count>` is the highest number of earlier failed fixes of any finding in the group: the
   re-review still raised it, or the fix turned its round's gate red (`0` with no earlier fix).
   Pass the printed `dispatch` as the Agent tool's `model` (no override only when it is `null`) and,
   unless the printed `effort` is `inherit`, that as its `effort`.

   It is an implementer dispatch bound by the same evidence contract every other
   one is, so the brief carries a minted task-id (`branch-fix-<round>-<n>`, `<n>` the group's `n`, the lowest place of its findings, from 1, in `findings` of that round's `_refutation.json`, in the directory `refutation-<round>`'s
   `ref` names) and an `**Evidence:**` class line, and asks the
   implementer to check the fix against the repo conventions it touches, not just satisfy the finding's
   literal wording. A fix that comes back blocked is the user's decision. **A fix report is yours to check**, a gate repair's too, since no intake or task reviewer reads it: run `node "${CLAUDE_PLUGIN_ROOT}/scripts/authored-claims-check.mjs" <its report>` and `node "${CLAUDE_PLUGIN_ROOT}/scripts/evidence-completeness-check.mjs" <its report> --task <its task-id>`, and judge every `note —` line either prints.

   When the user asks for `medium` findings to be left in this review, pass their references in this
   round's `_refutation.json` as `--leave` and log
   `task=branch event=user-decision outcome=medium findings carried over: <their refs>`. References are
   numbered anew each round: `--leave` takes only the line logged after the `review-verdict` of the
   round it groups, and a later round that raises a left finding again logs it under its own references.
3. **Commit, prove, then re-review.** The fix-dispatch brief never instructs the implementer to
   commit; the coordinator commits each fix on receipt and logs `fix-<round>-<n>`
   (the task id's numbers) with `--data '{"sha":"<commit>","findings":[<places>]}'` as `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/stage-log.md the-rule && node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/stage-log.md branch-review`
   print, one commit per group. Each commit follows the rule `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/branch.md committing` prints.
   **Each fix round is proven once.** With the round's fixes committed, start its whole gate in the background at the Bash tool's maximum background timeout:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/fix-round-gate.mjs" --round <round> --ref <the spec path> --plan <the plan's path>
   ```

   With no plan, pass `--cmd "<the whole gate>"` instead. Never type the gate by hand, run it per fix
   or wait for a quieter machine. An uncommitted edit that is not the round's gets
   `--not-in-round <path>`, once per file: never commit it to get past a refusal, and ask the user when
   unsure whose it is. No round closes before the gate answers `green` or `red`. `green` adds no finding. A `red` is
   judged by the group whose fix caused it: a `blocking` group's `critical` and `high` findings are
   open again, whatever the re-review called them. Step 2's call on the re-review's round directory,
   run after the gate has answered, groups them with `--include <their refs there>`, and their fix
   brief names the `evidence` file. As soon as the red is judged, also at the cap, where no such call follows, log
   `task=branch event=gate outcome=round <round> reopened <those refs, comma-separated>` with the round counter's `ref=`, so a
   resumed session knows them. Any other red is repaired by one agent with task id
   `branch-fix-<round>-gate-<k>`, `<k>` the printed `reds`, whose
   brief names the `evidence` file; commit it, log `fix-<round>-gate-<k>` and run the gate again, with
   no reviewer; a repair that changed nothing skips only the commit and its log line. When `stop` is
   `true`, ask whether to grant one more repair, and record a grant as
   `task=branch event=user-decision outcome=gate repair of round <round> granted` with the round
   counter's `ref=`; accepting a red gate is no option. `unrunnable` proves nothing, so the stage does
   not end: the user decides how to get the gate running. `busy` means a call for this checkout is still
   running: call again once it returns.

   **Rounds 2..N are narrow re-reviews, run only after a round that sent a blocking finding to a fix.** Beside the gate, re-run the same engine
   over the fix diff — `<this round's pre-fix HEAD>..<the last fix commit>`, never an earlier
   execution-stage commit.
   The previous round's findings are re-checked through
   `--carry <the previous round directory>/_refutation.json`, with that round's `--fix` and `--include`, and with
   `--leave` naming the `medium` ones the user asked to leave. `--carry` drops a `refuted` one that `--include` does
   not name, so name every reopened finding there.
   When the fixes changed nothing there is no diff, so no lens runs and the refutation reader
   alone judges the carried findings; it still counts as a round. A carried finding that comes back
   refuted is listed as fixed after a commit meant to fix it, and as refuted without one.
4. The loop ends when no blocking finding is open, a red gate included, and, where a round committed a fix,
   the last gate run is `green`: verdict `resolved`, with any residue listed as carry-overs in the handoff.
   A `medium` finding the user asked to leave, or a non-blocking one the fix value left out, is such residue, not an
   open finding, here and in 5's table. With an accepted blocking finding the verdict is `exhausted-with-residue`,
   carried to the pull request. Never close the gate on
   a blocking finding "fixed" without the re-review.
5. **What a round with open findings leads to, in `references/loops.md`'s status words:**

   | Situation | What happens |
   | --- | --- |
   | A blocking finding open, rounds left | Fix every group; one narrow re-review follows. |
   | A blocking finding left unfixed by choice | Step 2's question. No answer: `exhausted-unresolved`, stop and report. |
   | Only medium findings to fix, or `low` ones under `all` | Fix them; once the gate is green, `resolved`, with no re-review. |
   | Cap reached, a blocking finding open or the last round died | `exhausted-unresolved`: fix nothing more, list the open `medium` findings, and stop and report for a user decision, with no hand-off to on-device or finishing. |

**The cap bounds effort, never truth.** Reaching the cap does not convert an outstanding
blocking finding into a pass; `references/loops.md` owns that rule and
the vocabulary for each exhaustion outcome. Severity itself is not this stage's to adjust:
`references/findings.md` owns it, including what may and may not change it.

## Review report

```markdown
## Branch review report
- Engine: <single | single + user-run code-review>
- Risk: <the risk line `playbooks/reviewing-code.md` § 4 names>
- Signals: <the select call's note, or none>
- Branch: <base>..<branch>
- Spec: <path>
- Rounds: <n> of <cap>
- Fix value: <value>, <from the setting | named for this review | chosen in round <n>>
- Findings:
  1. [severity] <symptom first, plain language — what goes wrong, then the mechanism>
- Medium findings: <each, and each `low` one fixed, as fixed in <sha>, fixed in <sha> (proven by the gate only), or carried over, or "none">
- Carry-overs: <every finding left unfixed as [severity] symptom — why, accepted blocking ones first, or "none">
- Refuted: <findings the reader disproved, each with its reason, or "none">
- Verdict: <one of `${CLAUDE_PLUGIN_ROOT}/references/loops.md`'s three values — never an ad-hoc `pass`>
```

The engine line records what actually ran, and its value is one of the two above — no
variants. The risk line says whether the risk scan asked for extra lenses and what the answer was, worded per
`playbooks/reviewing-code.md` § 4. `[severity]` is one of the four values `references/findings.md` defines; the
carry-overs line lists every finding `skipped` names, except a refuted one, with its reason, the first that fits:
`accepted by the user` where an acceptance line of its round names it, `not fixed under <value>` where `skipped` gives
a severity, else what `skipped` says.

Write the report to `.devcycle/reports/branch-review.md`, replacing any earlier one:
`playbooks/verifying-on-device.md`'s fix round reads its `Engine:` and `Risk:` lines.

## Handoff

When the verdict is `resolved` or `exhausted-with-residue`, decide where the cycle goes next. **Skip on-device only when both signals
agree:** the state file's `checklist:` reads `none` (no task reported on-device items), and
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/checklist.md applicability`,
applied over `<base>..<branch>`, returns `nothing renders (<reason>)`. A checklist path means
on-device without a trace; a trace that finds a rendered surface, or any doubt, means on-device
too.

**On a skip:**

Run the boundary call
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md at-a-boundary && node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md await-the-context-action-never-run-past-a-recommended-compact-or-clear`
print once:
`--completed branch-review --next finish --skipped on-device`, which leaves this stage's `stage` line and
on-device's skipped one, with
`--set 'checklist=none — on-device not applicable (<reason>)'`. The block is this stage's; on-device emits
none. `--artifact`: the review report location, the branch, and `on-device: none (no rendered surface)`.
`--carry-over`: the report's `Carry-overs:` entries (or `none`), then
`on-device skipped: <reason>`. The context action is
the reset rule's for the `branch-review → finish (no rendered surface)` row, and the block carries
no `Start the fresh session …` line.

**Otherwise,** run it with `--completed branch-review --next on-device` — the stage the next session
resumes at — adding, when the state file's `checklist:` reads `none`,
`--set 'checklist=none — trace found a rendered surface (<surfaces>); on-device generates one'`, and:

- Artifacts: the review report location and the branch
- Carry-overs: the report's `Carry-overs:` entries (or `none`), followed by `Start the fresh
  session on <model>.` — this stage's job, because the on-device session's model is chosen by
  whoever launches it. `<model>` is whatever the `knobs:` line's `subagentModel`
  resolves to for the `walkthrough` role per `${CLAUDE_PLUGIN_ROOT}/references/model-routing.md`, named
  by its present id.

An `exhausted-unresolved` verdict still emits this stage's block — the outcome IS
the stage result. Run the call with `--next branch-review --outcome blocked`, so the cycle resumes here
rather than at on-device, with the review report as its
artifact, the outstanding blocking findings as its carry-overs, and the stop-for-a-user-decision
outcome stated in the block. The block reports a stop; it never reports a pass.
