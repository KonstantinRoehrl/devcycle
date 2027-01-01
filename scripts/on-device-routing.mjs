#!/usr/bin/env node
// Which FAILED on-device items still need the user's decision, which run a fix round, and which
// were waived or accepted and carry over — joined from the results report beside the checklist and
// the on-device stage's ledger lines. Callers: playbooks/finishing-the-cycle.md § On-device
// decisions (without --cap, where every open item refuses) and playbooks/verifying-on-device.md
// § Failed items (with the branch review's round cap). Run it as
// `on-device-routing.mjs --state <path> [--cap <n>]`; it prints one JSON object.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isMain } from "./is-main.mjs";
import platform from "../workflows/lib/platform.js";
import { countFlag, runTaskScript, taskFlags } from "../src/execute/task-ledger.mjs";
import { field } from "../src/core/pure/md-field-core.mjs";
import { ledgerEntries } from "../src/core/ledger.mjs";

export const ROUTING_TASK = "on-device";
// The ledger outcome the on-device stage writes when the user hands the walk to the probes.
export const DELEGATED_WALK = "delegated-walk (auto-ok)";
// The results report sits beside its checklist (references/checklist.md § Paths), so no state row names it.
export const resultsPathFor = (checklistPath) => platform.toPosixPath(join(dirname(checklistPath), "on-device-results.md"));

// A report line is `- #<n> <item>: <verdict> — …`. The verdict is the first verdict word after an item
// separator that is followed by punctuation or the end of the line, so `FAILED badge is red` inside an
// item's text is not one, and a `FAILED` later in a passed line's prose never is. The matcher also reads
// what a person writes when the canonical shape slips: emphasis around the verdict, no space after the
// colon, a dash in place of it.
const REPORT_ITEM = /^- #(\d+) (.+?)(?:\s*:|\s[—–-])\s*[*`_]*(passed|FAILED|waived|unverified)[*`_]*(?=\s*(?:$|[^\w\s]))\s*(.*)$/i;
const CANONICAL_TAIL = /^— (.+) — severity: (high|medium|low)$/;
// Any bulleted line, or `: FAILED` anywhere, that says FAILED without parsing as a report item.
const MENTIONS_FAILED = /: FAILED\b|^\s*[-*]\s.*\bFAILED\b/i;
const ITEM_DECISION = /^failed-item #(\d+) .*: (fix|accept|waive \((.*)\))$/;
const CAP_EXTENSION = /^review-cap extended to (\d+)$/;

const linesOf = (text) => String(text).split(/\r?\n/);

// Fail closed: every line that reads as a failed item parses, so the routing question is asked.
export function failedItems(resultsText) {
  return linesOf(resultsText).flatMap((line) => {
    const m = REPORT_ITEM.exec(line);
    if (!m || m[3].toLowerCase() !== "failed") return [];
    const rest = m[4].trim();
    const canonical = m[3] === "FAILED" ? CANONICAL_TAIL.exec(rest) : null;
    if (canonical) return [{ n: Number(m[1]), text: m[2], symptom: canonical[1], severity: canonical[2] }];
    const severity = /severity:\s*[*`_]*(\w+)/i.exec(rest)?.[1].toLowerCase() ?? "unknown";
    return [{ n: Number(m[1]), text: m[2], symptom: rest, severity }];
  });
}

// Every report item, with its verdict in lower case.
export function reportItems(resultsText) {
  return linesOf(resultsText).flatMap((line) => {
    const m = REPORT_ITEM.exec(line);
    return m ? [{ n: Number(m[1]), verdict: m[3].toLowerCase(), line }] : [];
  });
}

// FAILED lines that are not report items: there is no item to decide on, so the caller must not close over them.
export function malformedLines(resultsText) {
  return linesOf(resultsText).filter((line) => MENTIONS_FAILED.test(line) && !REPORT_ITEM.test(line));
}

// Entries are in ledger order, so a later decision on the same item overwrites an earlier one.
export function itemDecisions(entries) {
  const decisions = new Map();
  for (const e of entries) {
    if (e.task !== ROUTING_TASK || e.event !== "user-decision") continue;
    const m = ITEM_DECISION.exec(e.outcome);
    if (!m) continue;
    const decision = m[2].startsWith("waive") ? "waive" : m[2];
    decisions.set(Number(m[1]), { decision, reason: m[3] ?? null });
  }
  return decisions;
}

// Only this cycle's lines count: item decisions carry the results path as their ref, the delegated
// walk the checklist path, and the round lines and a cap extension the spec path.
// At the round cap a `fix` decision is spent, so the item goes back to the user as undecided.
export function routing({ resultsText, entries, specPath, checklist, cap }) {
  const own = entries.filter((e) => e.task === ROUTING_TASK);
  const userDecisions = own.filter((e) => e.event === "user-decision");
  const round = own.filter((e) => e.event === "review-round" && e.ref === specPath).length;
  const extension = userDecisions.filter((e) => e.ref === specPath).map((e) => CAP_EXTENSION.exec(e.outcome)).filter(Boolean).at(-1);
  const effectiveCap = extension ? Number(extension[1]) : cap;
  const atCap = effectiveCap !== null && round >= effectiveCap;
  const resultsPath = checklist ? resultsPathFor(checklist) : null;
  const decisions = itemDecisions(own.filter((e) => e.ref === resultsPath));
  const failed = failedItems(resultsText);
  const undecided = [];
  const toFix = [];
  const carried = [];
  for (const item of failed) {
    const d = decisions.get(item.n);
    if (!d || (d.decision === "fix" && atCap)) undecided.push(item.n);
    else if (d.decision === "fix") toFix.push(item.n);
    else carried.push({ ...item, decision: d.decision, reason: d.reason });
  }
  const delegated = userDecisions.some((e) => e.outcome === DELEGATED_WALK && e.ref === checklist);
  return { failed, malformed: malformedLines(resultsText), undecided, toFix, carried, round, cap: effectiveCap, atCap, delegated };
}

// An absent report or ledger is "nothing failed", never an environment error.
const readOrEmpty = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");

function main(argv) {
  runTaskScript("on-device-routing", () => {
    const flags = taskFlags(argv, { "--state": "value", "--cap": "value" }, ["--state"]);
    const cap = countFlag(flags, "--cap", 1) ?? null;
    const statePath = resolve(flags["--state"]);
    const root = dirname(dirname(statePath));
    if (!existsSync(statePath)) throw new Error(`no state file at ${statePath}`);
    const state = readFileSync(statePath, "utf8");
    const checklist = field(state, "checklist");
    const specPath = field(state, "spec")?.replace(/\s+\(.*\)$/, "") ?? null;
    const ledger = field(state, "ledger");
    const hasChecklist = checklist && !/^none\b/.test(checklist);
    const results = hasChecklist ? resultsPathFor(checklist) : null;
    const resultsText = results ? readOrEmpty(join(root, results)) : "";
    const entries = ledger ? ledgerEntries(join(root, ledger)) : [];
    return { results, ...routing({ resultsText, entries, specPath, checklist: hasChecklist ? checklist : null, cap }) };
  });
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
