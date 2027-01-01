# Evidence — classes, the file-backed contract, report and verdict shapes

<!-- evidence-contract-version: 4 -->

The single owner of how devcycle proves a task did what it claims, and of what a verification command may leave behind. A playbook, command,
or agent that needs any of this names this file and does not restate it.

## The three evidence classes

Every task carries an `**Evidence:**` line naming the proof its implementation must
produce, in exactly one of these forms:

- `**Evidence:** red-green` — the task adds or changes behavior: verbatim failing (red) test
  output before the code, verbatim passing (green) output after. The default; use it whenever a
  failing test can express the task's outcome. The red failure must be an **assertion/behavior**
  failure that discriminates the missing behavior — a test that fails only because a symbol does
  not exist yet (an import/collection error) and would then pass vacuously once the symbol
  exists does not satisfy red-green. When the symbol must exist first, write a minimal stub so
  the red is a genuine assertion failure against a naive implementation. A check
  proves as little when only its neighbours turn the test red, when it also holds while the feature does
  nothing, or when the fixture never reaches its branch.
- `**Evidence:** green-green (behavior-preserving)` — refactors and other
  behavior-preserving changes, where no honest red state exists: the same suite command
  run green before the change and green after, both captured verbatim.
- ``**Evidence:** convention (`<command>`)`` — non-code tasks (docs, config) and
  repos with no test suite: the repo's documented verification command as exactly one code span,
  its before/after output captured the same way — both run the identical, untruncated command,
  even if both exit 0 (a reused before aside). Its `cmd:` may also be the plan's `**Verification gate:**`.

The class is planning's call, not the implementer's: derive it from what the task actually
changes, and never declare `red-green` where no failing test can exist — that forces the
implementer to fake a red or the reviewer to reject correct work.

## Authored claims

Every authored artifact — a plan, a dispatch brief, an implementer report, a review finding, a
diagnosis writeup — states a load-bearing claim about repo or source state (disk state,
library/vendor behavior, a count, whether something was "already done", CI behavior, a root
cause) in exactly one of two forms:

- **verified** — the claim carries the command or grep that proves it and the output it
  produced. "I verified X" without a captured command backing it is not a verified claim.
- **assumption** — the claim is explicitly labeled a belief or assumption, not fact.

It is never stated as bare fact. `findings.md`'s
`Confidence: verified | suspected` field is this contract's instance on the review surface; a
finding is the same discipline said in that file's own shape.

`node "${CLAUDE_PLUGIN_ROOT}/scripts/authored-claims-check.mjs" <file>` mechanizes part of this rule:
it refuses a `path.ext:line` reference, and prints a `note —` for a count, that carries no
`(verified: <cmd>)` or `(assumption)` marker on its own or an adjacent line. A note goes to whoever judges the
claim. It skips the lines under a report's `- Tail (…):` field, which are captured
output, not prose. Superlative and uniqueness claims are the reviewer's judgment, not linted.

A fenced block a plan pins carries no run marker: execution proves pinned test code red, then
green. `(verified: <cmd>)` and `(assumption)` are the authored-claim markers; the `(unrun: <reason>)`
form is retired.

## Preloading a class into a brief

The content a dispatching stage splices into a task's brief, per class: `red-green`, an excerpt
carrying exactly three things and nothing beyond them — write the failing test first, run it and
capture the red output before writing implementation code, then write only enough code to pass and
capture the green output; `green-green` and `convention`, no TDD splice but the exact suite or
convention command their before/after evidence must run. Plus any convention-skill content the task
needs — never an instruction for the subagent to fetch a skill itself, which it can silently skip
where injected content cannot.

## File-backed evidence

- Paths: `.devcycle/evidence/<task-id>-before.txt`, `.devcycle/evidence/<task-id>-after.txt`.
  `<task-id>` is the plan's task number on the full pipeline, `fast` on the fast path.
