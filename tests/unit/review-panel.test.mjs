import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import panel from "../../workflows/review-panel.js";
import { makeRepo, commitAll, makeFakeBin, runScript } from "./helpers.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, "..", "..", "workflows", "review-panel.js");

const ALLOWING = { version: 1, caller: "standalone", run: null, knob: "panel", scope: "branch", verdict: "panel",
  engine: "panel", consent: "none", signals: [], depthLine: "Depth: panel (set)", at: "2026-11-08T00:00:00Z" };
function decisionFile(record = ALLOWING) {
  const path = join(makeTempDir("panel-decision-"), "decision.json");
  writeFileSync(path, typeof record === "string" ? record : JSON.stringify(record));
  return path;
}
// Every launch below is a panel the caller chose; the guard's own tests pass decisionPath themselves.
const runPanel = (args, opts) =>
  runScript(SCRIPT, args.scope === undefined || "decisionPath" in args ? args : { decisionPath: decisionFile(), ...args }, opts);

// ---------- pure helpers ----------

test("dedupRaw merges same file+claim, keeps higher severity, records both lenses", () => {
  const a = { file: "x.js", line: 1, claim: "boom", severity: "low", measuredAgainst: "conv.md", lens: "correctness" };
  const b = { file: "x.js", line: 1, claim: "boom", severity: "high", measuredAgainst: "conv.md", lens: "simplify" };
  const out = panel.dedupRaw([a, b]);
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, "high");
  assert.deepEqual(out[0].mergedLenses, ["correctness", "simplify"]);
});

test("dedupRaw keeps distinct claims apart", () => {
  const a = { file: "x.js", claim: "one", severity: "low", measuredAgainst: "m", lens: "correctness" };
  const b = { file: "x.js", claim: "two", severity: "low", measuredAgainst: "m", lens: "correctness" };
  assert.equal(panel.dedupRaw([a, b]).length, 2);
});

test("dedupRaw ORs needsExecution so the survivor keeps the stricter tool tier", () => {
  const cheap = { file: "x.js", claim: "boom", severity: "high", measuredAgainst: "m", lens: "correctness", needsExecution: false };
  const exec = { file: "x.js", claim: "boom", severity: "low", measuredAgainst: "m", lens: "simplify", needsExecution: true };
  const out = panel.dedupRaw([cheap, exec]);
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, "high"); // higher-severity survivor kept
  assert.equal(out[0].needsExecution, true); // the dropped duplicate's execution need is preserved, so verification keeps Bash
});

test("rankFindings orders verified first, then by severity, then by file", () => {
  const f = (file, severity, verified) => ({ file, severity, verified, claim: "", lens: "", verification: "" });
  const ranked = panel.rankFindings([
    f("z.js", "high", false),
    f("b.js", "low", true),
    f("a.js", "low", true),
    f("c.js", "high", true),
  ]);
  assert.deepEqual(
    ranked.map((x) => x.file),
    ["c.js", "a.js", "b.js", "z.js"]
  );
});

test("truncate passes short text through and caps long text with a note", () => {
  assert.deepEqual(panel.truncate("short", 100, "spec"), { text: "short", note: null, truncated: false });
  const long = panel.truncate("x".repeat(200), 100, "spec");
  assert.match(long.text, /truncated at 100 chars/);
  assert.equal(long.truncated, true);
  // The note has to carry how much was dropped: "truncated" alone reads like a detail.
  assert.match(long.note, /spec truncated to 100 of 200 chars \(50\.0% reached the reviewers\)/);
});

test("fallbackSummary counts confirmed vs unverified and appends notes", () => {
  const s = panel.fallbackSummary(
    [
      { verified: true, severity: "high" },
      { verified: false, severity: "medium" },
    ],
    ["diff truncated"]
  );
  assert.match(s, /2 finding\(s\), 1 confirmed/);
  assert.match(s, /1 high/);
  assert.match(s, /1 unverified/);
  assert.match(s, /Notes: diff truncated/);
});

// #209 — replaces the hardcoded-array assertion: the vocabulary must equal findings.md's table.
test("the severity vocabulary matches references/findings.md's table, in rank order (#209)", () => {
  const doc = readFileSync(join(here, "..", "..", "references", "findings.md"), "utf8");
  const start = doc.indexOf("## Severity");
  assert.ok(start >= 0, "findings.md must have a ## Severity section");
  const rest = doc.slice(start + "## Severity".length);
  const end = rest.indexOf("\n## ");
  const section = end >= 0 ? rest.slice(0, end) : rest;
  const severities = [...section.matchAll(/^\|\s*`([a-z]+)`\s*\|/gm)].map((m) => m[1]);
  assert.equal(severities.length, 4, `expected four severity rows, got ${JSON.stringify(severities)}`);
  assert.deepEqual(panel.SEVERITIES, severities);
});

test("rankFindings orders all four severities", () => {
  const f = (file, severity) => ({ file, severity, verified: true, claim: "", lens: "", verification: "" });
  const ranked = panel.rankFindings([f("d.js", "low"), f("b.js", "high"), f("a.js", "critical"), f("c.js", "medium")]);
  assert.deepEqual(ranked.map((x) => x.file), ["a.js", "b.js", "c.js", "d.js"]);
});

test("dedupRaw carries measuredAgainst through and always sets mergedLenses", () => {
  const a = { file: "x.js", claim: "boom", severity: "low", measuredAgainst: "conv.md", lens: "correctness" };
  const out = panel.dedupRaw([a]);
  assert.equal(out[0].measuredAgainst, "conv.md");
  assert.deepEqual(out[0].mergedLenses, ["correctness"]);
});

test("fallbackSummary counts critical findings", () => {
  const s = panel.fallbackSummary([{ verified: true, severity: "critical" }], []);
  assert.match(s, /1 critical/);
});

test("verifierTools grants Bash only when needsExecution is true", () => {
  assert.equal(panel.verifierTools({ needsExecution: true }), "Read,Grep,Glob,Bash");
  assert.equal(panel.verifierTools({ needsExecution: false }), "Read,Grep,Glob");
  assert.equal(panel.verifierTools({}), "Read,Grep,Glob"); // default
});

test("aggregateLensCosts sums per lens and folds verify+reconcile into panel-overhead", () => {
  const lensResults = [
    { lens: "spec", cost: 0.01 },
    { lens: "correctness", cost: 0.02 },
    { lens: "correctness", cost: 0.03 },
    { lens: "simplify", cost: null },
  ];
  const out = panel.aggregateLensCosts({ lensResults, verifyCost: 0.05, reconcileCost: 0.01 });
  const by = Object.fromEntries(out.map((e) => [e.lens, e.cost]));
  assert.equal(by.spec, 0.01);
  assert.ok(Math.abs(by.correctness - 0.05) < 1e-9, "same-lens chunks sum");
  assert.equal(by.simplify, 0, "an absent cost counts as zero, and the lens is still emitted");
  assert.ok(Math.abs(by["panel-overhead"] - 0.06) < 1e-9, "verify + reconcile fold into panel-overhead");
});

// ---------- chunkDiff (#65) ----------

// Build a diff segment for one file with `hunks` hunks of roughly `hunkLen` chars each.
function fileDiff(name, hunks, hunkLen) {
  const header = `diff --git a/${name} b/${name}\nindex 000..111 100644\n--- a/${name}\n+++ b/${name}\n`;
  let body = "";
  for (let h = 0; h < hunks; h++) {
    body += `@@ -${h * 10},3 +${h * 10},3 @@ ctx\n`;
    body += `+${"x".repeat(hunkLen)}\n`;
  }
  return header + body;
}

test("chunkDiff returns a single chunk when the diff is within the cap", () => {
  const diff = fileDiff("a.js", 1, 20);
  const { chunks, notes } = panel.chunkDiff(diff, 10_000);
  assert.deepEqual(chunks, [diff]);
  assert.deepEqual(notes, []);
});

