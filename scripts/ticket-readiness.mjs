#!/usr/bin/env node
// Owns the ticket-readiness rule that commands/cycle.md's triage cites: whether a ticket is ready
// to build from, by its acceptance criteria, the repo paths and symbols it names, and its open markers.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { parseFlags } from "./cli-flags.mjs";
import { isMain } from "./is-main.mjs";
import { lineFences, normalizeFileToken } from "./task-files.mjs";

const HEADING_RE = /^#{1,6}\s+(.*?)\s*#*\s*$/;
const CHECKLIST_RE = /^\s*[-*+]\s+\[[ xX]\]/;
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s+\S/;
const CODE_SPAN_RE = /`([^`\n]+)`/g;
const SYMBOL_RE = /^([A-Za-z_$][\w$]*)(?:\(\))?$/;
// Case-insensitive phrases and the uppercase-only words are separate passes so "todo" in prose
// stays a word, not a marker; matches are merged back into line order.
const PHRASE_MARKER_RE = /<tbd>|open question|decide at/gi;
const WORD_MARKER_RE = /\b(?:TBD|TODO)\b/g;
// "No open questions remain" states there are none: a negation word among the two words directly before the phrase,
// with no punctuation between and not the head of a hyphenated word ("no-op"), cancels it.
const NEGATED_RE = /(?:^|[^\w-])(?:no|none|zero|resolved|without)\s+(?:[\w'-]+\s+)?$/i;
const HOSTNAME_RE = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

const hasExtension = (token) => /\.[A-Za-z0-9]+$/.test(token.slice(token.lastIndexOf("/") + 1));

// Each line of the ticket outside a fenced block, with the text of the heading it sits under.
function* proseLines(text) {
  const fences = lineFences(text);
  let heading = "";
  for (const [i, line] of text.split("\n").entries()) {
    if (fences[i]) continue;
    const match = HEADING_RE.exec(line);
    if (match) heading = match[1];
    yield { line, heading, isHeading: Boolean(match) };
  }
}

function countCriteria(text) {
  let criteria = 0;
  for (const { line, heading, isHeading } of proseLines(text)) {
    if (isHeading) continue;
    if (CHECKLIST_RE.test(line) || (/acceptance/i.test(heading) && LIST_ITEM_RE.test(line))) criteria++;
  }
  return criteria;
}

// The path-like and symbol tokens of one line, in the order they appear.
function lineTokens(line) {
  const found = [];
  const bare = line.replace(CODE_SPAN_RE, (span, inner, index) => {
    const token = inner.trim();
    const symbol = SYMBOL_RE.exec(token);
    const path = /\s|:\/\//.test(token) ? null : normalizeFileToken(token);
    if (path) found.push({ index, token: path });
    else if (symbol) found.push({ index, token: symbol[1] });
    return " ".repeat(span.length);
  });
  for (const word of bare.matchAll(/\S+/g)) {
    if (word[0].includes("://")) continue;
    const path = normalizeFileToken(word[0], { declared: false });
    if (path?.includes("/") && hasExtension(path)) found.push({ index: word.index, token: path });
  }
  return found.sort((a, b) => a.index - b.index).map(({ token }) => token);
}

function namedPathsOf(text) {
  const seen = new Set();
  for (const { line } of proseLines(text)) for (const token of lineTokens(line)) seen.add(token);
  return [...seen];
}

function openMarkersOf(text) {
  const markers = [];
  for (const { line, heading, isHeading } of proseLines(text)) {
    if (isHeading) continue;
    const matches = [...line.matchAll(PHRASE_MARKER_RE), ...line.matchAll(WORD_MARKER_RE)];
    for (const match of matches.sort((a, b) => a.index - b.index)) {
      if (match[0].toLowerCase() === "open question" && NEGATED_RE.test(line.slice(0, match.index))) continue;
      markers.push(match[0]);
    }
    if (/open|questions/i.test(heading) && line.trimEnd().endsWith("?")) markers.push(line.trim());
  }
  return markers;
}

function git(repoRoot, args) {
  return spawnSync("git", ["-C", repoRoot, ...args], { encoding: "utf8" });
}

function resolvesAtHead(repoRoot, token) {
  if (SYMBOL_RE.test(token))
    return git(repoRoot, ["grep", "-q", "-w", "-F", "-e", token, "HEAD"]).status === 0;
  return git(repoRoot, ["--literal-pathspecs", "ls-files", "--", token]).stdout.trim() !== "";
}

// `example.com/guide/index.html` names a web page, not a repo file, unless the repo really has a directory by that name.
function isHostPath(repoRoot, token) {
  const [first, ...rest] = token.split("/");
  return rest.length > 0 && HOSTNAME_RE.test(first) && git(repoRoot, ["--literal-pathspecs", "ls-files", "--", `${first}/`]).stdout.trim() === "";
}

export function readiness(ticketText, { repoRoot }) {
  const criteria = countCriteria(ticketText);
  const namedPaths = namedPathsOf(ticketText).filter((token) => !isHostPath(repoRoot, token));
  const openMarkers = openMarkersOf(ticketText);
  return {
    ready: criteria >= 1 && namedPaths.length >= 1 && openMarkers.length === 0,
    criteria,
    namedPaths,
    unresolved: namedPaths.filter((token) => !resolvesAtHead(repoRoot, token)),
    openMarkers,
  };
}

function main(argv) {
  try {
    const { flags, positionals } = parseFlags(argv, { "--repo": "value" }, { allowPositionals: true, requireValues: "nonEmpty" });
    if (positionals.length !== 1) throw new Error("usage: ticket-readiness.mjs <ticket-file> [--repo <root>]");
    const text = readFileSync(positionals[0], "utf8");
    console.log(JSON.stringify(readiness(text, { repoRoot: resolve(flags["--repo"] ?? process.cwd()) })));
  } catch (error) {
    console.error(`ticket-readiness: ${error.message}`);
    process.exit(2);
  }
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
