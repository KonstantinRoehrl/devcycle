# Profiling Sessions

## Run the script

Never re-implement its analysis — run it and read its output:

```
node "${CLAUDE_PLUGIN_ROOT}/src/measure/doctor.mjs" [--all] [--since <date>] [--until <date>] [--run <id>]
```

Add `--json` for machine output, `--depth` for the bare depth probe — the probe ignores the window
flags and exits non-zero when it cannot resolve a depth. What it prints is
the finished report, owned end to end by the script: read it, splice the two sections
below into it, carry its two overview blocks as the next section says, and retype none of it.

## Scope — what the script actually covers, and announce it

With no flags the script scans **every transcript under `~/.claude/projects`**
(`$CLAUDE_CONFIG_DIR/projects` if set) — not this session — and keeps the sessions whose
records carry a `devcycle:`-prefixed attribution id, which every devcycle slash command records.
`--all` widens it to every transcript, tagged or not.

`--since`/`--until` narrow what is measured within each kept session and drop sessions with no
records in the window; membership itself is still decided over each session's whole transcript.

`--run <id>` covers that run's sessions alone, tagged or not, one still in progress included;
`--run current` takes the run from this checkout's state file. The scope line counts sessions with no
transcript left or also in another run.

State the scope the run actually used — "every `devcycle:`-tagged transcript", "every
transcript, tagged or not", the window or the run — in the announce.

## The overview blocks

`## Overview` and `## Trend summary` follow Highlights in the report, rendered end to end by the
script. Unlike the two splice slots they are carried **byte for byte**, and every cost-analysis reply
carries both — zero findings, "just the overview, no action" and windowed runs included; no
Actionability choice gates them. `--depth` and `drift` print neither. Under `--json` they are
`overview.markdown.overview` and `overview.markdown.trendSummary`, carried the same way. Never rebuild
one or retype a figure: when a block is absent from a report (a script too old for it, or an error), say so.

The reply runs Highlights, the Overview, the ranked findings and systemic recommendations, the Trend
summary, then the Actionability question.
Only the Actionability question follows the Trend summary in the reply; the persisted `YYYY-MM-DD-report.md` keeps the script's order.

## The splice rule

The report leaves exactly two lines for this playbook to fill, and they are the only two it may
replace: `<!-- devcycle:highlights -->` takes the Highlights prose, `<!-- devcycle:findings -->`
the ranked findings and the systemic recommendations. Change nothing else in the rendered
document: every other heading, gloss, table and caveat — including the whole
`## Previously promoted — did it hold` section, now rendered end to end by the verification engine —
carries through byte for byte.

## Interpret, don't transcribe

Highlights is what a reader who reads no further needs. A `TOKEN FIELDS` caveat goes first: Claude Code
changed its entries, so every dollar may be too low. **Lead from the `## At a glance`
section**: its band-scoped, workload-adjusted, matched-cohort figures — each carrying its own
confidence — are the headline, because they compare like for like and cannot be moved by session
length or count alone. The full historical corpus (the `## Overview` tables, and `--json` for every
row the text caps) is *supporting evidence*, not the headline: cite it to explain a move `At a
glance` surfaced, never in place of one. After that workload-adjusted read comes the corpus's
direction of travel, the findings with the most money behind them, and whatever the caveats
qualify. Rank the findings by dollar impact, and give each one its concrete lever:

- a mispriced or unpriced model,
- a stage running deep,
- an agent type with an oversized startup floor,
- dispatches omitting a model,
- a content class with high carry-weighted cost.
- whether the plugin got cheaper or more expensive across versions, and by how much.

The sixth is corpus-level rather than per-finding, and the Highlights prose must state its
**direction of travel** explicitly — down, up, flat or undetermined — carried from the Overview's
direction line, never a direction that line does not state.

When a `Rise:` line carries `Correlated change (unverified):`, render it as exactly
that — the version "regressed around the time of" that changelog entry, never "because of" it. It is
a correlation the reader confirms or discards, distinct from a `revertCandidates` promotion hit,
which names the landed lesson whose own cost regressed and so is a verified causal link.

When the cost of a review stage moved, set `### Findings by where they were caught` beside it: it
says what that stage returned for the money. Never call a finding count good or bad on its own, and
never read "not known" or "not recorded" as zero.

`## Check against Claude Code's own total` tests doctor's dollars. When much is left unexplained either way, name
the sessions in Highlights and read the sign. Positive: doctor's figure is too low there, though part is
expected (background calls with no transcript entry, and advisor calls from before the advisor was removed).
Negative: doctor counted more than Claude Code did. Name a `COST RECORD` caveat too.

Carry forward the script's `prices as of` line into the announce. Name each `UNPRICED MODEL` line
in the Highlights prose: until `src/core/pure/pricing.mjs` has that model, its requests sit
outside every dollar figure. Name a `PROVISIONAL PRICE` line the same way and call it an
estimate, made at its family's newest price and kept apart from the measured totals.

