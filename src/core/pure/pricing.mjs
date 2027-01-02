// The one place model prices and context windows live. Both ride together because the
// context-depth gate needs the window and a second table would be a second thing to let drift.
// Prices are US dollars per million tokens.
//
// A row may carry `cacheRead`, the listed cache-read price. A row without `cacheRead` reads at
// CACHE_READ_DEFAULT_MULTIPLIER x its input price, and on the re-read date the pricing page listed
// every such row at exactly that multiple.
//
// A row may carry `longPrompt`, the tier a request pays whole once its prompt is longer than `over`
// tokens. priceAt picks the tier, so a caller that reads a row's `in` or `out` itself goes through it.

export const CACHE_READ_DEFAULT_MULTIPLIER = 0.1;

// Sources: https://platform.claude.com/docs/en/about-claude/pricing and
// https://platform.claude.com/docs/en/about-claude/models/overview
// Prices and windows verified against Claude Code 2.1.355 on 2026-12-22
export const PRICING = Object.freeze({
  // The date the two pages above were last re-read; the stamp carries the same date.
  asOf: "2026-12-22",
  models: Object.freeze({
    "claude-opus-5-6": Object.freeze({ in: 4, out: 20, cacheRead: 0.2, window: 1_000_000 }),
    "claude-opus-5-5": Object.freeze({ in: 4, out: 20, cacheRead: 0.2, window: 1_000_000 }),
    "claude-opus-5": Object.freeze({ in: 5, out: 25, window: 1_000_000 }),
    "claude-opus-4-8": Object.freeze({ in: 5, out: 25, window: 1_000_000 }),
    "claude-fable-5": Object.freeze({ in: 10, out: 50, window: 1_000_000 }),
    "claude-fable-5-1": Object.freeze({ in: 10, out: 50, cacheRead: 0.25, window: 1_000_000 }),
    "claude-fable-5-2": Object.freeze({ in: 8, out: 40, cacheRead: 0.2, window: 1_000_000 }),
    "claude-mythos-5": Object.freeze({ in: 10, out: 50, window: 1_000_000 }),
    "claude-mythos-5-1": Object.freeze({ in: 10, out: 50, cacheRead: 0.25, window: 1_000_000 }),
    "claude-mythos-5-2": Object.freeze({ in: 8, out: 40, cacheRead: 0.2, window: 1_000_000 }),
    "claude-sonnet-5-6": Object.freeze({ in: 2, out: 10, cacheRead: 0.1, window: 1_000_000 }),
    "claude-sonnet-5-5": Object.freeze({ in: 2, out: 10, cacheRead: 0.1, window: 1_000_000 }),
    // List price per the pricing page as of asOf.
    "claude-sonnet-5": Object.freeze({ in: 2, out: 10, window: 1_000_000 }),
    "claude-haiku-4-5-20251001": Object.freeze({ in: 1, out: 5, window: 200_000 }),
    // The long-prompt tier was read from the pricing page on 2027-01-02.
    "claude-haiku-5-5": Object.freeze({ in: 0.1, out: 0.5, window: 1_000_000, longPrompt: Object.freeze({ over: 100_000, in: 0.5, out: 2.5 }) }),
  }),
});

// The session and implementer models a planning estimate prices when the caller names none.
export const PLANNING_DEFAULT_MODELS = Object.freeze({ session: "claude-opus-5-6", implementer: "claude-sonnet-5-6" });

// The exact id, or null. Strict on purpose: the routing advisories, the impact ledger and
// dispatch-cost present what they compute as measured, so none of them may receive a price
// that was inferred for a model the table has never heard of.
export function priceFor(model) {
  if (typeof model !== "string" || model === "") return null;
  return PRICING.models[model] ?? null;
}

// The row a request with `promptTokens` of prompt pays: the row itself, or its long-prompt tier.
export function priceAt(price, promptTokens) {
  const tier = price.longPrompt;
  return tier && promptTokens > tier.over ? { ...price, in: tier.in, out: tier.out } : price;
}

// Cache-read cost for `tokens`, in per-million-weighted units (doctor divides by 1e6). The
// unlisted branch keeps the operation order the flat rate used, so every figure for a row with
// no listed cache-read price is bit-identical to what it was before.
export function cacheReadDollars(tokens, price) {
  return price.cacheRead !== undefined
    ? tokens * price.cacheRead
    : tokens * price.in * CACHE_READ_DEFAULT_MULTIPLIER;
}

// `claude-<family>-<n>[-<n>...][-<8-digit date>]`. Anything else (a family after the version, a
// non-numeric suffix, a family the table does not price) does not parse and gets no fallback.
const MODEL_ID = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+(?:-\d+)*?)(?:-\d{8})?$/;

export function parseModelId(id) {
  const m = MODEL_ID.exec(id);
  if (!m) return null;
  const version = m[2].split("-").map(Number);
  // A lone date stamp is not a version: no real model line has a segment this large.
  if (version.some((n) => n > 99)) return null;
  return { family: m[1], version };
}

export function compareSegments(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if (x !== y) return x - y;
  }
  return 0;
}

