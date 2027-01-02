// Doctor's figures: everything computed over the session summaries doctor-corpus.mjs makes — cohorts, version and
// stage comparisons, culprits, wins, compliance groups and revert candidates. It renders nothing.
import { readFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { atomicWrite } from "../../scripts/atomic-write.mjs";
import { installedVersion, releaseDates } from "../../scripts/verification.mjs";
import { byName } from "./doctor-format.mjs";
import { PLUGIN_ROOT } from "../core/plugin-root.mjs";
import { compareVersions } from "../core/pure/versions.mjs";
import { median, medianOrNull } from "../core/pure/median.mjs";
import { readJsonOrNull } from "../core/json-file.mjs";
import { bump, BAND_LABELS } from "./doctor-corpus.mjs";

// The plugin's own release changelog, under a name distinct from CHANGELOG_PATH, which
// doctor-drift.mjs holds for docs/configuration/config-changelog.md. Resolved from PLUGIN_ROOT for
// the same reason that one is: --drift runs from the target repo, not from the plugin tree.
export const RELEASE_CHANGELOG_PATH = join(PLUGIN_ROOT, "CHANGELOG.md");

// Requests a model's absence from the price table kept out of (unpriced) or estimated apart from
// (provisional) a cost figure. A cohort or delta that includes any of these is not comparing like
// with like, which is what the `inferred` marking in the cohort tables says.
export function excludedRequestsOf(summary) {
  return (
    Object.values(summary?.unpriced ?? {}).reduce((n, c) => n + c, 0) +
    Object.values(summary?.provisional ?? {}).reduce((n, p) => n + (p.requests ?? 0), 0)
  );
}

export const excludedNote = (n) =>
  n > 0 ? `${n} request${n === 1 ? "" : "s"} on a model with no exact price excluded` : null;

// Buckets a run's changed-line count (insertions + deletions) into a size band by the published
// thresholds (GC6 — no invented weighted score). A null count is workload-unknown, never zero.
export function bandFor(changedLines) {
  if (changedLines == null) return null;
  if (changedLines < 20) return "XS";
  if (changedLines < 100) return "S";
  if (changedLines < 500) return "M";
  if (changedLines < 2000) return "L";
  return "XL";
}

// The installed version plus up to `span` semver-prior *released* versions, newest last — the
// recency window a like-for-like comparison ranges over. Sorts the released set with the shared
// compareVersions (QC2), then slices the window ending at the installed version. A dev checkout's
// version may not be in the released set, so it is appended rather than assumed present.
export function recencyBand(installed, releaseDatesMap, span = 2) {
  if (!installed) return [];
  const released = [...releaseDatesMap.keys()].sort(compareVersions);
  const idx = released.indexOf(installed);
  const end = idx === -1 ? released.length : idx + 1;   // installed may be unreleased (dev)
  const start = Math.max(0, end - (span + 1));
  const window = released.slice(start, end);
  return window.includes(installed) ? window : [...window, installed];
}

export const inBand = (version, band) => band.includes(version);

// A culprit's temporal standing against the recency band: where its occurrence versions sit
// relative to the window a like-for-like comparison ranges over (recencyBand). Any occurrence
// inside the band means the problem is still live ("active"). Entirely before the band, the split
// turns on the newest version it was seen at: the one release immediately below the band is
// "unresolved" (it was happening right up to the window and may simply not have recurred yet),
// anything older is "legacy" (a problem a newer release has very likely moved past).
//
// Only these three — active/legacy/unresolved — are emitted this cycle. "fixed" and "regressed"
// are deferred: distinguishing them needs shipped-fix data threaded in per culprit, and the
// promotion `culpritId` a "fixed" verdict would key off is not written to disk yet (see the
// versionProfileTable `shipped` note), so classifying them now would be inert. They stay members
// of the return type only because that later refinement — once promotion culpritId capture lands
// — will resolve them without changing this signature.
// @returns {"active"|"legacy"|"unresolved"} this cycle ("fixed"/"regressed" reserved, not emitted)
export function lifecycle(versionsSeen, band, releaseDatesMap) {
  const seen = (versionsSeen ?? []).filter((v) => v && v !== "unknown");
  if (!seen.length) return "legacy";
  if (seen.some((v) => inBand(v, band))) return "active";
  // Entirely pre-band: is the newest occurrence the single release immediately below the band?
  const released = [...(releaseDatesMap?.keys() ?? [])].sort(compareVersions);
  const preBand = band.length ? released[released.indexOf(band[0]) - 1] : undefined;
  const newestSeen = [...seen].sort(compareVersions).at(-1);
  return preBand && newestSeen === preBand ? "unresolved" : "legacy";
}

// A run's workload record: readRunRecords puts the run's last row on every one of its sessions, so
// any member that has one stands for the run. null when the run wrote none.
function runWorkload(members) {
  return members.map((m) => m.workload).find((w) => w) ?? null;
}

// Planned tasks across sessions, each run counted once however many of its sessions carry the
// workload line. A session with no runId cannot be matched to a run, so it counts on its own.
function plannedTasksAcrossRuns(sessions) {
  const byRun = new Map();
  let tasks = 0;
  for (const s of sessions) {
    if (!s.runId) tasks += s.workload?.plannedTaskCount ?? 0;
    else byRun.set(s.runId, [...(byRun.get(s.runId) ?? []), s]);
  }
  for (const members of byRun.values()) tasks += runWorkload(members)?.plannedTaskCount ?? 0;
  return tasks;
}

// One row per distinct run, joining the run's member sessions into a run-level record. Sessions
// with no runId stay observational and never enter a run (GC5). version/profile come from the
// first member that actually reported one (not "unknown"); the workload fields come from the
// joined workload record and are null when the run wrote none (GC3 — absent, not zero).
// The workload join is already resolved onto each summary by summarizeSession, so the run
// records themselves are never re-read here — this reads only from the summaries.
export function runAggregates(summaries) {
  const byRun = new Map();
  for (const s of summaries.filter((s) => s.runId)) {
    if (!byRun.has(s.runId)) byRun.set(s.runId, []);
    byRun.get(s.runId).push(s);
  }
  const firstKnown = (members, key) =>
    members.map((m) => m[key]).find((v) => v && v !== "unknown") ?? "unknown";
  const out = [];
  for (const [runId, members] of byRun) {
    const wl = runWorkload(members);
    // Planned tasks with nothing changed is a failed measurement, not a small run: such a size is
    // unknown, so the run gets no band and enters no matched cohort.
    const sizeUnknown = wl !== null && wl.plannedTaskCount > 0 && wl.filesChanged === 0;
    const changedLines = wl && !sizeUnknown ? wl.insertions + wl.deletions : null;
    const qualities = members.map((m) => m.quality).filter(Boolean);
    out.push({
      runId,
      version: firstKnown(members, "pluginVersion"),
      profile: firstKnown(members, "profile"),
      requestKind: wl?.requestKind ?? null,
      workloadBand: bandFor(changedLines),
      changedLines,
      // Raw observed workload counts, straight off the workload record; null (never 0) when the
      // run wrote none, so an absent record never reads as zero work (GC3).
      filesChanged: sizeUnknown ? null : wl?.filesChanged ?? null,
      sizeUnknown,
      waveCount: wl?.waveCount ?? null,
      costUSD: members.reduce((n, m) => n + (m.costUSD ?? 0), 0),
      excludedRequests: members.reduce((n, m) => n + excludedRequestsOf(m), 0),
      mainTurns: members.reduce((n, m) => n + (m.mainTurns ?? 0), 0),
      subagentTurns: members.reduce((n, m) => n + (m.subagentTurns ?? 0), 0),
      medianDepth: median(members.map((m) => m.medianDepth ?? 0)),
      tasks: wl?.plannedTaskCount ?? null,
      // No conformance-pass signal exists on a summary yet; derived from the quality signals when
      // any member carries one (pass = zero conformance failures), null when none do (QC1).
      conformancePass: qualities.length
        ? qualities.every((q) => (q.conformanceFailures ?? 0) === 0)
        : null,
      reviewRounds: qualities.reduce((n, q) => n + (q.reviewRounds ?? 0), 0),
      retries: qualities.reduce((n, q) => n + (q.retries ?? 0), 0),
      sessionIds: members.map((m) => m.id),
      drive: members.some((m) => m.drive === "auto") ? "auto" : "manual",
    });
  }
  return out;
}

// A run with any `drive` row — the driver writes one per driven session — is cohort "auto", every
// other run "manual". The two are reported side by side and never pooled, so a difference the drive
// mode makes is never read as a version's doing.
export function driveCohorts(summaries) {
  const runs = new Map();
  for (const s of summaries.filter((s) => s.runId))
    runs.set(s.runId, runs.get(s.runId) === "auto" || s.drive === "auto" ? "auto" : "manual");
  const rows = summaries.flatMap((s) => s.driveRuns ?? []).flatMap((r) => r.rows);
  const tally = (values) => values.reduce((m, v) => m.set(v, (m.get(v) ?? 0) + 1), new Map());
  const cohort = [...runs.values()];
  return {
    runs: { manual: cohort.filter((d) => d === "manual").length, auto: cohort.filter((d) => d === "auto").length },
    sessions: rows.length,
    exits: tally(rows.map((r) => r.exitReason)),
    stops: tally(rows.filter((r) => r.exitReason === "stopped").map((r) => r.stopReason ?? "unknown")),
    stalled: rows.filter((r) => r.exitReason === "stalled").length,
    longestStallRun: Math.max(0, ...rows.map((r) => r.stallCount ?? 0)),
  };
}

// A session whose plugin version cannot be read is bucketed as "unknown" and reported, never
// dropped. extractPluginVersion regexes the version out of transcript JSON, so dev-checkout
// sessions — the ones that built devcycle — yielded null and were invisible to devcycle's own
// trend analysis.
export function versionCohorts(summaries) {
  const cohorts = new Map();
  for (const s of summaries) {
    const key = s.pluginVersion ?? "unknown";
    if (!cohorts.has(key))
      cohorts.set(key, { sessions: 0, dollars: [], depths: [], byStage: new Map(), qualities: [], excluded: 0 });
    const c = cohorts.get(key);
    c.sessions++;
    c.excluded += excludedRequestsOf(s);
    let sessionTotal = 0;
    for (const [skill, d] of Object.entries(s.costByStage ?? {})) {
      if (!c.byStage.has(skill)) c.byStage.set(skill, []);
      c.byStage.get(skill).push(d);
      sessionTotal += d;
    }
    c.dollars.push(sessionTotal);
    if (typeof s.medianDepth === "number") c.depths.push(s.medianDepth);
    c.qualities.push(s.quality ?? null);
  }
  return cohorts;
}

// Rolls up several sessions' quality signals into one cohort-level figure — sums across every
// session that carries one, so a cohort with a mix of recorded and record-less sessions still
// reports on the recorded subset rather than going null on the first gap. Null only when the
// whole cohort has no run record, same "absent, not zero" rule as qualitySignals itself.
function aggregateQuality(qualities) {
  const present = qualities.filter(Boolean);
  if (!present.length) return null;
  const tasks = present.reduce((n, q) => n + q.tasks, 0);
  const reviewRounds = present.reduce((n, q) => n + q.reviewRounds, 0);
  const retries = present.reduce((n, q) => n + q.retries, 0);
  const blockingFindings = present.reduce((n, q) => n + q.blockingFindings, 0);
  const conformanceFailures = present.reduce((n, q) => n + q.conformanceFailures, 0);
  return {
    tasks,
    reviewRounds,
    retries,
    blockingFindings,
    conformanceFailures,
    roundsPerTask: tasks === 0 ? 0 : reviewRounds / tasks,
  };
}

// The per-version comparison table: one row per cohort, ordered oldest to newest with the
// undetectable-version bucket last so it never sits between two real versions.
export function cohortTable(summaries) {
  const settled = summaries.filter((s) => !s.inFlight);
  const cohorts = versionCohorts(settled);
  const known = [...cohorts.keys()].filter((v) => v !== "unknown").sort(compareVersions);
  const order = cohorts.has("unknown") ? [...known, "unknown"] : known;
  return order.map((version) => {
    const c = cohorts.get(version);
    return {
      version,
      sessions: c.sessions,
      total: c.dollars.reduce((a, b) => a + b, 0),
      medianPerSession: median(c.dollars),
      medianDepth: medianOrNull(c.depths),
      quality: aggregateQuality(c.qualities),
      excluded: c.excluded,
      inferred: [version === "unknown" ? "no version detectable" : null, excludedNote(c.excluded)]
        .filter(Boolean).join("; ") || null,
    };
  });
}

const DIRECTION_MIN_COHORT = 3; // below this the confidence column flags a version unreliable (#127)

// Normalized like every other cross-version figure (issue #127): hold profile|requestKind|
// workloadBand constant by scoring within one matched cohort, and never anchor an endpoint on a
// version the confidence column flags unreliable (n<3) — widen inward to the nearest reliable
// version, or report no reliable trend. Reuses matchKeyOf/median/pctDelta/compareVersions (QC2).
export function corpusDirectionOfTravel(runs) {
  const scored = (runs ?? []).filter((r) => r.requestKind != null && r.workloadBand != null);
  const byKey = new Map();
  const excludedBy = new Map();
  for (const r of scored) {
    const perVersion = byKey.get(matchKeyOf(r)) ?? new Map();
    const arr = perVersion.get(r.version) ?? [];
    arr.push(r.costUSD);
    perVersion.set(r.version, arr);
    byKey.set(matchKeyOf(r), perVersion);
    const exKey = `${matchKeyOf(r)}\n${r.version}`;
    excludedBy.set(exKey, (excludedBy.get(exKey) ?? 0) + (r.excludedRequests ?? 0));
  }
  let best = null;
  for (const [key, perVersion] of byKey) {
    const reliable = [...perVersion.entries()]
      .filter(([v, arr]) => v !== "unknown" && arr.length >= DIRECTION_MIN_COHORT)
      .map(([v]) => v)
      .sort(compareVersions);
    if (reliable.length < 2) continue;
    if (!best || reliable.length > best.reliable.length) best = { key, perVersion, reliable };
  }
  if (!best)
    return { direction: "insufficient-data", deltaPct: null,
      reason: "no matched cohort spans two versions with n>=3" };
  const first = median(best.perVersion.get(best.reliable[0]));
  const last = median(best.perVersion.get(best.reliable[best.reliable.length - 1]));
  const deltaPct = pctDelta(first, last);
  if (deltaPct == null)
    return { direction: "insufficient-data", deltaPct: null,
      reason: "the oldest reliable cohort has a zero median" };
  const from = best.reliable[0], to = best.reliable[best.reliable.length - 1];
  const excluded = (excludedBy.get(`${best.key}\n${from}`) ?? 0) + (excludedBy.get(`${best.key}\n${to}`) ?? 0);
  return { direction: deltaPct > 1 ? "up" : deltaPct < -1 ? "down" : "flat", deltaPct,
    matchKey: best.key, from, to, ...(excluded > 0 ? { inferred: excludedNote(excluded) } : {}) };
}

// A cohort of one is a sample, not a trend. Marked at every render site rather than left for
// the reader to infer from sessions_sampled.
const isLowConfidence = (c) => c.sessions_sampled === 1;

// Version-over-version cost moves — same skill, adjacent version cohorts. "unknown" (no detectable
// plugin version) has no position in a version ordering, so it is excluded here — but versionCohorts()
// still buckets it, and the cohort table still renders it, rather than dropping those sessions.
function versionChanges(settled) {
  const cohortMap = versionCohorts(settled);
  const versions = [...cohortMap.keys()].filter((v) => v !== "unknown").sort(compareVersions);
  const changes = [];
  for (let i = 1; i < versions.length; i++) {
    const [from, to] = [versions[i - 1], versions[i]];
    const excluded = excludedNote(cohortMap.get(from).excluded + cohortMap.get(to).excluded);
    const toSkills = cohortMap.get(to).byStage;
    for (const [skill, fromDollars] of cohortMap.get(from).byStage) {
      if (!toSkills.has(skill)) continue;
      const fromMedian = median(fromDollars);
      const toDollars = toSkills.get(skill);
      const toMedian = median(toDollars);
      if (fromMedian <= 0) continue;
      const delta_pct = ((toMedian - fromMedian) / fromMedian) * 100;
      if (Math.abs(delta_pct) <= 20) continue;
      changes.push({
        skill, version_from: from, version_to: to, delta_pct, from_dollars: fromMedian, dollars: toMedian,
        delta_dollars: toMedian - fromMedian, sessions_from: fromDollars.length, sessions_sampled: toDollars.length, excluded,
      });
    }
  }
  return changes.sort((a, b) => Math.abs(b.delta_dollars) - Math.abs(a.delta_dollars));
}

// A pair with requests left out of either version's cost is neither a rise nor a drop.
export function withheldVersionChanges(summaries) {
  return versionChanges(summaries.filter((s) => !s.inFlight))
    .filter((c) => c.excluded)
    .map(({ excluded, ...c }) => ({ ...c, reason: excluded }));
}

export function emitCandidates(summaries) {
  const candidates = [];

  // A session still being written has only part of its cost recorded, so it is excluded from
  // every median-based comparison below: the same live session measured 15 minutes apart moved
  // one cohort's regression from 6663.6% to 7317.9%. It stays in the corpus and is still counted
  // and reported per session — only the medians ignore it.
  const settled = summaries.filter((s) => !s.inFlight);

  // Unpriced-model usage — already computed per summary.
  for (const s of summaries) {
    for (const [model, count] of Object.entries(s.unpriced ?? {})) {
      candidates.push({
        type: "unpriced-model",
        skill: null,
        version_from: null,
        version_to: null,
        delta_pct: null,
        dollars: null,
        sessions_sampled: 1,
        model,
        count,
      });
    }
    for (const [model, p] of Object.entries(s.provisional ?? {})) {
      candidates.push({
        type: "unpriced-model",
        skill: null,
        version_from: null,
        version_to: null,
        delta_pct: null,
        dollars: null,
        sessions_sampled: 1,
        model,
        count: p.requests,
        basedOn: p.basedOn,
      });
    }
  }

  // Ranked by absolute dollar impact, not percentage: a +18013.6% move off a $0.18 median is
  // a $33 move and must not outrank a larger absolute one.
  candidates.push(...versionChanges(settled)
    .filter((c) => !c.excluded)
    .map(({ excluded, ...c }) => ({
      type: c.delta_pct > 0 ? "version-regression" : "version-improvement",
      ...c,
      versions: [c.version_from, c.version_to],
    })));

  // Depth-vs-startup-floor outliers. startupFloor is agent-type-keyed ({main: [...],
  // subagent: [...]}), not a scalar, so it is reduced to the median across every agent
  // type's samples before the comparison.
  for (const s of summaries) {
    const floor = median(Object.values(s.startupFloor ?? {}).flat());
    if (floor > 0 && s.medianDepth && s.medianDepth > floor * 3) {
      candidates.push({
        type: "depth-outlier",
        skill: null,
        version_from: null,
        version_to: null,
        versions: [s.pluginVersion, s.pluginVersion],
        delta_pct: null,
        dollars: s.costUSD ?? null,
        sessions_sampled: 1,
      });
    }
  }

  // The global-median cost-outlier is retired (issue #114): a run dear against a skill's global
  // median conflated user-driven session size with per-unit cost. Its role is now the matched-cohort
  // residual, emitted by excessCost and rendered as the `EXCESS-COST:` lines in `## Cost anomalies`.
  // The depth-outlier above is a distinct per-session depth signal excessCost does not replace, and
  // stays.

  for (const c of candidates) c.low_confidence = isLowConfidence(c);
  return candidates;
}

export function resetReport(summaries) {
  // One ending per session, its latest, however many stages or runs it recorded one in.
  const endings = new Map();
  const walked = new Set();
  const latest = new Set();
  for (const run of summaries.flatMap((s) => s.resetRuns ?? [])) {
    for (const row of run.endings) {
      const prior = endings.get(row.sessionHash);
      if (!prior || String(row.ts ?? "") >= String(prior.ts ?? "")) endings.set(row.sessionHash, row);
    }
    for (const hash of run.walked) walked.add(hash);
    latest.add(run.latest);
  }
  const counts = {};
  for (const { rule } of endings.values()) bump(counts, rule, 1);
  const rules = Object.entries(counts).map(([rule, count]) => ({ rule, count }))
    .sort((a, b) => b.count - a.count || a.rule.localeCompare(b.rule));
  // A run's latest session may still be running, so only one another session followed is known to be gone.
  const withoutRow = [...walked].filter((hash) => !endings.has(hash) && !latest.has(hash)).length;
  return { rules, withoutRow };
}

// Every session's own emitComplianceCandidates() output, gathered corpus-wide and aggregated per
// compliance type (per (type, requestKind) for missing-workload) so a habit spread over N sessions
// renders as ONE candidate carrying sessions_sampled=N and its occurrence field summed — the real
// cohort count version-regression already carries (#128), not the per-session sessions_sampled=1 the
// emitter seeds. A missing-workload cohort's N counts runs, not sessions. versions merges to the
// known [min..max]; onDevicePath collapses to the sorted distinct recorded paths, "unrecorded" when
// every source session was null.
export function complianceCandidatesOf(summaries) {
  // Group each session's per-type candidate into one corpus-wide cohort. type alone keys the first
  // three; missing-workload also keys on requestKind so a systemic feature-cycle gap stays distinct
  // from a one-off refactor. requestKind is a fixed triage enum with no spaces, so a space joins the
  // composite key unambiguously.
  const groups = new Map(); // key -> { type, members, sessions:Set, versions:[] }
  for (const s of summaries) {
    const v = s.pluginVersion && s.pluginVersion !== "unknown" ? s.pluginVersion : null;
    for (const c of s.complianceCandidates ?? []) {
      const key = c.type === "missing-workload" ? `${c.type} ${c.requestKind}` : c.type;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { type: c.type, members: [], sessions: new Set(), versions: [] }));
      g.members.push(c);
      // Only a missing-workload candidate names its run: one session can carry two runs' candidates.
      g.sessions.add(c.runId ?? s.id);
      if (v) g.versions.push(v);
    }
  }
  const out = [];
  for (const g of groups.values()) {
    const sessions_sampled = g.sessions.size;
    const sum = (field) => g.members.reduce((n, c) => n + (c[field] ?? 0), 0);
    const cand = { type: g.type, sessions_sampled, low_confidence: sessions_sampled === 1 };
    // Version scope merged across contributing sessions (spec C5): known min..max, ignoring unknown;
    // a cohort whose sessions all lacked a version carries no range rather than a fabricated one.
    if (g.versions.length) {
      const sorted = [...g.versions].sort(compareVersions);
      cand.versions = [sorted[0], sorted[sorted.length - 1]];
    }
    if (g.type === "main-thread-browser") {
      // Sessions may disagree on the path; collapse to the sorted distinct set (display field only),
      // "unrecorded" when every source session was null.
      const paths = [...new Set(g.members.map((c) => c.onDevicePath).filter(Boolean))].sort();
      out.push({ ...cand, calls: sum("calls"),
        onDevicePath: paths.length ? paths.join(",") : "unrecorded", note: g.members[0].note });
    } else if (g.type === "inherited-model") {
      const hasObserved = g.members.some((c) => c.observedTotal !== undefined);
      const hasSelfReported = g.members.some((c) => c.total !== undefined);
      // An observed-only cohort that inherited nothing and saw no self-report disagree has nothing to flag.
      if (!hasSelfReported && sum("observedInherited") === 0 && sum("selfReportDisagrees") === 0) continue;
      out.push({ ...cand,
        ...(hasSelfReported ? { inherited: sum("inherited"), total: sum("total") } : {}),
        ...(hasObserved ? { observedInherited: sum("observedInherited"), observedTotal: sum("observedTotal"),
          selfReportDisagrees: sum("selfReportDisagrees") } : {}) });
    } else if (g.type === "general-purpose-search") {
      out.push({ ...cand, count: sum("count"), total: sum("total") });
    } else if (g.type === "missing-workload") {
      out.push({ ...cand, commits: sum("commits"), requestKind: g.members[0].requestKind });
    } else if (g.type === "sensor-inactive") {
      out.push({ ...cand, stage: "planning", plannedTasks: sum("plannedTasks") });
    } else if (g.type === "mod-inactive") {
      out.push({ ...cand, depthRows: sum("depthRows") });
    }
  }
  const inh = out.find((c) => c.type === "inherited-model");
  if (inh) {
    const byModel = {};
    const field = inh.observedTotal !== undefined ? "observedByModel" : "inheritedByModel";
    for (const s of summaries)
      for (const c of s.complianceCandidates ?? [])
        if (c.type === "inherited-model")
          for (const [m, n] of Object.entries(c[field] ?? {}))
            byModel[m] = (byModel[m] ?? 0) + n;
    inh.inheritedByModel = byModel;
    const spend = {};
    for (const s of summaries)
      for (const [m, d] of Object.entries(s.costByModel ?? {}))
        if (m in byModel) spend[m] = (spend[m] ?? 0) + d;
    inh.inheritedModelSpend = spend;
  }
  return out;
}

