# Platform verification notes (Task 2, §10.D gate)

Verified empirically on Claude Code 2.1.217 (macOS, arm64), 2026-07-22. Each section:
what was tried, exact result, consequence for the plan. Each lettered section's first line is a
stamp. A stamp newer than the section's body dates a later re-check, and the dated bracket of that
day says what it covered; the rest of the body, and every other bracket, keeps the version of its
own measurement. In quoted command output, the machine's home directory has been abbreviated to
`~` and the checkout to `<repo-root>`; everything else is verbatim.

## (a) How userConfig values reach skills/commands at runtime

Stamp: verified against Claude Code 2.1.334 on 2026-12-02.

**What was tried.**

1. `claude plugin validate <repo-root>` against the original manifest (typed `enum`/`object`
   userConfig entries) — failed with 10 schema errors:

   ```
   ❯ plugins[0] plugin.json → userConfig.gitPolicy.title: Invalid input: expected string, received undefined
   ❯ plugins[0] plugin.json → userConfig.gitPolicy: Unrecognized key: "enum"
   ❯ plugins[0] plugin.json → userConfig.modelLineup.type: Invalid option: expected one of "string"|"number"|"boolean"|"directory"|"file"
   ❯ plugins[0] plugin.json → userConfig.modelLineup.default: Invalid input
   ...
   ```

2. Official docs (code.claude.com/docs/en/plugins-reference, "User configuration") confirm the
   schema: per option `type` (`string|number|boolean|directory|file`), `title` (required),
   `description` (required), optional `sensitive`, `required`, `default`, `multiple`, `min`/`max`.
   No `enum`, no `object`. Runtime exposure, quoted: "Each value is available for substitution as
   `${user_config.KEY}` in MCP and LSP server configs and hook commands. Non-sensitive values can
   also be substituted in skill and agent content." Values are stored in user `settings.json`
   under `pluginConfigs[<plugin-id>].options`.

3. Runtime probe: a temporary command `commands/probe-config.md` containing literal
   `${user_config.gitPolicy}`, `${user_config.onDeviceGate}`, `${user_config.crossModelReview}`,
   and `${CLAUDE_PLUGIN_ROOT}` placeholders, installed and invoked via
   `claude -p "/devcycle:probe-config"`.

   With **no options set** (fresh install; CLI reports "8 userConfig options not yet set"):

   ```
   - `GITPOLICY=${user_config.gitPolicy}`
   - `ONDEVICEGATE=${user_config.onDeviceGate}`
   - `CROSSMODEL=${user_config.crossModelReview}`
   - `PLUGINROOT=<repo-root>/`
   ```

   With **two options set** (`claude plugin install devcycle@devcycle --config
   gitPolicy=push-allowed --config crossModelReview=true`; verified stored under
   `pluginConfigs["devcycle@devcycle"].options` in user settings.json):

   ```
   - `GITPOLICY=push-allowed`
   - `ONDEVICEGATE=${user_config.onDeviceGate}`
   - `CROSSMODEL=true`
   - `PLUGINROOT=<repo-root>/`
   ```

**Exact result.** `${user_config.KEY}` template substitution in skill/command content WORKS for
values the user has explicitly set (via `--config` or `/plugin configure`). It does NOT apply
declared `default` values: an unset option passes through as the literal `${user_config.KEY}`
string, even when the manifest declares a `default`. `${CLAUDE_PLUGIN_ROOT}` substitutes in
content (for a local-path marketplace install it resolves to the marketplace source directory,
not the cache copy). Uninstalling the plugin clears its stored options.

2026-09-29: playbook-resident placeholders never substituted after the 2026-08-06
skills-into-playbooks decision — see `docs/decisions/README.md` 2026-09-29.

[Added 2026-12-02, Claude Code 2.1.334 (`claude --version`): re-probed with a scratch plugin
`pc4-probe` outside the repo — one string option `probeValue` declaring the default
`declared-default`, and an `echo` command asking for the line `VALUE=${user_config.probeValue}` —
run from the plugin's directory `<dir>` with `DEVCYCLE_DRIVE_TOKEN` unset:

```
claude -p "/pc4-probe:echo" --plugin-dir <dir> --settings '{"pluginConfigs":{"pc4-probe@inline":{"options":{"probeValue":"set-by-settings"}}}}' --model haiku
claude -p "/pc4-probe:echo" --plugin-dir <dir> --model haiku
```

The first rendered `VALUE=set-by-settings`, the second `VALUE=declared-default`, each read from
the expanded command text in the run's own session transcript. On 2.1.334 an unset option of an
inline plugin therefore renders its declared default. For that version this supersedes this
section's statements that an unset placeholder stays literal and that declared defaults are not
injected; the older marketplace-install evidence above keeps its own 2.1.217 version. A
marketplace observation of the same day: a devcycle 0.37.0 install rendered default values for
`planningBudgetUSD`, `learnStalenessSessions`, `learnStalenessDays`, `learnSessionCap` and
`drivePlugins`, none stored under `pluginConfigs["devcycle@devcycle"]` in user settings (seen in a
command's expanded text and its resolver's `explicit:` line). Stored `--config` values on a
marketplace install were not re-measured.]

**Consequence for the plan.**

- `.claude-plugin/plugin.json` was corrected in this task (Task 2 owns the schema fix):
  every option gained a required `title`; `enum` keys were dropped (allowed values moved into
  `description` text; skills must treat out-of-range values as invalid and fall back to the
  documented default); **P9's `modelLineup` object is not expressible and became four flat
  string options: `implementerModel`, `taskReviewerModel`, `walkthroughModel`,
  `branchReviewModel`** (same defaults as P9). Wave-3 tasks must use these flat keys.

  [Amended 2026-12-24: one string option, `subagentModel`, replaced these four model options.]

  [Amended 2026-10-02: `enum` is still rejected, but the schema does take a value list —
  `options`, an array of strings — so allowed values no longer live only in description text.
  The fixed-set knobs declare it — nine since `driveWatch` joined them on 2026-10-25; see § (g)
  and `docs/decisions/README.md` 2026-10-02.]
- Skills/commands must never treat `${user_config.KEY}` inline text as always-resolved. Required
  authoring pattern: quote the placeholder and instruct the model — "if this still reads as a
  literal `${user_config...}` placeholder, the option is unset; use the documented default
  `<value>`." Both probe runs show the model reliably distinguishes substituted from raw text,
  so defaults live in skill prose, not in the substitution mechanism.
- No `.devcycle/config.json` fallback is required: the injection mechanism itself works and the
  unset-default gap is fully handled by the authoring pattern above. Flagged for coordinator
  judgment in the task report nonetheless, since "defaults are not injected" is weaker than the
  naive reading of P9.

## (b) Description character budget

Stamp: verified against Claude Code 2.1.217 on 2026-07-22.

**What was tried.** Skills docs (code.claude.com/docs/en/skills, "Skill descriptions are cut
short"), settings schema strings and constants extracted from the Claude Code 2.1.217 binary,
and a `claude -p "/context"` probe.

**Exact result.**

- Per-entry cap: combined `description` + `when_to_use` is truncated at **1,536 characters**
  in the skill listing (binary default `HWg=1536`; configurable via `skillListingMaxDescChars`).
- Whole-listing budget, shared across ALL installed skills/commands from all plugins plus
  personal skills: **1% of the model's context window, at 4 chars/token** (binary:
  `IWg=0.01, zDu=4, DWg=200000`; overridable via `skillListingBudgetFraction` setting or
  `SLASH_COMMAND_TOOL_CHAR_BUDGET` env var). That is **8,000 chars on a 200k-token model**;
  larger-context models scale up (the `/context` probe ran at 967k tokens → ~38.7k chars).
  On overflow, Claude Code truncates descriptions starting with the least-invoked skills.
- `claude -p "/context"` works non-interactively and reported the whole Skills category at
  ~4k tokens with this machine's full plugin set installed. Per-component token readouts are
  deliberately not recorded here: they cannot be reproduced headlessly, and a number no reader
  can re-derive is what let this section's own measurement rot.

**Consequence for the plan.** `DESCRIPTION_BUDGET_TOTAL = 6000` in `scripts/validate.mjs` is
**kept**: there is no platform hard limit it violates (it sits under the worst-case 8,000-char
shared budget, and each entry is well under the 1,536-char per-entry cap given the ≤500-char
per-description constraint). Note that the binding constraint in practice is ≤500 chars per
command description; 6000 is a generous fail-stop, and one plugin consuming most of a
200k-model's shared 8,000-char listing would crowd out other plugins' descriptions — keep
descriptions lean.

