# References index

This index names each `references/` entry with a one-line summary of what it governs. Keep it to
one line per entry; the hub (`README.md`) mirrors this roster in its surface table.

| File | What it owns |
| --- | --- |
| `abstraction-and-strengths.md` | The Abstraction criterion and the Strengths rule — read by every caller of the review engine; the Abstraction criterion applies on audit runs (`/devcycle:review` or the audit stage, any scope) and `/devcycle:maintain`. |
| `assessment.md` | How an assessment run of `/devcycle:review` differs from an audit run — promises, the earned-place and quality criteria, the verdict tree, the concept inventory, leads, earlier audits, usage evidence and slices; read only from `commands/review.md`. |
| `brainstorm-notes.md` | devcycle's notes on upstream brainstorming — the question batches, the research dispatch, the spec's commit gate, the claims checks, the spec review and the approval call. |
| `brainstorm-research.md` | Prior-art and outside-fact research in brainstorm — when it runs, own approaches first, the research dispatch, the revisit, conflicts, the spec's record and offline behaviour. |
| `brainstorm-ticket.md` | The ticket-as-spec brainstorm pass — when a ready ticket replaces the drafted spec, the copy, the claims check, when the spec reviewer runs, and the annotation it records. |
| `audit-run.md` | What an audit run of the review engine needs and the branch review does not — the criteria interview, and the rules for reviewing a branch that is not the user's own; read only from `playbooks/reviewing-code.md`. |
| `branch.md` | Branch discipline — the rule every committing path follows and the derivation every branch-scoped stage runs to turn a branch into a file set. |
| `checklist.md` | The on-device checklist contract — applicability, paths, header lines, item shape, dimensions, tiers, the `(auto)` boundary, the launch contract and the verdicts — shared by every stage that generates, walks or skips a checklist. |
| `commit-convention.md` | How a devcycle-driven commit's subject matches the target repo's own commit-message rules — deriving and recording them. |
| `config.md` | How devcycle resolves configuration — the knobs, the knob channel from commands to stages, and what no setting changes. |
| `culprits.json` | The culprit vocabulary — each slug with its kind, phase, description, and the version it entered. |
| `delegated-approval.md` | A request that delegates — how the agent settles brainstorm and approves the spec for one cycle, and how the user takes that back. |
| `delegated-planning.md` | How planning runs parallel spikes and writes the context pack — the run-scoped work files, the role prefixes and the spike's return shape. |
| `delegation.md` | Who does the work inside a stage — the coordinator's closed duty list, when a stage resets and where its work is counted, the research-dispatch contract, and the return envelopes. |
| `drive.md` | What `/devcycle:continue` does with unattended execution at execution start — the drive actions, the stopped-run question, the start path and watch, the run's end, the `drive:` row's two forms and writers, and a driven session's rules. |
| `evidence.md` | How devcycle proves a task did what it claims — the evidence classes, the file-backed contract, the report and verdict shapes — and what a verification command may leave behind. |
| `findings.md` | How a finding is expressed — the four-value severity vocabulary with blocking derived, the core and document field sets, the evidence discipline and the machine shape. |
| `first-run-config.md` | devcycle's first-run configuration dialogue. |
| `handoff.md` | What happens at a stage boundary — the boundary call and the await gate every stage reads, then the block's shape, what the call records, the three-value context action and what an unattended driver may answer. |
| `hygiene-sweeps.json` | The hygiene-sweep registry — each stack's signals, each sweep's culprit kinds with default severities and routes, the dead-code, duplication, complexity and test-hygiene sweeps, the built-in scanners, and every tool's pinned version, class (static, executing or mutation) and read-only invocation, loaded by `scripts/hygiene-registry.mjs`. |
| `hygiene-sweeps.md` | The hygiene-sweep contract — flow, tool classes and consent (executing, coverage and mutation), the verification and judgment dispatches and their files, report, store and ratchet, coverage statement, safety, and the dead-code, duplication, complexity and test-hygiene methods. Audit-only: cited by the maintain playbook. |
| `in-session-run.md` | How execution runs under a `walk=session` drive row — the per-task steps, the depth check, the exit check's loop and the close; read only from `playbooks/executing-waves.md`. |
| `impact-scoring.md` | How devcycle quantifies what a culprit cost. |
| `issue-folding.md` | How a caller folds a repo's open GitHub issues into ranked, verified claims — fetch and screen, decompose, classify, verify, rank and cluster — with each step's maintain and triage switch. |
| `ledger.md` | The ledger's own write format — its preamble records and its per-event line — and the run record, a gate's correction row and what the task scripts write. |
| `loops.md` | What every bounded loop does when it runs out of rounds — the cap, the exhaustion statuses, and how each outcome is reported. |
| `model-routing.md` | How the `subagentModel` value becomes a dispatch model — the session and fast tiers, the ladder, and the ceiling. |
| `model-tiers.json` | The model-tier table — each model family with its escalation rank and name-match pattern. |
| `model-policy.json` | The model-selection policy — each devcycle role's layer, default tier, override knob, effort and limits; `scripts/model-policy.mjs` resolves it. Resolve a role with `node "${CLAUDE_PLUGIN_ROOT}/scripts/model-policy.mjs" --role <role> --ceiling <id>`. |
| `per-task-cycle.md` | How an execution session that dispatches agents takes one task from brief to commit — the steps, what each commit answer asks for, the wait on dispatches and the safety valve; read only from `playbooks/executing-waves.md`, and its § Commit answers from `in-session-run.md`. |
| `output.md` | How every devcycle agent and playbook reports. |
| `plan-approval.md` | The user's approval of every saved plan — the plan question, what each answer does, and a refused execution start. |
| `plan-task-format.md` | How one plan task is written — the task block, the per-task declaration lines, Files derivation, No placeholders and the per-task checks; read by whoever drafts a task. |
| `platform-sources.json` | The live Claude Code source list — each source's id, kind, URL, fallback and byte cap, and the host allow-list every fetch is held to; checked by `scripts/validate.mjs` check 36. |
| `platform-sources.md` | Where devcycle reads a volatile Claude Code fact live — the sources in fallback order, the fetch and offline rules, the verified stamp's prose, the digest's freshness rule, and the stamped § Facts table — one row per volatile fact, with its fallback, source and stamp. |
| `quality-criteria.md` | What any devcycle review or plan measures against — the criteria catalog, sourcing precedence, seed best-practice index, and how the catalog reaches planning and execution. |
| `reinforcement-policy.md` | The numeric thresholds devcycle's learn loop reads when it decides to escalate a culprit or reinforce a win, and what each verdict on a promoted lesson means. |
| `resume.md` | How any stage re-enters itself after an interruption (`/devcycle:continue`), the execution half of that command, and the state file's shape, optional rows and not-ready question. |
| `review-comments.md` | How PR review comments are triaged — the six-bucket taxonomy, the comment-to-finding mapping, and the reply-posting contract for the `reconcile` command. |
| `stage-log.md` | What each stage logs as it goes and what a resume then skips — the keys, the read-on-entry rule, and the stages that log nothing new. |
| `stages.json` | The stage dispatch — each stage's entry playbook or skill and its re-entry note, printed by `scripts/stage-entry.mjs`. |

## Citation grammar

- `${CLAUDE_PLUGIN_ROOT}/<dir>/<file>.md` means **read**: the citing step opens and executes that
  file, or the named section of it, at that point. `scripts/validate.mjs` check 15 counts it.
- A bare `references/<file>.md`, `playbooks/<file>.md` or `commands/<file>.md` means **owner**: it
  names where a rule lives, and an agent does not open it on the strength of the mention.
- `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/<file>.md <slug>`, unquoted, with
  a lowercase slug and wrapped or not, means **read that section**: the step loads only the `##`
  section whose heading slugs to `<slug>`, and check 15 counts only its bytes. Convert a citation to
  it only when the step executes exactly that section and nothing else in the file, its preamble included.
- A conventions list is an owner list. Its entries are bare, and a step that executes one of those
  owners carries its own prefixed citation at that step.

`scripts/validate.mjs` check 26 holds the grammar over `commands/`, `playbooks/` and `references/`:
no reference cites a playbook or command prefixed; no prefixed citation sits in an owner sentence
unless a read verb opens it or a clause; no sentence that opens with a read verb names its target
bare; a section read is a read, never a bare mention; every bare path resolves. `agents/` keep their
own citations. Check 4 fails a section read it cannot parse, or whose slug no heading of its file has.
