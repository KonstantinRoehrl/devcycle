---
description: "Assess a repository's longitudinal health — how its abstractions and history trend over time — and write a ranked findings document. A bare argument narrows the concern; the whole repo otherwise. Read-only, starts no cycle; it commits its findings store only on a branch you confirm."
---

# /devcycle:maintain

Assess a repository's longitudinal health — how its abstractions and history are trending —
and write a ranked findings document. The pass runs longitudinal lenses over the existing review
criteria plus Abstraction, and keeps a cross-pass findings store, so how long a finding has
persisted is part of how it ranks. It stops at that document: assess-then-stop, starting no
cycle.

- `/devcycle:maintain` — assess the whole repository.
- `/devcycle:maintain <concern>` — narrow the audit's criteria to that concern (e.g.
  `/devcycle:maintain architecture` assesses the whole repo for architecture).

**Argument grammar — a bare argument is always the concern, never a branch. This command owns
it; the playbook consumes the concern it is handed and does not re-derive the syntax.** Everything
after the command name is the concern narrowing the criteria, and is never guessed to be a branch,
even in a repo that has a branch by that name. maintain has no branch scope — longitudinal health
is a whole-repo property, not a diff's.

A pass also folds in the target repo's own **open GitHub issues** as a read-only second input
source. `references/issue-folding.md` owns that pipeline, and `playbooks/maintaining-the-repo.md` step 6 is its maintain caller.

Resolve knobs first, per the knob channel
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/config.md knob-channel`
prints.

Run the resolver below exactly as rendered:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/resolve-knobs.mjs" \
  --gitPolicy '${user_config.gitPolicy}' \
  --docTrackingPolicy '${user_config.docTrackingPolicy}' \
  --onDeviceGate '${user_config.onDeviceGate}' \
  --subagentModel '${user_config.subagentModel}' \
  --planningStrategy '${user_config.planningStrategy}' \
  --reviewFixes '${user_config.reviewFixes}' \
  --handoffNotification '${user_config.handoffNotification}' \
  --executionMode '${user_config.executionMode}' \
  --driveWatch '${user_config.driveWatch}' \
  --drivePlugins '${user_config.drivePlugins}'
```

A stage reads the printed line as
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/config.md reading-a-knob-in-a-stage`
prints.

Follow `${CLAUDE_PLUGIN_ROOT}/playbooks/maintaining-the-repo.md`. It starts no cycle, writes no state
file, and writes its findings store only through that playbook's step 7.

Report per `${CLAUDE_PLUGIN_ROOT}/references/output.md`.
