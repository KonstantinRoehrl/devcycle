---
description: "Mine this repo's sessions and memory for recurring patterns, propose doc and skill edits, and land only what you confirm. Side-effectful — edits docs and deletes promoted memories."
disable-model-invocation: true
---

# /devcycle:learn

Observe → propose → confirm → land. One loop.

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

Follow `${CLAUDE_PLUGIN_ROOT}/playbooks/learning-from-sessions.md`, which owns both invocation
modes — the default and `--preview` — and everything the loop does. It starts no cycle and
writes no state file.

Report per `${CLAUDE_PLUGIN_ROOT}/references/output.md`.
