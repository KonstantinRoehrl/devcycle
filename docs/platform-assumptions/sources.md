# Where live Claude Code facts come from

devcycle checks a volatile Claude Code fact — a hook event, a setting, what a release changed —
against first-party sources rather than memory. [`references/platform-sources.md`](../../references/platform-sources.md)
owns the rules; this page is the maintainer's how-to.

## Compare the register's stamps with your Claude Code

```sh
node scripts/platform-sources.mjs staleness
```

It reads every verified stamp in [the assumption register](README.md), compares each with
`claude --version` (or with the CI pin when `claude` is not installed), and prints one line per
stamp — `current`, `behind`, `ahead` or `unreadable` — then a summary. It always exits 0.
`--file <md>` checks another file, and `--installed X.Y.Z` compares against a version you name.
A `behind` stamp is a re-test candidate: its entry was verified on an older release than yours.

The other stamped owners are [`docs/platform-notes.md`](../platform-notes.md) (one stamp per
lettered section), [`references/platform-sources.md`](../../references/platform-sources.md) § Facts
(one per row), `scripts/pricing.mjs`, `scripts/depth-probe.mjs` and `scripts/claude-settings.mjs`;
check one with `node scripts/platform-sources.mjs staleness --file <owner>`.
`scripts/validate.mjs` check 37 fails when one of them loses its stamp, and, like check 35, never
judges whether a stamp is true.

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