## Severity, ranking, and systemic recommendations

The script's candidate lines carry no severity or Impact level — assigning both is this playbook's job, using
`${CLAUDE_PLUGIN_ROOT}/references/findings.md`'s vocabulary **verbatim** and ranking the list
in that file's document-form order. The dollar figure rides along per finding as a supporting
field, never the sort key: quote the figure the report already carries, scored by
`references/impact-scoring.md`'s formula, and never recompute it. Name a
culprit by its slug in `${CLAUDE_PLUGIN_ROOT}/references/culprits.json`, the vocabulary the
report's culprit table renders from.

**Systemic recommendations.** After the per-finding list, group findings that share a root
cause and propose one structural fix per cluster — consolidating playbooks, extracting a shared
reference — rather than only patching each finding individually.

**Previously promoted — did it hold.** The report's own section of that name is rendered by the
shared verification engine from this repo's run-record journal, never from a dream artifact or a
re-run of the mining loop, so this playbook runs standalone. The engine scores one record per culprit.
The section lists up to five as
`<culprit-id> (<rung>): <verdict>`, recurred, broken and errored first, and counts the `unobserved`,
not-run and not-scored ones in one line each; `--json` has every row. What each verdict means, and
which are never read as `held`:
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/reinforcement-policy.md verdicts`. Each `recurred` hit is its own finding,
ranked like everything above: a reappearance means the promotion did not fix the pattern, not a
reason to re-promote it. With nothing scored yet, the section renders the single line
`_No promoted lesson has been measured against a run yet._`.

An r3 lesson's `verify:` check is not executed by a report: both
`node ${CLAUDE_PLUGIN_ROOT}/src/measure/doctor.mjs` and
`node ${CLAUDE_PLUGIN_ROOT}/scripts/dream.mjs --check-recurrence` need an explicit `--run-checks`
to run it. Without it the report only counts these (`check was not run`); each row is in `--json`
under `verification.scoreboard`. Promotion records are committed markdown, so running one is a
deliberate act, not a side effect of a report.

- A `recurred` r2 culprit, itself a finding, also renders an escalation entry point in the same section —
  `Actionability — /devcycle:cycle re-address <culprit-id> (recurred N×, last <date>; escalate from r2)` —
  also offered through the Actionability menu below.
- A report without `--run` also writes the cost-driven revert sidecar to the fixed doctor directory (below)
  as "revert-candidates.json" (same-profile, stage-scoped; the undo is an edit, never `git revert`) that the
  learning loop's Confirm step reads — a promotion whose own profile-and-stage cost regressed after it landed.

## Persisted artifact

Every run with at least one finding writes "YYYY-MM-DD-report.md" to the fixed doctor directory — resolved via "node -e \"import('${CLAUDE_PLUGIN_ROOT}/src/measure/doctor.mjs').then(m=>console.log(m.doctorDir()))\"" (DEVCYCLE_DOCTOR_DIR if set, else "~/.claude/devcycle/doctor") — never
`docs/doctor/`, where a repo-scoped audit goes: a doctor report holds the user's own session
cost data and must not default to being committed into whatever repo it ran in. A run with
zero findings need not.

## Actionability (optional)

Every step here is skippable. If findings are worth acting on, offer one batched `AskUserQuestion` (multi-select), letting the user choose, per finding:

- **skip** — no action;
- **draft a GitHub issue** — drafted, screened, shown to you, and filed only on your yes;
- **get a `/devcycle:cycle` entry point** — a one-line request string handed back for the user
  to run themselves. This run never invokes `/devcycle:cycle` itself: that
  decision is the user's.
- **investigate & generalize a detected win** — the positive mirror of the entry point above. A
  detected win (a `Drop:` line: a cost drop between two version cohorts) is a finding too,
  handed back as a `/devcycle:learn`-scoped request string focused on the sessions around that
  version boundary, so the user can deliberately mine why it improved and generalize it. The verb is
  non-corrective — nothing is broken — and this run never invokes `/devcycle:learn` itself.

The report already renders each drop under the wins table with
an `Actionability — /devcycle:learn investigate & generalize` clause, naming the promotion that
shipped with the improved version as the correlational cause (or `unattributed` when no promotion
matches — a lead to chase manually, never a verified attribution).

Always include an explicit "just the overview, no action" choice in the same batch —
never a forced gate on finishing the command.

**Drafting issues: one question before anything is posted.** The selection above only chooses what
to draft. Run steps 1–4 for every finding it chose, then step 5 once over all the ready drafts, then
step 6 for the approved ones.

1. Take the draft from the script; its block is never hand-composed:
   `node "${CLAUDE_PLUGIN_ROOT}/src/measure/doctor.mjs" --issue-body <slug>`. The slug may name a culprit
   (drafting a `[culprit:<slug>]` issue) OR a Compliance candidate — `inherited-model`,
   `missing-workload`, `main-thread-browser`, `general-purpose-search`, `sensor-inactive`,
   `mod-inactive` — drafting a `[compliance:<slug>]` issue from the same section the report renders,
   OR `unpriced-model` — drafting a `[doctor:unpriced-model]` issue for the models the report names
   as unpriced or provisionally priced. Its `repo:` line names the
   repo every command below targets — read the slug from there, never from this file.
2. Add the context section, then screen the whole draft before anyone sees it. Write the script's
   draft to a file, read `${CLAUDE_PLUGIN_ROOT}/playbooks/writing-issues.md` § The context section and
   append that section below the script's body, its content drawn from this doctor report and the
   current conversation. The section is model-written, so it sits under its marked `## Agent context`
   heading, apart from the script's block. Then run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/redaction-check.mjs" --file <draft>` on the whole draft, adding
   `--repo <repo> --source-repo <this checkout's root>` when this checkout is not the repo the draft's
   `repo:` line names. A draft that fails the screen is not shown at all — name the class that failed
   and stop there.
