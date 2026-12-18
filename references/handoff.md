# Handoff blocks

The contract for every stage boundary in a devcycle run. Skills and commands name this
file; none of them restate it.

At every boundary: update `.devcycle/state.md`, then emit the handoff block as the
stage's final output. **One block per completed stage, no batching:** when several
stages complete in a single response or session, each stage still emits its own
`## Handoff` block, in order, at that stage's end — never one merged or summary
block for the run. A stage that is entered, then skipped or judged not applicable,
still emits its block: the skip IS the stage outcome. **Two exceptions, and only
these.** A cycle kind that never routes to a stage at all emits nothing for it — a
feature or refactor cycle, which never enters diagnosis, emits no diagnosis block.
And a stage an earlier stage judged inapplicable before entry emits no block of its
own: the judging stage's block carries the skip and its reason, as branch review's
does for on-device when nothing renders (`playbooks/reviewing-the-branch.md`
§ Handoff). The finish stage emits the pipeline's final block. The block shape:

```markdown
## Handoff
- Stage completed: <stage>
- Artifacts: <paths, one per line>
- Lessons read: <N matched / M consulted>
- Carry-overs: <pinned interfaces / open decisions, or "none">
- Context depth: <n> (<pct>% of window, <band>; reset: <action> by the <rule> rule, carried $<c> of $<K> <source>)
- Context action: <Continue | Clear + /devcycle:continue | Fresh session>
- Compaction hint: Keep <X>. Drop <Y>. (present only when the action is `Continue`; every other boundary clears and carries no Keep/Drop payload)
```

`Lessons read:` is populated from the stage's own `--match`/`--lessons` result — the count matched
against the count consulted — and, for the execution stage specifically, from the aggregated
`lessons:` lines across that wave's dispatch return envelopes.

Every boundary also appends one `stage` line to the run record — `run-record.mjs append --kind
stage` with the stage name, its outcome (`complete|blocked|skipped|partial`), `endedAt` as the
boundary time, and `startedAt` as the `updated:` timestamp `state.md` carried when this stage was
**entered** (the value written from
`node "${CLAUDE_PLUGIN_ROOT}/scripts/stamp.mjs" now` when the state file was last rewritten to enter
this stage), never the boundary time.
`[startedAt, endedAt)` is the window `scripts/doctor.mjs` joins cost to: sourcing `startedAt` from
stage entry makes it span the stage's work — including a stage entered in one session and completed
in a later `/devcycle:continue` session, whose cost would otherwise land in `unattributed` or
forward-fill to `devcycle:continue` — and a boundary that emits a handoff block without the record
line leaves that stage's cost unattributable. A stage skipped before entry is the one case with two
lines at one boundary: the judging stage's own, then the skipped stage's, outcome `skipped`, whose
`startedAt` and `endedAt` are both the boundary time — a zero-width window that is charged nothing.

**Mark the handoff ready, last.** After the state rewrite and that `stage` line, and before the
block is emitted, run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff-mark.mjs" --state .devcycle/state.md --ready --action <clear|fresh|continue> --completed '<stage>' [--rule table]`,
with `--action` from the boundary's context action below (`started` and `stopped` are the driver
paths `references/drive.md` owns; `/devcycle:stop` uses `continue`, since a person is present) and, at a wave → wave boundary, `--completed 'wave <n> of <m>'`, and `--rule table` when the boundary's row is fixed rather than a `Reset rule` row and the ceiling override did not decide the action, so the `session-end` row names the table and not the probe's rule. It rewrites the state file's `handoff:` row, whose meaning
`references/resume.md` § The state file owns, and prints the notifications the
`handoffNotification` knob asks for. A `notify: terminal` line is the hooks module's to raise. Send
a `notify: push <message>` line's message with the PushNotification tool, or, where the session has
no such tool, say so and go on: a missing notification never holds a handoff. In a
driven session the call changes nothing.

The run's `workload` record is not a boundary instruction: the `hooks/workload-sensor.mjs`
commit-sensor refreshes it on each commit, so no `stage` boundary carries a step to write it.

