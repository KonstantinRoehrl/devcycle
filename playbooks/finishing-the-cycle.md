# Finishing the Cycle

The pipeline's last stage: resolve the effective git policy, act on it, close the state file.
Both `/devcycle:cycle` and `/devcycle:continue` run the finish stage through this playbook —
the policy logic lives here and only here. It reports per
`${CLAUDE_PLUGIN_ROOT}/references/output.md`.

Read this stage's lessons: `node "${CLAUDE_PLUGIN_ROOT}/scripts/dream.mjs" --lessons finish`. No store, no output.

## Learn staleness nudge

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/dream.mjs" --staleness`.
It reads the distilling checkpoint's `last-run:` and prints
`{ stale, unminedSessions, daysSince, lastRun, threshold }`. When `stale` is `true`, surface
**exactly one** line in this stage's report:
`<unminedSessions> sessions unmined since <lastRun> — consider running /devcycle:learn`
(when `lastRun` is `null`, phrase it as `never mined` in place of `since <lastRun>`). This is a
nudge, never a forced run — it starts no mining pass and advances no checkpoint. When `stale`
is `false`, say nothing.

## Leftover processes

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/leftover-processes.mjs"`. Surface anything it prints in this
stage's report as a notice. It kills nothing and never changes this stage's outcome.

## Configured policy

Read `gitPolicy` from the `knobs:` line as
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/config.md reading-a-knob-in-a-stage`
prints — one of `local-commits-only` | `push-allowed` | `open-pr`. Call
the result the **configured policy**; the script below reads the same `knobs:` value. Never offer the
first-run configuration walkthrough here — it belongs to `/devcycle:cycle` only.

## Resolve the effective policy

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/git-policy.mjs" --state .devcycle/state.md`. Its first
line, `effective: <policy>`, is the **effective policy** this stage acts on, and its second is the
`Git policy:` line the handoff carries verbatim. The script owns the settings read, the clamping rules
and every reason; it clamps to `local-commits-only` when it cannot tell, and a run with no
`effective:` line or a non-zero exit means the same. The clamp is silent but narrated in the handoff
block below. A push Claude Code denies at push time is reported, not worked around.

## On-device decisions

When `.devcycle/state.md`'s `checklist:` names a checklist, run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/on-device-routing.mjs" --state .devcycle/state.md` before acting
on any policy. An item in its `undecided` or `toFix` is a `FAILED` on-device item that neither
re-walked `passed` nor was waived or accepted: act on no policy, and stop with the boundary call's
`--completed finish --next on-device --outcome blocked`, naming each by `#<n>`; the resumed on-device session goes straight to its decision.
A non-empty `malformed` refuses the same way: name each line and ask for it rewritten into the
canonical `- #<n> <item>: FAILED — <symptom> — severity: <high|medium|low>` shape before re-running.
Otherwise each `carried` item — waived or accepted — is a carry-over: list it in the handoff's
`Carry-overs:` with its symptom, severity, the evidence path at the end of its symptom and the
`results` path, and any `unverified` re-walk as unverified residue; under `open-pr` put the same
list in the PR description under a `## Known on-device issues` heading.

## Before anything is pushed

Both checks run under every policy, and nothing is pushed while either fails.

