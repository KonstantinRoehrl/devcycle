# Quality criteria — catalog, precedence, and seed index

The single owner of what any devcycle review or plan measures against, and where those
standards come from. `playbooks/reviewing-code.md` reads it at discovery and again when it
builds review lenses, and `playbooks/planning-waves.md` when it derives a plan's quality
constraints — neither restates it. Nothing here
chooses criteria: at an audit the user does, at that playbook's criteria interview, and
planning filters by the confirmed scope.

## Precedence

Binding, and cited per finding:

1. **The repo's own documented convention** — `CONTRIBUTING.md`, `ARCHITECTURE.md`,
   `CLAUDE.md` / `AGENTS.md` and other agent instructions, ADRs, style guides, linter/formatter/CI config. A repo that
   has decided something outranks generic advice that disagrees, however fashionable.
   `scripts/review-conventions.mjs` holds the file patterns for these categories.
2. **The vendor's or project's current official documentation** for the stack in question.
3. **Community standards** with broad adoption.
4. **Anything else** — a blog post, a rule of thumb — the weakest source, named as such
   when it is the only one.

Every finding names what it is measured against: a repo convention, or a named external
source. **A finding measured against neither is an unsupported opinion and is not reported.**

## Universal criteria

Apply regardless of stack:

- correctness and logic errors, edge cases, off-by-ones, null/undefined handling;
- **dead or unreachable code** — code with no production caller; code reachable only from its own
  tests counts as dead (measured against: the repo's convention, else the stack's unused-code
  diagnostics, e.g. TypeScript `noUnusedLocals`, ESLint `no-unused-vars`);
- **complexity** — a function or file harder to change than its job needs: a function high on
  cognitive complexity, length, parameter count or nesting depth, a file high on size or number of
  responsibilities, or either carrying needless layers, options or generality (Fowler's
  *Refactoring*: Speculative Generality); a table, data literal or exhaustive enum switch is not
  complexity (measured against: the repo's linter config, else the stack linter's documented
  default, which `references/hygiene-sweeps.json` names);
- **undocumented code** — code that fails the Documentation standard below (measured against: its sources);
- docs-vs-reality drift — documentation that exists and is wrong: a README flag, endpoint,
  or setup step the code no longer honours (undocumented code above is documentation that is missing);
- **duplicated logic** — identical or near-identical functions, a helper re-implemented under
  another name, copy-pasted blocks that have drifted apart; a deliberate exemption (generated
  code, test fixtures, divergent by design) states its reason where it lives (Fowler's
  *Refactoring*: Duplicated Code);
- architecture and separation of concerns — layering violations, leaked responsibilities,
  and boundaries crossed by code that should not know what is on the other side;
- error handling and failure modes — swallowed exceptions, missing retries or timeouts
  where warranted, mismatched error shapes;
- concurrency and race conditions;
- resource leaks;
- performance — algorithmic complexity, avoidable work on hot paths, chatty or repeated
  I/O, unbounded growth; universal, so a stack the anchors below do not enumerate is still
  audited for it;
- security — input validation, the injection classes relevant to the stack, authz/authn
  boundaries, secrets in code or config, unsafe deserialization, vulnerable dependencies;
