# Reviewing Code

The shared review engine: the pipeline's Audit stage, standalone `/devcycle:review`, and
`maintaining-the-repo` (which wraps it for `/devcycle:maintain`'s fold-in reviews) all dispatch
into it as **audit runs**; the branch-review stage below is a fourth, in-cycle caller that skips
its interview and document.

Given a scope (`branch`, `repo`, or `files`) and a set of criteria, this engine answers one
question: what is wrong with this code? Which caller invoked it decides more than the scope
does. An audit run — `/devcycle:review` standalone, the pipeline's Audit stage, or
`maintaining-the-repo` — runs a criteria interview first (never assuming criteria; drafted from
a repo-convention and stack-detection discovery pass, then confirmed with you) and ends by
writing a ranked findings document. The branch-review stage instead inherits the cycle's spec
criteria, skips the interview, and takes its findings back inline rather than writing a
document.

Internally, the confirmed criteria are grouped into **2–5 lens charters by kind, not by
count** — related criteria share a charter so each reviewer holds something it can actually
hold, and a lens is never one criterion wide. Every review runs the `single` engine: each charter
gets its own fresh read-only reviewer, then one refutation reader checks every finding, and on
branch review each lens's result is kept in the round directory under `.devcycle/review/`, so a
rerun runs only what is missing. A matched risk signal asks whether to add lenses: `scripts/review-risk.mjs`
scans the change, the playbook's § 3 owns the question and the rule, and the report's `Risk:` line shows the answer. For a small one-package diff with no risk signal
(`select`'s `lensPlan: combined`), and on every re-review of a branch review, `single` dispatches one combined-lens reviewer. Before refutation,
findings that may be one defect are proposed for merging; the refutation reader confirms the merges by
reading the code and then tries to refute each merged finding once. It ends as verified, unverified or
refuted; refuted ones are reported with their reason, and the findings are ranked. No reader runs when there
is nothing to judge, carried findings included, or when the round's verdicts are already stored. An answer
the script refuses goes back to the same reader to correct.

The proposal step, `lens-results.mjs propose-merges`, also takes findings no lens returned, through `--from`,
beside a saved lens set too. A re-check of an earlier round passes that round's findings with `--carry`, and
`--leave` names the ones not to bring back.

When a review covers a branch (the check of named review comments aside), each lens reads the diff from one
file instead of running `git diff`, whose output Claude Code cuts past about 30,000 characters. If that file
cannot be written and proved, the review stops before any lens starts. The file is split into numbered pages,
each ending in a line with a short code, and a lens hands back every page's code as its receipt. A lens whose receipt
misses a page is refused. A lens that is refused, or returns nothing readable, runs again once. After its second
failed attempt the pipeline's branch review stops and reports that lens; any other review finishes and names it
as not covered. The receipt proves the last line of each page reached the lens, not that the lens read or
understood the rest of the page.
Lockfiles, built and vendored files are named in the file with their line counts, and their lines are left out;
a file moved between one of them and any other path shows as removed and added, so the other side keeps its
lines. git attributes and git settings do not change what the file holds.
Every review also prints how many lens reviewers it is about to start and on which model.

A branch that is not your own does not set the criteria it is judged by. An audit run at `branch` scope
assumes the branch is someone else's until you say otherwise; the pipeline's own reviews and
`/devcycle:reconcile` treat it as yours. For someone else's branch, `CLAUDE.md`, contributor documents,
coding standards, lint and CI configuration and the like, and any document they point at, are read from
the base branch. The branch's changes to them are reviewed as content, nothing from the branch runs, and a
file path holding anything but letters, digits, spaces and `_ . / @ + , = -` is never put on a command line.
Every reviewer's prompt states these rules. If your checkout already holds the branch, Claude Code has loaded
its instruction files, so the review stops unless you say the branch is yours. A checkout holds the branch
when it has commits of it that are not on the base (its upstream and a remote's branch of the same name count
as the base), or when it is on a branch that tracks it or has its name, other than the base's name. This is
an instruction to the reviewers, not a technical block: nothing stops a reviewer that ignores it.

Reviewers work from fresh context — the scope, criteria, and spec path only, never the
authoring conversation — and never write the tree they're reviewing (formatters and linters run
check-mode only). Only an audit run goes on to the findings document, which
[`writing-the-findings-document`](../writing-the-findings-document/README.md) writes as
`docs/audits/YYYY-MM-DD-<topic>.md`. A branch-review run returns findings and an engine line and
stops there — the rounds-and-cap loop, the ledger cross-check, and the handoff belong to that
stage, not this one.

An **assessment** is an audit run of `/devcycle:review` at repo scope, selected by `mode:assess` or
by answering "assess" to the `review or assess?` question. It runs this same engine with the
additions [`references/assessment.md`](../../../references/assessment.md) owns: promises drafted
before the interview and confirmed in it, earned-place lenses, and a document that adds leads and a
tree of earned-place and quality verdicts from the whole repository down, plus the concept inventory, re-checked earlier audits and slices when picked at the
interview. The branch-review stage never reads that file.

A standalone `/devcycle:review` audit run over a `branch` scope with an open PR can also opt in to
**filing** its findings onto that PR — the **file** arm of the review write-back path, described in
[`writing-the-findings-document`](../writing-the-findings-document/README.md).

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — where the Audit stage sits.
- Source: [`playbooks/reviewing-code.md`](../../../playbooks/reviewing-code.md) — the behavior
  spec this page summarizes. The criteria interview and the rules for a branch that is not yours are in
  [`references/audit-run.md`](../../../references/audit-run.md), which only an audit run loads.
- Other callers: [`playbooks/maintaining-the-repo.md`](../../../playbooks/maintaining-the-repo.md)
  wraps this engine for `/devcycle:maintain`; standalone
  [`commands/review.md`](../../../commands/review.md) runs it directly, outside any cycle.
- Respond side: [`receiving-review`](../receiving-review/README.md) — the **respond** arm of the
  write-back path, where `/devcycle:reconcile` answers a PR's own review comments.

```mermaid
---
title: reviewing-code — lens construction through the findings hand-off
accDescr: Playbook-internal flowchart of the review engine, from criteria selection through lens-charter grouping, parallel per-charter dispatch, aggregation, and either an audit run's findings document or a branch-review's inline return.
---
flowchart TD
    CRIT("Criteria selected — an audit run's interview, or a branch-review's inherited spec criteria"):::stage
    CRIT --> CHARTER("Group into 2–5 lens charters, by kind"):::stage
    CHARTER --> DISPATCH("Dispatch each lens charter in parallel"):::stage
    DISPATCH --> AGG
    AGG("Merge repeats, refute each finding once, rank"):::stage
    AGG --> CALLER{"audit run or branch-review?"}:::stage
    CALLER -->|"audit run"| DOC[("docs/audits/YYYY-MM-DD-&lt;topic&gt;.md")]:::structural
    CALLER -->|"branch-review"| RETURN("Return findings inline — this playbook's role ends here"):::stage

    classDef stage fill:#EEEDFE,stroke:#534AB7,color:#3C3489;
    classDef tool fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-dasharray:5 5;
    classDef structural fill:#F1EFE8,stroke:#5F5E5A,color:#444441;
```

Playbook-internal — for where Audit sits in the pipeline, see
[docs/pipeline/](../../pipeline/README.md).
