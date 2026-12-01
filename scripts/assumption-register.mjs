// Validate check 35: the platform-assumption register is held to what a re-test needs. The register
// is the maintainer's index of what to re-test when a model or a Claude Code release lands: one
// entry per mechanism that assumes something about the platform, and a watch list of platform
// features that may overlap one. Only presence and shape are checked, never whether a stamp was
// truly verified. The stamp format's owner is pending PC3 (#460); until it lands this module holds
// the shape.
import { field } from "./md-field-core.mjs";
import { sectionText } from "./md-sections.mjs";
import { lineFences } from "./task-files.mjs";
import { ASSUMPTIONS_DOC } from "./doc-paths.mjs";

export const ENTRY_FIELDS = ["Assumption", "Why it exists", "Doc URL", "Verified", "Overlap", "Retest trigger", "Ablation", "Owner decision"];
export const STAMP_SHAPE = "verified against Claude Code X.Y.Z on YYYY-MM-DD";

const STAMP = /^verified against Claude Code \d+\.\d+\.\d+ on (\d{4}-\d{2}-\d{2})$/;
const HTTPS_URL = /^https:\/\/\S+$/;
const ENTRY_HEADING = /^### (A-\d+) — \S/;
const WATCH_HEADER = ["Feature", "URL", "Verified", "Disposition", "Mechanism ids"];
const WATCH_CELLS = WATCH_HEADER.length;
const SEPARATOR_CELL = /^:?-{3,}:?$/;

export function stampOk(text) {
  const m = STAMP.exec(text);
  if (!m) return false;
  const date = new Date(`${m[1]}T00:00:00Z`);
  // A date such as 2026-02-30 rolls over into March, so it prints back as a different day.
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === m[1];
}

// A line inside a fenced code block is example text: `lineFences` owns the fence pairing, and
// `md-sections.mjs` exports only the section split built on its own copy of it.
const outsideFences = (section) => {
  const fences = lineFences(section);
  return section.split("\n").filter((_, i) => !fences[i]);
};

const entryBlocks = (section) => {
  const blocks = [];
  for (const line of outsideFences(section)) {
    if (line.startsWith("### ")) blocks.push({ heading: line.replace(/\r$/, ""), lines: [] });
    else blocks.at(-1)?.lines.push(line);
  }
  return blocks.map(({ heading, lines }) => ({ heading, body: lines.join("\n") }));
};

const tableCells = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());

export function assumptionErrors(text) {
  const errors = [];
  const err = (message) => errors.push(`${ASSUMPTIONS_DOC}: ${message}`);
  const ids = new Set();

  const mechanisms = sectionText(text, "mechanisms");
  if (mechanisms === null) err('no "## Mechanisms" section');
  else {
    const blocks = entryBlocks(mechanisms);
    if (!blocks.length) err('"## Mechanisms" holds no "### A-<n> — <title>" entry');
    for (const { heading, body } of blocks) {
      const id = ENTRY_HEADING.exec(heading)?.[1];
      if (!id) {
        err(`heading "${heading}" is not "### A-<n> — <title>"`);
        continue;
      }
      if (ids.has(id)) err(`${id}: duplicate entry id`);
      ids.add(id);
      for (const name of ENTRY_FIELDS) {
        const value = field(body, name);
        if (!value) err(`${id}: missing ${name}`);
        else if (name === "Doc URL" && !HTTPS_URL.test(value)) err(`${id}: Doc URL "${value}" is not an https:// URL`);
        else if (name === "Verified" && !stampOk(value)) err(`${id}: Verified "${value}" is not "${STAMP_SHAPE}"`);
      }
    }
  }

  const watch = sectionText(text, "platform-overlap-watch-list");
  if (watch === null) err('no "## Platform-overlap watch list" section');
  else {
    const rows = outsideFences(watch).filter((line) => line.trim().startsWith("|"));
    const header = rows[0] ? tableCells(rows[0]) : [];
    const separator = rows[1] ? tableCells(rows[1]) : [];
    const tableOk = WATCH_HEADER.every((name, i) => header[i] === name) && header.length === WATCH_CELLS && separator.length === WATCH_CELLS && separator.every((cell) => SEPARATOR_CELL.test(cell));
    if (!tableOk) err(`watch list: expected the header "${WATCH_HEADER.join(" | ")}" first, then a "---" separator row`);
    else if (rows.length === 2) err('"## Platform-overlap watch list" holds no row');
    for (const line of tableOk ? rows.slice(2) : []) {
      const cells = tableCells(line);
      const feature = cells[0];
      if (cells.length !== WATCH_CELLS) {
        err(`watch list ${feature}: expected ${WATCH_CELLS} cells, got ${cells.length}`);
        continue;
      }
      const [, url, verified, disposition, idsCell] = cells;
      if (!HTTPS_URL.test(url)) err(`watch list ${feature}: URL "${url}" is not an https:// URL`);
      if (!stampOk(verified)) err(`watch list ${feature}: Verified "${verified}" is not "${STAMP_SHAPE}"`);
      if (disposition !== "adopted" && disposition !== "overlap") err(`watch list ${feature}: disposition "${disposition}" is not adopted or overlap`);
      if (idsCell === "—") {
        if (disposition === "overlap") err(`watch list ${feature}: an overlap row names no mechanism id`);
        continue;
      }
      for (const id of idsCell.split(",").map((s) => s.trim())) if (!ids.has(id)) err(`watch list ${feature}: names ${id}, which is no entry`);
    }
  }
  return errors;
}