test("chunkDiff packs multiple files into cap-sized chunks with no truncation", () => {
  const a = fileDiff("a.js", 1, 300);
  const b = fileDiff("b.js", 1, 300);
  const c = fileDiff("c.js", 1, 300);
  const cap = 500;
  const { chunks, notes } = panel.chunkDiff(a + b + c, cap);
  assert.ok(chunks.length >= 2, `expected packing into multiple chunks, got ${chunks.length}`);
  for (const ch of chunks) assert.ok(ch.length <= cap, `chunk over cap: ${ch.length}`);
  const joined = chunks.join("\n");
  for (const f of ["a.js", "b.js", "c.js"]) assert.match(joined, new RegExp(f));
  assert.deepEqual(notes, []);
});

test("chunkDiff splits one oversize file at hunk boundaries without truncating", () => {
  const big = fileDiff("big.js", 6, 150); // one file, several hunks, over the cap below
  const cap = 400;
  const { chunks, notes } = panel.chunkDiff(big, cap);
  assert.ok(chunks.length >= 2, "oversize file should split across chunks");
  for (const ch of chunks) assert.ok(ch.length <= cap, `chunk over cap: ${ch.length}`);
  assert.deepEqual(notes, [], "hunk-splitting alone must not truncate");
});

test("chunkDiff truncates only a single hunk that alone exceeds the cap, and notes it", () => {
  const huge = fileDiff("huge.js", 1, 2_000); // one hunk larger than the cap
  const cap = 300;
  const { chunks, notes } = panel.chunkDiff(huge, cap);
  assert.equal(chunks.length, 1);
  assert.match(chunks[0], /hunk truncated at 300 chars/);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /single diff hunk exceeded 300 chars/);
});

// #5: when one file splits across chunks, EVERY chunk carrying hunk bodies must name its
// file, or a lens reviewing a later chunk cannot attribute its finding to the right path.
test("chunkDiff keeps every split chunk self-describing with its file header (#5)", () => {
  const big = fileDiff("big.js", 6, 150); // one file, several hunks, over the cap below
  const cap = 400;
  const { chunks } = panel.chunkDiff(big, cap);
  assert.ok(chunks.length >= 2, "oversize file should split across chunks");
  for (const ch of chunks) {
    if (/@@ /.test(ch)) {
      assert.match(ch, /--- a\/big\.js/, "a chunk carrying hunk bodies must name its file");
    }
  }
});

// #5, truncation path: a later hunk that alone exceeds the cap is still truncated, but the
// truncated chunk must keep the file header so the finding stays attributable.
test("chunkDiff keeps the file header on a truncated later hunk (#5)", () => {
  const header = `diff --git a/g.js b/g.js\nindex 000..111 100644\n--- a/g.js\n+++ b/g.js\n`;
  const smallHunk = `@@ -1,3 +1,3 @@ a\n+small\n`;
  const hugeHunk = `@@ -50,3 +50,3 @@ b\n+${"y".repeat(2_000)}\n`; // alone larger than the cap
  const cap = 300;
  const { chunks, notes } = panel.chunkDiff(header + smallHunk + hugeHunk, cap);
  const truncated = chunks.find((c) => /hunk truncated at 300 chars/.test(c));
  assert.ok(truncated, "the oversize later hunk should be truncated");
  assert.match(truncated, /--- a\/g\.js/, "a truncated later hunk must still carry its file header");
  assert.equal(notes.length, 1);
  assert.match(notes[0], /single diff hunk exceeded 300 chars/);
});

// #6: two hunks truncated must yield ONE consolidated note, not the same sentence twice, so
// the COVERAGE WARNING banner and the report's notes array do not repeat it N times.
test("chunkDiff consolidates multiple truncations into one note (#6)", () => {
  const two = fileDiff("f1.js", 1, 2_000) + fileDiff("f2.js", 1, 2_000);
  const cap = 300;
  const { chunks, notes } = panel.chunkDiff(two, cap);
  assert.equal(notes.length, 1, `expected a single consolidated note, got ${notes.length}: ${JSON.stringify(notes)}`);
  assert.match(notes[0], /2 diff hunks exceeded 300 chars and were truncated/);
  // both truncated chunks still name their file (guards #5 on the truncation path too)
  const joined = chunks.join("\n");
  assert.match(joined, /--- a\/f1\.js/);
  assert.match(joined, /--- a\/f2\.js/);
});

// ---------- selectChunksByChurn (F1) ----------
const mkChunk = (path, plus, minus) =>
  [`diff --git a/${path} b/${path}`, "@@ -1 +1 @@",
   ...Array(plus).fill("+add"), ...Array(minus).fill("-del")].join("\n");

test("selectChunksByChurn returns all chunks when maxChunks is unset or >= count", () => {
  const cs = [mkChunk("a", 1, 0), mkChunk("b", 2, 0)];
  assert.deepEqual(panel.selectChunksByChurn(cs, undefined), { reviewed: cs, deferredFiles: [] });
  assert.deepEqual(panel.selectChunksByChurn(cs, 5), { reviewed: cs, deferredFiles: [] });
});

test("selectChunksByChurn keeps the highest-churn chunks and names the deferred files", () => {
  const a = mkChunk("a.js", 1, 0);   // churn 1
  const b = mkChunk("b.js", 5, 3);   // churn 8
  const c = mkChunk("c.js", 2, 0);   // churn 2
  const { reviewed, deferredFiles } = panel.selectChunksByChurn([a, b, c], 2);
  assert.deepEqual(reviewed, [b, c]);         // top-2 by churn, original order preserved
  assert.deepEqual(deferredFiles, ["a.js"]);
});

test("selectChunksByChurn does not count +++/--- headers as churn", () => {
  // a has a real +/- pair (churn 2); b is header-only (churn 0) → a wins.
  const a = ["diff --git a/a b/a", "+++ b/a", "--- a/a", "@@", "+x", "-y"].join("\n");
  const b = ["diff --git a/b b/b", "+++ b/b", "--- a/b", "@@"].join("\n");
  const { reviewed, deferredFiles } = panel.selectChunksByChurn([a, b], 1);
  assert.deepEqual(reviewed, [a]);
  assert.deepEqual(deferredFiles, ["b"]);
});

// ---------- buildLensJobs (F5) ----------

test("buildLensJobs runs the spec lens once over the whole diff, others per chunk", () => {
  const jobs = panel.buildLensJobs({
    lenses: [{ key: "spec", wantsSpec: true }, { key: "correctness", wantsSpec: false }],
    reviewedChunks: ["chunkA", "chunkB"],
    crossModel: false,
  });
  const spec = jobs.filter((j) => j.lensKey === "spec");
  const corr = jobs.filter((j) => j.lensKey === "correctness");
  assert.equal(spec.length, 1);
  assert.equal(spec[0].scope, "full-diff");
  assert.equal(corr.length, 2); // one per reviewed chunk
});

// ---------- end-to-end against a stubbed claude CLI ----------

test("panel end-to-end: lenses find, verifier confirms, dedup collapses, report on stdout", () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
  writeFileSync(join(repo, "spec.md"), "# Spec\nThe module must export 2.\n");
  commitAll(repo, "base");
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 3;\n"); // the diff under review

  const bin = makeFakeBin(
    "claude",
    `
const prompt = process.argv[process.argv.length - 1];
let out;
if (prompt.includes("You are one lens")) {
  out = { findings: [{ file: "src/a.js", line: 1, claim: "exports 3 where the spec requires 2", severity: "high", measuredAgainst: "the spec" }] };
} else if (prompt.includes("adversarial verifier")) {
  out = { verified: true, verification: "read src/a.js; the claim stands" };
} else {
  out = { summary: "One confirmed high-severity spec deviation." };
}
process.stdout.write(JSON.stringify({ is_error: false, structured_output: out }));
`
  );

  const res = runPanel({ scope: { ref: "HEAD" }, specPath: "spec.md" }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const report = JSON.parse(res.stdout);
  // three lenses reported the identical claim -> dedup collapses to one
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].verified, true);
  assert.equal(report.findings[0].severity, "high");
  assert.match(report.findings[0].verification, /also reported by/);
  assert.ok(report.summary.length > 0);
});

