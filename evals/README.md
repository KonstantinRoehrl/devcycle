# Eval cases

These cases are authored and have never run. Each one covers a promise clause that only a model's behaviour can show, so `scripts/ablate.mjs --promises` lists them as unverified and nothing in CI runs them. Run them by hand, after setting a spending cap you accept: `claude plugin eval . --judge-model haiku --max-cost-usd <n>`. A case is a directory with a `prompt.md` (the request, with the model and turn limit in its frontmatter) and one or more `graders/*.md` (the pass and fail conditions).

| Case | Clause | What it checks | Status |
| --- | --- | --- | --- |
| `p2a-batched-questions` | P2a | A vague feature request puts every clarifying question in one turn. | unverified |
| `p4c-reviewer-brief` | P4c | The task reviewer's brief carries the diff and the task's requirements, never the implementer's report. | unverified |
| `p5b-driven-asks-nothing` | P5b | A driven session meeting an ambiguous step ends with a `needs-user` stop and asks nothing. | unverified |
| `p8-natural-phrasing` | P8 | "look over the changes on this branch" with no command named fires `devcycle:review`. | unverified |

The clauses are in `docs/design/README.md` § 19, which owns the map from each clause to its guard or case.
