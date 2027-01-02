#!/usr/bin/env node
// Re-measures devcycle's token cost from session transcripts: turn counts, main-thread
// vs subagent split, context depth, tool mix, and dollar cost by model, stage, and agent.
// Read-only by default — it emits counts, dollars, model ids, tool names, and skill names only,
// and runs no promotion `- verify:` check unless invoked with --run-checks.
//
// This file is the command line alone. doctor-corpus.mjs reads the sessions, doctor-analysis.mjs compares them,
// doctor-report.mjs renders both outputs, doctor-issues.mjs drafts issues and doctor-drift.mjs checks a config file.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../../scripts/is-main.mjs";
import { resolveReset, depthLine } from "./depth-probe.mjs";
import { findTranscriptFiles } from "../core/claude/transcripts.mjs";
import { STATE_REL } from "../core/pure/devcycle-paths.mjs";
import { field } from "../core/pure/md-field-core.mjs";
import { aggregate, mergeCounts, versionProfileTable, culpritTable, readVocab } from "./doctor-analysis.mjs";
import { readRunRecords, runCorpus, summarizeCorpus, COMPLIANCE_TYPES, parseArgs } from "./doctor-corpus.mjs";
import { CHANGELOG_PATH, configDrift } from "./doctor-drift.mjs";
import {
  repoShape, StaleCulpritError, issueBody, NoComplianceCandidateError, UNPRICED_MODEL_SLUG,
  NoUnpricedModelError, unpricedModelIssueBody, complianceIssueBody, issueDraftLines,
} from "./doctor-issues.mjs";
import { buildJsonReport, renderReport, safePromotions, reportContext } from "./doctor-report.mjs";

export { doctorDir } from "./doctor-analysis.mjs";