// A fake claude for the multi-chunk fan-out test: it attributes one finding to each file
// present in ITS chunk's diff, tagging the finding with the chunk's file signature so the
// test can count how many distinct chunks were reviewed. A chunk that carries hunk bodies
// but no "diff --git" file header (the #5 failure mode) yields an UNATTRIBUTED finding.
const multiChunkClaude = `
const prompt = process.argv[process.argv.length - 1];
let out;
if (prompt.includes("You are one lens")) {
  const i = prompt.indexOf("## Diff");
  const diff = i >= 0 ? prompt.slice(i) : "";
  const files = [...diff.matchAll(/diff --git a\\/(\\S+) b\\//g)].map((m) => m[1]);
  if (files.length) {
    const sig = files.join("+");
    out = { findings: files.map((f) => ({
      file: f, line: 1,
      claim: "finding in " + f + " chunk<" + sig + ">",
      severity: "medium", measuredAgainst: "repo convention",
    })) };
  } else if (/@@ /.test(diff)) {
    out = { findings: [{ file: "UNATTRIBUTED", line: 1, claim: "orphan hunk with no file header", severity: "medium", measuredAgainst: "repo convention" }] };
  } else {
    out = { findings: [] };
  }
} else if (prompt.includes("adversarial verifier")) {
  out = { verified: true, verification: "confirmed" };
} else {
  out = { summary: "multi-chunk fan-out summary." };
}
process.stdout.write(JSON.stringify({ is_error: false, structured_output: out }));
`;

// #4: exercise main()'s diffChunks fan-out, its totalClaudeLensJobs guard, and cross-chunk
// finding flattening in their n>1 form. The diff is many files, each well under the cap but
// together over it, so whole-file packing yields >=2 chunks with no single-hunk truncation.
test("panel fans out over a multi-chunk diff: all findings merge, correctly attributed, no coverage warning (#4)", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  const names = ["f1.js", "f2.js", "f3.js", "f4.js"];
  for (const n of names) writeFileSync(join(repo, "src", n), "// base\n");
  commitAll(repo, "base");
  // Each file's diff is well under DIFF_CHAR_CAP (60k); together they exceed it.
  for (const n of names) writeFileSync(join(repo, "src", n), "// x\n".repeat(3_800));

  const bin = makeFakeBin("claude", multiChunkClaude);
  const res = runPanel({ scope: { ref: "HEAD" }, lenses: ["correctness"] }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const report = JSON.parse(res.stdout);

  // (a) more than one chunk was actually reviewed
  const sigs = new Set(report.findings.map((f) => (f.claim.match(/chunk<([^>]*)>/) || [])[1]));
  assert.ok(sigs.size >= 2, `expected >=2 chunks reviewed, got ${sigs.size}: ${[...sigs]}`);

  // (b) fully chunked, so no coverage reduction is disclosed anywhere
  assert.doesNotMatch(report.summary, /COVERAGE WARNING/);
  assert.ok(!report.notes.some((n) => /truncat/i.test(n)), `unexpected truncation note: ${JSON.stringify(report.notes)}`);

  // (c) findings from every chunk reached the merged report, each attributed to its own file
  const foundFiles = new Set(report.findings.map((f) => f.file));
  assert.ok(!foundFiles.has("UNATTRIBUTED"), "every reviewed chunk must name its file");
  for (const n of names) assert.ok(foundFiles.has("src/" + n), `missing finding for src/${n}`);
  for (const f of report.findings) assert.ok(f.claim.includes(f.file), `finding misattributed: ${JSON.stringify(f)}`);
});

test("panel caps stage-1 fan-out at maxChunks and discloses the deferred chunks (F1)", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  const names = ["f1.js", "f2.js", "f3.js", "f4.js"];
  for (const n of names) writeFileSync(join(repo, "src", n), "// base\n");
  commitAll(repo, "base");
  for (const n of names) writeFileSync(join(repo, "src", n), "// x\n".repeat(3_800));

  const bin = makeFakeBin("claude", multiChunkClaude);
  const res = runPanel({ scope: { ref: "HEAD" }, lenses: ["correctness"], maxChunks: 1 }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const report = JSON.parse(res.stdout);

  // A Frontier coverage warning is disclosed in both the summary and the notes.
  assert.match(report.summary, /COVERAGE WARNING[\s\S]*Frontier: reviewed the 1 highest-churn chunks of/);
  const frontier = report.notes.find((n) => n.startsWith("Frontier: reviewed"));
  assert.ok(frontier, `expected a Frontier note, got ${JSON.stringify(report.notes)}`);
  assert.match(frontier, /deferred chunks touching: .*src\//);
});

test("panel exits 1 when every lens reviewer fails (unusable CLI output)", () => {
  const repo = makeRepo();
  writeFileSync(join(repo, "spec.md"), "# Spec\n");
  commitAll(repo, "base");

  const bin = makeFakeBin("claude", `process.stdout.write("this is not json");`);
  const res = runPanel({ scope: { ref: "HEAD" }, specPath: "spec.md" }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /all lens reviewers failed/);
});

// A fake claude that answers every stage and reports back what its prompt contained.
const echoingClaude = `
const prompt = process.argv[process.argv.length - 1];
let out;
if (prompt.includes("You are one lens")) {
  out = { findings: [{
    file: "src/a.js", line: 1,
    claim: prompt.includes("CUSTOM-CHARTER-TOKEN") ? "custom charter reached the lens" : "built-in charter only",
    severity: "critical",
    measuredAgainst: prompt.includes("## Spec") ? "the spec" : "repo convention",
  }] };
} else if (prompt.includes("adversarial verifier")) {
  out = { verified: true, verification: "read the file; the claim stands" };
} else {
  out = { summary: "one confirmed finding." };
}
process.stdout.write(JSON.stringify({ is_error: false, structured_output: out }));
`;

test("scope {paths} reviews a file list with no spec and no diff", () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
  commitAll(repo, "base");

  const bin = makeFakeBin("claude", echoingClaude);
  const res = runPanel({ scope: { paths: ["src/a.js"] }, lenses: ["correctness"] }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const report = JSON.parse(res.stdout);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].severity, "critical");
  // no specPath given -> no spec block reached the lens prompt
  assert.equal(report.findings[0].measuredAgainst, "repo convention");
});

test("a custom {key, charter} lens runs alongside a built-in key", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
  commitAll(repo, "base");

  const bin = makeFakeBin("claude", echoingClaude);
  const res = runPanel(
    { scope: { paths: ["src/a.js"] }, lenses: [{ key: "conventions", charter: "CUSTOM-CHARTER-TOKEN: check repo conventions." }] },
    { cwd: repo, binDirs: [bin] }
  );
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const report = JSON.parse(res.stdout);
  assert.equal(report.findings[0].claim, "custom charter reached the lens");
  assert.equal(report.findings[0].lens, "conventions");
});

test("scope rejects carrying both ref and paths", () => {
  const repo = makeRepo();
  const res = runPanel({ scope: { ref: "HEAD", paths: ["a.js"] } }, { cwd: repo });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /exactly one of ref .* or paths/);
});

test("scope rejects carrying neither ref nor paths", () => {
  const repo = makeRepo();
  const res = runPanel({ scope: {} }, { cwd: repo });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /exactly one of ref .* or paths/);
});

test("the spec lens is unselectable without a specPath", () => {
  const repo = makeRepo();
  const res = runPanel({ scope: { ref: "HEAD" }, lenses: ["spec"] }, { cwd: repo });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /"spec" lens requires args\.specPath/);
});

test("an explicit lens list naming spec without a specPath still fails, even beside other lenses", () => {
  const repo = makeRepo();
  const res = runPanel({ scope: { paths: ["a.js"] }, lenses: ["correctness", "spec"] }, { cwd: repo });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /"spec" lens requires args\.specPath/);
});