// Combines every session's cacheBand into one corpus-wide figure. Dollar edges (point/low/high)
// are additive across sessions. "collapsed" is the logical AND of every session's own collapsed
// flag — exactly equivalent to "the corpus's total fallback-priced tokens are zero", since that
// total is a sum of non-negative per-session fallback-token counts and such a sum is zero only
// when every term is. fallbackShare has no exact aggregate (per-session token counts are not
// carried on the summary, only the ratio), so it is weighted by each band's own dollar spread —
// collapsed sessions (spread 0) drop out of the weighting entirely, matching a fully-collapsed
// corpus reporting share 0.
function aggregateCacheBand(summaries) {
  const bands = summaries.map((s) => s.cacheBand).filter(Boolean);
  if (!bands.length) return { point: 0, low: 0, high: 0, fallbackShare: 0, collapsed: true };
  const point = bands.reduce((sum, b) => sum + b.point, 0);
  const low = bands.reduce((sum, b) => sum + b.low, 0);
  const high = bands.reduce((sum, b) => sum + b.high, 0);
  const collapsed = bands.every((b) => b.collapsed);
  const spread = bands.reduce((sum, b) => sum + (b.high - b.low), 0);
  const fallbackShare =
    spread === 0 ? 0 : bands.reduce((sum, b) => sum + b.fallbackShare * (b.high - b.low), 0) / spread;
  return { point, low, high, fallbackShare, collapsed };
}

