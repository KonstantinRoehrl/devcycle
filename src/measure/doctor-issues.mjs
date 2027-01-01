// Doctor's issue drafts, and the count of the issues earlier drafts became. It drafts and counts, and never posts.
import { execFileSync } from "node:child_process";
import platform from "../../workflows/lib/platform.js";
import { readdirSync, readFileSync } from "node:fs";
import { join, basename } from "node:path";
import { installedVersion, releaseDates } from "../../scripts/verification.mjs";
import {
  byName, costText, usd, deltaText, cohortSessionsText, withInferredNote, formatComplianceCandidate,
} from "./doctor-format.mjs";
import { gitOutput } from "../core/git.mjs";
import { compareVersions } from "../core/pure/versions.mjs";
import {
  RELEASE_CHANGELOG_PATH, recencyBand, inBand, MIN_COHORT, winTable, readVocab, vocabEntry,
  complianceCandidatesOf,
} from "./doctor-analysis.mjs";
import { COMPLIANCE_TYPES, NO_MODEL_ID } from "./doctor-corpus.mjs";

// `from-doctor` issues are filed against devcycle itself, wherever doctor happens to run. A
// bare `gh issue list` resolves to the host repo, so `doctor --json`'s `outer_loop` would count zero
// in every repo except this one — the failure this constant exists to prevent.
export const DEVCYCLE_UPSTREAM = "KonstantinRoehrl/devcycle";

// Drafted markers began being recorded in this release; reports written before it carry none,
// so the count is qualified rather than mixing "none drafted" with "not recorded".
const DRAFTED_SINCE = "0.13.0";

// The bound `gh issue list --limit` is given below. Named once so the query and the truncation
// check it feeds can never drift apart.
const OUTER_LOOP_QUERY_LIMIT = 200;

// The marker playbooks/profiling-sessions.md writes when the Actionability step drafts an
// issue. That playbook is the contract's one written source; this parses what it states, and a
// round-trip test (tests/unit/doctor-report.test.mjs) feeds this parser the literal extracted
// from that file so neither side can drift. `doctor` is the kind `--issue-body unpriced-model` writes
// (a table gap, neither a culprit nor a compliance cohort).
// The slug is colon-separated because the flow offers a draft for every culprit, not only
// vocabulary members: issueBody names an unclassified one by its bare `event:stage` key and a
// new one as `novel:<slug>`. Each segment is still a slug, so the group cannot reach the
// closing bracket or run into the title. Leading whitespace is tolerated because the playbook
// states the marker inside an indented block, and a marker copied from there carries its indent.
const DRAFTED_MARKER_RE =
  /^[ \t]*Drafted: \[(?:culprit|compliance|doctor):([a-z0-9][a-z0-9-]*(?::[a-z0-9][a-z0-9-]*)*)\] (.+)$/gm;

export function parseDraftedMarkers(text) {
  const out = [];
  for (const m of String(text).matchAll(DRAFTED_MARKER_RE))
    out.push({ slug: m[1], title: m[2].trim() });
  return out;
}

// The slug out of a filed issue's title, read with the marker parser above rather than a second
// pattern: an issue title is exactly what follows `Drafted: ` in the marker the playbook writes,
// so the two forms cannot drift into disagreeing about which slug shapes are legal. null for a
// title the filer wrote themselves, which is not this report's work and is not counted.
const titleSlug = (title) =>
  parseDraftedMarkers(`Drafted: ${String(title ?? "").trim()}`)[0]?.slug ?? null;

