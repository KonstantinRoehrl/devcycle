# Plan task format

How one task of a plan is written, by whoever drafts it: `playbooks/planning-waves.md` inline, or a
drafter on the delegated path (`references/delegated-planning.md`).

## The task block

**Task template — each task carries, in this order:** an H3 `Task N: <Component Name>`; `**Files:**`
(Create / Modify, with `path.py:123-145` line ranges where they help / Test; a `{a,b}` brace list
declares one path per alternative, and outside the comma list right after a `Create:`/`Modify:`/`Test:`
label an extensionless path counts only as a code span; the old path of a moved file is a `Delete:` bullet); `**Interfaces:**` (Consumes
— what this task uses from earlier tasks, exact signatures; Produces — what later tasks rely on, exact
function names and parameter and return types); the declaration lines below, an optional `**Test command:**` line (below), an optional
`**Detail:**` line (No placeholders), plus a
`**Quality constraints:**` line — the ids (`QC1, QC3`) of the plan header's `## Quality Constraints`
section whose subject the task's own `**Files:**` touch, or `none` when no id's subject is touched — and
a `**Lessons:**` line right after it, emitted empty by
planning and filled with the task's matched lessons by `task-dispatch.mjs` at dispatch; then
`- [ ]` steps carrying the exact command and the expected output inline, and the code the task's detail level pins (No placeholders).

**Derive each Files block.** Before writing a task's `**Files:**`, run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/blast-radius-check.mjs" --scan <changed-file…> [--symbol <name>…]`
on the files it modifies. It walks every text code file and matches each declared symbol and the
basename, with or without its extension; `--symbol` adds a name it misses. Every consumer, subclass
and test it lists, and each paired test it lists under a referencer, goes into the block, or gets a `Blast-radius override` line with a reason. One naming only the changed file never clears a removed export, edited text, a SQL function or a moved file; a removed export clears only by an override naming it, `- Blast-radius override: <changed-file>#<symbol> → <referencer> — <reason>`. State each removal or rename as a plain imperative step, ``Delete `x`.`` or ``Rename `x` to `y` in `a.mjs`.``: only that wording fails the gate on an unlisted user, any other wording with a removal verb is a note. Advisory: the plan gate still checks the block, and its `gateRules` leg adds the files `tests/fixtures/gate-rules.json` requires.

**No placeholders.** None of these may appear: "TBD", "TODO", "implement later", "fill in details";
"add appropriate error handling" / "add validation" / "handle edge cases"; "write tests for the above"
without the test code; a back-reference such as "similar to Task N" (tasks are read out of order, and
concurrently); a reference to a type, function, or method no task defines. A `red-green` task pins its
full `**Interfaces:**` block (exact signatures and constants), its complete failing test code (every
case) in a fenced block, and its exact gate commands with expected red and green output; its
implementation steps are prose. `**Detail:** code-pinned — <reason>` opts into a full implementation
body, for an algorithm the signature and tests leave open; `interface-pinned — <reason>` is still
accepted. `green-green` and doc-only tasks keep their shape. A Consumes
item drawn from another task reads `- Consumes (Task N): <that task's Produces text, verbatim>`.

**Steps.** Each step is one action,
2–5 minutes of work, ordered as the evidence class requires — for `red-green`: write the failing test /
run it and confirm red / write the minimal code / run it and confirm green, opened by a step that writes a minimal
stub when the task creates the module under test, so the red is an assertion failure and not a missing module; for `green-green`, step 1 is the
baseline run of the `**Test command:**` (the `**Verification gate:**` where there is none), copied whole. Other lint and
test steps take the package-scoped form where one exists. Never a commit step.

**Test file.** A `red-green` task lists its test file under `Test:` in `**Files:**`, or says in `- Test-file override: <reason>` why it lists none (its tests sit inside a listed source file). A limit on which files to touch, wherever a brief states one, never excludes the task's own test file.

**Red if.** Each pinned test of a `red-green` task has one line outside the fence naming the code change that must turn it red, e.g. `- Red if "keeps a half-written line": the reader drops an incomplete last line`. A lone test may omit its name; a test with several independent checks names one change each, separated by `;` (`references/evidence.md` § The three evidence classes).

**Test command.** A `red-green` or `green-green` task carries ``**Test command:** `<cmd>` `` after its `**Evidence:**` line: one code span that runs the task's own tests and those of its files' direct importers, never the plan's `**Verification gate:**`. The implementer captures its before and after with it; the whole gate runs at commit. A one-task plan may omit it.

## The per-task declaration lines

- `**Dependencies:**` — **derived, not decreed**: a task depends on exactly the tasks whose produced
  interfaces or files it consumes, nothing more, unless a real ordering constraint exists that
  consumption doesn't capture (a migration before schema users, a destructive step last), declared
  with its reason like any other dependency; anything not forced into sequence stays parallel. The
  line takes exactly one of `none (completely independent)`, `Task 2 (consumes its X interface)`, or
  `Tasks 1+4 committed`.
- `**Evidence:**` — read the three classes and their exact declaration forms from
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/evidence.md the-three-evidence-classes`; use those forms verbatim.
- `**Estimated lines:**` — the task's changed lines, as `<n>`, or `<n> — <reason>` above the bound
  `playbooks/planning-waves.md` § Plan mechanics sets. Correct the cut's figure once the draft is written; as a
  rough check, a commit typically changes 0.6 to 1.3 times the lines of its task's plan text (assumption).
- `**Untracked output:**` — only on a task whose every file git ignores (a verdict, a note): `` `<path>` ``,
  the one listed file that proves it. Class `convention`; the task finishes without a commit.

## Per-task checks

Run on each task before it joins the plan, fixing findings inline:

1. **Placeholder scan:** search the task for the failures above and fix them.
2. **Factual-claim accuracy:** every load-bearing plan-authored claim — file/section targets,
   locked "must show no changes" regions, verification greps, counts — was checked by running
   the proving command/grep and citing its result, or is marked an assumption; never stated as
   bare fact (`references/evidence.md` § Authored claims). The `authoredClaims` leg fails an
   unguarded `path.ext:line` reference or bare count claim; a `(verified: <cmd>)` or `(assumption)`
   marker on the same or an adjacent line clears it.
3. **Assumed-tooling and pinned-code cross-check:** every tool or pattern a brief assumes exists and is accepted by this repo's toolchain; verify each. Every command a step prescribes must be one `hooks/block-destructive-git.mjs` allows; the `briefCompleteness` leg fails each it denies (text for a file goes in a fence not labelled as shell). For each task, run every side-effect-free command a brief pins, inline or fenced, and compare each pinned block with the quality-constraint ids its task lists.
4. **Red-if trace:** confirm that the change each `Red if` line names reaches its test's assertion.
5. **Per-draft gate:** run `node "${CLAUDE_PLUGIN_ROOT}/scripts/plan-check.mjs" --draft <task file>`. A task joins the plan only once it passes or carries an override line. A path whose producer is a named, undrafted dependency (no `tasks/task-<n>.md` yet) is deferred to the whole-plan gate; any other needs a `Consumes (Task N)` code span or `- Citation override: <path> — <reason>`.
