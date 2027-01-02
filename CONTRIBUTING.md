# Contributing

Most of devcycle is markdown instructions rather than code, so the suite that guards it is
structural: it asserts that the instructions point at files that exist, agree with each
other, and keep the invariants a run depends on. Everything under `tests/` is deterministic
Node — no model call, no API key — and CI runs all of it on every PR.

## The golden-path fixture

`tests/unit/golden-path.test.mjs`, with its data in `tests/fixtures/golden-path/`, walks a
synthetic `.devcycle/` tree through every stage transition and asserts the pipeline's wiring
holds: `commands/continue.md` handles every stage in the stage enum of `commands/cycle.md` (code takes
the stages from `src/core/pure/stages.mjs`, and `scripts/validate.mjs` check 45 holds the command's
enum to it); every
`${CLAUDE_PLUGIN_ROOT}/playbooks/…` path named anywhere in the surface resolves to a file
that ships; the state file and ledger fixtures parse at every stage; each bounded loop
declares a cap; a `committed` ledger event carries the green gate's outcome, or `no commit
(untracked output)` for a task that ran no gate; and no workflow pushes the release branch directly.

**What it does not do:** it does not exercise model behaviour. Nothing in it proves a stage
produces good output, that an interview actually batches its questions, or that a stop gate
is honoured at runtime — only that the text and the artifacts that encode those rules are
present and consistent. The fixture's own header says so; keep that boundary honest rather
than writing a test whose name implies a behavioural claim it cannot make.

Assertions that cut across the surface — commands, skills, playbooks, references, agents, workflows —
belong in this file. That is deliberate: every other suite under `tests/unit/` is scoped to
one script, and a parallel golden-path suite would just split the same subject in two. When
you add a rule to a playbook that a file can be read to confirm, add the assertion here in
the same change; a rule with no mechanism is the thing this fixture exists to prevent.

An assertion here is a structural anchor: a heading exists, an owner is cited, a script or an
exact command is invoked, an enum or a table matches its owner. It never pins a prose sentence
or an emphasis word, so the wording around an anchor can change without failing a test.

Behaviour that genuinely needs a model to judge has authored eval cases under `evals/`
(`evals/README.md`). They run only by hand, because GitHub Actions has no model credential and
a check that can only be run by hand gets skipped and then ignored. `node scripts/ablate.mjs --file <path>`
shows which sections of an instruction file no test guards, and `node scripts/ablate.mjs --promises`
proves each guard `docs/design/README.md` § 19 names goes red without its rule. For any other change
of that class, verify it locally by whatever means fits and say in the PR how you did.

## Deterministic tests for the scripts

The Node code under `scripts/`, `src/` and `workflows/lib/` has ordinary unit tests in
`tests/unit/`, mostly one suite per script or module. A script that starts `claude` is run end to
end with a fake `claude` executable placed first on `PATH`, so it is exercised without a model call.
If you change any `scripts/*.mjs` or `src/` module, extend its suite with the behavior you
changed.
A test that starts a detached process (a verdict step, an early proof) cancels it in its own teardown,
and only appends to a ledger such a process may be writing.

A test file that starts a process imports `tests/unit/helpers.mjs`, which removes the session's id from
the environment: a script that sees it reads that session's live transcript on every call.
`tests/unit/session-id-isolation.test.mjs` checks it.
A test never bounds elapsed time to say that code is fast: it bounds CPU time, with `cpuMs` or
`REPORT_CPU` from those helpers. A wait for an event takes `HANG_MS`, whose only job is to end a hang.

Fixtures recorded from a real tool carry their provenance next to them:
`tests/fixtures/maintain/README.md` names the tool, pin and command behind each recorded sweep
output, and `tests/unit/hygiene-sweep-fixture.test.mjs` fails when a pin moves without a re-recording.

**Enforcement scripts deny on ambiguity.** A script or hook whose job is to block or gate — a
`PreToolUse` hook, a plan or evidence check, an intake's read-only guard — treats every input it
cannot classify as the blocking outcome, never as a pass, and its suite names each ambiguity class
it denies (a reserved-word spelling, a process substitution, a missing argument). A `PostToolUse`
hook is a documented exception: the platform gives it no deny channel, so exit 0 with no output
is its only correct response to input it cannot act on (`docs/platform-notes.md`). A test capture
the evidence check cannot classify is the other: intake passes it with a notice, and the block moves
to the reviewer's accept, which needs quoted proof (`references/evidence.md` § Whether a test ran).

**A routing rule needs the bar.** A rule enters `references/model-policy.json`'s `qualifiedRules` only with an `evaluation` that cites a run of `node scripts/routing-bar.mjs --rule '<the rule as JSON>'` meeting the bar the 2026-12-04 reliability-bar decision froze (`docs/decisions/README.md`), and `node scripts/routing-bar.mjs --shipped` judges the set as shipped. The labelled rows in `tests/fixtures/routing-tasks.csv` are fit-only: they can show a rule fails, never that it passes.

### Give a script a shebang only if it is a CLI

Add `#!/usr/bin/env node` to an `.mjs` file in `scripts/`, or in a `src/` folder other than
`src/core/` (which holds modules only), only when something outside it invokes it as
`node …/<file>.mjs` — from the surface, from CI, or from a contributor doc. A file with no
shebang is a module instead: give it that shape by having another non-test module import it.
`tests/unit/golden-path.test.mjs`'s C3 legs enforce both directions by reading the shebang, so
forgetting one on a new CLI script fails leg 2 first, with the misleading "a module nothing
imports and nothing runs is dead code" — leg 4's "the shebang is what legs 2 and 3 read to tell
a CLI from a module" names the actual fix: add the shebang.

## One owner per concept

A rule lives in exactly one file, and every other file that needs it names that file by path
rather than restating it. For anything cross-cutting that owner is a `references/*.md` file;
`references/quality-criteria.md` § Universal criteria states the criterion reviews measure
against, as "duplicated logic" and § Single source of truth. Adding a pointer next to a
retained copy is worse than either alone — the reader now has to work out which copy is
authoritative — so a change that moves a rule deletes the prose it moved.
`scripts/duplication-check.mjs` is the mechanized floor here, not the whole rule: it catches
near-identical prose, and a second pass over content words catches a fair share of the same
rule restated in different words, but neither pass judges whether the surviving copy is the
right owner.

Operating-system differences have one owner as well: `workflows/lib/platform.js`. Product code outside it never checks `process.platform` and never launches `claude`, `gh`, `sh`, `ps` or `kill` by bare name; it asks the layer, whose functions take the platform as an argument so a test can run the Windows branch on Linux and the reverse. `tests/unit/platform-ownership.test.mjs` enforces this; a new wrapper that takes a tool name goes on its `WRAPPERS` list by hand.

A new shared owner for a fact that code needs in two places goes in `src/core/`. An owner already in `scripts/` moves there only when a core module needs it, so until #607 shared facts have owners in both; import a fact from its owner instead of stating it again. `src/core/pure/` holds the modules that also run without Node, which the hooks module loads; they import only each other. `src/core/` imports only itself, `node:` modules and `workflows/lib/platform.js`. `scripts/validate.mjs` check 45 (`scripts/boundary-rules.mjs`) fails when another file states a fact from its table again or breaks an import rule. The check is syntactic, so a copy written in a form no pattern covers passes and review owns that rest. A change that deletes a fact's last copy adds the fact's row to the table in that file.

## Citations

`references/README.md` § Citation grammar owns which form of a path is a read and which only names an owner, and `scripts/validate.mjs` holds it with
five rules: back-edge, owner-sentence, bare-read, bare-exists and reference-read.
`node scripts/citation-grammar.mjs <files>` prints the worklist, and
`node scripts/context-report.mjs --diff <ref>` lists every citation that lost its prefix since
`<ref>` and every file that left a closure — review it for over-demotion.

`node scripts/read-section.mjs references/<file>.md <slug>` prints the one `##` section a section read loads.

## Writing instructions

Text a model runs on (`commands/`, `playbooks/`, `references/`, `agents/`, `skills/`) follows
eight rules:

1. Write only what the model does not already know.
2. No repository overviews in agent files.
3. No emphatic wording: plain statements, no capitalised emphasis words, no anti-rationalisation tables.
4. Give a reason only where judgment is needed.
5. Give exact commands for fragile steps.
6. Progressive disclosure: a hot-path file points to detail instead of holding it.
7. Deterministic work goes in scripts, and prose never restates a script.
8. No history in runtime text (incident narrative, dates, measurements, ids from uncommitted
   specs): it goes to `docs/decisions/README.md`. One term per role. `$ARGUMENTS` only where
   substitution is meant.

`scripts/validate.mjs` check 42 lints rule 3's words (NEVER, MUST, ALWAYS, ONLY, IMPORTANT,
CRITICAL and the phrase DO NOT, case-sensitive, outside code), "Rationalization | Reality"
tables, and `$ARGUMENTS` outside the commands that substitute it. Dates and history are left to
review.

## Changing a cycle's on-disk format

`references/resume.md` § The format row owns what the `format:` row means. This is when it rises: any change that would make an in-flight cycle read wrongly, meaning a removed or renamed `state.md` row, or a changed ledger event line or `Plan:`/`Run:` header. To bump it:

1. Raise `CURRENT_FORMAT` in `scripts/cycle-format.mjs` and add a `{ from, to, renames, migrate }` step to `MIGRATIONS`. Steps are never retired, and each must be a no-op on files already past it.
2. Update the row in `references/resume.md`'s template, and refresh `tests/fixtures/cycle-format-contract.json`.
3. Freeze the old format as a new `tests/fixtures/cycle-format/format-<n>/` directory, and add its fixture to `tests/unit/cycle-format.test.mjs`. Frozen fixtures are never edited.

Adding a stage, knob or state row needs no bump, only the contract fixture updated in the same change. Removing or renaming a stage needs a step declaring it under `renames`. Removing or renaming a knob needs a `KNOB_RENAMES` entry in `scripts/resolve-knobs.mjs`, or the knob declared under `retiredKnobs` in the fixture.

`node scripts/validate.mjs` check 29 enforces this against the fixture, within limits. It leaves out the plan's Dispatch Map, per-task reports and verdicts, the stop record and `drive-stop.json`: their readers are tolerant or their contents live for one task, and the plan can be tracked in git, so a step rewriting it would dirty the working tree. It also can't stop someone editing the fixture to match a removal: that is a deliberate act a reviewer sees in the diff, so don't use it to silence the check.

### Moving an entry script

When an entry script moves, its old path keeps a stub that forwards to the new owner and keeps the old exit semantics, until #608 removes every stub (`docs/design/README.md` § 20.3). A line in the stub's header comment opens `// Forwarding stub, kept until #608 (docs/design/README.md § 20.3):`, one unit test covers the stub, and it gains no behaviour of its own. `node scripts/xref-check.mjs` is the first: it runs `node scripts/validate.mjs --check 4,40,41`. `node scripts/contract-staleness-check.mjs` is the second: it prints `self-dev-check.mjs`'s evidence-contract comparison.

A script moved whole to a domain folder under `src/` needs no second command line. Its stub sets `process.argv[1]` to the new file and then imports it. An import alone of a script that runs only as the entry (`scripts/is-main.mjs`) runs nothing and exits 0. `tests/unit/moved-script-stubs.test.mjs` holds every such stub to the moved script's output and exit status, and a new one adds its passing call there. A moved module without a command line leaves no stub, and neither does a script only its own code starts; their importers change.

## Before opening a PR

Run the validators and the unit suite locally. CI (`.github/workflows/validate.yml`)
runs the commands marked CI below. The ones marked local never run there, so a reviewer won't
catch them for you — `doctor.mjs` above all:

```
node scripts/validate.mjs             # manifests, command/skill frontmatter, description budget, routing table (incl. description/consequence parity), fences, cross-references (checks 4, 40, 41), tracked docs the ignore rules veto, leftover merge markers, the boundary of `src/core/` (check 45) — CI
node scripts/redaction-check.mjs      # no machine paths, session ids, or deny-listed terms — CI
node scripts/duplication-check.mjs    # duplicated prose across commands/skills/playbooks/agents/references, and within a file — CI
node scripts/temp-dir-check.mjs       # temp dirs created outside makeTempDir, which owns removing them — CI
node scripts/budget-decisions.mjs --lower   # lowers every measured size ceiling to its figure plus 5%, no decision entry needed; `--check-raises --base <ref>` fails a raise with no `budget:` line or past that (CI runs it on PRs) — local
node scripts/repo-instructions.mjs --paths <path,path>   # prints what the command in .claude/devcycle-instructions.json says for those files or directories (here: this section) — local
node src/merge/after-merge.mjs steps --base dev   # the after-merge steps this repo declares, which of them you approved and the text each would hand over; starts nothing — local
node scripts/fast-path.mjs review --class <class>   # the fast path's bookkeeping after its commit: writes and checks .devcycle/reports/fast.md, runs the routine tier's risk scan and prints what the reviewer dispatch needs — local
node scripts/fast-path.mjs close --status <status> --rounds <n>   # the fast path's close-out: checks the review, writes the status file and the stage row, sets stage: finish and prints the handoff block — local
node scripts/fast-path.mjs review --lens-review --class convention   # ends an in-session run (#675), at stage: execution under `walk=session`: proves the plan's gate and each touched package's tests at HEAD (not the packages that only depend on a touched one), then writes the report — local
node scripts/fast-path.mjs close --status resolved --rounds 1 --lens-review   # the in-session run's close-out: refuses unless that review proved HEAD, writes the status file and prints the stage-boundary call to run; over reds the base has too it takes `--status exhausted-with-residue --residue <count> --carried-to branch-review` instead — local
node scripts/stage-boundary.mjs --state <path> --completed <stage> --next <stage>   # a whole stage boundary in one call: the stage row, the state file, the depth, the handoff marks and the block to emit — local
node scripts/stop-cycle.mjs list      # the cycles /devcycle:stop can stop, each with its stage and branch — local
node scripts/stage-log.mjs read --state .devcycle/state.md --stage <stage>   # what a stage logged as finished, which is what a resume skips — local
node scripts/citation-grammar.mjs     # the citation grammar's worklist (back-edge, owner-sentence, bare-read, bare-exists; --references: references nothing reads); exits 1 while any remain — local
node scripts/context-report.mjs       # per command and playbook: refs-only and all-hops closure words; --diff <ref> lists citations that lost their prefix; --diff <ref> --markdown prints per-entry-point byte deltas (CI writes them to every PR run's job summary, even when Validate fails) — local
node scripts/always-on-cost.mjs       # the plugin's always-on token cost from claude plugin details, offline; --diff <ref> compares it with <ref> and warns, never fails, when it grew (CI reports each PR against its base in the job summary) — CI
node scripts/risk-calibration.mjs --repo <label>,<ref>,<path>…   # the built-in risk signals' ask-rate per repo; --write regenerates tests/fixtures/risk-calibration.json, required after any scripts/risk-signals.mjs edit — local
node scripts/pin-staleness.mjs        # hand-bumped pins (hygiene-sweep tool versions, .nvmrc) nobody has checked lately; a release needs it to exit 0 (§ Releasing) — local
node src/plan/plan-bench.mjs estimate   # the planning benchmark's spend estimate for one pass over .devcycle/plan-bench/manifest.json; `run --go-ahead <token>` replays it (paid: only on the user's go-ahead) and `score` re-scores a finished pass — local
node scripts/cycle-bench.mjs estimate --manifest <path> --pass <id> --budget <usd>   # takes the manifest's tickets through whole cycles to profile them: the order, expected dollars and go-ahead token; `run --go-ahead <token>` runs them; `overhead --pairs <n> --pass <id> --budget <usd>` measures what tracing a session costs per tool call (both paid: only on the user's go-ahead) — local
node src/measure/cost-model-fit.mjs --runs <dir>   # each role's startup floor, turns, reads and output, fitted from the agent-cost rows of a runs directory — local
node scripts/perf-baseline.mjs mine   # devcycle's timing baseline (#650): per-stage wall-clock, user wait, agent-active and the three-way overhead split from run records and transcripts; prints its definitions — local
node scripts/perf-baseline.mjs bench   # per-call time of every hook (with and without an active cycle, on a normal and on an acting input), each tool event's parallel critical path, the hooks module, and every boundary script that can run offline, as fresh processes; the scripts it cannot run are listed with the reason; `--only <hook or script>` times one; feed its --json to mine --bench — local
node scripts/perf-baseline.mjs timeline --run <id>   # where one run's elapsed time went (#789): a lane per session, subagent and background command, the critical path through them per stage checked against `mine`, beside each label's minutes when every instant is labelled once by priority, what shortening each class of time would save, and with `--levers <id,…>` several at once; `--sessions <file,…>` reads transcripts with no run record, `--trace <file>` writes a trace for ui.perfetto.dev and `--spans <jsonl-file>` compares the run with a trace export and places its permission waits; `--since <version> [--until <version>]` in place of `--run` gives the figures over the runs of a version range, per run, by size in changed lines, median and p90, with questions asked and gate runs (`--as-of <time>` reads nothing recorded later, `--finished` keeps the runs that reached finish, `--labels <json-file>` names repos; `--trace` and `--spans` take one run); exits 1 when a stage's rows do not add up — local
node scripts/perf-baseline.mjs report --since <version>   # the tables of the critical-path audit over the finished runs of a version range; `--as-of <time>` pins the sample, `--table <name,…>` picks tables, `--passes <dir>` adds or, without `--since`, gives the tables of the profiling runs, and `--captures <json-file>` (`{repo name: [evidence directory]}`) the time the commands in the capture files still on disk ran, up to `--as-of` — local
node scripts/perf-baseline.mjs profile --dir <dir> --script <name>   # a script's sampled self time per function, from the CPU profiles a run with `NODE_OPTIONS=--cpu-prof` wrote — local
node scripts/perf-baseline.mjs overhead --pass <dir>   # what tracing cost per tool call and per request, read again from a recorded `cycle-bench.mjs overhead` pass — local
node scripts/test-times.mjs suite   # where devcycle's own tests spend their time: wall clock, summed test time, how busy the cores were and the slowest files; `ci` in place of `suite` gives each CI job's median wait and run time (needs gh) — local
node src/plan/plan-bench-corpus.mjs    # proposes the benchmark manifest from this repo's archived cycles, as manifest.proposed.json for the user to confirm — local
node src/plan/spec-claims.mjs check --spec <spec-path>   # which of the spec reviewer's confirmed claims in .devcycle/spec-claims.md still hold at HEAD; `write --spec <path> --verified <file>` records them — local
node scripts/ticket-readiness.mjs <ticket-file>   # whether a ticket is ready to build from: its acceptance criteria, the repo paths and symbols it names (and which don't resolve at HEAD), its open markers — local
node --test tests/unit/*.test.mjs     # the whole unit suite, golden path included (stubbed CLIs, keyless) — CI
node scripts/ablate.mjs --promises   # each § 19 promise guard is green, and red once its rule is removed — CI
claude plugin validate . --strict     # the plugin under Claude Code's real loader (CI also validates .claude-plugin/plugin.json) — CI, on the floor and current versions in .github/claude-code/package.json
claude plugin test .                  # the hooks module's TypeScript tests under tests/mod/ — CI, on the floor and current versions in .github/claude-code/package.json
gitleaks git --no-banner --redact     # credentials, over the full history — CI
node src/measure/doctor.mjs               # token/context profile; --depth adapts src/measure/depth-probe.mjs, the context gate's probe — local only
```

Pass the test files as a glob, exactly as above and as CI does: a bare `tests/unit/` directory
argument fails spuriously. A session started with `--plugin-dir` on this checkout gets the hooks
module's type declarations written into `.claude-plugin/types/` at every load; `.gitignore` keeps
them out of commits.

**What CI runs where.** The `changes` job decides whether the Windows tests run, and at which tier.
Every other job runs on Linux, the whole unit suite included; the title, commit-subject and PR-body
checks run on PRs only. Within a job, each independent check reports even after an earlier one
failed, so one red check never hides the others; a cancelled run still stops. The Windows unit tests run in four shards. `CI passed` is the one check to
require on a branch: it needs every other job, reports even after a failure, and lets only the
Windows and PR-only jobs skip.

- Tier `full` runs every test and tier `pr` skips the slow tier; `DEVCYCLE_TEST_TIER` sets the tier,
  and Linux runs every test. CI picks `full` for the weekly run on `dev`, a manual run, a PR into
  `main`, a push to `main` and a head commit titled `chore(release): prepare v…`, and `pr` otherwise.
- A change that would get tier `pr` skips Windows when every changed path is Markdown outside
  `tests/`, counted against the base for a PR. A push to `dev` counts from its newest first-parent
  ancestor whose tree already passed Windows, not from the previous push, whose run this one may have
  cancelled; with no such ancestor Windows runs. A change at either tier skips Windows when a run at
  most 14 days old already passed that tier or a higher one on the identical tree, under the same
  `validate.yml`.
- One Windows shard, locally: `DEVCYCLE_TEST_TIER=pr node --test --test-shard=1/4 tests/unit/*.test.mjs`.
- `scripts/ci-changes.mjs` (CI only) writes the `changes` job's Windows decision and tier.
- `scripts/ci-gate.mjs` (CI only) decides `CI passed` from the other jobs' results.

When a playbook, command, agent or reference edit trips a size budget (lines for the surface; bytes
for each entry point's context closure, where commands, playbooks, agents and skills are the entry
points, and for each reference read by at least eight files — agents count among a reference's
readers), `validate.mjs` reports the measured value. A measured ceiling
sits 5% above its figure, rounded up (`HEADROOM_PERCENT` in `scripts/budget-decisions.mjs`), so
growth inside that headroom needs no fixture edit. Crossing a ceiling is the review trigger: look at
what has grown since the ceiling was last set, then trim it or raise the ceiling to the new figure
plus the headroom, never higher. A trim passes, and `node scripts/budget-decisions.mjs --lower`
brings every ceiling above its figure plus the headroom down to that, with no decision entry. A
raise needs a decision in `docs/decisions/README.md` carrying one machine line per key it raises,
`budget: <fixture-basename> <key> <value>` (for example
`budget: surface-budget.json surfaceTotal 5693`), in a fenced `text` block naming the new figure;
CI's `Ceiling raises carry a decision entry` step runs
`node scripts/budget-decisions.mjs --check-raises --base <ref>` against the PR base and fails a raise
with no such line, or one past the headroom. A key removed from a fixture is closed with
a newer `budget: <fixture-basename> <key> retired` line, since older entries are never rewritten;
a reference's entry is removed only with its file, so check 15 fails one retired while the file
still exists.

`tests/unit/script-output-limits.test.mjs` is the limit on what a script's normal call may print, for
the scripts whose output a session carries longest. A script that needs more room writes the rest to
a file its output names; raising a limit there is a decision.

A command, skill or playbook fewer than five lines under its `commandMax` or `playbookMax` ceiling draws
`validate: notice: <file>: <n> lines, fewer than 5 under the <key> ceiling <max>`. The notice never
fails the build; it warns that a few more lines will. Trim the file before adding to it, or raise the
ceiling with a decisions entry as above.

The two scanners divide the work and neither subsumes the other. gitleaks owns credentials and
tokens: it is rule-maintained, and it reads **history**, so a secret that was committed and
removed one commit later still fails the build. `redaction-check.mjs` owns the privacy classes
that are specific to how devcycle runs and that no generic scanner knows about — absolute
home-directory paths, session ids, and the escaped project-directory form that binds a
transcript path to one person's machine. It reads the current tree only. Verbatim transcript
*excerpts* are detected by neither; that class is held by review, and by keeping
excerpt-carrying artifacts out of the tracked tree in the first place. When a redaction finding
blocks a local run, `node scripts/redaction-check.mjs --auto-redact --dir <path>` (or `--file
<path>`) rewrites the flagged spans in place — it refuses to run without an explicit
`--dir`/`--file`, so it never rewrites the whole tracked tree.

`.gitleaks.toml` extends gitleaks' default rules and waives two fixture values: the synthetic drive
token in `tests/unit/wave-setup-harness.mjs` and the synthetic `apiKey` in
`tests/unit/risk-signals.test.mjs`. A waiver is a value match rather than a commit fingerprint, so it
survives a rebase or squash-merge; add another only for a value that is plainly a fixture.

The commands above use the repo-relative form (`node scripts/<engine>.mjs`), correct for
running by hand against this checkout. An engine invocation written into a command, playbook,
reference or agent instead uses `${CLAUDE_PLUGIN_ROOT}/scripts/<engine>.mjs`, because that text
runs from the installed plugin, not this repo.

`src/measure/doctor.mjs` prices what it measures against `src/core/pure/pricing.mjs`, the data module
that holds per-model dollar rates and context windows with no CLI of its own — update that
file when prices change. A row may carry `cacheRead`, the model's cache-read rate; omit it and
doctor assumes 0.1× the input price. A row may also carry `longPrompt`, the input and output price a whole
request pays once its prompt is longer than `over` tokens; omit it for a model with one price. A model with no row is excluded from every dollar figure; one
not older than its family's newest priced row is shown provisionally at that row's price, but that
estimate does not satisfy the coverage test below (`priceFor` stays strict) — add a real row. What
says the table is complete is `tests/fixtures/observed-model-ids.json`, the model ids real corpora
recorded;
`node src/measure/refresh-observed-models.mjs` refreshes it (`--dir` for a corpus elsewhere,
`--out` for another target) and names any id it found that has no price. Refresh it rather
than editing it by hand: a hand-written copy of the table's own keys is what let
`claude-fable-5-1` ship unpriced.

A second committed file keeps that snapshot honest, and the invariant between the two is what
the suite enforces. `tests/fixtures/observed-corpus/` is a corpus of transcript records in
`~/.claude/projects` layout, and `tests/unit/pricing.test.mjs` requires the snapshot to hold
every model id that corpus yields — so deleting an unpriced id from the snapshot to quiet the
coverage test fails there instead. The refresh is therefore **additive**: it adds what the
corpus it read records and keeps every id the snapshot already held, so running it the
documented way over your own `~/.claude/projects` cannot drop the fixture corpus's ids and
cannot red the tree by itself. It can still red the coverage test by adding a model nobody has
priced — that is the signal, not a collision, and the script names the id as it writes. Dropping
an id is the one deliberate hand edit here, and the corpus guard bounds it to ids that corpus
does not record.

Writing a new script in `scripts/` or a `src/` domain folder? Reuse `findTranscriptFiles` and `owningSession`
(`src/core/claude/transcripts.mjs`), `readRecords` and `inWindow` (`src/measure/doctor-corpus.mjs`) and
`projectSlug` (`workflows/lib/platform.js`) for corpus enumeration,
project-path escaping, and missing/unreadable-directory handling rather than
reimplementing them. A report table's text — a dollar figure, a delta, a direction line — comes
from `src/measure/doctor-format.mjs`, a leaf that imports nothing from the repo.

A new or changed knob starts at `ROSTER` in `scripts/resolve-knobs.mjs`, which owns its values and fallback. Two places
repeat them because their reader needs them there, `plugin.json`'s `userConfig` and the option table in
`docs/configuration/README.md`, and `references/config.md` § The knob roster names the knob's owner. Tests compare
keys, values and defaults, but nothing compares the description text, so a stale description ships silently.

**PR titles must be Conventional Commits** (`type(scope)?!: subject`), and so must every
commit subject on the PR — CI checks both. PRs are
squash-merged and the title becomes the squash subject, which drives the semver bump
(`fix:`→patch, `feat:`→minor, `!`→major), the changelog entry, and the
release tag (`devcycle--vX.Y.Z`). Reserve `feat:` for substantial user-facing
improvements; routine work — engine swaps, doc edits, refactors, small fixes — takes
`refactor:`/`fix:`/`docs:`/`chore:` so the automated bump reflects real impact.
While the version is below 1.0.0, leave the `!` out of every title and commit subject, because it
would release v1.0.0; name the break in the PR body and the changelog instead. A
malformed title fails CI; one that slipped through would ship no release. Evidence for
behavior changes goes in the PR description; the structural checks above are the only
merge gate.

**Closing issues.** Write `Closes #n` (or `Fixes`/`Resolves`) in the PR body for each issue the PR fully
fixes, and `Refs #n` for one it only advances. GitHub acts on a closing keyword only once it reaches
`main`, so a feature PR into `dev` closes nothing on its own; `.github/workflows/release-pr.yml` collects
the keywords from the PRs in the release and writes them into the release PR's body, and the issues close
when that PR is merged. A keyword inside a code span is ignored, so a PR can explain the syntax without using it.
CI enforces the convention: a PR into `dev` fails `PR body names an issue or says there is none` unless its body has a
closing keyword, a `Refs #n`, or a line reading `No issue`.

`.github/claude-code/package.json` declares the two Claude Code versions CI tests against: the floor,
`claudeCodeFloor`, and the current release, an exact `devDependencies` pin. `scripts/claude-code-versions.mjs`
is the only code that reads it, so no workflow names a version. The daily canary proposes each newer
release that passes as a `ci(deps): …` PR into `dev` (below). The floor moves only with a `docs/decisions/README.md`
entry carrying a `claude-code-floor:` line, and `scripts/validate.mjs` check 31 fails when the floor,
one of its restatements (the hooks module's `MIN_CLAUDE_CODE`, the README's requirement line,
`docs/README.md`'s hooks-module row, doctor's `mod-inactive` message) or a workflow disagrees.
The floor rises only when devcycle comes to depend on a Claude Code feature or fix newer than the
floor. `claude plugin validate --strict` runs on both versions and is never relaxed: a release that
adds a `--strict` warning turns its own bump PR red, and that PR changes the plugin to clear the
warning instead of holding the pin back. When the only fix the current version accepts is one the
floor rejects, devcycle now depends on the newer Claude Code, so the floor rises in the same PR, with
its decisions entry.

`.github/workflows/canary.yml` runs `claude plugin validate`, the hooks tests, a check that `claude --help` still lists every flag the unattended driver passes, and a real install against the latest Claude Code once a day. `validate.yml` runs the same flag check on every PR, so the bump PR for a dropped flag fails too. When that release passes while `dev` still tests an older one, it opens a bump PR into `dev` to it, labelled `canary`, so CI follows what users install. On a suspected break it opens a bump PR to that release too, or comments on an open PR that already bumps to it. It replaces its own older bump PR once a newer release passes, unless someone pushed a commit to it.
A bump PR closed without merging, with its branch left in place, is not opened again for that version;
deleting the branch too starts that version afresh. A `claude --version` the canary cannot read as
`MAJOR.MINOR.PATCH` turns its run red and leaves open PRs alone.
It dispatches `validate.yml` on its branch, and the PR body links the canary run as the evidence. It is not a required check. A manual run on a branch never touches a PR, and the schedule runs only from `main`, so a change to it takes effect after the next release.

## What belongs in `docs/`

`marketplace.json` sets the plugin `source` to `./`, so the repository tree *is* the shipped
payload — there is no build step that could filter anything out. Every file committed here is
downloaded by every user who installs the plugin, which makes `docs/` a budget, not a
scratchpad.

Commit a doc only if a future implementer needs it to make a correct change: the decision log,
empirically verified platform behavior and the assumption register that says when to re-test it, the memos explaining why a devcycle stage diverges from
its superpowers upstream, open defects. Keep run reports, benchmarks, dry runs, on-device checklists and
results, plans, and specs out of the repository — they are records of one run on one machine,
they date immediately, and nobody installing the plugin has a use for them. `.devcycle/` is
gitignored and is where those belong. The exceptions are audits a decision cites: each is re-included by name in `.gitignore`,
whose comment says which decision cites it.

Three places hold defect state, each for one kind, and this paragraph owns the split.
`docs/known-issues.md` is the hand-curated store of confirmed defects in devcycle's own engines;
fixing one means deleting its entry in the same commit. `docs/devcycle/maintenance-findings/` holds
what `/devcycle:maintain` passes detect, written only through `scripts/maintenance-findings.mjs`: a
resolved finding's record is deleted outright — here, where that store is tracked, in its own
`git rm` commit — rather than kept with a resolved marker, and a *dismissed* finding is the one
record that stays, since deleting it would let the finding resurface as new on the next pass.
GitHub holds issue state: the store keeps no copy of an issue, and a pass cites a folded issue in
its report only.

## Releasing

Before anything else, `node scripts/platform-sources.mjs staleness` has to exit 0: a Claude Code release
may have changed a fact devcycle relies on.
[`docs/platform-assumptions/sources.md`](docs/platform-assumptions/sources.md) says what each other exit
asks for.

`node scripts/pin-staleness.mjs` has to exit 0 too. On exit 1, compare each pin it names with its latest
release, bump it or keep it, set its `checkedOn` either way, and merge that into `dev` in a PR before
going on. Exit 2 means a pin is unreadable or `.nvmrc` and `.github/node-pin.json` disagree: fix that first.

A release starts with a **prep PR** into `dev`, titled `chore(release): prepare v<V>`, that carries
the CHANGELOG prose and the version bump. On a branch off `origin/dev`, write the prose, run
`node scripts/bump-version.mjs --subject "<release title>"`, and commit `.claude-plugin/plugin.json`,
`CHANGELOG.md` and `docs/configuration/config-changelog.md`. Give the commit the PR's title, because
CI and the release PR workflow both read commit subjects, and write `No issue` in the PR body.

The release title is the bump's whole input: it must be a Conventional Commit, its type sets the bump
(`feat` → minor, `fix`/`perf` → patch, `!` → major — a `BREAKING CHANGE:` trailer is not a trigger,
because the release PR's body is written by a workflow and never reaches versioning), and it becomes
both the `CHANGELOG.md` entry and — because the release PR is squash-merged — `main`'s commit
subject. A title outside the convention is refused rather than treated as a patch, since it would
ship no bump.

Prose written ahead of a release goes directly under `# Changelog` with **no heading of its own**.
`bump-version.mjs` inserts the `## X.Y.Z — <date>` heading immediately after `# Changelog`, above
whatever sits there, so headingless prose becomes the released section's body — and anything under
a hand-written `## Unreleased` lands outside it, where the release notes stop short of it and the
stray heading stays in the file for good. Do not hand-write the version's subject bullet either;
the bump takes that from `--subject`. `docs/decisions/README.md` records why.

Squash-merge the prep PR under that same title once `CI passed` is green. The push to `dev` starts
`.github/workflows/release-pr.yml`, which opens the `main` ← `dev` release PR under the release
title; that push's `Validate` run is the release PR's checks. Its body lists `Closes #n` for every
issue the release's PRs named (see § Closing issues). Only a push headed by a prepare commit starts
the workflow, so a PR merged into `dev` after the prep PR ships in the release without being added to
that body. The PRs are found through the merged pull request GitHub associates with each commit since
the previous prepare line; one that is not merged is ignored, and the subject's trailing `(#n)` is
only the fallback. `node scripts/release-scope.mjs --version <X.Y.Z> --release-pr <n>` (it reads the fetched
`origin/dev`, or `--ref <rev>`, and needs `--version` with `--release-pr`) lists the PRs the release
carries and exits 1 when a PR's closing keyword is missing from the release PR's body, so run it
before merging the release PR.
[`.claude/skills/release/SKILL.md`](.claude/skills/release/SKILL.md) is the maintainer runbook that
walks these steps in order and does the issue and roadmap bookkeeping around them.

Squash-merge the release PR **with its own title** once checks pass. `Release` re-runs the Linux
gates on the pushed commit, reuses the Windows result when that exact tree has already passed (and runs the
Windows tests otherwise), then tags `devcycle--vX.Y.Z` and publishes the GitHub release from that
version's CHANGELOG section. A re-run of `Release` after a failed publish finds the tag and publishes the missing release from it; when the tag and the release both exist, it changes nothing and exits 0.

After every release, `main` has to be merged back into `dev`. On each push to `main` the
`Back-merge` workflow opens a `main` → `dev` PR and turns on auto-merge with a merge commit. GitHub
holds the checks of a workflow-opened PR until a person clicks **Approve workflows to run** on it;
after that one click the PR merges itself once `CI passed` is green. The `Back-merge` run turns
**red** when `main` cannot be merged into `dev` without a conflict, which is the case a human must
resolve, in that PR. A weekly run re-checks in case a push-time run was ever missed.

Both workflows open their PR with the implicit token, which requires **Settings → Actions → General →
Allow GitHub Actions to create and approve pull requests** to be enabled; without it they fail with
that instruction in their log, and re-running once the setting is on opens the missing PR. The
back-merge also needs **Settings → General → Allow auto-merge** and a ruleset on `dev` that
requires `CI passed`: GitHub refuses auto-merge on a branch with no required check, and the run
turns red. That ruleset also requires a pull request, so nothing pushes to `dev` directly.

**Nothing pushes to `main`.** The version bump arrives inside the release PR, so `main` only
ever changes through a checked pull request — which is what lets a ruleset require exactly
that. Never hand-edit the version.

Two consequences of squash-merging worth remembering. A `CHANGELOG.md` fix made on `dev` does
not clean up `main`: the individual commits stay out of the merge base, so those entries are
absent from `main` and need their own PR against it. And no ref-range on `dev` can tell you
what is unreleased — `main..dev` reports long-shipped work as new — which is why the release
notes come from the PR title rather than from a commit range.

### Watching a fix past release: the maintainer-cohort check

`doctor`'s "did it hold" check tells one user whether a promoted lesson held for *their* own runs, but
no local journal sees whether a released fix held fleet-wide. After a release that fixes a culprit,
watch `gh issue list --label culprit:<slug> --label from-doctor` for that culprit-id: if new issues
keep arriving, the fix did not hold across the userbase.

This is a maintainer habit, not a script. Automating it would need issue-tracker credentials no
local run has, and would be one more surface to keep honest for a signal only a human should
weigh.
