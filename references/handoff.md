# Handoff blocks

The contract for every stage boundary in a devcycle run. Skills and commands name this
file; none of them restate it. A stage that ends through the boundary call reads § At a boundary and
§ Await the context action; the other sections say what the call does with the rest.

## At a boundary

At every boundary of a cycle, run this once, then emit the lead line and block it prints, unchanged, as
the stage's final output:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/stage-boundary.mjs" --state .devcycle/state.md --completed <stage> --next <stage>
```

`--next` is the stage the next session resumes at (`done` once the cycle is over); a stage that stops
where it is, waiting on the user, adds `--outcome blocked` and is never told to `Continue`. The call writes
`stage:` and `updated:`, so write neither by hand at a boundary. `--set <key>=<value>` writes another state
row; `--artifact`, `--lessons` and `--carry-over` fill the block. Single-quote every value. After a failed
step it names, fix the cause and rerun the same call, which writes nothing twice. The call also records
what the stage's reviews found (`references/ledger.md` § The findings row); a `findings not recorded:`
line it prints is a notice, never a stop.

Recommend the context action the call prints to the user explicitly. Never pass the depth probe's
`--stage` flag inside a stage; the call passes it.

**One block per completed stage, no batching:** when several
stages complete in a single response or session, each stage still emits its own
`## Handoff` block, in order, at that stage's end — never one merged or summary
block for the run. A stage that is entered, then skipped or judged not applicable,
still emits its block: the skip IS the stage outcome. **Two exceptions, and only
these.** A cycle kind that never routes to a stage at all emits nothing for it — a
feature or refactor cycle, which never enters diagnosis, emits no diagnosis block.
And a stage an earlier stage judged inapplicable before entry emits no block of its
own: the judging stage's block carries the skip and its reason, as branch review's
does for on-device when nothing renders (`playbooks/reviewing-the-branch.md`
§ Handoff). The finish stage emits the pipeline's final block.

`Lessons read:` is populated from the stage's own `--match`/`--lessons` result — the count matched
against the count consulted — and, for the execution stage specifically, from the aggregated
`lessons:` lines across that wave's dispatch return envelopes.

A `notify: terminal` line is the hooks
module's to raise. Send a `notify: push <message>` line's message with the PushNotification tool, or,
where the session has no such tool, say so and go on: a missing notification never holds a handoff. In a
driven session neither call marks anything.

## Await the context action — never run past a recommended compact or clear

Emitting the handoff block is not permission to continue. Only a `Continue` action lets the
pipeline proceed past that boundary in the same turn, and `Continue` is reached only
through the table in § The context action and the reset rule. For `Clear + /devcycle:continue` and `Fresh session`,
stop after the block and wait: the user must run `/clear` (or explicitly tell you to continue
anyway) before **any work past that boundary** begins — the next stage, or the next wave
within execution. Every boundary the table names is a boundary in this sense: finishing wave 1
of 3 halts exactly as hard as finishing a stage, and dispatching wave 2's implementers is work
past that boundary.

**Never name the clear while work is in flight.** While any subagent or background task the
current stage dispatched has not handed back, no message — a waiting message or a wave summary —
names `/clear`, `/devcycle:continue`, a fresh session or the context action. If
anything is said, it is `still running: <n> pending — don't clear yet`. Safe to clear is what the
`ready` mark records once the boundary completes, never a forecast. An unattended run's `--follow`
and `--wait` watches are watches, not dispatched work. `/devcycle:stop` ends work instead of waiting for
it, so what it stopped is not in flight: its report names `/devcycle:continue` once `left` lists no
subagent or background task, and until then names neither that nor the clear.

**Proceeding without a clear.** A `Continue` output already carries the pending mark and the next
stage's entry (planning → execution leaves both to the execution resume). When the user tells this session
to go on past a clear, run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff-mark.mjs" --state .devcycle/state.md --pending` before
the next stage's first work. A walked session that ends its turn after a `Continue` ready
mark without a pending one is sent back once by `hooks/proceed-guard.mjs`; ending the turn
again ends it.

The gate is unconditional for the agent and overridable only by the user: the table and the reset
rule already made the judgment that a boundary is worth a clear, so plan size, waves left and
urgency are not exceptions. `/clear` ends the session by design; state the
`/devcycle:continue` resume path in the same message you halt on.

An agent never opts a cycle in, never answers a gate, and never starts a driver outside the start
path `references/drive.md` holds. One exception, for one cycle: a request that delegates hands the agent the triage confirmation and brainstorm
(`references/delegated-approval.md`, `docs/decisions/README.md`, 2026-12-27 — A request can delegate
triage and spec approval). It never opts the cycle in.

## What the call records

Every boundary also appends one `stage` line to the run record, which the call writes: the stage, its
outcome (`complete|blocked|skipped|partial`, `--outcome`), `endedAt` as the boundary time, and
`startedAt` as the `updated:` timestamp `state.md` carried when this stage was **entered**, never the
boundary time.
`[startedAt, endedAt)` is the window `scripts/doctor.mjs` joins cost to, so `startedAt` comes from
stage entry: the window then spans the stage's work, including a stage entered in one session and
completed in a later `/devcycle:continue` session. A stage skipped before entry (`--skipped <stage>`) is
the one case with two lines at one boundary: the judging stage's own, then the skipped stage's, outcome
`skipped`, both times the boundary time — a zero-width window that is charged nothing.

The run's `workload` record is not a boundary instruction: the `hooks/workload-sensor.mjs`
commit-sensor owns writing it, so no `stage` boundary carries a step for it.

## Writing the block yourself

