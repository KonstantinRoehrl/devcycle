// Reads advisor use: one stream-json event's advisor blocks, one session's stream and transcripts, one
// run's `drive` rows — and owns the consultation log line's shape. The block shape is the
// `advisor-flag` row of references/platform-sources.md § Facts. Library, no CLI: the driver
// (scripts/drive-execution.mjs) is its caller.
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { advisorCostText } from "./advisor-cost-text.mjs";
import { appendedLines } from "./byte-tail.mjs";
import { familyOf } from "./model-policy.mjs";
import { costUSD } from "./pricing.mjs";

const NONE = Object.freeze({ opens: [], closes: [] });

function outcomeOf(content) {
  if (content?.type !== "advisor_tool_result_error") return "reviewed";
  return `unavailable (${typeof content.error_code === "string" && content.error_code ? content.error_code : "unknown"})`;
}

export function advisorBlocks(event) {
  const content = event?.type === "assistant" ? event.message?.content : null;
  if (!Array.isArray(content)) return NONE;
  const opens = [];
  const closes = [];
  for (const block of content) {
    if (block?.type === "server_tool_use" && block.name === "advisor" && typeof block.id === "string") opens.push(block.id);
    else if (block?.type === "advisor_tool_result" && typeof block.tool_use_id === "string")
      closes.push({ id: block.tool_use_id, outcome: outcomeOf(block.content) });
  }
  return { opens, closes };
}

// An advisor that answered with an error never reviewed anything, so it does not spend the cap.
export const countsTowardCap = (outcome) => !String(outcome).startsWith("unavailable");

// What the session's transcripts record: the stream's assistant events carry no iterations, and the
// stream can miss a subagent's blocks. Each read takes only the bytes appended since the last one.
// `transcripts` returns their paths, with a null for any it could not list.
function createTranscriptUse(transcripts) {
  const files = new Map();
  const results = new Set();
  const messages = new Map();
  let readAll = false;
  let onDisk = false;

  // Null stands for a transcript that could not be read, which is not an empty one.
  const unread = (path) => {
    if (path === null) return null;
    const file = files.get(path);
    try {
      // byte-tail reads a file it cannot open as empty, and on Windows a directory too.
      accessSync(path, constants.R_OK);
      if (!statSync(path).isFile()) return null;
      const next = appendedLines(path, file?.offset ?? 0, file?.size);
      files.set(path, { offset: next.offset, size: next.size });
      return next.lines;
    } catch {
      // One that is gone is read from its start if it returns.
      if (!existsSync(path)) files.delete(path);
      return null;
    }
  };

  const see = (line) => {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }
    if (record?.type !== "assistant" || !record.message) return;
    const key = record.message.id || record.message;
    const message = messages.get(key) ?? { advised: [], counted: 0, errored: 0 };
    messages.set(key, message);
    for (const { id, outcome } of advisorBlocks(record).closes) {
      if (results.has(id)) continue;
      results.add(id);
      message[countsTowardCap(outcome) ? "counted" : "errored"] += 1;
    }
    const list = record.message.usage?.iterations;
    if (!Array.isArray(list)) return;
    const advised = list.filter((iteration) => iteration?.type === "advisor_message");
    // Every entry of one message repeats that message's list, so only its longest one counts.
    if (advised.length > message.advised.length) message.advised = advised;
  };

  return {
    read() {
      const paths = transcripts();
      let failed = paths.length === 0;
      // A null path is a folder that is there and could not be listed.
      onDisk = paths.some((path) => path === null || existsSync(path));
      for (const path of paths) {
        const lines = unread(path);
        if (lines === null) failed = true;
        else for (const { text } of lines) see(text);
      }
      readAll = !failed;
    },
    totals() {
      let consultations = 0;
      let covering = 0;
      let pricedCount = 0;
      let pricedUsd = 0;
      let unpriceable = false;
      for (const { advised, counted, errored } of messages.values()) {
        let priced = 0;
        for (const iteration of advised) {
          const dollars = costUSD(iteration, iteration.model);
          if (dollars === null) unpriceable = true;
          else {
            priced += 1;
            pricedUsd += dollars;
          }
        }
        consultations += counted;
        pricedCount += priced;
        // What a message holds beyond its counted consultations is its errored ones' own.
        covering += priced - Math.min(errored, Math.max(0, priced - counted));
      }
      const traced = results.size > 0 || pricedCount > 0 || unpriceable;
      return { consultations, covering, pricedCount, pricedUsd, unpriceable, readAll, onDisk, traced };
    },
  };
}

