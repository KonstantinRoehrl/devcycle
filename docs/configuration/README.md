# Configuration

Set options with `/plugin configure devcycle@devcycle` (or
`claude plugin install devcycle@devcycle --config KEY=VALUE`). In `/plugin configure`,
`gitPolicy`, `docTrackingPolicy` and `onDeviceGate` are pick-lists with their default
preselected. Everything has a working default; configure nothing and the pipeline still runs.
The first time `/devcycle:cycle` runs with none of those three configured, it asks for all of
them in one batch and stores every answer, so it does not ask again.

The knob history — every `userConfig` addition, rename, and deprecation and the version each
landed in — is [`config-changelog.md`](config-changelog.md), read by `doctor`'s config-drift mode
and stamped by the release step.

What no setting changes, the gates and the interview rule among it, is listed in
[`references/config.md`](../../references/config.md) § What no setting changes.

## How a knob reaches a stage

Only a command's own text has `${user_config.KEY}` substituted, so every entry command except
`/devcycle:doctor` runs `scripts/resolve-knobs.mjs` with every rendered placeholder as its first
configuration step (`/devcycle:continue` only once its ownership check and `resume-check` have
passed) and prints one `knobs:` line; each stage reads its values from that line. Inside a
cycle the state file keeps a `- knobs:` copy, and `/devcycle:continue` asks before applying a
value you changed mid-cycle; a "keep" holds until you change the value again. The exceptions are
`executionMode`, whose fresh value
`/devcycle:continue` reads at execution start and whenever it decides whether a start is confirmed; and `driveWatch`
and `drivePlugins`, whose fresh values it reads each time it starts an unattended run: it asks
about none of them, and a "keep" cannot hold them. Values are
global, as `/plugin configure` stores them: a repo's old `configured:` values are shown once as a
drift notice, never applied, then dropped from the state file.
[`references/config.md`](../../references/config.md) § Knob channel, § Reading a knob in a stage and
§ The drift notice own the details.

If a release renames an option, your value carries over: the resolver reads it from the old name in `settings.json`, and a `knob-renamed:` line gives the command that stores it under the new name. This reads the user settings file only, so a project- or local-scoped install falls back to the default until you set the new name.

Developing devcycle itself: a checkout loaded with `claude --plugin-dir` sees none of these values
and silently runs every knob at its fallback. [`docs/platform-notes.md`](../platform-notes.md)
§ (h) records why, and how to try a branch with your real settings.

## All options