The block shape:

```markdown
<the lead line, worded by handoff-mark.mjs, verbatim>

## Handoff
- Stage completed: <stage>
- Artifacts: <paths, one per line>
- Lessons read: <N matched / M consulted>
- Carry-overs: <pinned interfaces / open decisions, or "none">
- Context depth: <the probe's line, verbatim, after its leading "depth: ">
- Context action: <Continue | Clear + /devcycle:continue | Fresh session>
```

**The ready mark comes last**, after the state rewrite and that `stage` line; the call makes it. A
standalone `/devcycle:verify` owns no cycle: it writes the block itself, with no call, no state write and
no mark. The fast path's `boundary: clear` and a session relaying a driven run do not run the call either,
since the state and the `stage` line are already written. They emit the block above themselves (the depth is
`scripts/depth-probe.mjs`'s line for the next stage) and mark it with
`node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff-mark.mjs" --state .devcycle/state.md --ready --action <clear|fresh|continue> --completed '<stage>' [--rule table]`
(`started` and `stopped` are the driver's, `references/drive.md`; `/devcycle:stop` uses `continue`),
`--rule table` when a fixed row of § The context action decided, opening the block with its `lead:` line.
`references/resume.md` § The optional rows owns the `handoff:` row.

`Context depth:` is measured, not estimated: the call runs the depth probe with `--stage <the next stage>`,
which prices the reset into it and, at a stage change, the carry expected over it. A failed
probe is written `Context depth: unknown (<the probe's one-line reason>)`
and asks for a clear, unless the boundary ends the cycle.

At a wave → wave boundary within execution (`--wave <n>/<m>`) the first field is instead `Wave completed: <n> of
<m> (stage: execution)`, a session the safety valve ends inside a wave (`--mid-wave <k>/<n>`) writes
`Session ended mid-wave: <k> of <n> tasks done (stage: execution)`, and a planning checkpoint
(`--planning-group <k>/<m>`) writes `Session ended mid-planning: group <k> of <m>`. All three keep `--next`
at the current stage, and the last two always clear.
`Stage completed:` is reserved for true stage ends, and these are the only four sanctioned first-field labels.

At the planning stage's true end the block carries, directly after `Artifacts:`, the second line
`scripts/plan-stats.mjs` prints, verbatim: `planning: strategy=<s> drafters=<n> est=$X actual=$Y`
(`est` is the whole-stage estimate); at the finish stage, the resolved git policy, in the exact shape
`playbooks/finishing-the-cycle.md` defines. Pass either as `--after-artifacts`; no other block carries one.

## The context action

The call picks the context action from this table. It takes
exactly three values — `Continue`, `Clear + /devcycle:continue`, `Fresh session`. A
fixed row gives its own; a `Reset rule` row takes the one the reset rule picks, below.

| Boundary | Action |
| --- | --- |
| scoping → brainstorm | Reset rule |
| scoping → diagnosis (bugs) | Reset rule |
| audit → brainstorm (findings selected) | Reset rule |
| audit → (end) (no finding selected) | Continue |
| diagnosis → brainstorm (root cause established) | Reset rule |
| diagnosis → scoping (scope overturned) | Reset rule |
| brainstorm → planning (spec approved) | Reset rule |
| planning → execution (plan approved) | Reset rule (under a `walk=session` drive row: always a clear) |
| wave → wave (within execution) | Reset rule (unattended: the driver's next session is the clear, never the rule's) |
| execution → branch-review | Reset rule |
| branch-review → on-device | Fresh session |
| branch-review → finish (no rendered surface) | Reset rule |
| fast-path → finish | Continue |
| on-device → finish | Reset rule |
| on-device → on-device (Fix) | Fresh session |
| finish → on-device (the finish guard returns the cycle) | Reset rule |
| receiving-review → (end), in-cycle | Continue |
| finish → (end) | Continue |

Bias control at branch review lives in `playbooks/reviewing-code.md` § 4: every lens reviewer and the refutation reader is a fresh-context subagent, so the session that ran execution only orchestrates, and the reset rule decides `execution → branch-review` like any `Reset rule` row. The `Fresh session` rows (the app and browser environment, not cost) and the `Continue` rows are fixed: the reset rule never decides them.

**What a `Reset rule` row does.** The depth probe's `reset:` answer, priced for the next stage
(`scripts/reset-rule.mjs` owns the rule), picks the row's action: `Continue` when it answers
`continue`, and `Clear + /devcycle:continue` on any other answer — `reset`, `reset-at-boundary` (the cost could
not be computed and the fallback bands of `scripts/depth-bands.mjs` say stop), or `unknown`. A
fallback answer says it is one; it is never free to stay.

## Unattended execution

On a cycle opted in at execution start — by the user's answer there, or
by `executionMode=unattended` (`via=knob`) — a driver started by a `/devcycle:continue` the user invoked,
including its automatic restart of a resumable end, counts as the user at the wave → wave boundary
and nowhere else (`docs/decisions/README.md`, 2026-10-13 — Unattended execution: chosen at
execution start, started by /devcycle:continue): every wave still runs in a fresh session, and a
driven session meets every other gate by stopping through `scripts/drive-signal.mjs`.

## The ceiling overrides the table

When the probe answers `reset` by the `ceiling` rule, or by
the `fallback` rule, the boundary's context action is `Clear + /devcycle:continue` whatever its
row says, the fixed `Continue` rows included. § Await the context action's gate then carries the
enforcement unchanged: no new work begins in this session. The stage counters only ever delegate
(`references/delegation.md` § The stage budget); they never stop a session.
