// Claude Code's trace export, kept on this machine (#789): a loopback collector that writes one span per line, the
// environment that points a session at it, and what tracing costs per tool call and per request. Only the attributes listed in KEPT
// are written; account identity, resource attributes, span events and any content are dropped on arrival.
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { median } from "./doctor.mjs";
import { eachRecord } from "../src/core/jsonl.mjs";

const KEPT = new Set([
  "duration_ms", "interaction.duration_ms", "ttft_ms", "first_content_ms", "attempt",
  "input_tokens", "output_tokens", "cache_read_tokens", "cache_creation_tokens",
  "model", "gen_ai.request.model", "effort", "tool_name", "tool_use_id",
  "request_id", "client_request_id", "gen_ai.response.id",
  "agent_id", "parent_agent_id", "hook_event", "hook_name", "decision", "source", "success",
]);
// Whatever telemetry the caller had set could send a session's spans off this machine, or log content.
const TELEMETRY_VAR = /^(?:OTEL_|BETA_TRACING_|ENABLE_BETA_TRACING|ENABLE_ENHANCED_TELEMETRY|CLAUDE_CODE_OTEL_|CLAUDE_CODE_ENABLE_TELEMETRY$|CLAUDE_CODE_ENHANCED_TELEMETRY)/i;
// The path under which a driver's sessions export, which is all that tells their spans from a leg's.
const DRIVEN_BASE = "/driven";
const EXPORT_INTERVAL_MS = 1000;
/** How long after a session's end its spans may still be on their way. */
export const DRAIN_MS = EXPORT_INTERVAL_MS + 500;

const scalar = (v = {}) => v.stringValue ?? v.boolValue ?? v.doubleValue ?? (v.intValue === undefined ? undefined : Number(v.intValue));
const epochMs = (nanos) => (/^\d+$/.test(String(nanos)) ? Number(BigInt(nanos) / 1_000_000n) : null);

/**
 * The spans of one OTLP/JSON trace export, times in epoch ms, only the allow-listed attributes left.
 * @returns {{name: string|null, start: number|null, end: number|null, traceId: string|null, spanId: string|null,
 *   parentSpanId: string|null, attrs: Record<string, string|number|boolean>}[]}
 */
export function cleanSpans(otlp) {
  return (otlp?.resourceSpans ?? []).flatMap((r) => r.scopeSpans ?? []).flatMap((s) => s.spans ?? []).map((span) => ({
    name: span.name ?? null,
    start: epochMs(span.startTimeUnixNano),
    end: epochMs(span.endTimeUnixNano),
    traceId: span.traceId ?? null,
    spanId: span.spanId ?? null,
    parentSpanId: span.parentSpanId || null,
    attrs: Object.fromEntries((span.attributes ?? []).filter((a) => KEPT.has(a.key)).map((a) => [a.key, scalar(a.value)]).filter(([, value]) => value !== undefined)),
  }));
}

/** Present once a span arrived from a leg's session. */
export const legMarker = (out) => `${out}.leg`;
/** Present once a span arrived from a driver's session. */
export const drivenMarker = (out) => `${out}.driven`;
/** Present once spans could not be written, holding why. */
export const lostMarker = (out) => `${out}.lost`;