| Option | What it controls | Values | Default |
| --- | --- | --- | --- |
| `gitPolicy` | What devcycle may do with the branch, at the finish stage and in the git guard, which asks before a push under `local-commits-only` | `local-commits-only` / `push-allowed` / `open-pr` | `local-commits-only` |
| `docTrackingPolicy` | What devcycle attempts to commit (the repo's `.gitignore` still decides what lands) | `standard` / `all-local` / `all-tracked` | `standard` |
| `onDeviceGate` | Who settles the on-device checklist | `auto` / `human-required` / `auto-ok` | `auto` (the agent checks first; you judge the rest) |
| `subagentModel` | Model for implementers, task reviewers, branch review and the on-device walkthrough | `auto` / model id | `auto` (derived per task for implementers and task reviewers, your session's model for the other two; set a model id to pin all four) |
| `planningStrategy` | How the planning stage drafts a plan | `auto` / `inline` / `checkpointed` | `auto` (the decision table: inline up to `12` tasks or a light plan, otherwise checkpointed; above `25` tasks it suggests splitting the spec) |
| `handoffNotification` | Whether devcycle notifies you when a handoff is safe to clear and when an unattended run stops for you | `off` / `terminal` / `push` / `both` | `off` (`terminal` goes through Claude Code's own notification channel; `push` sends a push notification where the session can) |
| `executionMode` | How `/devcycle:continue` runs the waves at execution start; once the cycle records its choice, the live value still decides whether a start is confirmed | `ask` / `manual` / `unattended` | `ask` (asks Start unattended or Walk the waves manually; `manual` walks them in the session; `unattended` starts the driver with no question and resumes it without a confirm; a run that stopped for you still asks). Under `ask` and `unattended`, a one-wave plan is walked in the session with no question and no driver |
| `driveWatch` | How much of an unattended run the session that started it relays to you; each relayed line costs a model turn | `end` / `wave` / `all` | `end` (only the run's end, while the band above the prompt shows progress; `wave` adds session starts, finished waves, waits and stops; `all` adds every task outcome) |
| `drivePlugins` | Which plugins an unattended run's sessions load besides devcycle and superpowers; they start with no MCP servers | `none` / `all` / comma-separated plugin names | `none` (`all` gives them every plugin and MCP server your own sessions load) |

## Option notes

Most runs never touch any of these settings.

**`gitPolicy`** is the pipeline's blast radius: `local-commits-only` means it only ever
commits on a local branch and hands it to you; `push-allowed` lets it push
the branch; `open-pr` lets it push and open a pull request. Under every value devcycle merges only after
your yes to `/devcycle:merge`, which this setting does not limit.

Under `local-commits-only` devcycle does not push on its own. A push or `gh pr create` you ask
for during a cycle shows you a permission prompt first.

Under every policy, a push that can destroy published work is put to you first, naming what is lost:
a plain force, a `+` refspec, a remote deletion (`--prune` too) and a tag that is moved or deleted.
`--force-with-lease` to a topic branch is free. A session the unattended driver started has nobody
to ask, so the guard refuses it whatever it would ask about.

Configuring `push-allowed` or `open-pr` doesn't guarantee a push happens: the finish
stage also checks two things outside this config before it pushes anything — whether
your Claude Code permission settings deny `git push`, and whether the cycle ran on the
repo's default branch (direct pushes there are never allowed) — and falls back to
`local-commits-only` behavior for that run if either is true, stating why in the finish
stage's output. `local-commits-only` is unaffected either way.

**`onDeviceGate`** governs the last verification. The stage launches the app itself, and every
checklist item is tagged by what can settle it: `structural` (DOM, CSS values, exact text), which
a browser can confirm; `agent-observable` (a request fired, a clean console, a route, a state
that persists), which a browser can watch but not judge alone; and `needs-eyes` (how it looks and
feels), which only you can judge. The browser is claude-in-chrome — Claude Code driving your own
authenticated Chrome (install the plugin and grant the extension the page's site permissions;
without it, nothing is auto-checked and every item is yours). `auto`, the default, runs the agent
first: structural items that hold are ticked `(auto)`, the agent-observable items and any failure
it saw come to you as one batch of proposed verdicts to confirm, and the `needs-eyes` items are
asked one by one. `human-required` asks you every item, one by one. `auto-ok` lets the agent pass
close the stage unless it saw a failure, explicitly listing what remains unverified — it skips
the human, it never fakes the checkmarks. Telling the on-device session to walk the checklist
itself applies `auto-ok` for the rest of that cycle, whatever this option says. Every `FAILED` item
then needs your decision — fix it on the branch now, waive it, or accept it as a known carry-over —
before finish closes the cycle. [`references/checklist.md`](../../references/checklist.md)
owns the tiers and verdicts, [`playbooks/verifying-on-device.md`](../../playbooks/verifying-on-device.md)
§ The gate what each value does. A branch with nothing that renders skips the stage in branch
review, so this option never comes into play there.

**`subagentModel`** trades cost against capability for four roles: implementers, task reviewers,
the branch review and the on-device walkthrough. It defaults to
`auto`, which picks a model for each role: for implementers and task reviewers devcycle's dispatch
script derives the model per task through the one role table in [`references/model-policy.json`](../../references/model-policy.json),
and records each derivation in the ledger. An implementer starts on a fast model and moves up only
after a verified failure, first to a higher effort where one can be set, then to your session's
model, then to you. A task reviewer starts on the fast model too, never gets a raised effort, and
takes your session's model when the implementer round it reviews ran there. When your approval let a
round run above your session's model, its reviewer runs on that round's model, and a model
you set is held at or below it. The branch review and
the walkthrough inherit the session's model
([`references/model-routing.md`](../../references/model-routing.md)
§ Roles owns the table). Research and exploration dispatches
always take the fast tier, whatever the stage: their output is a map rather than a
judgment, and the roles that must judge — review, diagnosis, design — are the ones that
keep the session's model. Deriving by tier rather than by
model ids written into the plugin means new model generations are picked up without a
plugin update. Set an explicit model id to pin all four roles; an explicit id is binding and
never second-guessed, and no dispatch resolves above your session's model except as described above.

One caveat bounds "the session's own model": devcycle gets it by dispatching with no
model override, and a dispatch with no override resolves to Claude Code's *default
subagent model* whenever you have configured one (the order is the
`subagent-model-precedence` row of
[`references/platform-sources.md`](../../references/platform-sources.md) § Facts) — not to
your session's model. In an unattended run it does not apply: the driver removes the subagent
model and effort overrides from each session's environment (`SCRUBBED_ENV` in
[`src/execute/drive-execution.mjs`](../../src/execute/drive-execution.mjs)), and every session-tier
dispatch there names the cycle's ceiling — the model you opted in on — explicitly. If you
have set one, expect every role in an interactive run that would take the session tier to run at that default
instead.
The rule is owned by
[`references/model-routing.md`](../../references/model-routing.md) § Model tiers.

**Effort per role** is not a setting. It lives in
[`references/model-policy.json`](../../references/model-policy.json), and every role devcycle
dispatches ships at `inherit`: devcycle passes a subagent no level of its own (an implementer
retried after a verified failure can still get a higher one). With no effort variable set, a
subagent on your session's model then runs at your session's effort, and one on another model at
that model's own setting or default.

### The risk file: `.claude/devcycle-risk.json`

A repo tunes the risk signals the branch review scans for with an optional tracked file:

```json
{
  "paths": [{ "glob": "src/billing/**", "label": "billing" }],
  "content": [{ "pattern": "stripe\\.", "label": "payment calls" }],
  "quiet": [{ "signal": "hooks-guards", "reason": "hooks are this repo's core; every branch touches them" }]
}
```

`paths` and `content` add signals with ids prefixed `repo:`. `quiet` stops a built-in signal (one
of the eight ids `auth-security`, `hooks-guards`, `ci-release`, `data-migrations`,
`secrets-config`, `dependencies`, `dangerous-calls`, `test-weakening`) from adding a reviewer in this repo;
each entry needs a non-empty `reason`, and a quieted signal that matched still shows in the report
as `quieted: <label> — <reason>`. A missing file is fine. A file that does not parse or validate
makes the scan fail, which means `single` with the file named. The file is tracked. A repo that
ignores `.claude/` needs `!.claude/`, then `.claude/*`, then `!.claude/devcycle-risk.json` in
`.gitignore`, because git never looks inside a folder that is ignored as such; one that ignores
`.claude/*` needs only the last line.

### The instructions file: `.claude/devcycle-instructions.json`

A repo names the command that prints its own instructions for the code a change touches with an
optional tracked file:

```json
{ "command": ["node", "tools/instructions.mjs", "{package}"] }
```

`command` is an argument list, run from the checkout's root without a shell, so it has no pipes,
globs or variables. An element that is exactly `{package}` is replaced by the touched packages, one
argument each: a touched file's package is its nearest directory holding a package manifest, a
directory counts from itself, and the repo root is `.`. devcycle runs the command once, after a
trivial or routine triage is confirmed, for the files and directories the request names, or for `.`
when it names none.
Its standard output is kept in `.devcycle/instructions.md`, and at most 24000 characters of it are
printed. It has 60 seconds (`DEVCYCLE_INSTRUCTIONS_TIMEOUT_MS` overrides). A missing file is fine,
and an unknown key is only noted. A file that does not parse or validate, a failing command or a
timeout is reported and never blocks the cycle. A repo that ignores `.claude/` needs `!.claude/`,
then `.claude/*`, then `!.claude/devcycle-instructions.json` in `.gitignore`; one that ignores
`.claude/*` needs only the last line.

### The worktree setup: `.worktreeinclude` and `.claude/devcycle-worktree.json`

Two optional tracked files in the main checkout say what a new worktree for a parallel work item
gets (`playbooks/opening-worktrees.md`). The first run asks for both and writes them.

`.worktreeinclude` lists the local files to copy, in `.gitignore` syntax. Claude Code reads the same
file for the worktrees it creates itself, but copies only the ignored matches; this setup copies
untracked matches too. A `!` line leaves files out again, and inside a folder it needs `folder/*`
above it, not `folder/`: git never looks inside a folder that a line lists whole.

`.claude/devcycle-worktree.json` belongs to this setup alone:

```json
{
  "base": "dev",
  "location": "../my-repo-worktrees",
  "install": [["npm", "ci"]],
  "credentials": [".env"],
  "done": ["npm", "test"]
}
```

- `base`: the branch a new worktree starts from, as the remote has it.
- `location`: the folder the worktrees go into, relative to the main checkout or absolute.
- `install`: commands to run in the new worktree, each a list of words. Optional.
- `credentials`: files that look like credentials and may be copied. Optional. They are recognised
  by name and folder only, never by content, and any other such file waits for your approval.
- `done`: one command, as a list of words, that `close-worktrees` runs in a picked worktree before it
  closes it (`playbooks/closing-worktrees.md`); a failure makes the worktree not ready. Optional, and the
  first run does not ask for it.

A wrong value stops with the key named, and an unknown key is kept as it is. A repo that ignores
`.claude/` needs `!.claude/`, then `.claude/*`, then `!.claude/devcycle-worktree.json` in
`.gitignore`; one that ignores `.claude/*` needs only the last line.

### The after-merge file: `.claude/devcycle-after-merge.json`

A repo names what else follows a merged pull request with an optional tracked file, which
`/devcycle:merge` reads and can help to write:

```json
{
  "steps": [
    { "id": "issues", "title": "Issue bookkeeping", "follow": ".claude/skills/release/SKILL.md#issue-bookkeeping" },
    { "id": "notify", "title": "Tell the docs site", "run": ["node", "tools/notify.mjs", "{pr}"] }
  ]
}
```

Each step has an `id` (lower-case letters, digits and hyphens, unique), a one-line `title` and exactly one of
`follow` and `run`. `follow` is a `.md` path in the repo, with an optional `#<section>`, whose text is carried
out as instructions. `run` is a command as a list of strings; the session runs it itself, in the checkout's
root. An element that is exactly `{pr}`, `{base}`, `{mergeCommit}` or `{mainCheckout}` is replaced by that
value. A path that leaves the repo is refused, and so is a symbolic link on the base branch anywhere on the
way to a file, or one that leads out of the repo or into `.git`. In `run`, so is an element that points into
`.git`, or that goes back with `..` through a link. Only the program, the first element, may be an absolute
path. One broken rule drops every step and says which.

The files a command names are looked for in each element, after an `=`, joined to a short flag and after an
`@`. A name without its ending also stands for its `.js`, `.json` or `.node` file, and a folder for its
`index`, `package.json` (with its `main`), `__main__.py` or `Makefile`. A file that is not UTF-8 text is shown
as its size and SHA-256. So is a file git ignores, such as `.env`: its contents are never shown or stored.

The command works only where `origin` is on github.com, or on a GitHub Enterprise server `gh` is signed in
to (`gh auth status --hostname <host>` succeeds), reached directly or through an SSH alias of it. Every `gh`
call it makes names that host, so `GH_HOST` does not redirect it. A declared command or followed text names
its own.

The copy on the pull request's base branch counts; only when the base has none, as when it is deleted from
`origin`, does the checkout's own copy.
Nothing runs until you approved its exact text: the entry, the followed text or the files a command names.
A file the base does not hold is read from your checkout. A change asks again, so a command that names its
own output file asks again after that file changes. An answer stays with the text it was given to, so bases
that word a step differently do not undo each other's. Approvals and results are kept on this machine, under
`~/.claude/devcycle/after-merge`, one record per main checkout, never in the repo. The approval does not
cover what an approved command or text loads in turn. A second person or machine runs the steps once more,
so a step should check its target first. A repo that ignores `.claude/` needs
`!.claude/`, then `.claude/*`, then `!.claude/devcycle-after-merge.json` in `.gitignore`; one that ignores
`.claude/*` needs only the last line.