test("with lenses omitted and no specPath, the spec lens is dropped and the other built-ins run", () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
  commitAll(repo, "base");

  const bin = makeFakeBin("claude", echoingClaude);
  const res = runPanel({ scope: { paths: ["src/a.js"] } }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const report = JSON.parse(res.stdout);
  // Signal the drop off the report's own coverage note (not a per-lens stderr line, which F6 removed):
  // the spec lens is disclosed as dropped, and the surviving built-ins still produced the finding.
  assert.ok(
    report.notes.some((n) => /spec lens skipped: no specPath given/.test(n)),
    `expected the spec-drop note in report.notes, got ${JSON.stringify(report.notes)}`,
  );
  assert.equal(report.findings.length, 1);
});

// A fake claude whose summarizer reports back the panel notes its prompt carried.
const noteEchoingClaude = `
const prompt = process.argv[process.argv.length - 1];
let out;
if (prompt.includes("You are one lens")) {
  out = { findings: [{ file: "src/a.js", line: 1, claim: "a finding", severity: "low", measuredAgainst: "repo convention" }] };
} else if (prompt.includes("adversarial verifier")) {
  out = { verified: true, verification: "read the file; the claim stands" };
} else {
  const m = prompt.match(/Panel notes to mention: (.*)/);
  out = { summary: m ? "notes reaching the summary: " + m[1] : "no notes reached the summarizer" };
}
process.stdout.write(JSON.stringify({ is_error: false, structured_output: out }));
`;

test("dropping the spec lens from a defaulted set is disclosed as a note that reaches the summary", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
  commitAll(repo, "base");

  const bin = makeFakeBin("claude", noteEchoingClaude);
  const res = runPanel({ scope: { paths: ["src/a.js"] } }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const report = JSON.parse(res.stdout);
  assert.match(report.summary, /spec lens skipped: no specPath given/);
});

// A fake claude whose lens reports no line at all, and whose verifier reports back
// whether a line reached its prompt.
const linelessClaude = `
const prompt = process.argv[process.argv.length - 1];
let out;
if (prompt.includes("You are one lens")) {
  out = { findings: [{ file: "src/a.js", claim: "no line reported", severity: "medium", measuredAgainst: "repo convention" }] };
} else if (prompt.includes("adversarial verifier")) {
  // Only the prompt's own "file:" line may carry a line number; the spliced
  // red-team charter must not be able to decide this assertion.
  const fileLine = (prompt.match(/^\\s*file: .*$/m) || [""])[0];
  out = { verified: true, verification: fileLine.includes("(line") ? "a line reached the verifier" : "no line reached the verifier" };
} else {
  out = { summary: "one confirmed finding." };
}
process.stdout.write(JSON.stringify({ is_error: false, structured_output: out }));
`;

test("a truncated diff is disclosed in the panel's own output, not only in the reviewer prompts", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "// base\n");
  commitAll(repo, "base");
  // Well past DIFF_CHAR_CAP, so the reviewers see a sample of this diff, not all of it.
  writeFileSync(join(repo, "src", "a.js"), "// x\n".repeat(30_000));

  const bin = makeFakeBin("claude", echoingClaude);
  const res = runPanel({ scope: { ref: "HEAD" }, lenses: ["correctness"] }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const report = JSON.parse(res.stdout);
  // The stubbed reconciler returns its own summary, so a disclosure that depends on the
  // reconciler repeating a note would be missing here. This fixture's whole diff is one
  // file changed in one hunk, so chunking alone can't help — it's the one path chunkDiff
  // still truncates.
  assert.match(report.summary, /COVERAGE WARNING/);
  assert.match(report.summary, /a single diff hunk exceeded 60000 chars and was truncated/);
  assert.ok(Array.isArray(report.notes), "the panel's notes must reach the caller as a field");
  assert.ok(
    report.notes.some((n) => /a single diff hunk exceeded 60000 chars and was truncated/.test(n)),
    `notes did not carry the truncation: ${JSON.stringify(report.notes)}`
  );
  assert.match(res.stderr, /a single diff hunk exceeded 60000 chars and was truncated/);
});

test("an untruncated panel run carries no coverage warning", () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "// base\n");
  commitAll(repo, "base");
  writeFileSync(join(repo, "src", "a.js"), "// changed\n");

  const bin = makeFakeBin("claude", echoingClaude);
  const res = runPanel({ scope: { ref: "HEAD" }, lenses: ["correctness"] }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const report = JSON.parse(res.stdout);
  assert.doesNotMatch(report.summary, /COVERAGE WARNING/);
});

test("the red-team charter reaches the verifier with its plugin-root pointers resolved", () => {
  const charter = panel.loadRedTeamCharter();
  assert.ok(charter, "the shipped red-team charter must be readable");
  assert.ok(
    !charter.includes("CLAUDE_PLUGIN_ROOT"),
    "the charter must carry no unresolved ${CLAUDE_PLUGIN_ROOT} placeholder"
  );
  // The pointers it carries have to name a path that exists from where the verifier runs.
  const pluginRoot = join(here, "..", "..");
  for (const ref of ["references/findings.md", "references/output.md"])
    assert.ok(
      charter.includes(`${pluginRoot}/${ref}`),
      `the charter must point at the resolved ${ref}`
    );
});

test("a finding with no integer line round-trips as line: null, and no line reaches the verifier", () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
  commitAll(repo, "base");

  const bin = makeFakeBin("claude", linelessClaude);
  const res = runPanel({ scope: { paths: ["src/a.js"] }, lenses: ["correctness"] }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const report = JSON.parse(res.stdout);
  assert.ok("line" in report.findings[0], "the line key is emitted, per references/findings.md");
  assert.equal(report.findings[0].line, null);
  assert.equal(report.findings[0].verification, "no line reached the verifier");
});

// F49/#89: stage 2's per-finding verification has been capped at VERIFY_CONCURRENCY since it was
// written, while stage 1 passed `lensJobs.length` as its own limit — so a large branch review, the
// case chunking was added to serve, spawned the most processes. The two stage-1 concurrency tests
// split the work. The structural one below carries the verdict, because it observes the limit
// stage 1 hands its limiter. This one covers the failure that assertion cannot see — a correct
// limit that is not honoured — by watching the processes themselves: each fake lens blocks until
// one more than the cap has started, so an uncapped run releases all eight at once. Its barrier is
// still bounded by wall clock, so a badly staggered uncapped run can outlast it; that residual is
// why this test is the second one and not the verdict.
test("stage 1 caps concurrent lens subprocesses instead of spawning one per job", () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
  commitAll(repo, "base");
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 3;\n"); // the diff under review

  const eventLog = join(makeTempDir("devcycle-lens-conc-"), "events.log");
  const bin = makeFakeBin(
    "claude",
    `
const fs = require("node:fs");
const prompt = process.argv[process.argv.length - 1];
if (prompt.includes("You are one lens")) {
  // Small O_APPEND writes are atomic, so the file's line order IS the event order.
  fs.appendFileSync(${JSON.stringify(eventLog)}, "S\\n");
  // Block until one more than the cap has started, or a bounded deadline passes. Uncapped, the
  // fifth start appears and every process releases at once, recording a peak of 8. Capped, no
  // process can ever observe a fifth. The deadline bounds only the passing path's duration.
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const started = fs.readFileSync(${JSON.stringify(eventLog)}, "utf8").split("S").length - 1;
    if (started >= 5) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
  fs.appendFileSync(${JSON.stringify(eventLog)}, "E\\n");
  process.stdout.write(JSON.stringify({ is_error: false, structured_output: { findings: [] } }));
} else {
  process.stdout.write(JSON.stringify({ is_error: false, structured_output: { summary: "no findings" } }));
}
`
  );

  const lenses = Array.from({ length: 8 }, (_, i) => ({ key: `l${i}`, charter: `Charter ${i}.` }));
  const res = runPanel({ scope: { ref: "HEAD" }, lenses }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);

  const events = readFileSync(eventLog, "utf8").trim().split("\n");
  assert.equal(events.filter((e) => e === "S").length, 8, "every lens still runs — a cap is not a drop");

  let live = 0;
  let peak = 0;
  for (const e of events) {
    live += e === "S" ? 1 : -1;
    if (live > peak) peak = live;
  }
  assert.ok(peak <= 4, `stage 1 peaked at ${peak} concurrent lens processes; the cap is 4`);
  assert.equal(panel.LENS_CONCURRENCY, 4, "the cap is the VERIFY_CONCURRENCY value it follows");
});

