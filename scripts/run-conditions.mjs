// The conditions a run started under, for its `run` row: the Claude Code version, model and effort of
// the session that creates the record, and the commit its checkout is on. A value that cannot be read,
// or lacks the form the record takes, is "unknown"; nothing here throws or prints.
// scripts/run-record.mjs imports this only inside `new`: hooks load that module, and depth-probe.mjs
// reaches it back through reset-figures.mjs, so a static import would be a cycle.
import { spawnSync } from "node:child_process";
import { EFFORT_LEVELS } from "./claude-settings.mjs";
import { SYNTHETIC_MODEL, canonicalModelId } from "./depth-bands.mjs";
import { resolveTranscript } from "./depth-probe.mjs";
import { eachRecord } from "../src/core/jsonl.mjs";
import { SEMVER_RE } from "./semver.mjs";

const UNKNOWN = "unknown";

// A plain model id. Anything else (an ARN, a deployment name) could name an account.
const PLAIN_MODEL_RE = /^claude-[a-z]+(-\d+)+$/;

// The session's latest main-thread assistant record, or null. A synthetic record is Claude Code's own
// message, written under no model.
function latestAssistantRecord(env, cwd) {
  let latest = null;
  try {
    eachRecord(resolveTranscript(env, cwd), (r) => {
      if (r.type === "assistant" && !r.isSidechain && r.message?.model !== SYNTHETIC_MODEL) latest = r;
    }, { lineFilter: (line) => line.includes('"assistant"') });
  } catch {
    return null;
  }
  return latest;
}

function headCommit(checkout) {
  const r = spawnSync("git", ["-C", checkout, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { encoding: "utf8", windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : UNKNOWN;
}

export function runConditions({ env = process.env, cwd = process.cwd(), checkout = cwd } = {}) {
  const record = latestAssistantRecord(env, cwd);
  const version = record?.version;
  const model = typeof record?.message?.model === "string" ? canonicalModelId(record.message.model) : "";
  return {
    claudeCodeVersion: typeof version === "string" && SEMVER_RE.test(version) ? version : UNKNOWN,
    sessionModel: PLAIN_MODEL_RE.test(model) ? model : UNKNOWN,
    sessionEffort: [record?.effort, env.CLAUDE_EFFORT].find((level) => EFFORT_LEVELS.includes(level)) ?? UNKNOWN,
    baseCommit: headCommit(checkout),
  };
}