// Every session's usage-block gaps as one: how many entries, which fields, and which Claude Code
// versions wrote them.
export function usageFieldGapsTotal(summaries) {
  const total = { entries: 0, missing: {}, unknown: {}, entryTypes: {}, versions: [] };
  const versions = new Set();
  for (const { usageGaps } of summaries) {
    if (!usageGaps) continue;
    total.entries += usageGaps.entries;
    for (const key of ["missing", "unknown", "entryTypes"]) mergeCounts(total[key], usageGaps[key]);
    for (const version of usageGaps.versions) versions.add(version);
  }
  total.versions = [...versions].sort(compareVersions);
  return total;
}

// A session's second total, `none` for a summary that was never compared.
export const secondTotalOf = (s) => s.secondTotal ?? { state: "none", doctorUSD: s.costUSD };

// Every session's second total as one: how many are in each state, the sums over the compared ones, and
// what the unreadable ones lack.
export function secondTotals(summaries) {
  const total = { sessions: summaries.length, compared: 0, none: 0, unreadable: 0, cut: 0, outdated: 0, incomplete: 0,
    claudeUSD: 0, doctorUSD: 0, notExplainedUSD: 0, badFields: {}, versions: [] };
  const versions = new Set();
  for (const t of summaries.map(secondTotalOf)) {
    total[t.state] += 1;
    for (const field of t.badFields ?? []) bump(total.badFields, field, 1);
    for (const version of t.versions ?? []) versions.add(version);
    if (t.state !== "compared") continue;
    if (t.incomplete) total.incomplete += 1;
    for (const key of ["claudeUSD", "doctorUSD", "notExplainedUSD"]) total[key] += t[key];
  }
  total.versions = [...versions].sort(compareVersions);
  return total;
}

