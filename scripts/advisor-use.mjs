// Reads advisor use: one stream-json event's advisor blocks and `usage.iterations`, one session's
// result, one run's `drive` rows — and owns the consultation log line's shape. The block shape is the
// `advisor-flag` row of references/platform-sources.md § Facts. Library, no CLI: the driver
// (scripts/drive-execution.mjs) is its caller.
import { advisorCostText } from "./advisor-cost-text.mjs";
import { familyOf } from "./model-policy.mjs";
import { costUSD, provisionalCostUSD } from "./pricing.mjs";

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

const priceOf = (iteration) => {
  const dollars = costUSD(iteration, iteration.model) ?? provisionalCostUSD(iteration, iteration.model)?.dollars ?? 0;
  return Number.isFinite(dollars) ? dollars : 0;
};

export function createAdvisorTally({ alias }) {
  const open = new Map();
  const closed = [];
  const models = new Set();
  const priced = new Set();
  let ordinal = 0;
  let iterations = 0;
  let costUsd = 0;

  const readIterations = (message) => {
    const list = message?.usage?.iterations;
    if (!Array.isArray(list) || list.length === 0) return;
    const id = typeof message.id === "string" && message.id ? message.id : null;
    if (id) {
      if (priced.has(id)) return;
      priced.add(id);
    }
    for (const iteration of list) {
      if (iteration?.type !== "advisor_message") continue;
      iterations += 1;
      costUsd += priceOf(iteration);
    }
  };

  return {
    see(event) {
      if (event?.type !== "assistant") return [];
      const subagent = Boolean(event.parent_tool_use_id);
      const { opens, closes } = advisorBlocks(event);
      for (const id of opens) open.set(id, { ordinal: ++ordinal, subagent });
      if (typeof event.message?.model === "string" && event.message.model) models.add(event.message.model);
      readIterations(event.message);
      return closes.map(({ id, outcome }) => {
        const call = open.get(id) ?? { ordinal: ++ordinal, subagent };
        open.delete(id);
        closed.push(outcome);
        return { ordinal: call.ordinal, outcome, subagent: call.subagent };
      });
    },
    end(result) {
      const unclosed = [...open.values()].map(({ ordinal: o, subagent }) => ({ ordinal: o, subagent }));
      const calls = Math.max(closed.filter(countsTowardCap).length + unclosed.length, iterations);
      const usage = result?.modelUsage;
      const uncountable = calls === 0 && usage && typeof usage === "object" &&
        Object.keys(usage).some((key) => familyOf(key) === alias && !models.has(key));
      return uncountable
        ? { alias, calls: null, costUsd: null, countUnknown: true, unclosed }
        : { alias, calls, costUsd, countUnknown: false, unclosed };
    },
  };
}

export function advisorUseOfRun(rows) {
  const advised = (Array.isArray(rows) ? rows : []).filter(
    (row) => row?.kind === "drive" && (row.advisorCalls !== undefined || row.advisorCostUsd !== undefined || row.advisorCountUnknown !== undefined),
  );
  const sum = (field) => advised.reduce((total, row) => total + (Number.isFinite(row[field]) ? row[field] : 0), 0);
  const countUnknown = advised.some((row) => row.advisorCountUnknown === true);
  const calls = sum("advisorCalls");
  return { passed: advised.length > 0, calls, costUsd: sum("advisorCostUsd"), countUnknown, used: countUnknown ? Infinity : calls };
}

export const CONSULTATION_LINE = /^session \d+ · advisor \S+ consulted \(\d+\) · /;

export function consultationLine({ session, alias, ordinal, outcome, task = null, subagent = false }) {
  return `session ${session} · advisor ${alias} consulted (${ordinal}) · ${outcome}${task !== null ? ` · task=${task}` : ""}${subagent ? " · subagent" : ""}`;
}

export function advisorEndPart({ alias, calls, costUsd, countUnknown }) {
  if (calls > 0) return `; advisor ${alias}: ${calls} consultation${calls === 1 ? "" : "s"}, ${advisorCostText({ costUsd, unmeasured: 0 }, "session")}`;
  if (countUnknown) return `; advisor ${alias}: used, count unknown`;
  return `; advisor ${alias}: not consulted`;
}

// The driver's own stop reason: it ends a run between sessions, so it never reaches a session's stop file.
export const ADVISOR_CAP_REASON = "advisor-cap";

// "At least": a session that broke the driver writes no `drive` row, so its consultations are missing here.
export function advisorCapDetail({ cap, use }) {
  const dollars = advisorCostText({ costUsd: use.costUsd, unmeasured: 0 }, "run");
  return use.countUnknown
    ? `advisor cap of ${cap} reached: a session used the advisor and its consultations could not be counted (at least ${use.calls} counted, ${dollars})`
    : `advisor cap of ${cap} reached after at least ${use.calls} consultations (${dollars})`;
}
