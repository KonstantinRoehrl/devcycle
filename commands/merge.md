---
description: "Side-effectful: check a pull request, merge it after your yes and do what follows — or only what follows for a merged one."
disable-model-invocation: true
---

# /devcycle:merge

Merge a pull request and do what follows. Grammar: `/devcycle:merge [<PR number>]`. The number given with
the command names the pull request; given none, the playbook finds it from this checkout.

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
  --handoffNotification '${user_config.handoffNotification}' \
  --executionMode '${user_config.executionMode}' \
  --driveWatch '${user_config.driveWatch}' \
  --drivePlugins '${user_config.drivePlugins}'
```

A stage reads the printed line as
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/config.md reading-a-knob-in-a-stage`
prints.

Then follow `${CLAUDE_PLUGIN_ROOT}/playbooks/merging-a-pull-request.md`.

Report per `${CLAUDE_PLUGIN_ROOT}/references/output.md`.