3. Look for the finding already filed, before recording anything: list the open issues in the repo
   the draft's `repo:` line named,
   `gh issue list --repo <repo> --state open --search "<title> in:title" --json number,title`, the
   title quoted for the shell with its own `"` and `$` escaped, and
   keep only rows whose `title` equals the draft's `title:` line character for character, since the
   search is fuzzy. No row: go on to step 4. A row `#N`: skip step 4 for this draft, write no
   `Drafted:` line — nothing new was drafted, and `doctor --json`'s `outer_loop` counts those lines —
   and ready a comment on `#N` in place of a new issue. The comment carries
   the script's body, then the appended section — everything below the blank line under `labels:` —
   already screened above, written to a file of its own. A closed issue never counts: the same title
   reappearing after one closed is new evidence.
4. Record it as drafted now, before step 5's question — the marker records drafting, not posting, so a
   draft declined below still counts: append the draft's title to the persisted report, prefixed
   with `Drafted: `, on a line of its own:

   ```
   Drafted: [culprit:<slug>] <title>
   ```

   — or, for a Compliance candidate, a `[compliance:<slug>]` title:

   ```
   Drafted: [compliance:<slug>] <title>
   ```

   — or, for the `unpriced-model` draft, a `[doctor:<slug>]` title:

   ```
   Drafted: [doctor:<slug>] <title>
   ```

   That marker is the only record of a draft: `doctor --json`'s `outer_loop` counts the issues out of
   the fixed doctor directory (doctorDir(), above), and `doctor-issues.mjs` parses this form, which this file owns.
5. Show every ready draft's screened text and target (the repo its `repo:` line names, and `#N` for a
   comment) above one question: **Post all** · **Right, but do not post** · **Change it**. On
   **Change it**, follow
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/review-comments.md the-change-it-answer`,
   screening as in step 2. Nothing is ever auto-posted; the script posts nothing.
6. Only on **Post all**, and only for the drafts that yes covered, post each against the repo its
   `repo:` line named — never the repo the run happened in, which is what a bare `gh issue create`
   resolves to. A comment readied in step 3:

   ```
   gh issue comment <N> --repo <repo> --body-file <comment-file>
   ```

   Every other draft is a new issue. The title still comes only from the script, exactly its `title:` line. The body is
   the script's body, then the appended section: everything below the blank line under `labels:`,
   the `## Agent context` section included, written to its own file.

   ```
   gh issue create --repo <repo> --title "<title>" --body-file <body-file>
   ```

   Pass no `--label`, and create none. Labelling that repo needs push access, so a filer who is
   not a collaborator gets a 403 — after the user's yes, with the draft already recorded — and GitHub
   drops labels such a filer supplies anyway. The draft's `labels:` line says what the maintainer
   applies at triage; `doctor --json`'s `outer_loop` counts by the `[culprit:<slug>]`, `[compliance:<slug>]` or `[doctor:<slug>]`
   title prefix, which every filer can set.

## Config-drift mode

`/devcycle:doctor drift <path>` (internally `--drift <path>`) skips the cost-analysis machinery
entirely and takes precedence over every other flag:

```
node "${CLAUDE_PLUGIN_ROOT}/src/measure/doctor.mjs" --drift <path>
```

It resolves the changelog at `${CLAUDE_PLUGIN_ROOT}/docs/configuration/config-changelog.md`
and prints each finding as a `file:line` reference with the changelog's recorded
replacement. Report them as printed; never re-parse the changelog or re-grep the target file yourself.

## Standalone

This run starts no cycle, writes no `.devcycle/state.md`, and emits no handoff block.

Report per `${CLAUDE_PLUGIN_ROOT}/references/output.md`.
