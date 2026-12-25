# Where live Claude Code facts come from

devcycle checks a volatile Claude Code fact — a hook event, a setting, what a release changed —
against first-party sources rather than memory. [`references/platform-sources.md`](../../references/platform-sources.md)
owns the rules; this page is the maintainer's how-to.

## Find the facts a release may have changed

```sh
node scripts/platform-sources.mjs staleness
```

It covers every verified stamp in [the assumption register](README.md),
[`docs/platform-notes.md`](../platform-notes.md) (one per lettered section) and
[`references/platform-sources.md`](../../references/platform-sources.md) § Facts (one per row).
[`retest-terms.json`](retest-terms.json) lists, per stamped item, the words that should send you back
to it. Which changelog lines fire a stamp, and from which release on, is
[`references/platform-sources.md`](../../references/platform-sources.md) § Stamp. Bug fixes count. The
installed version is `claude --version`, or the CI pin when `claude` is not installed.

| Exit | Meaning | What to do |
| --- | --- | --- |
| 0 | Nothing fired. | Nothing. |
| 1 | At least one stamp fired; its changelog lines are printed. | Read each line. Re-verify and re-stamp only the items it really changed, then set `readThrough` to the installed version. If the run also prints `unknown` lines, do not move `readThrough` until the whole range was read. |
| 3 | The changelog could not be read, or does not reach the whole range. | Run it again later, or decide without it. Never read it as a pass. |

`readThrough` says the changelog was read up to that release, for every item, so moving it clears every
line read. A stamp says one fact was verified again, and moving the first never justifies changing the
second. An affected item that could not be probed again keeps its old stamp and gets a dated note.

On 2026-12-24 these were affected and not verified again, so they keep their old stamps:

- [`docs/platform-notes.md`](../platform-notes.md) section (f), for 2.1.349 and 2.1.352.
- Section (l), for 2.1.329. `scripts/process-registry.mjs` still rests on the old statement, which errs
  on the safe side.
- Section (o), for 2.1.353.
- Section (p), for 2.1.354.
- Register entries A-2, A-3 and A-4, not re-checked against the 2.1.354 model releases.

A new stamped item needs an entry in `retest-terms.json`: its terms, or an empty list with a `reason`.
Its key is the `A-<n>` id, the row's first cell without a trailing parenthesis, or the section letter as
`(a)`. `scripts/validate.mjs` check 43 fails on a missing or unknown entry. `--installed X.Y.Z` checks
against a version you name, and `--changelog <file>` reads a saved copy of the changelog page.

`scripts/pricing.mjs`, `scripts/depth-probe.mjs` and `scripts/claude-settings.mjs` carry stamps too, and
no terms. `node scripts/platform-sources.mjs staleness --file <owner>` compares any one file's stamps
with your version, prints `current`, `behind`, `ahead` or `unreadable` for each, and exits 0.
`scripts/validate.mjs` check 37 fails when one of these owners loses its stamp, and, like check 35,
never judges whether a stamp is true.

## Fetch one source

```sh
node scripts/platform-sources.mjs fetch changelog
node scripts/platform-sources.mjs fetch docs-page --page hooks
```

The source ids, URLs and byte caps are in
[`references/platform-sources.json`](../../references/platform-sources.json). Only
`code.claude.com` and `platform.claude.com` are fetched, on every redirect too. An unreachable
source prints `status: fallback` and a notice, and the command still exits 0.

## The docs MCP server: install it yourself

The Claude Code docs MCP server adds full-text search over every docs page. devcycle uses it
when it is there and never needs it:

```sh
claude mcp add --transport http claude-code-docs https://code.claude.com/docs/mcp
```

The plugin does not bundle it. Measured on 2026-12-01, its two tools' schemas are 4,190 bytes
(about 1.1k tokens if loaded up front) and its server instructions 690 bytes, and
`claude plugin details` leaves them out of its count ("tool schemas resolved at runtime; not
counted"). Bundled, it would charge every devcycle user that and open an unauthenticated
connection at every session start, for lookups the `docs-page` fetch already covers.

## Why the weekly digest is optional

The `whats-new` index is the friendliest summary, but on 2026-12-01 (ISO week 49) its newest
week was 37 (September 7–11, 2026), and the week-38 digest and later returned 404. The script
reads it only while its newest week is at most two ISO weeks old, and otherwise falls back to
the changelog.
