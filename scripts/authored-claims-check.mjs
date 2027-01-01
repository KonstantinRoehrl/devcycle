#!/usr/bin/env node
// Reads a pipeline artifact for two unverified-claim patterns, cleared by a `(verified: <cmd>)` or
// `(assumption)` marker on the same line or an immediately adjacent one. A `path.ext:line` reference
// without one is refused. A bare count ("38 sessions") is only noted, for whoever judges the claim: the
// same number passes as a word, so refusing it buys a rewording and no proof (#868).
// Conservative by design: fenced code, inline code, and URLs are blanked before matching so a
// guarded span can never trigger a false positive. See references/evidence.md § Authored claims.
import { readFileSync } from "node:fs";
import { isMain } from "./is-main.mjs";
import { isRedIfForm } from "../src/execute/task-files.mjs";

// A path with a file extension, then `:line` (optionally `-line` for a range). The trailing
// `(?![\d.])` lookahead rejects a `:8080`-then-more port and a semver-ish tail; ISO dates and
// `HH:MM` timestamps carry no file-extension token before the colon so they never match at all.
// Exported with its /g flag: a consumer reads it with matchAll, never .test or .exec on the shared object.
export const LINE_REF_RE = /(?<![\w./-])([\w./-]+\.[a-z0-9]{1,6}):(\d+)(?:-\d+)?(?![\d.])/g;
const COUNT_RE = /\b(\d+)\s+(files?|occurrences?|tests?|sessions?|lines?|callers?|places?|instances?|references?|tasks?|waves?)\b/gi;
// The verified form (references/evidence.md § Authored claims).
const VERIFIED = String.raw`verified:[^)]*`;
export const MARKER_RE = new RegExp(String.raw`\((?:${VERIFIED}|assumption)\)`, "i");
export const VERIFIED_MARKER_RE = new RegExp(String.raw`\(${VERIFIED}\)`, "i");
const FENCE_RE = /^\s*```/;
const INLINE_CODE_RE = /`[^`]*`/g;
const URL_RE = /https?:\/\/\S+/g;
// The implementer-report template's evidence-tail field header — `- Tail (…, last <N> lines):`
// (references/evidence.md § Implementer report shape). Its <N> is a structural descriptor of the
// report's own tail field, not an authored claim about repo/source state (what this lint polices),
// so it is blanked before matching like a code span. Deliberately narrowed to the field-label
// span itself (up through "last <N> lines") — a bare count in report body prose, or a real
// claim written after the label on the same line, still trips.
const TAIL_FIELD_RE = /^\s*-\s*Tail\b.*?\blast\s+\d+\s+lines\b/i;

// Blanks a matched span to same-length spaces so a guarded span cannot match while line/column
// positions of everything else stay meaningful.
// How both report checks print what they let pass and leave to a reader; noteLines picks those lines
// out of a check's stdout for the caller that hands them on.
export const NOTE_PREFIX = "note — ";
export const noteLines = (stdout) => stdout.split("\n").filter((line) => /^[\w-]+: note — /.test(line));

const blank = (line, re) => line.replace(re, (m) => " ".repeat(m.length));

// The report template's Tail field line, `- Tail (after, last <N> lines):` (references/evidence.md
// § File-backed evidence): the lines under it are captured tool output, not authored prose.
const TAIL_START_RE = /^\s*-\s*Tail\s*\([^)]*\):\s*$/i;
// Any report-template field line, `- <Label>:` or `- <Label> (…):` (references/evidence.md
// § File-backed evidence) — `- Deviations:`, `- On-device items:`, `- Tail (after, …):`.
const REPORT_FIELD_RE = /^\s*-\s*[A-Z][\w -]*(?:\([^)]*\))?:/;
const indentOf = (line) => line.match(/^\s*/)[0].length;

// One owner for "which lines of an artifact are prose", shared with evidence-completeness-check.mjs.
// A Tail body is every line after a Tail field line that is blank or indented deeper than it, up to
// the first non-blank line indented no deeper, so an indented Tail field ends at its next sibling.
// A fence opened inside a Tail body belongs to it until it closes, however either marker or the
// lines between are indented, so a mis-indented fence can't leave the rest of the artifact as code —
// but a report field line at the Tail's depth ends the Tail and its fence regardless, so one unpaired
// marker in captured output can't silence every field after it.
export function proseLines(text) {
  let inFence = false;
  let tailIndent = null;
  return text.split("\n").map((line) => {
    if (tailIndent !== null) {
      const atTailDepth = line.trim() !== "" && indentOf(line) <= tailIndent;
      if (!atTailDepth || (inFence && !REPORT_FIELD_RE.test(line))) {
        if (FENCE_RE.test(line)) inFence = !inFence;
        return null;
      }
      tailIndent = null;
      inFence = false;
    }
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      return null; // the fence delimiter line itself carries no claims
    }
    if (inFence) return null;
    if (TAIL_START_RE.test(line)) tailIndent = indentOf(line);
    return blank(blank(blank(line, INLINE_CODE_RE), URL_RE), TAIL_FIELD_RE);
  });
}

export function authoredClaimsLeg(text, { planPath }) {
  const rawLines = text.split("\n");

  const markerClears = (lineIdx) =>
    [lineIdx - 1, lineIdx, lineIdx + 1].some(
      (i) => rawLines[i] !== undefined && MARKER_RE.test(rawLines[i])
    );

  const findings = [];
  const notes = [];
  const at = (idx, kind, claim) => `${planPath}:${idx + 1}: unverified ${kind} claim "${claim}"`;
  proseLines(text).forEach((guarded, idx) => {
    // A `Red if` line repeats a test’s name and predicts a failure: neither is a claim about the repo.
    if (guarded === null || isRedIfForm(rawLines[idx]) || markerClears(idx)) return;
    for (const m of guarded.matchAll(LINE_REF_RE)) findings.push(`${at(idx, "line-reference", m[0])} — add a (verified: <cmd>) or (assumption) marker`);
    for (const m of guarded.matchAll(COUNT_RE)) notes.push(`${at(idx, "count", m[0])} — no marker says how it was checked`);
  });

  return { findings, ok: `ok — ${planPath}`, notes };
}

function main() {
  const [, , filePath] = process.argv;
  if (!filePath) {
    console.error("usage: node scripts/authored-claims-check.mjs <file>");
    process.exit(1);
  }

  const { findings, notes, ok } = authoredClaimsLeg(readFileSync(filePath, "utf8"), { planPath: filePath });
  for (const n of notes) console.log(`authored-claims-check: ${NOTE_PREFIX}${n}`);
  if (findings.length > 0) {
    for (const f of findings) console.error(`authored-claims-check: ${f}`);
    process.exit(1);
  }
  console.log(`authored-claims-check: ${ok}`);
  process.exit(0);
}

if (isMain(import.meta.url, process.argv[1])) main();