// gh's stdout, or a thrown error. Short timeout: a hanging gh must not hang a report, and the
// caller degrades to "unavailable" on any throw.
const defaultGhRunner = (args) => {
  const spec = platform.spawnSpec("gh", args);
  return execFileSync(spec.file, spec.args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"], ...spec.options, windowsHide: true });
};

export function outerLoop(reportsDir, ghRunner = defaultGhRunner) {
  // Drafted is local: it comes from this repo's own persisted reports, so it renders even when
  // gh is unavailable. Reports written before this phase carry no markers, which is why the
  // renderer qualifies the count rather than presenting it as "none drafted".
  // D-4: Drafted is an issue count, so the outer-loop line reads as one funnel with Filed rather
  // than mixing units. The key stays deduped — one culprit drafted, declined at a
  // gate and drafted again is one draft — but it keys on the draft, not on the culprit, so two
  // genuinely different issues for one culprit are two drafts.
  const draftedIssues = new Set();
  try {
    for (const f of readdirSync(reportsDir).filter((n) => n.endsWith(".md")))
      for (const m of parseDraftedMarkers(readFileSync(join(reportsDir, f), "utf8")))
        draftedIssues.add(`${m.slug} ${m.title}`);
  } catch (err) {
    if (err.code !== "ENOENT" && err.code !== "ENOTDIR") throw err;
  }
  const drafted = draftedIssues.size;

  const unavailable = {
    drafted, draftedSince: DRAFTED_SINCE,
    filed: "unavailable",
    truncated: false,
  };

  // No `--label` filter: applying a label to devcycle's upstream needs push access, and GitHub
  // drops the labels a user without it supplies when they open an issue — so a label-keyed query
  // returns nothing for every filer but the maintainer, and the section reads zero forever. The
  // title is the one part of the draft every filer can set, and issueBody fixes its form.
  let issues;
  try {
    issues = JSON.parse(ghRunner([
      "issue", "list", "--repo", DEVCYCLE_UPSTREAM, "--author", "@me",
      "--state", "all", "--limit", String(OUTER_LOOP_QUERY_LIMIT),
      "--json", "number,title,labels,createdAt,closedAt,state",
    ]));
    if (!Array.isArray(issues)) return unavailable;
  } catch {
    // Missing gh, an unauthenticated gh, a timeout, or output that is not JSON. All four mean
    // "not measured" — rendering 0 would read as "nothing has ever been filed".
    return unavailable;
  }

  // `gh issue list --limit N` truncates silently, so a prolific filer's funnel would render as a
  // confident under-count. A result exactly at the bound is indistinguishable from one that was
  // cut, so it is reported as a lower bound rather than as a number.
  const truncated = issues.length >= OUTER_LOOP_QUERY_LIMIT;

  // Every issue this author opened on the upstream comes back now that the query filters by no
  // label; the ones this report produced are the ones whose title carries the `[culprit:<slug>]`,
  // `[compliance:<type>]` or `[doctor:<slug>]` prefix its drafts write.
  const filed = issues.filter((i) => titleSlug(i.title) !== null);

  return {
    drafted, draftedSince: DRAFTED_SINCE,
    filed: filed.length,
    truncated,
  };
}

// ─── The issue draft ─────────────────────────────────────────────────────────────────────────
// What `--issue-body` prints, and only prints: doctor never posts. The draft carries enums and
// counts only — no path, no machine name, no session id, no transcript excerpt (QC8) — because
// it is written to be pasted into a public issue tracker by a reader who has not audited it.

// The extensions worth naming a repo's language by, and the name each maps to. Every value is a
// bare lowercase word: a name carrying a version or a separator would be a fact about this
// machine's toolchain rather than about the repo's shape.
const LANGUAGE_BY_EXT = {
  mjs: "javascript", js: "javascript", jsx: "javascript",
  ts: "typescript", tsx: "typescript",
  py: "python", rs: "rust", go: "go", rb: "ruby",
  java: "java", kt: "kotlin", swift: "swift",
  cs: "csharp", c: "c", cpp: "cpp",
};

const TEST_RUNNER_PACKAGES = ["vitest", "jest", "mocha", "ava"];

// A bare command name. A `scripts.test` that starts with anything else — an inline env
// assignment, a relative script path — names something about this checkout rather than a
// runner, so it is not carried into the draft.
const BARE_COMMAND = /^[a-z][a-z0-9-]*$/;

const unknownShape = () => ({ monorepo: false, language: "unknown", testRunner: "unknown" });

// What kind of repo doctor is running in, as three enums and nothing else, so an issue draft
// carries enough shape to place the report without carrying anything about the machine. Only
// tracked files are read, so an untracked scratch manifest never decides the answer. QC5: a
// directory that is not a checkout, or a machine with no git, degrades to the all-unknown shape
// rather than throwing — an undetectable shape is labelled, never guessed.
export function repoShape(cwd) {
  let tracked;
  try {
    tracked = gitOutput(["-C", cwd, "ls-files"], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 32 * 1024 * 1024 }).split("\n").filter(Boolean);
  } catch {
    return unknownShape();
  }
  const readTracked = (path) => {
    try { return readFileSync(join(cwd, path), "utf8"); } catch { return null; }
  };
  const manifestPaths = tracked.filter((f) => basename(f) === "package.json");
  let manifest = null;
  if (manifestPaths.includes("package.json")) {
    try { manifest = JSON.parse(readTracked("package.json") ?? ""); } catch { manifest = null; }
  }

  const cargoWorkspace = tracked
    .filter((f) => basename(f) === "Cargo.toml")
    .some((f) => /^\s*\[workspace\]/m.test(readTracked(f) ?? ""));
  const monorepo =
    tracked.includes("pnpm-workspace.yaml") ||
    cargoWorkspace ||
    manifest?.workspaces !== undefined ||
    manifestPaths.length > 1;

  const counts = new Map();
  for (const f of tracked) {
    const ext = f.includes(".") ? f.slice(f.lastIndexOf(".") + 1) : "";
    if (LANGUAGE_BY_EXT[ext]) counts.set(ext, (counts.get(ext) ?? 0) + 1);
  }
  // Ties break by extension name, so the same tree always reports the same language.
  const commonest = [...counts.entries()].sort((a, b) => b[1] - a[1] || byName(a[0], b[0]))[0];
  const language = commonest ? LANGUAGE_BY_EXT[commonest[0]] : "unknown";

  const scripted = String(manifest?.scripts?.test ?? "").trim().split(/\s+/)[0];
  const deps = { ...(manifest?.dependencies ?? {}), ...(manifest?.devDependencies ?? {}) };
  const testRunner =
    BARE_COMMAND.test(scripted) ? scripted
      : TEST_RUNNER_PACKAGES.find((p) => p in deps) ?? "unknown";

  return { monorepo, language, testRunner };
}

