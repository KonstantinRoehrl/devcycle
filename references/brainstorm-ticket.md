# Brainstorm ticket — a ready ticket is its own spec

Brainstorm's entry stage runs this pass instead of upstream `superpowers:brainstorming` when
`node "${CLAUDE_PLUGIN_ROOT}/scripts/ticket-readiness.mjs" .devcycle/ticket.md` reports `ready`
and triage's size is not routine. The ticket is validated against the repo and used as the spec; none is drafted.
With a `delegated:` row, `references/delegated-approval.md` changes steps 5, 6 and 9.

1. Judge research as `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/brainstorm-research.md when-research-runs` prints (one line when no signal matches).
2. Copy the ticket verbatim to `docs/superpowers/specs/YYYY-MM-DD-<topic>-ticket.md` under a first line `Spec source: ticket #<n>` (`Spec source: ticket` for pasted text), and name the copy on `spec:`. Its commit is gated exactly as `references/brainstorm-notes.md` gates a drafted spec's. `src/plan/proportion-check.mjs` reads the prefix to skip the plan/spec ratio.
3. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/authored-claims-check.mjs" <spec-path>`; fix findings by adding markers in the copy, never by rewording the ticket's requirements.
4. Write one Verified line per resolved readiness entry to `.devcycle/spec-verified.md`, in the line shape `src/plan/spec-claims.mjs` parses. For a path: the claim that it exists at HEAD, `paths:` that path, and a `cmd:` that lists it with `git ls-files`. For a symbol: the claim that the repo defines it, `paths: none`, and a `cmd:` that finds it with a word-bounded `git grep`. Then run `node "${CLAUDE_PLUGIN_ROOT}/src/plan/spec-claims.mjs" write --spec <spec-path> --verified .devcycle/spec-verified.md`.
5. Dispatch `devcycle:spec-reviewer` at the session tier only when readiness reported `unresolved` entries (it judges each: a file the ticket creates, or a false claim) or the lint left a claim it cannot mark verified. A false claim goes to the user, named, in the approval message; planning does not start until it is settled.
6. Ask only the decisions the ticket leaves open, as one AskUserQuestion batch (an Other answer appends `user-correction-at-gate`, on the terms `references/ledger.md` states); append their answers to the copy under `## Decisions at the gate`.
7. No builder check: the ticket was written for a builder, and the claims check covers its repo half.
8. Record `(spec review: ticket)` on the state file's `spec:` line and, when a run record exists, the `spec-review` event with `--result pass|fail` and `--specSource ticket`.
9. Ask for approval; on it, run the approve call `references/brainstorm-notes.md` names.