- data contracts, including migration and versioning safety;
- config and environment handling;
- **testing** — coverage, and tests that exercise needed behaviour, can fail and repeat no other (measured against: the repo's convention, else framework docs);
- accessibility, for any UI in scope;
- observability — logging quality, error traceability, adherence to the observability
  stack already in use;
- dependency health;
- token and context cost, wherever a repo's content is read by an agent — prompts, skills,
  instruction files: restated content, context loaded wholesale for a narrow decision,
  duplication across files that then has to be kept in sync;
- conformance to the project's own stated conventions — Precedence rule 1's documents,
  audited as a subject, not only used as a yardstick.

Audit runs (`/devcycle:review` or the audit stage, any scope) may also select **Abstraction**,
whose method `references/abstraction-and-strengths.md` owns.

## Stack-specific anchors

Derived per detected stack, never assumed. The examples below are illustrative anchors,
**explicitly not an exhaustive list** and not a menu to pick from — a stack absent here still
gets its own criteria, from its own conventions and official documentation:

- **ML / data science** — data leakage between train and evaluation, reproducibility
  (seeds, pinned data versions, deterministic pipelines), silent label/schema drift.
- **iOS / macOS** — main-thread violations, retain cycles, lifecycle correctness.
- **.NET** — DI lifetimes, sync-over-async, EF Core N+1 queries.
- **C / C++** — memory safety, ownership, bounds, undefined behavior.
- **Python** — typing coverage and honesty, packaging and dependency pinning.

## Reuse before rebuild

Library-provided functionality is preferred over a custom implementation absent a documented
reason, and new code reuses the repo's existing reusable components — a file-access component,
an image-upload flow, an existing client wrapper — rather than re-implementing similar logic
beside them. **Failure to reuse is a forbidden pattern: every instance is flagged**, with the
existing component the new code should have used named by path.

## Single source of truth

Files that declare or use constants, config defaults and environment reads, enums, routes,
storage keys, validation rules, error messages, or types and DTOs mirrored across a boundary.
Each such value has one owner, and every other use imports it. **A restated owned value is a
forbidden pattern: every instance is flagged**, naming by path the owner it should use, or "no
owner yet" when the value has no home. Measured against the repo's convention first, then
Fowler's *Refactoring* (Duplicated Code; Replace Magic Literal) and the duplicate-literal and
magic-number lint rules (ESLint `no-magic-numbers`, SonarJS `no-duplicate-string`).

## Documentation standard

Exported surface, module headers and comments in any file in scope. A reader understands the code
by reading it: exported surface with a non-obvious contract has a one-line purpose; a non-obvious
decision states its why where it lives (a magic number's unit and source, a workaround's issue
link, an ordering or invariant); a module states what it owns. Flagged: comments that restate the
code, stale comments, commented-out code, a TODO with no issue, documentation longer than what it
explains. Shorter wins. Measured against the repo's documentation convention, then the stack's doc-comment
convention (PEP 257, Go doc comments, TSDoc, .NET XML docs) and Fowler's *Refactoring* (Comments smell).

## Multi-file feature chains

For any non-trivial feature, map the full chain — entry point → state → API/service layer →
persistence — and verify the interaction across it. A finding about a feature names the whole
chain, not one file in isolation: an isolated read of one file cannot see the defects that
live between files.

## Data contracts

Datatypes are verified across every boundary they cross. Where a frontend and a backend exist,
DTOs are verified against the actual endpoints **and** against the database schema — not merely
against each other, which agrees happily while both disagree with the data. A mismatch anywhere
along that chain is a finding.

## Accessibility

Whenever the scope contains a UI, concretely: semantic markup and roles, keyboard navigation,
focus management, color contrast, screen-reader labeling. "Consider accessibility" is not a
finding.

## Seed best-practice index

A starting point for external sourcing, non-exhaustive by design. **If a link has moved, 404s,
or is visibly stale, find the current authoritative version rather than citing the dead one** —
and cite what you actually read.

- **Web / frontend** — MDN Web Docs; the WAI-ARIA Authoring Practices Guide; WCAG 2.2; the
  framework's own current docs (React, Vue, Angular, Svelte).
- **Backend / API** — the OWASP Top Ten and the OWASP Cheat Sheet Series; the language's
  official style and packaging guides; the framework's own deployment and security docs.
- **Databases** — the engine's own manual for indexing, isolation levels, and migration
  safety.
- **Mobile** — Apple's Human Interface Guidelines and Swift API Design Guidelines; Android's
  app architecture and quality guidelines.
- **ML** — the framework's reproducibility guidance (PyTorch, TensorFlow, scikit-learn) and
  the project's own model-evaluation docs.
- **Infrastructure / CI** — the provider's well-architected guidance; the CI platform's
  security hardening guide.

## When web tools are unavailable

The audit still runs: repo conventions plus this seed index are enough for a real sweep. Record
the limitation in the coverage statement, naming which confirmed criteria were measured against
the seed alone rather than against a source verified live. Never silently degrade — an audit
that could not check current guidance and does not say so reads as one that did.

## Forward use

How this catalog reaches the stages that write code, rather than only the ones that judge code
afterwards.

- **Filter by scope.** `playbooks/planning-waves.md` selects only the
  criteria that apply to the stacks the confirmed scope actually contains and to the areas
  `.devcycle/scope.md` names. The whole catalog is never carried forward.
- **Per-task excerpt.** An implementer brief carries only the constraint lines whose subject
  that task's own `**Files:**` touch — never the catalog, and never another task's lines.
- **Name the source.** Every constraint derived from this file names what it is measured
  against, per Precedence above. A constraint with no named source is an unsupported opinion
  in a plan exactly as it is in a finding.
- **Severity is never lowered for scale.** Every instance is a finding; impact decides the order,
  never whether one is reported.
- **The cost rule.** This catalog is long, and "token and context cost" is one of its own
  universal criteria. Splicing it wholesale into a brief, a plan, or a skill load is the
  anti-pattern it names.