// #89 — the barrier test above infers concurrency from process timing, so an uncapped fan-out that
// happens to serialize under CI contention can false-pass it. This test is the deterministic
// verdict, and it observes the limit rather than a report of it: `mapLimit` logs the limit argument
// it was handed, so the number scraped here is the one stage 1 actually passed its limiter, not one
// the call site prints beside it. Both job counts are read before either is asserted, so a limit
// that tracks the job count — #89's regression — shows up as two rows that differ from each other
// as well as from LENS_CONCURRENCY. No timing is involved anywhere.
test("stage 1 hands its limiter LENS_CONCURRENCY, independent of the job count (F49)", () => {
  const limitFor = (lensCount) => {
    const repo = makeRepo();
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
    commitAll(repo, "base");
    writeFileSync(join(repo, "src", "a.js"), "module.exports = 3;\n");
    const bin = makeFakeBin("claude", `
process.stdout.write(JSON.stringify({ is_error: false, structured_output: { findings: [], summary: "none" } }));
`);
    const lenses = Array.from({ length: lensCount }, (_, i) => ({ key: `l${i}`, charter: `Charter ${i}.` }));
    const res = runPanel({ scope: { ref: "HEAD" }, lenses }, { cwd: repo, binDirs: [bin] });
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    const m = res.stderr.match(/stage 1: .*job\(s\), cap (\d+)/);
    assert.ok(m, `stage 1's limiter did not report its limit; stderr: ${res.stderr}`);
    return Number(m[1]);
  };
  const observed = [8, 3].map((jobCount) => [jobCount, limitFor(jobCount)]);
  assert.deepEqual(
    observed,
    [[8, panel.LENS_CONCURRENCY], [3, panel.LENS_CONCURRENCY]],
    "each [job count, limit] row must carry LENS_CONCURRENCY; the limit must not track the job count",
  );
});

// ---------- §4 engine fixes ----------

// #189 — a null payload and a non-array `findings` each degrade to a note; the panel survives.
test("malformed lens envelopes (null and non-array) degrade to notes; the panel survives (#189)", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
  writeFileSync(join(repo, "spec.md"), "# Spec\nThe module must export 2.\n");
  commitAll(repo, "base");
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 3;\n");
  const bin = makeFakeBin("claude", `
const prompt = process.argv[process.argv.length - 1];
let out;
if (prompt.includes("You are one lens")) {
  if (prompt.includes("Correctness and security")) out = null;              // agent-cli rejects a null payload as non-object; surfaces as a lens-failed note
  else if (prompt.includes("Simplification")) out = { findings: "nope" };   // malformed: non-array findings
  else out = { findings: [{ file: "src/a.js", line: 1, claim: "exports 3 not 2", severity: "high", measuredAgainst: "the spec" }] };
} else if (prompt.includes("adversarial verifier")) out = { verified: true, verification: "stands" };
else out = { summary: "one finding" };
process.stdout.write(JSON.stringify({ is_error: false, structured_output: out }));
`);
  const res = runPanel({ scope: { ref: "HEAD" }, specPath: "spec.md" }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `panel must survive malformed envelopes; stderr: ${res.stderr}`);
  const report = JSON.parse(res.stdout);
  assert.equal(report.findings.length, 1, "the one healthy lens's finding survives");
  assert.ok(report.notes.filter((n) => /malformed|non-object structured output/.test(n)).length >= 2, `expected two malformed notes, got ${JSON.stringify(report.notes)}`);
});

// #190 — a lens strength surfaces in its own channel, unranked and unverified.
test("a lens strength surfaces in its own channel, unranked and unverified (#190)", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
  commitAll(repo, "base");
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 2;\n");
  const bin = makeFakeBin("claude", `
const prompt = process.argv[process.argv.length - 1];
let out;
if (prompt.includes("You are one lens")) {
  if (prompt.includes("Correctness and security")) {
    out = {
      findings: [{ file: "src/a.js", line: 1, claim: "a defect", severity: "low", measuredAgainst: "repo convention" }],
      strengths: [{ file: "src/a.js", line: 1, claim: "clean single-export module", measuredAgainst: "repo convention" }],
    };
  } else out = { findings: [] };
} else if (prompt.includes("adversarial verifier")) out = { verified: true, verification: "stands" };
else out = { summary: "ok" };
process.stdout.write(JSON.stringify({ is_error: false, structured_output: out }));
`);
  const res = runPanel({ scope: { ref: "HEAD" } }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.strengths.length, 1, "strength surfaces in its own array");
  assert.equal(report.strengths[0].claim, "clean single-export module");
  assert.ok(!("verified" in report.strengths[0]), "strengths are not verified");
  assert.ok(!("severity" in report.strengths[0]), "strengths carry no severity");
  assert.ok(report.findings.every((f) => f.claim !== "clean single-export module"), "strength is not in findings");
});

// #191 — the adversarial verifier is dispatched with Bash in its --tools.
test("the adversarial verifier is dispatched with Bash (#191)", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
  commitAll(repo, "base");
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 2;\n");
  const bin = makeFakeBin("claude", `
const prompt = process.argv[process.argv.length - 1];
const toolsArg = process.argv.find((a) => a.startsWith("--tools=")) || "";
let out;
if (prompt.includes("You are one lens")) {
  out = prompt.includes("Correctness and security")
    ? { findings: [{ file: "src/a.js", line: 1, claim: "a defect", severity: "medium", measuredAgainst: "repo convention", needsExecution: true }] }
    : { findings: [] };
} else if (prompt.includes("adversarial verifier")) {
  out = { verified: toolsArg.includes("Bash"), verification: "tools=" + toolsArg };
} else out = { summary: "ok" };
process.stdout.write(JSON.stringify({ is_error: false, structured_output: out }));
`);
  const res = runPanel({ scope: { ref: "HEAD" } }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].verified, true, `verifier must be dispatched with Bash; got ${report.findings[0].verification}`);
});

// #192 — the spec reaches only the spec lens.
test("the spec reaches only the spec lens, not correctness or simplify (#192)", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
  writeFileSync(join(repo, "spec.md"), "# Spec\nSPECMARKER_UNIQUE must hold.\n");
  commitAll(repo, "base");
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 2;\n");
  const bin = makeFakeBin("claude", `
const prompt = process.argv[process.argv.length - 1];
let out;
if (prompt.includes("You are one lens")) {
  const sawSpec = prompt.includes("SPECMARKER_UNIQUE");
  let key = "other";
  if (prompt.includes("Spec compliance")) key = "spec";
  else if (prompt.includes("Correctness and security")) key = "correctness";
  else if (prompt.includes("Simplification")) key = "simplify";
  out = { findings: [{ file: "src/a.js", line: 1, claim: key + ":sawSpec=" + sawSpec, severity: "low", measuredAgainst: "the spec" }] };
} else if (prompt.includes("adversarial verifier")) out = { verified: false, verification: "n/a" };
else out = { summary: "ok" };
process.stdout.write(JSON.stringify({ is_error: false, structured_output: out }));
`);
  const res = runPanel({ scope: { ref: "HEAD" }, specPath: "spec.md" }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  const claims = report.findings.map((f) => f.claim);
  assert.ok(claims.includes("spec:sawSpec=true"), `spec lens should see the spec; claims=${JSON.stringify(claims)}`);
  assert.ok(claims.includes("correctness:sawSpec=false"), `correctness must NOT see the spec; claims=${JSON.stringify(claims)}`);
  assert.ok(claims.includes("simplify:sawSpec=false"), `simplify must NOT see the spec; claims=${JSON.stringify(claims)}`);
});

