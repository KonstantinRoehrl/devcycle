# Model routing — the *Model knobs and dispatch tiers

The single owner of how a `*Model` knob's value becomes a dispatch model. A playbook, command, or
agent that needs any of this names this file and does not restate it.

A `*Model` knob's value arrives on the `knobs:` line
(`references/config.md` § Knob channel): `auto`, a single id, or a
comma-separated pool the resolver has already normalized.

## Model tiers

Each stage's `*Model` knob
(`implementerModel`, `taskReviewerModel`, `walkthroughModel`, `branchReviewModel`)
resolves the same way:

- the value `auto` → derive the model as below;
- a value with no comma → a pin: use it verbatim for every dispatch, subject
  only to the ceiling below;
- a value with one or more commas → a **pool**: an ordered list of ids,
  ascending by capability, position declaring order. Entries are trimmed and
  empties dropped, so a pool that parses to one id is a pin.

Derivation picks between two tiers — defined by capability, never by a
model id written here, because ids in playbook prose rot as models change:

- **session tier** — dispatch with NO model override, so the subagent
  inherits this coordinator session's own model: the strongest model the
  user has already sanctioned, tracking model generations without this
  playbook naming any. In a driven run the session tier is the cycle's **ceiling**, the drive
  row's `model=` (`references/drive.md`). The coordinator there runs below it, so a session-tier
  dispatch names the ceiling's id explicitly rather than omitting the override. This only works when the agent definition itself carries
  no `model:` frontmatter key — how an omitted override resolves is the
  `subagent-model-precedence` row of `references/platform-sources.md` § Facts. The
  session tier therefore requires every agent definition it dispatches to be
  free of a `model:` key.
  **Caveat:** that inheritance fails for a subagent when a default subagent model is configured
  (the `subagent-model-precedence` row of `references/platform-sources.md` § Facts), and **in an
  interactive run outside planning nothing mitigates that today**: every dispatch that resolves to
  this tier runs at that default, while its `dispatch` row records the session's own id. In a driven
  run the caveat does not apply: the driver removes the variables `SCRUBBED_ENV` in
  `scripts/drive-execution.mjs` lists, and every session-tier dispatch names the ceiling.
- **fast tier** — the newest fast/small Claude model available to this
  session (the current Sonnet-class generation). If no such id can be
  resolved with confidence, fall back to the session tier — a stronger
  model is never the wrong direction.

**The ladder.** An implementer attempt runs on rung 1 plus its task's verified failures, which
`verifiedFailures` in `scripts/task-ledger.mjs` counts: blocking review findings, or a red green gate
that is not environmental. `references/ledger.md` § Task scripts says when it is. Rung 1 is the fast tier at the base effort, rung 2
the fast tier one level of `EFFORT_LEVELS` (`scripts/claude-settings.mjs`) up, capped at `EFFORT_CAP`
(`scripts/model-policy.mjs`), rung 3 the session tier at the base effort. The ladder adds no round:
a rejection in review round `ROUND_CAP` (`scripts/review-loop.mjs`) ends the task
`exhausted-unresolved`, whatever its rung. Rung 2 is skipped when the effort is at the cap, unknown,
or cannot reach the subagent (`perDispatchEffort` in `scripts/claude-settings.mjs`, the
`agent-effort-parameter` row of `references/platform-sources.md` § Facts), and an `auto`
dispatch's outcome names why. When the session tier is the fast tier, rungs 2 and 3 raise effort
instead. A pin keeps its model and climbs effort only; a pool's rung 3 moves one entry up, or climbs
effort where the ceiling holds both on one model. A task reviewer runs on the fast tier at the base
effort, and on the session tier when the round it reviews ran there or above the fast tier. Only a current
approval (**The ceiling** below) lifts it above the session, when that round ran above it: to the round's model,
never above the approved one, and a set `taskReviewerModel` is held at or below that. `walkthroughModel` and
`branchReviewModel` have no ladder — both judge — so a pool on either resolves to its top entry, still under the ceiling.

**Research and exploration dispatches** (`references/delegation.md` § Research dispatches) take the
fast tier, always — read-only work whose output is a map rather than a judgment. The session tier
remains for dispatches that must judge: review, diagnosis, design.

**The ceiling.** No dispatch, by any path — `auto`, a pool, or a pin — resolves
to a model above the orchestrator's own tier. In a driven run the orchestrator's tier is the
ceiling's, the model the cycle was opted in on, not the coordinator's. Ordering is by family, held in
`${CLAUDE_PLUGIN_ROOT}/references/model-tiers.json` rather than in this text; a newer model of a
weaker family does not outrank an older model of a stronger one. A pick above the
ceiling clamps to the highest entry at or below it; a pin has no lower entry to
fall to, so a pin above the ceiling clamps to the orchestrator's own id, dispatched
as an explicit override. Where nothing qualifies — an
id or an orchestrator the table cannot rank, or a pool whose every rung sits above
the orchestrator — resolution dispatches with no model override at all, the one
form that cannot exceed the orchestrator by construction. A clamp is logged, never
silent. The only path above the ceiling is a driven task the user allowed at the start (`references/drive.md`
§ The start path), for its implementer and reviewer, listed only by a rule in `references/model-policy.json`'s
`qualifiedRules` that passed the bar `scripts/routing-bar.mjs` judges (the bar is set in
`docs/decisions/README.md`, 2026-12-04); the shipped set is empty, so nothing is listed today.