export function aggregate(summaries) {
  const agg = {
    costUSD: 0,
    costByModel: {},
    costByStage: {},
    costByAgentType: {},
    costByLens: {},
    bandCounts: Object.fromEntries(BAND_LABELS.map((l) => [l, 0])),
    startupFloor: {},
    carryWeighted: {},
    dispatches: { total: 0, withoutModel: 0 },
    unpriced: {},
    provisional: {},
  };
  for (const s of summaries) {
    agg.costUSD += s.costUSD;
    for (const key of ["costByModel", "costByStage", "costByAgentType", "costByLens", "carryWeighted", "unpriced"])
      for (const [k, v] of Object.entries(s[key] ?? {})) bump(agg[key], k, v);
    for (const [k, v] of Object.entries(s.bandCounts ?? {})) bump(agg.bandCounts, k, v);
    for (const [k, v] of Object.entries(s.startupFloor ?? {})) (agg.startupFloor[k] ??= []).push(...v);
    for (const [model, p] of Object.entries(s.provisional ?? {})) {
      const into = (agg.provisional[model] ??= { requests: 0, dollars: 0, basedOn: p.basedOn });
      into.requests += p.requests;
      into.dollars += p.dollars;
    }
    agg.dispatches.total += s.dispatches?.total ?? 0;
    agg.dispatches.withoutModel += s.dispatches?.withoutModel ?? 0;
  }
  agg.cacheBand = aggregateCacheBand(summaries);
  return agg;
}

export function mergeCounts(target, source) {
  for (const [k, v] of Object.entries(source)) target[k] = (target[k] ?? 0) + v;
}

// The releases the matched-cohort comparison ranges over.
export const releaseBand = () => recencyBand(installedVersion(), releaseDates(readFileSync(RELEASE_CHANGELOG_PATH, "utf8")));

// Re-dispatches by cause, summed over the corpus.
export function redispatchTotals(summaries) {
  const causes = { "fix-pass": 0, redo: 0, unknown: 0 };
  for (const s of summaries) for (const k of Object.keys(causes)) causes[k] += s.redispatchCauses?.[k] ?? 0;
  return causes;
}

// Sessions are grouped into cycles by the run they belong to: one run record spans every
// session of one cycle, including sessions resumed after a /clear, so a per-session median
// would count one long cycle as several cheap ones. A session that joined no run record is its
// own cycle rather than being pooled with every other record-less session, which would fuse
// unrelated work into one giant cycle and understate the median.
export function cycleGroups(summaries) {
  const groups = new Map();
  for (const s of summaries) {
    const key = s.runId ?? `session:${s.id}`;
    if (!groups.has(key)) groups.set(key, { runId: s.runId ?? null, sessions: [], cost: 0 });
    const g = groups.get(key);
    g.sessions.push(s.id);
    g.cost += s.costUSD ?? 0;
  }
  return [...groups.values()];
}

// ─── The report's cost, culprit and win tables ───────────────────────────────────────────────
// Pure functions over summaries — no file read, no clock — so a table is testable from a
// hand-built summary and two callers (the markdown report and --json) render the same rows.

// Which impact keys are wins rather than culprits. An event carrying a `culprit` slug is
// classified by that vocabulary entry's `kind`; the derived signals and the gate events carry
// no slug, so the two that are wins are named here rather than re-decided at each render site.
export const WIN_EVENTS = new Set(["gate-pass-clean", "first-round-accept"]);

// A cohort of fewer than three sessions is a sample, not a measurement — spec §6 "Low
// confidence". Named once because it gates both the row's own flag and every comparison.
export const MIN_COHORT = 3;

// Within ±5% is flat, not a movement — spec §6 "Trend (cost by stage, across versions)".
export const FLAT_BAND_PCT = 5;

// How many versions the cost-by-stage table renders: enough to see a direction of travel,
// few enough that the row still fits on a screen.
const TREND_VERSIONS = 6;

// cohortTable's ordering idiom, named once so every table below orders buckets identically:
// the known ones in order, the "unknown" bucket last so it never sits between two real ones.
function orderedBuckets(keys, compare = compareVersions) {
  const all = [...new Set(keys)];
  const known = all.filter((k) => k !== "unknown").sort(compare);
  return all.includes("unknown") ? [...known, "unknown"] : known;
}

// Version×profile rows in report order: the same idiom applied to both axes of the grid.
function orderVersionProfileRows(rows) {
  return orderedBuckets(rows.map((r) => r.version)).flatMap((version) => {
    const inVersion = rows.filter((r) => r.version === version);
    return orderedBuckets(inVersion.map((r) => r.profile), byName)
      .map((profile) => inVersion.find((r) => r.profile === profile));
  });
}

// One cost against an earlier one, in the ±5% band spec §6 pins. A zero baseline cannot be
// divided by, so it reports the direction it moved rather than an infinite percentage.
function costTrend(now, before) {
  if (before === 0) return now > 0 ? "up" : "flat";
  const pct = ((now - before) / before) * 100;
  return Math.abs(pct) <= FLAT_BAND_PCT ? "flat" : pct < 0 ? "down" : "up";
}

// The trend across a series, read off its oldest and newest *present* values: a version that
// carries no cost for a stage says nothing about that stage, and counting the gap as a zero
// would read as a stage that briefly became free.
function trendAcross(values) {
  const present = values.filter((v) => typeof v === "number");
  return present.length < 2 ? "insufficient data" : costTrend(present[present.length - 1], present[0]);
}

