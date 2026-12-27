# Delegated approval — triage and brainstorm settled for the user, for one cycle

Applies only while the state file has a `delegated:` row, whose shape `references/resume.md` § The state
file owns. `commands/cycle.md` § Triage the input owns when a request delegates and what that covers.

## Withdrawal

When the user takes the delegation back, in any words, rewrite the row to
`- delegated: withdrawn <stamp>` before anything else. The agent's approval stops counting at once. On
`- delegated: withdrawn …` every gate is asked as usual, and only § The plan question and § A refused start apply.

## Deciding for the user

Wherever brainstorm would ask the user — a question batch, the choice of approach, a question the spec
reviewer, the builder check or late research raises — settle it by one of two rules:

- **Decided for you.** Take the option you would recommend and record it in the spec under
  `## Decided for you`: the decision, the options considered, the choice and the reason.
- **Open for you.** The decision is risky: it deletes or migrates data, contradicts
  `.devcycle/request.md`, goes beyond it, spends money, or weakens security. So is any point the
  request keeps for the user. Write it under `## Open for you` with its options and your recommendation.

`.devcycle/request.md` is the measure. Where it only points to an issue, that issue's stated goal is
what was requested, and a requirement that does not serve the goal goes beyond it.

Finish everything the open points do not block, the reviews included. Then ask all of them in one
AskUserQuestion batch, record the answers in the spec and remove the section. A spec that still has an
`## Open for you` section is never approved; a resumed session asks from it. An Other answer appends `user-correction-at-gate`, on the terms `references/ledger.md` states.

**A ready ticket** (`references/brainstorm-ticket.md`) stays the spec. Always dispatch the spec
reviewer, and hold every requirement of the ticket against `.devcycle/request.md` by the two rules. A
false claim is corrected in the copy and listed under `## Decided for you`, unless the correction
changes what is built beyond the request: that one is **Open for you**.

## Approving the spec

A delegated brainstorm always writes the design document, upstream's short design included.
Once its checks have passed, run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/spec-claims.mjs" approve --delegated --spec <spec-path> --state .devcycle/state.md`.
The form without `--delegated` records the user's approval, so run it only on the user's own answer.
After an edit to the spec while brainstorm is open, repeat the checks and this call. Once planning has
started only the user approves a changed spec, and the stage never moves back to make the call possible.

At the boundary pass each entry of `## Decided for you` as its own `--carry-over`, and one more saying
that the agent approved the spec. A recommended clear is not covered: the session waits for it.

## The plan question

In planning, a change to the spec stops the work: ask the user to approve the changed spec, then run
the call above without `--delegated`.

Before the planning boundary, ask ONE AskUserQuestion that gives the plan's path, says who approved the
spec and lists the entries of `## Decided for you`: **Approve the plan** · **Change something** ·
**Stop here**. On approval run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/spec-claims.mjs" approve-plan --plan <plan-path> --state .devcycle/state.md`.
Any later edit to the plan before execution needs the question again. An Other answer appends `user-correction-at-gate`, on the terms `references/ledger.md` states.

## A refused start

`scripts/stage-boundary.mjs`, `scripts/stage-entry.mjs` and `scripts/wave-setup.mjs` refuse execution
with a reason that starts `delegated cycle:`. Ask what it names, the plan question or the spec approval,
record the answer with its call above, and run the refused call again. A driven session stops with it
instead, and the session that answers the stop asks.
