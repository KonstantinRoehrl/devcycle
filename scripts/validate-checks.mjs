// Owns validate's checks, one function each, and the context they share. A module with no CLI:
// scripts/validate.mjs is its importer and runs it, and still holds the checks numbered 15 onward.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { SEMVER_RE, cmpSemver } from "./semver.mjs";
import { validate as validateRecord, validateCulprit, subSchemaFor } from "./run-record.mjs";
import { ROSTER } from "./resolve-knobs.mjs";
import { referenceReadErrors, SECTION_READ, SEP, unparsedSectionReads } from "./citation-grammar.mjs";
import { sectionText } from "./md-sections.mjs";
import { measureBudgets, lineCount, SURFACE_DIRS } from "./budget-decisions.mjs";
import { DECISIONS_DOC } from "./doc-paths.mjs";

export const BUDGET_PATH = "tests/fixtures/surface-budget.json";
const DESCRIPTION_BUDGET_TOTAL = 6000; // chars; source: docs/platform-notes.md
// Check 9 prints a notice, never a failure, for a command or playbook fewer than this many lines
// under its ceiling, so the next edit's growth is seen before it fails.
const NEAR_CEILING_LINES = 5;
const SKIP = new Set([".git", "node_modules"]);
const STATE_HEADER = "# devcycle state";

// What the checkout tracks under `root`, plus the new files it would track: the forward-slashed
// repo-relative paths `git ls-files` prints, or `null` when git cannot list them (not a checkout, or no
// git). A walk reads this list so a gitignored draft is not validated; `null` falls back to the
// filesystem walk.
export function trackedFiles(root) {
  const listed = spawnSync("git", ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (listed.status !== 0) return null;
  return [...new Set(listed.stdout.split("\0").filter(Boolean))];
}

// Everything two or more checks share, computed once on first use. A check reads the tree through
// `root` and these members, never through the working directory.
export function buildContext(root) {
  const errors = [];
  const notices = [];
  const report = [];
  const lazy = (compute) => {
    let cell;
    return () => (cell ??= { value: compute() }).value;
  };
  const rel = (p) => relative(root, p).split(sep).join("/");

  // Every walk reads what the checkout tracks (and would track) when the root is one, and the
  // filesystem otherwise, so a fixture tree that is not a repository still validates.
  const tracked = lazy(() => trackedFiles(root));
  function* walk(dir) {
    const list = tracked();
    if (list) {
      const prefix = relative(root, dir).split(sep).join("/");
      for (const path of list) {
        if (prefix && !path.startsWith(`${prefix}/`)) continue;
        const p = join(root, path);
        if (statSync(p, { throwIfNoEntry: false })?.isFile()) yield p;
      }
      return;
    }
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name)) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) yield* walk(p);
      else yield p;
    }
  }

  // Commands and skills carry frontmatter and spend the description budget. Playbooks are loaded
  // by path and appear in no roster, so they carry no frontmatter and consume none.
  function frontmatter(path) {
    const text = readFileSync(path, "utf8");
    const m = text.match(/^---\n([\s\S]*?)\n---/);
    if (!m) return null;
    const fm = {};
    for (const line of m[1].split("\n")) {
      const kv = line.match(/^([a-zA-Z-]+):\s*(.*)$/);
      if (kv) fm[kv[1]] = kv[2].trim();
    }
    return fm;
  }

  // skills/<id>/SKILL.md: standalone helpers only (docs/decisions/README.md, 2026-11-22). Check 7 owns
  // their shape; every check that iterates commands iterates these too.
  const skillsDir = join(root, "skills");
  const skillPath = (id) => `skills/${id}/SKILL.md`;
  // Flat listing of the .md files directly under a surface directory.
  const namesIn = (dir) =>
    existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((f) => f.endsWith(".md")) : [];

  const ctx = {
    root,
    errors,
    notices,
    report,
    fail: (message) => {
      errors.push(message);
    },
    notice: (message) => {
      notices.push(message);
    },
    rel,
    walk,
    frontmatter,
    skillsDir,
    skillPath,
    namesIn,
    // Counted the way `wc -l` counts: a file's closing newline terminates its last line.
    lines: (p) => lineCount(readFileSync(p, "utf8")),
    workflowsDir: join(root, ".github/workflows"),
  };

  const shared = {
    // `error` is the parse failure's message, null when plugin.json read; `plugin` is what later checks
    // read, an empty object when it did not.
    manifest: lazy(() => {
      try {
        return { parsed: JSON.parse(readFileSync(join(root, ".claude-plugin/plugin.json"), "utf8")), error: null };
      } catch (e) {
        return { parsed: undefined, error: e.message };
      }
    }),
    plugin: () => ctx.manifest.parsed ?? {},
    skillIds: lazy(() =>
      existsSync(skillsDir)
        ? readdirSync(skillsDir).filter((id) => statSync(join(skillsDir, id)).isDirectory() && existsSync(join(skillsDir, id, "SKILL.md")))
        : []
    ),
    // These are the files Claude loads at runtime (playbooks, commands, agents, references and
    // skills); docs/ and DESIGN.md are prose about the plugin and legitimately carry
    // `<name>`-style placeholders.
    surface: lazy(() =>
      SURFACE_DIRS.flatMap((d) => (existsSync(join(root, d)) ? [...walk(join(root, d))].filter((p) => p.endsWith(".md")) : []))
    ),
    surfaceTexts: lazy(() => new Map(ctx.surface.map((p) => [p, readFileSync(p, "utf8")]))),
    // The stage enum's single source of truth: `- stage: <a|b|c>` in commands/cycle.md.
    stages: lazy(() => {
      const cyclePath = join(root, "commands/cycle.md");
      return new Set(
        (existsSync(cyclePath) ? readFileSync(cyclePath, "utf8").match(/stage:\s*<([a-z|-]+)>/)?.[1] : "")?.split("|") ?? []
      );
    }),
    // `null` means the knob list could not be read — check 2 reports that, never skips it.
    knobs: lazy(() => {
      const userConfig = ctx.plugin.userConfig;
      return userConfig && typeof userConfig === "object" && !Array.isArray(userConfig) ? new Set(Object.keys(userConfig)) : null;
    }),
    // `parsed` tracks whether a usable baseline survived, for check 14's reason: a `budgets === null`
    // sentinel cannot tell "parse failed" from a file whose whole content legally parses to `null` —
    // and a falsy `budgets` skips every guard that reads it, leaving the budget unenforced at exit 0.
    // `problems` are the failures reading it, in the order check 9 reports them.
    budgetBaseline: lazy(() => {
      const problems = [];
      let budgets, parsed = true;
      const budgetFile = join(root, BUDGET_PATH);
      if (!existsSync(budgetFile)) {
        problems.push(`${BUDGET_PATH}: missing — the line budgets have no baseline, so no growth could be reviewed`);
        parsed = false;
      } else {
        try {
          budgets = JSON.parse(readFileSync(budgetFile, "utf8"));
        } catch (e) {
          parsed = false;
          problems.push(`${BUDGET_PATH}: not valid JSON — ${e.message}`);
        }
        if (parsed && (typeof budgets !== "object" || budgets === null || Array.isArray(budgets))) {
          problems.push(`${BUDGET_PATH}: must be a JSON object carrying the line budgets, got ${JSON.stringify(budgets)}`);
          parsed = false;
        }
      }
      return { budgets, parsed, problems };
    }),
    // The one measurement checks 9 and 15 share; check 15 reads its closures from it too.
    measured: lazy(() => measureBudgets(root)),
    // The state file's declared shape: every fenced `# devcycle state` block of references/resume.md, the
    // first one's text, and the field names it lists. Check 12 holds it to its fixture, check 29 to the
    // format contract.
    stateDeclaration: lazy(() => {
      const resumePath = join(root, "references/resume.md");
      // Take the whole fenced block the header opens, not a run of consecutive `- ` lines: a run
      // stops dead at the first line that is not a field — a blank line, a comment, an inserted
      // note — and every field after that point would silently vanish from the check, which would
      // then pass while the fixture had genuinely drifted.
      const blocks = existsSync(resumePath)
        ? [...readFileSync(resumePath, "utf8").matchAll(new RegExp("```[a-z]*\\n" + STATE_HEADER + "\\n[\\s\\S]*?```", "gm"))]
        : [];
      const template = blocks[0]?.[0] ?? "";
      return {
        exists: existsSync(resumePath),
        blocks,
        template,
        fields: [...template.matchAll(/^- ([A-Za-z][A-Za-z0-9_-]*):/gm)].map((m) => m[1]),
      };
    }),
    // Read once for check 15's retired-reference rule; null when the log is missing, which means no `retired` lines.
    decisionsText: lazy(() => {
      const path = join(root, DECISIONS_DOC);
      return existsSync(path) ? readFileSync(path, "utf8") : null;
    }),
  };
  for (const [name, get] of Object.entries(shared)) Object.defineProperty(ctx, name, { get, enumerable: true });
  return ctx;
}

