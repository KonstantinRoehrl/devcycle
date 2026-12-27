// What counts as a test run in a shell command and how wide it is, for the profiler's labels and its `tests`
// table (#812). It reads commands sessions really typed: loops, groups, wrappers, several commands in one call.
// The guard on one report's `cmd:` is scripts/evidence-completeness-check.mjs's own.
import { basename } from "node:path";
import { shellSegments } from "./shell-words.mjs";

const PREFIX_WORDS = new Set(["do", "then", "else", "if", "elif", "while", "until", "!", "nohup", "command", "rtk", "proxy"]);
// Commands that run the command after them, each with its options that take the next word as their value.
const WRAPPERS = { env: /^-[uCS]$/, time: /^-[fo]$/, timeout: /^-[ks]$/, caffeinate: /^-[a-z]*[tw]$/, xargs: /^-[IELnPds]$/ };
const TEST_FILE_RE = /\.(test|spec)\.[a-z]+$|_test\.(py|go)$|(^|\/)test_[^/]*\.py$|\.py$|::/;
const SUITE_DIR_RE = /(^|\/)tests?(\/unit)?(\/(\.\.\.)?)?$/;
const DIRECTORY_RUNNER_RE = /^(jest|vitest|mocha|ava|pytest|unittest|--test)$/;
const NAME_FILTER_RE = /^(-t|-k|-g|--grep|--filter|--include|--test-name-pattern|--testNamePattern)(=|$)/;
// Options and their values may stand before the script. A `test-…` word right before `run` or `test` is such a value.
const PART_SCRIPT_RE = /^(npm|pnpm|yarn|bun) (-\S+ ([^-\s]\S* )?|run )*test[:.-](?!\S* (run |test( |$)))/;
const RUNNERS = [
  /^(npm|pnpm|yarn|bun) (.* )?(run )?test([:.-]\S+)?( |$)/,
  /^((npx|bunx) )?(jest|vitest|mocha|ava|pytest|playwright test|ng test)\b/,
  /^python3? (.* )?-m (pytest|unittest)\b/,
  /^(go|cargo|swift|dotnet|flutter|mvn|gradle|gradlew|make|xcodebuild) (.* )?test( |$)/,
  /^claude plugin test\b/,
];

function commandWords(segment) {
  // The brackets of a group are no words of the command.
  const words = segment.map((word) => word.replace(/^[({]+(?=[\w/.]|$)/, "").replace(/\)+$/, "")).filter(Boolean);
  let wrapper = null;
  let piped = false;
  let i = 0;
  while (i < words.length) {
    const name = basename(words[i]);
    if (PREFIX_WORDS.has(words[i]) || /^[A-Za-z_]\w*=/.test(words[i])) i += 1;
    else if (Object.hasOwn(WRAPPERS, name)) {
      wrapper = name;
      piped ||= name === "xargs";
      i += 1;
    } else if (wrapper && words[i].startsWith("-")) i += WRAPPERS[wrapper].test(words[i]) ? 2 : 1;
    else if (wrapper === "timeout") {
      wrapper = null; // this word is its duration
      i += 1;
    } else break;
  }
  const [head = "", ...rest] = words.slice(i);
  return { words: [basename(head), ...rest], piped };
}

function widthOf(segment) {
  const { words, piped } = commandWords(segment);
  const line = words.join(" ");
  // `--test` as a word of its own: one inside a quoted argument is a command some script was handed.
  if (!(words[0] === "node" && words.includes("--test")) && !RUNNERS.some((re) => re.test(line))) return "none";
  // A package script like `test:tools` runs the part of the tests it names.
  if (PART_SCRIPT_RE.test(line)) return "named";
  if (words.some((word) => NAME_FILTER_RE.test(word))) return "named";
  // `test` is a subcommand and no operand, unless a runner that takes directories comes before it.
  const subcommand = words.findIndex((word) => word === "test" || DIRECTORY_RUNNER_RE.test(word));
  const operands = words.filter((word, i) => i > 0 && !word.startsWith("-") && !(i === subcommand && word === "test"));
  // A list the shell fills in is a choice of files, whatever patterns its own command holds.
  if (piped || operands.some((word) => word.startsWith("$"))) return "named";
  // A pattern over every file of a directory is the suite, one over some of its names is not.
  if (operands.some((word) => SUITE_DIR_RE.test(word) || /(^|\/)\*+\.(test|spec)\./.test(word))) return "whole";
  // Go names packages, not files: a relative one without `./...` beside it is a choice of tests.
  if (words[0] === "go" && !operands.includes("./...") && operands.some((word) => /^\.\.?(\/|$)/.test(word))) return "named";
  return operands.some((word) => TEST_FILE_RE.test(word) || /(^|\/)tests?\//.test(word)) ? "named" : "whole";
}

/** Whether one segment of `shellSegments` runs tests. */
export const isTestRun = (segment) => widthOf(segment) !== "none";

/**
 * @param {string} command
 * @returns {"whole"|"named"|"none"} the widest test run in it: a whole suite, tests picked by file or name, or none
 */
export function testWidth(command) {
  const widths = shellSegments(command).map(widthOf);
  return ["whole", "named"].find((width) => widths.includes(width)) ?? "none";
}
