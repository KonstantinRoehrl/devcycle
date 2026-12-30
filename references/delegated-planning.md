# Delegated planning

How `playbooks/planning-waves.md` runs parallel spikes once its threshold trips, and the context pack a planning
session resumes from, so the coordinator's window holds answers, never a spike's body.
Every dispatch here follows `references/delegation.md`'s envelope rules and runs at the model
`references/model-routing.md` § Roles resolves for its role, naming it explicitly.

Work files are run-scoped, under `.devcycle/plan-work/<run id>/` (the state file's `run:`), and each
is logged as it lands, per `references/stage-log.md`, so a resume skips what is done. Spikes run as
`Explore`. Every planning-stage dispatch, the repo-research
one `playbooks/planning-waves.md` § Reuse before rebuild runs included, opens its `description` with
its role, `plan-spike: ` or `plan-research: `, which
`hooks/dispatch-sensor.mjs` records as the `role` of the agent's `agent-cost` row.

## Spikes — 3+ independent feasibility unknowns

An unknown that needs only reading rides the repo-research dispatch. A spike is its own dispatch,
one per unknown and in parallel, only when it must run something; it changes nothing in the repo
and returns at most fifteen lines in this shape:

```text
Question: <the unknown, one line>
Answer: <GO, NO-GO, or the finding, one line>
Evidence: <what was run or read; each claim marked per references/evidence.md § Authored claims>
Design impact: <what the plan must do differently, or none>
```

The coordinator persists each return to `spikes/<n>.md`, and reads the `Answer:` lines, and the
`Design impact:` section alone of a spike whose impact is non-empty, before the task cut, then logs
`feasibility-verdict`. A NO-GO, or an answer that changes a mechanism the spec names, goes to the
user under planning's feasibility gate.

## The context pack

After the task cut the coordinator writes `.devcycle/plan-work/<run id>/pack.md` from what it already
holds, capped at about 8k tokens: the binding conventions for the touched paths, the flat interface table, the research-map path
and its one-line conclusions, the selected spike conclusions, then the per-task spec excerpts. Each
line names its source path, to be read only if the line is insufficient.