test("panel emits costByLens with a per-lens sum and a panel-overhead entry", () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
  commitAll(repo, "base");
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 3;\n");
  const bin = makeFakeBin(
    "claude",
    `
const prompt = process.argv[process.argv.length - 1];
let out;
if (prompt.includes("adversarial verifier")) out = { verified: true, verification: "ok" };
else if (prompt.includes("You are one lens")) out = { findings: [{ file: "src/a.js", line: 1, claim: "x", severity: "low", measuredAgainst: "conv" }], strengths: [] };
else out = { summary: "done" };
process.stdout.write(JSON.stringify({ is_error: false, structured_output: out, total_cost_usd: 0.01 }));`
  );
  const res = runPanel({ scope: { ref: "HEAD" }, lenses: ["correctness"] }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const report = JSON.parse(res.stdout);
  assert.ok(Array.isArray(report.costByLens), "costByLens is present");
  assert.ok(report.costByLens.some((e) => e.lens === "correctness"), "the correctness lens has a cost row");
  assert.ok(report.costByLens.some((e) => e.lens === "panel-overhead"), "a panel-overhead row is present");
});

// #192 follow-up — the spec reaches the BUILT-IN spec lens only. A caller-supplied
// { key, charter } lens defaults wantsSpec=false regardless of its key, so a custom
// lens keyed "spec" does not receive the spec (opting in is out of scope, per the design).
test("a caller-supplied lens keyed \"spec\" does not receive the spec; only the built-in spec lens does (#192)", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
  writeFileSync(join(repo, "spec.md"), "# Spec\nSPECMARKER_UNIQUE must hold.\n");
  commitAll(repo, "base");
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 2;\n");
  const bin = makeFakeBin("claude", `
const prompt = process.argv[process.argv.length - 1];
let out;
if (prompt.includes("You are one lens")) {
  const sawSpec = prompt.includes("SPECMARKER_UNIQUE");
  const key = prompt.includes("CUSTOMSPECLENS_MARKER") ? "custom-spec" : "other";
  out = { findings: [{ file: "src/a.js", line: 1, claim: key + ":sawSpec=" + sawSpec, severity: "low", measuredAgainst: "the spec" }] };
} else if (prompt.includes("adversarial verifier")) out = { verified: false, verification: "n/a" };
else out = { summary: "ok" };
process.stdout.write(JSON.stringify({ is_error: false, structured_output: out }));
`);
  const res = runPanel(
    { scope: { ref: "HEAD" }, specPath: "spec.md", lenses: [{ key: "spec", charter: "CUSTOMSPECLENS_MARKER: audit against the spec" }] },
    { cwd: repo, binDirs: [bin] },
  );
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  const claims = report.findings.map((f) => f.claim);
  assert.ok(
    claims.includes("custom-spec:sawSpec=false"),
    `a caller-supplied lens keyed "spec" must NOT receive the spec; claims=${JSON.stringify(claims)}`,
  );
});

// Audit 2026-09-05 L2: scope.ref went to `git diff <ref>` unvalidated, so a dash-prefixed ref was
// read by git as an option (`--output=<file>` writes that file). The panel has no injection point
// for git, so the shim is a PATH-level fake that logs its argv and delegates to the real binary.
const REAL_GIT = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
function loggingGit(logPath) {
  return makeFakeBin(
    "git",
    `
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(process.argv.slice(2)) + "\\n");
const r = require("node:child_process").spawnSync(${JSON.stringify(REAL_GIT)}, process.argv.slice(2), { stdio: "inherit" });
process.exit(r.status ?? 1);
`
  );
}

test("a dash-prefixed scope.ref is rejected before any git runs", () => {
  const repo = makeRepo();
  const log = join(makeTempDir("devcycle-panel-git-"), "git-argv.log");
  const claude = makeFakeBin("claude", `process.stdout.write(JSON.stringify({ is_error: false, structured_output: { findings: [] } }));`);
  const res = runPanel({ scope: { ref: "--output=/tmp/devcycle-panel-should-not-exist" } }, { cwd: repo, binDirs: [claude, loggingGit(log)] });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /args\.scope\.ref must not start with "-"/);
  assert.ok(!existsSync(log), "no git call may run before the ref is validated");
});