- Every `-before.txt`/`-after.txt`/`-red.txt` capture is written by
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/capture-evidence.mjs" --task <task-id> --phase before|after|red [--cmd "<command>"]`,
  never by a hand-written redirect. It runs the command through `sh -c`, writes
  `# devcycle-cmd: <the string it ran>`, the combined output, `# devcycle-duration-ms: <n>` (wall time) and `# exit <n>`; a run killed by a signal or unable to start ends with `# devcycle-capture-error: <message>`, and `--await` reports it (such a before rerun stays `.partial` if this task's dispatches finished one) and prints the
  report lines to copy; `cmd:` is its printed string, byte for byte. Without `--cmd` it runs the
  task's gate command: a convention task's parenthetical, any other task's plan-header
  `**Verification gate:**`. `--cmd` is required for `red` and for a task no plan names (`fast`). **Before and after**, a reused `convention` before aside:
  the two headers are identical, or — `red-green`/`green-green` only — the before is the task's gate
  and the after is the report's `cmd:`, carrying the scope a `- Narrowing:` line declares (a sibling's
  uncommitted red forced a narrower after). `evidence-completeness-check.mjs <report> --task <task-id>`
  rejects any other pair, naming the half that failed, an after header that differs from `cmd:`, and a
  `cmd:` that differs from the gate with no `- Narrowing:` line. Run a capture in the foreground under the Bash tool's
  maximum timeout; a longer one in the background (§ Background processes), then wait with `capture-evidence.mjs --await`,
  rerun while still running. Never end your turn on a running capture, nor poll its file.
- A `green-green` or `convention` before only shows its command green on the base, so
  `--phase before` may run nothing and print an existing proof as the `- Before:` line: of the green
  `base-gate.txt` and `<task-id>-gate.txt` captures, the one nearest `HEAD`, only if it ran the
  plan's whole gate and no later commit touches the task's files (`convention`: that gate must also
  be an `&&` list holding the command). The capture helper decides; `convention` headers then need not match.
- A brief whose task resolves a test command (a `**Test command:**` pin, `references/plan-task-format.md`, or a step naming its test file) carries a `**Capture command:**` line: both captures run that command,
  with the `- Narrowing:` line the brief supplies (a pair the rule above covers).
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/evidence-completeness-check.mjs" <report>` also mechanizes the narrow-selector guard — a `cmd:` naming one test file or
  carrying a test-name filter flag; where no gate resolves (a branch fix, the fast path), one test file is only noted. The concurrent-wave case, a whole-suite red from a sibling's
  uncommitted edit, can reach an implementer's capture but not the coordinator's gate, which
  proves each commit in a scratch worktree. The check also opens every file a `- Before:`, `- Red:` or
  `- After:` line names, and refuses one that is missing, holds no finished run, or records another exit
  than the line's `(exit <n>)`. It refuses a `red-green`/`green-green` report whose `- After:` file shows that no test ran
  (§ Whether a test ran). The normal `red-green` case is a task whose own new tests fail that
  whole gate, so `-before.txt` exits non-zero honestly. When a task's red is instead a subset
  inside an otherwise-green suite, the whole-gate `-before.txt` legitimately exits 0; capture the
  honest subset red as `.devcycle/evidence/<task-id>-red.txt` before any implementation code is
  written. Its `- Red:` line proves the red, beside a `- Before:` line or alone; where it ran another command than
  `cmd:`, a note leaves it to the reviewer whether that is this task's failing test.
- A narrowing is declared as `- Narrowing: <selector/scope> — <reason>`. A valid declaration
  clears `evidence-completeness-check.mjs`'s narrow-selector guard (its reason is echoed on
  stdout); the reviewer then judges whether the reason is legitimate (§ Reviewer verdicts). A
  declaration with no `— <reason>` (the em-dash before the reason) is a hard error —
  `malformed narrowing declaration (needs "<selector/scope> — <reason>")`. Silently narrowing
  without the declaration is a defect.
- A repo may own a required-checks manifest at `tests/fixtures/required-gate-checks.json`: a JSON
  array of substrings that every whole-gate `cmd:` must contain, enforced by
  `evidence-completeness-check.mjs` (overridable via `--required-checks <path>`) and, on a plan's
  pinned gates, by `plan-check.mjs`. Absent, it is a no-op, keeping the plugin repo-agnostic.
- Its gate rules sit beside it at `tests/fixtures/gate-rules.json`: the files a task that touches or creates matching paths must also list, enforced on the plan by `plan-check.mjs`'s `gateRules` leg. Absent, the leg passes with a note; malformed, it is a finding.
- **Scope every capture to the task's own `**Files:**` list**, as a pathspec — `git diff -- <the
  task's files>`, never a bare `git diff`. Concurrent implementers share one checkout, and wave
  formation guarantees no two of them touch the same file, so a file-scoped capture sees exactly
  this task's work.
- **`git stash` is forbidden.** It reverts siblings' uncommitted work across the shared checkout.
  With the capture scoped above nothing needs it; using it is a defect, not
  a judgment call.

