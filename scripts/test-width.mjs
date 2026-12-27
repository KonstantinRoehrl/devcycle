// How wide a shell command's test run is, as one fixed word, for the profiler's `tests` table (#812). It reads
// commands sessions really typed: loops, groups, several commands in one call. The guard on one report's `cmd:`
// is scripts/evidence-completeness-check.mjs's own.
import { basename } from "node:path";
import { shellSegments } from "./shell-words.mjs";

const PREFIX_WORDS = new Set(["do", "then", "else", "if", "elif", "while", "until", "!", "time", "nohup", "env", "command", "rtk", "proxy", ""]);
const TEST_FILE_RE = /\.(test|spec)\.[a-z]+$|_test\.(py|go)$|(^|\/)test_[^/]*\.py$|\.py$|::/;
const SUITE_DIR_RE = /(^|\/)tests?(\/unit)?\/?$/;
const NAME_FILTER_RE = /^(-t|-k|-g|--grep|--filter|--include|--test-name-pattern|--testNamePattern)(=|$)/;
const RUNNERS = [
  /^(npm|pnpm|yarn|bun) (.* )?(run )?test(:\S+)?( |$)/,
  /^((npx|bunx) )?(jest|vitest|mocha|ava|pytest|playwright test|ng test)\b/,
  /^python3? (.* )?-m (pytest|unittest)\b/,
  /^(go|cargo|swift|dotnet|flutter|mvn|gradle|gradlew) (.* )?test( |$)/,
];

function commandWords(segment) {
  // An opening bracket of a group is no word of the command.
  const words = segment.map((word) => word.replace(/^[({]+(?=[\w/.]|$)/, ""));
  let i = 0;
  while (i < words.length && (PREFIX_WORDS.has(words[i]) || /^[A-Za-z_]\w*=/.test(words[i]) || words[i] === "-u" || words[i - 1] === "-u")) i += 1;
  const [head = "", ...rest] = words.slice(words[i] === "timeout" ? i + 2 : i);
  return [basename(head), ...rest];
}

function widthOf(segment) {
  const words = commandWords(segment);
  const line = words.join(" ");
  // `--test` as a word of its own: one inside a quoted argument is a command some script was handed.
  if (!(words[0] === "node" && words.includes("--test")) && !RUNNERS.some((re) => re.test(line))) return "none";
  // A package script like `test:tools` runs the part of the tests it names.
  if (/^\w+ (run )?test:/.test(line)) return "named";
  if (words.some((word) => NAME_FILTER_RE.test(word))) return "named";
  const operands = words.slice(1).filter((word) => !word.startsWith("-"));
  // A list the shell fills in is a choice of files, whatever patterns its own command holds.
  if (operands.some((word) => word.startsWith("$"))) return "named";
  // A pattern over every file of a directory is the suite, one over some of its names is not.
  if (operands.some((word) => SUITE_DIR_RE.test(word) || /(^|\/)\*+\.(test|spec)\./.test(word))) return "whole";
  return operands.some((word) => TEST_FILE_RE.test(word) || /(^|\/)tests?\//.test(word)) ? "named" : "whole";
}

/**
 * @param {string} command
 * @returns {"whole"|"named"|"none"} the widest test run in it: a whole suite, tests picked by file or name, or none
 */
export function testWidth(command) {
  const widths = shellSegments(command).map(widthOf);
  return ["whole", "named"].find((width) => widths.includes(width)) ?? "none";
}