test("both diff calls pass --end-of-options immediately before the ref", { skip: process.platform === "win32" && "POSIX only: a PATH-level fake git, which a bare git spawn finds only as a script file; Windows runs git.exe only" }, () => {
  const repo = makeRepo();
  writeFileSync(join(repo, "a.js"), "module.exports = 1;\n");
  commitAll(repo, "base");
  writeFileSync(join(repo, "a.js"), "module.exports = 2;\n");
  const log = join(makeTempDir("devcycle-panel-git-"), "git-argv.log");
  const claude = makeFakeBin("claude", `process.stdout.write(JSON.stringify({ is_error: false, structured_output: { findings: [] } }));`);
  const res = runPanel({ scope: { ref: "HEAD" } }, { cwd: repo, binDirs: [claude, loggingGit(log)] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const diffCalls = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((a) => a[0] === "diff");
  assert.equal(diffCalls.length, 2, `expected the full diff and the --name-only diff, got ${JSON.stringify(diffCalls)}`);
  for (const argv of diffCalls) {
    assert.equal(argv[argv.length - 2], "--end-of-options", `--end-of-options must directly precede the ref: ${argv.join(" ")}`);
    assert.equal(argv[argv.length - 1], "HEAD");
  }
});

// Belt and braces beside agent-cli's non-object rejection: a summary read never dereferences a
// null value even if a future envelope shape slips one through.
test("the reconciler falls back to the built-in summary when the summary agent returns no object", () => {
  const repo = makeRepo();
  writeFileSync(join(repo, "a.js"), "module.exports = 1;\n");
  commitAll(repo, "base");
  writeFileSync(join(repo, "a.js"), "module.exports = 2;\n");
  const claude = makeFakeBin(
    "claude",
    `
const prompt = process.argv[process.argv.length - 1];
let out;
if (prompt.includes("You are one lens")) out = { findings: [{ file: "a.js", line: 1, claim: "exports 2", severity: "low", measuredAgainst: "the spec" }] };
else if (prompt.includes("adversarial verifier")) out = { verified: true, verification: "read a.js" };
else out = null;
process.stdout.write(JSON.stringify({ is_error: false, structured_output: out }));
`
  );
  const res = runPanel({ scope: { ref: "HEAD" } }, { cwd: repo, binDirs: [claude] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const report = JSON.parse(res.stdout);
  assert.ok(report.summary.length > 0, "a fallback summary must be produced, not a crash");
});

// ---------- result files (resultDir) ----------

const ROUND_DIR = ".devcycle/review/round-1";

// A diff under review, and a fake claude that appends one line per lens or verifier call to a log.
// `lensBody` runs for a lens call with `lens` (the charter's first word), and may exit non-zero.
function resultDirFixture(lensBody = "") {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
  commitAll(repo, "base");
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 3;\n");
  const callLog = join(makeTempDir("devcycle-panel-calls-"), "calls.log");
  const bin = makeFakeBin("claude", `
const fs = require("node:fs");
const path = require("node:path");
const prompt = process.argv[process.argv.length - 1];
const reply = (out) => process.stdout.write(JSON.stringify({ is_error: false, total_cost_usd: 0.5, structured_output: out }));
const lensMatch = prompt.match(/Your single lens:\\n(\\w+)/);
if (prompt.includes("You are one lens")) {
  const lens = lensMatch[1];
  fs.appendFileSync(${JSON.stringify(callLog)}, "lens " + lens + "\\n");
  ${lensBody}
  reply({ findings: [{ file: "src/a.js", line: 1, claim: "wrong value seen by " + lens, severity: "high", measuredAgainst: "the spec" }], strengths: [] });
} else if (prompt.includes("adversarial verifier")) {
  fs.appendFileSync(${JSON.stringify(callLog)}, "verify\\n");
  reply({ verified: true, verification: "read src/a.js" });
} else {
  reply({ summary: "summary" });
}
`);
  const calls = () => (existsSync(callLog) ? readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean) : []);
  return { repo, bin, callLog, calls };
}

const threeLenses = ["alpha", "beta", "gamma"].map((key) => ({ key, charter: `${key} review.` }));

test("with no resultDir the panel writes nothing", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const { repo, bin } = resultDirFixture();
  const res = runPanel({ scope: { ref: "HEAD" }, lenses: threeLenses }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.equal(existsSync(join(repo, ".devcycle")), false);
});

test("a lens's result file lands as the lens resolves, not when the panel ends", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  // gamma waits for alpha's and beta's files, so it can only pass while the panel is still running.
  const { repo, bin, calls } = resultDirFixture(`
  if (lens === "gamma") {
    const dir = path.join(process.cwd(), ${JSON.stringify(ROUND_DIR)});
    const deadline = Date.now() + 5000;
    while (!(fs.existsSync(path.join(dir, "alpha.json")) && fs.existsSync(path.join(dir, "beta.json")))) {
      if (Date.now() > deadline) process.exit(1);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }`);
  const args = { scope: { ref: "HEAD" }, lenses: threeLenses, resultDir: ROUND_DIR };
  const res = runPanel(args, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.deepEqual(JSON.parse(res.stdout).notes, []);
  for (const key of ["alpha", "beta", "gamma"]) assert.ok(existsSync(join(repo, ROUND_DIR, `${key}.json`)), key);
  assert.equal(calls().filter((c) => c === "lens gamma").length, 1, "gamma passed its barrier on the first attempt");
});

test("a rerun over the same directory runs only the lens with no result file", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  // The two-attempt retry means gamma fails twice in the first run; the flag file lifts that.
  const { repo, bin, calls } = resultDirFixture(`
  if (lens === "gamma" && !fs.existsSync("gamma-may-pass")) process.exit(1);`);
  const args = { scope: { ref: "HEAD" }, lenses: threeLenses, resultDir: ROUND_DIR };

  const first = runPanel(args, { cwd: repo, binDirs: [bin] });
  assert.equal(first.status, 0, `stderr: ${first.stderr}`);
  assert.ok(existsSync(join(repo, ROUND_DIR, "alpha.json")));
  assert.ok(existsSync(join(repo, ROUND_DIR, "beta.json")));
  assert.equal(existsSync(join(repo, ROUND_DIR, "gamma.json")), false, "a failed lens stores nothing");
  const before = calls();

  writeFileSync(join(repo, "gamma-may-pass"), "");
  const second = runPanel(args, { cwd: repo, binDirs: [bin] });
  assert.equal(second.status, 0, `stderr: ${second.stderr}`);
  const added = calls().slice(before.length);
  assert.deepEqual(added.filter((c) => c.startsWith("lens")), ["lens gamma"]);
  assert.equal(added.filter((c) => c === "verify").length, 1, "only gamma's new finding reaches a verifier");

  const report = JSON.parse(second.stdout);
  assert.deepEqual(report.findings.map((f) => f.lens).sort(), ["alpha", "beta", "gamma"]);
  assert.ok(report.findings.every((f) => f.verified && f.verification === "read src/a.js"));
  assert.ok(report.notes.includes(`resumed round: reused 2 of 3 lens job(s) from ${ROUND_DIR}`), JSON.stringify(report.notes));
  const cost = Object.fromEntries(report.costByLens.map((c) => [c.lens, c.cost]));
  assert.deepEqual([cost.alpha, cost.beta, cost.gamma], [0, 0, 0.5], "costByLens is this run's spend");
});

test("a finished round replays with no lens and no verifier, from its directory alone", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const { repo, bin, calls } = resultDirFixture();
  const first = runPanel({ scope: { ref: "HEAD" }, lenses: threeLenses, resultDir: ROUND_DIR }, { cwd: repo, binDirs: [bin] });
  assert.equal(first.status, 0, `stderr: ${first.stderr}`);
  const before = calls().length;

  const second = runPanel({ resultDir: ROUND_DIR }, { cwd: repo, binDirs: [bin] });
  assert.equal(second.status, 0, `stderr: ${second.stderr}`);
  assert.equal(calls().length, before, "nothing re-ran");
  assert.deepEqual(JSON.parse(second.stdout).findings, JSON.parse(first.stdout).findings);
  assert.equal(JSON.parse(readFileSync(join(repo, ROUND_DIR, "_args.json"), "utf8")).resultDir, undefined);
});

test("a directory with no saved arguments is a fatal error naming the file", () => {
  const { repo, bin } = resultDirFixture();
  const res = runPanel({ resultDir: ROUND_DIR }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /no saved arguments at \.devcycle\/review\/round-1\/_args\.json/);
});

test("a moved diff re-runs its lenses and verifiers instead of replaying them", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const { repo, bin, calls } = resultDirFixture();
  const args = { scope: { ref: "HEAD" }, lenses: threeLenses, resultDir: ROUND_DIR };
  assert.equal(runPanel(args, { cwd: repo, binDirs: [bin] }).status, 0);
  const before = calls().length;

  writeFileSync(join(repo, "src", "a.js"), "module.exports = 4;\n");
  const res = runPanel(args, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const added = calls().slice(before);
  assert.equal(added.filter((c) => c.startsWith("lens")).length, 3);
  assert.equal(added.filter((c) => c === "verify").length, 3);
});

test("a multi-chunk lens keeps its finished chunks and re-runs only the missing one", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  const names = ["f1.js", "f2.js", "f3.js", "f4.js"];
  for (const n of names) writeFileSync(join(repo, "src", n), "// base\n");
  commitAll(repo, "base");
  for (const n of names) writeFileSync(join(repo, "src", n), "// x\n".repeat(3_800));
  const callLog = join(makeTempDir("devcycle-panel-chunks-"), "calls.log");
  const bin = makeFakeBin("claude", `
const fs = require("node:fs");
const prompt = process.argv[process.argv.length - 1];
const reply = (out) => process.stdout.write(JSON.stringify({ is_error: false, structured_output: out }));
if (prompt.includes("You are one lens")) {
  const diff = prompt.slice(prompt.indexOf("## Diff"));
  const carriesF4 = diff.includes("diff --git a/src/f4.js");
  fs.appendFileSync(${JSON.stringify(callLog)}, (carriesF4 ? "f4" : "other") + "\\n");
  if (carriesF4 && !fs.existsSync("f4-may-pass")) process.exit(1);
  reply({ findings: [] });
} else {
  reply({ summary: "none" });
}
`);
  const args = { scope: { ref: "HEAD" }, lenses: [{ key: "alpha", charter: "alpha review." }], resultDir: ROUND_DIR };
  assert.equal(runPanel(args, { cwd: repo, binDirs: [bin] }).status, 0);
  const before = readFileSync(callLog, "utf8").trim().split("\n");
  assert.ok(before.includes("other"), "the fixture needs a chunk without f4");

  writeFileSync(join(repo, "f4-may-pass"), "");
  assert.equal(runPanel(args, { cwd: repo, binDirs: [bin] }).status, 0);
  const added = readFileSync(callLog, "utf8").trim().split("\n").slice(before.length);
  assert.deepEqual(added, ["f4"]);
});

