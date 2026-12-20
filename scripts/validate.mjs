#!/usr/bin/env node
// Validates plugin manifests, command frontmatter, description budget,
// markdown fences, and cross-references between the plugin's own surface files.
// scripts/validate-checks.mjs owns the checks numbered up to 14; the ones from 15 onward still run here.
import { readFileSync, readdirSync, statSync, existsSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { readPolicy } from "./reinforcement-policy.mjs";
import { closure } from "./context-closure.mjs";
import { ROSTER } from "./resolve-knobs.mjs";
import { CURRENT_FORMAT, contractErrors, liveLedgerPatterns } from "./cycle-format.mjs";
import { bareExistsErrors, grammarFiles, grammarHits } from "./citation-grammar.mjs";
import { sections } from "./md-sections.mjs";
import { loadStages } from "./stage-entry.mjs";
import { recordedBudgets, newestRecorded, entryPointPaths, highFanInReferences, FAN_IN_THRESHOLD } from "./budget-decisions.mjs";
import { ASSUMPTIONS_DOC } from "./doc-paths.mjs";
import { floorErrors } from "./claude-code-floor.mjs";
import { assumptionErrors } from "./assumption-register.mjs";
import { SOURCES_JSON, sourcesErrors } from "./platform-sources.mjs";
import { PLATFORM_NOTES, FACTS_DOC, STAMPED_CODE_OWNERS, platformFactErrors } from "./platform-facts.mjs";
import { OWNER_FILE, readVersions } from "./claude-code-versions.mjs";
import { validateRegistry } from "./hygiene-registry.mjs";
import { rolesTableErrors } from "./model-policy.mjs";
import { BUDGET_PATH, CHECKS, buildContext, runChecksIn } from "./validate-checks.mjs";

export { trackedFiles } from "./validate-checks.mjs";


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

// `--check <id>[,<id>…]` runs only the named checks. Anything else on the command line is refused:
// a typo'd flag that ran the whole validation would read as a pass for the check the caller meant.
function parseCheckIds(args) {
  let ids = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    let value;
    if (arg === "--check") value = args[++i];
    else if (arg.startsWith("--check=")) value = arg.slice("--check=".length);
    else throw new Error(`unknown argument: ${arg}`);
    if (ids) throw new Error("--check given more than once — name every check in one comma-separated list");
    if (value === undefined || value.startsWith("--")) throw new Error("--check needs a comma-separated list of check ids");
    ids = value.split(",").map((id) => id.trim());
    if (ids.some((id) => id === "")) throw new Error(`--check list "${value}" has an empty check id`);
  }
  return ids === null ? null : [...new Set(ids)];
}

function finish(ctx) {
  for (const line of ctx.report) console.log(line);
  for (const notice of ctx.notices) console.log(`validate: notice: ${notice}`);
  if (ctx.errors.length) { console.error("VALIDATION FAILED:\n" + ctx.errors.map((e) => " - " + e).join("\n")); process.exit(1); }
  console.log("validate: ok");
}

