// A usage limit as a headless session's stream-json reports it (docs/platform-notes.md § (k)), by
// three signals this module owns: (a) a rejected `rate_limit_event`, whose `resetsAt` (epoch seconds)
// is when the window reopens, (b) a `system/api_retry` event waiting for a limit's `resets_at`, and
// (c) an error result whose text names the limit, the reset being its `|<epoch seconds>` suffix.
// The unattended driver and the planning benchmark both wait one out, so both read it here. The same
// pattern also labels an interactive session's API-error text
// (`stopLabel`) for /devcycle:continue's recovery gate. The overage fields of a rejected event are
// documented by the Agent SDK's `SDKRateLimitEvent`, not probed, so an absent field reads as
// `unknown` (the `rate-limit-event` row of `references/platform-sources.md` § Facts).

import { SYNTHETIC_MODEL } from "../src/core/pure/depth-bands.mjs";

// What a result's or an interactive API error's text says when a usage limit ended the session. No
// probe recorded this wording: docs/platform-notes.md § (k) covers only the structured
// `rate_limit_event`, which callers read first.
export const USAGE_LIMIT_TEXT = /usage limit|rate limit|hit your (?:[\w-]+ )?limit|session limit|weekly limit/i;

// How long past a limit's reset a waiter sleeps before its next session, so it never starts a
// session the instant the window reopens.
export const RESET_MARGIN_MS = 60_000;

// The rate-limit fields a rejected event may carry into a log line, in log order; any other field
// (an account identifier among them) never leaves `rejectedLimit`.
export const LIMIT_INFO_FIELDS = Object.freeze([
  "status", "resetsAt", "rateLimitType", "overageStatus", "overageResetsAt", "overageDisabledReason", "errorCode", "overageEnabled",
]);

const present = (value) => typeof value === "string" && value !== "";

/**
 * The limit a stream-json event reports.
 * @param {object} event one parsed stream-json line
 * @returns {{resetAt: number|null, credits: "in-use"|"unavailable"|"unknown", reason: string|null, info: object}|null}
 *   for a rejected `rate_limit_event`: the reset in epoch seconds (null when the event gives none);
 *   whether usage credits carry the session on (`unavailable` when credits are required, overage is rejected
 *   or disabled, checked first; `in-use` when overage is allowed; `unknown` when the event says neither);
 *   the disabled reason or error code behind it (null when it has none); and the documented
 *   `LIMIT_INFO_FIELDS` the event carries. null for any other event
 */
export function rejectedLimit(event) {
  if (event?.type !== "rate_limit_event" || event.rate_limit_info?.status !== "rejected") return null;
  const raw = event.rate_limit_info;
  const resetAt = raw.resetsAt;
  const unavailable = raw.errorCode === "credits_required" || raw.overageStatus === "rejected" || present(raw.overageDisabledReason);
  const spending = raw.overageStatus === "allowed" || raw.overageStatus === "allowed_warning";
  return {
    resetAt: typeof resetAt === "number" ? resetAt : null,
    credits: unavailable ? "unavailable" : spending ? "in-use" : "unknown",
    reason: present(raw.overageDisabledReason) ? raw.overageDisabledReason : present(raw.errorCode) ? raw.errorCode : null,
    info: Object.fromEntries(LIMIT_INFO_FIELDS.filter((field) => field in raw).map((field) => [field, raw[field]])),
  };
}

/**
 * The limit an error result's text reports.
 * @param {string} resultText the result event's `result` string
 * @returns {{resetAt: number|null}|null} the `|<epoch seconds>` suffix as the reset (null when it has none); null when
 *   the text does not name a usage limit. The caller guards on the result being an error.
 */
export function textLimit(resultText) {
  if (!USAGE_LIMIT_TEXT.test(resultText)) return null;
  return { resetAt: Number(resultText.match(/\|(\d{9,})\b/)?.[1]) || null };
}

/**
 * The limit a request retry is waiting out (the `result-failure-fields` row of `references/platform-sources.md` § Facts).
 * @param {object|null} event one parsed stream-json line
 * @returns {{resetAt: number, credits: "unknown", reason: null, info: object, signal: "api_retry"}|null} null for any
 *   event but a `system/api_retry` whose `usage_limit` carries a reset
 */
export function retryLimit(event) {
  const limit = event?.type === "system" && event.subtype === "api_retry" ? event.usage_limit : null;
  if (typeof limit?.resets_at !== "number") return null;
  const type = present(limit.rate_limit_type) ? { rateLimitType: limit.rate_limit_type } : {};
  return { resetAt: limit.resets_at, credits: "unknown", reason: null, info: { resetsAt: limit.resets_at, ...type }, signal: "api_retry" };
}

/**
 * The retry still pending after `event`: a retry is a request in progress, so output from a model ends it.
 * @param {object|null} pending the last `system/api_retry` event, or null
 * @param {object} event one parsed stream-json line
 */
export function pendingRetry(pending, event) {
  if (event?.type === "system" && event.subtype === "api_retry") return event;
  return event?.type === "assistant" && event.message?.model !== SYNTHETIC_MODEL ? null : pending;
}

/**
 * The limit a session ended on. A status on the result decides first: any but a 429 is no usage limit.
 * @param {{seen: object|null, retry: object|null, result: object|null}} session `seen` the last `rejectedLimit`,
 *   `retry` the last `pendingRetry`, `result` the result event, null when none came
 */
export function endingLimit({ seen, retry, result }) {
  if (result && result.is_error !== true) return seen;
  if (typeof result?.api_error_status === "number" && result.api_error_status !== 429) return null;
  return seen ?? retryLimit(retry) ?? (typeof result?.result === "string" ? textLimit(result.result) : null);
}

/** Milliseconds to wait out a limit resetting at `resetAt` (epoch seconds) from `nowMs`: to the reset plus the margin, never negative. */
export const resetWaitMs = (resetAt, nowMs) => Math.max(resetAt * 1000 - nowMs, 0) + RESET_MARGIN_MS;

/**
 * Why an interactive session stopped, from its last API error's text.
 * @param {string|null|undefined} apiErrorText the text of the transcript's last `isApiErrorMessage` entry
 * @returns {"usage-limit"|"api-error"|"unknown"} "unknown" when there is no text (null, undefined or
 *   blank); "usage-limit" when the text names a usage limit; "api-error" for any other text
 */
export function stopLabel(apiErrorText) {
  if (!apiErrorText?.trim()) return "unknown";
  return USAGE_LIMIT_TEXT.test(apiErrorText) ? "usage-limit" : "api-error";
}
