#!/usr/bin/env node
// Says which hand-bumped pins nobody has looked at lately: the hygiene-sweep tool versions in
// references/hygiene-sweeps.json and the Node version in .nvmrc, whose check date is in .github/node-pin.json.
// A date means "nobody has looked since", not "a newer version exists": it reads local files and asks no registry.
// It runs at release and never in a pull request's checks, so a date that passes turns no unrelated PR red.
//
//   node scripts/pin-staleness.mjs [--today YYYY-MM-DD]
//
// Exit 0: no pin is stale. 1: a pin is stale. 2: bad usage, or a pin that is unreadable or inconsistent.
import { readFileSync } from "node:fs";
import { parseFlags } from "./cli-flags.mjs";
import { loadRegistry } from "./hygiene-registry.mjs";
import { isMain } from "./is-main.mjs";
import { isValidCalendarDate } from "./promotions.mjs";
import { SEMVER_RE } from "../src/core/pure/versions.mjs";
import { readJson } from "../src/core/json-file.mjs";

export const MAX_AGE_DAYS = 90;
export const NODE_PIN = ".github/node-pin.json";
const NVMRC = ".nvmrc";
const REGISTRY = "references/hygiene-sweeps.json";
const DAY_MS = 24 * 60 * 60 * 1000;

export function pins({ registry, nodePin }) {
  const tools = registry.tools
    .filter((tool) => tool.version !== "repo-toolchain")
    .map(({ id, version, checkedOn }) => ({ name: id, version, checkedOn, file: REGISTRY }));
  return [...tools, { name: "node", version: nodePin.version, checkedOn: nodePin.checkedOn, file: NVMRC }];
}

// A date after today is reported too: it would otherwise keep a pin unexamined for as long as the typo reaches.
// One day ahead passes: today is the UTC date, and a checkedOn written in local time can already be the next day.
export function stalePins(list, today) {
  return list
    .map((pin) => ({ ...pin, ageDays: (Date.parse(today) - Date.parse(pin.checkedOn)) / DAY_MS }))
    .filter(({ ageDays }) => ageDays > MAX_AGE_DAYS || ageDays < -1);
}

export function nodePinErrors(nvmrc, nodePin) {
  const { version, checkedOn } = nodePin ?? {};
  const errors = [];
  if (!SEMVER_RE.test(version ?? "")) errors.push(`${NODE_PIN}: version must be an exact MAJOR.MINOR.PATCH, got "${version}"`);
  if (nvmrc.trim() !== version) errors.push(`${NVMRC} holds ${nvmrc.trim()}, but ${NODE_PIN} records ${version}`);
  if (!isValidCalendarDate(checkedOn ?? "")) errors.push(`${NODE_PIN}: checkedOn must be a YYYY-MM-DD date, got "${checkedOn}"`);
  return errors;
}

export function report(list, today) {
  const stale = stalePins(list, today);
  if (!stale.length)
    return { text: `pin-staleness: ${list.length} pins, none last checked more than ${MAX_AGE_DAYS} days ago`, code: 0 };
  const lines = stale.map(({ file, name, version, checkedOn, ageDays }) =>
    `${file}: ${name} ${version}, last checked ${checkedOn}, ${ageDays < 0 ? "a date after today" : `${ageDays} days ago`}`);
  lines.push(`Compare each pin with its latest release, bump it or keep it, and set checkedOn either way (Node's is in ${NODE_PIN}).`);
  return { text: lines.join("\n"), code: 1 };
}

const ownFile = (path) => new URL(`../${path}`, import.meta.url);

function run(argv) {
  const { flags } = parseFlags(argv, { "--today": "value" }, { requireValues: "nonEmpty" });
  const today = flags["--today"] ?? new Date().toISOString().slice(0, 10);
  if (!isValidCalendarDate(today)) throw new Error(`--today requires a YYYY-MM-DD date, got "${today}"`);
  const nodePin = readJson(ownFile(NODE_PIN));
  const errors = nodePinErrors(readFileSync(ownFile(NVMRC), "utf8"), nodePin);
  if (errors.length) throw new Error(errors.join("; "));
  return report(pins({ registry: loadRegistry(), nodePin }), today);
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    const { text, code } = run(process.argv.slice(2));
    process.stdout.write(`${text}\n`);
    process.exitCode = code;
  } catch (err) {
    process.stderr.write(`pin-staleness: ${err.message}\n`);
    process.exitCode = 2;
  }
}