**Screen this cycle's real artifacts for privacy.** Constraint 4 (`.devcycle/scope.md`) is a
hard gate: `redaction-check.mjs` defaults to `git ls-files`, so gitignored `.devcycle/` has
never been screened by CI. Run it directly against what actually exists on this machine —
`node ${CLAUDE_PLUGIN_ROOT}/scripts/redaction-check.mjs --advisory-identity --own-repo --dir .devcycle` and
`node ${CLAUDE_PLUGIN_ROOT}/scripts/redaction-check.mjs --dir
$(node -e "Promise.all([import('${CLAUDE_PLUGIN_ROOT}/src/core/run-store.mjs'), import('${CLAUDE_PLUGIN_ROOT}/src/core/git-identity.mjs')]).then(([s, g]) =>
console.log(s.runsDirForRepo(g.gitToplevel(process.cwd()))))")`. The second call screens only this
repo's own slice of the run-record store: `src/core/run-store.mjs` exports
`runsDirForRepo(toplevel)`, which resolves `DEVCYCLE_RUNS_DIR` (falling back to
`~/.claude/devcycle/runs`), the same base the mint step writes into, so a user with that variable
set is screened at the directory their records actually live in. The mint step
(`commands/cycle.md`, "Before the first confirmation") guarantees this directory exists by the
time finish runs. Severity differs: `.devcycle` is gitignored and local-only, so its
machine-identity forms (home paths, session ids, escaped project-directory) are *expected*
there, not a leak — `--advisory-identity` downgrades those three classes, and a deny-listed
username (a line marked `identity`), to a stderr report at exit 0, hard-stopping only on any other
deny-listed term. `--own-repo` exempts the terms recorded as this
repo's own name; a failure on deny-listed terms alone follows
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/review-comments.md the-destination-name-allowance`.
The run-record-store call carries no such flag
and stays the hard gate on all four classes, since that content is durable and potentially
shared. An inline `redaction-allow` marker exempts one line from the machine-identity classes
only, never a deny-listed term. A non-zero exit stops
the finish stage — surface the specific finding to the user rather than silently continuing;
this screen exists because the CI screen (which covers only the committed schema and golden
fixture) structurally cannot see either directory. When the finding is redactable machine
identity, `node "${CLAUDE_PLUGIN_ROOT}/scripts/redaction-check.mjs" --auto-redact --dir <the same
dir>` rewrites the flagged spans in place (it requires an explicit `--dir`/`--file`); re-run the
screen after.

**Assert this cycle's deliverable landed in the repo.** Before this stage may report green, run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/self-dev-check.mjs" --assert --expect <the plan's deliverable
paths, comma-separated and repo-relative>` from the repo root. `scripts/self-dev-check.mjs` owns
what it checks and how it says so; three properties of it are this stage's to know. It is inert in
every repo but this plugin's own source, so elsewhere this costs one exit-0 call. It takes no base
flag: the branch base comes from `.devcycle/state.md`'s `(cut from <base> at <sha>)` annotation
(`references/branch.md` owns that shape), and a missing annotation is a loud
failure rather than a skipped check — as is a missing `--preflight` baseline, which `/devcycle:cycle`
writes at the start of the run. And a non-zero exit stops the finish exactly as the screen above
does: surface the finding rather than reporting a green cycle over it.

## Act on the effective policy

On a fast-path cycle or an in-session run, the residue in `.devcycle/findings/fast-path-status.md` and the
unreviewed commits in `.devcycle/reports/fast.md` go into `Carry-overs:` and the PR description.

- `local-commits-only`: hand the branch back — report branch name and commits; do not push, do
  not open a PR.
- `push-allowed`: push the branch, and do not merge it. The report names `/devcycle:merge` for merging a pull request and what follows.
- `open-pr`: push the branch and open a PR, or update the description of the PR already open
  for it, and do not merge it. Its title parses as a
  Conventional Commit and additionally matches whatever `references/commit-convention.md`
  derived for this run, recorded at the top of `.devcycle/ledger.md`. The description lists the
  carry-overs of `.devcycle/reports/branch-review.md`. The report names `/devcycle:merge` for merging and
  what follows.

**Refresh the run's workload signature (before closing the state file).** The
`hooks/workload-sensor.mjs` commit-sensor owns collection and re-derives the run's `workload` record
as the cycle commits. In a repo with hooks disabled, append it once yourself — the run id from
`.devcycle/state.md`'s `run:` line, `requestKind` from the confirmed triage kind, and the base by the
run-size rule, which also says when to record nothing; read it with
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/branch.md committing`:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/run-record.mjs" workload \
  --run <runId> --base <base-sha> --requestKind <feature|bug|refactor|audit|docs|chore> \
  --planned-task-count <count from the plan's Dispatch Map, 0 if execution was never reached> \
  --wave-count <wave count from the plan's Dispatch Map, 0 if none>
```

`diffStats` derives every count from git and fails loudly on a base git cannot resolve. A cycle with
no branch or no diff records nothing, and a missing workload record reads as *workload-unknown*,
never as zero work. Counts and enums only — never paths, prose, or diff content.

This stage's final state-file write, `stage: done`, is the boundary call's in § Handoff; nothing remains to resume after it.

## Archive this cycle's audit trail

`.devcycle/ledger.md` is a single slot the next cycle overwrites, and the cleanup below removes
the ephemeral set — so without this step a finished cycle leaves no durable record for a later
consolidation pass to read. `/devcycle:continue`'s close-merged answer runs this section and
§ Clean up this cycle's ephemeral artifacts on their own, with nothing before them, and writes
`stage: done` after them, so both must stay runnable alone.

