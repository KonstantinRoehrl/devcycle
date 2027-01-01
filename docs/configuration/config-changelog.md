# Config changelog — the userConfig knob history

The single owner of every `userConfig` addition, rename, and deprecation and the version
each landed in. Two consumers read it: `${CLAUDE_PLUGIN_ROOT}/playbooks/profiling-sessions.md`'s config-drift mode
(`src/measure/doctor.mjs`'s `--drift` flag) and `${CLAUDE_PLUGIN_ROOT}/playbooks/learning-from-sessions.md`, which calls
into that same mode rather than re-implementing stale-key detection. Neither restates
the history below; both parse it.

Append-only: every future `userConfig` change adds a new record here in the same PR that
ships it — a written discipline `bump-version.yml`'s automation does not (and should not)
enforce mechanically, alongside the existing "no phase double-defined" rule. A record
written before its release carries `version: "unreleased"`; the release step replaces that
marker with the version the change lands in, since only the release computes that number.

```yaml
- version: "0.4.0"
  change: added
  key: implementerModel
  default: auto
  note: "one of four flat model-selection knobs added this release (taskReviewerModel, branchReviewModel, walkthroughModel alongside it)"
- version: "0.4.0"
  change: added
  key: taskReviewerModel
  default: auto
- version: "0.4.0"
  change: added
  key: branchReviewModel
  default: auto
- version: "0.4.0"
  change: added
  key: walkthroughModel
  default: auto
- version: "0.4.1"
  change: added
  key: gitPolicy
  default: local-commits-only
  note: "earliest evidenced CHANGELOG entry (a hardening fix, respecting permission/branch-push restrictions); exact introduction version unconfirmed from CHANGELOG prose"
- version: "0.8.0"
  change: added
  key: profile
  default: standard
  note: "preset governing reviewDepth/onDeviceGate; superseded per-knob defaults below it"
- version: "0.8.0"
  change: added
  key: reviewDepth
  values: [single, panel, auto]
  note: "auto added same release, hands the knob back to the profile column"
- version: "0.8.0"
  change: added
  key: onDeviceGate
  values: [human-required, auto-ok, auto]
  note: "earliest evidenced CHANGELOG entry for the knob's auto-value support; exact original introduction version unconfirmed from CHANGELOG prose"
- version: "0.8.0"
  change: added
  key: crossModelReview
  default: false
  note: "earliest evidenced CHANGELOG entry; exact original introduction version unconfirmed from CHANGELOG prose"
- version: "0.9.2"
  change: added
  key: reviewDepth
  note: "depth-gate and model-routing predicates refined per the token-audit follow-through (#28/#29) — not a new key, a behavior refinement of the existing one"
- version: "0.13.0"
  change: added
  key: implementerModel
  note: "allowed values widened: alongside `auto` and a single model id, a comma-separated pool of ids resolved by complexity band, with every path clamped to the orchestrator's own tier"
- version: "0.13.0"
  change: added
  key: taskReviewerModel
  note: "allowed values widened: alongside `auto` and a single model id, a comma-separated pool of ids resolved by complexity band, with every path clamped to the orchestrator's own tier"
- version: "0.13.0"
  change: added
  key: walkthroughModel
  note: "allowed values widened: alongside `auto` and a single model id, a comma-separated pool of ids resolved by complexity band, with every path clamped to the orchestrator's own tier"
- version: "0.13.0"
  change: added
  key: branchReviewModel
  note: "allowed values widened: alongside `auto` and a single model id, a comma-separated pool of ids resolved by complexity band, with every path clamped to the orchestrator's own tier"
- version: "0.13.1"
  change: added
  key: docTrackingPolicy
  values: [standard, all-local, all-tracked]
  default: standard
  note: "settles which devcycle artifacts a host repo commits — lessons and promotions tracked, single-run specs and plans kept local; the repo's own .gitignore always wins"
- version: "0.17.0"
  change: added
  key: learnStalenessSessions
  default: 5
  note: "one of two non-profile integer knobs gating the finish stage's /devcycle:learn staleness nudge (learnStalenessDays alongside it); whichever threshold crosses first triggers the one-line nudge"
- version: "0.17.0"
  change: added
  key: learnStalenessDays
  default: 14
  note: "days since the last /devcycle:learn before the finish stage nudges; paired with learnStalenessSessions, whichever crosses first"
- version: "0.21.0"
  change: added
  key: learnSessionCap
  default: 100
  note: "bounds how many sessions one /devcycle:learn run mines, so planning cost scales with sessions mined rather than sessions ever created; --plan and --staleness both take it as --cap"
- version: "0.21.0"
  change: added
  key: learnStalenessSessions
  note: "accepted values pinned, not a new key: an integer 0 or more. A bad value is now refused by name instead of coercing. Coercion did not fail one way: an empty or negative value became 0 or a negative number, which every count clears, so the session leg fired on every cycle; only a non-numeric value became NaN, whose comparison is always false, so that leg never fired at all"
- version: "0.21.0"
  change: added
  key: learnStalenessDays
  note: "accepted values pinned, not a new key: an integer 0 or more. A bad value is now refused by name instead of coercing. Coercion did not fail one way: an empty or negative value became 0 or a negative number, which every count clears, so the day leg fired on every cycle; only a non-numeric value became NaN, whose comparison is always false, so that leg never fired at all"
- version: "0.22.1"
  change: added
  key: reviewDepth
  default: auto
  note: "declared default changed single → auto, not a new key: the harness never injects a declared default, so resolution is unchanged — unset still takes the profile's branch-review row — and the /plugin configure form stops presenting single as the default"
- version: "0.22.1"
  change: added
  key: onDeviceGate
  default: auto
  note: "declared default changed human-required → auto, not a new key: the harness never injects a declared default, so resolution is unchanged — unset still takes the profile's on-device row — and the /plugin configure form stops presenting human-required as the default"
- version: "0.22.1"
  change: added
  key: profile
  values: [lean, standard, thorough]
  note: "manifest declares options, not a new key and no new value: /plugin configure offers the existing set as a pick-list with the default preselected instead of a blank text field"
- version: "0.22.1"
  change: added
  key: gitPolicy
  values: [local-commits-only, push-allowed, open-pr]
  note: "manifest declares options, not a new key and no new value: /plugin configure offers the existing set as a pick-list with the default preselected instead of a blank text field"
- version: "0.22.1"
  change: added
  key: docTrackingPolicy
  values: [all-local, standard, all-tracked]
  note: "manifest declares options, not a new key and no new value: /plugin configure offers the existing set as a pick-list with the default preselected instead of a blank text field"
- version: "0.22.1"
  change: added
  key: reviewDepth
  values: [auto, single, panel]
  note: "manifest declares options, not a new key and no new value: /plugin configure offers the existing set as a pick-list with auto preselected instead of a blank text field"
- version: "0.22.1"
  change: added
  key: onDeviceGate
  values: [auto, human-required, auto-ok]
  note: "manifest declares options, not a new key and no new value: /plugin configure offers the existing set as a pick-list with auto preselected instead of a blank text field"
- version: "0.24.0"
  change: added
  key: subagentBudget
  default: warn
  values: [off, warn, enforce]
  note: "the hooks module's subagent limiter tier; profile-independent, so it takes no auto"
- version: "0.25.0"
  change: added
  key: executionMode
  default: ask
  values: [ask, manual, unattended]
  note: "how /devcycle:continue runs the waves at execution start while the cycle has no drive: row; profile-independent, so it takes no auto"
- version: "0.26.0"
  change: added
  key: handoffNotification
  default: off
  values: [off, terminal, push, both]
  note: "whether devcycle notifies the user when a handoff is safe to clear and when an unattended run stops for them; profile-independent, so it takes no auto"
- version: "0.27.0"
  change: added
  key: reviewDepth
  values: [auto, profile, single, panel]
  note: "new value profile takes the profile's branch-review row, which was the unset behaviour; auto, still the default and the unset spelling, now sizes the engine from a branch review's diff instead, so a stored auto at standard gets the panel for a large diff"
- version: "0.27.0"
  change: added
  key: onDeviceGate
  values: [auto, human-required, auto-ok]
  note: "no new value: auto, still the default and the unset spelling, now means the agent checks first and the human judges the rest, instead of the profile's on-device row, which is dropped; lean no longer implies auto-ok, so a lean user who wants it sets it"
- version: "0.28.0"
  change: added
  key: driveWatch
  default: end
  values: [end, wave, all]
  note: "how much of an unattended run the starting session relays, each line a model turn; live, read at each start; profile-independent, so it takes no auto"
- version: "0.28.0"
  change: added
  key: drivePlugins
  default: none
  note: "which plugins an unattended run's sessions load besides devcycle and superpowers: none, all (every plugin and MCP server), or a comma-separated list of plugin names; live, read at each start; profile-independent, so it takes no auto"
- version: "0.31.0"
  change: added
  key: reviewDepth
  values: [auto, profile, single, panel]
  note: "auto changes meaning, not a new value: it is risk-based at every profile, single unless the change matches a risk signal, and then the user is asked before any panel runs; diff size and profile thorough no longer pick the panel. single is now enforced: the panel launcher refuses without a decision record that allows it"
- version: "0.33.0"
  change: added
  key: planningStrategy
  default: auto
  values: [auto, status-quo, inline]
  note: "forces the planning stage's drafting arm for the planning benchmark: status-quo applies the delegation thresholds, inline never fans out per-task drafters; auto is status-quo until the decision table lands"
- version: "0.33.0"
  change: added
  key: planningStrategy
  values: [auto, status-quo, inline, grouped, checkpointed]
  note: "auto now runs the planning decision table (inline up to 12 tasks, otherwise checkpointed or grouped by the task cut's coupling and width); checkpointed drafts inline in one segment per wave group, grouped drafts in rounds of plan-drafter dispatches held to an interface lock; a grouped-fork value was trialled and dropped before any release"
- version: "0.33.0"
  change: added
  key: planningBudgetUSD
  default: 0
  note: "a dollar ceiling on the planning stage's projected cost; above it planning asks proceed, switch strategy or reduce scope; 0 sets no budget"
- version: "0.41.1"
  change: removed
  key: crossModelReview
  note: "the cross-model review lens and Codex support were removed (#594); a stored value is ignored and can be deleted from settings.json"
- version: "0.41.3"
  change: removed
  key: subagentBudget
  note: "the subagent budget was removed after failing its pre-registered keep rule (#609, #625): no budget note or deny reaches a subagent; a stored value is ignored and can be deleted from settings.json"
- version: "0.41.4"
  change: removed
  key: reviewDepth
  note: "the panel review engine was removed and every review runs one reviewer per lens (#626); a risk signal now asks whether to add lenses instead; a stored value is ignored and can be deleted from settings.json"
- version: "0.41.8"
  change: added
  key: subagentModel
  default: auto
  note: "one model id for implementers, task reviewers, branch review and the on-device walkthrough, or auto to let devcycle pick per task (#600)"
- version: "0.41.8"
  change: removed
  key: implementerModel
  note: "subagentModel now names the model for implementers, task reviewers, branch review and the on-device walkthrough; set subagentModel to pin a model; a stored value is ignored and can be deleted from settings.json"
- version: "0.41.8"
  change: removed
  key: taskReviewerModel
  note: "subagentModel now covers the task reviewers; set subagentModel to pin a model; a stored value is ignored and can be deleted from settings.json"
- version: "0.41.8"
  change: removed
  key: branchReviewModel
  note: "subagentModel now covers the branch review; set subagentModel to pin a model; a stored value is ignored and can be deleted from settings.json"
- version: "0.41.8"
  change: removed
  key: walkthroughModel
  note: "subagentModel now covers the on-device walkthrough; set subagentModel to pin a model; a stored value is ignored and can be deleted from settings.json"
- version: "0.41.8"
  change: removed
  key: planningBudgetUSD
  note: "planning prints its cost estimate and asks nothing about a budget (#600); a stored value is ignored and can be deleted from settings.json"
- version: "0.41.8"
  change: removed
  key: learnStalenessSessions
  note: "the finish stage's learn reminder now fires at 50 (was 5) or 14 days, unmined sessions or days since the last run, whichever comes first, fixed as STALE_AFTER in scripts/dream.mjs; a stored value is ignored and can be deleted from settings.json"
- version: "0.41.8"
  change: removed
  key: learnStalenessDays
  note: "the finish stage's learn reminder now fires at 50 (was 5) or 14 days, unmined sessions or days since the last run, whichever comes first, fixed as STALE_AFTER in scripts/dream.mjs; a stored value is ignored and can be deleted from settings.json"
- version: "0.41.8"
  change: removed
  key: learnSessionCap
  note: "one /devcycle:learn run mines at most CAP sessions, fixed in scripts/dream.mjs, unless its --cap flag says otherwise; a stored value is ignored and can be deleted from settings.json"
- version: "0.41.8"
  change: removed
  key: profile
  note: "every run now does what standard did (#600); a thorough plan still in progress during the update is drafted again; a stored value is ignored and can be deleted from settings.json"
- version: "0.41.13"
  change: added
  key: planningStrategy
  values: [auto, inline, checkpointed]
  note: "grouped and status-quo are removed with the drafter subagents they used (#605); a stored or recorded grouped or status-quo now means auto, with no notice; auto drafts a large, loosely coupled plan checkpointed instead of grouped"
- version: "0.41.14"
  change: added
  key: reviewFixes
  default: medium
  values: [high, medium, all, ask, none]
  note: "which branch-review findings are fixed (#836); medium is what 0.41.13 did"
- version: "0.41.15"
  change: removed
  key: reviewFixes
  note: "branch review decides each finding's fix on its own, with a bar that rises by round (#891); say what to leave or add for one review instead; a stored value is ignored and can be deleted from settings.json"
```

## Root cause — `devcycle:continue` cost regression at 0.12.0 (#82)

Not a `userConfig` change, so it stays below the fenced knob history above rather than inside it
(only the first fenced YAML block is parsed for config drift). This section deliberately names
`handoff.md` in bare prose, not as a `${CLAUDE_PLUGIN_ROOT}` citation, so the context-budget
walker does not pull handoff's reference subtree into every playbook that cites this file.

`devcycle:continue`'s measured cost regression at 0.12.0 is the v0.12 playbook-architecture
overhaul: pre-0.12 `continue` was an inline command; post-0.12 it runs the full resume protocol
and loads the recorded stage's playbook (assumption — attributed to the v0.12 overhaul, not
re-measured here). It is compounded by forward-fill attribution of the 132 pre-instrumentation
sessions predating trustworthy run records (instrumentation landed in commit `b25b51c`,
`feat(instrumentation): add trustworthy run-record instrumentation (#45)` — verified; the
132 count is an assumption carried from prior profiling). Cost joins to the
`[startedAt, endedAt)` stage window in `attributeFromRecord`, `src/measure/doctor-corpus.mjs` (`within(t,
s.startedAt, s.endedAt)` — verified), so the entry-time `startedAt` fix (handoff.md's stage-record paragraph)
attributes resume cost correctly going forward; the historical no-record sessions cannot be
re-measured retroactively. The actual context-load reduction is a deferred, measurement-driven
follow-up.