// The human half of the title. A vocabulary member is described by the vocabulary; a bare
// `event:stage` row is named by its own key, and a `novel:` slug by the label its author chose —
// none of the three is ever left blank, because every ranked culprit is offered a draft whether
// or not it has been promoted into the vocabulary.
function culpritTitle(slug, entry) {
  if (entry?.desc) return entry.desc;
  return slug.startsWith("novel:") ? slug.slice("novel:".length) : slug;
}

// The sessions that recorded this culprit — by the slug a session attributed to an impact key,
// or by the key itself for a row the corpus never named.
function sessionsNaming(slug, summaries) {
  return summaries.filter((s) =>
    Object.values(s.culpritsByKey ?? {}).some((l) => (l ?? []).includes(slug)) ||
    (s.impact ?? []).some((i) => i.key === slug));
}

// The version×profile row this culprit was mostly recorded under, taken from the table the
// report itself renders rather than recomputed — the issue and the report quote one row. Ties
// keep the table's own order, and a cohort with no settled row yields null rather than a
// fabricated one.
function cohortRowFor(sources, versionProfile) {
  const keyOf = (version, profile) => `${version} ${profile}`;
  const counts = new Map();
  for (const s of sources) {
    const k = keyOf(s.pluginVersion ?? "unknown", s.profile ?? "unknown");
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return (versionProfile ?? [])
    .filter((r) => counts.has(keyOf(r.version, r.profile)))
    .sort((a, b) => counts.get(keyOf(b.version, b.profile)) - counts.get(keyOf(a.version, a.profile)))[0]
    ?? null;
}

// This culprit's own events, folded by stage. Frequencies come from the summaries' already-scored
// impact rows, so the draft counts exactly what the report counted.
function eventCountsByStage(slug, sources) {
  const counts = new Map();
  for (const s of sources)
    for (const i of s.impact ?? []) {
      if (!(s.culpritsByKey?.[i.key] ?? []).includes(slug) && i.key !== slug) continue;
      const k = `${i.event} in ${i.stage}`;
      counts.set(k, (counts.get(k) ?? 0) + i.frequency);
    }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || byName(a[0], b[0]));
}