// Trend gating for the stage-by-version table: a per-version median from fewer than three
// sessions is a sample, not a cohort, so it can anchor no trend. The reason carries both end
// counts so a reader can tell "one thin release" from "no data at all".
export const MIN_TREND_N = 3;
function gatedTrend(cells) {
  const present = cells.filter((c) => c && c.n >= MIN_TREND_N);
  if (present.length >= 2) return costTrend(present.at(-1).median, present[0].median);
  const sampled = cells.filter(Boolean);
  const a = sampled[0]?.n ?? 0, b = sampled.at(-1)?.n ?? 0;
  return `insufficient data (n=${a}→${b})`;
}

// Spec §6 "Δ vs. previous (same profile)" and "Low confidence", implemented once so the version
// table and the culprit table cannot drift into two different comparison rules. `rows` is in
// report order; the nearest older same-profile row is the one to compare against, and a cohort
// too small to measure is used on neither side.
function deltaAgainstPrevious(rows, index, valueOf) {
  const row = rows[index];
  // The "unknown" bucket has no place in version order, so it is neither older nor newer than
  // anything: not compared, rather than compared against whichever row happens to precede it.
  if (row.version === "unknown") return { state: "not-compared", pct: null };
  const previous = rows.slice(0, index).reverse()
    .find((r) => r.version !== "unknown" && r.profile === row.profile);
  if (!previous) return { state: "first-seen", pct: null };
  // A side with requests on an unpriced model is not the whole of its cost, so no move against it
  // is a measurement. Checked before the sample-size rule: unpriced is the more useful reason.
  if (row.excluded > 0 || previous.excluded > 0) return { state: "not-compared", pct: null, reason: "unpriced" };
  if (row.lowConfidence || previous.lowConfidence) return { state: "not-compared", pct: null };
  const before = valueOf(previous), now = valueOf(row);
  // A division that cannot be taken is not a 0% change, and an unmeasurable side is not a zero.
  if (before === 0 || before === null || now === null) return { state: "not-compared", pct: null };
  return { state: "compared", pct: ((now - before) / before) * 100 };
}

// Priciest first, with the rows nobody could price last: an unmeasurable impact is not a cheap
// one, so it never sorts among the small numbers as if it had been measured at zero.
const byImpactDesc = (a, b) =>
  a.pricedImpact === null ? (b.pricedImpact === null ? 0 : 1) : b.pricedImpact === null ? -1 : b.pricedImpact - a.pricedImpact;

// What a cycle cost under each version and profile, and whether that is better or worse than the
// last version run the same way.
// The benchmarking unit is the run, not the session (issue #114): a run's matchKey pins the three
// things that make two runs comparable — the profile it ran under, the kind of request, and the
// workload size band. Only runs carrying both a requestKind and a band are matchable (GC5/GC6): a
// run with no workload record is observational and never enters a cohort. Cohorts of one are kept
// (so excessCost can report them as "no expectation") rather than dropped.
const matchKeyOf = (r) => `${r.profile}|${r.requestKind}|${r.workloadBand}`;

export function matchedCohorts(runs) {
  const map = new Map();
  for (const r of runs ?? []) {
    if (r.requestKind == null || r.workloadBand == null) continue;
    const key = matchKeyOf(r);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(r);
  }
  return map;
}

// A run's cost measured against what its matched cohort actually cost, so a version is judged on
// its per-unit efficiency rather than on how long or how many its sessions happened to be. The
// expected figure is the cohort's median cost; the excess is the residual above it. A cohort of
// one has no peer to set an expectation, so it is reported as "no expectation" (expected/excess
// null, QC1) rather than as an outlier. Confidence rises with the cohort's size.
export function excessCost(runs) {
  const cohorts = matchedCohorts(runs);
  const out = [];
  for (const r of runs ?? []) {
    if (r.requestKind == null || r.workloadBand == null) continue; // observational only (GC5/GC6)
    const matchKey = matchKeyOf(r);
    const cohortN = cohorts.get(matchKey)?.length ?? 0;
    const expected = cohortN >= 2 ? median(cohorts.get(matchKey).map((c) => c.costUSD)) : null;
    const excess = expected == null ? null : r.costUSD - expected;
    out.push({
      runId: r.runId, version: r.version, profile: r.profile, matchKey,
      actual: r.costUSD, expected, excess, cohortN,
      confidence: cohortN >= 5 ? "high" : cohortN >= 2 ? "low" : "insufficient",
    });
  }
  return out;
}

// A percentage move that reports its direction instead of dividing by a zero or absent baseline.
const pctDelta = (from, to) =>
  from == null || to == null || from === 0 ? null : ((to - from) / from) * 100;

// The runs a matched-cohort step can be built from: inside the recency band, with a request
// kind and a workload band to match on. Exported so the empty-state line and the step builder
// count the same population.
export function matchableRuns(runs, band) {
  return (runs ?? []).filter(
    (r) => inBand(r.version, band) && r.requestKind != null && r.workloadBand != null);
}

// Adjacent version steps inside the recency band, workload-adjusted: for each adjacent version
// pair in `band` and each matchKey both versions carry with >=2 runs, how the like-for-like cost
// (and its main/sub turn counts, depth, and conformance) moved. A delta is emitted only where both
// sides have >=2 runs — never fabricated across a single run (QC1). The turn and depth deltas are
// per-run medians (run-level cost is not split by agent type, so a $/turn split is not derivable
// here); the cost delta is the like-for-like median cost move.
export function workloadAdjustedSteps(runs, band) {
  const matchable = matchableRuns(runs, band);
  const byVersionKey = (version) => {
    const m = new Map();
    for (const r of matchable.filter((r) => r.version === version)) {
      const k = matchKeyOf(r);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(r);
    }
    return m;
  };
  const rows = [];
  for (let i = 0; i + 1 < band.length; i++) {
    const from = band[i], to = band[i + 1];
    const fromKeys = byVersionKey(from), toKeys = byVersionKey(to);
    for (const [matchKey, fRuns] of fromKeys) {
      const tRuns = toKeys.get(matchKey);
      if (!tRuns || fRuns.length < 2 || tRuns.length < 2) continue; // never fabricate a delta
      const medOf = (list, key) => median(list.map((r) => r[key] ?? 0));
      const conformanceRate = (list) => {
        const signalled = list.filter((r) => r.conformancePass != null);
        return signalled.length ? signalled.filter((r) => r.conformancePass).length / signalled.length : null;
      };
      const fromConf = conformanceRate(fRuns), toConf = conformanceRate(tRuns);
      const n = Math.min(fRuns.length, tRuns.length);
      rows.push({
        from, to, matchKey,
        costDeltaPct: pctDelta(medOf(fRuns, "costUSD"), medOf(tRuns, "costUSD")),
        mainTurnDeltaPct: pctDelta(medOf(fRuns, "mainTurns"), medOf(tRuns, "mainTurns")),
        subTurnDeltaPct: pctDelta(medOf(fRuns, "subagentTurns"), medOf(tRuns, "subagentTurns")),
        depthDeltaPct: pctDelta(medOf(fRuns, "medianDepth"), medOf(tRuns, "medianDepth")),
        conformanceDelta: fromConf == null || toConf == null ? null : toConf - fromConf,
        unpriced: [...fRuns, ...tRuns].some((r) => r.excludedRequests > 0),
        n,
        confidence: n >= 5 ? "high" : "low",
      });
    }
  }
  return rows;
}