A pinned or ceiling id is dispatched as its family's alias, the only form the Agent tool takes (the
`agent-model-aliases` row of `references/platform-sources.md` § Facts), and the dispatch row records
that alias as `dispatchModel`, and the `--model` value, else a set knob's whole value (a pool's list
included), as `requestedModel`. An id no alias matches dispatches with no model override, the form
that cannot exceed the orchestrator.

**Resolving a configured knob.** `scripts/task-dispatch.mjs` resolves `implementerModel` and
`taskReviewerModel` per dispatch. The branch review and the on-device walkthrough are not dispatched
through it, so a caller resolves `branchReviewModel` and `walkthroughModel` with § Roles'
`model-policy.mjs --role branch-review|walkthrough --knob "<the knob's value>"`. It runs the pin,
pool and ceiling arithmetic of `scripts/model-pool.mjs`, and prints `model`, `dispatch`, `effort` and `outcome`. Dispatch on `model`, with
`null` meaning dispatch with no model override at all, and record `outcome` verbatim as the ledger
event's `outcome=` field. Nothing runs `model-pool.mjs` by hand.

Upstream's Model Selection tiers are background only; this policy decides. Auditability: every
dispatch's ledger line records `resolveRole`'s `outcome` verbatim (examples:
`model fast:<id> (rung 1)`, `model session (rung 3, rung 2 skipped: effort at cap)`,
`model fast:<id> (review, class step 0)`). `resolveRole` in `scripts/model-policy.mjs` owns every
form, and `ROUTING_FORMS` in `scripts/drive-progress.mjs` labels them for the band. Research dispatches
that run before any ledger exists log nothing; where a ledger exists, same shape.

## Roles

`references/model-policy.json` owns which model each devcycle role runs on and
`scripts/model-policy.mjs` resolves it. A caller runs the resolver, or the script that does
(`scripts/task-dispatch.mjs` for implementers and task reviewers, `scripts/drive-execution.mjs` for
the coordinator), never this table.

    node "${CLAUDE_PLUGIN_ROOT}/scripts/model-policy.mjs" --role <role> --ceiling <this session's own model id> [--driven] [--knob <value>] [--facts '<json>']

It prints `model` (the id), `dispatch` (the alias the Agent tool takes: the `agent-model-aliases`
row of `references/platform-sources.md` § Facts), `effort` and `outcome`.

| Role | Layer | Default | Override |
| --- | --- | --- | --- |
| `starter` | interactive session that starts the driver | the user's own model; hands off, no relayed turns at driveWatch=end | none |
| `driver` | Node script | none: model-free | none |
| `coordinator` | driven claude -p, one per wave | fast tier, capped at the ceiling | none |
| `implementer` | subagent | fast tier; a verified failure raises its effort, then the session tier | `implementerModel` |
| `task-reviewer` | subagent | fast tier; the session tier when its implementer's round ran there | `taskReviewerModel` |
| `branch-review` | subagent | session tier | `branchReviewModel` |
| `walkthrough` | subagent | session tier | `walkthroughModel` |
| `planning-session` | session or a later driven session | session tier | none |
| `research` | planning subagent | fast tier | none |
| `spike` | planning subagent | fast tier | none |
| `checker` | planning subagent | fast tier | none |
| `drafter` | planning subagent | fast tier; session tier on a code-pinned task, a new abstraction, too many files or cross-package scope (an unproven default) | none |
| `repair` | planning subagent | the tier of the drafter it repairs | none |

Brainstorm's `devcycle:researcher` and `devcycle:citation-checker` have no role row, because each runs
at the session tier as `references/brainstorm-research.md` says, an exception to § Model tiers' rule
for research dispatches.

Planning names the model of every dispatch it makes (`--role research|spike|drafter|repair|checker`,
with the drafter's facts `codePinned`, `newAbstraction`, `maxFiles` and `crossPackage`): a fast-tier
dispatch names the fast-tier id, and a session-tier one names the orchestrator's own id rather than
omitting the override, so a configured default subagent model cannot take it over.
`references/delegated-planning.md` owns the role, `repair` included.

A planning dispatch's audit record is its `agent-cost` run-record row: the `model` and `explicitModel`
fields the dispatch sensor writes. Doctor's Planning breakdown reads them and flags a
`spike`, `research` or `checker` dispatch that ran outside the fast tier (`tier-fit:`) and lists each
drafter's turns and model (`drafters:`), since a cheaper model can take more turns.