// Thrown by issueBody when a culprit was last observed entirely outside the recency band: a
// problem a newer release may already have addressed, so drafting an issue for it would file
// stale noise. main() prints the message and exits non-zero rather than emitting a body.
export class StaleCulpritError extends Error {}

// A ready-to-paste GitHub issue for one culprit: a title, two labels, and a body of enums and
// counts. Nothing here posts anything, and nothing here recomputes a figure — the cohort row and
// the culprit's cost are read from the tables the report rendered.
export function issueBody(slug, summaries, tables, shape) {
  const vocab = readVocab();
  const entry = vocabEntry(vocab, slug);
  const named = sessionsNaming(slug, summaries ?? []);
  const row = cohortRowFor(named, tables?.versionProfile);

  // Version-scope guard: judge the culprit's occurrence versions against the recency band, so a
  // draft is never filed for a problem a newer release has already moved past. Reuses recencyBand
  // and releaseDates (QC2). A culprit whose sessions carry no detectable version can't be judged
  // stale, so the guard only fires when there is at least one positioned occurrence.
  const installed = installedVersion();
  const band = recencyBand(installed, releaseDates(readFileSync(RELEASE_CHANGELOG_PATH, "utf8")));
  const occVersions = [...new Set(named.map((s) => s.pluginVersion).filter((v) => v && v !== "unknown"))]
    .sort(compareVersions);
  const minVersion = occVersions[0];
  const maxVersion = occVersions.at(-1);
  const anyInBand = occVersions.some((v) => inBand(v, band));
  if (occVersions.length && !anyInBand)
    throw new StaleCulpritError(
      `culprit '${slug}' not observed on installed ${installed} — last seen ${maxVersion}`);
  const partiallyStale = occVersions.length && !occVersions.every((v) => inBand(v, band));
  const scopeLines = [];
  if (occVersions.length) {
    scopeLines.push(`Version scope: versions=[${minVersion}..${maxVersion}]`);
    if (maxVersion !== installed)
      scopeLines.push(`- not observed on installed (${installed}) — last seen ${maxVersion}`);
  }
  const culprit = (tables?.culprits ?? []).find((r) => r.culprit === slug) ?? null;
  const events = eventCountsByStage(slug, named);
  const wins = winTable(summaries ?? [], vocab)
    .map((w) => `${w.win} ×${w.occurrences}`)
    .join(", ");

  // A partially-stale culprit — seen inside the band but also before it — leads with a banner so the
  // reader knows a newer release may have changed the picture; still seen on the installed version,
  // it says so rather than "last seen X, installed X".
  const staleBanner = !partiallyStale ? []
    : maxVersion === installed
      ? [`> ⚠ PARTLY STALE — first seen ${minVersion}, before the recency band; still seen on installed ${installed}, so older occurrences may describe behaviour a newer release changed`, ""]
      : [`> ⚠ STALE — last seen ${maxVersion}, installed ${installed}`, ""];
  const L = [
    ...staleBanner,
    `Culprit: ${slug} (${culprit?.kind ?? entry?.kind ?? "unclassified"})`,
    // Unknown, never dropped: a session whose version or profile could not be extracted renders
    // under the literal `unknown` the cohort table gives it.
    row
      ? `Plugin version: ${row.version} · Profile: ${row.profile}`
      : "Plugin version: unrecorded · Profile: unrecorded",
    ...scopeLines,
    `Repo shape: monorepo=${shape?.monorepo ?? "unknown"} · language=${shape?.language ?? "unknown"} ` +
      `· test-runner=${shape?.testRunner ?? "unknown"}`,
    "",
    "Events by stage:",
    ...(events.length
      ? events.map(([k, n]) => `- ${k} ×${n}`)
      : ["- none recorded for this culprit"]),
    "",
    // Each figure the report's Cost-by-version table qualifies for this row is qualified here too:
    // the Sessions count for low confidence, the median and the Δ for unpriced requests. A cohort
    // the report declines to stand behind is never quoted as a bare number in an issue filed from it.
    row ? "Cohort, as the report renders it:" : "Cohort: unavailable (no settled cohort row for this culprit)",
    ...(row
      ? [
          `- Sessions: ${cohortSessionsText(row, MIN_COHORT)}`,
          `- Cycles: ${row.cycles}`,
          `- Median $/cycle: ${withInferredNote(usd(row.medianCostPerCycle), row)}`,
          `- Priciest stage: ${row.priciestStage ?? "unrecorded"}`,
          `- Δ vs previous: ${deltaText(row.delta)}`,
        ]
      : []),
    `- Cost attributed to this culprit: ${costText(culprit)} over ` +
      `${culprit?.occurrences ?? 0} occurrence(s)`,
    "",
    `Wins recorded in the same corpus: ${wins || "none recorded"}`,
    "",
    "<!-- add anything you want to say here -->",
  ];

  return {
    repo: DEVCYCLE_UPSTREAM,
    title: `[culprit:${slug}] ${culpritTitle(slug, entry)}`,
    labels: [`culprit:${slug}`, "from-doctor"],
    body: L.join("\n"),
  };
}