export function versionProfileTable(summaries, promotions = []) {
  const groups = new Map();
  for (const s of summaries.filter((x) => !x.inFlight)) {
    const version = s.pluginVersion ?? "unknown";
    const profile = s.profile ?? "unknown";
    const key = `${version} ${profile}`;
    if (!groups.has(key)) groups.set(key, { version, profile, members: [] });
    groups.get(key).members.push(s);
  }
  const rows = orderVersionProfileRows([...groups.values()]).map((g) => {
    const cycles = cycleGroups(g.members);
    const stageTotals = new Map();
    for (const s of g.members)
      for (const [stage, dollars] of Object.entries(s.costByStage ?? {}))
        stageTotals.set(stage, (stageTotals.get(stage) ?? 0) + dollars);
    const priciest = [...stageTotals.entries()].sort((a, b) => b[1] - a[1] || byName(a[0], b[0]))[0];
    const depths = g.members.map((s) => s.medianDepth).filter((d) => typeof d === "number");
    const excluded = g.members.reduce((n, s) => n + excludedRequestsOf(s), 0);
    // Decomposed $/turn (issue #114): a blended $/turn hides whether the money went to the main
    // thread or its subagents, and conflates the two turn populations. main dollars are the
    // agent-type-keyed "main" cost; everything else the session cost is sub-thread. Each rate is
    // null, never 0, when its denominator is 0 (QC1).
    const mainDollars = g.members.reduce((n, s) => n + (s.costByAgentType?.main ?? 0), 0);
    const totalDollars = g.members.reduce((n, s) => n + (s.costUSD ?? 0), 0);
    const subDollars = totalDollars - mainDollars;
    const mainTurns = g.members.reduce((n, s) => n + (s.mainTurns ?? 0), 0);
    const subagentTurns = g.members.reduce((n, s) => n + (s.subagentTurns ?? 0), 0);
    // Turns/task must draw numerator and denominator from the same population, or turns from
    // workload-less sessions inflate the rate (issue #114). Scope both the summed turns and the
    // planned-task count to sessions that wrote a workload record themselves — the ones that did
    // the tasks — so the figure reflects only those. A session in two runs may have written its row
    // in the one it is not counted under, so it also needs a joined record. null (never 0) when no
    // such session (QC1).
    // Exec main turns/task, the coordinator turns the per-task folds remove, shares both.
    const taskBearing = g.members.filter((s) => s.wroteWorkload && s.workload);
    // Planned tasks are counted once per run: a run split over several sessions repeats its
    // workload line on each of them, and summing those would divide the figure by the session count.
    const tasks = plannedTasksAcrossRuns(taskBearing);
    const taskTurns = taskBearing.reduce((n, s) => n + (s.mainTurns ?? 0) + (s.subagentTurns ?? 0), 0);
    const execMainTurns = taskBearing.reduce((n, s) => n + (s.turnsByStage?.execution?.main ?? 0), 0);
    return {
      version: g.version,
      profile: g.profile,
      sessions: g.members.length,
      cycles: cycles.length,
      medianCostPerCycle: median(cycles.map((c) => c.cost)),
      dollarsPerMainTurn: mainTurns ? mainDollars / mainTurns : null,
      dollarsPerSubTurn: subagentTurns ? subDollars / subagentTurns : null,
      turnsPerTask: tasks ? taskTurns / tasks : null,
      execMainTurnsPerTask: tasks ? execMainTurns / tasks : null,
      delta: { state: "first-seen", pct: null },
      priciestStage: priciest ? priciest[0] : null,
      medianDepth: medianOrNull(depths),
      quality: aggregateQuality(g.members.map((s) => s.quality ?? null)),
      lowConfidence: g.members.length < MIN_COHORT,
      excluded,
      inferred: excludedNote(excluded),
      // A promotion that named no culprit contributes nothing rather than a blank entry — which
      // is every record on disk until Phase 3 teaches recordPromotion to write the field.
      shipped: [...new Set(promotions
        .filter((p) => p.pluginVersion === g.version && p.culpritId)
        .map((p) => p.culpritId))].sort(byName),
    };
  });
  // A second pass, because a row's delta is decided against another row of this same table.
  rows.forEach((row, i) => { row.delta = deltaAgainstPrevious(rows, i, (r) => r.medianCostPerCycle); });
  return rows;
}

// What each stage cost per session across the recent versions, so a stage that is getting more
// expensive shows up before the total does.
export function stageByVersionTable(summaries) {
  const cohorts = versionCohorts(summaries.filter((s) => !s.inFlight));
  const versions = [...cohorts.keys()].filter((v) => v !== "unknown")
    .sort(compareVersions).slice(-TREND_VERSIONS);
  const stages = new Set(versions.flatMap((v) => [...cohorts.get(v).byStage.keys()]));
  // How much of a stage's money was never joined to a run record but inferred from the transcript.
  // A stage read mostly off inference is a weaker number than one read off records, and a column
  // that does not say so lets the two be compared as if they were equally trustworthy.
  const settled = summaries.filter((s) => !s.inFlight);
  const forwardFilledShare = (stage) => {
    const dollars = (list) => list.reduce((n, s) => n + (s.costByStage?.[stage] ?? 0), 0);
    const total = dollars(settled);
    return total > 0 ? dollars(settled.filter((s) => s.attributionSource === "forward-filled")) / total : 0;
  };
  const rows = [...stages].map((stage) => {
    const byVersion = {};
    for (const version of versions) {
      const dollars = cohorts.get(version).byStage.get(stage);
      // Absent, not zero: this version simply recorded no cost for this stage. A present cell
      // carries its sample count so the trend gate and the render both see how thin it is.
      byVersion[version] = dollars ? { median: median(dollars), n: dollars.length } : null;
    }
    return {
      stage,
      byVersion,
      trend: gatedTrend(versions.map((v) => byVersion[v])),
      forwardFilledShare: forwardFilledShare(stage),
    };
  });
  const rendered = (r) => Object.values(r.byVersion).reduce((n, d) => n + (d?.median ?? 0), 0);
  rows.sort((a, b) => rendered(b) - rendered(a) || byName(a.stage, b.stage));
  return { versions, rows, excludedVersions: versions.filter((v) => cohorts.get(v).excluded > 0) };
}

// Where this window's money went, stage by stage, and how each stage moved against the window
// immediately before it.
export function stageWindowTable(summaries, previousSummaries) {
  const noWindow = previousSummaries === null || previousSummaries === undefined;
  const stageTotal = (list, stage) => list.reduce((n, s) => n + (s.costByStage?.[stage] ?? 0), 0);
  // A count needs no price, so a stage whose turns were all unpriced still gets a row, at $0.00.
  const inStage = (s, stage) => s.costByStage?.[stage] !== undefined || s.turnsByStage?.[stage] !== undefined;
  const stages = new Set(summaries.flatMap((s) => [...Object.keys(s.costByStage ?? {}), ...Object.keys(s.turnsByStage ?? {})]));
  const rows = [...stages].map((stage) => {
    const total = stageTotal(summaries, stage);
    const before = noWindow ? null : stageTotal(previousSummaries, stage);
    const priced = summaries.some((s) => s.costByStage?.[stage] !== undefined);
    const depths = summaries
      .filter((s) => inStage(s, stage) && typeof s.medianDepth === "number")
      .map((s) => s.medianDepth);
    return {
      stage,
      total,
      priced,
      mainTurns: summaries.reduce((n, s) => n + (s.turnsByStage?.[stage]?.main ?? 0), 0),
      subagentTurns: summaries.reduce((n, s) => n + (s.turnsByStage?.[stage]?.subagent ?? 0), 0),
      pctOfWindow: 0,
      medianDepth: medianOrNull(depths),
      // No window to compare against is not a 0% move, a stage the previous window never paid
      // for is new rather than up by everything it now costs, and an unpriced stage has no cost
      // to compare.
      trend: noWindow ? "n/a (no window)" : !priced ? "n/a (unpriced)" : before === 0 ? "first seen" : costTrend(total, before),
    };
  });
  const windowTotal = rows.reduce((n, r) => n + r.total, 0);
  for (const r of rows) r.pctOfWindow = windowTotal === 0 ? 0 : (r.total / windowTotal) * 100;
  rows.sort((a, b) => b.total - a.total || byName(a.stage, b.stage));
  return rows;
}

// Matched within one drive cohort at a time, so a step never pairs a driven run with a hand-walked one.
// A step is `unpriced` under the rule of withheldVersionChanges, which counts every session of either
// version, not only the matched runs.
export function matchedSteps(settledRuns, band, summaries = []) {
  const unpriced = new Set(summaries.filter((s) => !s.inFlight && excludedRequestsOf(s)).map((s) => s.pluginVersion));
  return ["manual", "auto"].flatMap((drive) =>
    workloadAdjustedSteps(settledRuns.filter((r) => r.drive === drive), band).map((step) =>
      ({ ...step, unpriced: step.unpriced || unpriced.has(step.from) || unpriced.has(step.to), drive })));
}

// Per-lens maintenance cost, summed across the corpus. Sourced from lens-cost run records (coordinator-
// reported), not from transcript turns — so it rides the workload-independent path, never the workload
// machinery. A maintain pass with no lens-cost records renders nothing.
export function lensCostTable(summaries) {
  const totals = new Map();
  for (const s of summaries)
    for (const [lens, dollars] of Object.entries(s.costByLens ?? {}))
      totals.set(lens, (totals.get(lens) ?? 0) + dollars);
  return [...totals.entries()]
    .map(([lens, total]) => ({ lens, total }))
    .sort((a, b) => b.total - a.total || byName(a.lens, b.lens));
}

