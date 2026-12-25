// Which stamped platform facts a Claude Code release may have changed. docs/platform-assumptions/retest-terms.json
// lists, per stamped item, the words whose appearance in the changelog should send someone back to it, and the
// release up to which the changelog has been read. This module owns that file's shape (validate check 43) and the
// match; scripts/platform-sources.mjs `staleness` is the command around it.
import { scanStamps } from "./assumption-register.mjs";
import { ASSUMPTIONS_DOC } from "./doc-paths.mjs";
import { FACTS_DOC, PLATFORM_NOTES } from "./platform-facts.mjs";
import { SEMVER_RE, cmpSemver } from "./semver.mjs";

export const TERMS_JSON = "docs/platform-assumptions/retest-terms.json";
export const STAMPED_DOCS = Object.freeze([ASSUMPTIONS_DOC, PLATFORM_NOTES, FACTS_DOC]);

const ITEM_HEADING = /^#{2,3} (?:(\([a-z]+\)) |(A-\d+) — )/;
const ANY_HEADING = /^#{2,3} /;
const RELEASE_HEADING = /^\*\*(\d+\.\d+\.\d+)\*\*\s*$/;
const BULLET = /^\s*[*-] /;
const PAGE_LINK = /code\.claude\.com\/docs\/en\/([a-z0-9][a-z0-9/-]*)/g;
const URL_TEXT = /https?:\/\/[^\s)]+/g;
const PAGE_NAME = /`([a-z0-9][a-z0-9/-]*)` docs page/g;
const MARKDOWN_ESCAPE = /\\([!-/:-@[-`{-~])/g;

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const pagesOf = (text) => [...new Set([PAGE_LINK, PAGE_NAME].flatMap((re) => [...text.matchAll(re)].map((m) => m[1])))];
// A row's name is its first cell without a trailing parenthesis, so a reworded gloss keeps its terms.
const rowKey = (line) => line.split("|")[1].replaceAll("`", "").replace(/\s*\(.*$/, "").trim();

// One item per stamp in a stamped doc: a table row, or the lettered or A-<n> section the stamp sits in.
export function stampedItems(text) {
  const lines = text.split("\n");
  return scanStamps(text).map(({ line, stamp }) => {
    const version = stamp?.version ?? null;
    const own = lines[line - 1];
    if (own.startsWith("|")) return { key: rowKey(own), line, version, pages: pagesOf(own) };
    let start = line - 1;
    while (start >= 0 && !ANY_HEADING.test(lines[start])) start--;
    const heading = ITEM_HEADING.exec(lines[start] ?? "");
    const next = lines.findIndex((l, i) => i > start && ANY_HEADING.test(l));
    const section = lines.slice(Math.max(start, 0), next === -1 ? lines.length : next).join("\n");
    return { key: heading ? heading[1] ?? heading[2] : `line ${line}`, line, version, pages: pagesOf(section) };
  });
}

function entryErrors(entry) {
  if (!isPlainObject(entry) || !Array.isArray(entry.terms) || !entry.terms.every((t) => typeof t === "string" && t.trim() !== "")) return ["terms must be an array of non-empty strings"];
  if (!entry.terms.length && !(typeof entry.reason === "string" && entry.reason.trim() !== "")) return ["has no terms and no reason"];
  return [];
}

// `docs` maps each stamped doc's path to its text. Every stamped item needs an entry, and every entry an item.
export function termsErrors(registry, docs) {
  if (!isPlainObject(registry) || !isPlainObject(registry.items)) return ["needs a readThrough version and an items object"];
  const errors = SEMVER_RE.test(registry.readThrough ?? "") ? [] : [`readThrough "${registry.readThrough}" is not X.Y.Z`];
  for (const [path, text] of Object.entries(docs)) {
    const entries = isPlainObject(registry.items[path]) ? registry.items[path] : {};
    const keys = stampedItems(text).map((item) => item.key);
    for (const key of new Set(keys.filter((k, i) => keys.indexOf(k) !== i))) errors.push(`${path}: two stamped items are named "${key}"`);
    for (const key of new Set(keys)) if (!Object.hasOwn(entries, key)) errors.push(`${path}: stamped item "${key}" has no entry`);
    for (const [key, entry] of Object.entries(entries)) {
      if (!keys.includes(key)) errors.push(`${path}: entry "${key}" names no stamped item`);
      errors.push(...entryErrors(entry).map((message) => `${path}: entry "${key}" ${message}`));
    }
  }
  for (const path of Object.keys(registry.items)) if (!Object.hasOwn(docs, path)) errors.push(`"${path}" is not a stamped doc`);
  return errors;
}

// The changelog page as releases, newest first, each with its bullet lines.
export function changelogReleases(text) {
  const releases = [];
  for (const line of text.split("\n")) {
    const version = RELEASE_HEADING.exec(line)?.[1];
    if (version) releases.push({ version, lines: [] });
    else if (BULLET.test(line)) releases.at(-1)?.lines.push(line.trim());
  }
  return releases;
}

const later = (a, b) => (cmpSemver(a, b) >= 0 ? a : b);
const linksOneOf = (line, pages) => [...line.matchAll(PAGE_LINK)].some(([, page]) => pages.includes(page));

// Matches every stamped item against the releases after the later of its stamp and readThrough, up to the installed
// one. `unknown` holds a reason for each part of that range the changelog text did not cover.
export function firedTriggers({ registry, docs, releases, installed }) {
  const fired = [];
  const unknown = [];
  const newest = releases[0]?.version ?? null;
  const oldest = releases.at(-1)?.version ?? null;
  let checked = 0;
  for (const [path, text] of Object.entries(docs)) {
    for (const item of stampedItems(text)) {
      checked++;
      const at = `${path}:${item.line}: ${item.key}`;
      if (!item.version) {
        unknown.push(`${at}: its stamp is unreadable`);
        continue;
      }
      const from = later(item.version, registry.readThrough);
      if (cmpSemver(installed, from) <= 0) continue;
      if (!newest || cmpSemver(newest, installed) < 0 || cmpSemver(oldest, from) > 0) {
        unknown.push(`${at}: the changelog read covers ${newest ? `${oldest} to ${newest}` : "no release"}, not ${from} to ${installed}`);
        continue;
      }
      const terms = registry.items[path]?.[item.key]?.terms ?? [];
      const hit = (published) => {
        // The changelog page escapes markdown outside code spans, as in agent\_type.
        const line = published.replace(MARKDOWN_ESCAPE, "$1");
        // A term such as /goal must not match a docs address; links count through `pages` alone.
        return terms.some((t) => line.replace(URL_TEXT, "").toLowerCase().includes(t.toLowerCase())) || linksOneOf(line, item.pages);
      };
      const matches = releases
        .filter(({ version }) => cmpSemver(version, from) > 0 && cmpSemver(version, installed) <= 0)
        .flatMap(({ version, lines }) => lines.filter(hit).map((line) => ({ version, line })));
      if (matches.length) fired.push({ path, line: item.line, key: item.key, stamped: item.version, matches });
    }
  }
  // An unread changelog is unknown even when every item already had nothing left to read.
  if (!newest && !unknown.length) unknown.push("the changelog read covers no release");
  return { checked, fired, unknown };
}
