// Which session is the driver session of an unattended run, and that session's last usage record and prompt-cache window. Every
// driver session waits through `--wait` (references/drive.md), and its `--wait` registers it here; the
// band's heartbeat takes the latest live registration. A `--detach` driver outlives the session that
// started it, which is why the session id is not captured once at start. The file sits beside the state
// file and its readers are the driver's heartbeat and the driver sessions' own `--wait`.
import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { atomicWrite } from "../../scripts/atomic-write.mjs";
import { lastUsageOf } from "../measure/depth-probe.mjs";
import { SYNTHETIC_MODEL, contextDepth } from "../core/pure/depth-bands.mjs";
import { isLiveHolder, processStartTime } from "../../scripts/file-lock.mjs";
import { lastRecord } from "../core/jsonl.mjs";
import { sessionSlugDir } from "../core/claude/transcripts.mjs";
import { readJsonOrNull } from "../core/json-file.mjs";

export const WATCHER_FILE = "drive-watcher.json";

export const watcherPath = (statePath) => join(dirname(statePath), WATCHER_FILE);

export const CACHE_LIFETIME_MS = Object.freeze({ oneHour: 3_600_000, fiveMinutes: 300_000 });

export function sessionTranscript(sessionId, env = process.env) {
  const dir = sessionSlugDir(sessionId, env);
  return dir && join(dir, `${sessionId}.jsonl`);
}

const lifetimeOf = (usage) => {
  const written = usage?.cache_creation;
  if (written?.ephemeral_1h_input_tokens > 0) return CACHE_LIFETIME_MS.oneHour;
  if (written?.ephemeral_5m_input_tokens > 0) return CACHE_LIFETIME_MS.fiveMinutes;
  return null;
};

// The cache lifetime counts from a request's start, but a response is written as several records, each
// stamped as its block completes, and the records around it are unstamped or stamped late. The first
// record of the last response is the closest stamp to the send, seconds after it. A record that wrote no
// cache says nothing of the lifetime, so the scan goes back to the latest one that did. A synthetic record
// (an API error or rate-limit message) sent no request, so it neither anchors nor refreshes the cache.
export function cacheWindow(transcriptPath) {
  if (!transcriptPath) return null;
  let responseId = null;
  let anchorMs = null;
  let anchored = false;
  let lifetimeMs = null;
  const scan = (rec) => {
    if (rec.isSidechain) return null;
    const response = rec.type === "assistant" && typeof rec.message?.id === "string" && rec.message.model !== SYNTHETIC_MODEL;
    if (!anchored && response && (responseId === null || rec.message.id === responseId)) {
      responseId = rec.message.id;
      const at = Date.parse(rec.timestamp ?? "");
      if (Number.isFinite(at)) anchorMs = at;
    } else if (!anchored && responseId !== null && (response || rec.type === "user")) anchored = true;
    if (lifetimeMs === null && response) lifetimeMs = lifetimeOf(rec.message.usage);
    return anchored && lifetimeMs !== null ? true : null;
  };
  try {
    lastRecord(transcriptPath, scan);
  } catch {
    return null;
  }
  return anchorMs !== null && lifetimeMs !== null ? { anchorMs, lifetimeMs } : null;
}

// The recorded start time is what tells a watcher's pid from a later process the OS gave the same pid;
// an entry without one (written before it was recorded, or its start unreadable) reads live while its pid exists.
const isLive = (w) => isLiveHolder({ pid: w.pid, startTime: w.startTime ?? null });

// A missing or unparseable file reads as no watchers; only entries of the written shape are kept.
function readWatchers(statePath) {
  const watchers = readJsonOrNull(watcherPath(statePath))?.watchers;
  return Array.isArray(watchers) ? watchers.filter((w) => typeof w?.sessionId === "string" && Number.isInteger(w.pid)) : [];
}

function writeWatchers(statePath, watchers) {
  if (watchers.length === 0) rmSync(watcherPath(statePath), { force: true });
  else atomicWrite(watcherPath(statePath), `${JSON.stringify({ v: 1, watchers })}\n`);
}

export function registerWatcher({ statePath, sessionId, pid = process.pid, now = Date.now(), isAlive = isLive }) {
  const kept = readWatchers(statePath).filter((w) => w.sessionId !== sessionId && w.pid !== pid && isAlive(w));
  const startTime = processStartTime(pid);
  writeWatchers(statePath, [...kept, { sessionId, pid, ...(startTime && { startTime }), startedAt: new Date(now).toISOString() }]);
}

export function unregisterWatcher({ statePath, pid = process.pid }) {
  if (!existsSync(watcherPath(statePath))) return;
  writeWatchers(statePath, readWatchers(statePath).filter((w) => w.pid !== pid));
}

export function liveWatcher({ statePath, isAlive = isLive }) {
  const live = readWatchers(statePath).filter((w) => isAlive(w));
  return live.length ? live.at(-1) : null;
}

export function driverTier({ statePath, env = process.env, isAlive = isLive }) {
  const watcher = liveWatcher({ statePath, isAlive });
  const path = watcher && sessionTranscript(watcher.sessionId, env);
  if (!path) return null;
  const r = lastRecord(path, (rec) => (lastUsageOf(rec) ? rec : null));
  return r && {
    watcher: true,
    model: r.message.model,
    effort: typeof r.effort === "string" ? r.effort : null,
    tokens: contextDepth(r.message.usage),
  };
}
