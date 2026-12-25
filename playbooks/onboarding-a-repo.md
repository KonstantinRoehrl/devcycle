# Onboarding a repo

## Announce

"I'm using the onboarding-a-repo playbook to scaffold tier-2 setup for this repo."

## Idempotency check, first

Before detecting anything, check for an existing scaffold: a root `CLAUDE.md` with a
`## devcycle onboarding` section, or per-package `CLAUDE.md` stubs already naming a detected
stack. If found, **stop and ask** (`AskUserQuestion`) whether to update the scaffold against
freshly detected commands or leave it untouched — never overwrite silently. A `CLAUDE.md`
without that section is not yet onboarded: proceed to detection and append the section rather
than overwriting the file.

## Detection — read, never guessed

Read, in this order, whichever exist:

1. `package.json` `scripts` — the `test`/`build`/`lint` keys.
2. `pyproject.toml` (`[tool.pytest.ini_options]`, `[project.scripts]`) or `setup.cfg`.
3. `Cargo.toml` or `go.mod` — the stack's own `test`/`build` conventions.
4. `Makefile` targets literally named `test`, `build`, or `lint`.
5. Any CI workflow file (`.github/workflows/*.yml`, `.gitlab-ci.yml`, …) — the commands it
   actually invokes. **A CI config that already runs a command beats a manifest script of the
   same name** when the two disagree: CI is what actually gates merges.

**Monorepo.** More than one manifest below root, each in its own directory → scaffold each
package directory its own `CLAUDE.md` stub, in addition to the root file.

**Package manager.** Note the lockfile beside the manifest
(`package-lock.json`/`yarn.lock`/`pnpm-lock.yaml`, `poetry.lock`/`uv.lock`, `Cargo.lock`,
`go.sum`) to name the exact invocation (`npm test` vs `pnpm test`).

## Output

0. **Branch check, before any write** — the Committing rule
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/branch.md committing` prints, which already covers
   this playbook's standalone case.

1. **Root `CLAUDE.md`.** Create one holding only a `## devcycle onboarding` section, or append
   that section to an existing file — never a blind overwrite of content above or below it.
   The section names the detected stack and the exact, copy-pasteable commands, and nothing
   else — no restated devcycle process prose:

   ```markdown
   ## devcycle onboarding

   Stack: <detected, e.g. "Node.js (npm), TypeScript">
   Test: `<exact command>`
   Build: `<exact command>`
   Lint: `<exact command, or "none detected">`
   ```

   Domain risk areas no built-in signal covers (tenant isolation, locked records, synced or offline data) are declared as paths and content patterns in `.claude/devcycle-risk.json`, so the routine tier's scan and branch review see them. A command that prints the repo's instructions for the touched packages is declared in `.claude/devcycle-instructions.json` (`docs/configuration/README.md`).

2. **Per-package `CLAUDE.md` stubs**, one per detected package directory in a monorepo, same
   shape, naming only that package's own commands.

3. **A proposed permission allowlist** for Claude Code's `settings.json` `permissions.allow`
   array — the detected test/build/lint invocations plus `git status`, `git diff`, `git log` —
   **presented in the response for the user to review, never written to `settings.json` until
   the user confirms it.**

4. **The verification command** is the scaffolded `CLAUDE.md`'s own `Test:` line — where the
   green gate and this repo's CI find it. No separate state file.

5. **`.gitignore` doc-tracking setup.** Into the host repo's `.gitignore` (creating it if
   absent) goes `.devcycle/` unconditionally — run scratch no policy tracks. For the rest,
   read `docTrackingPolicy` from the `knobs:` line and find it in the doc-tracking table
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/config.md doc-tracking-what-each-policy-commits`
   prints and read down that table's column for the resolved policy, taking **only rows
   whose cell in it reads `local` or `commit`**: a cell in any other vocabulary states a
   boundary, not a policy, and contributes no line under any policy. Each `local` cell
   contributes its row's path verbatim, never widened to the tree around it — that path is what
   devcycle writes, while the enclosing directory also holds the host's own files and sibling
   artifacts this same table marks `commit`. `commit` cells stay trackable, so the resolved
   policy "just works" with no manual edit. Append only the lines the policy calls for — never
   touch existing entries, and never add a line already covered by one already there; the
   repo's own `.gitignore` always wins over anything devcycle proposes.

6. **Commit the scaffold**, scoped as
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/commit-convention.md scoping-the-commit` prints: the root
   and per-package `CLAUDE.md` files, plus any `.gitignore` lines just added, are the only
   things this run authored. If `git check-ignore` covers a written path, write it and skip
   the commit for that file; the repo's own ignore rules decide.

## Entry point

`/devcycle:onboard`, standalone: no `.devcycle/state.md` touch, no handoff block.

Report per `${CLAUDE_PLUGIN_ROOT}/references/output.md`.
