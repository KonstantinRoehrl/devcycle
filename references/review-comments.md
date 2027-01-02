# Review comments — taxonomy, comment→finding mapping, the reply contract, and the comment-body contract

The single owner of how a PR's review comments are triaged into fixes and replies, and of the
comment-body contract those replies and any filed comment draft through. The `reconcile` command
and `playbooks/receiving-review.md` name this file for all four things below
and never restate them; `playbooks/writing-the-findings-document.md`'s filing step names
the comment-body contract the same way.

`playbooks/receiving-review.md` § Cross-reference verifies a review comment before anything acts on
it; `references/delegation.md` § Research dispatches owns that rule.

## The six-bucket taxonomy

Every fetched comment is classified into exactly one bucket. Each carries a resolution rule
(does it enter the fix loop or produce a reply, and which reply shape) and a required
`Confidence: verified | suspected` field, the Authored-claims contract that
`references/evidence.md` owns and
`references/findings.md` instances on the review surface — a `verified`
classification carries the traced spec/convention/code that proves it, `suspected` is the
labeled-assumption form.

| Bucket | What it is | Resolution | Reply shape | Evidence |
| --- | --- | --- | --- | --- |
| `actionable-valid` | a real defect confirmed against spec/convention/code | enters the fix loop (§ The actionable path) | once fixed, a `Fixed in <file>: <summary>` reply; carried over or still open, the item's own deferred reply | `Confidence: verified` — § Cross-reference established the defect |
| `already-addressed` | the comment names something the current branch already does | reply, no fix | "already handled at `file:line`" — cite the line that satisfies it | `Confidence: verified`; **fails closed** — if the referenced line is gone, it is not already-addressed |
| `conflicts-with-spec` | the change asked for contradicts the approved spec/plan | never auto-resolves; surfaced at the gate, carries the § Batched confirmation reopen offer | "declined — contradicts spec `file:line`", or a reopen-request if the user contests | `Confidence: verified` — names the governing spec passage |
| `unsupported-preference` | a stylistic/opinion ask with no named convention or spec behind it | never auto-resolves; **surfaced at the gate for the user to decide** | "no supporting convention — your call" | `Confidence: suspected` unless a convention is found, in which case it is not this bucket |
| `ambiguous` | the comment cannot be classified without more from the reviewer | reply asking for the missing specifics | "need clarification: <what>" | `Confidence: suspected` — the ambiguity is the finding |
| `out-of-scope` | valid but outside this PR's confirmed scope | reply, no fix; nameable as a follow-up | "out of scope for this PR — track separately" | `Confidence: verified` — names the scope boundary |

`unsupported-preference` reuses `references/quality-criteria.md`'s
"unsupported opinion" phrase (a constraint with no named source), with one **deliberate
divergence in disposition**: quality-criteria drops an unsupported opinion from a review
outright, whereas here it is surfaced at the confirmation gate for the user to decide — the
reviewer is a human whose preference the user may choose to honour, not a lens finding to
discard.

## Comment → finding mapping

A classified, `verified` claim becomes an item in the
`${CLAUDE_PLUGIN_ROOT}/references/findings.md` shape so the fix loop consumes it with no new
envelope:

| Finding field | Sourced from |
| --- | --- |
| `Title` | the comment body plus the verification pass — symptom first, plain language |
| `What's wrong` | the comment body, restated as the observed symptom |
| `Why it's wrong` | the mechanism the verification pass established |
| `Severity` | **what is actually broken**, per `findings.md`'s four-value vocabulary — never the comment's tone |
| `Confidence` | § Cross-reference: `verified` with its traced evidence, else `suspected` |
| `Measured against` | the named spec passage, repo convention, or code the claim was checked against |
| `Origin` | `pr-review #<comment-id>` — provenance only, never affects rank |

## The reply-posting contract