function receive(out, req, res) {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const path = req.url.split("?")[0];
    if (req.method !== "POST" || !path.endsWith("/v1/traces")) return res.writeHead(404).end();
    let spans;
    try {
      spans = cleanSpans(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    } catch {
      return res.writeHead(400).end();
    }
    try {
      appendFileSync(out, spans.map((span) => `${JSON.stringify(span)}\n`).join(""));
      if (spans.length) writeFileSync(path.startsWith(`${DRIVEN_BASE}/`) ? drivenMarker(out) : legMarker(out), "");
    } catch (err) {
      // The collector's process prints nowhere, so the runner reads this. Should this write fail too, a session left with
      // no span at all is still reported.
      try { writeFileSync(lostMarker(out), `${err.message}\n`); } catch {}
      return res.writeHead(500).end();
    }
    return res.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
}

/**
 * Listens on 127.0.0.1 only (`port` 0 picks a free one) and appends every span it is sent to `out`. Rejects when `out`
 * cannot be written or the port cannot be bound.
 * @returns {Promise<{port: number, close: () => Promise<void>}>}
 */
export function startCollector({ out, port }) {
  return new Promise((resolve, reject) => {
    appendFileSync(out, "");
    // Windows lets an empty append onto a directory pass.
    if (!statSync(out).isFile()) throw new Error(`${out} is not a file`);
    const server = createServer((req, res) => receive(out, req, res));
    const close = () => new Promise((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve({ port: server.address().port, close }));
  });
}

const exportTo = (endpoint) => ({
  CLAUDE_CODE_ENABLE_TELEMETRY: "1",
  CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: "1",
  OTEL_TRACES_EXPORTER: "otlp",
  OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
  OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
  OTEL_TRACES_EXPORT_INTERVAL: String(EXPORT_INTERVAL_MS),
  BETA_TRACING_ENDPOINT: endpoint,
  // Hook spans exist only under detailed tracing, and each content attribute it adds is behind one of the switches below.
  ENABLE_BETA_TRACING_DETAILED: "1",
  OTEL_LOG_USER_PROMPTS: "0",
  OTEL_LOG_ASSISTANT_RESPONSES: "0",
  OTEL_LOG_TOOL_DETAILS: "0",
  OTEL_LOG_TOOL_CONTENT: "0",
  OTEL_LOG_RAW_API_BODIES: "0",
});

/** The environment that sends a session's spans to the collector on `port`, with all content logging switched off. */
export const tracingEnv = (port) => exportTo(`http://127.0.0.1:${port}`);

/** `tracingEnv` for a driver's session, whose spans the collector marks. */
export const drivenTracingEnv = (port) => exportTo(`http://127.0.0.1:${port}${DRIVEN_BASE}`);

/** `env` without any telemetry setting. */
export const withoutTracing = (env) => Object.fromEntries(Object.entries(env).filter(([key]) => !TELEMETRY_VAR.test(key)));

const outsideApi = ({ durationMs, durationApiMs }) => (durationMs == null || durationApiMs == null ? null : durationMs - durationApiMs);

/**
 * The median, over the pairs where it is known, of the extra time outside the API that tracing added, per tool call
 * and per request.
 * @param {{calls: number|null, requests?: number|null, off: {durationMs: number|null, durationApiMs: number|null},
 *   on: {durationMs: number|null, durationApiMs: number|null}}[]} pairs
 * @returns {{perCallMs: number|null, perRequestMs: number|null, pairs: number}} `pairs` counts those measured per tool call
 */
export function overheadOf(pairs) {
  const extrasPer = (count) => pairs.flatMap((pair) => {
    const before = outsideApi(pair.off);
    const after = outsideApi(pair.on);
    return pair[count] > 0 && before !== null && after !== null ? [(after - before) / pair[count]] : [];
  });
  const [perCall, perRequest] = ["calls", "requests"].map(extrasPer);
  const middle = (values) => (values.length ? median(values) : null);
  return { perCallMs: middle(perCall), perRequestMs: middle(perRequest), pairs: perCall.length };
}

// The requests of one leg's stream: the distinct replies in it.
function repliesIn(file) {
  if (!existsSync(file)) return null;
  const ids = new Set();
  eachRecord(file, (row) => {
    if (row.type === "assistant" && row.message?.id) ids.add(row.message.id);
  });
  return ids.size;
}

/** `overheadOf` a pass `cycle-bench.mjs overhead` recorded, its requests counted from the legs' streams. */
export function overheadFromPass(passDir) {
  const { measured } = JSON.parse(readFileSync(join(passDir, "overhead.json"), "utf8"));
  return overheadOf(measured.map((pair, i) => {
    const [off, on] = ["off", "on"].map((mode) => repliesIn(join(passDir, `pair-${i + 1}-${mode}.jsonl`)));
    return { ...pair, requests: off === on ? off : null };
  }));
}