// Thrown by complianceIssueBody when a slug names a real compliance type that has no cohort in this
// corpus — a distinct failure from an unknown slug, so main() can print the right message.
export class NoComplianceCandidateError extends Error {
  constructor(slug) { super(`no compliance candidate "${slug}" in this corpus`); }
}

export const COMPLIANCE_TITLES = {
  "inherited-model": "subagent dispatches inherit the caller's model instead of naming one",
  "missing-workload": "a committing cycle recorded no workload (collection gap)",
  "sensor-inactive": "a planning stage produced a plan but recorded no agent depth (sensor gap)",
  "mod-inactive": "a run recorded subagent depth but no hooks-module trace (collection gap)",
  "main-thread-browser": "the coordinator drove a browser on the main thread",
  "general-purpose-search": "a general-purpose agent used where a scoped search would do",
};
const complianceTitle = (slug) => COMPLIANCE_TITLES[slug] ?? slug;

// Module-load invariant: COMPLIANCE_TITLES must carry exactly the COMPLIANCE_TYPES slugs — no more,
// no fewer — so a fifth type can never be added to the constant without also getting a title (or vice
// versa). Throws at load on drift, making the "single source of truth" comment in doctor-corpus.mjs enforceable.
{
  const titleKeys = Object.keys(COMPLIANCE_TITLES).sort();
  const types = [...COMPLIANCE_TYPES].sort();
  if (titleKeys.length !== types.length || titleKeys.some((k, i) => k !== types[i]))
    throw new Error(
      `COMPLIANCE_TITLES keys [${titleKeys.join(", ")}] must equal COMPLIANCE_TYPES [${types.join(", ")}]`,
    );
}

// `doctor --issue-body unpriced-model`: a table gap, not a process misbehaviour, so it is a third
// draft route beside culprits and COMPLIANCE_TYPES rather than a member of either (COMPLIANCE_TITLES
// must keep equalling COMPLIANCE_TYPES).
export const UNPRICED_MODEL_SLUG = "unpriced-model";

export class NoUnpricedModelError extends Error {
  constructor() {
    super("no unpriced or provisionally priced model in this corpus");
  }
}

