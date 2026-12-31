// Owns validate's checks, one function each, the registry that runs them, and the context they share.
// A module with no CLI: scripts/validate.mjs is its importer and runs it.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { SEMVER_RE } from "./semver.mjs";
import { readPolicy } from "./reinforcement-policy.mjs";
import { closure } from "./context-closure.mjs";
import { CURRENT_FORMAT, contractErrors, liveLedgerPatterns } from "./cycle-format.mjs";
import { loadStages } from "./stage-entry.mjs";
import { floorErrors } from "./claude-code-floor.mjs";
import { assumptionErrors } from "./assumption-register.mjs";
import { SOURCES_JSON, sourcesErrors } from "./platform-sources.mjs";
import { PLATFORM_NOTES, FACTS_DOC, STAMPED_CODE_OWNERS, platformFactErrors } from "./platform-facts.mjs";
import { STAMPED_DOCS, TERMS_JSON, termsErrors } from "./retest-terms.mjs";
import { OWNER_FILE, readVersions } from "./claude-code-versions.mjs";
import { validateRegistry } from "./hygiene-registry.mjs";
import { policyEffortErrors, rolesTableErrors } from "./model-policy.mjs";
import { validate as validateRecord, validateCulprit, subSchemaFor } from "./run-record.mjs";
import { ROSTER } from "./resolve-knobs.mjs";
import { bareExistsErrors, grammarFiles, grammarHits, referenceReadErrors, SECTION_READ, SEP, unparsedSectionReads } from "./citation-grammar.mjs";
import { sectionText, sections, slug } from "./md-sections.mjs";
import { boundaryErrors, stageStatementErrors } from "./boundary-rules.mjs";
import {
  measureBudgets, lineCount, SURFACE_DIRS, recordedBudgets, newestRecorded, entryPointPaths, highFanInReferences, FAN_IN_THRESHOLD,
  HEADROOM_PERCENT, withHeadroom,
} from "./budget-decisions.mjs";
import { DECISIONS_DOC, ASSUMPTIONS_DOC, DESIGN_DOC } from "./doc-paths.mjs";

export const BUDGET_PATH = "tests/fixtures/surface-budget.json";
const DESCRIPTION_BUDGET_TOTAL = 6000; // chars; source: docs/platform-notes.md
// Check 9 prints a notice, never a failure, for a command or playbook fewer than this many lines
// under its ceiling, so the next edit's growth is seen before it fails.
const NEAR_CEILING_LINES = 5;
const SKIP = new Set([".git", "node_modules"]);
const STATE_HEADER = "# devcycle state";
// Checks 4, 40 and 41 read the markdown that links and cites across the plugin: the runtime surface, the
// repo-local skills, the design doc and CONTRIBUTING.md.
const CROSS_REF_DIRS = [".claude/skills", ...SURFACE_DIRS];
const CROSS_REF_ROOT_FILES = [DESIGN_DOC, "CONTRIBUTING.md"];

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

// devcycle's own record stores must stay tracked: README/DECISIONS say lessons + promotion
// records survive a clone (the flywheel's suppress/verify/retire need them), and maintain's findings
// store is its cross-pass memory. A .gitignore that re-ignores one silently half-opens its loop.
// --no-index makes check-ignore consult the ignore rules regardless of index state: without it git
// reports "not ignored" for any already-tracked path, so the guard would go permanently dead the
// moment a store is staged or committed. A store directory is probed through a file path inside
// it: under the `docs/devcycle/*` allowlist a bare directory path reads as ignored once nothing
// sits in it, while the re-included directory's files stay visible — the question that matters.
const RECORD_STORES = [
  ["docs/devcycle/lessons.md", "docs/devcycle/lessons.md"],
  ["docs/devcycle/promotions/", "docs/devcycle/promotions/x.md"],
  ["docs/devcycle/maintenance-findings/", "docs/devcycle/maintenance-findings/x.md"],
];
export function recordStoreTrackingErrors(repoRoot) {
  const errs = [];
  for (const [store, probe] of RECORD_STORES) {
    const res = spawnSync("git", ["check-ignore", "-q", "--no-index", probe], { cwd: repoRoot });
    if (res.status === 0) errs.push(`.gitignore must not ignore ${store} — devcycle's own records must stay tracked`);
  }
  return errs;
}

