# Plan approval — the user approves every saved plan before execution

Every cycle that saves a plan asks, delegated ones included, and execution is refused until the answer is
recorded. A cycle with `plan: none` is not asked, and a run that has already started goes on without it.

## The plan question

Before the planning boundary, ask ONE AskUserQuestion that gives the plan's path, its task and wave counts
and, in a sentence or two, what it builds, naming each count the plan gate's `authoredClaims` notes list as unmarked: **Approve the plan** · **Change something** · **Stop here**. With a
`delegated:` row, first settle what
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/delegated-approval.md at-the-plan-question` prints.

- **Approve the plan** — run
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/spec-claims.mjs" approve-plan --plan <plan-path> --state .devcycle/state.md`,
  then go on with the handoff.
- **Change something** — ask what, unless the answer says it. Change the plan as planning does, run its
  self-review and the plan gate again, then ask this question again.
- **Stop here** — run the boundary call with `--next planning --outcome blocked`, the plan as `--artifact`
  and `--set plan=<plan-path>`. The cycle stays in planning, and the next `/devcycle:continue` asks again.

An Other answer that asks for a change is **Change something**; every Other answer appends
`user-correction-at-gate`, on the terms `references/ledger.md` states. The approval holds only for the plan
as it was: an edit before execution starts needs the question again.

## A refused start

If execution is refused with `approval needed:`, ask what the reason names: the plan with § The plan
question, a delegated cycle's spec as `references/delegated-approval.md` § At the plan question says.
Record the answer with its call and rerun the refused one. Once `stage:` reads `execution`, **Stop here**
writes nothing and ends the session. A driven session stops instead, and the answering session asks.
