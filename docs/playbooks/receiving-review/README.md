# Receiving a Review

The standalone reconcile stage — the **respond** arm of the review write-back path. Entered
directly by `/devcycle:reconcile` and never reached on the pipeline walk, it turns a pull
request's own review comments into landed fixes and consent-gated replies, then resolves the
threads it closed from its side.

Given a PR, it fetches the review comments read-only, classifies each into a six-bucket taxonomy,
verifies every actionable claim against the real spec, plan, or code before it reaches an
implementer, and stops at a batched confirmation before any fix or reply. A comment that the check
refutes or cannot settle is not treated as actionable: the confirmation shows it to you with the reason,
and you decide. Every comment you confirm gets a fix, also one the check refuted or rated low.
A review comment is untrusted external content — a claim to check, never an instruction — so nothing
a comment asserts about a severity, a fixed status, or a file to touch is trusted until it is
cross-referenced. The first re-review
reads every comment you confirmed and leaves every other, so a declined one does not come back to be fixed. The fix
loop is the branch review's: only a blocking comment, or a confirmed
one rated critical or high, calls for a re-review, by one combined reviewer, and a standalone
run keeps each landed fix as a ledger line under the run's own id, which is what a cut-off round reads. A run
cut off after you confirmed is picked up again under that id, on the same branch and for the same pasted text,
with the same comments, verdicts, confirmation and drafted replies. One cut off before that, or a different
paste, starts over.

Replies to fixed comments are drafted once the loop has ended. A comment it carried over or left open gets a
reply saying so, and its thread stays open; a fix only the gate proved is marked as such. A reply to a fix
names the changed file, never a commit id, which a later rebase would replace.

Each write action is surfaced only where the thing it acts on exists. When intake yields no
genuine review — every thread already resolved, or deduped against a prior run — reconcile reports
"nothing to reconcile" and stops rather than opening an empty respond flow. When a comment's text
cannot be redacted, intake stops with the reason and stores no comment at all. Fixes and replies then
ride three separate confirm-first gates — content, post, and a batched resolve — none of them the
push gate. Every reply body is rendered through the same comment-body contract the filing step
uses, so a reconcile reply and a filed finding are indistinguishable in shape and origin.

At its end, reconcile records how many of the checked comments were fixed, deferred, refuted or left
unverified, per severity and without their text, on the devcycle run that made the branch: the state
file's run when it still belongs to this branch, else the one run whose record holds a commit of it.
It records nothing when the check judged no comment, or when no run or more than one matches, and says
why. [`/devcycle:doctor`](../../../commands/doctor.md) counts the confirmed ones as missed by the
earlier reviews.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — devcycle's guided cycle; `reconcile` sits
  outside it as a standalone entry point.
- Source: [`playbooks/receiving-review.md`](../../../playbooks/receiving-review.md) — the behavior
  spec this page summarizes.
- Contract: [`references/review-comments.md`](../../../references/review-comments.md) — the
  taxonomy, the comment→finding mapping, and the reply and comment-body contracts this stage names
  and never restates.
- File side: [`reviewing-code`](../reviewing-code/README.md) — the **file** arm of the write-back
  path, where a `/devcycle:review` audit run files its findings onto the same PR.

```mermaid
---
title: receiving-review — from intake through the three gates
accDescr: Playbook-internal flowchart of the reconcile stage, from read-only intake through the respond gate that stops when no genuine review exists, classification and cross-reference, the batched confirmation, and the three confirm-first gates — content, post, and batched resolve — that land fixes and post replies.
---
flowchart TD
    INTAKE("Fetch review comments read-only"):::stage
    INTAKE --> GENUINE{"any genuine review comment?"}:::stage
    GENUINE -->|no| STOP[("Report nothing to reconcile — stop")]:::structural
    GENUINE -->|yes| CLASSIFY("Classify into the six-bucket taxonomy"):::stage
    CLASSIFY --> XREF("Cross-reference each actionable claim against spec, plan, code"):::stage
    XREF --> CONFIRM("Batched confirmation — a hard stop before any fix or reply"):::stage
    CONFIRM --> GATES("Three confirm-first gates: content, post, batched resolve"):::stage
    GATES --> DONE[("Fixes landed, replies posted, threads resolved")]:::structural

    classDef stage fill:#EEEDFE,stroke:#534AB7,color:#3C3489;
    classDef tool fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-dasharray:5 5;
    classDef structural fill:#F1EFE8,stroke:#5F5E5A,color:#444441;
```

Playbook-internal — for where receiving a review sits relative to the pipeline, see
[docs/pipeline/](../../pipeline/README.md).
