# First-run configuration

This file is the single owner of devcycle's first-run configuration dialogue.
Only `/devcycle:cycle` runs it — no other stage loads it.

## First-run configuration

`/devcycle:cycle` runs this only when its first-run test passes — after it resolves knobs,
before triage; no other command offers configuration. Every question below takes an Other answer, and none of them journals one: `user-correction-at-gate` needs a run record, and this walkthrough runs before `/devcycle:cycle` mints it — `references/ledger.md` owns that condition.

### The first-run walkthrough

ONE AskUserQuestion with three questions, one line of meaning each and the default
marked "(recommended)":

- `gitPolicy` — what devcycle may do with the branch, at the finish stage and in the git guard,
  which asks before a push under `local-commits-only` (`local-commits-only` recommended ·
  `push-allowed` · `open-pr`).
- `docTrackingPolicy` — what devcycle attempts to commit in a host repo (`standard`
  recommended · `all-local` · `all-tracked`); the repo's own `.gitignore` always wins.
- `onDeviceGate` — who judges the on-device checklist (`auto` recommended — the agent
  checks first, you judge the rest · `human-required` · `auto-ok`).

Then write all three answers in one command, defaults included, so an accepted default is
remembered and the next cycle does not offer the walkthrough again:

`claude plugin install devcycle@devcycle --config gitPolicy=<value> --config docTrackingPolicy=<value> --config onDeviceGate=<value>`

Report the command's exit status — `/devcycle:cycle` re-resolves with only the values whose
install exited 0.

`subagentModel` is not asked: models are chosen automatically per task unless you pin one in
`/plugin configure`.

Record the date and the KEY=VALUE list on the `configured:` line, or `defaults` when the command
failed and nothing was stored. Either way the line stops reading `no`, so the walkthrough is
offered once and not again.