export function agentDepthTable(summaries) {
  const byStage = new Map();
  for (const s of summaries)
    for (const r of s.agentDepths ?? []) {
      if (!byStage.has(r.stage)) byStage.set(r.stage, []);
      byStage.get(r.stage).push(r);
    }
  return [...byStage.entries()]
    .map(([stage, rows]) => ({
      stage, count: rows.length,
      p50: median(rows.map((r) => r.tokens)),
      max: Math.max(...rows.map((r) => r.tokens)),
      warns: rows.filter((r) => r.depth === "warn").length,
      breaches: rows.filter((r) => r.depth === "breach").length,
      unknowns: rows.filter((r) => r.depth === "unknown").length,
    }))
    .sort((a, b) => b.max - a.max || byName(a.stage, b.stage));
}

// A key is named by its culprit slug only when every session that recorded the key named the
// same single slug. A key two sessions blamed differently is reported by key rather than by
// picking one of them and printing a name the corpus does not agree on.
function agreedSlug(slugLists) {
  const single = slugLists.filter((l) => l.length === 1).map((l) => l[0]);
  if (!slugLists.length || single.length !== slugLists.length) return null;
  return new Set(single).size === 1 ? single[0] : null;
}

// Every impact key the corpus scored, folded across sessions: one walk feeding both tables
// below, so the culprits and the wins can never disagree about what a key cost or how often it
// fired. The dollar figures are summarizeSession's own impactScores output — this adds them up
// and never recomputes them, per the one-formula constraint.
function impactRows(summaries, vocab = [], band = [], dates = new Map()) {
  const byKey = new Map();
  for (const s of summaries) {
    const version = s.pluginVersion ?? "unknown";
    const profile = s.profile ?? "unknown";
    for (const scored of s.impact ?? []) {
      if (!byKey.has(scored.key))
        byKey.set(scored.key, {
          key: scored.key, event: scored.event, occurrences: 0, impact: 0, pricedImpact: 0, priced: 0, estimated: 0,
          repriced: 0, measurable: true, slugLists: [], cohorts: new Map(),
        });
      const agg = byKey.get(scored.key);
      agg.occurrences += scored.frequency;
      // Unmeasurable propagates: one contribution nobody could price makes the whole row
      // unpriced, never a total that silently counts it as free.
      if (scored.impact === null) agg.measurable = false;
      else agg.impact += scored.impact;
      // A summary without the counts is priced whole or not at all, as its impact says.
      agg.priced += scored.priced ?? (scored.impact === null ? 0 : scored.frequency);
      agg.pricedImpact += scored.pricedImpact ?? scored.impact ?? 0;
      agg.estimated += scored.estimated ?? 0;
      agg.repriced += scored.repriced ?? 0;
      agg.slugLists.push(s.culpritsByKey?.[scored.key] ?? []);
      const cohortKey = `${version} ${profile}`;
      if (!agg.cohorts.has(cohortKey))
        agg.cohorts.set(cohortKey, { version, profile, sessions: 0, total: 0, values: [], measurable: true });
      const cohort = agg.cohorts.get(cohortKey);
      cohort.sessions += 1;
      if (scored.impact === null) cohort.measurable = false;
      // Keep both: the summed total ranks/displays this key (GC1), and the per-session values feed
      // the version-over-version comparison so a version is never flagged a regression for session
      // count alone (issue #114).
      else { cohort.total += scored.impact; cohort.values.push(scored.impact); }
    }
  }
  return [...byKey.values()].map((agg) => {
    const slug = agreedSlug(agg.slugLists);
    const entry = vocabEntry(vocab, slug, agg.key);
    const cohorts = orderVersionProfileRows([...agg.cohorts.values()].map((c) => ({
      version: c.version, profile: c.profile,
      impact: c.measurable ? c.total : null,
      // Per-session median (derived): null, not 0, when the cohort priced nothing (QC1).
      impactPerSession: medianOrNull(c.values),
      lowConfidence: c.sessions < MIN_COHORT,
    })));
    // The trend and delta run on the per-session median per version, not the summed total: every
    // session that priced this key on a version contributes one value, and the version's figure is
    // their median (QC2), so eight cheap sessions never read dearer than two of the same cost.
    const versionValues = new Map();
    for (const c of [...agg.cohorts.values()].filter((c) => c.version !== "unknown"))
      versionValues.set(c.version, [...(versionValues.get(c.version) ?? []), ...c.values]);
    const byVersion = new Map();
    for (const [v, vals] of versionValues) byVersion.set(v, medianOrNull(vals));
    // The version span this key was observed across, and its temporal standing against the band.
    const versionsSeen = [...byVersion.keys()].sort(compareVersions);
    return {
      key: agg.key,
      name: slug ?? agg.key,
      // A key with no vocabulary entry is still reported, labelled as unclassified rather than
      // filed under a kind nobody assigned it.
      kind: entry?.kind ?? "unclassified",
      isWin: WIN_EVENTS.has(agg.event) || entry?.kind === "win",
      // A culprit-keyed row always agrees on its one slug; an (event, stage) row has no slug list.
      attributed: slug !== null,
      impact: agg.measurable ? agg.impact : null,
      pricedImpact: agg.priced ? agg.pricedImpact : null,
      priced: agg.priced,
      estimated: agg.estimated,
      repriced: agg.repriced,
      occurrences: agg.occurrences,
      // Absent, not zero (QC1): a key seen only under an undetectable version has no range.
      versions: versionsSeen.length ? [versionsSeen[0], versionsSeen.at(-1)] : null,
      lifecycle: versionsSeen.length ? lifecycle(versionsSeen, band, dates) : null,
      delta: cohorts.length
        ? deltaAgainstPrevious(cohorts, cohorts.length - 1, (r) => r.impactPerSession)
        : { state: "first-seen", pct: null },
      trend: trendAcross(versionsSeen.map((v) => byVersion.get(v))),
    };
  });
}

// The friction this corpus is paying for, priciest first: what it cost, how often it happened,
// and whether it is getting better.
export function culpritTable(summaries, vocab) {
  // The recency window every culprit's lifecycle is judged against, built once from the installed
  // version and the plugin's own changelog (reusing recencyBand/releaseDates — QC2).
  const dates = releaseDates(readFileSync(RELEASE_CHANGELOG_PATH, "utf8"));
  const band = recencyBand(installedVersion(), dates);
  return impactRows(summaries, vocab, band, dates)
    .filter((r) => !r.isWin)
    .map(({ name, kind, attributed, impact, pricedImpact, priced, estimated, repriced, occurrences, delta, trend, versions, lifecycle: life }) =>
      ({ culprit: name, kind, attributed, impact, pricedImpact, priced, estimated, repriced, occurrences, delta, trend, versions, lifecycle: life }))
    // Live problems first, then by money at stake: a culprit still occurring in the recency band
    // is what the reader can act on, ahead of one a newer release has likely moved past.
    .sort((a, b) => (b.lifecycle === "active") - (a.lifecycle === "active") || byImpactDesc(a, b));
}

// What is already working, biggest first: the win events the corpus recorded, plus the
// version-over-version cost improvements emitCandidates found.
export function winTable(summaries, vocab, candidates = []) {
  const rows = impactRows(summaries, vocab)
    .filter((r) => r.isWin)
    .map(({ name, impact, pricedImpact, priced, estimated, repriced, occurrences, trend }) =>
      ({ win: name, impact, pricedImpact, priced, estimated, repriced, occurrences, trend }));
  for (const c of candidates.filter((c) => c.type === "version-improvement"))
    rows.push({
      win: `${c.skill} ${c.version_from}→${c.version_to}`,
      // A cost improvement is a downward cost move, reported as the money it saved.
      impact: Math.abs(c.delta_dollars),
      pricedImpact: Math.abs(c.delta_dollars),
      priced: c.sessions_sampled,
      estimated: 0,
      repriced: 0,
      occurrences: c.sessions_sampled,
      trend: "down",
    });
  return rows.sort(byImpactDesc);
}

