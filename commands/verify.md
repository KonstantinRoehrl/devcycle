---
description: "Walk an on-device checklist derived from a branch's diff, on the running app. Standalone: no cycle is started."
---

# /devcycle:verify

Verify on-device the branch named in `$ARGUMENTS`. Follow
`${CLAUDE_PLUGIN_ROOT}/playbooks/verifying-on-device.md`, which owns the checklist-source
resolution, the diff-derived generation, the walkthrough, the gate, and the standalone
reporting rules. Do not restate or replace its process here.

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

**This run is standalone: no cycle, and this command is not a pipeline stage.** That, plus
**which branch supplies the diff**, are the two facts the playbook cannot derive on its own, and
together they select its diff-derived, standalone behavior over its in-cycle behavior.
The arguments may name a base after the branch; without one the playbook derives it.

Empty arguments name no branch, so there is nothing to verify: the run stops and asks
for one rather than guessing the checked-out branch. A branch or base that fails the
validate-then-quote rule in `${CLAUDE_PLUGIN_ROOT}/references/branch.md`, or that resolves to
no ref once spelled as that reference spells it, stops the run with that error.

Report per `${CLAUDE_PLUGIN_ROOT}/references/output.md`.
