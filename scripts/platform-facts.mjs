// Validate check 37: every owner of a volatile Claude Code fact carries a verified stamp. Only presence
// and shape are checked, never whether a stamp was truly verified.
import { parseStamp, scanStamps, STAMP_SHAPE, SEPARATOR_CELL, tableCells } from "./assumption-register.mjs";
import { sectionText } from "./md-sections.mjs";

export const PLATFORM_NOTES = "docs/platform-notes.md";
export const FACTS_DOC = "references/platform-sources.md";
export const STAMPED_CODE_OWNERS = Object.freeze(["src/core/pure/pricing.mjs", "src/measure/depth-probe.mjs", "scripts/claude-settings.mjs"]);

const FACTS_FIELDS = ["Id", "Fact (fallback)", "Source", "Stamp"];
const FACTS_HEADER = `| ${FACTS_FIELDS.join(" | ")} |`;
const NOTE_HEADING = /^## \(([a-z]+)\)/;
const NOTE_STAMP = /^Stamp: (.*)\.$/;
const BLOCK_OPENER = /^(#|<!--)/;

const noteErrors = (text) => {
  const lines = text.split("\n").map((line) => line.trimEnd());
  return lines.flatMap((line, i) => {
    const letter = NOTE_HEADING.exec(line)?.[1];
    if (!letter) return [];
    const stamp = NOTE_STAMP.exec(lines.slice(i + 1).find((next) => next !== "") ?? "")?.[1];
    if (stamp !== undefined && parseStamp(stamp)) return [];
    return [`${PLATFORM_NOTES}: § (${letter}) does not open with a parseable "Stamp: ${STAMP_SHAPE}." line`];
  });
};

const isSeparator = (line) => {
  const cells = tableCells(line);
  return line.startsWith("|") && cells.length === FACTS_FIELDS.length && cells.every((cell) => SEPARATOR_CELL.test(cell));
};

const rowErrors = (line, index) => {
  const cells = tableCells(line);
  const name = cells[0].replaceAll("`", "") || `#${index + 1}`;
  const err = (message) => `${FACTS_DOC} § Facts: row ${name}: ${message}`;
  if (!line.startsWith("|")) return [err('does not open with "|"')];
  if (cells.length !== FACTS_FIELDS.length) return [err(`has ${cells.length} cells, not ${FACTS_FIELDS.length}`)];
  const errors = FACTS_FIELDS.filter((_, i) => !cells[i]).map((field) => err(`${field} is empty`));
  const stamp = cells[FACTS_FIELDS.indexOf("Stamp")];
  if (stamp && !parseStamp(stamp)) errors.push(err(`unparseable stamp "${stamp}"`));
  return errors;
};

const factsErrors = (text) => {
  const section = sectionText(text, "facts");
  if (section === null) return [`${FACTS_DOC}: no ## Facts table`];
  const lines = section.split("\n").map((line) => line.trim());
  const start = lines.findIndex((line) => line.startsWith("|"));
  if (lines[start] !== FACTS_HEADER) return [`${FACTS_DOC} § Facts: the header is not "${FACTS_HEADER}"`];
  if (!isSeparator(lines[start + 1] ?? "")) return [`${FACTS_DOC} § Facts: no "---" separator row follows the header`];
  // Markdown reads every line up to the next blank one as a row, with or without its leading pipe, unless the line opens another block.
  const body = lines.slice(start + 2);
  const end = body.findIndex((line) => line === "" || BLOCK_OPENER.test(line));
  const stop = end === -1 ? body.length : end;
  const rows = [...body.slice(0, stop), ...body.slice(stop).filter((line) => line.startsWith("|"))];
  if (!rows.length) return [`${FACTS_DOC} § Facts: the table holds no row`];
  return rows.flatMap(rowErrors);
};

const ownerErrors = ({ path, text }) => {
  const found = scanStamps(text);
  if (!found.length) return [`${path}: carries no verified stamp`];
  return found.filter(({ stamp }) => !stamp).map((o) => `${path}:${o.line}: unparseable stamp "${o.text}"`);
};

export function platformFactErrors({ notes, sources, owners }) {
  return [
    ...(notes === null ? [] : noteErrors(notes)),
    ...(sources === null ? [] : factsErrors(sources)),
    ...owners.flatMap(ownerErrors),
  ];
}
