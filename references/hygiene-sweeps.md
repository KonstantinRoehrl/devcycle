# Hygiene sweeps

The contract every `/devcycle:maintain` hygiene sweep follows, and the dead-code, duplication, complexity and
test-hygiene sweeps' methods.
Audit-only: maintain reads it; planning never does. What is judged is
`references/quality-criteria.md`'s; this file owns how a sweep finds, verifies and reports it.
Stacks, tool pins, invocations, classes, culprit kinds and default severities live only in
`references/hygiene-sweeps.json`, which `scripts/hygiene-sweep.mjs` reads.

## Flow

Tool or scanner → candidate → cluster → verification → typed outcome → the sweep's report section →
a stable culprit kind in the store. Tool output is evidence, never a finding. `hygiene-sweep.mjs run`
detects stacks, selects and class-gates tools, runs each pinned invocation with all output under its
`--out` directory, normalizes it, runs the built-in scanners, and writes `candidates.json` (clusters
per file or directory, ordered by blast radius: weight × (1 + churn over § Complexity's churn
window), the weight a cluster's file count or, where its candidates carry a `score`, their sum) and `coverage.json`. `run` covers every registered sweep in one pass and tags each
candidate, row and cluster with its sweep; a candidate's `clusterKey` and `anchor` (stable, no line
number) group a cluster, and a candidate that names a cluster carries `:<kind>:<clusterKey>` at the end
of its id, so two candidates of one location and symbol stay distinct. It persists per-file churn and each cluster's `coChange`, takes
`--hotspots <file>` (one repo-relative path per line, the hotspot scope for scanners that scope to
it), and writes `judgment-inputs.json` for the judgment-routed kinds. `hygiene-sweep.mjs finalize`
turns verdicts (`--judgments` for judgment-routed kinds) into pass-file entries, counts and one
`section-<sweep>.md` per sweep; `--depth thorough` orders a section by co-change first, and
`--history <file>` (the history inspector's table, § Report, store and ratchet) re-ranks it. `run`
takes `--ref <ref>`, meaning what it does for `apply-pass --ref` (`finalize` reads the `judgment-inputs.json`
`run` wrote and takes none): the open judgment records are
read from the findings store committed at that ref, a failed read makes the judgment kinds partial with a
degraded note, and with no flag the working-tree store is read. `run --extra-candidates <file>` takes a JSON
array of dead-code-sweep candidates from a repo-specific source, tags them `extra:<basename>` and gives
them a coverage row of their own that never makes a kind full. `hygiene-sweep.mjs mutate --out <dir>
--consent-mutation` runs after `run` and before verification, adding its candidates to `candidates.json`.

## Classes and consent

A `static` mode only reads files and always runs. An `executing` mode can run repo code (config
loaders, build scripts) and runs only on this pass's consent; without it the tool falls back to its
static mode, else its row reads `needs-consent`. The coverage run (the repo's documented test command
with coverage, its lcov passed to `finalize --lcov`) is executing too. Both answers are asked every
pass and recorded as a `sweep-consent` row (`consentExecuting`, `consentCoverage`); nothing persists
that could later run repo code without a fresh yes. A `mutation` mode mutates source and runs the tests against each mutant. `run` never runs one:
`mutate` does, in a scratch copy of the tracked files, on a third answer asked every pass and recorded
as `consentMutation` on the same `sweep-consent` row. Without it the mutation tools' rows read
`needs-consent` and `mutation-blind-test` is not covered. A tool fetched on demand is reported as
downloaded.

## Verification

One session-tier, read-only `Explore` dispatch per pass serves every sweep. It takes only the clusters
whose `route` is `verification`, listed round-robin across sweeps and each sweep's in blast-radius
order, so every sweep shares the one budget, one batched search per cluster, within the per-dispatch budget
`references/delegation.md` sets, and writes a verdicts file
`[{ "candidateId", "outcome", "note", "severity"? }]`:

- `verified` — the note names the search or comparison that shows it.
- `suspected` — not verifiable within budget, or a known-noisy class. A candidate given no verdict
  becomes `suspected (not verified: budget)`: ranked below verified, never dropped.
- `cleared` — a false positive, the note its reason: dynamic name, framework-owned token, routed or
  lazily loaded, host binding, decorator alias, public entry point. Counted by reason, never a finding.
  A duplication candidate is `verified` only when its instances mean the same thing, one fact that would
  have to change together. Equal values or similar bodies that mean different things are `cleared` with
  the reason `coincidental equality` (`100` as a percentage and `100` as a page size) or `deliberate
  divergence` (two similar functions that differ on purpose), the note naming what each instance is for. A verifier that clears one instance of a cluster clears every
  instance of it, so a cleared two-member cluster leaves no one-item finding behind.
  A complexity candidate in a generated file, data table or exhaustive enum switch, which the
  criterion does not count, is cleared `cohesive: generated`, `table` or `switch`.

`severity` raises the kind's default with a reason, never lowers it. A verdict may carry `raiseReason`;
a raise never passes the kind's `maxSeverity` unless that reason is one of the kind's `raiseBeyondCapWhen`. A noisy candidate (knip in static
mode, any tool without installed dependencies) never ranks as verified.

## Judgment

One read-only, session-tier dispatch per pass serves every kind whose registry `route` is `judgment`,
within the same per-dispatch budget as verification and never in place of it. It reads
`judgment-inputs.json` (`{ "items": [...] }`, sorted by `id`; with no judgment-routed kind, no items and
no dispatch). An item is a candidate of a judgment-routed kind (`candidate:<candidateId>`), material a
scanner supplies for the model to compare (`material:<scannerId>:<key>`), or an open store record of a
judgment-routed kind (`record:<findingId>`, its title and affected files). It writes
`judgments.json`:

```json
{ "reached": ["<input id>"],
  "verdicts": [{ "candidateId", "outcome", "note", "severity"?, "raiseReason"? }],
  "added": [{ "sweep", "kind", "file", "line", "symbol", "clusterKey", "anchor", "detail", "outcome", "note", "severity"?, "raiseReason"? }] }
```

`verdicts` rule on listed candidates as verification does (same outcomes, same severity rule). `added`
carries a candidate the model found itself; its note names the comparison that shows it, and a semantic
duplicate's `clusterKey` and `anchor` are `semantic <sorted symbol names joined by ",">`. A
judgment-routed kind is full only when every input whose `kinds` name it is in `reached`, open store
records included, so a stored judgment finding resolves only on a pass that re-examined it. An
unjudged candidate is `suspected` with note `not judged: budget`: ranked below verified, never dropped.

## Report, store and ratchet

One finding per cluster, its `canonicalLocation` the cluster anchor with no line, so the store's
persistence works unchanged. The section orders clusters by blast radius; the document's severity-first rank is unchanged. A candidate may carry
`evidence` lines, each rendered beneath it as a sub-bullet. A `watch`-route kind is never verified
and never stored: its candidates are listed under `### Watch` by score, counted as suspected, and raise
no finding. At `--depth thorough`, `--history <file>` re-ranks the clusters of a kind the registry marks
`history` by score × (1 + commits), and raises each such candidate with fix commits one severity
level, held at the kind's cap unless the kind lets `fix-commits` through; the raised severity
persists because the store keeps the higher severity. The file is `{ "files": [{ "file", "commits",
"fixCommits" }] }` with non-negative integer counts, the history inspector's fenced table saved
verbatim; `finalize` exits 1 on any other shape. `finalize --run <id>` appends one set of `sweep-count` rows per
sweep, one row per kind (`sweep`, `category`, `verified`, `suspected`, `cleared`, `complete`), to the
pass's run record, once.
Trending compares against the latest counted pass that started strictly earlier on this machine (run
records are per machine), says so when there is none, and says "not comparable" for a kind either pass
did not sweep completely. A sweep kind's stored record may resolve only when every source behind it
ran in full this pass: `coverage.json`'s `fullKinds`, passed to
`maintenance-findings.mjs apply-pass --sweep-coverage`; a kind no source produces (`sourcedKinds`
omits it) keeps the lens kinds' resolution rules.

## Coverage statement

One statement per sweep. Per kind: tool-checked, heuristic-only or not covered; every failed, unavailable, unconsented or
partial source (a capped or size-skipped scan, a solution tsconfig's unchecked projects) and every
degraded git source by name, each keeping its kind out of `fullKinds`, each blame-using scanner
reporting its own sweep's blame budget; for a heuristic scanner that declares the extensions it `reads`,
the tracked source files outside them (§ Duplication); "dependencies not installed" without `node_modules`; "no
<noun> tool for this stack; heuristic scan only" for a stack where none of that sweep's tools
applies and the sweep has a built-in scanner, `<noun>` the sweep's registry noun, and "no <noun>
tool for this stack; not measured" where it has none; each tool's per-sweep notes (a config file not
read statically, a metric a fallback tool cannot measure, files excluded before measurement by
category, lizard's skipped duplicate files); and the registry's `notCovered` list. The
sweep runs in every pass and at every depth (`lean`, `standard`, `thorough`), whatever the
`<concern>`; the statement says when it was partial. A partial row's note says its kinds stay unresolved
until the languages it lists are covered or excluded. A repo that tracks one shell or PowerShell script
therefore sees the constant and env-read kinds stay unresolved: that is by design, so a gap is never read as
a clean pass. It clears by covering the language with a registered tool or by excluding the path.

## Safety

Read-only: output only in scratch, no `--fix`, no formatter in write mode, tsc's build info and
dotnet's home directories pointed at scratch, never `cargo machete --with-metadata`, every tool
spawned from an argv array without a shell. The registry's validation pins the forbidden flags. A mutation
tool never gets `mutmut apply` or Stryker `inPlace`: it writes only into the scratch copy and under `--out`.

## Dead code

knip runs from a scratch config with every plugin off unless executing consent was given; its unused
files and dependencies are then noisy. tsc is the repo's own when installed, else the pin; on a solution-style tsconfig it checks each
referenced project. Other
stacks' tools use the raw adapter: their output reaches verification verbatim. Built-in scanners cover
commented-out code, stale TODOs (older than `staleTodoDays`, which a repo-root `.devcycle-hygiene.json`
`{ "staleTodoDays": <n> }` overrides), unused environment variables, CSS custom properties, classes
and keyframes, Angular inputs and outputs, and static assets.

## Duplication

The duplication sweep records where one fact has more than one owner. Its kinds, titles and severity
caps are the registry's; its method is:

- **Constant scanner** — `duplicate-constant` (one named value declared in two or more files; anchor
  `constant <name>=<value>`), `restated-literal` (a distinctive literal repeated in a file other than its
  exported owner; anchor the owner's `<file>#<name>`) and `missing-owner` (one value declared under
  different names sharing a name token, no shared owner; anchor `value <value>`). Two floors skip trivial
  values. `duplicate-constant` and `missing-owner` skip an integer with |n| ≤ 10, `0.5`, `true`, `false`,
  `null` and a string under 4 characters after trimming. `restated-literal` has a higher floor, because a
  bare small value appears everywhere by chance: it also skips an integer with |n| < 100, a string under 8
  characters and a plain lowercase word. A CSS custom property whose whole value is a number with a
  length unit (`px`, `rem`, `em`, `%`, `vh`, `vw`, `ms`, `s`) is a declaration with the normalized value
  `<number><unit>`, and a JS, TS or HTML string whose whole content is that value restates it; a length
  number of 10 or less is trivial. A value normalizes as: numbers `String(Number(text without "_"))`,
  strings their unquoted content, hex colours lower-cased. `missing-owner` name tokens split on `_`, `-` and camelCase
  humps, lower-cased, 3+ letters. A comment on the declaration's line or one of the three lines above
  matching `deliberate(ly)` / `intentional(ly)` followed within 40 characters by `copy` / `copied` /
  `duplicate(d)` / `duplication`, or `keep in sync`, any case, clears that instance; once fewer than
  two uncleared instances remain the whole group is cleared, reason `documented deliberate copy`.
- **Env-read scanner** — `scattered-env-read`: one environment variable read directly in three or more
  distinct files (anchor `env <NAME>`).
- **Same-body scanner** — `duplicate-logic`: function bodies equal after comments and whitespace are
  dropped and identifiers are renamed by first appearance (keywords and property names kept); bodies
  under 40 normalized characters are skipped and two or more distinct names are required (anchor
  `body <sorted names joined by ",">`).
- **jscpd** — `duplicate-logic` from clone pairs the pinned tool reports, unioned into families (anchor
  `clone <hash>`). Its exclusions are the `--ignore` list of its registry entry, and the coverage
  statement names them.
- **Signature index** — the judgment's material for `semantic-duplicate`: hotspot files only, at most
  200 functions and the first 65536 characters per file, `truncated` marking a cut. The model compares
  signatures and bodies across files; a semantic duplicate's anchor is given under § Judgment.

Each of these scanners skips the paths of the `--ignore` list of the jscpd invocation (its registry field
`excludePathsOf` names the tool whose list it shares, matched with `path.matchesGlob`), for declarations,
sites and reads alike. The list drops tests, docs and test-named files, so they are out of scope for
duplication detection, for jscpd and the heuristic scanners both; the statement names the globs with a
count of the tracked files that matched, and those files count as excluded, never as unread.

Each scanner also declares the extensions it `reads`; `duplicate-constants` declares as `reads` only the
extensions it parses declarations from. `.vue`, `.svelte` and `.html` are scanned for restated literals but their
script-block declarations are not, so such a file reads as unread for the declaration kinds. `SOURCE_EXTENSIONS` in `scripts/hygiene-scanners.mjs`
is the one set of code extensions; a scanner that leaves tracked files of those extensions outside its
`reads` is partial, so its kinds stay out of `fullKinds` and nothing stored on them resolves. Its note
names the unread extensions with their counts and the first three files. When a tool ran for a scanner's kinds,
the unread languages are a note on the scanner's row and the kind still counts complete, because the tool
answers for it (jscpd answers for `duplicate-logic`); with no stack detected the statement still names this
gap.

Coverage per kind in the statement: tool-checked (`duplicate-logic`, by jscpd), heuristic-only (the
scanners' kinds, and `duplicate-logic` where jscpd did not run), judgment (`semantic-duplicate`, over
the hotspot files and the files of open records), and not covered (the registry's `notCovered`).

## Complexity

lizard is the primary tool for every code stack it covers (JS/TS, Python, Go, Rust, .NET), run from
its pinned version; radon is the Python fallback (`fallbackFor` lizard), superseded while lizard
ran and used only when it did not. radon measures cyclomatic complexity alone, and its coverage
note says the other metrics were not measured. A stack with neither tool reads `not measured`.

Per function the rows carry cyclomatic complexity (`ccn`), cognitive complexity, nesting depth,
parameter count and `nloc`; per file, its line count. A file with any function over a threshold, or
over its line threshold, is one candidate. Its score is the sum of the over-threshold functions'
cognitive complexity (else `ccn`, else 1) plus the lines above the file
threshold, and its evidence lines name each function with the metrics over and their sources, then
the file's churn. Candidates rank by complexity × churn: score × (1 + commits in the churn window), which is
the cluster's blast radius.

Hot versus watch is decided at `run`: a file with at least `config.hotCommits` commits in the churn
window is a `complexity-hotspot`, routed to verification; any other is a `complexity-watch`, complex
but stable, routed to `watch`. A repo-root `.devcycle-hygiene.json` overrides `hotCommits` as it does
`staleTodoDays`. The one churn window (`CHURN_WINDOW` in `scripts/hygiene-sweep.mjs`) is the last
500 commits within the last 6 months; the history inspector's table uses the same window.

Thresholds come from the repo's own root linter config, read statically: ESLint rules, ruff, flake8
and pylint settings, golangci-lint's gocyclo, gocognit, nestif and funlen. Where a repo sets none,
the registry's per-stack defaults apply, each carrying the linter rule and URL it comes from. A
config in a subdirectory, and a setting that is off or not statically readable, keep the default and
say so in the coverage notes. Files `scripts/generated-paths.mjs` classifies as lockfile, generated,
vendored or test-fixture are excluded before scoring and counted by category in the coverage notes.
lizard skips a byte-identical copy of a file it read, and a file over the 1 MiB read cap gets only its
header read and no length; the coverage notes state both.

Verification reads the file: `verified` if the complexity is real, else a `cohesive` clear.

## Test hygiene

The test-hygiene sweep finds tests that no longer earn their place. Its scanner is
`scripts/hygiene-scanners-tests.mjs`; the per-framework vocabulary (openers, skip forms, assertion
and mock-interaction patterns) lives only in `scripts/hygiene-test-units.mjs`. It reads test files
(by `scripts/generated-paths.mjs`'s test classification), skips fixture paths, and cuts each into
tests. A test's subjects are the imported or same-package symbols defined in non-test files, and the
scripts the test file spawns. Its kinds:

- `obsolete-test` — every subject is a `dead-code` or `test-only-code` candidate of this pass and no
  tracked non-test source file references it outside its own declaration: a subject production code
  still calls is live, however rarely it runs, and its test is never obsolete; so is a spawned script
  that another file names, when that file is not a test or a document (a CI or task-runner config, a
  Dockerfile, a script), and so is a default export another module imports. The test and that cluster link to each
  other in both sections and clear together. The kind is full only when `dead-code` is and at least
  one source that finds symbol-level dead code (a registry `symbolLevel` tool) applied and every such
  source ran in full; the file-level static-assets scanner does not count, and an
  `--extra-candidates` source never makes the kind full on its own. `symbolLevel` means the tool can
  name an exported or module-level symbol with no non-test use, so it must report `test-only-code`
  (the registry validator enforces it); only knip does, not a locals-only tool (`tsc`, eslint,
  `dotnet-build`) or one that counts a test's use as a use. That choice narrows the design's "any
  dead-code source" rule on purpose, and it costs that Python, Go, Rust, .NET and Java repos never
  reach a full obsolete-test.
- `legacy-test` — a subject is deprecated and no non-test file references it. The marker must belong
  to the subject's own declaration: a comment, decorator or attribute run directly above it (it stops at
  the first blank or code line), or, in Python, a `DeprecationWarning` inside the function's own body (a class's: its own body and constructor only).
- A test that reaches a source module as a namespace import, a whole-module `require` or a dynamic
  `import()` has no resolved subjects, so it is never obsolete, legacy or compared for redundancy.
- `redundant-test` — its assertions are a subset of another test's over the same subjects.
- `hollow-test` — no assertion, only mock-interaction or tautological assertions, or only restated
  constants of its subject. A hollow test stays
  verified only when every callee it reaches resolves to a readable body that does not assert; any
  other callee makes it noisy, noted "assertion helper not recognized", whichever of those reasons
  applies. These callees are noisy: an import, alias, by-reference use, bracket or optional-call
  member, wildcard import, inline qualified path or method that reaches a test-side module; a package
  or alias no tracked file backs; and a source body that asserts or calls into one that may. The sweep
  follows re-exports, the imports a source function's body uses, and the same-file functions it
  names, with a visited set. A name that nothing in the file imports, declares or names by path is a
  language or framework built-in and is not followed. Declared exceptions, which leave the candidate
  verified unless the helper is named like an assertion: C# helper classes, Go helpers of other
  packages, Python helpers from an installed package or reached by `import *` or an unaliased dotted
  `import pkg.mod`, and a JavaScript namespace import passed on by `export { ns }`. Identical
  operands that call something are a determinism check, not a tautology.
- `disabled-test` — one per skip or todo marker, with its age and reason. A conditional skip is noisy;
  an expected-failure marker is not a disabled test, and a node:test `.only` is not flagged.
- `mutation-blind-test` — a test that covers a mutant and sees every one survive, from `mutate`:
  StrykerJS per test for Jest, Vitest and Mocha, mutmut per function for pytest. node:test, Go,
  Rust, .NET and Java are not covered, as the registry's `notCovered` lists.