```bash
node -e 'const fs=require("fs");for(const d of ["commands","agents"]){const n=fs.readdirSync(d).filter(f=>f.endsWith(".md")).reduce((s,f)=>s+(fs.readFileSync(d+"/"+f,"utf8").match(/^description: *(.*)$/m)?.[1].length??0),0);console.log(d,n)}'
```

This prints one description total per directory; `node scripts/validate.mjs` sums the `commands/`
half, together with the `skills/*/SKILL.md` descriptions, and fails above
`DESCRIPTION_BUDGET_TOTAL`, while agents sit outside that sum.

## (c) `workflows/*.js` invocation from the plugin cache path

Stamp: verified against Claude Code 2.1.217 on 2026-07-22.

**What was tried.** A temporary probe `workflows/probe.js` (Node script echoing its own path,
cwd, env, and JSON argv) was shipped through a real install, then invoked directly from the
cache path:

```
$ node ~/.claude/plugins/cache/devcycle/devcycle/0.1.0/workflows/probe.js '{"ref":"HEAD","specPath":"docs/spec.md"}'
{"ok":true,"node":"v26.4.0","scriptPath":"~/.claude/plugins/cache/devcycle/devcycle/0.1.0/workflows/probe.js","cwd":"<repo-root>","pluginRootEnv":null,"echoedArgs":{"ref":"HEAD","specPath":"docs/spec.md"}}
```

**Exact result.** Works cleanly: the install copies `workflows/` into the version-keyed cache
directory verbatim, Node (v26.4.0 on this machine) executes it from there, cwd stays the
invoking directory (the target repo), and JSON argv round-trips. `CLAUDE_PLUGIN_ROOT` is NOT
in the environment of a plain shell — but it IS substituted in skill/command *content* (see
(a)), so the resolved absolute path reaches the Bash command via the skill text. The probe was
removed after verification (it must not ship).

**Consequence for the plan.** A command or playbook runs one of the plugin's scripts as:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/<script>.mjs" <arguments>
```

The harness fills the path in where it loads command, skill or agent content. A playbook or
reference opened with Read keeps `${CLAUDE_PLUGIN_ROOT}` literally, and the model running the
command fills it in from the path it already has. A script never relies on a
`CLAUDE_PLUGIN_ROOT` environment variable; it gets what it needs from the command or playbook
through its arguments. `workflows/` holds only modules that scripts import.
Two cache facts to carry forward: (1) the cache is version-keyed
(`.../devcycle/devcycle/<version>/`) and is NOT refreshed by reinstall at the same version
after source edits — bump the version or uninstall/reinstall during development; (2) a
local-path marketplace install copies the folder's *current contents*, including gitignored
files (`scripts/redaction-terms.local.txt` appeared in the cache) and internal dirs
(`.superpowers/`, `docs/`, `.github/`) — a git-backed (GitHub) install ships git contents
instead, so nothing gitignored leaks in the published flow, but internal tracked dirs will
ship with the plugin unless the marketplace `source` is later narrowed.

## (d) Local marketplace add, install, and superpowers dependency resolution

Stamp: verified against Claude Code 2.1.217 on 2026-07-22.

**What was tried / exact result.**

```
$ claude plugin marketplace add <repo-root>
✔ Successfully added marketplace: devcycle (declared in user settings)

$ claude plugin install devcycle@devcycle
✔ Successfully installed plugin: devcycle@devcycle (scope: user)
8 userConfig options not yet set — run /plugin configure devcycle@devcycle in Claude Code, or pass --config KEY=VALUE.
```

First install attempt (with the original `"dependencies": ["superpowers"]`) loaded FAILED:

```
❯ devcycle@devcycle
  Status: ✘ failed to load
  Error: Dependency "superpowers@devcycle" is not installed — run `claude plugin install superpowers@devcycle`, or check that its marketplace is added