The report itself is a file on the same principle: the implementer writes it to
`.devcycle/reports/<task-id>.md` in the shape below, and the dispatch returns only the short
envelope `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/delegation.md return-envelopes`
prints. A report pasted into the dispatch's reply instead of written to that path is the same
defect as an inlined evidence tail.

- Implementer report shape:

```markdown
## Task report
- Files changed: <list>
- Evidence: <red-green | green-green | convention> | cmd: <the cmd: capture-evidence.mjs printed>
- Before: <path> (exit <n>)
- Red: <path> (exit <n>), or omit
- After: <path> (exit <n>)
- Tail (after, last <N> lines):
  <N lines>
- Deviations: <list, or none>
- Narrowing: <selector/scope> — <reason>, or omit
- Claims: every prose claim about source state carries its backing command, or is labeled an assumption (per § Authored claims); none stated as bare fact
- On-device items: <list, or none>
```

## How wide to test

An implementer or a reviewer runs no whole suite and no whole gate of its own. The limit is on width only:
the task's own command, a validator, a lint or a probe script may still run. Of the tests, it runs the
task's own test command, or test files it names because the change reaches them: the task's tests and
those of its files' direct importers. The coordinator proves the whole gate, at each task's commit and once
per review-fix round. The one exception is an evidence capture whose command is the gate, because the
brief gives no narrower one. What only the whole suite could show is reported with its command, not run.

## Whether a test ran

A command can exit 0 without running a test, so `scripts/test-evidence.mjs` reads the `- After:` capture
of every `red-green` and `green-green` report, by the shape of a test count and not by a list of runners:

- **ran**: a count of passed, failed or run tests above zero, with skipped, pending and omitted ones
  taken off a run count, as are those ctest and Swift Testing name as skipped; go's result line per
  package; or Karma's `TOTAL:` line with a count above zero, or its last `Executed <n> of <m>` line once
  complete or failed. Accepted. One test that ran outweighs a "no tests" line of another package.
- **none**: no such sign, and a passed or run count of zero, a "no tests" message or no output at all.
  Refused. A failure count of zero alone says nothing.
- **unrecognised**: anything else, such as Gradle, which prints no count, or a runner's output in another
  language. Accepted at intake; the reviewer's brief then asks for proof. Its accept carries
  `Tests ran: <file> — <one line of that file>`, a line that shows a test ran, copied from the after
  capture, from a before or red capture of the same command, or from a result file the runner wrote and
  git ignores, judged where the file really is. The script looks the line up, and an accept without a
  valid one is no verdict: the reviewer runs again. An after capture that cannot be read is never proven.
  Whether the line proves a run is the reviewer's judgment.

An in-session run (`walk=session`) has no such report and no reviewer. `task-commit.mjs` reads a
`red-green` or `green-green` task's own proof (an untracked output's `after` capture), and
`scripts/exit-check.mjs` the run of each package such a task touches: **none** is refused, and
**unrecognised** is accepted. A package that ran none on the base too can be closed over, on the user's
answer, like a red the base shares.

On the fast path `review` prints the request as `test-proof:`. Under `--lens-review`, whose lenses write no
verdict, such a run also takes the one task reviewer.

Some runs without a test still read as **ran**: `node --test` counts a file that holds no test as one
passed test, go prints `ok` for a package whose tests were all skipped, and `excluded` is not taken off a
run count, which an ExUnit older than 1.20 may need (not checked; 1.20 leaves excluded tests out of it).
`swift test --parallel` prints no XCTest count and words a skipped test's progress line like a passed one's, so
such a run is **unrecognised** even when every XCTest test was skipped.

## Reviewer verdicts

The reviewer reads the named evidence files directly, not the report's tail;
a reused before by its header and closing lines, never whole. Reject when:

- a named evidence file is missing or empty;
- an exit status contradicts the declared class with no explanation for it — a `red-green`
  "before" that exited 0 without an accompanying `<task-id>-red.txt` subset-red file, or a
  `green-green` "before" that did not exit 0;
- a `red-green` before/red whose failure is a bare missing-symbol, import, or collection error
  rather than a discriminating assertion failure — the test never proved the behavior was absent;
- a pinned test stays green under the change its `Red if` line names (without one, the change its name
  implies): trace it to the assertion or make it in a scratch copy. A missing line alone never rejects;
