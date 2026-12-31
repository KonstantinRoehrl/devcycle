---
description: "Bootstrap tier-2 setup in this repo: detect real build/test/lint commands from manifests and CI config, scaffold CLAUDE.md and per-package rules, propose a permission allowlist, and wire the verification command devcycle's green gate will use. Side-effectful — writes files."
disable-model-invocation: true
---

# /devcycle:onboard

Bootstrap this repo's tier-2 setup. Detects real commands rather than guessing them,
scaffolds `CLAUDE.md` (root and, in a monorepo, per package), and proposes a permission
allowlist for confirmation before writing it.

Re-running on an already-onboarded repo detects the existing scaffold and offers
update/merge — it never silently overwrites.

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

Follow `${CLAUDE_PLUGIN_ROOT}/playbooks/onboarding-a-repo.md`. It starts no cycle and writes no state file.

Report per `${CLAUDE_PLUGIN_ROOT}/references/output.md`.
