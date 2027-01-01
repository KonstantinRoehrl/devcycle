#!/usr/bin/env node
// The canary's check of the driver's command line: every flag an unattended session is started with must still be
// an option `claude --help` declares. The flags come from the driver's own sessionArgs, never a copied list.
import { readFileSync } from "node:fs";
import { sessionArgs } from "../src/execute/drive-execution.mjs";
import { surfaceArgs } from "../src/execute/drive-surface.mjs";
import { isMain } from "./is-main.mjs";
import { STATE_REL } from "../src/core/pure/devcycle-paths.mjs";

const OPTION_LINE = /^ {2}(-{1,2}[A-Za-z][\w-]*(?:, -{1,2}[A-Za-z][\w-]*)*)/;

// An effort other than the default and one plugin to turn off bring in the flags the driver adds only when needed.
export function driverFlags() {
  const surface = surfaceArgs({ drivePlugins: "none", list: { ok: true, plugins: [{ id: "other@marketplace", enabled: true, projectEnabled: false }] } });
  const args = sessionArgs({ stateRel: STATE_REL, model: "opus", effort: "high", surface });
  return [...new Set(args.filter((arg) => /^-{1,2}[A-Za-z]/.test(arg)))];
}

// Only an option's own declaration counts: descriptions mention other flags, removed ones included.
export function missingFlags(helpText, flags = driverFlags()) {
  const declared = new Set(helpText.split("\n").flatMap((line) => OPTION_LINE.exec(line)?.[1].split(", ") ?? []));
  return flags.filter((flag) => !declared.has(flag));
}

function main([path]) {
  let problems;
  try {
    problems = missingFlags(readFileSync(path, "utf8")).map((flag) => `the unattended driver passes ${flag}, which claude --help does not list`);
  } catch (err) {
    problems = [`cannot read the help text: ${err.message}`];
  }
  for (const problem of problems) console.error(problem);
  process.exit(problems.length ? 1 : 0);
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
