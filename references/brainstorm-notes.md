# Brainstorm notes — devcycle's notes on upstream brainstorming

Step 4 of `commands/cycle.md` reads this at brainstorm, and so does a resume into that stage.
With a `delegated:` row on the state file, read `${CLAUDE_PLUGIN_ROOT}/references/delegated-approval.md`
first: it replaces every question to the user and the approval call.

A ready ticket that is not routine runs `${CLAUDE_PLUGIN_ROOT}/references/brainstorm-ticket.md`
instead of upstream brainstorming; the notes below are the drafted spec's. Otherwise it is
`superpowers:brainstorming` (upstream, unmodified) with five notes on top. Ask in AskUserQuestion batches (the
`ask-user-question-limits` row of `references/platform-sources.md` § Facts) with concrete options plus Other, not
upstream's one at a time. Outside facts and prior art come only from brainstorm's one research dispatch, judged
after recon and before the first batch, or from the one lookup of a named fact.
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/brainstorm-research.md when-research-runs`
prints when research runs and where the lookup's conditions are read. Gate upstream's "commit the design document to git" step per
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/config.md doc-tracking-what-each-policy-commits`: read `docTrackingPolicy` from the `knobs:` line first,
then `git check-ignore` the spec's path — write the file and skip the commit unless both permit it; a permitted
commit follows `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/branch.md committing`. Before that commit gate, run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/authored-claims-check.mjs" <spec-path>` — a lint that refuses an
unguarded `path.ext:line` reference and notes a bare count, each cleared by a `(verified: <cmd>)` or `(assumption)`
marker on the same or an adjacent line. Once that lint passes, dispatch `devcycle:spec-reviewer` on the spec path
at the **session tier**, alongside upstream's builder check: that check takes the spec's repo claims on trust,
while this one checks them against live code, so neither replaces the other. Fix its findings in the spec and rerun
the lint; a finding only the user can settle joins the builder check's questions in the message that ends with
the approval question. After its last pass, write its **Verified** list to `.devcycle/spec-verified.md` and run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/spec-claims.mjs" write --spec <spec-path> --verified .devcycle/spec-verified.md`.
Record the result on the `spec:` line in the annotation `references/resume.md` defines and, when a run record exists, as the
`spec-review` event `references/ledger.md` defines (`run-record.mjs append --kind event --stage brainstorm`). On approval run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/spec-claims.mjs" approve --spec <spec-path> --state .devcycle/state.md` before the
commit gate; the approved spec goes to planning, never directly to upstream's writing-plans.

An Other answer to any question here appends `user-correction-at-gate`, on the terms `references/ledger.md` states.