// One issue covering every model the corpus ran that src/core/pure/pricing.mjs has no exact row for:
// per model its id, request and session counts, version span, and whether it was excluded or
// priced provisionally (and as what). Ids and integers only — no dollar figure, path or session id.
export function unpricedModelIssueBody(summaries, shape) {
  const byModel = new Map();
  for (const s of summaries ?? []) {
    const version = s.pluginVersion && s.pluginVersion !== "unknown" ? s.pluginVersion : null;
    const add = (model, requests, basedOn) => {
      const entry = byModel.get(model) ?? { requests: 0, sessions: new Set(), versions: [], basedOn };
      entry.requests += requests;
      entry.sessions.add(s.id);
      if (version) entry.versions.push(version);
      byModel.set(model, entry);
    };
    for (const [model, n] of Object.entries(s.unpriced ?? {})) if (model !== NO_MODEL_ID) add(model, n, null);
    for (const [model, p] of Object.entries(s.provisional ?? {})) add(model, p.requests, p.basedOn);
  }
  if (!byModel.size) throw new NoUnpricedModelError();
  const models = [...byModel.keys()].sort(byName);
  const line = (model) => {
    const e = byModel.get(model);
    const versions = [...e.versions].sort(compareVersions);
    const span = versions.length ? ` versions=[${versions[0]}..${versions.at(-1)}]` : "";
    const sessions = e.sessions.size;
    const status = e.basedOn ? `priced provisionally as ${e.basedOn}` : "excluded from every dollar figure";
    return `- ${model}: ${e.requests} requests across ${sessions} session${sessions === 1 ? "" : "s"}${span} — ${status}`;
  };
  const body = [
    `Repo shape: monorepo=${shape?.monorepo ?? "unknown"} · language=${shape?.language ?? "unknown"} ` +
      `· test-runner=${shape?.testRunner ?? "unknown"}`,
    "",
    ...models.map(line),
    "",
    "Fix: add a row for each model to src/core/pure/pricing.mjs, with its list price from the pricing page its Sources comment names.",
    "",
    "<!-- add anything you want to say here -->",
  ];
  return {
    repo: DEVCYCLE_UPSTREAM,
    title: `[doctor:${UNPRICED_MODEL_SLUG}] ${models.join(", ")} not in src/core/pure/pricing.mjs`,
    labels: [UNPRICED_MODEL_SLUG, "from-doctor"],
    body: body.join("\n"),
  };
}

// A ready-to-paste GitHub issue for one COMPLIANCE candidate, the sibling of issueBody for the
// culprit table. It reuses complianceCandidatesOf's aggregation and formatComplianceCandidate's
// line, so the body carries exactly the counts/sessions/version-span (and, for inherited-model, the
// model-exposure line) the report already renders — enums and integers only, no per-dispatch figure
// and no prose the corpus did not already carry. Compliance candidates are not lifecycle-classified
// against the recency band, so no StaleCulpritError guard applies here.
export function complianceIssueBody(slug, summaries, shape) {
  const cohorts = complianceCandidatesOf(summaries ?? []).filter((c) => c.type === slug);
  if (!cohorts.length) throw new NoComplianceCandidateError(slug);
  const body = [
    `Repo shape: monorepo=${shape?.monorepo ?? "unknown"} · language=${shape?.language ?? "unknown"} ` +
      `· test-runner=${shape?.testRunner ?? "unknown"}`,
    "",
    ...cohorts.map((c) => `- ${formatComplianceCandidate(c)}`),
    "",
    "<!-- add anything you want to say here -->",
  ];
  return {
    repo: DEVCYCLE_UPSTREAM,
    title: `[compliance:${slug}] ${complianceTitle(slug)}`,
    labels: [`compliance:${slug}`, "from-doctor"],
    body: body.join("\n"),
  };
}

// Exactly what `--issue-body` prints. The repo line leads because it is the one field the filing
// step must act on rather than paste: a bare `gh issue create` resolves to the repo the run
// happened in, so a draft filed without it lands in the user's own tracker while
// `doctor --json`'s `outer_loop` queries DEVCYCLE_UPSTREAM and counts zero. Held here, not inlined in main(), so the
// printed form is pinned by a test rather than by nothing.
export function issueDraftLines(draft) {
  return [
    `repo: ${draft.repo}`,
    `title: ${draft.title}`,
    `labels: ${draft.labels.join(", ")} (suggested — the maintainer applies these at triage; an issue opened without push access cannot set them)`,
    "",
    draft.body,
  ];
}
