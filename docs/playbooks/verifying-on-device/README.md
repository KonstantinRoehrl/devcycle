# Verifying On-Device

The On-device stage, and what `/devcycle:verify` runs. It launches the app, lets a browser driver settle what can be
read off the page, and asks you about the rest. You get one line per checklist item with its verdict.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — where on-device verification sits, between
  branch review and finish.
- Source: [`playbooks/verifying-on-device.md`](../../../playbooks/verifying-on-device.md) — what it does, step by step.
- Standalone: [`commands/verify.md`](../../../commands/verify.md) — runs this stage directly,
  outside any cycle, from a branch's diff instead of a plan.