- the class mismatches the diff;
- the brief wants proof that a test ran (§ Whether a test ran) and nothing the run left shows one;
- a brief or report whose verification starts background work and does not bound it per § Background processes;
- a red test is explained as **pre-existing / flaky / unrelated / environmental** without a logged
  reproduction. Such an explanation is an unverified authored claim (§ Authored claims); accept it
  only when the verdict cites an evidence artifact
  (`.devcycle/evidence/<task-id>-flaky.txt`) carrying the failing test
  run against **clean HEAD** and against **the change** at the **same iteration count** with their
  actual pass/fail counts (the "clean 20/20; change 6/20" shape), and the #167 foreign-change check,
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/foreign-change-check.mjs" <task files>`, ruled out
  concurrent-sibling pollution. The clean HEAD run is
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/clean-copy.mjs" --cmd "<command>"`, whose copy holds a repository, so a
  test that calls git runs there too.
  `evidence-completeness-check.mjs` notes a line that may explain a failure away, and refuses only a
  cited `<task-id>-flaky.txt` that is missing or empty.
- a `- Narrowing:` declaration's reason does not hold up: accept the task's own test command from its brief's `**Capture command:**` line, or a legitimate
  concurrent-wave narrowing, reject a reason that is
  lazy partial coverage dressed up as narrowing.
- the report fails `node "${CLAUDE_PLUGIN_ROOT}/scripts/authored-claims-check.mjs" <report>`
  or states a false load-bearing claim.

These conditions are the evidence faults. `needs-changes` takes one of them or a blocking finding
(`references/findings.md` § Severity); any other finding goes under an `accept`, for the caller to
carry on. A check's `note —` line is no fault by itself.

A reviewer returns its verdict in this shape. A `needs-changes` verdict carries a mandatory
`Culprit: <slug>` line directly under `Verdict:` — a `references/culprits.json` slug or
`novel:<kebab-slug>`, the two shapes `scripts/run-record.mjs`'s `validateCulprit` admits — and an
`accept` verdict carries none. Either line may carry a heading or list marker, and `approve`,
`approved` and `accepted` read as `accept`; a `Verdict` heading may carry its word alone on the
next line.

```markdown
Verdict: accept | needs-changes
Culprit: <slug>
Tests ran: <file> — <one line of that file>   (an accept whose brief wants it)

1. [severity] <finding, symptom first>
2. [severity] <finding, symptom first>
...
```

## Background processes

Prefer no background helper; when one must outlive the call, use the Bash tool's
`run_in_background` with `timeout: 7200000`: an unattended session otherwise stops it after ten minutes
(`bash-background-time-limit`, `references/platform-sources.md`). Anything started with `&` is gone when
the command returns, on exit or error, in this form, one command per helper:

`set --; work & set -- "$@" $!; trap 'kill "$@" 2>/dev/null' EXIT`

`kill` reaches the helper alone: the running child of a `( a; b )` group or loop lives on. These fail:

- `$(jobs -p)`: empty under zsh.
- `kill $pids` on a string: zsh does not word-split it.
- An array: a syntax error under dash, which may run a capture's `sh -c`.
- `kill 0`: signals the whole process group, callers included.
- A `kill` on the last line: any earlier exit skips it.
- `timeout`: not on a stock macOS PATH.

## Commit proofs

- A `<task-id>-gate.txt` ends `# devcycle-proof: sha=<sha> tree=<tree> parent=<parent>`, then one
  `# devcycle-proof-limit: <note>` per known limit: an editable install in a linked `.venv`/`venv`
  or a linked `vendor` (a Composer path repository) reads the shared checkout, and submodules are
  never populated in the proof worktree. Every linked `node_modules` adds `<rel> dependency links
  resolve outside the worktree`. A `node_modules/.bin` link with an absolute target into the
  shared checkout reads it too, with no note. `<task-id>-early-gate.txt` holds a gate run started
  during review; `# devcycle-proof-early: sha=<sha>` in a gate capture names the commit it ran on.
- A plan header line `**Proof paths:** <entry>; <entry>`, each entry `link <glob>` or `copy <glob>`
  over the shared tree's git-ignored paths (`src/execute/task-files.mjs` `proofPaths` parses it,
  `src/execute/commit-proof.mjs` applies it), links or copies those paths into the proof worktree, each
  with its limit line. A `copy` of a dependency directory wins over its default link; a glob matching
  nothing is a limit, never an error. The capture then carries `# devcycle-proof-paths: <entries>`.
  On win32 a directory link is a junction and a file link a copy. `copy node_modules` is the opt-in
  for a test tool that checks real paths (#554).

## Why the evidence lives in files

The coordinator's green gate re-runs the command itself and reads the exit status, so an
inlined copy repeated ground truth at the cost of a whole suite's output per
task per round.