// The positive mirror of revertCandidates (issue D2): attach the promotion a version shipped to
// each version-improvement candidate, so a detected cost drop points at what likely caused it.
// Correlational — a matching promotion of any kind is a legitimate correlation, a win-kind one the
// richest; no match is left unattributed for manual investigation.
export function winCandidates(candidates, promotions) {
  return (candidates ?? [])
    .filter((c) => c.type === "version-improvement")
    .map((c) => {
      const shipped = (promotions ?? [])
        .filter((p) => p.pluginVersion === c.version_to && p.culpritId)
        .map((p) => p.culpritId);
      return { ...c, cause: shipped.length ? shipped : null };
    });
}

// The cumulative-by-version table: one row per (version, rung) over the standing lessons, each row
// counting how many lessons landed at that rung on that version. It consumes the records
// readPromotions already parsed rather than re-reading the directory here — that reader is the one
// promotion parser, and it owns the IO fail-safe (safePromotions wraps it), so a missing or
// unreadable promotions directory degrades to an empty list upstream and this function sees `[]`.
// A lifecycle record (a retirement or a revert) is counted as retired, never as a standing lesson,
// so a retired lesson does not inflate its rung's count. A record predating `rung:` (rung === null)
// contributes no row, and the note still names what fills the table in.
export function compiledKnowledge(promotions = []) {
  const groups = new Map();
  let retired = 0;
  for (const p of promotions) {
    if (p.lifecycle) { retired++; continue; }
    if (!p.rung) continue;
    const version = p.pluginVersion ?? "unknown";
    const key = `${version} ${p.rung}`;
    if (!groups.has(key)) groups.set(key, { version, rung: p.rung, lessons: 0 });
    groups.get(key).lessons += 1;
  }
  const rows = [...groups.values()].sort((a, b) =>
    a.version === b.version ? a.rung.localeCompare(b.rung) : compareVersions(a.version, b.version));
  return {
    rows,
    retired,
    note: "No data yet — this table fills in from the release that records `rung:` on promotion records.",
  };
}

// What a session cost, as its stage buckets add up: the figure every stage table is built from.
export const sessionDollars = (s) => Object.values(s.costByStage ?? {}).reduce((a, b) => a + b, 0);

// Dollars in sessions whose stage is a guess: every forward-filled session (the only producer of
// "entry (stage unknown)" and "resumed (stage unknown)") plus the "unattributed" dollars of the
// sessions attributed from a run record. Each dollar is counted once.
export function inferredUnknownDollars(summaries) {
  return summaries.reduce(
    (n, s) => n + (s.attributionSource === "forward-filled" ? sessionDollars(s) : s.costByStage?.unattributed ?? 0),
    0,
  );
}

// The git guard's denials per rule (#742), most frequent first. The rule names are the hook's, so
// whatever a row carries is listed.
export function guardDenialRows(summaries) {
  const rows = summaries.flatMap((s) => s.guardDenials ?? []);
  const tally = (names) => {
    const counts = {};
    for (const name of names) bump(counts, name, 1);
    return Object.fromEntries(Object.entries(counts).sort(([a, n], [b, m]) => m - n || byName(a, b)));
  };
  return Object.entries(tally(rows.map((r) => r.rule))).map(([rule, count]) => {
    const ofRule = rows.filter((r) => r.rule === rule);
    return { rule, count, who: tally(ofRule.map((r) => r.agentType ?? "main thread")),
      subcommands: tally(ofRule.map((r) => r.subcommand).filter(Boolean)) };
  });
}

// The culprit vocabulary, with the one degrade path the report has always used. Named here because
// the issue draft names a culprit from the same file: a second parse could disagree with the report
// it was filed from.
export function readVocab() {
  const parsed = readJsonOrNull(join(PLUGIN_ROOT, "references", "culprits.json"));
  return Array.isArray(parsed) ? parsed : [];
}

// One lookup for a culprit's vocabulary entry, shared by the culprit table and issueBody so the two
// cannot disagree: by slug, then by an entry whose `observes` lists the derived key.
export function vocabEntry(vocab, slug, key = slug) {
  const entries = vocab ?? [];
  return entries.find((v) => v?.slug === slug)
    ?? entries.find((v) => key != null && Array.isArray(v?.observes) && v.observes.includes(key))
    ?? null;
}

// The prose body under a version's ## heading, for citing what a non-promotion regression
// coincided with (issue D1). Correlational only — labelled as such at the render site (QC4).
export function changelogEntry(changelogText, version) {
  const lines = String(changelogText).split("\n");
  const head = new RegExp(`^## ${version.replace(/\./g, "\\.")} — \\d{4}-\\d{2}-\\d{2}`);
  let i = lines.findIndex((l) => head.test(l));
  if (i < 0) return null;
  const body = [];
  for (i++; i < lines.length && !/^## /.test(lines[i]); i++)
    if (lines[i].trim()) body.push(lines[i].trim());
  return body.length ? body : null;
}

// D1: revertCandidates already explains a promotion-sourced regression; for every other
// version-regression, cite the version's own changelog entry as a *correlational* candidate cause,
// never with a revertCandidates hit's confidence.
export function regressionAttribution(candidate, promotions, changelogText) {
  const shipped = (promotions ?? []).some((p) => p.pluginVersion === candidate.version_to && p.culpritId);
  if (shipped) return null;
  return { correlational: true, version: candidate.version_to, entry: changelogEntry(changelogText, candidate.version_to) };
}

// Revert detection is cost-driven and lives here, not in the engine (QC1 / spec §5.3): the engine
// never sees cost cohorts. A landed lesson whose own (profile, stage) cost regressed after the
// version it landed on is a candidate to undo — same profile only, so a profile-mix shift can never
// masquerade as a regression, and stage-scoped, so one dear stage does not indict the rest. The undo
// is an edit, never `git revert`. Reuses versionCohorts on a profile-filtered slice rather than
// building a second (profile, stage) grouper (QC2). The sidecar write degrades, never aborts (QC7).
const REVERT_REGRESSION_PCT = 15;

// Doctor's report is deliberately global — it profiles the whole session corpus, not one
// repo (references/profiling-sessions.md) — so unlike src/core/run-store.mjs's runsDirForRepo(),
// this carries no per-repo slug. Mirrors DEVCYCLE_RUNS_DIR's env-var-plus-homedir shape.
export function doctorDir() {
  return process.env.DEVCYCLE_DOCTOR_DIR ?? join(homedir(), ".claude", "devcycle", "doctor");
}

export function revertCandidates(summaries, promotions, { dir = doctorDir() } = {}) {
  const settled = (summaries ?? []).filter((s) => !s.inFlight);
  const profiles = [...new Set(settled.map((s) => s.profile ?? "unknown"))];
  const candidates = [];
  const skipped = [];
  for (const p of promotions ?? []) {
    if (p.lifecycle || !p.culpritId || !p.pluginVersion) continue;
    for (const profile of profiles) {
      const cohorts = versionCohorts(settled.filter((s) => (s.profile ?? "unknown") === profile));
      const known = [...cohorts.keys()].filter((ver) => ver !== "unknown").sort(compareVersions);
      const idx = known.indexOf(p.pluginVersion);
      if (idx < 1) continue;                         // no same-profile predecessor to compare against
      const before = cohorts.get(known[idx - 1]);
      const after = cohorts.get(known[idx]);
      const excluded = before.excluded + after.excluded;
      if (excluded > 0) {
        skipped.push({
          culpritId: p.culpritId, profile, from: known[idx - 1], to: p.pluginVersion,
          reason: `${excludedNote(excluded)} in the compared cohorts`,
        });
        continue;
      }
      for (const stage of new Set([...before.byStage.keys(), ...after.byStage.keys()])) {
        const b = median(before.byStage.get(stage) ?? []);
        const a = median(after.byStage.get(stage) ?? []);
        if (!b) continue;                            // no baseline to measure a regression against
        const deltaPct = Math.round(((b - a) / b) * 1000) / 10;   // > 0 cheaper, < 0 dearer
        if (deltaPct < -REVERT_REGRESSION_PCT)
          candidates.push({
            culpritId: p.culpritId, rung: p.rung, landedCommit: p.commit ?? null,
            profile, stage, deltaPct,
            reason: `${stage} cost rose ${Math.abs(deltaPct).toFixed(1)}% from ${known[idx - 1]} to ` +
              `${p.pluginVersion} on the ${profile} profile`,
          });
      }
    }
  }
  const out = { generatedAt: new Date().toISOString(), installedVersion: installedVersion(), candidates, skipped };
  try {
    mkdirSync(dir, { recursive: true });
    atomicWrite(join(dir, "revert-candidates.json"), JSON.stringify(out, null, 2) + "\n");
  } catch { /* QC7: the sidecar write must never abort the report */ }
  return out;
}