test("a verifier that could not run stores no verdict, so the rerun retries only that finding", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const repo = makeRepo();
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 1;\n");
  commitAll(repo, "base");
  writeFileSync(join(repo, "src", "a.js"), "module.exports = 3;\n");
  const callLog = join(makeTempDir("devcycle-panel-verdicts-"), "calls.log");
  const bin = makeFakeBin("claude", `
const fs = require("node:fs");
const prompt = process.argv[process.argv.length - 1];
const reply = (out) => process.stdout.write(JSON.stringify({ is_error: false, structured_output: out }));
if (prompt.includes("You are one lens")) {
  reply({ findings: ["one", "two"].map((id) => ({ file: "src/a.js", claim: "finding " + id, severity: "high", measuredAgainst: "the spec" })) });
} else if (prompt.includes("adversarial verifier")) {
  const id = prompt.includes("finding two") ? "two" : "one";
  fs.appendFileSync(${JSON.stringify(callLog)}, id + "\\n");
  if (id === "two" && !fs.existsSync("two-may-pass")) process.exit(1);
  reply({ verified: true, verification: "checked " + id });
} else {
  reply({ summary: "summary" });
}
`);
  const args = { scope: { ref: "HEAD" }, lenses: [{ key: "alpha", charter: "alpha review." }], resultDir: ROUND_DIR };
  const first = runPanel(args, { cwd: repo, binDirs: [bin] });
  assert.equal(first.status, 0, `stderr: ${first.stderr}`);
  assert.equal(JSON.parse(first.stdout).findings.find((f) => f.claim === "finding two").verified, false);
  const before = readFileSync(callLog, "utf8").trim().split("\n").length;

  writeFileSync(join(repo, "two-may-pass"), "");
  const second = runPanel(args, { cwd: repo, binDirs: [bin] });
  assert.equal(second.status, 0, `stderr: ${second.stderr}`);
  assert.deepEqual(readFileSync(callLog, "utf8").trim().split("\n").slice(before), ["two"]);
  assert.ok(JSON.parse(second.stdout).findings.every((f) => f.verified));
});

test("resultDir outside .devcycle/review/ is rejected before anything is written", () => {
  const { repo, bin } = resultDirFixture();
  for (const resultDir of ["src", ".devcycle/review", ".devcycle/review/a/b", ".devcycle/review/../../src", ""]) {
    const res = runPanel({ scope: { ref: "HEAD" }, lenses: threeLenses, resultDir }, { cwd: repo, binDirs: [bin] });
    assert.equal(res.status, 1, JSON.stringify(resultDir));
    assert.match(res.stderr, /directly under \.devcycle\/review\//);
  }
  assert.equal(existsSync(join(repo, ".devcycle")), false);
});

test("a caller-supplied lens key cannot leave the result directory", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  assert.equal(panel.lensResultFile("../../escape"), "..%2F..%2Fescape.json");
  assert.equal(panel.lensResultFile(".."), "...json");
  const { repo, bin } = resultDirFixture();
  const res = runPanel({ scope: { ref: "HEAD" }, lenses: [{ key: "../../escape", charter: "escape review." }], resultDir: ROUND_DIR }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.ok(existsSync(join(repo, ROUND_DIR, "..%2F..%2Fescape.json")));
  assert.equal(existsSync(join(repo, ".devcycle", "escape.json")), false);
});

test("a result file that cannot be written leaves the review intact", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const { repo, bin } = resultDirFixture();
  mkdirSync(join(repo, ".devcycle"));
  writeFileSync(join(repo, ".devcycle", "review"), "a file where the directory belongs");
  const res = runPanel({ scope: { ref: "HEAD" }, lenses: threeLenses, resultDir: ROUND_DIR }, { cwd: repo, binDirs: [bin] });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.equal(JSON.parse(res.stdout).findings.length, 3);
  assert.match(res.stderr, /result file \S+ not written/);
});

// ---------- the launcher guard ----------

function guardRepo({ run = "0123456789abcdef", knobs = "reviewDepth=auto" } = {}) {
  const { repo, bin, calls } = resultDirFixture();
  mkdirSync(join(repo, ".devcycle"), { recursive: true });
  writeFileSync(join(repo, ".devcycle", "state.md"), `# devcycle state\n- run: ${run}\n- knobs: profile=standard ${knobs}\n`);
  return { repo, bin, calls };
}
const cycleRecord = (fields = {}) => ({ ...ALLOWING, caller: "cycle", run: "0123456789abcdef", knob: "auto", consent: "panel", ...fields });

const REFUSALS = [
  ["no decisionPath", () => undefined, /^\[review-panel\] ERROR: args\.decisionPath \(string\) is required/m, 1],
  ["a missing record", () => "/nonexistent/decision.json", /^\[review-panel\] REFUSED: no decision record at \/nonexistent\/decision\.json/m, 3],
  ["an unparseable record", () => decisionFile("{nope"), /^\[review-panel\] REFUSED: the decision record .* does not parse/m, 3],
  ["an engine other than panel", () => decisionFile({ ...ALLOWING, engine: "single" }), /^\[review-panel\] REFUSED: the decision record's engine is "single", not panel/m, 3],
  ["an ask never answered", () => decisionFile({ ...ALLOWING, verdict: "ask", engine: "ask" }), /^\[review-panel\] REFUSED: the decision record's engine is "ask", not panel/m, 3],
  ["a foreign run id", () => decisionFile(cycleRecord({ run: "ffffffffffffffff" })), /^\[review-panel\] REFUSED: the decision record is for run ffffffffffffffff, and the state file's run is 0123456789abcdef/m, 3],
  ["a single knob", () => decisionFile(cycleRecord({ knob: "single" })), /^\[review-panel\] REFUSED: the state file's knobs: line has reviewDepth=single/m, 3, { knobs: "reviewDepth=single" }],
  ["auto without a panel consent", () => decisionFile(cycleRecord({ consent: "none" })), /^\[review-panel\] REFUSED: reviewDepth=auto and the recorded consent is none, not panel/m, 3],
];

for (const [name, path, stderr, status, state] of REFUSALS)
  test(`the guard refuses ${name}, before any child is spawned`, () => {
    const { repo, bin, calls } = guardRepo(state);
    const decisionPath = path();
    const args = { scope: { ref: "HEAD" }, lenses: threeLenses, ...(decisionPath === undefined ? {} : { decisionPath }) };
    const res = runScript(SCRIPT, args, { cwd: repo, binDirs: [bin] });
    assert.equal(res.status, status, res.stderr);
    assert.match(res.stderr, stderr);
    assert.deepEqual(calls(), [], "a refused panel spawns nothing");
    assert.equal(res.stdout, "");
  });

test("the guard starts a cycle's approved panel, and a standalone panel next to a single state file", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const approved = guardRepo();
  const ok = runScript(SCRIPT, { scope: { ref: "HEAD" }, lenses: threeLenses, decisionPath: decisionFile(cycleRecord()) }, { cwd: approved.repo, binDirs: [approved.bin] });
  assert.equal(ok.status, 0, ok.stderr);
  const paused = guardRepo({ knobs: "reviewDepth=single" });
  const standalone = runScript(SCRIPT, { scope: { ref: "HEAD" }, lenses: threeLenses, decisionPath: decisionFile() }, { cwd: paused.repo, binDirs: [paused.bin] });
  assert.equal(standalone.status, 0, `a paused single cycle must not block a standalone panel: ${standalone.stderr}`);
});

test("a resume through _args.json re-checks the saved decision record", { skip: process.platform === "win32" && "Windows: a prompt passed to a .cmd shim as one argument is cut at its first newline and fails past 8191 characters, #562" }, () => {
  const { repo, bin } = guardRepo();
  const record = decisionFile(cycleRecord());
  const first = runScript(SCRIPT, { scope: { ref: "HEAD" }, lenses: threeLenses, resultDir: ROUND_DIR, decisionPath: record }, { cwd: repo, binDirs: [bin] });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(readFileSync(join(repo, ROUND_DIR, "_args.json"), "utf8")).decisionPath, record);
  writeFileSync(record, JSON.stringify(cycleRecord({ consent: "single", engine: "single" })));
  const resumed = runScript(SCRIPT, { resultDir: ROUND_DIR }, { cwd: repo, binDirs: [bin] });
  assert.equal(resumed.status, 3);
  assert.match(resumed.stderr, /^\[review-panel\] REFUSED: the decision record's engine is "single"/m);
});

test("checkDecision and DIFF_CHAR_CAP are exported for the engine-selection script and the tests", async () => {
  assert.equal(panel.DIFF_CHAR_CAP, 60_000);
  assert.equal(panel.DECISION_REFUSED_EXIT, 3);
  assert.deepEqual(await panel.checkDecision(decisionFile()), { ok: true });
});
