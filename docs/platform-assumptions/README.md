# Platform assumptions

Each devcycle mechanism rests on something a model or Claude Code could not do alone when it was built. When a model or Claude Code release lands, read this file to know what to re-test. `scripts/validate.mjs` check 35 holds each entry's shape and never whether a stamp is true: a stamp means the doc URL was read and the overlap claim checked on that day, on that version. Probe-backed platform behaviour stays in [`../platform-notes.md`](../platform-notes.md), which entries link rather than restate.

## Source

Anthropic Engineering, "Harness design for long-running application development" (2026-03-24, `https://www.anthropic.com/engineering/harness-design-long-running-apps`), states the premise this register encodes, quoted: "every component in a harness encodes an assumption about what the model can't do on its own." Its author dropped context resets when Opus 4.5 largely removed the context anxiety they guarded against, and dropped the sprint construct at Opus 4.6. The planner stayed, and the evaluator was reduced to one pass at the end of the run rather than removed. The method was removing one component at a time and reviewing the impact, which PC13 (#470) turns into devcycle's protocol. The follow-up, "Scaling Managed Agents: Decoupling the brain from the hands" (2026-04-08, `https://www.anthropic.com/research/managed-agents`), makes the same point: harnesses encode assumptions about what Claude can't do on its own, and those assumptions go stale as models improve.

## How to read an entry

| Field | What it holds |
| --- | --- |
| Assumption | What the model or the platform could not do. |
| Why it exists | The earliest decision-log entry that created the mechanism, or a statement that none exists. |
| Doc URL | The first-party page for the capability the assumption is about, or the Anthropic post where the post is the source. |
| Verified | The stamp, `verified against Claude Code X.Y.Z on YYYY-MM-DD`; its prose owner is `references/platform-sources.md`, whose § Stamp also says when `node scripts/platform-sources.mjs staleness` reports an entry. |
| Overlap | A first-party feature that might replace the mechanism, or `none known`. |
| Retest trigger | The release or event that should send someone back to this entry. |
| Ablation | `protocol pending PC13 (#470)` until that protocol exists. |
| Owner decision | `kept`, `simplify`, `replace` or `undecided`. Every seed is `kept` and none has been ablated yet; PC14 decides. |

## Mechanisms

### A-1 — Context reset at stage boundaries

- Assumption: a model's long context costs more and degrades past a measured depth, so a session starts fresh from files once carrying its context has cost as much as a reset, counting at a stage change what the next stage is expected to add, and never continues past a ceiling. devcycle's reason is measured cost and depth (decisions 2026-07-31, 2026-12-03 and 2026-12-23), a different assumption from the source post's context anxiety, so a model that fixes anxiety does not by itself retire the mechanism; the post names context resets as one of its own examples.
- Why it exists: [docs/decisions/README.md](../decisions/README.md) 2026-07-31 — the context reset becomes binding at every boundary, and the stage budget is counted rather than estimated; its every-boundary default is superseded by 2026-12-03 — cost-based reset replaces the fixed 15/20 bands where cost is known (#531, #487)
- Doc URL: https://code.claude.com/docs/en/context-window.md
- Verified: verified against Claude Code 2.1.358 on 2026-12-24
- Overlap: auto-compaction, which replaces the conversation with a summary at the auto-compact window, whose default the `auto-compact-window` row of `references/platform-sources.md` § Facts states (https://code.claude.com/docs/en/model-config.md, "Set the auto-compact window"), and idle compaction, which does the same to a long conversation left idle in an interactive session (https://code.claude.com/docs/en/settings-reference.md#idlecompaction)
- Retest trigger: a model release with a larger usable window or cheaper long context; a Claude Code change to compaction
- Ablation: protocol pending PC13 (#470)
- Owner decision: kept

### A-2 — Separate-context review

- Assumption: a model reviewing its own work in the context that wrote it misses its own defects, so reviewers get fresh read-only contexts; the source post names its separate evaluator as one of its own examples.
- Why it exists: no creating entry: the mechanism pre-dates the decision log, which begins 2026-07-22. Related: [docs/decisions/README.md](../decisions/README.md) 2026-07-26 — `reviewDepth: single` redefined: `code-review` is a fold-in, not the engine
- Doc URL: https://code.claude.com/docs/en/sub-agents.md
- Verified: verified against Claude Code 2.1.333 on 2026-12-01
- Overlap: `/code-review` and ultrareview (https://code.claude.com/docs/en/code-review-local.md)
- Retest trigger: a model release that self-reviews reliably; a first-party review that runs on a local branch inside a cycle
- Ablation: protocol pending PC13 (#470)
- Owner decision: kept

### A-3 — Wave decomposition

- Assumption: one implementer cannot carry a whole plan, so tasks are cut file-disjoint and run in parallel waves from self-contained briefs; the source post names its sprint construct as one of its own examples.
- Why it exists: no creating entry: the mechanism pre-dates the decision log, which begins 2026-07-22
- Doc URL: https://code.claude.com/docs/en/agents.md
- Verified: verified against Claude Code 2.1.333 on 2026-12-01
- Overlap: agent teams (https://code.claude.com/docs/en/agent-teams.md) and subagents spawning subagents (https://code.claude.com/docs/en/sub-agents.md); dynamic workflows and `/batch`, see the watch list
- Retest trigger: a model release that holds a multi-task plan in one context; a first-party orchestrator that schedules file-disjoint work
- Ablation: protocol pending PC13 (#470)
- Owner decision: kept

### A-4 — Delegated planning spikes

- Assumption: a planning context that runs every feasibility probe itself fills with their output, so three or more independent unknowns are each settled by a spike subagent that returns at most fifteen lines. Delegated drafting, the other half of this mechanism, was removed (2026-12-30 — Planning drafts every task in its own session).
- Why it exists: [docs/decisions/README.md](../decisions/README.md) 2026-11-11 — Planning delegates large plans, lets a task pin interfaces instead of code, and derives Files blocks with a scan (#331, #329, #335)
- Doc URL: https://code.claude.com/docs/en/sub-agents.md
- Verified: verified against Claude Code 2.1.333 on 2026-12-01
- Overlap: subagents spawning subagents (https://code.claude.com/docs/en/sub-agents.md); ultraplan is not in the first-party docs index on the stamped date, so that candidate is unchecked
- Retest trigger: a model release with a larger usable window; a first-party planning mode
- Ablation: protocol pending PC13 (#470)
- Owner decision: simplify

### A-5 — Unattended driver

- Assumption: Claude Code cannot run a multi-session pipeline unattended, so a driver process starts each headless session and decides at wave boundaries. What a driven headless session does and stops doing is probe-backed in [`../platform-notes.md`](../platform-notes.md) sections (k) and (p).
- Why it exists: [docs/decisions/README.md](../decisions/README.md) 2026-10-08 — Unattended execution: a driver the user started is the user at the wave→wave gate only
- Doc URL: https://code.claude.com/docs/en/headless.md
- Verified: verified against Claude Code 2.1.333 on 2026-12-01
- Overlap: `/goal` (https://code.claude.com/docs/en/goal.md), scheduled tasks and `/loop` (https://code.claude.com/docs/en/scheduled-tasks.md), auto mode (https://code.claude.com/docs/en/permission-modes.md), which covers permission prompts only: the `/goal` page says auto mode approves tool calls within a turn and does not start a new one; agent view (https://code.claude.com/docs/en/agent-view.md)
- Retest trigger: a Claude Code release that keeps a session working across a goal or schedule without a driver; `--bare` becoming the default for `-p`, which the `headless` page announces for a future release and which would start a driven session without devcycle's commands and hooks
- Ablation: protocol pending PC13 (#470)
- Owner decision: kept

### A-6 — On-device stage

- Assumption: tests cannot see what a change renders, so a browser driver reads the running app and a person judges pixels and feel.
- Why it exists: no creating entry: the mechanism pre-dates the decision log, which begins 2026-07-22
- Doc URL: https://code.claude.com/docs/en/chrome.md
- Verified: verified against Claude Code 2.1.333 on 2026-12-01
- Overlap: the built-in `/verify` skill, not `/devcycle:verify`, which builds and runs the app to confirm a change (https://code.claude.com/docs/en/skills.md#run-and-verify-your-app)
- Retest trigger: a Claude Code browser capability that judges rendering without a person; a change to the Chrome extension's tools
- Ablation: protocol pending PC13 (#470)
- Owner decision: kept

### A-7 — Doctor and learn loop

- Assumption: a model does not see its own cost or recurring mistakes across sessions, so doctor measures the session corpus and learn mines it into lessons.
- Why it exists: [docs/decisions/README.md](../decisions/README.md) 2026-08-01 — context depth becomes measurable, and implementer routing inverts (learn: 2026-08-06 — `dream` and `distill` fold into `learn`, and the preview asymmetry survives as a flag)
- Doc URL: https://code.claude.com/docs/en/costs.md
- Verified: verified against Claude Code 2.1.333 on 2026-12-01
- Overlap: `/usage` attribution to skills, subagents and plugins (https://code.claude.com/docs/en/costs.md) and `claude plugin eval` (https://code.claude.com/docs/en/plugin-evals.md)
- Retest trigger: a first-party per-plugin cost or eval report that covers what doctor measures
- Ablation: protocol pending PC13 (#470)
- Owner decision: kept

### A-8 — The built-in code-review skill is only a fold-in (V-16)

- Assumption: `playbooks/reviewing-the-branch.md` recorded the built-in `code-review` skill as "user-invocation-only", so an agent could not launch it. That premise is wrong on the stamped version: the page's "Let Claude start the review" section says Claude can start `/code-review` on its own, from a plain-language ask or a session-scoped scheduled task, unless a `skillOverrides` entry sets `"code-review": "user-invocable-only"`, and before v2.1.246 only where a feature flag turned it on. The playbook line was corrected in the change that added this register; the policy is unchanged, because a user's `skillOverrides` can switch the agent path off, so no review is planned around it. PC4 (#461) kept it a fold-in, and `playbooks/reviewing-the-branch.md` points here.
- Why it exists: [docs/decisions/README.md](../decisions/README.md) 2026-07-26 — `reviewDepth: single` redefined: `code-review` is a fold-in, not the engine
- Doc URL: https://code.claude.com/docs/en/code-review-local.md
- Verified: verified against Claude Code 2.1.333 on 2026-12-01
- Overlap: `/code-review` itself
- Retest trigger: a Claude Code release that changes how skills are started or what `skillOverrides` does
- Ablation: protocol pending PC13 (#470)
- Owner decision: kept

## Platform-overlap watch list

`adopted` means devcycle already uses the feature, `overlap` means it might replace the named mechanisms, and `retired` means Claude Code is removing it and devcycle no longer uses it; a row's stamp attests the page was read and the one-line description matches it, not that the feature was tried.

| Feature | URL | Verified | Disposition | Mechanism ids |
| --- | --- | --- | --- | --- |
| `/goal` | https://code.claude.com/docs/en/goal.md | verified against Claude Code 2.1.333 on 2026-12-01 | overlap | A-5 |
| Dynamic workflows | https://code.claude.com/docs/en/workflows.md | verified against Claude Code 2.1.358 on 2026-12-24 | overlap | A-3 |
| `/batch` | https://code.claude.com/docs/en/commands.md | verified against Claude Code 2.1.358 on 2026-12-24 | overlap | A-3 |
| Advisor tool | https://code.claude.com/docs/en/advisor.md | verified against Claude Code 2.1.358 on 2026-12-24 | retired | — |
| Agent view | https://code.claude.com/docs/en/agent-view.md | verified against Claude Code 2.1.333 on 2026-12-01 | overlap | A-5 |
| Agent teams | https://code.claude.com/docs/en/agent-teams.md | verified against Claude Code 2.1.333 on 2026-12-01 | overlap | A-3, A-5 |
| Cross-session messaging | https://code.claude.com/docs/en/cross-session-messaging.md | verified against Claude Code 2.1.333 on 2026-12-01 | overlap | A-5 |
| Scheduled tasks and `/loop` | https://code.claude.com/docs/en/scheduled-tasks.md | verified against Claude Code 2.1.333 on 2026-12-01 | overlap | A-5 |
| `/code-review` and ultrareview | https://code.claude.com/docs/en/code-review-local.md | verified against Claude Code 2.1.333 on 2026-12-01 | overlap | A-2, A-8 |
| `/usage` attribution | https://code.claude.com/docs/en/costs.md | verified against Claude Code 2.1.333 on 2026-12-01 | overlap | A-7 |
| `claude plugin eval` | https://code.claude.com/docs/en/plugin-evals.md | verified against Claude Code 2.1.333 on 2026-12-01 | overlap | A-7 |
| Subagents spawning subagents | https://code.claude.com/docs/en/sub-agents.md | verified against Claude Code 2.1.333 on 2026-12-01 | overlap | A-3, A-4 |
| Fork mode | https://code.claude.com/docs/en/sub-agents.md#fork-the-current-conversation | verified against Claude Code 2.1.333 on 2026-12-01 | overlap | A-1 |
| Auto mode | https://code.claude.com/docs/en/permission-modes.md | verified against Claude Code 2.1.333 on 2026-12-01 | overlap | A-5 |
| Mods (the hooks module) | https://code.claude.com/docs/en/plugins/mods/overview.md | verified against Claude Code 2.1.333 on 2026-12-01 | adopted | — |
| Mods type declarations (the hooks module's `types`) | https://code.claude.com/docs/en/plugins/mods/reference.md | verified against Claude Code 2.1.333 on 2026-12-01 | adopted | — |
| `/verify` (the built-in skill) | https://code.claude.com/docs/en/skills.md#run-and-verify-your-app | verified against Claude Code 2.1.358 on 2026-12-24 | overlap | A-6 |
| `autoContinueAtUsageLimit` | https://code.claude.com/docs/en/settings-reference.md#autocontinueatusagelimit | verified against Claude Code 2.1.358 on 2026-12-24 | overlap | A-5 |
