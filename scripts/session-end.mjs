// What a session's end cost, and the run-record rows scripts/reset-figures.mjs prices a reset from.
import { readFileSync } from "node:fs";
import { canonicalModelId, contextDepth } from "./depth-bands.mjs";
import { resolveReset, resolveTranscript, transcriptDepths } from "./depth-probe.mjs";
import { gitToplevel } from "./git-identity.mjs";
import { eachRecord } from "./jsonl.mjs";
import { field } from "./md-field.mjs";
import { costUSD } from "./pricing.mjs";
import { collapseRequests, isTurn } from "./request-collapse.mjs";
import { lastSessionEnds } from "./reset-figures.mjs";
import { hashSession, recordPath } from "./run-record.mjs";
import { appendRunRecordOnce } from "./task-ledger.mjs";

// Not hooks/lib/run-scope.mjs's: doctor.mjs's import closure reaches this module and has to stay in scripts/.
const RUN_ID = /^[0-9a-f]{16}$/;
const RESUME_COMMAND = "<command-name>/devcycle:continue</command-name>";
const WORK_TOOLS = new Set(["Edit", "Write", "Agent"]);

// Start-up ends at the first work call and close-out begins after the last: a cut point read off the tool
// calls alone, so nothing has to judge which request was the first productive one.
const isWorkCall = (c) => c?.type === "tool_use" &&
  (WORK_TOOLS.has(c.name) || (c.name === "Bash" && /\bgit commit\b/.test(c.input?.command ?? "")));

const textOf = (content) => (typeof content === "string" ? content
  : Array.isArray(content) ? content.map((c) => c?.text ?? "").join("") : "");

// Null as soon as one request is unpriced: a partial sum would read as a cheaper session.
function pricedSum(requests) {
  let total = 0;
  for (const { message } of requests) {
    const usd = costUSD(message.usage, canonicalModelId(message.model ?? ""));
    if (usd === null) return null;
    total += usd;
  }
  return total;
}

export function sessionCosts(file) {
  const turns = [];
  let resumed = false;
  eachRecord(file, (r) => {
    if (r.isSidechain) return;
    // Any user record before the first reply: after /clear its caveat note and the clear itself come first.
    if (r.type === "user") resumed ||= !turns.length && textOf(r.message?.content).includes(RESUME_COMMAND);
    else if (isTurn(r)) {
      const { id, model, usage, content } = r.message;
      const work = Array.isArray(content) ? content.filter(isWorkCall) : [];
      turns.push({ requestId: r.requestId, message: { id, model, usage, content: work } });
    }
  });
  const requests = collapseRequests(turns);
  const worked = (q) => q.message.content.length > 0;
  const first = requests.findIndex(worked);
  const figures = first < 0
    ? { startUpUSD: null, restartDepth: null, closeOutUSD: null }
    : {
        startUpUSD: pricedSum(requests.slice(0, first + 1)),
        restartDepth: contextDepth(requests[first].message.usage),
        closeOutUSD: pricedSum(requests.slice(requests.findLastIndex(worked) + 1)),
      };
  const { compacted, model } = transcriptDepths(file);
  return { ...figures, compacted, resumed, model };
}

// The run's own file only, so an unreadable line in another run's record costs this one nothing.
function runRows(toplevel, run) {
  const rows = [];
  eachRecord(recordPath(toplevel, run), (r) => {
    rows.push(r);
  });
  return rows;
}

// Appends unless it repeats the session's latest ending at this stage. The stamp is one of the keys so that
// an ending seen before an intervening one is appended again, and so stays the last.
function appendEnding(toplevel, run, rows, fields) {
  const keys = Object.keys(fields);
  const last = lastSessionEnds(rows).find((r) => r.sessionHash === fields.sessionHash && r.stage === fields.stage);
  if (last && keys.every((k) => last[k] === fields[k])) return false;
  return appendRunRecordOnce({ toplevel, run, kind: "session-end", matchKeys: [...keys, "ts"], fields }).appended;
}

// The previous ending is the one this session resumed from, so its stage is the one the start-up was spent
// getting into. A stop recommends nothing, so a clear after one goes against no recommendation.
function appendResetCost(toplevel, run, previous, { sessionHash, stage }, costs) {
  appendRunRecordOnce({
    toplevel, run, kind: "reset-cost", matchKeys: ["sessionHash"],
    fields: {
      sessionHash, stage: previous?.stage ?? stage,
      startUpUSD: costs.startUpUSD, restartDepth: costs.restartDepth, model: costs.model,
      againstContinue: previous?.action === "continue" && previous.rule !== "stopped",
    },
  });
}

// Never throws: it runs inside a handoff mark, which a lost telemetry row must not fail.
export function recordSessionEnd({ root, statePath, env = process.env, rule = null, action }) {
  try {
    const state = readFileSync(statePath, "utf8");
    const run = field(state, "run");
    const stage = field(state, "stage");
    if (!RUN_ID.test(run ?? "")) return { written: false, reason: "the state file's run: row is not a run id" };
    if (!env.CLAUDE_CODE_SESSION_ID) return { written: false, reason: "CLAUDE_CODE_SESSION_ID is not set" };
    let costs = null;
    let reset = null;
    try {
      costs = sessionCosts(resolveTranscript(env, root));
      ({ reset } = resolveReset(env, root, { stage }));
    } catch {
      // The ending is still recorded, with null for whatever could not be measured.
    }
    const toplevel = gitToplevel(root);
    const sessionHash = hashSession(env.CLAUDE_CODE_SESSION_ID);
    const rows = runRows(toplevel, run);
    let appended;
    try {
      appended = appendEnding(toplevel, run, rows, {
        sessionHash, stage, rule: rule ?? reset?.rule ?? "fallback", action,
        depth: reset?.depth ?? null, carried: reset?.carried ?? null,
        resetCost: reset?.resetCost ?? null, resetCostSource: reset?.resetCostSource ?? null,
        closeOutUSD: costs?.closeOutUSD ?? null, model: costs?.model ?? null, compacted: costs?.compacted ?? false,
      });
    } finally {
      // Attempted even when the ending is refused: the start-up is a measurement of its own.
      if (costs?.resumed && costs.startUpUSD !== null) {
        const previous = rows.filter((r) => r?.kind === "session-end" && r.sessionHash !== sessionHash).at(-1);
        try {
          appendResetCost(toplevel, run, previous, { sessionHash, stage }, costs);
        } catch {
          // A lost start-up row must neither unwrite the ending nor replace the reason it was refused.
        }
      }
    }
    return appended ? { written: true } : { written: false, reason: "this is already the session's latest ending at this stage" };
  } catch (err) {
    return { written: false, reason: err.message };
  }
}
