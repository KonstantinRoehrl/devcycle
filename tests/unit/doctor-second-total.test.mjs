// Claude Code's own cost total of each session beside doctor's figure, with the difference as "not explained" (#688).
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { summarizeCorpus } from "../../src/measure/doctor-corpus.mjs";
import { secondTotals } from "../../src/measure/doctor-analysis.mjs";
import { signedUsd } from "../../src/measure/doctor-format.mjs";
import { buildJsonReport, renderReport } from "../../src/measure/doctor-report.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";

// One Opus 5.6 request of 100,000 output tokens: $2.
let made = 0;
const request = (over = {}) => ({ type: "assistant", sessionId: "s", timestamp: "2026-12-10T10:00:00.000Z", version: "2.1.400",
  message: { id: `m-${made++}`, model: "claude-opus-5-6", content: [],
    usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 100_000 } }, ...over });
const total = (totalCostUSD, over = {}) => ({ type: "cost-state", sessionId: "s", totalCostUSD, hasUnknownModelCost: false, ...over });
const without = (key) => { const { [key]: _, ...rest } = total(3); return rest; };

// `files` maps a path under the projects folder to its records. A subagent's file sorts before its session's.
function summaries(files, args = {}) {
  const dir = makeTempDir("doctor-second-total");
  const paths = Object.entries(files).map(([rel, records]) => {
    const file = join(dir, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
    return file;
  });
  return summarizeCorpus(paths, { all: true, ...args }, new Map()).sessions;
}
const one = (records, args) => summaries({ "p/aaaaaaaa.jsonl": records }, args)[0].secondTotal;
const text = (sessions) => renderReport(sessions, { repo: "r", today: "2027-01-02", scope: "s" });
const section = (sessions) => {
  const out = text(sessions);
  return out.slice(out.indexOf("## Check against Claude Code's own total"), out.indexOf("## At a glance"));
};

test("a total that differs from doctor's figure shows both and the difference", () => {
  const sessions = summaries({ "p/aaaaaaaa.jsonl": [request(), total(5)] });
  assert.deepEqual(sessions[0].secondTotal, { state: "compared", claudeUSD: 5, doctorUSD: 2, notExplainedUSD: 3, incomplete: false });
  assert.match(section(sessions), /^1 of 1 session compared: Claude Code \$5\.00, doctor \$2\.00, not explained \$3\.00 \(60\.0%\)\.$/m);
  assert.match(section(sessions), /^\| s \| \$5\.00 \| \$2\.00 \| \$3\.00 \|$/m);
});

test("a session without an entry reads no second total, never a zero difference", () => {
  const sessions = summaries({ "p/aaaaaaaa.jsonl": [request()] });
  assert.deepEqual(sessions[0].secondTotal, { state: "none", doctorUSD: 2 });
  assert.match(section(sessions), /^No session could be compared\. No second total: 1\.$/m);
  assert.match(section(sessions), /^\| s \| no second total \| \$2\.00 \| — \|$/m);
});

test("a missing or changed field warns with the field and the Claude Code version, and gives no difference", () => {
  for (const [entry, field] of [[without("totalCostUSD"), "totalCostUSD"], [total("3"), "totalCostUSD"], [without("hasUnknownModelCost"), "hasUnknownModelCost"]]) {
    const sessions = summaries({ "p/aaaaaaaa.jsonl": [request(), entry] });
    assert.deepEqual(sessions[0].secondTotal, { state: "unreadable", doctorUSD: 2, badFields: [field], versions: ["2.1.400"] });
    assert.ok(text(sessions).includes(`- COST RECORD: 1 session written by Claude Code 2.1.400 has a cost record without a readable ${field}, so there is no second total to check it against.`), field);
    assert.match(section(sessions), /^\| s \| total not readable \| \$2\.00 \| — \|$/m);
  }
});

test("the cost record warning speaks of several sessions in the plural", () => {
  const sessions = summaries({ "p/aaaaaaaa.jsonl": [request(), total(null)],
    "p/bbbbbbbb.jsonl": [request({ sessionId: "t" }), total(null, { sessionId: "t" })] });
  assert.match(text(sessions), /^- COST RECORD: 2 sessions .* have a cost record .* so there is no second total to check them against\.$/m);
});

test("a total Claude Code calls incomplete is compared and warned about", () => {
  const sessions = summaries({ "p/aaaaaaaa.jsonl": [request(), total(5, { hasUnknownModelCost: true })] });
  assert.equal(sessions[0].secondTotal.incomplete, true);
  assert.match(text(sessions), /^- INCOMPLETE SECOND TOTAL: Claude Code had no price for a model in 1 session, so its own total is too low there\.$/m);
});

test("either warning keeps the report from saying that no caveats apply", () => {
  const said = (entry) => text([{ ...summaries({ "p/aaaaaaaa.jsonl": [request(), entry] })[0], attributionSource: "record" }]).includes("No caveats apply");
  assert.deepEqual([said(total(5)), said(total(null)), said(total(5, { hasUnknownModelCost: true }))], [true, false, false]);
});

test("a resumed session takes its last entry, and one that went on after it is not compared", () => {
  assert.equal(one([request(), total(2), request(), total(4.5)]).claudeUSD, 4.5);
  assert.deepEqual(one([request(), total(2), request()]), { state: "outdated", doctorUSD: 4 });
});

test("a subagent's requests count on doctor's side and never make the total look outdated", () => {
  const agent = request({ isSidechain: true, agentId: "b" });
  const main = ["p/aaaaaaaa.jsonl", [request(), total(5)]];
  const sub = ["p/aaaaaaaa/subagents/agent-b.jsonl", [agent]];
  for (const files of [[main, sub], [sub, main]])
    assert.deepEqual(summaries(Object.fromEntries(files))[0].secondTotal, { state: "compared", claudeUSD: 5, doctorUSD: 4, notExplainedUSD: 1, incomplete: false });
});

test("a session id held by two transcripts counts the higher total", () => {
  const [session] = summaries({ "p/aaaaaaaa.jsonl": [request(), total(5)], "q/aaaaaaaa.jsonl": [total(3)] });
  assert.equal(session.secondTotal.claudeUSD, 5);
});

test("a date window compares a session it holds whole and not one it cuts", () => {
  const early = request({ timestamp: "2026-12-01T10:00:00.000Z" });
  assert.equal(one([request(), total(5)], { since: "2026-12-05" }).state, "compared");
  assert.deepEqual(one([early, request(), total(5)], { since: "2026-12-05" }), { state: "cut", doctorUSD: 2 });
});

test("the estimate for a model the price table lacks counts as explained", () => {
  const unpriced = request();
  unpriced.message.model = "claude-opus-5-9";
  assert.deepEqual(one([request(), unpriced, total(4)]), { state: "compared", claudeUSD: 4, doctorUSD: 4, notExplainedUSD: 0, incomplete: false });
});

const compared = (id, claudeUSD, doctorUSD) => ({ id, costUSD: doctorUSD, secondTotal:
  { state: "compared", claudeUSD, doctorUSD, notExplainedUSD: claudeUSD - doctorUSD, incomplete: false } });

test("a difference that rounds to zero prints no sign, on the dollars or the percentage", () => {
  assert.match(section([compared("a", 3.393277799999998, 3.3932778)]), /not explained \$0\.0000 \(0\.0%\)\.$/m);
});

test("the summary line says that doctor's figure holds the provisional estimate, only where there is one", () => {
  const unpriced = request();
  unpriced.message.model = "claude-opus-5-9";
  const note = "Doctor's figure includes any provisional estimate for a model the price table lacks.";
  const priced = section(summaries({ "p/aaaaaaaa.jsonl": [request(), total(4)] }));
  assert.ok(!priced.includes(note) && !/provisional/i.test(priced), priced);
  assert.match(section(summaries({ "p/aaaaaaaa.jsonl": [request(), unpriced, total(5)] })),
    /^1 of 1 session compared: .*\)\. Doctor's figure includes any provisional estimate for a model the price table lacks\.$/m);
});

test("sums and --json cover the compared sessions, and a summary that was never compared has no second total", () => {
  const sessions = [compared("a", 5, 2), compared("b", 1, 1.5), { id: "c", costUSD: 9 }];
  assert.deepEqual(secondTotals(sessions), { sessions: 3, compared: 2, none: 1, unreadable: 0, cut: 0, outdated: 0, incomplete: 0,
    claudeUSD: 6, doctorUSD: 3.5, notExplainedUSD: 2.5, badFields: {}, versions: [] });
  const real = summaries({ "p/aaaaaaaa.jsonl": [request(), total(5)] });
  const json = buildJsonReport(real);
  assert.deepEqual(json.second_totals, secondTotals(real));
  assert.equal(json.sessions[0].secondTotal.notExplainedUSD, 3);
});

test("the table lists the largest differences first, negative ones with their sign, then the sessions not compared", () => {
  const base = summaries({ "p/aaaaaaaa.jsonl": [request()] })[0];
  const rows = section([{ ...base, id: "none" }, { ...base, ...compared("small", 3, 2) }, { ...base, ...compared("below", 1, 6) }])
    .split("\n").filter((l) => /^\| (none|small|below) /.test(l));
  assert.deepEqual(rows, ["| below | $1.00 | $6.00 | -$5.00 |", "| small | $3.00 | $2.00 | $1.00 |", "| none | no second total | $2.00 | — |"]);
});

test("signedUsd puts the sign before the dollar and drops it from a zero", () => {
  assert.deepEqual([signedUsd(-0.5), signedUsd(2), signedUsd(-0.00001), signedUsd(0)], ["-$0.5000", "$2.00", "$0.0000", "$0.0000"]);
});