// A provisional price for a model the table has no row for — only when the model is NEWER than
// every priced model of its family, so a future `claude-opus-5-9` prices as Opus 5.6. An older
// model is deliberately not covered: its price may differ from the newest sibling's (Sonnet 4.6
// is $3/$15 against Sonnet 5.6's $2/$10), and a plausible wrong figure is worse than an exclusion.
// Doctor reports what this returns on its own line and never folds it into a measured figure.
export function provisionalPriceFor(model) {
  if (typeof model !== "string" || priceFor(model)) return null;
  const parsed = parseModelId(model);
  if (!parsed) return null;
  let best = null;
  for (const [id, price] of Object.entries(PRICING.models)) {
    const known = parseModelId(id);
    if (!known || known.family !== parsed.family) continue;
    if (!best || compareSegments(known.version, best.version) > 0) best = { id, price, version: known.version };
  }
  if (!best || compareSegments(parsed.version, best.version) < 0) return null;
  return { price: best.price, basedOn: best.id };
}

// A 1h cache write costs 2.00x the input price, a 5m write 1.25x. Named once, beside the other
// module-level constants, because the same two numbers price the exact path and both band edges.
export const CACHE_WRITE_1H_MULTIPLIER = 2.0;
export const CACHE_WRITE_5M_MULTIPLIER = 1.25;

// The pricing page's fast mode section, read 2026-12-30: every model it lists costs twice its
// standard row, and the caching multipliers apply on top, so the whole request scales.
const FAST_MODE_MULTIPLIER = 2;

export function speedMultiplier(usage) {
  return usage.speed === "fast" ? FAST_MODE_MULTIPLIER : 1;
}

// One usage block's cache write: its token count and its dollars per million requests at `inputPrice`.
// The TTL breakdown wins when it names any tokens (`split`), and only otherwise the flat counter,
// priced at `flatMultiplier` because it does not say which TTL it was written with. Pricing, the
// token sums and doctor's cost band all read it here, so they cannot disagree about which one wins.
export function cacheWriteCost(usage, inputPrice, flatMultiplier = CACHE_WRITE_5M_MULTIPLIER) {
  const cc = usage.cache_creation ?? {};
  const h1 = cc.ephemeral_1h_input_tokens ?? 0;
  const m5 = cc.ephemeral_5m_input_tokens ?? 0;
  if (h1 + m5 > 0)
    return { split: true, tokens: h1 + m5, perMillion: h1 * inputPrice * CACHE_WRITE_1H_MULTIPLIER + m5 * inputPrice * CACHE_WRITE_5M_MULTIPLIER };
  const flat = usage.cache_creation_input_tokens ?? 0;
  return { split: false, tokens: flat, perMillion: flat * inputPrice * flatMultiplier };
}

// The four token counts one usage block stands for.
export function usageTokens(usage) {
  return {
    inputTokens: usage.input_tokens ?? 0,
    cacheWriteTokens: cacheWriteCost(usage, 0).tokens,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
  };
}

// A request's prompt length as the pricing page counts it: all input, cache reads and writes included.
export function promptTokensOf(usage) {
  const { inputTokens, cacheWriteTokens, cacheReadTokens } = usageTokens(usage);
  return inputTokens + cacheWriteTokens + cacheReadTokens;
}

// The token counts priced above, in a `message.usage` block and in its `cache_creation` object.
const PRICED_COUNTS = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"];
const CACHE_SPLIT_COUNTS = ["ephemeral_1h_input_tokens", "ephemeral_5m_input_tokens"];

// What one `message.usage` block lacks of those counts, and which counts it holds that nothing here
// prices. Either way its dollars cannot be trusted: an absent count is priced as zero.
export function usageFieldGaps(usage) {
  const cc = usage.cache_creation ?? {};
  const split = CACHE_SPLIT_COUNTS.some((key) => cc[key] != null);
  const missing = PRICED_COUNTS.filter((key) => usage[key] == null && !(key === "cache_creation_input_tokens" && split));
  const unpriced = (block, known, prefix) =>
    Object.keys(block).filter((key) => key.endsWith("_tokens") && !known.includes(key)).map((key) => prefix + key);
  return { missing, unknown: [...unpriced(usage, PRICED_COUNTS, ""), ...unpriced(cc, CACHE_SPLIT_COUNTS, "cache_creation.")] };
}

// Dollars for one request's usage against a given price row. Both the strict and the provisional
// entry points go through it, so the two can never disagree about how a record is priced.
function priceUsage(usage, row) {
  const p = priceAt(row, promptTokensOf(usage));
  const tokens = usageTokens(usage);
  // 39% of observed cache writes are 1h (2.00x), so the TTL breakdown is priced rather than assumed.
  const perMillion =
    tokens.inputTokens * p.in +
    cacheWriteCost(usage, p.in).perMillion +
    cacheReadDollars(tokens.cacheReadTokens, p) +
    tokens.outputTokens * p.out;
  return (perMillion * speedMultiplier(usage)) / 1e6;
}

// Dollars for one request. Returns null when the model is not in the pricing table, so the
// caller can report it and exclude it instead of silently defaulting to a price. Strict on
// purpose: dispatch-cost and the routing advisories call this and present the result as measured.
export function costUSD(usage, model) {
  const p = priceFor(model);
  return p ? priceUsage(usage, p) : null;
}

// The estimate for a model newer than anything priced in its family (provisionalPriceFor above owns
// the rule). Never folded into a measured figure: summarizeSession tallies it on its own.
export function provisionalCostUSD(usage, model) {
  const provisional = provisionalPriceFor(model);
  return provisional ? { dollars: priceUsage(usage, provisional.price), basedOn: provisional.basedOn } : null;
}
