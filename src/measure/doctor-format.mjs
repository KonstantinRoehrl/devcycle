// The text helpers every doctor table and line is rendered with. A leaf: it imports nothing from
// the repo, so the report (doctor-report.mjs) and the overview (doctor-overview.mjs) can share one
// spelling of a dollar figure, a delta or a direction line without importing each other.

export const usd = (n) => "$" + (n >= 1 ? n.toFixed(2) : n.toFixed(4));

// A dollar figure that can be negative. One that rounds to zero carries no sign.
export const signedUsd = (n) => (n <= -0.00005 ? `-${usd(-n)}` : usd(Math.abs(n)));

// An absent value renders as an em dash, never as a blank cell a reader would take for a zero.
const markdownCell = (v) => (v === null || v === undefined || v === "" ? "—" : String(v));

// A list longer than its cap shows the first `cap` rows and names the `--json` key that has the rest.
export function capped(rows, cap, key) {
  return { shown: rows.slice(0, cap), note: rows.length > cap ? `_${rows.length - cap} more in \`--json\` under \`${key}\`._` : null };
}

// Every table renders its header row and separator even with nothing in it, and says why it is
// empty — an empty table with no explanation reads as a clean bill of health (QC3).
export function markdownTable(headers, rows, whyEmpty) {
  const out = [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${r.map(markdownCell).join(" | ")} |`),
  ];
  if (!rows.length) out.push("", `_No rows: ${whyEmpty}._`);
  return out;
}

// deltaAgainstPrevious' three states, rendered. A comparison that could not be taken names its
// reason; it never falls back to 0%, which would read as a version that changed nothing. A
// version with requests on an unpriced model has a total that is not the whole of its cost, so
// the move against it is withheld rather than shown as a figure that looks measured.
export const deltaText = (d) =>
  d.state === "compared"
    ? `${d.pct >= 0 ? "+" : ""}${d.pct.toFixed(1)}%`
    : d.state === "first-seen"
      ? "first seen"
      : d.reason === "unpriced" ? "not compared (⚠ unpriced)" : "not compared";

// The Sessions cell of a version×profile row. One owner for the render sites that quote the same
// row: a cohort the report declines to stand behind must not be quoted as a bare number.
export const cohortSessionsText = (row, minCohort) =>
  row.lowConfidence ? `${row.sessions} (low confidence: n<${minCohort})` : String(row.sessions);

// A label or figure of a cohort row, followed by the row's own `inferred` note when it has one.
// The report's Version cell and the issue draft's median line both derive from it, so a cohort
// whose figures leave out unpriced requests is never quoted bare in one place and qualified in
// the other.
export const withInferredNote = (text, row) => (row.inferred ? `${text} (inferred: ${row.inferred})` : text);

// What the corpus direction of travel says, as a phrase both the direction line and the trend
// summary embed. "undetermined" is the word for a corpus that cannot say: never a guessed
// direction, never "flat" by default (#44).
export function directionPhrase(direction) {
  if (direction.direction === "insufficient-data") return `undetermined (${direction.reason})`;
  return (
    `${direction.direction} (${direction.deltaPct.toFixed(1)}% median ` +
    `cost, ${direction.matchKey}, ${direction.from}→${direction.to})` +
    `${direction.inferred ? ` (inferred: ${direction.inferred})` : ""}`
  );
}

export const directionLine = (direction) => `Direction of travel: ${directionPhrase(direction)}`;

// The caveat under a table whose per-version medians leave out requests on a model with no exact
// price. Shared so the report's Cost-by-stage table and the overview word it identically.
export const unpricedMediansNote = (versions) =>
  `_Medians for ${versions.join(", ")} leave out requests on a model with no exact price ` +
  "(inferred) — compare across them with care._";

// Compliance candidates carry their own occurrence field (calls/inherited/count) and
// no dollars, so reusing formatCandidate's field set would print unrelated columns. sessions_sampled
// is the aggregated cohort size from complianceCandidatesOf (#128), rendered as `sessions=N`
// (`cycles=N` for missing-workload) so a reader can weigh how much the flag rests on; versions
// renders as `versions=[min..max]` when the cohort carried any known version (spec C5).
export function formatComplianceCandidate(c) {
  const span = c.versions ? ` versions=[${c.versions[0]}..${c.versions[1]}]` : "";
  if (c.type === "main-thread-browser")
    return `CANDIDATE: main-thread-browser calls=${c.calls} sessions=${c.sessions_sampled} onDevicePath=${c.onDevicePath}${span} — ${c.note}`;
  if (c.type === "inherited-model") {
    const models = Object.entries(c.inheritedByModel ?? {})
      .sort((a, b) => b[1] - a[1] || byName(a[0], b[0]))
      .map(([m, n]) => `${m} ×${n}${c.inheritedModelSpend?.[m] != null ? ` (${usd(c.inheritedModelSpend[m])})` : ""}`)
      .join(", ");
    const ranLabel = c.observedTotal !== undefined && c.total !== undefined ? "ran on (observed subagents only)" : "ran on";
    const ran = models
      ? ` — ${ranLabel}: ${models} (corpus spend on these models; not attributed to inheritance)`
      : "";
    const hasObserved = c.observedTotal !== undefined;
    const pairs = hasObserved
      ? `observed=${c.observedInherited}/${c.observedTotal}${c.total !== undefined ? ` self-reported=${c.inherited}/${c.total}` : ""}`
      : `inherited=${c.inherited}/${c.total}`;
    const disagree = c.selfReportDisagrees > 0 ? ` selfReportDisagrees=${c.selfReportDisagrees}` : "";
    const note = hasObserved
      ? " — observed counts the governed subagents spawned with no model override: an exposure count, not a verdict, and not comparable with the self-reported figures in earlier issues"
      : "";
    return `CANDIDATE: inherited-model ${pairs}${disagree} sessions=${c.sessions_sampled}${span}${ran}${note}`;
  }
  if (c.type === "missing-workload")
    return `CANDIDATE: missing-workload commits=${c.commits} requestKind=${c.requestKind} cycles=${c.sessions_sampled}${span} — reached execution and committed but recorded no workload (collection gap — the commit-sensor hook should have written it)`;
  if (c.type === "sensor-inactive")
    return `CANDIDATE: sensor-inactive stage=${c.stage} plannedTasks=${c.plannedTasks} sessions=${c.sessions_sampled}${span} — a planning stage produced a plan but recorded no agent-depth rows (is the dispatch-sensor hook loaded?)`;
  if (c.type === "mod-inactive")
    return `CANDIDATE: mod-inactive depthRows=${c.depthRows} sessions=${c.sessions_sampled}${span} — a run recorded agent-depth rows but no agent-trace rows, so the hooks module did not run (Claude Code below 2.1.354, allowManagedModsOnly, --bare/--safe-mode/disableAllHooks, or the session never joined the run)`;
  return `CANDIDATE: general-purpose-search count=${c.count}/${c.total} sessions=${c.sessions_sampled}${span}`;
}

export const byName = (a, b) => String(a).localeCompare(String(b));

// A table row's cost: the priced sum, out of how many events when that is not all of them. A row
// nobody could price is labelled, never rendered as $0.00.
export function costText(row) {
  if (row?.pricedImpact === null || row?.pricedImpact === undefined) return "unmeasurable";
  const part = row.priced < row.occurrences ? ` from ${row.priced} of ${row.occurrences}` : "";
  const how = [["estimated", row.estimated], ["repriced", row.repriced]].filter(([, n]) => n > 0).map(([name, n]) => `${n} ${name}`);
  return `${usd(row.pricedImpact)}${part}${how.length ? ` (${how.join(", ")})` : ""}`;
}