export function createAdvisorTally({ alias, transcripts = () => [] }) {
  const open = new Map();
  const closed = [];
  const models = new Set();
  const recorded = createTranscriptUse(transcripts);
  let ordinal = 0;

  // With `running`, null while the session has nothing to add to the run's total: a transcript not yet
  // written is not one that could not be read.
  const read = ({ running = false } = {}) => {
    recorded.read();
    const { consultations, covering, pricedCount, pricedUsd, unpriceable, readAll, onDisk, traced } = recorded.totals();
    if (running && !onDisk && !traced && !open.size && !closed.length) return null;
    const calls = Math.max(closed.filter(countsTowardCap).length + open.size, consultations);
    const costUnmeasured = !readAll || unpriceable || covering < calls;
    const costUsd = costUnmeasured && pricedCount === 0 ? null : pricedUsd;
    return { alias, calls, costUsd, costUnmeasured, countUnknown: false };
  };

  return {
    read,
    see(event) {
      if (event?.type !== "assistant") return [];
      const subagent = Boolean(event.parent_tool_use_id);
      const { opens, closes } = advisorBlocks(event);
      for (const id of opens) open.set(id, { ordinal: ++ordinal, subagent });
      if (typeof event.message?.model === "string" && event.message.model) models.add(event.message.model);
      return closes.map(({ id, outcome }) => {
        const call = open.get(id) ?? { ordinal: ++ordinal, subagent };
        open.delete(id);
        closed.push(outcome);
        return { ordinal: call.ordinal, outcome, subagent: call.subagent };
      });
    },
    end(result) {
      const use = read();
      const unclosed = [...open.values()].map(({ ordinal: o, subagent }) => ({ ordinal: o, subagent }));
      const usage = result?.modelUsage;
      // An errored consultation counts no call, yet explains the advisor's modelUsage entry.
      const traced = closed.length > 0 || recorded.totals().traced;
      const uncountable = use.calls === 0 && !traced && usage && typeof usage === "object" &&
        Object.keys(usage).some((key) => familyOf(key) === alias && !models.has(key));
      if (!uncountable) return { ...use, unclosed };
      return { ...use, calls: null, costUsd: null, costUnmeasured: true, countUnknown: true, unclosed };
    },
  };
}

// A row with consultations, a $0 cost and no unmeasured flag was written by a driver that could not price them.
const isUnmeasured = (row) =>
  row.advisorCostUnmeasured === true || row.advisorCountUnknown === true ||
  (row.advisorCalls > 0 && row.advisorCostUsd === 0 && row.advisorCostUnmeasured === undefined);

const ADVISOR_ROW_FIELDS = ["advisorCalls", "advisorCostUsd", "advisorCostUnmeasured", "advisorCountUnknown"];

export function advisorUseOfRun(rows) {
  const advised = (Array.isArray(rows) ? rows : []).filter(
    (row) => row?.kind === "drive" && ADVISOR_ROW_FIELDS.some((field) => row[field] !== undefined),
  );
  const sum = (field) => advised.reduce((total, row) => total + (Number.isFinite(row[field]) ? row[field] : 0), 0);
  const countUnknown = advised.some((row) => row.advisorCountUnknown === true);
  const calls = sum("advisorCalls");
  return {
    passed: advised.length > 0, alias: advised.findLast((row) => row.advisorAlias)?.advisorAlias ?? null,
    calls, costUsd: sum("advisorCostUsd"), unmeasured: advised.filter(isUnmeasured).length,
    countUnknown, used: countUnknown ? Infinity : calls,
  };
}

export function runAdvisorTotal({ alias, run, session = null }) {
  return {
    ...(alias ? { alias } : {}),
    calls: run.calls + (session?.calls ?? 0),
    costUsd: run.costUsd + (session?.costUsd ?? 0),
    unmeasured: run.unmeasured + (session?.costUnmeasured ? 1 : 0),
    countUnknown: run.countUnknown || Boolean(session?.countUnknown),
  };
}

export function advisorRowFields({ alias, calls, costUsd, costUnmeasured, countUnknown }) {
  const fields = { advisorAlias: alias };
  if (calls !== null) fields.advisorCalls = calls;
  if (costUsd !== null) fields.advisorCostUsd = costUsd;
  if (costUnmeasured) fields.advisorCostUnmeasured = true;
  if (countUnknown) fields.advisorCountUnknown = true;
  return fields;
}

export const CONSULTATION_LINE = /^session \d+ · advisor \S+ consulted \(\d+\) · /;

export function consultationLine({ session, alias, ordinal, outcome, task = null, subagent = false }) {
  return `session ${session} · advisor ${alias} consulted (${ordinal}) · ${outcome}${task !== null ? ` · task=${task}` : ""}${subagent ? " · subagent" : ""}`;
}

export function advisorEndPart({ alias, calls, costUsd, costUnmeasured, countUnknown }) {
  // With no call counted, spend or a cost that could not be read still shows.
  if (calls > 0 || (calls === 0 && (costUnmeasured || costUsd > 0))) {
    const cost = advisorCostText({ costUsd, unmeasured: costUnmeasured ? 1 : 0 }, "session");
    return `; advisor ${alias}: ${calls} consultation${calls === 1 ? "" : "s"}, ${cost}`;
  }
  if (countUnknown) return `; advisor ${alias}: used, count unknown`;
  return `; advisor ${alias}: not consulted`;
}

// The driver's own stop reason: it ends a run between sessions, so it never reaches a session's stop file.
export const ADVISOR_CAP_REASON = "advisor-cap";

// "At least": a session that broke the driver writes no `drive` row, so its consultations are missing here.
export function advisorCapDetail({ cap, use }) {
  const dollars = advisorCostText(use, "run");
  return use.countUnknown
    ? `advisor cap of ${cap} reached: a session used the advisor and its consultations could not be counted (at least ${use.calls} counted, ${dollars})`
    : `advisor cap of ${cap} reached after at least ${use.calls} consultations (${dollars})`;
}