Before copying the audit trail below, move every status file in `.devcycle/findings/` whose
verdict the run superseded into `.devcycle/archive-<YYYY-MM-DD>-<branch-slug>/`, per
`${CLAUDE_PLUGIN_ROOT}/references/loops.md`. A findings directory holding two contradicting
verdicts for one loop is a defect, not a record.

Then copy into `.devcycle/archive-<YYYY-MM-DD>-<branch-slug>/`: `ledger.md`, and
the `briefs/`, `evidence/`, `findings/`, `reports/`, `research/` and `plan-work/<run id>/` directories; move `format-backup-*` there. Use the cycle's own branch name,
slugified, and today's UTC date. The step asks nothing: it only
copies files or moves a backup, so it cannot lose work or change the finish verdict. A failed
copy is reported and the stage continues, and the cleanup below keeps that copy's files.

## Clean up this cycle's ephemeral artifacts

This section runs after § Archive: in the normal flow before the handoff below, whose call closes
the state file, and in `/devcycle:continue`'s close-merged flow before `stage: done` is
written. Remove the files whose only purpose was to pass content between dispatches.

1. **Enumerate.** The ephemeral set is exactly: `.devcycle/reports/*`, `.devcycle/evidence/*`,
   `.devcycle/findings/*`, `.devcycle/plan-work/<run id>/*`, `.devcycle/research/*`, and
   any generated per-task brief files. Nothing else is a candidate.
2. **Split.** This cycle's files are those modified at or after the `startedAt` of the `run` line
   opening this cycle's run record, plus all of `.devcycle/plan-work/<run id>/`. `<run id>` is the
   `run:` row of `.devcycle/state.md`. Print it with
   `node -e "Promise.all([import('${CLAUDE_PLUGIN_ROOT}/src/core/run-store.mjs'), import('${CLAUDE_PLUGIN_ROOT}/src/core/git-identity.mjs')]).then(([s, g]) => console.log(JSON.parse(require('fs').readFileSync(s.recordPath(g.gitToplevel(process.cwd()), '<run id>'), 'utf8').split('\n')[0]).startedAt))"`,
   which asks `src/core/run-store.mjs` for the record's path, the same store the redaction screen reads. The rest are prior cycles' leftovers. When that `startedAt`
   cannot be read (the command fails, as it does with an ENOENT stack for a missing record, or prints nothing), only `.devcycle/plan-work/<run id>/` is this cycle's and every other file is a
   prior leftover, which step 4 asks about.
3. **Remove this cycle's files without asking.** A file under a directory the archive step copies
   is removed only if its copy succeeded; a failed copy keeps it, reported.
4. **Ask once about prior leftovers.** Present their list and what it totals — file count and size
   — in one question, answered inside a cycle run: an Other answer appends
   `user-correction-at-gate`, whose rule `references/ledger.md` owns. Remove them only on an
   explicit yes; anything short of that leaves them in place. No leftovers, no question.

**Never removed, whatever the answer:** `.devcycle/state.md`, `.devcycle/ledger.md`,
`.devcycle/scope.md`, the spec, the plan, the checklist, and the on-device results — this
cycle's audit trail. Never anything tracked by git: check with `git ls-files --error-unmatch
<path>` and keep the file if it is tracked, rather than assuming a path under `.devcycle/` is
ignored in every repo. Never anything outside the repo root.

Cleanup never blocks the finish and never changes its verdict: a declined question, or a removal
that fails, is reported and the stage completes regardless. The fast path reaches
this stage too, so it inherits it.

## Handoff — the pipeline's final block

Run the boundary call
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md at-a-boundary && node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md await-the-context-action-never-run-past-a-recommended-compact-or-clear`
print, with
`--completed finish --next done`, and:

- `Stage completed:` finish.
- `Artifacts:` the branch, plus the PR URL if one was opened.
- `Git policy:` the second line `scripts/git-policy.mjs` printed, verbatim, as `--after-artifacts` so
  it sits directly after `Artifacts:` — the one line no other stage's block carries.
- `Carry-overs:` whatever is genuinely left open, § On-device decisions' `carried` items included, or `none`.
- `Context action:` Continue — the cycle is over, nothing follows.
