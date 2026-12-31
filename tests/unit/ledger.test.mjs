// src/core/ledger.mjs: which ledger lines are this cycle's, and the two readings of a committed task.
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { committedTasks, cycleEntries, latestEvents, parseLedger } from "../../src/core/ledger.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { writeInto } from "./helpers.mjs";

const PLAN = "docs/plan.md";
const RUN = "00000000000000a1";
const line = (task, event) => `- [2026-12-31T10:00:00Z] task=${task} event=${event} outcome=x ref=none`;
const ledger = (plan) => `Plan: \`${plan}\`\nRun: \`${RUN}\`\n\n${line(1, "dispatched")}\nnot an event\n${line(1, "committed")}\n`;

test("cycleEntries reads this cycle's lines, and none of a ledger another plan or run left", () => {
  const root = makeTempDir("ledger-own-");
  writeInto(root, ".devcycle/ledger.md", ledger(PLAN));
  assert.deepEqual(cycleEntries({ root, plan: PLAN, run: RUN }).map((e) => e.event), ["dispatched", "committed"]);
  assert.deepEqual(cycleEntries({ root, plan: "docs/other.md", run: RUN }), []);
  assert.deepEqual(cycleEntries({ root, plan: PLAN, run: "00000000000000b2" }), []);
  assert.deepEqual(cycleEntries({ root, plan: null, run: RUN }), []);
});

test("cycleEntries judges a ledger named apart from the slot by its own Plan: header, and reads a missing one as empty", () => {
  const root = makeTempDir("ledger-apart-");
  writeInto(root, ".devcycle/ledger.md", ledger(PLAN));
  writeInto(root, "other.md", ledger("docs/other.md"));
  assert.deepEqual(cycleEntries({ root, plan: PLAN, run: RUN, ledgerPath: join(root, "other.md") }), []);
  assert.deepEqual(cycleEntries({ root, plan: PLAN, run: RUN, ledgerPath: join(root, "missing.md") }), []);
});

test("a task committed and then written about again is committed by any line, and stands at its last one", () => {
  const entries = parseLedger([line(1, "committed"), line(2, "dispatched"), line(1, "user-decision")].join("\n"));
  assert.deepEqual([...committedTasks(entries)], ["1"]);
  assert.deepEqual(latestEvents(entries), { 1: "user-decision", 2: "dispatched" });
});