// `--run current`: the run this checkout's state file names.
function requestedRun(value) {
  if (value !== "current") return value;
  let state = "";
  try {
    state = readFileSync(join(process.cwd(), STATE_REL), "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const id = field(state, "run");
  if (!id || id === "none") throw new Error("--run current needs a .devcycle/state.md here that names a run");
  return id;
}

function run(args) {
  const files = findTranscriptFiles(args.dir);
  if (files === null) return { ok: false, reasons: [`directory not found: ${args.dir}`] };
  if (files.length === 0) return { ok: false, reasons: [`no readable session files under ${args.dir}`] };

  const runId = args.run ? requestedRun(args.run) : null;
  const scoped = runId ? runCorpus(runId, files) : null;
  // A run's sessions are its own whether or not the transcript carries a devcycle tag.
  const { sessions, previousSessions } = scoped
    ? summarizeCorpus(scoped.files, { ...args, all: true }, scoped.runRecords)
    : summarizeCorpus(files, args, readRunRecords());
  // Nothing in one run's report is set aside as unfinished: a session still in progress counts in every table.
  if (scoped)
    for (const s of [...sessions, ...(previousSessions ?? [])])
      if (s.inFlight) Object.assign(s, { inFlight: false, inProgress: true });

  const totals = { turns: 0, mainTurns: 0, subagentTurns: 0, costUSD: 0, tools: {}, models: {} };
  for (const s of sessions) {
    totals.turns += s.turns;
    totals.mainTurns += s.mainTurns;
    totals.subagentTurns += s.subagentTurns;
    totals.costUSD += s.costUSD;
    mergeCounts(totals.tools, s.tools);
    mergeCounts(totals.models, s.models);
  }
  totals.costUSD = Math.round(totals.costUSD * 1e4) / 1e4;
  // Beside costUSD, never in it: the estimate for models the price table lacks.
  totals.provisional = aggregate(sessions).provisional;

  const runScope = scoped && { id: runId, recorded: scoped.recorded, read: scoped.read, shared: scoped.shared };
  return { ok: true, window: { since: args.since, until: args.until }, sessions, previousSessions, totals, runScope };
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`doctor: ${err.message}`);
    process.exit(1);
  }
  if (args.drift) {
    let result;
    try {
      result = configDrift(args.drift, CHANGELOG_PATH);
    } catch (e) {
      console.error(`doctor: ${e.message}`);
      process.exit(1);
    }
    const { findings, recordsParsed, staleKeys } = result;
    if (args.json) {
      console.log(JSON.stringify({ findings, recordsParsed, staleKeys }, null, 2));
    } else if (staleKeys === 0) {
      // Not the same result as a clean target: there was nothing to match against.
      console.log(
        `config-drift: nothing to check — the changelog carries no deprecated/renamed/removed keys ` +
          `(${recordsParsed} record(s) parsed), so no reference in ${args.drift} can be flagged stale`
      );
    } else if (findings.length === 0) {
      console.log(
        `config-drift: ok — no stale references in ${args.drift} ` +
          `(${staleKeys} stale key(s) checked, from ${recordsParsed} changelog record(s))`
      );
    } else {
      console.log(
        findings
          .map((f) => `${f.file}:${f.line} — stale \`${f.key}\` (superseded in ${f.changelogVersion}: ${f.supersededBy ?? "see changelog"})`)
          .join("\n")
      );
    }
    process.exit(0);
  }
  if (args.depth) {
    let r;
    try {
      r = resolveReset(process.env, process.cwd());
    } catch (e) {
      console.error(`doctor: ${e.message}`);
      process.exit(1);
    }
    // One entry per request: too long to print.
    const { depths, ...out } = r;
    console.log(args.json ? JSON.stringify(out) : depthLine(r));
    return;
  }
  let result;
  try {
    result = run(args);
  } catch (e) {
    // An unreadable transcript directory reaches here rather than being counted as empty.
    console.error(`doctor: ${e.message}`);
    process.exit(1);
  }
  if (!result.ok) {
    console.error("SESSION METRICS FAILED:\n" + result.reasons.map((r) => ` - ${r}`).join("\n"));
    process.exit(1);
  }
  // The draft path, before the report path: it prints one culprit's issue and returns. It never
  // posts, and it builds its own two tables rather than taking reportContext's, so drafting an
  // issue never runs the `gh` probe `doctor --json`'s `outer_loop` needs.
  if (args.issueBody) {
    const slug = args.issueBody;
    const tables = {
      versionProfile: versionProfileTable(result.sessions, safePromotions()),
      culprits: culpritTable(result.sessions, readVocab()),
    };
    const isCulprit = tables.culprits.some((r) => r.culprit === slug);
    let draft;
    try {
      if (slug === UNPRICED_MODEL_SLUG) {
        draft = unpricedModelIssueBody(result.sessions, repoShape(process.cwd()));
      } else if (isCulprit) {
        draft = issueBody(slug, result.sessions, tables, repoShape(process.cwd()));
      } else if (COMPLIANCE_TYPES.includes(slug)) {
        draft = complianceIssueBody(slug, result.sessions, repoShape(process.cwd()));
      } else {
        console.error(`doctor: no culprit or compliance candidate "${slug}" in this corpus`);
        process.exit(1);
      }
    } catch (e) {
      // A culprit last seen outside the recency band (StaleCulpritError), or a compliance type
      // with no cohort in this corpus (NoComplianceCandidateError): print why and exit non-zero
      // without emitting a body.
      if (e instanceof StaleCulpritError || e instanceof NoComplianceCandidateError || e instanceof NoUnpricedModelError) {
        console.error(`doctor: ${e.message}`);
        process.exitCode = 1;
        return;
      }
      throw e;
    }
    for (const line of issueDraftLines(draft)) console.log(line);
    return;
  }
  const ctx = reportContext(args, result);
  if (args.json) {
    // overview first: a consumer that truncates a long reply keeps it, where a key after the
    // per-session rows would be cut off on a real corpus.
    const { overview, ...rest } = buildJsonReport(result.sessions, ctx);
    console.log(
      JSON.stringify(
        { overview, window: result.window, totals: result.totals, ...rest },
        null,
        2,
      ),
    );
  } else {
    console.log(renderReport(result.sessions, ctx));
  }
}

if (isMain(import.meta.url, process.argv[1])) main();