Before anything is posted, one `AskUserQuestion` covers every ready draft, always, whatever
`gitPolicy` says. Above the question stand each draft's screened text and its target (the thread or
pull request it goes to). It offers **Post all** · **Right, but do not post** · **Change it**, and
§ The Change it answer owns what the last one does. A **paste-mode** item (a comment that arrived via
`--from-paste`) carries no `<comment-id>`, so it has nothing to post to and its question offers only
right or change it. Inside a cycle run, an Other answer appends `user-correction-at-gate`, whose rule
`references/ledger.md` owns.

**`--repo <owner/name>` resolution.** Every `gh` or `pr-review-post.mjs` call below takes its `owner/name` from the
intake call's `--repo` argument, never from a bare cwd-inferred `gh` — a shared checkout
may sit on a different remote than the PR under review.

**Resolved state, read at intake, read-only.** Threads GitHub already marks resolved are
dropped before anything downstream sees them, via GraphQL:

```
gh api graphql -f query='query($owner:String!,$name:String!,$pr:Int!){
  repository(owner:$owner,name:$name){pullRequest(number:$pr){
    reviewThreads(first:100){nodes{ id isResolved }}}}}' \
  -F owner=<owner> -F name=<name> -F pr=<pr>
```

Read `isResolved` only here — this GraphQL call at intake never mutates. `resolveReviewThread`
is called later, deliberately, by the resolution contract below.

**Resolution contract.** `reconcile` is the flow with authority to resolve a PR review thread —
via `node "${CLAUDE_PLUGIN_ROOT}/scripts/pr-review-post.mjs" resolve --repo <owner/name>
--thread-id <PRRT_…>`, keyed by the classified item's own `thread_id` field (the `reviewThreads`
node id captured at intake, a disjoint id space from the REST comment ids used to reply). This
subsection is the **canonical owner** of the resolution contract; other files point at it instead
of restating it.

**Closed-from-our-side scope.** Resolve exactly the threads this run itself closed: `actionable-valid`
once fixed, `already-addressed`, declined `conflicts-with-spec`, and `out-of-scope`.
Leave every other thread open, including: a contested `conflicts-with-spec` (pending the § Batched confirmation
reopen offer), `ambiguous`, an `actionable-valid` item carried over or still open (a landed fix included),
and any thread-less item (a `pr-level` / `review-summary` reply, or a `--from-paste` item with no
live thread) — there is nothing on GitHub's side to mark resolved.

**Closing threads.** A second question in the same call names each thread of the
closed-from-our-side scope whose reply is in the batch, and the user closes all, none or the ones
they name. The yes is given before posting, so a thread closes only after its own reply was posted;
an identical reply already on GitHub counts. A reply left out, screened out or failed to post leaves
its thread open.

**Posting a threaded reply** (an `actionable-valid` fix-landed or residue reply, or an
`already-addressed` / `ambiguous` / `out-of-scope` reply that answers a specific inline comment):

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/pr-review-post.mjs" reply --repo <owner/name> --pr <pr> \
  --comment-id <comment_id> --body-file <file>
```

**Posting a top-level PR comment** (a reply with no single inline anchor):

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/pr-review-post.mjs" reply --repo <owner/name> --pr <pr> \
  --body-file <draft> --pr-level
```

Both invocations apply the attribution footer structurally (see "Attribution footer" under
"Pinned constants" below) and skip a reply only when an identical body is already posted under
that footer's marker — never a hand-built `gh api …/replies` or `gh pr comment` call. Neither
passes a posting identity: `pr-review-post.mjs` derives it from the authenticated account, and
`--login` is accepted only as an optional assertion that aborts the post when it disagrees with
that account.

**The `.devcycle/reopen-request.md` shape** (written for a contested `conflicts-with-spec`
item, consumed at § Batched confirmation / § Finish to recommend a rewind to `stage: brainstorm`):

```markdown
# Reopen request
- Contested claim: <the comment's ask, verbatim after redaction>
- Governing spec passage: <file:line> — <the passage it contradicts>
- Reviewer's reasoning: <why the reviewer believes the spec is wrong>
```

## The Change it answer