// `references/config.md` § Doc tracking owns what each policy does with each artifact devcycle
// writes, and a row reading `local` in every column — audit reports — asks for exactly the
// `!docs/<sub>/` + `docs/<sub>/*` pair: the directory stays visible, nothing written inside it is
// ever committed. That shape is a decision, not a defect. What is always a defect is a file this
// repo already tracks under `docs/` that its own ignore rules also veto, because every commit
// site drops the paths `git check-ignore` vetoes — devcycle stops updating a doc it still ships,
// and nothing says so. Asking git which tracked paths it would ignore covers every way to hide
// one, including the `docs/<sub>/` and `docs/<sub>` shapes a match on `docs/<sub>/*` misses, and
// those are the worse traps: nothing can be re-included out of an excluded directory.
// `--no-index` is what makes the question answerable at all — without it check-ignore calls every
// tracked path "not ignored", which is the whole set being asked about.
export function docsSubdirTrackingErrors(repoRoot) {
  const listed = spawnSync("git", ["ls-files", "-z", "--", "docs"], { cwd: repoRoot, encoding: "utf8" });
  if (listed.status !== 0) return []; // no repo to ask, so nothing here is tracked
  const tracked = listed.stdout.split("\0").filter(Boolean);
  if (!tracked.length) return [];
  // Status 1 is "none of these are ignored"; anything else means git could not answer, and a
  // guess either way would be worse than the silence.
  const vetoed = spawnSync("git", ["check-ignore", "--no-index", "--stdin", "-z"], {
    cwd: repoRoot,
    input: tracked.join("\0"),
    encoding: "utf8",
  });
  if (vetoed.status !== 0) return [];
  return vetoed.stdout
    .split("\0")
    .filter(Boolean)
    .map(
      (p) =>
        `.gitignore: ${p} is tracked and ignored — every commit site drops a path ` +
        "`git check-ignore` vetoes, so devcycle can no longer update it. Allowlist it below the " +
        "pattern that hides it, or untrack it if references/config.md § Doc tracking keeps that " +
        "artifact local."
    );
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
    // A tracked-or-not file's text, or null when it is absent.
    textOrNull: (rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : null),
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
    // The cross-reference scope with what checks 4, 40 and 41 read from it: each file's text, its
    // heading slugs (the anchors a link may name) and every §M label some heading or bold-led list item defines.
    crossRefs: lazy(() => {
      const listed = tracked();
      const inTree = (path) => (listed ? listed.includes(path) : true) && existsSync(join(root, path));
      const files = [
        ...CROSS_REF_DIRS.flatMap((d) => (existsSync(join(root, d)) ? [...walk(join(root, d))].filter((p) => p.endsWith(".md")) : [])),
        ...CROSS_REF_ROOT_FILES.filter(inTree).map((p) => join(root, p)),
      ];
      const texts = new Map(files.map((p) => [p, readFileSync(p, "utf8")]));
      const headings = new Map();
      const definedLabels = new Set();
      for (const [p, text] of texts) {
        const slugs = new Set();
        for (const line of text.split("\n")) {
          const heading = /^#{1,6}\s+(.*)$/.exec(line);
          if (heading) slugs.add(slug(heading[1]));
          if (heading || /^\s*(?:[-*]|\d+\.)\s+\*\*/.test(line))
            for (const m of line.matchAll(/§M(\d+)/g)) definedLabels.add(m[1]);
        }
        headings.set(p, slugs);
      }
      return { files, texts, headings, definedLabels };
    }),
    // The stage enum as commands/cycle.md states it: `- stage: <a|b|c>`. The written list is
    // src/core/pure/stages.mjs, and check 45 holds this line to it, so a new stage goes into both.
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
          String.raw`${SEP}+(["']?)(?:\./)?((?:scripts|src|workflows)/[A-Za-z0-9._/-]+)\1?`,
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

// 4. Every ${CLAUDE_PLUGIN_ROOT}/<path> must name a file that ships. A placeholder is not a path: a match
//    that ends in "/" or runs straight into `<`, `…`, `*` or `{` stands for a family of paths.
function pluginRootPaths(ctx) {
  const { root, rel } = ctx;
  for (const [p, text] of ctx.crossRefs.texts) {
    const seen = new Set();
    for (const m of text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([A-Za-z0-9._/-]+)/g)) {
      if (m[1].endsWith("/") || /[<…*{]/.test(text[m.index + m[0].length] ?? "")) continue;
      const target = m[1].replace(/[.,;:]+$/, "");
      if (seen.has(target)) continue;
      const abs = join(root, target);
      if (!existsSync(abs) || !statSync(abs).isFile()) {
        seen.add(target);
        ctx.fail(`${rel(p)}: \${CLAUDE_PLUGIN_ROOT}/${target} names no file in the plugin`);
      }
    }
  }
}

// 40. A relative markdown link names a path that exists; when the file it names is in the cross-reference
//     scope, its #anchor is one of that file's heading slugs.
function relativeLinks(ctx) {
  const { rel } = ctx;
  const { texts, headings } = ctx.crossRefs;
  for (const [p, text] of texts)
    text.split("\n").forEach((line, i) => {
      for (const m of line.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
        const target = m[1].trim();
        if (/^(https?:|mailto:|#)/.test(target) || target.startsWith("${CLAUDE_PLUGIN_ROOT}")) continue;
        const [path, anchor] = target.split("#");
        if (!path) continue;
        const abs = resolve(dirname(p), path);
        if (!existsSync(abs)) ctx.fail(`${rel(p)}:${i + 1} → ${target} (missing file)`);
        else if (anchor && headings.has(abs) && !headings.get(abs).has(anchor))
          ctx.fail(`${rel(p)}:${i + 1} → ${target} (missing anchor #${anchor})`);
      }
    });
}

// 41. A §M<n> section label cited anywhere in the scope is defined somewhere in it. Existence only: a
//     definition is a §M<n> on a heading line or a bold-led list item, so an oddly formatted real one
//     reads as missing and flags its citations.
function sectionLabels(ctx) {
  const { texts, definedLabels } = ctx.crossRefs;
  for (const [p, text] of texts)
    text.split("\n").forEach((line, i) => {
      for (const m of line.matchAll(/§M(\d+)/g))
        if (!definedLabels.has(m[1])) ctx.fail(`${ctx.rel(p)}:${i + 1} → §M${m[1]} (no definition in surface)`);
    });
}

// The commands that carry an `$ARGUMENTS` substitution point, with how many each has; the platform
// substitutes every occurrence in a command, so a mention anywhere else is replaced with the arguments' text.
export const ARGUMENTS_SUBSTITUTIONS = { "commands/cycle.md": 2, "commands/reconcile.md": 1, "commands/verify.md": 1 };

const EMPHASIS_RE = /(?<![\w-])(NEVER|MUST|ALWAYS|ONLY|IMPORTANT|CRITICAL|DO NOT)(?![\w-])/;
const RATIONALISATION_TABLE_RE = /^\s*\|\s*Rationali[sz]ation\s*\|/i;
const STANDARD = "CONTRIBUTING.md § Writing instructions";

// 42. Instruction text states a rule plainly (CONTRIBUTING.md § Writing instructions): no capitalised
//     emphasis outside code, no anti-rationalisation table, and `$ARGUMENTS` only at a command's
//     substitution point, because the platform replaces every occurrence with the arguments' text.
function instructionStyle(ctx) {
  for (const [p, text] of ctx.surfaceTexts) {
    const file = ctx.rel(p);
    let fenced = false;
    let arguments_ = 0;
    text.split("\n").forEach((line, i) => {
      const at = `${file}:${i + 1}`;
      for (let n = line.split("$ARGUMENTS").length - 1; n > 0; n--)
        if (++arguments_ > (ARGUMENTS_SUBSTITUTIONS[file] ?? 0))
          ctx.fail(`${at}: $ARGUMENTS outside a substitution point; name the arguments in words (${STANDARD})`);
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      else if (!fenced) {
        const word = line.replace(/(`+)[^`]*?\1/g, "").match(EMPHASIS_RE)?.[1];
        if (word) ctx.fail(`${at}: capitalised emphasis "${word}"; state the rule plainly (${STANDARD})`);
        if (RATIONALISATION_TABLE_RE.test(line)) ctx.fail(`${at}: anti-rationalisation table; drop it (${STANDARD})`);
      }
    });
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

// What a measured figure past its ceiling asks of the change, in checks 9 and 15.
function pastCeiling(fixture, key, figure) {
  const ceiling = withHeadroom(figure);
  return (
    `review the growth: trim it, or set the ceiling to ${ceiling} (${HEADROOM_PERCENT}% headroom) ` +
    `and record "budget: ${fixture} ${key} ${ceiling}" in ${DECISIONS_DOC}`
  );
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
        `validate: notice: ${r}: ${n} lines, fewer than ${NEAR_CEILING_LINES} under the ${key} ceiling ${max} — ` +
          `trim it before adding to it, or raise the ceiling with a decisions entry`
      );
  }
  if (budgetsParsed && Number.isInteger(budgets.surfaceTotal) && surfaceLines > budgets.surfaceTotal)
    fail(
      `runtime surface ${surfaceLines} lines > baseline ${budgets.surfaceTotal} (${BUDGET_PATH}) — ` +
        pastCeiling("surface-budget.json", "surfaceTotal", surfaceLines)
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
  const scripts = ["scripts", "src"].map((d) => join(root, d)).filter((d) => existsSync(d)).flatMap((d) => [...ctx.walk(d)]);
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
  const { root, fail, rel } = ctx;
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
        // "startedAt" and "profile" are written by the script itself, so no surface instruction ever
        // names a flag for them. The last four are what scripts/run-conditions.mjs reads.
        const STRUCTURAL_FIELDS = new Set(["kind", "runId", "repoSlug", "schemaVersion", "startedAt", "profile",
          "claudeCodeVersion", "sessionModel", "sessionEffort", "baseCommit"]);
        const FLAG_NAME = { pluginVersion: "plugin-version", pluginSha: "plugin-sha", sessionHash: "sessionId" };
        const RULE2_KINDS = new Set(["run", "session"]);
        for (const sub of subs.filter((s) => RULE2_KINDS.has(s.properties?.kind?.const)))
          for (const field of Object.keys(sub.properties ?? {})) {
            if (STRUCTURAL_FIELDS.has(field)) continue; // computed by the script, never a flag
            const flag = FLAG_NAME[field] ?? field;
            const named = [...ctx.surfaceTexts.values()].some((text) => new RegExp(`--${flag}(?![\\w-])`).test(text));
            if (!named)
              fail(`tests/fixtures/run-record.schema.json: "${sub.title}.${field}" is declared but no surface instruction names --${flag}`);
          }
        // wave-setup.mjs takes a --knobs too, so finding the flag somewhere says nothing about the run
        // header: every instruction that mints one has to carry it.
        for (const [p, text] of ctx.surfaceTexts)
          for (const [mint] of text.matchAll(/`[^`]*run-record\.mjs"? new\s[^`]*`/g))
            if (!/--knobs(?![\w-])/.test(mint))
              fail(`${rel(p)}: a run-record.mjs new instruction names no --knobs, so the run it mints records no setting`);
      }
    }
  }
}

function culpritVocabulary(ctx) {
  const { root, fail, stages } = ctx;
  // 14. The culprit vocabulary (references/culprits.json) is well-formed: sorted, unique,
  //     lowercase-hyphen slugs of at most 6 words, kinds from the enum, phases from
  //     commands/cycle.md's stage enum, semver since. The file is part of the shipped surface, so
  //     absence is a failure.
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

// The two closures every cycle loads: check 15 requires their all-hops ceiling, so deleting the key
// cannot switch the ceiling off.
const CYCLE_ENTRY_ALL_HOPS = new Set(["playbooks/reviewing-the-branch.md", "playbooks/planning-waves.md"]);

function contextBudget(ctx) {
  const { root, fail, namesIn, measured, decisionsText } = ctx;
  const { budgets, parsed: budgetsParsed } = ctx.budgetBaseline;
  const contextRows = [];
  // 15. Measured context against committed ceilings, one-way: a figure above its ceiling fails, a
  //     figure at or below it passes — neither a trim nor growth inside the headroom needs a fixture
  //     edit, and a raise is a decision.
  //     Per entry point (a command, a skill, a playbook or an agent): its own bytes
  //     plus every reference reachable from it through ${CLAUDE_PLUGIN_ROOT} citations, in
  //     tests/fixtures/context-budget.json; a high-fan-in reference's own bytes, same file; and each
  //     entry point's all-hops closure where tests/fixtures/surface-budget.json holds an
  //     `allHopsBytes:<entry>` ceiling. Bytes, not lines: a context window is spent in bytes, and a long
  //     line costs what it costs. The figures come from scripts/budget-decisions.mjs's measureBudgets;
  //     citations are followed by scripts/context-closure.mjs, which context-report.mjs shares.
  const CONTEXT_BUDGET_PATH = "tests/fixtures/context-budget.json";
  const contextFile = join(root, CONTEXT_BUDGET_PATH);
  // `contextParsed` tracks whether a usable baseline survived, for check 14's reason: a
  // `contextBaseline === null` sentinel cannot tell "parse failed" from a file whose whole
  // content legally parses to `null`, and the shape guard is what keeps a truthy non-object
  // from reaching the `in` below — which throws on a primitive, killing the run before
  // checks 17 and 18 execute at all.
  let contextBaseline, contextParsed = false;
  if (!existsSync(contextFile)) {
    fail(`${CONTEXT_BUDGET_PATH}: missing — no entry point declares its context cost, so growth could not be reviewed`);
  } else {
    contextParsed = true;
    try {
      contextBaseline = JSON.parse(readFileSync(contextFile, "utf8"));
    } catch (e) {
      contextParsed = false;
      fail(`${CONTEXT_BUDGET_PATH}: not valid JSON — ${e.message}`);
    }
    if (contextParsed && (typeof contextBaseline !== "object" || contextBaseline === null || Array.isArray(contextBaseline))) {
      fail(
        `${CONTEXT_BUDGET_PATH}: must be a JSON object mapping each entry point and each high-fan-in reference to its byte budget, ` +
          `got ${JSON.stringify(contextBaseline)}`
      );
      contextParsed = false;
    }
    if (contextParsed) {
      const entryPoints = entryPointPaths(root);
      for (const p of entryPoints) {
        const bytes = measured.context[p];
        if (!(p in contextBaseline)) {
          fail(
            `${p}: no entry in ${CONTEXT_BUDGET_PATH} — an entry point must declare its context budget; ` +
              `add "${p}": ${withHeadroom(bytes)}`
          );
          continue;
        }
        const limit = contextBaseline[p];
        if (!Number.isInteger(limit)) {
          fail(`${CONTEXT_BUDGET_PATH}: ${p} must be an integer, got ${JSON.stringify(limit)}`);
          continue;
        }
        contextRows.push({ path: p, bytes, limit, allHops: closure(p, { follow: "all", root }) });
        if (bytes > limit)
          fail(
            `${p}: ${bytes} bytes > baseline ${limit} (${CONTEXT_BUDGET_PATH}, entry point plus its cited references) — ` +
              pastCeiling("context-budget.json", p, bytes)
          );
        const allHopsKey = `allHopsBytes:${p}`;
        const allHopsLimit = budgetsParsed ? budgets[allHopsKey] : undefined;
        if (allHopsLimit === undefined && budgetsParsed && CYCLE_ENTRY_ALL_HOPS.has(p))
          fail(`${allHopsKey}: no ceiling in ${BUDGET_PATH} — every cycle loads this closure, so its all-hops ceiling is required; restore it`);
        if (allHopsLimit !== undefined) {
          if (!Number.isInteger(allHopsLimit)) fail(`${BUDGET_PATH}: ${allHopsKey} must be an integer, got ${JSON.stringify(allHopsLimit)}`);
          else if (measured.surface[allHopsKey] > allHopsLimit)
            fail(
              `${allHopsKey}: ${measured.surface[allHopsKey]} bytes > baseline ${allHopsLimit} (${BUDGET_PATH}, the all-hops closure) — ` +
                pastCeiling("surface-budget.json", allHopsKey, measured.surface[allHopsKey])
            );
        }
      }
      // A reference's entry gates its own bytes. It is required at FAN_IN_THRESHOLD readers and
      // keeps gating below them, so a reference that loses readers cannot grow unreviewed. An entry is
      // removed only with its file: one the decisions log has ever recorded stays required while the
      // file exists.
      const references = namesIn("references").map((f) => `references/${f}`);
      const fanIn = highFanInReferences(root);
      const recorded = decisionsText === null ? new Map() : recordedBudgets(decisionsText).recorded;
      for (const ref of references) {
        const n = fanIn.get(ref) ?? 0;
        const bytes = measured.context[ref] ?? Buffer.byteLength(readFileSync(join(root, ref), "utf8"));
        if (!(ref in contextBaseline)) {
          if (newestRecorded(recorded, "context-budget.json", ref))
            fail(
              `${ref}: its context-budget entry was retired while the file still exists — ` +
                `restore the entry at ${withHeadroom(bytes)}; an entry is removed only with its file`
            );
          else if (n >= FAN_IN_THRESHOLD)
            fail(
              `${ref}: read by ${n} files (threshold ${FAN_IN_THRESHOLD}) and has no entry in ${CONTEXT_BUDGET_PATH} — ` +
                `a high-fan-in reference declares its own byte budget; add "${ref}": ${withHeadroom(bytes)}`
            );
          continue;
        }
        const limit = contextBaseline[ref];
        if (!Number.isInteger(limit)) {
          fail(`${CONTEXT_BUDGET_PATH}: ${ref} must be an integer, got ${JSON.stringify(limit)}`);
          continue;
        }
        if (bytes > limit)
          fail(
            `${ref}: ${bytes} bytes > baseline ${limit} (${CONTEXT_BUDGET_PATH}, the reference's own bytes) — ` +
              pastCeiling("context-budget.json", ref, bytes)
          );
      }
      for (const p of Object.keys(contextBaseline))
        if (!entryPoints.includes(p) && !references.includes(p))
          fail(
            `${CONTEXT_BUDGET_PATH}: entry "${p}" names no such entry point or reference — ` +
              `remove it with a "budget: context-budget.json ${p} retired" line, or restore the file`
          );
    }
  }

  // L17: the all-hops closure follows the playbook and command hops check 15 deliberately does not gate.
  // Reported beside the gated figure so the hops stay visible without collapsing every budget
  // into one number.
  if (contextRows.length) {
    ctx.report.push("context (check 15 gates each entry point's refs-only bytes and, where surface-budget.json holds a ceiling, its all-hops bytes):");
    for (const r of contextRows)
      ctx.report.push(`  ${r.path}  refs-only ${r.bytes}/${r.limit} B  all-hops ${r.allHops.files.length} files, ${r.allHops.words} words`);
  }
}

function commandCount(ctx) {
  const { fail, namesIn } = ctx;
  // 17. The command count is a regression guard, not a target. D7 proposed collapsing seven verbs
  //     to five; that required folding `continue` into `cycle` (declined — docs/DECISIONS.md,
  //     2026-08-12) and removing `onboard` (never specified anywhere). Neither happened. The
  //     ceiling is today's count so an added command is a deliberate surface decision, not a file
  //     addition; it was raised 7→8 when `maintain` landed (the deliberate eighth command), and
  //     8→9 when `reconcile` landed (the deliberate ninth command), and 9→10 when `stop` landed (the
  //     deliberate tenth command).
  const COMMAND_CEILING = 10;
  const commandCount = namesIn("commands").length;
  if (commandCount > COMMAND_CEILING)
    fail(
      `${commandCount} commands > ${COMMAND_CEILING} — the user-facing verb count is a surface decision, ` +
        `not a file addition; raise this ceiling deliberately or fold the new entry point into an existing one`
    );
}

function modelTiers(ctx) {
  const { root, fail } = ctx;
  // 18. The model-tier table (references/model-tiers.json) is well-formed: every entry names a
  //     family, an integer rank and a compilable match, ranks ascend strictly, and no family
  //     repeats. The ceiling rule in references/model-routing.md is only as trustworthy as this ordering,
  //     and scripts/model-tiers.mjs reads it verbatim.
  const TIERS_PATH_REL = "references/model-tiers.json";
  const tiersFile = join(root, TIERS_PATH_REL);
  if (!existsSync(tiersFile)) {
    fail(`${TIERS_PATH_REL}: missing — the orchestrator ceiling has no ordering to rank against`);
  } else {
    // `parsed` tracks whether a usable table survived, for check 14's reason: a `tierTable === null`
    // sentinel cannot tell "parse failed" from a file whose whole content legally parses to `null`.
    let tierTable, parsed = true;
    try {
      tierTable = JSON.parse(readFileSync(tiersFile, "utf8"));
    } catch (e) {
      parsed = false;
      fail(`${TIERS_PATH_REL}: not valid JSON — ${e.message}`);
    }
    if (parsed && !Array.isArray(tierTable)) {
      fail(`${TIERS_PATH_REL}: must be an array`);
      parsed = false;
    }
    if (parsed) {
      // An empty table is the one well-formed-looking shape the loop below cannot catch: it runs
      // zero times, so `rank()` returns null for every id and every dispatch degrades to the
      // session tier — policy-free, and silently so.
      if (tierTable.length === 0)
        fail(
          `${TIERS_PATH_REL}: 0 entries, at least 1 required — an empty table ranks no family, so ` +
            `every dispatch would fall back to the session tier; restore the tier entries`
        );
      const families = [];
      let previousRank = null;
      for (const [i, e] of tierTable.entries()) {
        const at = `${TIERS_PATH_REL}[${i}]`;
        if (typeof e?.family !== "string" || !e.family)
          fail(`${at}: family must be a non-empty string, got ${JSON.stringify(e?.family)}`);
        else families.push(e.family);
        if (!Number.isInteger(e?.rank)) fail(`${at}: rank must be an integer, got ${JSON.stringify(e?.rank)}`);
        else {
          if (previousRank !== null && e.rank <= previousRank)
            fail(`${at}: ranks must ascend strictly — ${e.rank} follows ${previousRank}; renumber or reorder the table so each rank exceeds the one before`);
          previousRank = e.rank;
        }
        if (typeof e?.match !== "string" || !e.match)
          fail(`${at}: match must be a non-empty string, got ${JSON.stringify(e?.match)}`);
        else {
          try {
            new RegExp(e.match);
          } catch (err) {
            fail(`${at}: match ${JSON.stringify(e.match)} is not a valid regular expression — ${err.message}`);
          }
        }
      }
      const dupeFamilies = [...new Set(families.filter((f, i) => families.indexOf(f) !== i))];
      if (dupeFamilies.length)
        fail(`${TIERS_PATH_REL}: duplicate family name(s) ${dupeFamilies.join(", ")} — each family must appear exactly once, or the ranking it resolves to is ambiguous`);
    }
  }
}

function changelogDates(ctx) {
  const { root, fail } = ctx;
  // 19. Every CHANGELOG version heading carries its release date. Doctor's recency band reads the
  //     dates (scripts/verification.mjs's releaseDates), so a heading with no date silently drops
  //     that release out of the band.
  const changelogPath = join(root, "CHANGELOG.md");
  if (existsSync(changelogPath)) {
    const VERSION_HEADING = /^## \d+\.\d+\.\d+/;
    const DATED_HEADING = /^## \d+\.\d+\.\d+ — (\d{4})-(\d{2})-(\d{2})[ \t]*$/;
    for (const line of readFileSync(changelogPath, "utf8").split("\n")) {
      if (!VERSION_HEADING.test(line)) continue;
      const m = line.match(DATED_HEADING);
      if (!m) {
        fail(`CHANGELOG.md: heading "${line.trim()}" carries no release date — expected \`## <version> — YYYY-MM-DD\``);
        continue;
      }
      // A real calendar date, not merely the shape: Date rolls 2026-02-30 forward to March 2
      // rather than rejecting it, so the round-trip is the check.
      const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
      const dt = new Date(Date.UTC(y, mo - 1, d));
      if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== mo || dt.getUTCDate() !== d)
        fail(`CHANGELOG.md: heading "${line.trim()}" carries "${m[1]}-${m[2]}-${m[3]}", which is not a real calendar date`);
    }
  }
}

function readOnlyAgents(ctx) {
  const { root, fail, namesIn, frontmatter } = ctx;
  // 20. A "read-only-mandate" agent — its frontmatter grants Bash, and its body prose asserts
  //     read-only access even though Bash itself is not actually restricted by the harness — must
  //     either name the git guard or name both "commit" and "push" among the git operations it
  //     disclaims. Naming the guard is enough because it denies that agent's git writes, so the
  //     prose no longer carries the rule. Without it, naming only one (as agents/task-reviewer.md
  //     once did, "committing" with no "push") leaves the prose silent on the one write a
  //     Bash-wielding "read-only" agent could actually make stick.
  const READ_ONLY_RE = /read[- ]only/i;
  const GIT_GUARD = "hooks/block-destructive-git.mjs";
  for (const f of namesIn("agents")) {
    const path = join(root, "agents", f);
    const tools = frontmatter(path)?.tools ?? "";
    if (!/\bBash\b/.test(tools)) continue;
    const body = readFileSync(path, "utf8");
    if (!READ_ONLY_RE.test(body) || body.includes(GIT_GUARD)) continue;
    const lower = body.toLowerCase();
    const missing = ["commit", "push"].filter((w) => !lower.includes(w));
    if (missing.length)
      fail(`agents/${f}: grants Bash and claims read-only access but never names ${missing.join(" or ")} among the disallowed git operations; name ${missing.join(" and ")} there, or name ${GIT_GUARD}, which refuses them`);
  }
}

function persistCredentials(ctx) {
  const { fail, workflowsDir } = ctx;
  // 21. A job that checks out with `persist-credentials: false` and later runs `git push` must
  //     show re-authentication evidence in between (`git remote set-url`, or a token env var like
  //     GH_TOKEN/GITHUB_TOKEN) — persist-credentials: false deliberately drops the checkout's push
  //     credential, so a push after it with no replacement credential fails at push time, or worse,
  //     invites "fixing" it by dropping persist-credentials: false instead. Text-based, not a YAML
  //     parse: this repo's own workflow YAML is flat enough that job bodies are delimited by their
  //     2-space-indented name lines under `jobs:`.
  const REAUTH_RE = /git remote set-url|\bGH_TOKEN\b|\bGITHUB_TOKEN\b|\b[A-Z][A-Z0-9]*_TOKEN\b/;
  if (existsSync(workflowsDir))
    for (const f of readdirSync(workflowsDir)) {
      if (!/\.ya?ml$/.test(f)) continue;
      const text = readFileSync(join(workflowsDir, f), "utf8");
      const jobsAt = text.search(/^jobs:[ \t]*$/m);
      if (jobsAt === -1) continue; // no jobs: section, nothing to check
      const jobsText = text.slice(jobsAt);
      const jobHeads = [...jobsText.matchAll(/^ {2}([A-Za-z0-9_-]+):[ \t]*$/gm)];
      for (const [i, m] of jobHeads.entries()) {
        const jobStart = m.index + m[0].length;
        const jobEnd = i + 1 < jobHeads.length ? jobHeads[i + 1].index : jobsText.length;
        const jobText = jobsText.slice(jobStart, jobEnd);
        const credAt = jobText.search(/persist-credentials:\s*false/);
        if (credAt === -1) continue;
        // Only a hazard when the persist-credentials: false belongs to a checkout step — a
        // detached occurrence elsewhere in the job (there is none in practice, but the text scan
        // cannot otherwise tell) would be a false positive.
        if (jobText.lastIndexOf("actions/checkout", credAt) === -1) continue;
        for (const push of jobText.matchAll(/git push\b/g)) {
          if (push.index <= credAt) continue; // only a push AFTER the checkout is the hazard
          if (!REAUTH_RE.test(jobText.slice(credAt, push.index)))
            fail(
              `.github/workflows/${f}: job "${m[1]}" checks out with persist-credentials: false and later runs ` +
                `git push with no re-authentication evidence (e.g. git remote set-url, or a *_TOKEN env var) in between`
            );
        }
      }
    }
}

function hooksRegistration(ctx) {
  const { root, fail } = ctx;
  // 22. hooks/hooks.json is machinery Claude loads at runtime, but it is JSON, so the surface walk
  //     above — scoped to .md under playbooks/ commands/ agents/ references/ — structurally cannot
  //     see it, and check 4's ${CLAUDE_PLUGIN_ROOT} resolution rides on that same walk. Until this
  //     check, renaming a hook script or emptying a matcher silently disarmed a registered hook
  //     while every other check, and every hook test, stayed green. What is asserted here is that
  //     the registration exists at all, and is well-formed and resolvable — every command entry
  //     carries type: "command", every matcher is non-empty and compiles (or is the documented "*"
  //     literal), and every ${CLAUDE_PLUGIN_ROOT} path resolves — the JSON analogue of check 4;
  //     WHICH tools a given hook must cover is policy, asserted in tests/unit/golden-path.test.mjs.
  //     It also holds the document to the two top-level keys Claude Code reads — hooks, and modules
  //     naming the one hooks module — because an unknown key, like a misspelt modules, loads nothing
  //     and says nothing.
  //     The `hooksParsed` flag follows check 9's baseline pattern: a document that failed to parse
  //     must report that and stop, never fall through and leave the registration unchecked at exit 0.
  const hooksDir = join(root, "hooks");
  const hooksPath = join(root, "hooks/hooks.json");
  if (existsSync(hooksDir) && !existsSync(hooksPath)) {
    fail(
      "hooks/hooks.json is missing but hooks/ ships a component — a hook script with no registration " +
        "never fires; deleting or renaming this file is the exact disarm this check exists to catch"
    );
  } else if (existsSync(hooksPath)) {
    let hooksDoc, hooksParsed = true;
    try {
      hooksDoc = JSON.parse(readFileSync(hooksPath, "utf8"));
    } catch (e) {
      hooksParsed = false;
      fail(`hooks/hooks.json: not valid JSON — ${e.message}`);
    }
    if (hooksParsed && hooksDoc && typeof hooksDoc === "object" && !Array.isArray(hooksDoc)) {
      for (const key of Object.keys(hooksDoc))
        if (key !== "hooks" && key !== "modules")
          fail(`hooks/hooks.json: unknown top-level key "${key}" — Claude Code reads only "hooks" and "modules"`);
      if ("modules" in hooksDoc) {
        const mods = hooksDoc.modules;
        if (!Array.isArray(mods) || mods.length !== 1 || typeof mods[0] !== "string")
          fail(`hooks/hooks.json: "modules" must be an array of exactly one path string, got ${JSON.stringify(mods)}`);
        else {
          const rel = relative(hooksDir, join(hooksDir, mods[0]));
          const target = join(hooksDir, rel);
          if (mods[0].startsWith("/") || rel === "" || rel.startsWith(".."))
            fail(`hooks/hooks.json: modules[0] "${mods[0]}" must be a relative path inside hooks/`);
          else if (!existsSync(target) || !statSync(target).isFile())
            fail(`hooks/hooks.json: modules[0] "${mods[0]}" names no file in hooks/ — the module never loads`);
        }
      }
    }
    const events = hooksDoc?.hooks;
    if (hooksParsed && (typeof events !== "object" || events === null || Array.isArray(events)))
      fail(`hooks/hooks.json: must carry a "hooks" object keyed by event name, got ${JSON.stringify(events)}`);
    else if (hooksParsed)
      for (const [event, entries] of Object.entries(events)) {
        if (!Array.isArray(entries) || entries.length === 0) {
          fail(`hooks/hooks.json: ${event} must be a non-empty array of matcher entries`);
          continue;
        }
        for (const [i, entry] of entries.entries()) {
          const at = `hooks/hooks.json: ${event}[${i}]`;
          if (typeof entry?.matcher !== "string" || entry.matcher.trim() === "")
            fail(`${at}: matcher must be a non-empty string — an empty matcher registers a hook that never fires`);
          // "*" is a literal the harness documents specially, meaning "match every tool" — it is
          // not regex syntax (`new RegExp("*")` throws "Nothing to repeat"), so compiling it here
          // would reject the documented match-all matcher with a message asserting the hook can
          // never fire, when in fact it fires on everything. Every other matcher is still required
          // to compile as a regular expression.
          else if (entry.matcher !== "*") {
            try {
              new RegExp(entry.matcher);
            } catch (e) {
              fail(
                `${at}: matcher "${entry.matcher}" is not a valid regular expression (${e.message}) — the ` +
                  "registered hook can never fire"
              );
            }
          }
          const commands = Array.isArray(entry?.hooks) ? entry.hooks : null;
          if (!commands || commands.length === 0) {
            fail(`${at}: hooks must be a non-empty array of commands`);
            continue;
          }
          for (const [j, h] of commands.entries()) {
            if (h?.type !== "command")
              fail(
                `${at}.hooks[${j}]: type must be "command" — dropping or misspelling it means this entry is not ` +
                  "a command hook, so the harness never registers it and the guard is unregistered"
              );
            const cmd = typeof h?.command === "string" ? h.command : "";
            if (cmd.trim() === "") {
              fail(`${at}.hooks[${j}]: command must be a non-empty string`);
              continue;
            }
            const paths = [...cmd.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([A-Za-z0-9._/-]+)/g)];
            if (!paths.length) {
              fail(
                `${at}.hooks[${j}]: command names no \${CLAUDE_PLUGIN_ROOT}/<path> — a hook runs with the user's ` +
                  `repo as cwd, so a repo-relative command resolves to nothing and the hook silently never fires`
              );
              continue;
            }
            for (const [, raw] of paths) {
              const target = raw.replace(/[.,;:]+$/, "");
              const abs = join(root, target);
              if (!existsSync(abs) || !statSync(abs).isFile())
                fail(`${at}.hooks[${j}]: \${CLAUDE_PLUGIN_ROOT}/${target} names no file in the plugin`);
            }
          }
        }
      }
  }
}

function dispatchGovernance(ctx) {
  const { root, fail, namesIn } = ctx;
  // 23. Every dispatch instruction in playbooks/ and commands/ names its governing model-tier
  //     rule -- subagentModel, references/model-routing.md (or references/config.md), or an inline
  //     "fast tier"/"session tier" -- so a dispatch is never silently undocumented (issue #171).
  //     Checks presence of a citation, not that it is the correct one, the same posture check 11
  //     takes for a reference's consumer. The window is the dispatch's own enclosing numbered
  //     step (or heading section, when no numbered step wraps it) -- never the whole file, or a
  //     citation for one dispatch would silently satisfy an unrelated dispatch elsewhere in the
  //     same file (references/model-routing.md § Model tiers owns the derivation this checks nothing
  //     about, only that a pointer to it, or an equivalent citation, exists).
  {
    const DISPATCH_RE = /(?:Dispatch\s+(?:exactly ONE\s+)?`?devcycle:[a-z-]+`?|`?devcycle:[a-z-]+`?\s+dispatch\b)/gi;
    const GOVERNANCE_RE =
      /subagentModel|references\/model-routing\.md|references\/config\.md|\bfast tier\b|\bsession tier\b/i;
    const STEP_RE = /^\d+\.\s/;
    const HEADING_RE = /^#{1,6}\s/;
    for (const dir of ["playbooks", "commands"]) {
      for (const f of namesIn(dir)) {
        const text = readFileSync(join(root, dir, f), "utf8");
        const lines = text.split("\n");
        for (const m of text.matchAll(DISPATCH_RE)) {
          const lineNo = text.slice(0, m.index).split("\n").length; // 1-based
          let unitStart = 1, startedAtStep = false;
          for (let ln = lineNo; ln >= 1; ln--) {
            if (STEP_RE.test(lines[ln - 1])) { unitStart = ln; startedAtStep = true; break; }
            if (HEADING_RE.test(lines[ln - 1])) { unitStart = ln; break; }
          }
          let unitEnd = lines.length;
          for (let ln = unitStart + 1; ln <= lines.length; ln++) {
            if (startedAtStep && STEP_RE.test(lines[ln - 1])) { unitEnd = ln - 1; break; }
            if (HEADING_RE.test(lines[ln - 1])) { unitEnd = ln - 1; break; }
          }
          const unitText = lines.slice(unitStart - 1, unitEnd).join("\n");
          if (!GOVERNANCE_RE.test(unitText))
            fail(
              `${dir}/${f}:${lineNo}: dispatch "${m[0]}" names no governing model-tier rule (a ` +
                `subagentModel, references/model-routing.md, references/config.md, or "fast tier"/` +
                `"session tier") in its enclosing step -- see references/model-routing.md § Model tiers`
            );
        }
      }
    }
  }
}

function reinforcementPolicy(ctx) {
  const { root, fail } = ctx;
  // 24. The shipped reinforcement policy parses and holds its invariants (mirrors the
  //     observes/prevents gate): its machine block is present, each percentile sits inside
  //     (0,100), the win bar stays strictly above the culprit bar, and every count field —
  //     including the routing advisory's confidence, resample count and comparator floor — holds
  //     its range, so a floor of 0 or a missing field fails here rather than degrading a shipped
  //     advisory into one a two-row cell decides. Guarded by existsSync the
  //     same way checks 12 and 13 guard their declarations — a fixture tree that ships no policy
  //     file is not forced to, while the real plugin always ships one and the malformed-fixture
  //     test writes its own to exercise this check.
  const reinforcementPolicyPath = join(root, "references/reinforcement-policy.md");
  if (existsSync(reinforcementPolicyPath)) {
    try { readPolicy(reinforcementPolicyPath); }
    catch (e) { fail(`references/reinforcement-policy.md: ${e.message}`); }
  }
}

function docsTracking(ctx) {
  const { root, fail } = ctx;
  // 25. A docs/ file this repo tracks that its own ignore rules also veto. references/config.md
  //     § Doc tracking decides which artifacts a policy tracks at all; this only holds the tree to
  //     that decision, because a tracked-and-ignored file is one every commit site drops without
  //     saying so. Legal git, which is why only a check catches it.
  docsSubdirTrackingErrors(root).forEach(fail);
}

function recordStores(ctx) {
  const { root, fail } = ctx;
  recordStoreTrackingErrors(root).forEach(fail);
}

function citationGrammar(ctx) {
  const { root, fail } = ctx;
  // 26. The citation grammar (references/README.md): a ${CLAUDE_PLUGIN_ROOT} path is a read and a
  //     bare one names an owner. back-edge, owner-sentence, bare-read and bare-exists run over
  //     commands/, playbooks/ and references/; agents/ load in a subagent's own context and keep
  //     their own citations.
  for (const h of grammarHits(root, grammarFiles(root))) fail(`${h.rel}:${h.line}: ${h.rule}: ${h.message}`);
}

function stagesTable(ctx) {
  const { root, fail, stages } = ctx;
  // 27. references/stages.json is the stage dispatch's single owner: well-formed, keyed by exactly the
  //     stage enum minus `done` (a closed cycle resumes at nothing), every playbook entry and every
  //     surface path a note names a real file. A tree whose commands/cycle.md declares no stage enum
  //     has no stages to dispatch, so it may lack the table; any other tree may not.
  const stagesFile = join(root, "references/stages.json");
  if (!existsSync(stagesFile)) {
    if (stages.size) fail("references/stages.json: missing — commands/cycle.md declares a stage enum, and the stage dispatch has no table");
  } else {
    try {
      const table = loadStages(stagesFile);
      const keys = Object.keys(table).sort();
      const expected = [...stages].filter((s) => s !== "done").sort();
      if (!stages.size) fail("references/stages.json: keys unverifiable — no stage enum in commands/cycle.md");
      else if (JSON.stringify(keys) !== JSON.stringify(expected))
        fail(
          `references/stages.json: keys [${keys.join(", ")}] must be exactly commands/cycle.md's stage enum minus done ` +
            `[${expected.join(", ")}]`
        );
      for (const [stage, { entry, note }] of Object.entries(table)) {
        if (entry.startsWith("playbooks/") && !existsSync(join(root, entry)))
          fail(`references/stages.json: "${stage}" enters through ${entry}, which names no file in the plugin`);
        for (const h of bareExistsErrors("references/stages.json", note, (r) => existsSync(join(root, r))))
          fail(`references/stages.json: "${stage}" note: ${h.message}`);
      }
    } catch (err) {
      // loadStages names the file by its absolute path; render it relative, and name it only once.
      const reason = err.message.replaceAll(stagesFile, "references/stages.json");
      fail(reason.includes("references/stages.json") ? reason : `references/stages.json: ${reason}`);
    }
  }
}

function cycleFormatContract(ctx) {
  const { root, fail, stages } = ctx;
  const { fields: stateFields, template: stateTemplate } = ctx.stateDeclaration;
  // 29. The on-disk surface a live cycle depends on is held to a recorded contract, so an incompatible
  //     change cannot ship without a format bump and a migration (CONTRIBUTING.md § Changing a cycle's
  //     on-disk format). A tree with no format module, a fixture plugin, has nothing to hold.
  const CONTRACT_PATH = "tests/fixtures/cycle-format-contract.json";
  if (existsSync(join(root, "scripts/cycle-format.mjs"))) {
    if (!existsSync(join(root, CONTRACT_PATH))) fail(`${CONTRACT_PATH}: missing, so the cycle format's surface has no guard`);
    else {
      const live = { stages: [...stages], knobs: ROSTER.map(({ key }) => key), stateRows: stateFields, ledger: liveLedgerPatterns() };
      for (const message of contractErrors(live, JSON.parse(readFileSync(join(root, CONTRACT_PATH), "utf8")))) fail(`check 29: ${message}`);
      if (!new RegExp(`^- format: ${CURRENT_FORMAT}$`, "m").test(stateTemplate))
        fail(`references/resume.md: the state template's format row must read "- format: ${CURRENT_FORMAT}", the current format new cycles are written at`);
    }
  }
}

function hygieneRegistry(ctx) {
  const { root, fail } = ctx;
  // 30. references/hygiene-sweeps.json, the hygiene sweeps' single owner of tool pins, invocations and
  //     culprit kinds, is well-formed. A tree without it, a fixture plugin, has nothing to hold.
  const hygieneFile = join(root, "references/hygiene-sweeps.json");
  if (existsSync(hygieneFile)) {
    let registry = null;
    try {
      registry = JSON.parse(readFileSync(hygieneFile, "utf8"));
    } catch (err) {
      fail(`references/hygiene-sweeps.json: not valid JSON — ${err.message}`);
    }
    if (registry !== null) for (const message of validateRegistry(registry)) fail(`references/hygiene-sweeps.json: ${message}`);
  }
}

function claudeCodeFloor(ctx) {
  const { root, fail, workflowsDir, decisionsText } = ctx;
  // 31. The Claude Code floor is declared once, in .github/claude-code/package.json; every restatement of
  //     it, every workflow and the decisions log are held to that declaration. A tree without the owner
  //     file, a fixture plugin, has nothing to hold.
  if (existsSync(join(root, OWNER_FILE))) {
    let versions = null;
    try {
      versions = readVersions(root);
    } catch (err) {
      fail(`${OWNER_FILE}: ${err.message}`);
    }
    if (versions !== null) {
      const readUnderRoot = (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : null);
      const workflows = existsSync(workflowsDir)
        ? readdirSync(workflowsDir)
            .filter((f) => /\.ya?ml$/.test(f))
            .map((f) => ({ path: `.github/workflows/${f}`, text: readFileSync(join(workflowsDir, f), "utf8") }))
        : [];
      for (const message of floorErrors({ floor: versions.floor, read: readUnderRoot, workflows, decisionsText: decisionsText ?? "" })) fail(message);
    }
  }
}

function rolesTable(ctx) {
  const { root, fail } = ctx;
  // 32. The role table in references/model-routing.md § Roles is a rendering of references/model-policy.json,
  //     the owner; a tree without the policy file, a fixture plugin, has nothing to hold.
  const rolePolicyFile = join(root, "references/model-policy.json");
  if (existsSync(rolePolicyFile)) {
    let rolePolicy = null;
    try {
      rolePolicy = JSON.parse(readFileSync(rolePolicyFile, "utf8"));
    } catch (err) {
      fail(`references/model-policy.json: not valid JSON — ${err.message}`);
    }
    if (rolePolicy !== null) {
      const routingFile = join(root, "references/model-routing.md");
      const routingText = existsSync(routingFile) ? readFileSync(routingFile, "utf8") : "";
      for (const message of rolesTableErrors(rolePolicy, routingText)) fail(message);
      for (const message of policyEffortErrors(rolePolicy)) fail(`references/model-policy.json: ${message}`);
    }
  }
}

function repoSkills(ctx) {
  const { root, fail, frontmatter, lines } = ctx;
  const { budgets, parsed: budgetsParsed } = ctx.budgetBaseline;
  // 34. The tracked repo-local skills are the ids .gitignore re-includes under .claude/skills/ — the
  //     same file that decides what is tracked — so a contributor's untracked local skills never fail
  //     here. They are maintainer runbooks for this repository, not plugin skills: deliberately not
  //     check 7, whose one-playbook pointer shape does not fit a self-contained runbook.
  const gitignorePath = join(root, ".gitignore");
  const repoSkillIds = existsSync(gitignorePath)
    ? [...readFileSync(gitignorePath, "utf8").matchAll(/^!\.claude\/skills\/([a-z0-9-]+)\/$/gm)].map((m) => m[1])
    : [];
  if (repoSkillIds.length && budgetsParsed && !Number.isInteger(budgets.repoSkillMax))
    fail(`${BUDGET_PATH}: repoSkillMax must be an integer, got ${JSON.stringify(budgets.repoSkillMax)}`);
  for (const id of repoSkillIds) {
    const dirRel = `.claude/skills/${id}`;
    const dir = join(root, dirRel);
    if (!existsSync(dir)) {
      fail(`${dirRel}: .gitignore re-includes it but the directory does not exist`);
      continue;
    }
    for (const entry of readdirSync(dir))
      if (entry !== "SKILL.md") fail(`${dirRel}/${entry}: a repo-local skill directory holds only SKILL.md`);
    const skillFile = join(dir, "SKILL.md");
    if (!existsSync(skillFile)) {
      fail(`${dirRel}/: holds no SKILL.md`);
      continue;
    }
    const skillRel = `${dirRel}/SKILL.md`;
    const fm = frontmatter(skillFile) ?? {};
    const keys = Object.keys(fm).sort();
    if (keys.join(",") !== "description,name")
      fail(`${skillRel}: frontmatter carries exactly name and description, got ${keys.join(", ") || "none"}`);
    else if (fm.name !== id) fail(`${skillRel}: frontmatter name "${fm.name}" must equal the directory id "${id}"`);
    const n = lines(skillFile);
    if (budgetsParsed && Number.isInteger(budgets.repoSkillMax) && n > budgets.repoSkillMax)
      fail(`${skillRel}: ${n} lines > ${budgets.repoSkillMax} (baseline ${BUDGET_PATH}) — raise the baseline in this same commit if the growth is intended`);
    const namedPaths = readFileSync(skillFile, "utf8").matchAll(/\b((?:(?:scripts|references|playbooks)\/|src\/(?:[A-Za-z0-9._-]+\/)*)[A-Za-z0-9._-]+\.(?:mjs|md))\b/g);
    const named = new Set([...namedPaths].map((m) => m[1]));
    for (const path of named)
      if (!existsSync(join(root, path))) fail(`${skillRel}: names ${path}, which does not exist`);
  }
}

function assumptionRegister(ctx) {
  const { root, fail } = ctx;
  // 35. The assumption register records, per mechanism and per watch-list row, what a re-test needs:
  //     an https:// doc URL, a well-formed verified stamp and a retest trigger. A tree without the
  //     register, a fixture plugin, has nothing to hold.
  const registerFile = join(root, ASSUMPTIONS_DOC);
  if (existsSync(registerFile)) for (const message of assumptionErrors(readFileSync(registerFile, "utf8"))) fail(message);
}

function platformSources(ctx) {
  const { root, fail } = ctx;
  // 36. references/platform-sources.json, the live-source list every platform fetch reads, is
  //     well-formed: https URLs on allow-listed hosts, unique ids, resolvable fallbacks. A tree
  //     without it, a fixture plugin, has nothing to hold.
  const sourcesFile = join(root, SOURCES_JSON);
  if (existsSync(sourcesFile)) {
    let registry = null;
    try {
      registry = JSON.parse(readFileSync(sourcesFile, "utf8"));
    } catch (err) {
      fail(`${SOURCES_JSON}: not valid JSON — ${err.message}`);
    }
    if (registry !== null) for (const message of sourcesErrors(registry)) fail(`${SOURCES_JSON}: ${message}`);
  }
}

function platformFacts(ctx) {
  const { fail, textOrNull } = ctx;
  // 37. Every volatile-fact owner carries its verified stamp: the platform notes, the platform facts
  //     table and the code owners. A tree without an owner, a fixture plugin, has nothing to hold.
  const owners = STAMPED_CODE_OWNERS.map((path) => ({ path, text: textOrNull(path) })).filter((owner) => owner.text !== null);
  for (const message of platformFactErrors({ notes: textOrNull(PLATFORM_NOTES), sources: textOrNull(FACTS_DOC), owners })) fail(message);
}

function retestTerms(ctx) {
  const { fail, textOrNull } = ctx;
  // 43. Every stamped item of the three stamped docs says which changelog words should send someone back
  //     to it, or why none could. A tree without the file, a fixture plugin, has nothing to hold.
  const text = textOrNull(TERMS_JSON);
  if (text === null) return;
  let registry;
  try {
    registry = JSON.parse(text);
  } catch (err) {
    fail(`${TERMS_JSON}: not valid JSON — ${err.message}`);
    return;
  }
  const docs = Object.fromEntries(STAMPED_DOCS.map((path) => [path, textOrNull(path)]).filter(([, body]) => body !== null));
  for (const message of termsErrors(registry, docs)) fail(`${TERMS_JSON}: ${message}`);
}

function promiseP8(ctx) {
  const { root, fail, skillIds, skillPath, textOrNull } = ctx;
  // 38. Promise P8 (docs/design/README.md § 19): every standalone tool the promise lists ships as a
  //     command or a skill, and every shipped skill is listed. A missing design doc, section or P8 line
  //     fails, so the promise cannot lose its roster silently.
  const P8_DOC = "docs/design/README.md";
  const designText = textOrNull(P8_DOC);
  const promises = designText === null ? null : sections(designText).find((s) => /^19\./.test(s.heading));
  const p8 = promises?.text.match(/\*\*P8\*\* Standalone tools:([^.\n]*)\./);
  if (!p8) fail(`${P8_DOC}: § 19 carries no "**P8** Standalone tools: <names>." line — promise P8 has no roster to hold`);
  else {
    const listed = p8[1].split(",").map((name) => name.trim()).filter(Boolean);
    for (const name of listed)
      if (!existsSync(join(root, "commands", `${name}.md`)) && !skillIds.includes(name))
        fail(`${P8_DOC}: P8 lists "${name}", but neither commands/${name}.md nor ${skillPath(name)} exists`);
    for (const id of skillIds)
      if (!listed.includes(id)) fail(`${P8_DOC}: P8 does not list the shipped skill "${id}" (${skillPath(id)})`);
  }
}

function promiseP9(ctx) {
  const { fail, namesIn, skillIds, skillPath, plugin, surface } = ctx;
  // 39. Promise P9: built on superpowers, unmodified. The manifest depends on superpowers, and no
  //     local skill or agent reuses the name of a superpowers skill the surface cites — a same-named
  //     local one would shadow the upstream skill the cite means.
  if (!(Array.isArray(plugin.dependencies) && plugin.dependencies.some((dep) => dep?.name === "superpowers")))
    fail('plugin.json: dependencies must hold an entry named "superpowers" — promise P9 builds on unmodified superpowers');
  const citedSuperpowers = new Set(
    surface.flatMap((p) => [...readFileSync(p, "utf8").matchAll(/superpowers:([a-z][a-z0-9-]*)/g)].map((m) => m[1]))
  );
  const localNames = [
    ...skillIds.map((id) => [id, skillPath(id)]),
    ...namesIn("agents").map((f) => [f.replace(/\.md$/, ""), `agents/${f}`]),
  ];
  for (const [name, path] of localNames)
    if (citedSuperpowers.has(name))
      fail(`promise P9: ${path} reuses the name of the cited upstream skill superpowers:${name} — superpowers stays unmodified, so a local skill or agent must not shadow it`);
}

// A line of `=======` alone is not matched: Markdown underlines a heading with it.
const MERGE_MARKER_RE = /^(<{7}|>{7}|\|{7})/;

function mergeMarkers(ctx) {
  // 44. No tracked text file carries a leftover merge marker. A file holding a NUL byte is binary.
  for (const p of ctx.walk(ctx.root)) {
    const text = readFileSync(p, "utf8");
    if (text.includes("\0")) continue;
    text.split("\n").forEach((line, i) => {
      if (MERGE_MARKER_RE.test(line)) ctx.fail(`${ctx.rel(p)}:${i + 1}: leftover merge marker — resolve the conflict and delete the line`);
    });
  }
}

function coreBoundary(ctx) {
  // 45. src/core/ owns its facts, and no import runs against the layers.
  const { root, fail, rel, walk, stages } = ctx;
  if (!existsSync(join(root, "src/core"))) return;
  const files = ["src", "scripts", "hooks", "workflows"].map((d) => join(root, d)).filter((d) => existsSync(d))
    .flatMap((d) => [...walk(d)]).filter((p) => /\.m?js$/.test(p))
    .map((p) => ({ rel: rel(p), text: readFileSync(p, "utf8") }));
  for (const message of boundaryErrors(files)) fail(message);
  if (!existsSync(join(root, "src/core/pure/stages.mjs"))) return;
  let schema;
  try {
    schema = JSON.parse(readFileSync(join(root, "tests/fixtures/run-record.schema.json"), "utf8"));
  } catch (err) {
    fail(`tests/fixtures/run-record.schema.json: cannot compare its stage enums — ${err.message}`);
    return;
  }
  for (const message of stageStatementErrors({ cycleStages: [...stages], schema })) fail(message);
}

// In validate's run order. A numbered check keeps the number its code comment gives it. Three numbers
// are reserved and never registered or reused: 16 was a second parser of the ${CLAUDE_PLUGIN_ROOT}
// citations check 4 already tests; 28 was the budget-decision gate, gone because a trim needs no
// decision and a raise is checked against the merge base; 33 was the rules file that declared the sets
// checks 9 and 15 own.
export const RESERVED_CHECK_IDS = ["16", "28", "33"];

export const CHECKS = [
  { id: "manifests", title: "plugin.json and marketplace.json are well-formed", run: manifests },
  { id: "description-budget", title: "command and skill descriptions fit the description budget", run: descriptionBudget },
  { id: "fences", title: "markdown code fences are balanced", run: fences },
  ...SURFACE_FILE_CHECKS.flatMap(({ id, title }) => [
    { id, title, run: (ctx) => surfaceFileChecks(ctx, [id]) },
    ...(id === "3" ? [{ id: "4", title: "every CLAUDE_PLUGIN_ROOT path names a file that ships", run: pluginRootPaths }] : []),
  ]),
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
  { id: "15", title: "measured context stays under the committed per-entry-point ceilings", run: contextBudget },
  { id: "17", title: "the command count stays at its ceiling", run: commandCount },
  { id: "18", title: "the model-tier table is well-formed", run: modelTiers },
  { id: "19", title: "every CHANGELOG version heading carries a real release date", run: changelogDates },
  { id: "20", title: "a read-only agent that grants Bash names the git guard, or disclaims both commit and push", run: readOnlyAgents },
  { id: "21", title: "a workflow job that drops checkout credentials re-authenticates before it pushes", run: persistCredentials },
  { id: "22", title: "hooks/hooks.json is well-formed and every hook path resolves", run: hooksRegistration },
  { id: "23", title: "every dispatch names the model-tier rule that governs it", run: dispatchGovernance },
  { id: "24", title: "the reinforcement policy parses and holds its invariants", run: reinforcementPolicy },
  { id: "25", title: "no tracked docs/ file is also ignored", run: docsTracking },
  { id: "record-stores", title: "devcycle's own record stores are not ignored", run: recordStores },
  { id: "26", title: "the citation grammar holds over commands, playbooks and references", run: citationGrammar },
  { id: "27", title: "references/stages.json is keyed by the stage enum and names real files", run: stagesTable },
  { id: "29", title: "the on-disk surface a live cycle depends on matches its recorded contract", run: cycleFormatContract },
  { id: "30", title: "the hygiene sweeps registry is well-formed", run: hygieneRegistry },
  { id: "31", title: "every restatement of the Claude Code floor matches its owner", run: claudeCodeFloor },
  { id: "32", title: "the model-routing role table renders references/model-policy.json", run: rolesTable },
  { id: "34", title: "the tracked repo-local skills are well-formed", run: repoSkills },
  { id: "35", title: "the assumption register records what a re-test needs", run: assumptionRegister },
  { id: "36", title: "the platform source list is well-formed", run: platformSources },
  { id: "37", title: "every volatile-fact owner carries its verified stamp", run: platformFacts },
  { id: "38", title: "promise P8's roster matches the shipped commands and skills", run: promiseP8 },
  { id: "39", title: "promise P9: built on superpowers, unmodified", run: promiseP9 },
  { id: "40", title: "every relative markdown link names a file, and a heading that file has", run: relativeLinks },
  { id: "41", title: "every §M label cited has a definition", run: sectionLabels },
  { id: "42", title: "instruction text states its rules plainly", run: instructionStyle },
  { id: "43", title: "every stamped platform fact names its retest terms", run: retestTerms },
  { id: "44", title: "no tracked text file carries a leftover merge marker", run: mergeMarkers },
  { id: "45", title: "src/core/ owns its facts, and no import runs against the layers", run: coreBoundary },
];

// Runs the registered checks, in CHECKS order, only those named when `ids` is given. An id no check is
// registered under throws before any check runs.
export function runChecks(root, ids) {
  for (const id of ids ?? [])
    if (!CHECKS.some((c) => c.id === id)) throw new Error(`unknown check id: ${id}`);
  const ctx = buildContext(root);
  const selected = ids ? CHECKS.filter((c) => ids.includes(c.id)) : CHECKS;
  let walked = false;
  for (const c of selected) {
    if (!SURFACE_FILE_IDS.has(c.id)) c.run(ctx);
    else if (!walked) {
      walked = true;
      surfaceFileChecks(ctx, selected.map((s) => s.id));
    }
  }
  return { errors: ctx.errors, notices: ctx.notices, report: ctx.report };
}

// What validate prints and exits with for a run's result: the report lines and notices on stdout, then
// either the verdict line or, on stderr, every failure.
export function formatResult({ errors, notices, report }) {
  const lines = [...report, ...notices];
  return {
    status: errors.length ? 1 : 0,
    stdout: lines.map((l) => l + "\n").join("") + (errors.length ? "" : "validate: ok\n"),
    stderr: errors.length ? "VALIDATION FAILED:\n" + errors.map((e) => " - " + e + "\n").join("") : "",
  };
}
