// Where authoritative live Claude Code facts may be fetched from. references/platform-sources.json is the list; this module owns its shape (validate check 36) and the host allow-list every fetch passes.
export const SOURCES_JSON = "references/platform-sources.json";

const SOURCE_KINDS = ["mcp", "manifest", "page", "changelog", "digest"];

// True only for a plain https URL (no credentials, default port) whose host is exactly one of `hosts`.
export function isAllowedUrl(url, hosts) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === "https:" && !parsed.username && !parsed.password && parsed.port === "" && hosts.includes(parsed.hostname);
}

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === "string" && value !== "";

function hostErrors(allowedHosts) {
  if (!Array.isArray(allowedHosts) || !allowedHosts.length || !allowedHosts.every(isNonEmptyString))
    return ["allowedHosts must be a non-empty array of host names"];
  const seen = new Set();
  const errors = [];
  for (const host of allowedHosts) {
    if (seen.has(host)) errors.push(`allowedHosts lists ${host} twice`);
    seen.add(host);
  }
  return errors;
}

function sourceErrors(source, i, ids, hosts, seenIds) {
  const at = `sources[${i}]`;
  const errors = [];
  if (!isPlainObject(source)) return [`${at}: id must be a non-empty string`];
  if (!isNonEmptyString(source.id)) errors.push(`${at}: id must be a non-empty string`);
  else if (seenIds.has(source.id)) errors.push(`${at}: id "${source.id}" is used twice`);
  else seenIds.add(source.id);
  if (!SOURCE_KINDS.includes(source.kind)) errors.push(`${at}: kind "${source.kind}" is not one of ${SOURCE_KINDS.join(", ")}`);
  const urlText = typeof source.url === "string" ? source.url : JSON.stringify(source.url);
  if (typeof source.url !== "string" || !isAllowedUrl(source.url.replaceAll("<page>", "page"), hosts))
    errors.push(`${at}: url "${urlText}" is not https on an allowed host`);
  if (typeof source.optional !== "boolean") errors.push(`${at}: optional must be true or false`);
  if (source.fallback !== null && !(typeof source.fallback === "string" && source.fallback !== source.id && ids.has(source.fallback)))
    errors.push(`${at}: fallback "${source.fallback}" names no other source`);
  if (source.kind === "mcp") {
    if ("maxBytes" in source) errors.push(`${at}: an mcp source takes no maxBytes`);
  } else if (!Number.isInteger(source.maxBytes) || source.maxBytes <= 0) errors.push(`${at}: maxBytes must be a positive integer`);
  return errors;
}

// The shape errors of a parsed source list, in document order and without a path prefix.
export function sourcesErrors(registry) {
  if (!isPlainObject(registry)) return ["top level is not an object"];
  const errors = hostErrors(registry.allowedHosts);
  if (!Array.isArray(registry.sources) || !registry.sources.length) return [...errors, "sources must be a non-empty array"];
  const hosts = Array.isArray(registry.allowedHosts) ? registry.allowedHosts.filter(isNonEmptyString) : [];
  const ids = new Set(registry.sources.filter(isPlainObject).map((s) => s.id).filter(isNonEmptyString));
  const seenIds = new Set();
  registry.sources.forEach((source, i) => errors.push(...sourceErrors(source, i, ids, hosts, seenIds)));
  return errors;
}