PR replies, findings filed on a pull request and issue filing all follow this section.
Under **Change it** the user names the drafts to change or leave out. Changed drafts are screened
again, and the whole call, second question included, is repeated over every draft still in the
batch, each shown above it. Nothing is posted without a yes to the batch as shown.

## The comment-body contract

This subsection is the single owner of the Claude-authored PR-comment **body** shape — both the
write-back filing step and reconcile replies render bodies through it, never a hand-built string,
so a filed finding and a reconcile reply are visually indistinguishable in shape and origin.

A body is structured as:

- a symptom-first title line — what's wrong before the mechanism, per this file's own
  `references/quality-criteria.md`-aligned convention;
- the plain-language body explaining the finding;
- the repo-relative `file:line` location the finding is anchored to.

Markdown conventions follow the rest of this repo's authored prose: plain sentences over nested
bullets, code spans for identifiers and paths, no emoji beyond the footer's own.

Every body ends with the attribution footer declared under "Pinned constants" below — its literal
and marker are not restated here; this subsection only names that the footer applies to every
comment-body rendered through this contract. The footer marks **only** Claude-authored comments; a
human reviewer's own comments are never stamped with it.

## The destination-name allowance

Two screens carry an allowance: a draft posted to the PR's own repo, screened with
`--repo <owner/name>` — the same value its `pr-review-post.mjs` call takes — and finish's
`.devcycle` screen, whose `--own-repo` names the origin remote's repo. Every other screen runs
without either. When one fails on deny-listed terms alone, with no machine-identity class, ask ONE
`AskUserQuestion`:

- **Allow for <owner/name>** — this is the destination repo's own name; record it so it is never
  asked again for that repo, by rerunning the failing screen with every flag kept and
  `--allow-found-terms` added;
- **Redact it**;
- **Drop the draft** — at finish, stop the stage.

`<owner/name>` is the `--repo` value, or the origin remote's `owner/name` for `--own-repo`. Offer it
only when the screen resolved the repo: a `--own-repo` screen that printed `found no parseable
origin remote` has nothing to record against, so there is no Allow offer — the failure stands and
goes to Redact or Drop. A failure that includes a machine-identity class never offers the allowance,
and nothing records an allowance without that answer.

A hit the screen calls a username never offers the allowance, because `--allow-found-terms` never
records one: redact it and rerun, then ask about what is left. The deny-list marks such a line
`identity`, and only a `--dir` screen under `--advisory-identity` reports it as advisory instead of
failing.

Advisory output under `--advisory-identity` (stderr, exit 0) is not such a failure. Inside a cycle
run, an Other answer appends `user-correction-at-gate`, whose rule `references/ledger.md` owns.

## Pinned constants

- **Attribution footer.** Every posted reply/comment ends with the exact literal
  `\n\n---\n🤖 Posted by Claude Code on behalf of @<login>`; the stable, login-independent
  marker `🤖 Posted by Claude Code on behalf of` is what `pr-review-post.mjs` matches on to skip
  a reply only when an identical body is already posted under it. `<login>` is the derived
  posting identity above, never hardcoded. This file **declares** the literal and marker as the
  contract; the exported constant's body lives in and is owned by `pr-review-post.mjs` — never
  hand-typed into a draft.
- **Frontier = 25.** At most 25 classified items are shown at the confirmation gate; beyond
  that, remaining items are **named and deferred**, never silently truncated. This is this
  file's own literal — `playbooks/writing-the-findings-document.md` carries no numeric
  frontier constant to align to.
- **Dedup key `(path, line, normalized-body-hash)`.** Two comments collide when their file
  path, line, and whitespace-normalized body hash all match; a prior intake run's items are
  deduped against this key so a re-run never re-triages a confirmed or closed run's comment.

## Cross-references

`playbooks/maintaining-the-repo.md` is the sibling external-input engine
and its live anchors are: step 6 heading
`**GitHub issues as a second input source — read-only, in every pass.**` and its plain
`## Boundaries` header. This file's decompose-then-classify shape is the same discipline for
review comments as `references/issue-folding.md` § Decompose and § Classify; keep the two
from drifting.