```

A bare dependency name resolves **within the declaring plugin's own marketplace** (docs,
plugin-dependencies page: "Plugin name. Resolves within the same marketplace as the declaring
plugin."). Cross-marketplace dependencies need the object form plus the root marketplace's
`allowCrossMarketplaceDependenciesOn` allowlist (already present in `marketplace.json`).
After correcting `plugin.json` to:

```json
"dependencies": [{ "name": "superpowers", "marketplace": "superpowers-marketplace" }]
```

and reinstalling, `claude plugin list --json` shows `devcycle@devcycle` enabled with **no
`errors` field** (the marker for `dependency-unsatisfied` and friends), resolving against the
already-installed `superpowers@superpowers-marketplace` 6.1.1. A live `claude -p` session
confirms the plugin is active (its agents appear in `/context` output).

**Consequence for the plan.** The corrected dependency object form is now in
`.claude-plugin/plugin.json` and must be preserved. Users without the superpowers marketplace
configured will have the dependency auto-resolved only if `obra/superpowers-marketplace` is in
their configured marketplaces; otherwise install reports it — README (Task 4 scope) should
tell users to add the superpowers marketplace first. `claude plugin validate <repo-root>`
passes (one cosmetic warning: the marketplace manifest has no `description` field — worth
adding when `marketplace.json` is next touched, outside Task 2's file set).

[Superseded 2026-07-23: superpowers install mechanics are deliberately linked, not
documented — see the decision log, `docs/decisions/README.md`.]

[Superseded 2026-07-23, second correction: the pin above moved to
`claude-plugins-official`. superpowers is published in both marketplaces, and dependency
satisfaction is keyed on `name@marketplace` — a user with `superpowers@claude-plugins-official`
enabled still hit `dependency-unsatisfied` under the `superpowers-marketplace` pin
(reproduced in an isolated config; a bare `"superpowers"` entry resolves as
`superpowers@devcycle` and also fails). The marketplace `description` was added in the
same change. See `docs/decisions/README.md`.]

## (e) The `agent_type` a plugin hook receives inside a subagent

Stamp: verified against Claude Code 2.1.237 on 2026-08-20.

**What was tried.** The browser guard (`hooks/block-main-thread-browser.mjs`) allowlists the
`on-device-driver` subagent by comparing the hook input's `agent_type`. Whether the harness passes
the bare frontmatter `name:` or the plugin-namespaced dispatch id decides whether the guard permits
the one agent it exists to permit, and no unit test in this repo can observe it: every unit test
feeds the hook a hand-written body.

The field was therefore read off the running harness, in the on-device stage of the cycle that
fixed the guard (Claude Code 2.1.237, macOS arm64, 2026-08-20). Because the hook renders
`agent_type` only on its deny path, the reading took two passes over the installed plugin's hook
file — first a copy whose `ALLOWED_AGENT_TYPES` was emptied, so every origin was denied and named
itself, then the real one. The installed file was restored afterwards and verified by sha against
`git show 58e5611:hooks/block-main-thread-browser.mjs`.

1. **Observed, all three origins.** Under the emptied allowlist:

   ```
   coordinator main thread          (agent_type seen: (absent))
   devcycle:on-device-driver        (agent_type seen: "devcycle:on-device-driver")
   general-purpose                  (agent_type seen: "general-purpose")
   ```

   `(absent)` is the hook's rendering for `undefined`; an empty or whitespace-only string renders
   `(empty)`. So on the main thread the key is missing from the stdin JSON entirely.

2. **Corroborated from the installed binary** (header of
   `tests/unit/block-main-thread-browser.test.mjs`, Claude Code 2.1.235): the hook-input builder
   emits `agent_type: o` where `o = n?.agentType ?? hookRegistry.mainThreadAgentType()`. The hook
   therefore receives whatever the session records as `agentType` — which is why the counts below
   describe the same field the readings above came from.

3. That same field is written into every transcript record, so the shape can be counted across
   agents this walkthrough did not dispatch. Over this repo's own sessions, 2026-08-20:

   ```
   ❯ grep -roh '"agentType":"[^"]*"' ~/.claude/projects/<this repo's transcript dir> \
       | sort | uniq -c | sort -rn
     449 "agentType":"devcycle:implementer"
     342 "agentType":"devcycle:task-reviewer"
     141 "agentType":"general-purpose"
     108 "agentType":"workflow-subagent"
      42 "agentType":"Explore"
      23 "agentType":"devcycle:red-team-reviewer"
       5 "agentType":"fork"
       1 "agentType":"claude-code-guide"
   ```

   Every plugin-provided agent appears namespaced; a bare `implementer`, `task-reviewer` or
   `red-team-reviewer` never appears. Built-in agent types (`general-purpose`, `Explore`, `fork`)
   carry no prefix, which is exactly what the namespace disambiguates.

**Exact result.** A plugin agent's `agent_type` is `<plugin>:<frontmatter name>` —
`devcycle:on-device-driver` for this plugin's driver, read off the running harness. On the main
thread the key is absent from the stdin JSON entirely, not an empty string. A second guard now relies on this: `hooks/block-destructive-git.mjs` denies destructive git from every
devcycle agent, pinning both the bare and `devcycle:`-namespaced spellings for the same reason the
browser guard does, and, while a cycle is active, from every other call carrying `agent_id` (#732).
A call that is neither is judged as the main thread, whether or not it carries `agent_type`
(§ (f)): in a cycle it is refused `git stash`, a push to a protected branch and the commands
`hooks/lib/moving-git.mjs` lists. The guard reads `cwd` from the `PreToolUse` stdin JSON exactly as
the commit-sensor reads it from `PostToolUse` stdin, through the shared
`hooks/lib/find-state-file.mjs`.

[Added 2026-12-02, Claude Code 2.1.334: in a session started with `--agent`, the main thread does carry `agent_type` — see § (f).]

**Consequence for the plan.** The guard's original `agentType === "on-device-driver"` comparison
matched nothing it ever saw: it denied the driver as readily as the main thread, so the on-device
stage could not run at all. That is not a deduction — it was reproduced against the released hook
in the same session, one file apart:

| installed hook | main thread | `devcycle:on-device-driver` | `general-purpose` |
| --- | --- | --- | --- |
| released 0.14.1 | denied | **denied** — the bug | denied |
| fixed (this file's guard) | denied | **permitted, reached Chrome** | denied |

The released hook's denial also carries no `(agent_type seen: …)` suffix, so on that version a
spelling mismatch was indistinguishable from an ordinary main-thread denial — which is why the
defect surfaced in an audit rather than as a symptom.

Both spellings are now pinned in `ALLOWED_AGENT_TYPES` and asserted in
`tests/unit/golden-path.test.mjs` against the agent's frontmatter `name:` and the plugin's own name.
The bare spelling is kept because it is what the frontmatter declares and what a future harness
change could plausibly pass — a by-hand run confirms the guard admits it today, so the fix does not
depend on the harness continuing to namespace. Stripping a `<plugin>:` prefix instead was rejected
because it would also admit another plugin's agent that happens to share the name.

## (f) The `PostToolUse` contract the workload commit-sensor relies on

Stamp: verified against Claude Code 2.1.334 on 2026-12-02.

**What was tried.** `hooks/workload-sensor.mjs` (issue #139) reads its origin and target the same
way `hooks/block-main-thread-browser.mjs` does — total stdin read, JSON-parsed, non-object shapes
treated as empty — rather than probing a new mechanism, so this entry corroborates rather than
re-derives. Verified against the platform docs (code.claude.com/docs/en/hooks.md, `PostToolUse`
and "Hook input" sections) and against § (e) above, which already established the `agent_type`
field's presence/absence contract from a live harness reading.

**Exact result.**

- `PostToolUse` fires **after** the matched tool has already run — a hook here observes a
  completed action, it cannot approve or veto it. The docs state plainly that `PostToolUse` hooks
  "cannot block the tool call since it has already run"; exit 0 with no stdout is therefore the
  hook's only correct response to anything it cannot act on (absent state file, non-active stage,
  no real diff, subagent origin, malformed input) — there is no deny channel to fall back to.
- The stdin JSON for a `PostToolUse(Bash)` call carries `cwd` (the invoking shell's working
  directory) and `tool_name`/`tool_input.command` (here always `"Bash"` / the executed command
  string) alongside the fields already documented in § (e): `agent_type`/`agent_id` are present
  only when the call originated inside a subagent and absent on the main thread — the sensor reuses
  that same absent/present read to skip subagent-origin calls without spawning `git`.
- A plugin's `hooks/hooks.json` `PostToolUse` block is auto-discovered on install/enable exactly
  like its `PreToolUse` block (no separate registration step), and `${CLAUDE_PLUGIN_ROOT}` resolves
  in its `command` string the same way § (c) already established for skill/command content.

**Consequence for the plan.** The sensor's fail-safe posture (QC1) is not a defensive choice on top
of the contract — it is the only posture the contract allows: since `PostToolUse` cannot block or
retry a tool call, every unrecognized or partial shape it sees must resolve to "no output, exit 0,"
matching the canonical no-op `hooks/block-main-thread-browser.mjs`'s deny path already models for
`PreToolUse`. No new probe was required; the existing `agent_type` reading and the `${CLAUDE_PLUGIN_ROOT}`
substitution both transfer unchanged to this hook.

[Added 2026-12-02, Claude Code 2.1.334 (`claude --version`): probed with a scratch plugin
`pc4-agent-probe` outside the repo — an agent `probe`, plus a `PreToolUse` and a `PostToolUse`
command hook in its `hooks/hooks.json`, each running a script under `${CLAUDE_PLUGIN_ROOT}` that
logs the hook input's key names and the values of `hook_event_name`, `tool_name`, `agent_type` and
`agent_id` — run from the plugin's directory `<dir>` with `DEVCYCLE_DRIVE_TOKEN` unset:

```
claude -p "Run the shell command: true" --plugin-dir <dir> --agent pc4-agent-probe:probe --model haiku --allowedTools Bash
claude -p "Run the shell command: true" --plugin-dir <dir> --model haiku --allowedTools Bash
```

| Main-thread `Bash` call, `PreToolUse` and `PostToolUse` alike | `agent_type` | `agent_id` |
| --- | --- | --- |
| with `--agent` | `"pc4-agent-probe:probe"` | key absent |
| without `--agent` (control) | key absent | key absent |

So the statement above that both fields are absent on the main thread holds only for a session
started without `--agent`: with it, a non-empty `agent_type` does not show that a call came from a
subagent. No hook was changed for this. Both hooks fired from the plugin's `hooks/hooks.json` under
`--plugin-dir`, and each input carried `cwd`, `tool_name` and `tool_input`. The hooks page, fetched
the same day, no longer holds the quoted sentence "cannot block the tool call since it has already
run", while it still states that `PostToolUse` cannot block because the tool already ran. The page
also says `agent_id` identifies a subagent or an in-process teammate, and that inside a subagent the
subagent's type takes precedence over the session's `--agent` value; both are the page's statements,
not measured here. Also not re-measured, and resting on their earlier basis: `agent_type` and
`agent_id` on a call from inside a subagent, the value of `cwd`, the `tool_input.command` field
(only top-level key names were logged), and hook discovery on install or enable.]

[Added 2026-12-23: `hooks/hooks.json` registers the sensor with `"async": true` (#650). Per the
Claude Code hooks reference, § Run hooks in the background, read that day, Claude Code goes on
without waiting for such a hook, does not enforce its `timeout` once it runs in the background, and
a `claude -p` session ends one still running at teardown. These are the page's statements, not
measured here, and the stamp above does not cover them.]

[Added 2026-12-24, from the changelog and not probed: 2.1.349 changed `PostToolUse` hooks to get
little or no output from a command with `sleep` that moves to the background, and 2.1.352 to see an
empty success from a command over a minute old that moves when a subagent has a message (on Bedrock,
Vertex and Foundry or with telemetry off, not in `claude -p` or on self-hosted runners).]

## (g) `userConfig` value lists: `options`

Stamp: verified against Claude Code 2.1.287 on 2026-10-02.

**What was tried.** `claude plugin validate --strict` (Claude Code 2.1.287, macOS arm64,
2026-10-02) against scratch copies of `.claude-plugin/plugin.json`, one `userConfig` entry
varied per run.

**Exact result.** A string option takes `options`: a non-empty array of strings, with `default`
required to be one of them. Each other shape fails:

```
❯ userConfig.gitPolicy: Unrecognized key: "enum"
❯ userConfig.gitPolicy: Unrecognized key: "choices"
❯ userConfig.gitPolicy.options: options needs at least one value
❯ userConfig.gitPolicy.options: Invalid input: expected array, received string
❯ userConfig.gitPolicy.options.0: Invalid input: expected string, received object
❯ userConfig.gitPolicy.options.1: Invalid input: expected string, received number
❯ userConfig.reviewDepth.default: default must be one of the options: auto, single, panel
```

Declaring `options` is what makes `/plugin configure` show a pick-list with the default
preselected; without it, an unset string option shows as a blank text field.

**Minimum version.** Bisecting published releases with `claude plugin validate . --strict`
against the shipped manifest: 2.1.270 and every release before it fail with
`userConfig.<knob>: Unrecognized key: "options"`, and 2.1.271 is the first that passes. That is
the plugin's minimum Claude Code version and the version CI pins. Only the validator was
bisected, not how each release renders the pick-list.

**Consequence.** `profile`, `gitPolicy`, `docTrackingPolicy`, `reviewDepth`, `onDeviceGate`,
`handoffNotification`, `executionMode` and `driveWatch` declare `options`. `scripts/validate.mjs` fails a malformed list
the same way the loader would, and holds each of the eight to exactly `scripts/resolve-knobs.mjs`'s `ROSTER` values, in
order.

[Added 2026-12-25: the `profile` option has since been removed (#600), so it is no longer one of
the options that declare `options`.]

[Added 2026-12-30: `reviewFixes` (#836) declares `options` too.]

[Added 2027-01-01: the `reviewFixes` option has since been removed (#891).]

[Added 2026-12-30: a stored value that `options` no longer lists does not stop the plugin or its hooks
module loading. Only that option reads as its default; the debug log says `option arm in settings is not
one of auto, inline; it reads as the default, auto`, and the hook environment still carries the raw value.
Probed on Claude Code 2.1.358 with a throwaway plugin in `-p` mode; neither the interactive UI nor the
oldest supported version was checked.]

## (h) A `--plugin-dir` load sees no configured values

Stamp: verified against Claude Code 2.1.334 on 2026-12-02.

**What was tried.** The config channel's on-device walkthrough (2026-10-02, build `dff6501`),
with `gitPolicy` configured for `devcycle@devcycle`: `claude --plugin-dir <repo-root>`, then
`/devcycle:review` printing and running only its resolver invocation — with the installed
`devcycle@devcycle` enabled, and again with it disabled.

**Exact result.** The checkout loads as `devcycle@inline`, and every `${user_config.*}`
placeholder renders literally either way, including the configured `gitPolicy`: values stored
under `pluginConfigs["devcycle@devcycle"]` are not shared with the inline id. A directory-source
marketplace install — `claude plugin marketplace add <repo-root>`, then `claude plugin install
devcycle@devcycle`, § (d) — loads in place from the checkout and does render the configured
values.

**Consequence.** Under `--plugin-dir` every knob resolves to its fallback, silently. To try a
branch with real settings, install the checkout through a directory-source marketplace instead.

[Added 2026-12-02, Claude Code 2.1.334 (`claude --version`): the check above was re-run from a
scratch directory outside the checkout, with `DEVCYCLE_DRIVE_TOKEN` unset, using `/devcycle:learn`,
whose resolver invocation carries a placeholder for each of the 20 knobs — once with the installed
`devcycle@devcycle` enabled and once with it disabled for that run only:

```
claude -p /devcycle:learn --plugin-dir <repo-root> --model haiku --tools "" --strict-mcp-config
claude -p /devcycle:learn --plugin-dir <repo-root> --model haiku --tools "" --strict-mcp-config --settings '{"enabledPlugins":{"devcycle@devcycle":false}}'
```

Re-checked in both runs, from each run's init record and session transcript:

- The checkout loads as `devcycle@inline`.
- Values stored under `pluginConfigs["devcycle@devcycle"]` are still not shared with the inline id:
  five stored values differed from their declared defaults and none appeared (`gitPolicy`, stored as
  `open-pr`, rendered `local-commits-only`).
- Placeholders no longer render literally, which supersedes that statement above for 2.1.334: all 20
  rendered their declared default (§ (a)). Each declared default equals the resolver's fallback, so
  every devcycle knob not set for `devcycle@inline` still resolves to its fallback.

A control pair without `--plugin-dir` showed that the `--settings` override does disable the
installed copy: the init record lists `devcycle@devcycle` without it and no devcycle plugin with it.

Not re-run: the resolver itself (no tool was allowed), so neither its output nor "silently" above;
and the directory-source marketplace install rendering the configured values, which keeps its
2026-10-02 measurement (this section records no Claude Code version for it). § (a)'s marketplace
observation of 2026-12-02 concerns unset options, not configured ones.]

## (i) SubagentStop: what the hook input carries

Stamp: verified against Claude Code 2.1.292 on 2026-10-07.

**What was tried.** A spike on 2026-10-07 against the installed Claude Code (2.1.292): a headless
`claude -p` session with a capture hook, recording what the Agent tool's `PostToolUse` and
`SubagentStop` each receive for foreground and background dispatches.

**Exact result.**

- An Agent `PostToolUse` carries
  `tool_response.{totalTokens,totalDurationMs,totalToolUseCount,resolvedModel,agentType,agentId,status}`
  only for a foreground dispatch. A background dispatch's `PostToolUse` fires at launch with
  `status: "async_launched"` and no counts.
- `SubagentStop` fires once per agent, foreground and background alike — and again on each later
  stop when a hook blocks one (§ (o)) — with `agent_id`, `agent_type`, `agent_transcript_path`
  and `cwd` in its input.
- The transcript at `agent_transcript_path` ends with an assistant record carrying `message.model`
  and `message.usage`, from which the agent's final context depth is read.
- `session_id` was not recorded.

**Consequence.** `hooks/dispatch-sensor.mjs` registers on `SubagentStop` for its depth sensing (decision D15,
`docs/decisions/README.md` 2026-10-07; its later `Stop` registration is § (p)'s): it is the one event that sees every agent, and it reads the
single transcript the input names. Because its input always carries `agent_type`/`agent_id`, the
subagent-origin guard § (f) describes for the workload sensor does not apply here. It also records
only when the input's `session_id` — Claude Code's common hook-input field, assumed to be the
parent session's `$CLAUDE_CODE_SESSION_ID` — has a `session` row in the run, which is unverified
until the on-device check: if the id differs, every row is silently dropped, and doctor's
`sensor-inactive` candidate is what surfaces it.

## (j) The hooks module: what a function hook sees and does

Stamp: verified against Claude Code 2.1.292 on 2026-10-07.

**What was tried.** Spikes on 2026-10-07 in the session scratchpad, outside the repo, against the
installed Claude Code (2.1.292) and an npm-installed 2.1.287: scratch plugins whose `hooks/hooks.json`
carried a `hooks` object and a `modules` array together, a plain `.mjs` module registering function
hooks, and `tests/mod/*.test.ts` files run by `claude plugin test .` from the plugin root (`CI=true`,
stdin from `/dev/null`, no `ANTHROPIC_API_KEY`, `HOME` an empty directory); capability spikes in live
sessions logging what each event carried; and the typings bundled with the CLI's plugin-authoring
skill for the rest.

**Exact result.**

- A `hooks.json` may hold `hooks` and `modules` together; `modules` is an array with exactly one
  path. Claude Code 2.1.271 and 2.1.292 both load it and run both kinds (SP1).
- `agentId` (bare lowercase hex) is on `tool.call`, `turn.step` and `turn.complete` for subagent
  loops and absent on the main loop; the `agent.spawn` result's `agentId` is the same id (SP2).
- `agent.spawn`'s `subagentType` is namespaced for plugin agents, `<plugin>:<name>` (SP3).
- `turn.step`, an async generator, yields per-request `usage` (input, output, cache read, cache
  creation) and `model`; `usage` may be `null` (SP2; the typings).
- `session.measure` fires for the main thread with an optional `context.percent` from 0 to 100 (SP2).
- Rewriting `text` on a `tool.call` result does not reach the model; appending to the result's
  `context` (a `string[]`) reaches a subagent's model. `{ deny }` on a subagent's `tool.call` reaches
  its model, which stops and reports the refusal (capability spikes).
- `$.session.version()` resolves `{ version, base, builtAt }`; `$.session.id()` and
  `$.session.cwd()` resolve Promises; `$.env.get` reads an environment variable named by a string
  literal; `CLAUDE_PLUGIN_ROOT` is not in a module's environment, and `import.meta.url` is the
  module's file URL; `$.process.run(['node', …], { stdin })` works; `$.fs.ancestors` accepts only
  `.md` names (capability spikes; the typings).
- `claude plugin test .` needs no auth and no network on 2.1.287 or 2.1.292, skips dot-directories
  and `node_modules`, exits 1 when a test fails, and hands a test's `options` to `register` as its
  `userConfig`; a module may import a sibling ES module by relative path, and a test a helper `.ts`.
- `claude plugin validate <path> --strict` lists a module's hooks, its gating hooks with or without
  `.catch`, and the engine calls it makes, as facts rather than warnings; a `CLAUDE.md` at the plugin
  root is a warning, which `--strict` fails.
- The loader refuses a module, under `claude plugin test`, `claude plugin validate` and a session
  alike, on two rules the bundled `reference.md` does not state (2.1.287, 2.1.292, 2.1.293): `$` may
  be passed only to a function declared at the top of the file — "$ is passed to "refresh", which is
  not a function declared at the top of this file" — and an event may be registered only once
  without a matcher — "on("tool.call") is registered twice without a matcher". A module keeps its
  per-load state in one object its `register` creates and hands to top-level helpers, and serves
  every behaviour on an event from one hook.

**Consequence.** `hooks/devcycle-mod.mjs` is a plain `.mjs` under `modules`, imports only node-free
leaves, derives its sink's path from `import.meta.url`, attaches its budget note to `context`, and
stays inert below the supported floor, `claudeCodeFloor` in `.github/claude-code/package.json`. Until
2026-12-24 that was 2.1.287, the first release of the API it is written against. devcycle's own
instructions file lives at `.claude/CLAUDE.md`. CI runs both strict validations and `claude plugin
test .` on 2.1.287 and 2.1.292. [Since 2026-11-25 CI reads the versions it tests from `.github/claude-code/package.json`; see `docs/decisions/README.md`.] Whether `allowManagedModsOnly` refuses the whole `hooks.json` or
only its `modules` cannot be checked without managed settings; doctor's `mod-inactive` candidate
reports the effect either way.

[Added 2026-10-16: the module also raises the `notify: terminal` lines `scripts/handoff-mark.mjs`
prints, through `$.ui.notify`, in any session, joined or not. A Bash-tool child has no controlling
terminal (`/dev/tty` opens with `ENXIO`), and writing the session's tty directly is denied by auto
mode's classifier, so the module is the one path to the terminal. `$.ui.notify` writes through the
user's `preferredNotifChannel`. Where a Claude Code build has no `$.ui.notify`, the relay does nothing; CI's two pinned versions lack the event, so `tests/mod/harness.ts` registers the handler only for `tests/mod/notify.test.ts`, which runs only where the CLI knows it.]
[2026-11-25: "CI's two pinned versions" are those of that date; `.github/claude-code/package.json` names the versions CI tests now.]
[2026-12-18: the module no longer attaches a budget note to `context`; the subagent budget was removed, see `docs/decisions/README.md`.]
[2026-12-24: every supported release (2.1.354 and later) has `$.ui.notify`, so `tests/mod/harness.ts` now registers the handler in every hooks test.]
[Added 2026-12-25, on Claude Code 2.1.358 with a Max login and no managed settings: what a `tool.check` hook sees and does in auto mode. Scratch-plugin sessions (`claude -p --permission-mode auto --debug-file`) each ran one Bash call. `next(e)` answered `ask` with only a `reason` for a command no rule covers, and the classifier then took 2.6 to 3.1 s; a hook that returned `allow` skipped it, in 5 to 28 ms, six sessions each. That `allow` also overrode the user's ask rule, the user's deny rule, and a `PreToolUse` hook's ask and deny, one session each. The ask rule's answer named `rule` and the hooks' answers `hook`; the type declarations add `setting` and `plugin`. The event does not carry the permission mode; `$.state.get({ plugin: "engine", key: "mode" })` gives it. So the module approves only an `ask` that names none of those four. Not measured: a session where the built-in mod guard loads.]

## (k) Headless `claude -p` as a driven session

Stamp: verified against Claude Code 2.1.294 on 2026-10-08.

**What was tried.** Headless probes on 2026-10-08 against the installed Claude Code (2.1.294),
model `claude-haiku-5-5`, in scratch repos outside this checkout, each saved as `stream-json`:
`claude -p "/devcycle:continue"` with and without a trailing `--drive x`; the same session under
`--permission-mode` `default`, `acceptEdits` and `auto`; a repo holding two state files; a
`depth-probe.mjs` call from inside the session; a foreground subagent dispatch timed to process exit;
and a main-thread `git stash` and `git reset --hard`, the stash once more under an explicit
`--allowedTools` allow. The raw output stays outside version control, under
`.devcycle/evidence/execution-drive/probes/` (`v2a` to `v9b`).

**Exact result.**

- `/devcycle:continue` expands under `-p` although the command sets
  `disable-model-invocation: true`. `system/init` lists `devcycle` 0.23.0 under `plugins`, and
  carries no `plugin_errors` key at all when there are none, rather than `[]` (v2a). Arguments reach
  the command as a trailing `ARGUMENTS: --drive x` line, since `continue.md` has no `$ARGUMENTS`
  placeholder (v2b).
- `AskUserQuestion` is absent from `tools` in every `-p` session, not only under
  `--permission-prompts none`. With two state files the session asked its question as plain result
  text and exited cleanly (result `duration_ms` 5434), guessing nothing (v3).
- `--permission-mode default` denied Bash (v2a, one denial). `acceptEdits` denied it too, because
  RTK's PreToolUse rewrite (`git status` → `rtk git status`) changes what an allow rule matches
  (v5a, two denials). `auto` ran with none (v5b).
- `CLAUDE_CODE_SESSION_ID` is set inside the session's Bash and equals `system/init`'s
  `session_id`, and `depth-probe.mjs` returns a band (v6) — `over-budget` at session start, because
  `src/core/pure/pricing.mjs` has no row for `claude-haiku-5-5` and its window is taken from
  `claude-haiku-4-5-20251001` (200k), while the result's `modelUsage` reports `contextWindow: 1000000`
  for it. (Since priced: `src/core/pure/pricing.mjs` has a `claude-haiku-5-5` row, 2026-12-19.)
- The session exited 0.83 s after its `result` event following a foreground subagent, and
  `SubagentStop` fired (v8).
- PreToolUse hooks enforce under `-p`, and a hook's deny beats an explicit `--allowedTools` allow:
  the main-thread stash was denied and listed in the result's `permission_denials` (v9b).
  PostToolUse and SubagentStop fire. A main-thread `git reset --hard` was not denied (v9): the
  guard then covered the main thread only for stash.
- Every saved `.jsonl` probe carries `rate_limit_event` lines with a `rate_limit_info.status` and
  `resetsAt`.

**Consequence.** `src/execute/drive-execution.mjs` runs each wave as
`claude -p "/devcycle:continue --drive <state>"` with `--permission-mode auto`,
`--output-format stream-json`, `--verbose` and an explicit `--model`. It treats an absent
`plugin_errors` as none, reads a usage limit from a rejected `rate_limit_event` before the result
text, counts the result's `permission_denials` as guard denials, and learns that a driven session
needs the user only from `.devcycle/drive-stop.json` — never from a missing tool or from prose.
While a driver's lock is live the guard also denies branch-moving git on the main thread
(`docs/decisions/README.md`, 2026-10-08).

[Added 2026-12-27, from the `settings-reference`, `env-vars` and `monitoring-usage` docs pages, not
probed, on tracing a headless session: a settings file's `env` replaces the value inherited from the
shell, and `--settings` outranks the user's and the project's files. Project and local settings cannot
set the telemetry export variables, `ENABLE_BETA_TRACING_DETAILED` or `BETA_TRACING_ENDPOINT`. With
that pair set, logs and traces go to `BETA_TRACING_ENDPOINT`; without it
`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` wins over the generic endpoint. Claude Code hands no `OTEL_*`
variable to its subprocesses. `scripts/cycle-bench.mjs` therefore puts its tracing variables in each
traced session's `--settings` `env`. Managed settings, or an Enterprise Admin Console collector, that
decide where logs or traces go still outrank them and remove a developer-set `BETA_TRACING_ENDPOINT`.
Not verified by a real session: that the `--settings` `env` keeps the spans on this machine against a
user settings `env`. To check it (paid), set `env.OTEL_EXPORTER_OTLP_ENDPOINT` and
`env.BETA_TRACING_ENDPOINT` in the user settings to a second local port, run
`cycle-bench.mjs overhead --pairs 1` and see which collector receives spans.]

## (l) What a stop can reach: `Stop`, `background_tasks`, `TaskStop` and a deny

Stamp: verified against Claude Code 2.1.314 on 2026-10-30.

**What was tried.** Headless `claude -p` probes on 2026-10-30 against Claude Code 2.1.314, each with a
capture hook on every event and a plugin holding a deny-all `PreToolUse` guard, under
`--allowedTools` and with no bypass flag.

**Exact result.**

- A plugin `Stop` hook fires, and the matcher `"*"` matched `ToolSearch`, `TaskStop`, `Agent`, `Monitor`,
  `Bash` and an MCP tool. `AskUserQuestion` is not in the `-p` tool list, so that match is unverified.
  `claude plugin validate` also passed a hook event renamed to a name that does not exist, so only a
  real firing proves an event name.
  [Added 2026-12-02, Claude Code 2.1.334: `claude plugin validate <dir> --strict` rejects an unknown
  hook event — exit 1 on a scratch plugin registering `NotARealEvent`, "unknown hook event; entry
  ignored at runtime". Without `--strict` the same plugin still passes with that warning (exit 0),
  so the older non-strict result stands.]
- `Stop` and `SubagentStop` carry `background_tasks`, listing shells and subagents with `id`, `type`
  and `status` and no pid. A Monitor is never listed: `Stop` reported `[]` with one running. `Stop`
  fires once per wake-up under `-p`, and `SubagentStop`'s array lists the stopping subagent as running.
- Ids come from `PostToolUse`: `tool_response.agentId` for `Agent` (with `status: "async_launched"`
  for a background launch), `backgroundTaskId` for `Bash`, `taskId` for `Monitor`. `TaskStop` with
  `{"task_id": "<id>"}` stopped a background subagent and a background shell; on a Monitor it was not run.
- `SubagentStop` does not fire for a subagent ended by `TaskStop`.
- A subagent's hook input carries the parent's `session_id` plus `agent_id` and `agent_type`, and that
  id equals `$CLAUDE_CODE_SESSION_ID` in both the main thread and the subagent. This settles what
  § (i) left unverified. `--resume` keeps the id; `/clear` could not be tried headless.
- A denied subagent ended within one model turn, and the parent saw a normal `completed` carrying its
  prose. A deny gates only the next call: one inside a long tool call runs until that call returns.
- `TaskStop` is deferred, yet a direct call with no `ToolSearch` worked. A deny-all guard blocks
  that `ToolSearch` unless it is exempted; whether an interactive session with many MCP tools behaves
  the same is unverified.
- The hooks module's `$.agent` has no stop. `$.turn.abort` and `$.tool.call` exist and were not run.

**Consequence.** `hooks/stop-guard.mjs` exempts `TaskStop`, the exact `select:TaskStop` search and a plain
`scripts/stop-cycle.mjs` run, and `commands/stop.md` states the literal `TaskStop` input.
`hooks/process-sensor.mjs` takes ids from `PostToolUse` and treats `Stop`'s array as complete for
shells and subagents only. `scripts/stop-cycle.mjs` stamps a `TaskStop`-ed subagent's dispatch itself,
since no `SubagentStop` will, and reports a Monitor's stop as unconfirmed.

[Added 2026-12-24, from the changelog and not probed: 2.1.329 changed `Stop` and `SubagentStop` to
list a Monitor's script in `background_tasks` as `monitor`, not `shell`, so the statement above that
a Monitor is never listed can no longer be relied on.]

[Added 2026-12-30, probed on Claude Code 2.1.358: `Stop` listed a running Monitor with
`type: monitor` and the id `PostToolUse` had given, and `[]` once its command had ended. A Monitor
missing from the array is therefore retired like a shell. Whether `Stop` lists a workflow was not
probed.]

## (m) What a plugin update does to a running cycle

Stamp: verified against Claude Code 2.1.316 on 2026-10-31.

Measured on Claude Code 2.1.316 against throwaway `CLAUDE_CONFIG_DIR` directories with no login. A probe plugin was installed with stored options, then updated to a version whose manifest dropped one key and added another.

| Question | Result |
| --- | --- |
| Does an update keep a removed key's stored value? | Yes. `settings.json` still held it under `pluginConfigs[<id>].options` after the update. |
| Does an update delete the old cache directory? | No. Both versions stayed on disk and the old one gained `.orphaned_at`. When it gets pruned was not measured. |
| Does a session pick up an update live? | The CLI reports "Restart to apply changes", so a running session keeps its code. |
| Does `claude plugin list --json` expose load failures? | Yes. A failed plugin carries `errors` and `errorDetails`; a healthy one has neither. The command exits 0 either way, so the exit code proves nothing. |
| Does a fresh install of devcycle load with no model? | Yes, after adding `./` and `anthropics/claude-plugins-official` as marketplaces. Adding the latter installed the superpowers dependency. |

A scan of real `.devcycle/` directories also found ledgers with event lines and no `Plan:` header, a `Plan:` header without the backticks the reader needs, and hand-written event-shaped lines the parser rejects in about a fifth of this repo's archived ledgers. Those shapes are format 0 (`references/resume.md` § The format row).

Two limits follow. A dispatched brief can name an absolute versioned cache path, which keeps working until Claude Code prunes the old directory and then fails loudly. And a session already open on old code can write old-format lines after a newer session migrated the files, until it next resumes and stops on the "newer" check, so migrated readers stay tolerant of the previous format's lines.

## (n) What leaks a background helper, and what can see a leak

Stamp: verified against Claude Code 2.1.316 on 2026-10-31.

Measured on Claude Code 2.1.316 under a zsh login shell on macOS, 2026-10-31 (#395).

| Question | Result |
| --- | --- |
| Does `kill $(jobs -p)` clean up? | Not under zsh, where the substitution is empty and the helpers survive. Under bash it kills them. |
| Does `kill $pids` on an accumulated string? | Not under zsh, which does not word-split: `illegal pid`, both alive. |
| Does an array? | A syntax error under dash (exit 2). |
| Does `trap 'kill 0' EXIT`? | It kills the helpers, signals the shell too (status -15 from a parent), and reaches anything sharing the group. |
| Is `timeout` available? | Not on a stock macOS PATH. |
| Does `set --; work & set -- "$@" $!; trap 'kill "$@" 2>/dev/null' EXIT` clean up? | Yes on exit or error: exit 0 and nothing alive, under zsh, bash, dash and sh, when `work` is one command. A `( a; b )` group or a loop leaves its running child alive until that child ends. A signalled shell is not covered: SIGTERM skips the `EXIT` trap under zsh and dash, so the helper stays alive (bash cleans up). |
| Can a leak be tied to its session? | Not reliably. The session id reaches `ps -E` only for non-platform binaries (`node`, not `sleep` or `zsh`). |
| What does a leftover look like? | Each Bash call has its own process group, led by its shell. A leftover keeps that group id after the leader exits, with parent PID 1 and no terminal. With two deliberate leaks the signature matched four of 495 processes: both loops at about 98% CPU, and two idle helpers at 0%. |
| Does PostToolUse `additionalContext` from a plugin hook reach the model? | Yes. A headless `claude -p` session printed a random token only the hook held. |

## (o) A blocked `SubagentStop` holds the subagent

Stamp: verified against Claude Code 2.1.318 on 2026-11-05.

**What was tried.** A spike on 2026-11-05 against Claude Code 2.1.318 (#404): `claude -p --plugin-dir` with a throwaway agent that backgrounds `sh -c 'sleep 30; echo done > report.md'` and ends its turn, under no hook, a hook that blocks once (`!stop_hook_active`), and a hook that blocks while `report.md` is missing, at most five times per `agent_id`.

**Exact result.**

| Run | Outcome |
| --- | --- |
| No hook | The subagent returned after about 4 s; `report.md` was never written. |
| Block iff `!stop_hook_active` | One block; the agent's first wait was denied; the second stop had `stop_hook_active: true` and was released with no report. |
| Block while the report is missing | One or two blocks; the background shell stayed alive, its completion notification arrived mid-held-turn, and the agent saw the report (41–55 s). |

- A `SubagentStop` hook answering `{"decision":"block","reason":…}` keeps the subagent running in the same context; its background shell stays alive (`background_tasks[].status: "running"` at the block).
- `stop_hook_active` is true on every stop after the first block, so a guard on it alone allows exactly one hold.
- The input carries `background_tasks` (`id`, `type`, `status`, `description`, `command`) and `last_assistant_message`, besides `agent_id`, `agent_type`, `agent_transcript_path` and `stop_hook_active`.
- Every `SubagentStop` hook fires on a blocked stop too.
- A blocked stop does not set `.meta.json`'s `finished`; after a block the transcript's last message record is a `user` record with `isMeta: true` carrying the hook's feedback.

**Consequence.** `hooks/dispatch-sensor.mjs` is the one `SubagentStop` handler, so nothing marks ended a stop it held: it holds an implementer whose owed report is missing, counting holds on the dispatch record (cap 3) rather than trusting `stop_hook_active`, and `src/execute/dispatch-health.mjs` reads a hold newer than the transcript's last record as in flight for a minute. The CI-pinned versions (2.1.287, 2.1.292) [those were CI's versions on that date; `.github/claude-code/package.json` names today's] are assumed to honour the block; where one does not, the agent ends, the `heldAt` grace lapses and the transcript classifier records the death as before.

[Added 2026-12-24, from the changelog and not probed: 2.1.353 fixed a `SubagentStop` block having no
effect on a subagent that reports through `SubagentHandback`, which it now holds up to
`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` times.]

## (p) Headless `-p` stops background subagents 10 minutes after the last turn

Stamp: verified against Claude Code 2.1.322 on 2026-11-12.

**What was tried.** A spike on 2026-11-12 against Claude Code 2.1.322 (#404), with the driver's flags
(`claude -p --permission-mode auto --output-format stream-json --verbose`) in scratch repos under
`/private/tmp/devcycle-tests`. The coordinator dispatched one background subagent that ran
`node work.mjs 590`, then `node work.mjs 120 --done`, about 710 s in all, and the probes varied only
what the coordinator did next. A standalone `sleep 590` is refused by Claude Code ("Blocked:
standalone sleep"), so the work is a Node script. The raw output stays outside version control,
under `.devcycle/evidence/unattended-stalls/spike/`.

**Exact result.**

| Probe | Coordinator | Outcome |
| --- | --- | --- |
| P0 | Ends its turn. | The turn ended at +6.5 s. At +607 s the subagent was `killed` and stderr read "Background tasks still running 10m after the last turn (subagent …); stopping them. Set CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0 to wait indefinitely". Exit 0 at +608 s, and the subagent's `done.txt` was never written. |
| P1 | Loops a foreground `node wait.mjs` of at most 580 s per call. | It survived past 600 s and `done.txt` was written. After the wait returned, the completion notification arrived and the result carried the subagent's final reply. Exit at +733 s. |
| P2 | Ends its turn, and a project `Stop` hook blocks while `done.txt` is missing and a token variable is set. | `Stop` fired at +6.5 s with `background_tasks` listing the running subagent, and the hook saw the session's token variable. The block reason arrived as "Stop hook feedback", and the coordinator stayed in its turn running the wait. It survived past 600 s, received the final reply, and exited at +733 s. |

- The exit is a platform ceiling, 10 minutes after the last turn, named in stderr and set by
  `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS`.
- A turn inside a foreground Bash call is not ended by it, and notifications reach the coordinator
  once the call returns.
- A `Stop` block under `-p` keeps the session in its turn, and a hook inherits the session's
  environment.

**Consequence.** Three layers keep a driven session's dispatches alive.
`src/execute/drive-execution.mjs` sets `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` for each driven
session. A driven coordinator waits inside its turn with `dispatch-health.mjs --wait`
(`playbooks/executing-waves.md` § Per-task cycle). `hooks/dispatch-sensor.mjs` blocks the driven
session's `Stop` while a dispatch still works or a verdict step is still proving
(`src/execute/dispatch-health.mjs` `holdTurnEnd`). Each layer covers the others' failure: a Claude Code
without the variable, a coordinator that ends its turn anyway, and a hold that releases on a dead or
quiet dispatch.

[Added 2026-12-24, from the changelog and not probed: 2.1.354 fixed `claude -p` stopping background
subagents and workflows after the default 10 minutes while a scheduled wakeup still kept the run
open.]

## (q) A hook-rewritten Bash call gets no auto-mode verdict

Stamp: verified against Claude Code 2.1.358 on 2026-12-24.

**What was tried.** About 60 transcripts from 2026-11-05 to 2026-11-12 under `--permission-mode auto`,
read for #432, with the user's RTK `PreToolUse` hook (`rtk hook claude`) rewriting Bash commands, for
example `grep` to `rtk grep`. Reproduced live on 2026-11-12 against Claude Code 2.1.322. The
evidence stays outside version control, in `.devcycle/diagnosis.md` § 2.

**Exact result.**

- A rewritten call is refused with "gave no verdict for Bash: a hook changed this call's input after
  auto mode reviewed it, so the review does not cover what would run. This is not a judgment that
  the action is unsafe."
- Every other call in the same response fails with it, as "another call in this response was changed
  by a hook after auto mode reviewed it". That reached on-device `javascript_tool`, `navigate` and
  `tabs_create_mcp` calls, which looked like denials of the browser work and were not.
- Each call passed when it was reissued once, verbatim, in a response of its own. No hard denial with
  a `Reason:` was found on these shapes.
- An allow rule cannot help, because it matches the input before the rewrite (§ (k), v5a).
  One rewrite also broke its command: `rtk grep` rejected the flag set it was given.

**Consequence.** `references/delegation.md` § One Bash call per response owns the rule. On
every version a response that holds a `Bash` call holds no other tool call, and a call refused this
way is reissued once, alone, as the refusal directs.
`playbooks/executing-waves.md` and `agents/on-device-driver.md` point to it.

**2026-12-18.** Two refusal kinds coexist in the same Claude Code versions (verified: a scan of the
session transcripts, about 290 sessions carry both texts). A direct refusal, on the rewritten call, quotes the hook's
input: "The hook produced this input: {…}. In your next response, issue the Bash call once more with
exactly that input". A collateral refusal, on every other call in that response, quotes nothing: "another
call in this response was changed after auto mode reviewed it … Issue the Bash call again in a response
of its own, exactly as this conversation records it". So the reissue follows the refusal's own
instruction, and whether a verbatim reissue is rewritten again is unproven: 3 of the 34 reissues were
refused again, and the cause was not separated (verified: `.devcycle/diagnosis.md` § 1). The main-thread
scan of 2026-12-11 to 2026-12-18 found 106 refusals in 64 sessions, 55 of them collateral from parallel
Bash calls (verified: transcript scan in `.devcycle/diagnosis.md`).

**2026-12-19.** The refusal looked fixed, and was back within days (2026-12-24, below).
The Claude Code changelog lists 2.1.340 (2026-12-08), "Fixed
auto mode refusing many actions that one of your hooks had changed", and 2.1.353 (2026-12-18),
"Fixed auto mode refusing a tool call once, so that Claude had to send it again, after a hook
changed that call or an earlier one in the same reply" (https://code.claude.com/docs/en/changelog).
The hooks reference, § PreToolUse `updatedInput` in auto mode, says a `command` hook in settings or a
plugin's hooks file can change Bash, PowerShell, Monitor, Edit, Write and NotebookEdit calls without
this denial, though it "can still appear, such as when any hook changed an earlier call in the same
Claude response or a Bash command asks to run outside the sandbox"
(https://code.claude.com/docs/en/hooks). Probe: each `PreToolUse` hook in `hooks/hooks.json` whose
matcher matches Bash (`block-destructive-git.mjs`, `stop-guard.mjs`) was fed 10 Bash commands as the
main thread and as `devcycle:implementer`; none of the 40 answers carried `updatedInput` (the git
guard denied only the stash command), while RTK 0.43.0's `rtk hook claude` rewrote 18 of 20, and the
hooks module's one `tool.call` hook passes every call to `next` unchanged. Scan: error tool results
carrying either refusal text in `~/.claude/projects` transcripts modified since 2026-12-05 show
refusals on every Claude Code version from 2.1.336 to 2.1.352 (2.1.352: 56 of 214 transcripts) and
none on 2.1.353 (0 of 91), RTK active throughout; that is one day of 2.1.353 data. So no devcycle
hook rewrites Bash input, the session-start notice (`hooks/rewrite-hook-notice.mjs`, #630) was
retired, and #620 closed. The rule was limited to versions before 2.1.353, which was wrong.

**2026-12-24.** The refusal is back (#715). Error tool results carrying a refusal text in this repo's
transcripts modified since 2026-12-19, RTK active, counted on 2026-12-24:

| Claude Code | Transcripts | Bash calls | Refused calls | Transcripts with a refusal | Rewritten call itself | Other call in the response |
| --- | --- | --- | --- | --- | --- | --- |
| 2.1.353 | 373 | 9,161 | 2 | 2 | 2 | 0 |
| 2.1.357 | 202 | about 5,950 | 51 | 36 | 38 | 13 |
| 2.1.358 | 106 | about 1,470 | 5 | 4 | 4 | 1 |

A transcript that spans two versions counts under both. A second scan the same day, with a script of its own, found
the same 51 on 2.1.357. The rewritten call's refusal now has two wordings: the one above, and "Auto mode flagged this
Bash call as written, and a hook then changed it, so nothing has reviewed what would run" (6 of the 49 refused
rewritten calls that scan found on 2.1.357 and 2.1.358; it ran later than the table's count, so it holds more 2.1.358
refusals). Not every rewritten call is refused, and what decides it is not established. The changelog entries for
2.1.354 to 2.1.358 do not mention the refusal.

**2026-12-31.** The rule changed (#870), and the Consequence above no longer holds. Calls that need
nothing from each other may stand beside a `Bash` call; a call that needs another's result and an
agent start still may not, and a refused call is sent again once (`references/delegation.md` § One
Bash call per response owns the rule). A recount of this repo's transcripts since 2026-12-24, counted
once: 11,764 of 33,496 responses with a `Bash` call also held other calls, and 419 of the 31,117
calls in them were refused, 135 of those only for standing beside a rewritten one. None of 21,732
lone `Bash` calls was refused.

## (r) Driving headless planning through its gates

Stamp: verified against Claude Code 2.1.328 on 2026-11-19.

**What was tried.** A spike on 2026-11-19 against Claude Code 2.1.328 (#449), model `claude-haiku-5-5`,
in a scratch repo outside this checkout holding a one-paragraph spec with an open point: a probe
plugin rendering one `${user_config.*}` value under `--plugin-dir`, with and without `--settings`;
`claude -p "/devcycle:cycle …" --plugin-dir <checkout>` under the driver's flags, `DEVCYCLE_RUNS_DIR`
pointed at a scratch directory and an `enabledPlugins` override; the same session resumed with
`--resume <session_id>` and the gate answers as its prompt; then `claude -p "/devcycle:continue"`.
The raw output stayed outside version control.

**Exact result.**

- `--settings '{"pluginConfigs":{"<name>@inline":{"options":{…}}}}'` renders the configured value in
  a `--plugin-dir` load's command text, where § (h) found only literal placeholders without it.
  The installed copy loads beside the checkout unless the same override disables it.
- `AskUserQuestion` is still absent from `-p` tools: `/devcycle:cycle` asked its triage gate, and
  the spec's open point, as plain result text and exited with `handoff: pending`.
- `--resume <session_id>` with the answers as the prompt continued the same session id: it recorded
  triage, planned, ran plan-check and `plan-stats.mjs`, and wrote `stage: execution` with
  `handoff: ready`.
- `/devcycle:continue` with `executionMode=manual` walked the wave in the session, cut a branch,
  committed and handed off at branch review; two auto-mode denials on reads into the `--plugin-dir`
  checkout did not stop it.
- The run record went only to `DEVCYCLE_RUNS_DIR`; transcripts went to the projects directory named
  after the scratch repo's path, subagents under `<session id>/subagents/`. Doctor's Planning
  breakdown read a copy of both.

**Consequence.** `src/plan/plan-bench.mjs` replays a spec with the arm under test in a `--settings`
`pluginConfigs` override, answers each gate from the entry's answer file by resuming the session,
and scores what it collected with doctor's own rubric (`docs/playbooks/planning-waves/README.md`
§ Benchmarking planning strategies).

[Added 2026-12-27, from the `agent-sdk/cost-tracking` and `headless` docs pages and the profiling runs
of 2026-12-26 on 2.1.358, not probed here: a resumed session's `total_cost_usd` counts its earlier
runs' spend too (from 2.1.277), and in those runs `duration_api_ms` grew the same way.
`--max-budget-usd` counts only the call's own spend. The totals are saved when a process exits
normally, so a leg that dies leaves none of its spend behind. `src/plan/plan-bench-pass.mjs` therefore
counts a resumed leg as what the total grew by and caps it at what is left of the budget.]

## (s) Subagent model and effort under a driven session

Stamp: verified against Claude Code 2.1.332 on 2026-11-26.

**What was tried.** A probe on 2026-11-26 against Claude Code 2.1.332 (#456), coordinator
`--model claude-sonnet-5-5`, in a scratch directory outside this checkout holding one project agent
with `effort: low` and no `model:`, under `--setting-sources project --strict-mcp-config --permission-mode auto`.
Three runs: `CLAUDE_CODE_EFFORT_LEVEL=high` with `--effort high`; `--effort high` alone; and `--effort`
at `low`, `medium`, `xhigh` and `max` with no tools. Each dispatched that agent, a `general-purpose`
agent with `model: "haiku"` and no effort key, and an Agent call naming a full model id. Effort was read
from each assistant record's `effort` field. Total cost $0.25.

**Exact result.**

- The Agent tool's `model` takes a family alias only (`sonnet`, `opus`, `haiku`, `fable`); a full id is
  an `InputValidationError`.
- With `CLAUDE_CODE_EFFORT_LEVEL` exported, every subagent ran at that level, its `effort:` frontmatter
  included.
- Without it, the `effort: low` frontmatter held, and a subagent with no effort key ran at `medium`
  under a `high` coordinator (assumption: the model's default), not at the session's `--effort`.
- The coordinator's own effort held from `--effort` alone, and a Sonnet coordinator accepted every
  level a `drive:` row can carry.

**Consequence.** `scripts/model-policy.mjs` hands the Agent tool the family alias and keeps each
dispatch under the ceiling by family rank, so an opt-in on an id older than its family's newest is
a known limit. The driver keeps exporting `CLAUDE_CODE_EFFORT_LEVEL`: no devcycle agent carries an
effort key, so dropping it would move every subagent to the model default. It removes
`CLAUDE_CODE_SUBAGENT_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` and `CLAUDE_CODE_SUBAGENT_EFFORT` from a
driven session's environment, so a configured default cannot reroute a resolved dispatch
(`docs/playbooks/executing-waves/unattended.md` § What the driver does).

[Superseded 2026-12-04: the driver no longer exports `CLAUDE_CODE_EFFORT_LEVEL` — see the
decision log, `docs/decisions/README.md`.]

## (t) Shell commands that only read wait for a permission review

Stamp: verified against Claude Code 2.1.358 on 2026-12-28.

**What was tried.** The `claude_code.tool.blocked_on_user` spans of three full benchmark runs of
2026-12-26 and 2026-12-27 (#763's ticket, devcycle 0.41.9, auto mode, the user's RTK hook active),
joined to the shell commands in the transcripts by tool use id (#823). A command counts as reading
only when every part of it is a read-only program and it runs no `node` and writes no file.

**Exact result.**

| Run | Shell calls | Summed wait, min | Reads only | Their wait, min |
| --- | --- | --- | --- | --- |
| full-1 | 679 | 13.3 | 259 | 6.3 |
| full-2c | 591 | 14.9 | 237 | 8.3 |
| full-3 | 691 | 18.3 | 260 | 9.4 |

- 466 of the 756 reading calls waited 100 ms or more, at a median of 2.7 s; the others waited a few
  milliseconds. Neither the shape of the command nor an RTK rewrite separates the two groups.
- 224 of the 756 only printed files, and they waited 6.5 minutes. 508 also searched or called git,
  which `Read` cannot replace, and 24 did neither, such as `ls`, and did not wait.
- 7 of 226 `Read` calls waited 100 ms or more (3%, against 62% of the reading shell calls), 3.8 s at most.
- No agent that has Bash made a `Grep` call in these runs.

The docs say read-only shell commands wait for server-side review (the `read-only-shell-review` row of
`references/platform-sources.md` § Facts). That this review caused each wait is an assumption: the spans
carry no classifier verdict.

**Consequence.** `references/delegation.md` § Read discipline prefers `Read`. Nothing enforces it and
nothing approves these commands early (`docs/decisions/README.md`, 2026-12-28 — Shell reads keep their
permission review).

## (u) A hook can hand a command its settings

Stamp: verified against Claude Code 2.1.358 on 2026-12-31.

**What was tried.** Whether one hook could resolve the settings, so that the entry commands no longer each carry the
resolver call (#601). A throwaway plugin with three options (one set, one unset with a declared default, one unset
without) was loaded with `--plugin-dir` in `claude -p`, against a local stand-in for the API that recorded each request.
Its hooks printed their `CLAUDE_PLUGIN_OPTION_*` variables as `additionalContext`. No model ran.

**Exact result.**

- `UserPromptExpansion`, matched on the command's name, fires when the command is typed. `PreToolUse` and
  `PostToolUse` on `Skill` fire when the model starts it.
- Each of these hooks had the variable of the option that was set, and none for the two that were not.
- What each hook returned reached the model's request beside the command's text.
- A `!` command inside the command's text had none of the variables.

**Not tried.** The oldest supported version, a marketplace install, a value changed during a session, and a session
whose hooks are disabled, which would get no settings line.

**Consequence.** It is possible, and the commands keep their resolver call: without hooks they would need a second way
to the settings (`docs/decisions/README.md`, 2026-12-31 — The last copies of #601).