// The checks numbered 15 onward: they read the same context the registered checks did, so nothing is computed twice.
function runRemainingChecks(ctx) {
  const { root, fail, namesIn, frontmatter, lines, skillIds, skillPath, surface, plugin, stages, measured, decisionsText, workflowsDir } = ctx;
  const { budgets, parsed: budgetsParsed } = ctx.budgetBaseline;
  const { fields: stateFields, template: stateTemplate } = ctx.stateDeclaration;

  const contextRows = [];
  // 15. Measured context against committed ceilings, one-way: a figure above its ceiling fails, a
  //     figure below it passes — a trim needs no fixture edit, and a raise is a decision.
  //     Per entry point (a command, a skill or a playbook): its own bytes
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
              `add "${p}": ${bytes}`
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
              `raise the baseline in this same commit if the growth is intended`
          );
        const allHopsKey = `allHopsBytes:${p}`;
        const allHopsLimit = budgetsParsed ? budgets[allHopsKey] : undefined;
        if (allHopsLimit !== undefined) {
          if (!Number.isInteger(allHopsLimit)) fail(`${BUDGET_PATH}: ${allHopsKey} must be an integer, got ${JSON.stringify(allHopsLimit)}`);
          else if (measured.surface[allHopsKey] > allHopsLimit)
            fail(
              `${allHopsKey}: ${measured.surface[allHopsKey]} bytes > baseline ${allHopsLimit} (${BUDGET_PATH}, the all-hops closure) — ` +
                `raise the baseline in this same commit if the growth is intended`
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
                `restore the entry at ${bytes}; an entry is removed only with its file`
            );
          else if (n >= FAN_IN_THRESHOLD)
            fail(
              `${ref}: read by ${n} files (threshold ${FAN_IN_THRESHOLD}) and has no entry in ${CONTEXT_BUDGET_PATH} — ` +
                `a high-fan-in reference declares its own byte budget`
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
              `raise the baseline in this same commit if the growth is intended`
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

  // 28. Retired: the budget-decision gate is gone — a trim needs no decision, and a raise is checked
  //     against the merge base, not this tree. The number is reserved, as 16's is.

  // 16. Every ${CLAUDE_PLUGIN_ROOT} citation resolves: that is check 4 above, which walks every
  //     surface file and tests every cited path against the tree, scripts included. The number is
  //     reserved here so the sequence stays readable — a second parser would report each broken
  //     citation twice, and would fail on a citation that merely ends a sentence unless it also
  //     repeated check 4's trailing-punctuation handling.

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

  // 18. The model-tier table (references/model-tiers.json) is well-formed: every entry names a
  //     family, an integer rank and a compilable match, ranks ascend strictly, and no family
  //     repeats. The ceiling rule in references/model-routing.md is only as trustworthy as this ordering,
  //     and scripts/model-pool.mjs reads it verbatim.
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

  // 19. Every CHANGELOG version heading carries its release date. Outer-loop turnaround
  //     (scripts/verification.mjs's releaseDates) measures issue createdAt against the release that
  //     resolved it, so a heading with no date silently drops that release out of the metric.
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

  // 20. A "read-only-mandate" agent — its frontmatter grants Bash, and its body prose asserts
  //     read-only access even though Bash itself is not actually restricted by the harness — must
  //     name both "commit" and "push" among the git operations it disclaims. Naming only one
  //     (as agents/task-reviewer.md once did, "committing" with no "push") leaves the prose
  //     silent on the one write a Bash-wielding "read-only" agent could actually make stick.
  const READ_ONLY_RE = /read[- ]only/i;
  for (const f of namesIn("agents")) {
    const path = join(root, "agents", f);
    const tools = frontmatter(path)?.tools ?? "";
    if (!/\bBash\b/.test(tools)) continue;
    const body = readFileSync(path, "utf8");
    if (!READ_ONLY_RE.test(body)) continue;
    const lower = body.toLowerCase();
    const missing = ["commit", "push"].filter((w) => !lower.includes(w));
    if (missing.length)
      fail(`agents/${f}: grants Bash and claims read-only access but never names ${missing.join(" or ")} among the disallowed git operations`);
  }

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

  // 23. Every dispatch instruction in playbooks/ and commands/ names its governing model-tier
  //     rule -- a *Model knob, references/model-routing.md (or references/config.md), or an inline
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
      /implementerModel|taskReviewerModel|branchReviewModel|walkthroughModel|references\/model-routing\.md|references\/config\.md|\bfast tier\b|\bsession tier\b/i;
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
                `*Model knob, references/model-routing.md, references/config.md, or "fast tier"/` +
                `"session tier") in its enclosing step -- see references/model-routing.md § Model tiers`
            );
        }
      }
    }
  }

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

  // 25. A docs/ file this repo tracks that its own ignore rules also veto. references/config.md
  //     § Doc tracking decides which artifacts a policy tracks at all; this only holds the tree to
  //     that decision, because a tracked-and-ignored file is one every commit site drops without
  //     saying so. Legal git, which is why only a check catches it.
  docsSubdirTrackingErrors(root).forEach(fail);

  recordStoreTrackingErrors(root).forEach(fail);

  // 26. The citation grammar (references/README.md): a ${CLAUDE_PLUGIN_ROOT} path is a read and a
  //     bare one names an owner. back-edge, owner-sentence, bare-read and bare-exists run over
  //     commands/, playbooks/ and references/; agents/ load in a subagent's own context and keep
  //     their own citations.
  for (const h of grammarHits(root, grammarFiles(root))) fail(`${h.rel}:${h.line}: ${h.rule}: ${h.message}`);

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
    }
  }

  // 33. Retired: the rules file declared the sets checks 9 and 15 own, and no budget rule is left to
  //     declare them. The number is reserved, as 16's is.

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
    const namedPaths = readFileSync(skillFile, "utf8").matchAll(/\b((?:scripts|references|playbooks)\/[A-Za-z0-9._-]+\.(?:mjs|md))\b/g);
    const named = new Set([...namedPaths].map((m) => m[1]));
    for (const path of named)
      if (!existsSync(join(root, path))) fail(`${skillRel}: names ${path}, which does not exist`);
  }

  // 35. The assumption register records, per mechanism and per watch-list row, what a re-test needs:
  //     an https:// doc URL, a well-formed verified stamp and a retest trigger. A tree without the
  //     register, a fixture plugin, has nothing to hold.
  const registerFile = join(root, ASSUMPTIONS_DOC);
  if (existsSync(registerFile)) for (const message of assumptionErrors(readFileSync(registerFile, "utf8"))) fail(message);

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

  // 37. Every volatile-fact owner carries its verified stamp: the platform notes, the platform facts
  //     table and the code owners. A tree without an owner, a fixture plugin, has nothing to hold.
  const textOrNull = (rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : null);
  const owners = STAMPED_CODE_OWNERS.map((path) => ({ path, text: textOrNull(path) })).filter((owner) => owner.text !== null);
  for (const message of platformFactErrors({ notes: textOrNull(PLATFORM_NOTES), sources: textOrNull(FACTS_DOC), owners })) fail(message);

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

  // L17: the all-hops closure follows the playbook and command hops check 15 deliberately does not gate.
  // Reported beside the gated figure so the hops stay visible without collapsing every budget
  // into one number.
  if (contextRows.length) {
    ctx.report.push("context (check 15 gates each entry point's refs-only bytes and, where surface-budget.json holds a ceiling, its all-hops bytes):");
    for (const r of contextRows)
      ctx.report.push(`  ${r.path}  refs-only ${r.bytes}/${r.limit} B  all-hops ${r.allHops.files.length} files, ${r.allHops.words} words`);
  }
}

if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  let ids;
  try {
    ids = parseCheckIds(process.argv.slice(2));
  } catch (e) {
    console.error(`validate: ${e.message}`);
    process.exit(2);
  }
  const unknown = ids?.find((id) => !CHECKS.some((c) => c.id === id));
  if (unknown !== undefined) {
    console.error(`validate: unknown check id: ${unknown}`);
    process.exit(2);
  }
  const ctx = buildContext(process.cwd());
  runChecksIn(ctx, ids);
  if (!ids) runRemainingChecks(ctx);
  finish(ctx);
}