`Context depth:` is measured, not estimated: at every boundary this file names, run the depth
probe the stage budget names —
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/delegation.md the-stage-budget`
prints it — and copy its numbers into the field, its `reset:` answer included. At a boundary pass
`--stage <the next stage>`: the reset being priced is the one into that stage. A failed probe is
written `Context depth: unknown (<the probe's one-line reason>)`.

At a wave → wave boundary within execution the first field is instead `Wave completed: <n> of
<m> (stage: execution)`, a session the safety valve ends inside a wave writes
`Session ended mid-wave: <k> of <n> tasks done (stage: execution)`, and a planning checkpoint writes
`Session ended mid-planning: group <k> of <m>`, its context action `Clear + /devcycle:continue`.
`Stage completed:` is reserved for true stage ends, and these are the only four sanctioned first-field labels.

At the planning stage's true end the block carries, directly after `Artifacts:`, the second line
`scripts/plan-stats.mjs` prints, verbatim: `planning: strategy=<s> drafters=<n> est=$X actual=$Y`
(`est` is the whole-stage estimate). A mid-planning checkpoint block omits it:
`playbooks/planning-waves.md` runs `plan-stats.mjs` only once the plan is written.

At the finish stage specifically, the block carries one additional line, directly after
`Artifacts:` — the resolved git policy, in the exact shape `playbooks/finishing-the-cycle.md`
defines. No other stage's block carries this line.

Pick the context action from this table and recommend it to the user explicitly. The block's context
action takes exactly three values — `Continue`, `Clear + /devcycle:continue`, `Fresh session`. A
fixed row gives its own; a `Reset rule` row takes the one the reset rule picks, below.

| Boundary | Action | Keep | Drop |
| --- | --- | --- | --- |
| scoping → brainstorm | Reset rule | scope path, confirmed constraints, open `<tbd>`s | interview transcript, research output |
| scoping → diagnosis (bugs) | Reset rule | scope path, reproduction steps | interview transcript |
| audit → brainstorm (findings selected) | Reset rule | audit path, the selected findings | audit transcript, rejected findings |
| diagnosis → brainstorm (root cause established) | Reset rule | n/a — clears | n/a — clears |
| brainstorm → planning (spec approved) | Reset rule | n/a — clears | n/a — clears |
| planning → execution (plan approved) | Reset rule | n/a — clears | n/a — clears |
| wave → wave (within execution) | Reset rule | n/a — clears (unattended: the driver's next session is the clear, never the rule's) | n/a — clears |
| execution → branch-review | Reset rule | n/a — clears | n/a — clears |
| branch-review → on-device | Fresh session | n/a — clears | n/a — clears |
| branch-review → finish (no rendered surface) | Reset rule | n/a — clears | n/a — clears |
| fast-path → finish | Reset rule | branch, what changed | the implementation conversation |
| sweep → finish | Reset rule | branch, sweep report path | per-file sweep output |
| on-device → finish | Reset rule | n/a — clears | n/a — clears |
| on-device → on-device (Fix) | Fresh session | n/a — clears | n/a — clears |
| finish → on-device (the finish guard returns the cycle) | Reset rule | n/a — clears | n/a — clears |
| receiving-review → (end), in-cycle | Continue | — | — |
| receiving-review → brainstorm (reopen recommended) | Reset rule | `.devcycle/reopen-request.md` | the triage and reply conversation |
| finish → (end) | Continue | — | — |

Bias control at branch review lives in `playbooks/reviewing-code.md` § 4: every lens reviewer and the refutation reader is a fresh-context subagent, so the session that ran execution only orchestrates, and the reset rule decides `execution → branch-review` like any `Reset rule` row. The two `Fresh session` rows (the app and browser environment, not cost) and the two `Continue` rows are fixed: the reset rule never decides them.

**What a `Reset rule` row does.** The depth probe's `reset:` answer, priced for the next stage
(`scripts/reset-rule.mjs` owns the rule), picks the row's action: `Continue` when it answers
`continue` (carrying this context has cost less than a reset into that stage), and
`Clear + /devcycle:continue` on any other answer — `reset`, `reset-at-boundary` (the cost could
not be computed and the fallback bands of `scripts/depth-bands.mjs` say stop), or `unknown`. A
fallback answer says it is one; it is never free to stay. When a `Reset rule` row continues and
its Keep and Drop read `n/a — clears`, the hint keeps the paths the state file records and drops
this stage's working transcript.

## Await the context action — never run past a recommended compact or clear

Emitting the handoff block is NOT permission to continue. **Only a `Continue` action lets the
pipeline proceed past that boundary in the same turn**, and `Continue` is only ever reached
through the table above and the reset rule. For `Clear + /devcycle:continue` and `Fresh session`,
STOP after the block and wait: the user must run `/clear` (or explicitly tell you to continue
anyway) before **any work past that boundary** begins — the next stage, or the next wave
within execution. Every boundary the table names is a boundary in this sense: finishing wave 1
of 3 halts exactly as hard as finishing a stage, and dispatching wave 2's implementers is work
past that boundary.

**Never name the clear while work is in flight.** While any subagent or background task the
current stage dispatched has not handed back, no message — a waiting message, a wave summary, a
budget note — names `/clear`, `/devcycle:continue`, a fresh session or the context action. If
anything is said, it is `still running: <n> pending — don't clear yet`. Safe to clear is what the
`ready` mark records once the boundary completes, never a forecast. An unattended run's `--follow`
and `--wait` watches are watches, not dispatched work. `/devcycle:stop` ends work instead of waiting for
it, so what it stopped is not in flight: its report names `/devcycle:continue` once `left` lists no
subagent or background task, and until then names neither that nor the clear.

**Proceeding without a clear.** When this session goes on past a boundary — a `Continue` action,
or the user telling it to continue anyway — run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff-mark.mjs" --state .devcycle/state.md --pending` before
the next stage's first work.

The gate is unconditional for the agent and overridable only by the user. The orchestrator may
not decide on its own judgment that this particular boundary is cheap enough to run through —
that judgment is what the table and the reset rule already made. How small the plan is, how few waves
are left, and how urgent the run feels are not exceptions; they are the reasons the gate is
written down rather than left to judgment. `/clear` ends the session by design; state the
`/devcycle:continue` resume path in the same message you halt on.

**Unattended execution.** On a cycle opted in at execution start — by the user's answer there, or
by `executionMode=unattended` (`via=knob`) — a driver started by a `/devcycle:continue` the user invoked,
including its automatic restart of a resumable end, counts as the user at the wave → wave boundary
and nowhere else (`docs/decisions/README.md`, 2026-10-13 — Unattended execution: chosen at
execution start, started by /devcycle:continue): every wave still runs in a fresh session, and a
driven session meets every other gate by stopping through `scripts/drive-signal.mjs`. An agent
never opts a cycle in, never answers a gate, and never starts a driver outside the start path
`references/drive.md` holds.

## The ceiling overrides the table

When the probe answers `reset` by the `ceiling` rule, or by
the `fallback` rule, the boundary's context action is `Clear + /devcycle:continue` whatever its
row says, the fixed `Continue` rows included. § Await the context action's gate then carries the
enforcement unchanged: no new work begins in this session. The stage counters only ever delegate
(`references/delegation.md` § The stage budget); they never stop a session.