// Checks 1 to 4d read each surface file once, with a per-file dedupe, so a file naming the same bad
// token twice reports it once. Each is registered under its own id; a run that selects several walks
// the files once, so the failures keep their file-by-file order.
const SURFACE_FILE_CHECKS = [
  {
    id: "1",
    title: "a backticked stage: value names a stage in commands/cycle.md's enum",
    run({ rel, stages }, p, text, once) {

      // 1. A backticked `stage: <value>` must name a stage in the enum. Anchored on
      //    the backticks: prose like "the pipeline's last stage: resolve …" is not a
      //    reference, and a bare `stage:` names the state-file field, not a value.
      for (const [, value] of text.matchAll(/`stage:[ ]+([^`]+)`/g)) {
        const stage = value.trim();
        if (!stages.size) once(`stage:${stage}`, `${rel(p)}: \`stage: ${stage}\` unverifiable — no stage enum in commands/cycle.md`);
        else if (!stages.has(stage)) once(`stage:${stage}`, `${rel(p)}: unknown stage \`stage: ${stage}\` (not in commands/cycle.md's stage enum)`);
      }
    },
  },
  {
    id: "2",
    title: "every user_config placeholder names a knob and sits in a resolver invocation",
    run({ rel, knobs }, p, text, once) {
      // 2. Every ${user_config.X} must name a key in plugin.json's userConfig.
      //    ${user_config.KEY} is the literal placeholder documenting the convention.
      //    It must also sit inside a command's resolve-knobs.mjs invocation — nowhere else is templated.
      for (const [, key] of text.matchAll(/\$\{user_config\.([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
        if (key === "KEY") continue;
        if (!knobs) once(`knob:${key}`, `${rel(p)}: \${user_config.${key}} unverifiable — no userConfig object in plugin.json`);
        else if (!knobs.has(key)) once(`knob:${key}`, `${rel(p)}: unknown knob \${user_config.${key}} (not in plugin.json userConfig)`);
      }
      // Only command text is templated (references/config.md § Knob channel): a placeholder
      // anywhere but a command's resolve-knobs.mjs invocation renders literally and resolves as
      // unset, so it is a defect even when the knob exists.
      const RESOLVER_BLOCK_RE = /^```[^\n]*\nnode "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/resolve-knobs\.mjs"[\s\S]*?^```$/gm;
      const outsideInvocation = rel(p).startsWith("commands/") ? text.replace(RESOLVER_BLOCK_RE, "") : text;
      for (const [, key] of outsideInvocation.matchAll(/\$\{user_config\.([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
        if (key === "KEY") continue;
        once(
          `channel:${key}`,
          `${rel(p)}: \${user_config.${key}} outside the resolve-knobs.mjs invocation — only a command's resolver invocation may carry a knob placeholder (references/config.md § Knob channel)`
        );
      }
    },
  },
  {
    id: "3",
    title: "every devcycle:<name> resolves to an agent, a command or a skill",
    run({ root, rel }, p, text, once) {
      // 3. Every devcycle:<name> must resolve to an agent, a command or a skill. Playbooks are addressed
      //    by path (check 4), never by a devcycle: id — naming one here means someone tried to
      //    invoke stage logic as if it were a user-facing skill. Only from this check, an HTML
      //    comment whose entire body is a bare devcycle:<name> anchor is exempt: it is a splice
      //    anchor a script renders into its output, not an invocation, and
      //    playbooks/profiling-sessions.md must state both of doctor.mjs's anchors verbatim because
      //    it owns the splice rule. A devcycle:<name> mentioned inside a longer comment is not a
      //    splice anchor and is still checked. Every other check still reads the whole text.
      const outsideComments = text.replace(/<!--\s*devcycle:[a-z0-9][a-z0-9-]*\s*-->/g, "");
      for (const [, , name] of outsideComments.matchAll(/(^|[^A-Za-z0-9_-])devcycle:([a-z0-9][a-z0-9-]*)/g)) {
        if (existsSync(join(root, `playbooks/${name}.md`)))
          once(`ref:${name}`, `${rel(p)}: devcycle:${name} names a playbook — reference it as \${CLAUDE_PLUGIN_ROOT}/playbooks/${name}.md`);
        else if (![`agents/${name}.md`, `commands/${name}.md`, `skills/${name}/SKILL.md`].some((c) => existsSync(join(root, c))))
          once(`ref:${name}`, `${rel(p)}: unresolved devcycle:${name} (no agents/${name}.md, commands/${name}.md or skills/${name}/SKILL.md)`);
      }
    },
  },
  {
    id: "4",
    title: "every CLAUDE_PLUGIN_ROOT path names a file that ships",
    run({ root, rel }, p, text, once) {
      // 4. Every ${CLAUDE_PLUGIN_ROOT}/<path> must name a file that ships.
      for (const [, raw] of text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([A-Za-z0-9._/-]+)/g)) {
        const target = raw.replace(/[.,;:]+$/, "");
        const abs = join(root, target);
        if (!existsSync(abs) || !statSync(abs).isFile())
          once(`root:${target}`, `${rel(p)}: \${CLAUDE_PLUGIN_ROOT}/${target} names no file in the plugin`);
      }
    },
  },
  {
    id: "4b",
    title: "surface text dispatches no repo-relative node scripts/ path",
    run({ rel }, p, text, once) {
      // 4b. Check 4 validates the ${CLAUDE_PLUGIN_ROOT} paths that are written; this catches the
      //     form it structurally cannot see. Surface text runs from the INSTALLED plugin, where the
      //     cwd is the user's repo, so a repo-relative `node scripts/<engine>.mjs` resolves to
      //     nothing and the gate it dispatches silently never runs. This is the enforcement point
      //     for CONTRIBUTING.md's rule, which until now was stated with nothing behind it. Both
      //     engine directories count: `workflows/` ships dispatched engines exactly as `scripts/`
      //     does. Everything the defect can wear between `node` and the path is matched with it —
      //     runner flags (`node --experimental-strip-types …`) and a sentence-initial capital
      //     (`Node …`) — since each hides the same broken dispatch. Only `node` is matched:
      //     widening to other runners risks false hits on prose about shell scripts, and there is
      //     no instance to justify it. No exemption marker — a surface file that ever genuinely
      //     needs the literal form changes this check, visibly, in review.
      //     The prescribed ${CLAUDE_PLUGIN_ROOT} form can never match, quoted or bare: the path must
      //     start with an engine directory, and that form starts with `${`. That, not the quoting,
      //     is what keeps the prescribed form clean — so an opening quote is optional and its closing
      //     one is consumed only if it is there. Detection never depends on the quotes balancing: an
      //     unterminated quote, or one closing past the path (`node "scripts/x.mjs --flag"`), is the
      //     same broken dispatch. A separator is citation-grammar.mjs's SEP, which a section read
      //     shares, so an invocation markdown-wraps across a line and is still caught. Its
      //     alternatives begin with different characters, so a run of them parses one way only and
      //     cannot backtrack. The target class and the trailing-punctuation strip match check 4's,
      //     so a nested path keeps its subdirectory and un-backticked prose does not suggest a fix
      //     ending in a sentence period.
      const BARE_DISPATCH = new RegExp(
        String.raw`(?<![A-Za-z0-9_-])[Nn]ode(?:${SEP}+-{1,2}[A-Za-z0-9][A-Za-z0-9._=-]*)*` +
          String.raw`${SEP}+(["']?)(?:\./)?((?:scripts|workflows)/[A-Za-z0-9._/-]+)\1?`,
        "g"
      );
      for (const [hit, , raw] of text.matchAll(BARE_DISPATCH)) {
        const target = raw.replace(/[.,;:]+$/, "");
        once(
          `barenode:${target}`,
          `${rel(p)}: \`${hit.replace(/\s+/g, " ")}\` uses the repo-relative form — surface text runs ` +
            `from the installed plugin, not this repo; use \${CLAUDE_PLUGIN_ROOT}/${target}`
        );
      }
    },
  },
  {
    id: "4c",
    title: "every section read names a reference that ships and a section it has",
    run({ root, rel }, p, text, once) {
      // 4c. A section read names a reference that ships and a `##` section it has, so a heading rename
      //     cannot leave a dangling read.
      for (const [, file, wanted] of text.matchAll(SECTION_READ)) {
        const abs = join(root, file);
        if (!existsSync(abs) || !statSync(abs).isFile())
          once(`section:${file}`, `${rel(p)}: section read of ${file} names no file in the plugin — fix the path or restore the reference`);
        else if (sectionText(readFileSync(abs, "utf8"), wanted) === null)
          once(
            `section:${file}#${wanted}`,
            `${rel(p)}: section read of ${file} names "${wanted}", which no "## " heading of that file slugs to — ` +
              `use the slug of one of its "## " headings, or restore the renamed heading`
          );
      }
    },
  },
  {
    id: "4d",
    title: "every read-section.mjs call is one validate can parse",
    run({ rel }, p, text, once) {
      // 4d. 4c can only hold a section read it parses: any other read-section.mjs call would load
      //     nothing anyone checked, so it fails here.
      for (const call of unparsedSectionReads(text))
        once(
          `unparsed:${call}`,
          `${rel(p)}: \`${call}\` is a read-section.mjs call validate cannot parse — write it as ` +
            `node "\${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/<file>.md <lowercase-slug>`
        );
    },
  },
];
const SURFACE_FILE_IDS = new Set(SURFACE_FILE_CHECKS.map((c) => c.id));

function surfaceFileChecks(ctx, ids) {
  const checks = SURFACE_FILE_CHECKS.filter((c) => ids.includes(c.id));
  for (const p of ctx.surface) {
    const text = ctx.surfaceTexts.get(p);
    const seen = new Set();
    const once = (token, message) => { if (!seen.has(token)) { seen.add(token); ctx.fail(message); } };
    for (const c of checks) c.run(ctx, p, text, once);
  }
}

// --- manifests ---
function manifests(ctx) {
  const { fail } = ctx;
  const { parsed: plugin, error } = ctx.manifest;
  if (error) fail(`plugin.json: ${error}`);
  else
    try {
      for (const f of ["name", "version", "description", "license", "dependencies"])
        if (!(f in plugin)) fail(`plugin.json: missing "${f}"`);
      if (plugin.name !== "devcycle") fail("plugin.json: name must be devcycle");
      if (!/^\d+\.\d+\.\d+$/.test(plugin.version ?? "")) fail("plugin.json: version not semver");
      // Every userConfig entry's type must be one the plugin loader accepts, or the whole
      // manifest is rejected on install (0.17.0 shipped type "integer" and failed to load).
      const CONFIG_TYPES = new Set(["string", "number", "boolean", "directory", "file"]);
      if (plugin.userConfig && typeof plugin.userConfig === "object" && !Array.isArray(plugin.userConfig)) {
        for (const [knob, spec] of Object.entries(plugin.userConfig)) {
          const t = spec?.type;
          if (!CONFIG_TYPES.has(t))
            fail(`plugin.json: userConfig.${knob}.type "${t}" invalid — must be one of ${[...CONFIG_TYPES].join(", ")}`);
          // `options` is what turns the knob into a pick-list in /plugin configure. The loader takes
          // only a non-empty array of strings that contains the default, and rejects the rest.
          if (spec && "options" in spec) {
            const opts = spec.options;
            if (!Array.isArray(opts) || opts.some((o) => typeof o !== "string"))
              fail(`plugin.json: userConfig.${knob}.options must be an array of strings`);
            else if (!opts.length) fail(`plugin.json: userConfig.${knob}.options needs at least one value`);
            else if (!opts.includes(spec.default))
              fail(`plugin.json: userConfig.${knob}.options: default ${JSON.stringify(spec.default)} is not one of ${opts.join(", ")}`);
          }
        }
        // A fixed-set knob's pick-list is exactly the resolver's value set — the resolver owns the
        // set, the manifest mirrors it.
        for (const { key, kind, values } of ROSTER) {
          const spec = plugin.userConfig[key];
          if (kind !== "enum" || !spec) continue;
          if (JSON.stringify(spec.options) !== JSON.stringify(values))
            fail(
              `plugin.json: userConfig.${key}.options must be [${values.join(", ")}] to match ` +
                `scripts/resolve-knobs.mjs's ROSTER, got ${spec.options === undefined ? "none" : JSON.stringify(spec.options)}`
            );
        }
      }
    } catch (e) { fail(`plugin.json: ${e.message}`); }
  try {
    const m = JSON.parse(readFileSync(join(ctx.root, ".claude-plugin/marketplace.json"), "utf8"));
    for (const f of ["name", "owner", "plugins"]) if (!(f in m)) fail(`marketplace.json: missing "${f}"`);
    if (!m.plugins?.some((p) => p.source === "./")) fail('marketplace.json: no plugin with source "./"');
  } catch (e) { fail(`marketplace.json: ${e.message}`); }
}

// --- description budget ---
function descriptionBudget(ctx) {
  const { root, fail, frontmatter, skillIds, skillPath } = ctx;
  let budget = 0;
  if (existsSync(join(root, "commands")))
    for (const f of readdirSync(join(root, "commands"))) {
      if (!f.endsWith(".md")) continue; // a stray .DS_Store is not a command
      const fm = frontmatter(join(root, "commands", f));
      if (!fm?.description) fail(`commands/${f}: frontmatter needs description`);
      else budget += fm.description.length;
    }
  for (const id of skillIds) {
    const fm = frontmatter(join(root, skillPath(id)));
    if (!fm?.description) fail(`${skillPath(id)}: frontmatter needs description`);
    else budget += fm.description.length;
  }
  if (budget > DESCRIPTION_BUDGET_TOTAL) fail(`total description budget ${budget} > ${DESCRIPTION_BUDGET_TOTAL}`);
}

// --- balanced fences in all .md ---
function fences(ctx) {
  const { root, fail } = ctx;
  for (const p of ctx.walk(root))
    if (p.endsWith(".md")) {
      const fences = (readFileSync(p, "utf8").match(/^(```|~~~)/gm) ?? []).length;
      if (fences % 2 !== 0) fail(`${p}: unbalanced code fences (${fences})`);
    }
}

// --- continue.md's resume discovery must stay hook-proof ---
function continueDiscovery(ctx) {
  const { root, fail } = ctx;
  // The discovery step MUST invoke scripts/find-state-files.mjs, a Node-walk that consults no
  // gitignore, rather than an ad-hoc find/rg a gitignore-aware shell hook can silently blind
  // (memory devcycle-state-file-not-found-culprit). Skip when the fixture has no continue.md;
  // the real plugin always ships one.
  const continuePath = join(root, "commands/continue.md");
  if (existsSync(continuePath)) {
    const continueText = readFileSync(continuePath, "utf8");
    if (!continueText.includes("scripts/find-state-files.mjs"))
      fail("commands/continue.md: resume discovery must invoke scripts/find-state-files.mjs (hook-proof enumeration)");
    else if (!existsSync(join(root, "scripts/find-state-files.mjs")))
      fail("commands/continue.md references scripts/find-state-files.mjs but that script is missing");
  }
}

function handoffOwner(ctx) {
  const { root, fail } = ctx;
  // 5. A playbook that emits a handoff block must name the reference that owns its shape.
  //    The tree spells the same act three ways, so all three count: a heading naming the
  //    handoff (`## Handoff`, `## Output and handoff`), a bold run-in step label
  //    (`6. **Handoff.**`), and the inline instruction "emit the handoff block". Prose that
  //    denies emitting one ("emits no handoff block") describes a non-emitter and is
  //    deliberately not matched — three playbooks say exactly that and owe no reference.
  const EMITS_HANDOFF = [/^#{1,6}\s.*handoff/i, /\*\*handoff\b/i, /\bemit the handoff\b/i];
  if (existsSync(join(root, "playbooks")))
    for (const f of readdirSync(join(root, "playbooks"))) {
      if (!f.endsWith(".md")) continue;
      const text = readFileSync(join(root, "playbooks", f), "utf8");
      if (text.includes("references/handoff.md")) continue;
      const at = text.split("\n").findIndex((l) => EMITS_HANDOFF.some((p) => p.test(l)));
      if (at !== -1) fail(`playbooks/${f}:${at + 1}: emits a handoff block without referencing references/handoff.md`);
    }
}

function routingTable(ctx) {
  const { root, fail, frontmatter, skillIds, skillPath } = ctx;
  // 6. Every command appears exactly once in the routing table; the classes docs/routing.md
  //    defines are exactly the classes this check acts on; every row's consequence is one
  //    of those classes; and that consequence agrees with the
  //    command's disable-model-invocation frontmatter, with the confirm-first justification
  //    requirement, and with the command's own description prose.
  const routingPath = join(root, "docs/routing.md");
  if (!existsSync(routingPath)) fail("docs/routing.md: missing (the routing table has no owner)");
  else if (existsSync(join(root, "commands"))) {
    const routing = readFileSync(routingPath, "utf8");
    const rows = new Map();
    for (const [, name, consequence] of routing.matchAll(/^\|[^|]*\|\s*`([a-z-]+)`\s*\|\s*([a-z-]+)\s*\|/gm)) {
      if (rows.has(name)) fail(`docs/routing.md: ${name} appears more than once`);
      rows.set(name, consequence);
    }
    // The class vocabulary has one owner: routing.md's own "`consequence` is one of:" list,
    // whose entries open "- `<class>` — ". Reading it here rather than hardcoding a copy keeps
    // this script from being a second owner of the vocabulary; the set-equality check below keeps
    // it from being a second owner of the *semantics*, which is the half that could still drift.
    // An unknown class — a typo, or one no clause acts on — matches none of the clauses below, so
    // it would otherwise waive every guard it silently switched off.
    const classes = new Set();
    const lines = routing.split("\n");
    const listAt = lines.findIndex((l) => l.includes("`consequence` is one of:"));
    // Indented lines continue a wrapped bullet, and the blank line before the list is skipped;
    // the scan then ends at the first blank line after the list, so a bullet of the same shape
    // further down the file cannot be absorbed into the vocabulary.
    for (let i = listAt + 1; listAt !== -1 && i < lines.length; i++) {
      const entry = /^- `([a-z-]+)` — /.exec(lines[i]);
      if (entry) classes.add(entry[1]);
      else if (lines[i].trim() === "") { if (classes.size) break; }
      else if (!/^\s/.test(lines[i])) break;
    }
    // Each clause below names its class through one of these four constants, and the set of
    // classes this check acts on is derived from them rather than restated a third time. The two
    // sets must agree exactly: a class routing.md defines that no clause acts on is exempt from
    // every guard, and a class a clause acts on that routing.md no longer defines is a guard with
    // no vocabulary behind it. A disagreement is reported alongside the per-row check, not instead
    // of it: a typo'd cell is an independently actionable error either way, so withholding it would
    // cost a round-trip. Only an unreadable list stays exclusive — there is then no vocabulary left
    // to check any row against.
    const GUARD_REQUIRED = new Set(["side-effectful", "resume"]);
    const GUARD_FORBIDDEN = "read-only";
    const JUSTIFICATION_REQUIRED = "confirm-first";
    const PARITY_TERMS = ["read-only", "side-effectful", "confirm-first"];
    const handled = new Set([...GUARD_REQUIRED, GUARD_FORBIDDEN, JUSTIFICATION_REQUIRED, ...PARITY_TERMS]);
    const definedButUnhandled = [...classes].filter((c) => !handled.has(c));
    const handledButUndefined = [...handled].filter((c) => !classes.has(c));
    if (classes.size === 0)
      fail(
        'docs/routing.md: the `consequence` class list is unreadable, so no cell can be checked — ' +
          'restore the bullets under "`consequence` is one of:", each opening "- `<class>` — "'
      );
    else {
      for (const c of definedButUnhandled)
        fail(
          `docs/routing.md: class "${c}" is defined here but no clause in scripts/validate.mjs check 6 acts on it — a row using it would be exempt from every guard`
        );
      for (const c of handledButUndefined)
        fail(
          `docs/routing.md: scripts/validate.mjs check 6 acts on class "${c}", which this file no longer defines — restore its bullet under "\`consequence\` is one of:" or drop the clause`
        );
      for (const [name, consequence] of rows)
        if (!classes.has(consequence))
          fail(
            `docs/routing.md: row "${name}" has consequence "${consequence}", not one of: ${[...classes].join(", ")}`
          );
    }
    // `confirm-first` is the deliberate exception class, so each member names its
    // justification inline — as prose, since the table has no column for one. A bare label
    // ("**`cycle`'s justification.**" with nothing behind it) is not a justification, which
    // is what the character floor rules out.
    const JUSTIFICATION_MIN_CHARS = 80;
    const prose = routing.split(/\n[ \t]*\n/).filter((b) => !b.trimStart().startsWith("|"));
    const justifies = (name) =>
      prose.some(
        (b) =>
          b.includes(`\`${name}\``) && /justif/i.test(b) && b.replace(/\s+/g, " ").trim().length >= JUSTIFICATION_MIN_CHARS
      );
    for (const f of readdirSync(join(root, "commands"))) {
      if (!f.endsWith(".md")) continue;
      const name = f.replace(/\.md$/, "");
      if (!rows.has(name)) { fail(`commands/${f}: missing from the routing table in docs/routing.md`); continue; }
      const consequence = rows.get(name);
      const fm = frontmatter(join(root, "commands", f));
      const guarded = fm?.["disable-model-invocation"] === "true";
      if (GUARD_REQUIRED.has(consequence) && !guarded)
        fail(`commands/${f}: consequence "${consequence}" requires disable-model-invocation: true`);
      if (consequence === GUARD_FORBIDDEN && guarded)
        fail(`commands/${f}: consequence "${GUARD_FORBIDDEN}" forbids disable-model-invocation`);
      if (consequence === JUSTIFICATION_REQUIRED && !justifies(name))
        fail(`docs/routing.md: \`${name}\` is confirm-first but names no justification — the exception class requires one inline`);
      // The description is the prose a user reads instead of the routing table, so when it names a
      // consequence class that class must be the one the table assigns. One-directional by design:
      // five commands name no class at all, and requiring one everywhere is a separate decision.
      // `resume` is not a term here: the other three are hyphenated jargon that only ever appear as
      // a class claim, while `resume` is an ordinary verb a description may use without claiming any
      // consequence — scanning it would fail a future "resume the walkthrough" for nothing.
      for (const term of PARITY_TERMS)
        if (term !== consequence && new RegExp(`\\b${term}\\b`, "i").test(fm?.description ?? ""))
          fail(`commands/${f}: description says "${term}" but docs/routing.md assigns "${consequence}"`);
    }
    // A skill is a standalone helper: read-only, or confirm-first with its justification. It carries
    // no disable-model-invocation (check 7 allows name and description only), so neither guarded class fits.
    const SKILL_CLASSES = new Set([GUARD_FORBIDDEN, JUSTIFICATION_REQUIRED]);
    for (const id of skillIds) {
      if (!rows.has(id)) { fail(`${skillPath(id)}: missing from the routing table in docs/routing.md`); continue; }
      const consequence = rows.get(id);
      if (!SKILL_CLASSES.has(consequence))
        fail(`${skillPath(id)}: consequence "${consequence}" — a skill is read-only or confirm-first`);
      if (consequence === JUSTIFICATION_REQUIRED && !justifies(id))
        fail(`docs/routing.md: \`${id}\` is confirm-first but names no justification — the exception class requires one inline`);
      const description = frontmatter(join(root, skillPath(id)))?.description ?? "";
      for (const term of PARITY_TERMS)
        if (term !== consequence && new RegExp(`\\b${term}\\b`, "i").test(description))
          fail(`${skillPath(id)}: description says "${term}" but docs/routing.md assigns "${consequence}"`);
    }
    for (const name of rows.keys())
      if (!existsSync(join(root, `commands/${name}.md`)) && !skillIds.includes(name))
        fail(`docs/routing.md: row "${name}" names no command or skill`);
  }
}

function skillShape(ctx) {
  const { root, fail, frontmatter, skillPath, skillsDir: SKILLS_DIR } = ctx;
  // 7. A skill is a standalone helper (docs/decisions/README.md, 2026-11-22, superseding 2026-08-06 in
  //    part): skills/<id>/SKILL.md and nothing else, frontmatter `name` and `description` only, `name`
  //    equal to the directory id (the loader names a skill by its directory and accepts a mismatch
  //    silently), a verb id that no command or agent shares, and a body that reads exactly one playbook
  //    and references/output.md. That playbook has no cycle preconditions: a line naming the state file
  //    or the stage machinery must deny using it, the denial-versus-use split check 5 draws for handoffs.
  const STATE_USE = /\.devcycle\/state\.md|handoff-mark\.mjs|stage-log\.mjs|stage-entry\.mjs|resume-check\.mjs|references\/handoff\.md/;
  const DENIAL = /\b(no|not|never|neither|nor|without)\b/i;
  if (existsSync(SKILLS_DIR))
    for (const id of readdirSync(SKILLS_DIR)) {
      const dir = join(SKILLS_DIR, id);
      if (!statSync(dir).isDirectory()) { fail(`skills/${id}: a skill is a directory skills/<id>/ holding only SKILL.md`); continue; }
      const files = readdirSync(dir);
      if (!files.includes("SKILL.md")) { fail(`skills/${id}/: holds no SKILL.md`); continue; }
      for (const f of files)
        if (f !== "SKILL.md") fail(`skills/${id}/${f}: a skill directory holds only SKILL.md — behavior lives in the playbook it points at`);
      if (/ing$/.test(id)) fail(`skills/${id}: skill ids are verbs, not gerunds ("${id}" ends in -ing)`);
      for (const other of [`commands/${id}.md`, `agents/${id}.md`])
        if (existsSync(join(root, other))) fail(`skills/${id}: shares its id with ${other}, so devcycle:${id} would name two things`);
      const fm = frontmatter(join(dir, "SKILL.md"));
      const keys = Object.keys(fm ?? {}).sort();
      if (keys.join(",") !== "description,name")
        fail(`${skillPath(id)}: frontmatter carries exactly name and description, got ${keys.join(", ") || "none"}`);
      const name = fm?.name?.replace(/^"(.*)"$/, "$1");
      if (name !== undefined && name !== id)
        fail(`${skillPath(id)}: frontmatter name "${name}" must equal the directory id "${id}" — the loader names a skill by its directory`);
      const body = readFileSync(join(dir, "SKILL.md"), "utf8").replace(/^---\n[\s\S]*?\n---\n?/, "");
      const cited = [...new Set([...body.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/playbooks\/([a-z0-9-]+\.md)/g)].map((m) => m[1]))];
      if (cited.length !== 1)
        fail(`${skillPath(id)}: reads ${cited.length} playbooks — a skill points at exactly one \${CLAUDE_PLUGIN_ROOT}/playbooks/<gerund>.md`);
      if (!body.includes("Report per `${CLAUDE_PLUGIN_ROOT}/references/output.md`."))
        fail(`${skillPath(id)}: carries no "Report per" read of references/output.md`);
      if (cited.length === 1 && existsSync(join(root, "playbooks", cited[0]))) {
        const lines = readFileSync(join(root, "playbooks", cited[0]), "utf8").split("\n");
        const at = lines.findIndex((l) => STATE_USE.test(l) && !DENIAL.test(l));
        if (at !== -1)
          fail(
            `playbooks/${cited[0]}:${at + 1}: uses the cycle machinery, but ${skillPath(id)} points at it — ` +
              "a skill's playbook has no cycle preconditions and may only deny using them"
          );
      }
    }
}

function naming(ctx) {
  const { fail, namesIn } = ctx;
  // 8. Naming: commands are verbs, playbooks are gerunds, agents are role nouns.
  // No exemption list: the rule is "not a gerund", and the one recorded exception to
  // "commands are verbs" — `doctor`, on the brew/flutter/npm precedent — is a noun, so it
  // satisfies this rule on its own merits. The precedent is recorded in docs/routing.md,
  // not in code. A command that genuinely needs a gerund name gets an allowlist then, with a
  // test that exercises it.
  for (const f of namesIn("commands")) {
    const name = f.replace(/\.md$/, "");
    if (/ing$/.test(name))
      fail(`commands/${f}: command names are verbs, not gerunds ("${name}" ends in -ing)`);
  }
  for (const f of namesIn("playbooks")) {
    const name = f.replace(/\.md$/, "");
    if (!/(^|-)[a-z]+ing(-|$)/.test(name))
      fail(`playbooks/${f}: playbook names are gerunds ("${name}" contains no -ing word)`);
  }
}

function lineBudgets(ctx) {
  const { fail, rel, lines, measured, surface } = ctx;
  const { budgets, parsed: budgetsParsed, problems } = ctx.budgetBaseline;
  for (const message of problems) fail(message);
  for (const key of ["surfaceTotal", "commandMax", "playbookMax"]) {
    if (budgetsParsed && !Number.isInteger(budgets[key]))
      fail(`${BUDGET_PATH}: ${key} must be an integer, got ${JSON.stringify(budgets[key])}`);
  }
  const surfaceLines = measured.surface.surfaceTotal;
  for (const p of surface) {
    const n = lines(p), r = rel(p);
    if (budgetsParsed && Number.isInteger(budgets.commandMax) && (r.startsWith("commands/") || r.startsWith("skills/")) && n > budgets.commandMax)
      fail(`${r}: ${n} lines > ${budgets.commandMax} (baseline ${BUDGET_PATH}) — raise the baseline in this same commit if the growth is intended`);
    if (budgetsParsed && Number.isInteger(budgets.playbookMax) && r.startsWith("playbooks/") && n > budgets.playbookMax)
      fail(`${r}: ${n} lines > ${budgets.playbookMax} (baseline ${BUDGET_PATH}) — raise the baseline in this same commit if the growth is intended`);
    const key = r.startsWith("commands/") || r.startsWith("skills/") ? "commandMax" : r.startsWith("playbooks/") ? "playbookMax" : null;
    const max = key && budgetsParsed ? budgets[key] : undefined;
    if (Number.isInteger(max) && n <= max && max - n < NEAR_CEILING_LINES)
      ctx.notice(
        `${r}: ${n} lines, fewer than ${NEAR_CEILING_LINES} under the ${key} ceiling ${max} — ` +
          `trim it before adding to it, or raise the ceiling with a decisions entry`
      );
  }
  if (budgetsParsed && Number.isInteger(budgets.surfaceTotal) && surfaceLines > budgets.surfaceTotal)
    fail(
      `runtime surface ${surfaceLines} lines > baseline ${budgets.surfaceTotal} (${BUDGET_PATH}) — ` +
        `raise the baseline in this same commit if the growth is intended; it is a reviewed decision, not a workaround`
    );
}

function noModelPin(ctx) {
  const { root, fail, namesIn, frontmatter } = ctx;
  // 10. No agent pins a model — a pin defeats session-tier escalation.
  for (const f of namesIn("agents"))
    if (frontmatter(join(root, "agents", f))?.model)
      fail(`agents/${f}: frontmatter must not set model: — a pin defeats session-tier escalation`);
}

function referenceConsumers(ctx) {
  const { root, fail, namesIn, rel } = ctx;
  const scripts = existsSync(join(root, "scripts")) ? [...ctx.walk(join(root, "scripts"))] : [];
  for (const h of referenceReadErrors({
    references: namesIn("references"),
    surface: ctx.surface.map((p) => ({ rel: rel(p), text: ctx.surfaceTexts.get(p) })),
    scripts: scripts.map((p) => ({ rel: rel(p), text: readFileSync(p, "utf8") })),
  }))
    fail(h.message);
}

function stateShape(ctx) {
  const { root, fail, rel } = ctx;
  const { exists, blocks: stateBlocks, fields: stateFields } = ctx.stateDeclaration;
  // Exactly one block may declare the shape. Silently taking the first would let a second one —
  // a stale "what drift used to look like" example, say — become the yardstick by file order,
  // which is the same silent-wrong-yardstick failure this check exists to prevent.
  if (stateBlocks.length > 1)
    fail(`references/resume.md: ${stateBlocks.length} fenced "${STATE_HEADER}" blocks — the state shape must be declared exactly once`);
  // A resume.md that exists but yields no template is a broken declaration, not an absent one:
  // without this, renaming the header on both sides while leaving STATE_HEADER stale empties the
  // template AND the fixture list at once, and every branch below goes quiet.
  if (exists && !stateBlocks.length)
    fail(`references/resume.md: no fenced "${STATE_HEADER}" block — the state shape is undeclared, or its fence or header changed shape`);
  const fixturesDir = join(root, "tests/fixtures");
  const stateFixtures = (existsSync(fixturesDir) ? [...ctx.walk(fixturesDir)] : []).filter(
    (p) => p.endsWith(".md") && !rel(p).startsWith("tests/fixtures/cycle-format/") && readFileSync(p, "utf8").startsWith(STATE_HEADER)
  );
  if (stateFields.length && !stateFixtures.length)
    fail(
      `tests/fixtures/: references/resume.md declares the state file's ${stateFields.length} fields and no fixture carries them — the resume invariant has no guard`
    );
  for (const p of stateFixtures) {
    if (!stateFields.length) {
      fail(`${rel(p)}: state-file shape unverifiable — no fields were read from references/resume.md's "${STATE_HEADER}" template (it is absent, or its fence or field rows changed shape)`);
      continue;
    }
    const text = readFileSync(p, "utf8");
    const missing = stateFields.filter((f) => !new RegExp(`^- ${f}:[ \\t]*\\S`, "m").test(text));
    if (missing.length)
      fail(`${rel(p)}: state file drifted from references/resume.md — no value for: ${missing.join(", ")}`);
  }
}

function runRecordShape(ctx) {
  const { root, fail } = ctx;
  // 13. The run record's shape is declared once, in tests/fixtures/run-record.schema.json, and
  //     exercised by a golden fixture. A declaration nothing exercises is the failure this check
  //     exists to prevent — the same reason check 12 fails on an empty subject.
  const schemaPath = join(root, "tests/fixtures/run-record.schema.json");
  const goldenPath = join(root, "tests/fixtures/run-record.golden.jsonl");
  if (existsSync(schemaPath)) {
    if (!existsSync(goldenPath))
      fail("tests/fixtures/run-record.schema.json: declared with no golden fixture exercising it");
    else {
      let schema;
      try {
        schema = JSON.parse(readFileSync(schemaPath, "utf8"));
      } catch (err) {
        fail(`tests/fixtures/run-record.schema.json: not valid JSON — ${err.message}`);
        schema = null;
      }
      const golden = readFileSync(goldenPath, "utf8").split("\n").filter(Boolean);
      const parsed = [];
      for (const [i, line] of golden.entries()) {
        try {
          parsed.push(JSON.parse(line));
        } catch (err) {
          fail(`tests/fixtures/run-record.golden.jsonl:${i + 1}: not valid JSON — ${err.message}`);
        }
      }
      if (schema) {
        const subs = schema.oneOf ?? [];
        const declaredKinds = subs.map((s) => s.properties?.kind?.const).filter(Boolean);
        const exercised = new Set(parsed.map((o) => o.kind));
        for (const k of declaredKinds)
          if (!exercised.has(k))
            fail(`tests/fixtures/run-record.golden.jsonl: schema declares kind "${k}" that no golden line exercises`);
        for (const [i, obj] of parsed.entries()) {
          const sub = subSchemaFor(schema, obj.kind);
          if (!sub) {
            fail(`tests/fixtures/run-record.golden.jsonl:${i + 1}: kind "${obj.kind}" is not declared in the schema`);
            continue;
          }
          // One validator, two moments: run-record.mjs guards every real append, this guards the declared
          // shape in CI. They were separate implementations and had already drifted on the minimum guard.
          const errors = [
            ...validateRecord(obj, sub),
            ...validateCulprit(obj.culprit, join(root, "references/culprits.json")),
          ];
          for (const err of errors) fail(`tests/fixtures/run-record.golden.jsonl:${i + 1}: ${err}`);
        }
        for (const sub of subs) {
          const exercisedFields = new Set(
            parsed.filter((o) => o.kind === sub.properties?.kind?.const).flatMap((o) => Object.keys(o))
          );
          for (const field of Object.keys(sub.properties ?? {}))
            if (!exercisedFields.has(field))
              fail(`tests/fixtures/run-record.golden.jsonl: schema declares "${sub.title}.${field}" that no golden line for kind "${sub.title}" exercises`);
        }

        // Rule 2 (§10.5): the schema declares no field the writing instructions cannot produce —
        // the same reason stage.path was removed rather than half-wired.
        // A field is "producible" when some counted-surface file's prose names it as a
        // run-record.mjs append/new argument. Most fields pass through run-record.mjs's generic
        // append loop unrenamed (camelCase flag === camelCase key), so `--<field>` is the right
        // literal to search for — EXCEPT the cases below, verified against scripts/run-record.mjs's
        // actual field-sourcing code (main()) rather than assumed: kebab-case `new`-subcommand
        // flags, one explicit rename, and fields the script computes itself rather than ever
        // reading from a flag.
        //
        // Scoped to "run" and "session" kinds only (2026-08-11 decision, docs/DECISIONS.md): those
        // are the only two kinds whose writing instructions are literal CLI documentation (the
        // mint/session-append sites) — every other kind's write instructions are documented
        // conceptually in this codebase's prose (e.g. "with the task id and sha"), never as a
        // literal `--flag`, so this grep-for-`--flag` rule cannot pass against that prose style no
        // matter how complete it is. Those other kinds keep their protection at the kind level via
        // the exercised-kind check above (existing, unchanged) rather than per field.
        // "knobs" is no longer structurally exempt: it is produced by repeated `--knob key=value`
        // flags, so FLAG_NAME below points it at the literal `--knob` flag (singular: wave-setup.mjs's
        // `--knobs` is a different flag, which the whole-flag match below does not count) and it is
        // checked for real, live, every run, same as any other renamed field.
        // "startedAt" is always computed by the script itself (`flags.startedAt ?? new
        // Date().toISOString()...`, scripts/run-record.mjs:114) — no surface instruction ever
        // needs to name `--started-at`.
        const STRUCTURAL_FIELDS = new Set(["kind", "runId", "repoSlug", "schemaVersion", "startedAt"]);
        const FLAG_NAME = { pluginVersion: "plugin-version", pluginSha: "plugin-sha", sessionHash: "sessionId", knobs: "knob" };
        const RULE2_KINDS = new Set(["run", "session"]);
        for (const sub of subs.filter((s) => RULE2_KINDS.has(s.properties?.kind?.const)))
          for (const field of Object.keys(sub.properties ?? {})) {
            if (STRUCTURAL_FIELDS.has(field)) continue; // computed by the script, never a flag
            const flag = FLAG_NAME[field] ?? field;
            const named = [...ctx.surfaceTexts.values()].some((text) => new RegExp(`--${flag}(?![\\w-])`).test(text));
            if (!named)
              fail(`tests/fixtures/run-record.schema.json: "${sub.title}.${field}" is declared but no surface instruction names --${flag}`);
          }
      }
    }
  }
}

function culpritVocabulary(ctx) {
  const { root, fail, stages } = ctx;
  // 14. The culprit vocabulary (references/culprits.json) is well-formed: sorted, unique,
  //     lowercase-hyphen slugs of at most 6 words, kinds from the enum, phases from
  //     commands/cycle.md's stage enum, semver since/resolved-in, resolved-in never earlier
  //     than since. The file is part of the shipped surface, so absence is a failure.
  const culpritsPath = join(root, "references/culprits.json");
  const CULPRIT_KINDS = new Set([
    "friction", "correction", "rule-violation", "decision", "contradiction", "win",
  ]);
  const CULPRIT_SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+){0,5}$/;
  // An impact key as scripts/doctor.mjs's impactKey renders one: a bare culprit slug, or the
  // <event>:<stage> form an event carrying no culprit takes.
  const IMPACT_KEY_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*(?::[a-z0-9]+(?:-[a-z0-9]+)*)?$/;
  if (!existsSync(culpritsPath)) {
    fail("references/culprits.json: missing — the culprit vocabulary is part of the shipped surface");
  } else {
    // `parsed` tracks whether JSON.parse succeeded — it cannot be impersonated by a legitimate
    // parse result the way a `vocab === null` sentinel can, since the file's whole content may
    // itself legally parse to `null` (or any other non-array value).
    let vocab, parsed = true;
    try {
      vocab = JSON.parse(readFileSync(culpritsPath, "utf8"));
    } catch (e) {
      parsed = false;
      fail(`references/culprits.json: not valid JSON — ${e.message}`);
    }
    if (parsed && !Array.isArray(vocab)) {
      fail("references/culprits.json: must be an array");
      parsed = false;
    }
    if (parsed) {
      const slugs = [];
      for (const [i, e] of vocab.entries()) {
        const at = `references/culprits.json[${i}]`;
        if (typeof e !== "object" || e === null || Array.isArray(e)) {
          fail(`${at}: entry must be an object, got ${JSON.stringify(e)}`);
          continue;
        }
        for (const f of ["slug", "kind", "phase", "desc", "since"])
          if (!(f in e)) fail(`${at}: missing "${f}"`);
        if (typeof e.slug === "string") {
          slugs.push(e.slug);
          if (!CULPRIT_SLUG_RE.test(e.slug))
            fail(`${at}: slug "${e.slug}" is not lowercase-hyphen of at most 6 words`);
        }
        if (!CULPRIT_KINDS.has(e.kind))
          fail(`${at}: kind "${e.kind}" is not one of ${[...CULPRIT_KINDS].join(" | ")}`);
        if (!Array.isArray(e.phase) || e.phase.length === 0)
          fail(`${at}: phase must be a non-empty array`);
        else
          for (const p of e.phase) {
            if (!stages.size) fail(`${at}: phase "${p}" unverifiable — no stage enum in commands/cycle.md`);
            else if (!stages.has(p)) fail(`${at}: phase "${p}" is not in commands/cycle.md's stage enum`);
          }
        if (!SEMVER_RE.test(e.since ?? "")) fail(`${at}: since "${e.since}" is not semver`);
        if ("resolved-in" in e) {
          if (!SEMVER_RE.test(e["resolved-in"]))
            fail(`${at}: resolved-in "${e["resolved-in"]}" is not semver`);
          else if (SEMVER_RE.test(e.since ?? "") && cmpSemver(e["resolved-in"], e.since) < 0)
            fail(`${at}: resolved-in ${e["resolved-in"]} precedes since ${e.since}`);
        }
        for (const f of ["observes", "prevents"]) {
          if (!(f in e)) continue;
          if (f === "prevents" && e.kind !== "win") { fail(`${at}: "prevents" is only meaningful on a win-kind entry`); continue; }
          if (!Array.isArray(e[f]) || e[f].length === 0) { fail(`${at}: ${f} must be a non-empty array`); continue; }
          for (const k of e[f])
            if (typeof k !== "string" || !IMPACT_KEY_RE.test(k))
              fail(`${at}: ${f} key ${JSON.stringify(k)} is not a slug or <event>:<stage>`);
        }
      }
      if (slugs.join("\n") !== [...slugs].sort().join("\n"))
        fail("references/culprits.json: entries must be sorted by slug");
      const dupes = [...new Set(slugs.filter((s, i) => slugs.indexOf(s) !== i))];
      if (dupes.length) fail(`references/culprits.json: duplicate slug(s) ${dupes.join(", ")}`);
      // Second pass: a bare-slug key must name a real entry in this file. The <event>:<stage>
      // form is checked for shape only — that vocabulary is derived at runtime by
      // scripts/doctor.mjs's deriveEvents, not declared here, so this file cannot resolve it.
      const slugSet = new Set(slugs);
      for (const [i, e] of vocab.entries())
        for (const f of ["observes", "prevents"])
          for (const k of Array.isArray(e?.[f]) ? e[f] : [])
            if (typeof k === "string" && !k.includes(":") && !slugSet.has(k))
              fail(`references/culprits.json[${i}]: ${f} key "${k}" names no entry in this file`);
    }
  }
}

// In validate's run order. A numbered check keeps the number its code comment gives it; the numbers
// 16, 28 and 33 are retired and never reused.
export const CHECKS = [
  { id: "manifests", title: "plugin.json and marketplace.json are well-formed", run: manifests },
  { id: "description-budget", title: "command and skill descriptions fit the description budget", run: descriptionBudget },
  { id: "fences", title: "markdown code fences are balanced", run: fences },
  ...SURFACE_FILE_CHECKS.map(({ id, title }) => ({ id, title, run: (ctx) => surfaceFileChecks(ctx, [id]) })),
  { id: "continue", title: "continue's resume discovery invokes find-state-files.mjs", run: continueDiscovery },
  { id: "5", title: "a playbook that emits a handoff block names the reference that owns its shape", run: handoffOwner },
  { id: "6", title: "the routing table lists every command and skill, and its consequences agree with them", run: routingTable },
  { id: "7", title: "a skill is a standalone helper pointing at one playbook", run: skillShape },
  { id: "8", title: "commands are verbs and playbooks are gerunds", run: naming },
  { id: "9", title: "line budgets hold against the committed baseline", run: lineBudgets },
  { id: "10", title: "no agent pins a model", run: noModelPin },
  { id: "11", title: "every reference has a consumer", run: referenceConsumers },
  { id: "12", title: "the state file's declared shape is carried by a fixture", run: stateShape },
  { id: "13", title: "the run record's schema is exercised by its golden fixture", run: runRecordShape },
  { id: "14", title: "the culprit vocabulary is well-formed", run: culpritVocabulary },
];

// Runs the registered checks, in CHECKS order, against a context the caller built, only those named
// when `ids` is given. An id no check is registered under throws before any check runs.
export function runChecksIn(ctx, ids) {
  for (const id of ids ?? [])
    if (!CHECKS.some((c) => c.id === id)) throw new Error(`unknown check id: ${id}`);
  const selected = ids ? CHECKS.filter((c) => ids.includes(c.id)) : CHECKS;
  let walked = false;
  for (const c of selected) {
    if (!SURFACE_FILE_IDS.has(c.id)) c.run(ctx);
    else if (!walked) {
      walked = true;
      surfaceFileChecks(ctx, selected.map((s) => s.id));
    }
  }
}

export function runChecks(root, ids) {
  const ctx = buildContext(root);
  runChecksIn(ctx, ids);
  return { errors: ctx.errors, notices: ctx.notices, report: ctx.report };
}
