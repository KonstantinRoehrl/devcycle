// The running cost total Claude Code writes into a session's main transcript as a `cost-state` entry. The
// total never falls, so a transcript's last entry covers the whole session, resumed or not. No docs page
// describes the entry; the list at the top of src/measure/depth-probe.mjs names the fields read here.
import { eachRecord } from "../jsonl.mjs";

const TYPE = "cost-state";

// What one record says the session cost, or null when it is no cost-state entry. A field that is missing or
// not of the type Claude Code writes reads as null and is named in `badFields`, never taken for zero.
export function costStateOf(record) {
  if (record?.type !== TYPE) return null;
  const { totalCostUSD: total, hasUnknownModelCost: incomplete } = record;
  const totalUSD = Number.isFinite(total) && total >= 0 ? total : null;
  const marked = typeof incomplete === "boolean" ? incomplete : null;
  return {
    totalUSD, incomplete: marked,
    badFields: [...(totalUSD === null ? ["totalCostUSD"] : []), ...(marked === null ? ["hasUnknownModelCost"] : [])],
  };
}

// The last entry of one transcript file, or null.
export function lastCostStateIn(file) {
  let last = null;
  eachRecord(file, (record) => { last = costStateOf(record) ?? last; }, { lineFilter: (line) => line.includes(`"${TYPE}"`) });
  return last;
}
