#!/usr/bin/env node
// Validates plugin manifests, command frontmatter, description budget,
// markdown fences, and cross-references between the plugin's own surface files.
// scripts/validate-checks.mjs owns the checks and runs them; this is the command line around it.
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { CHECKS, formatResult, runChecks } from "./validate-checks.mjs";

export { trackedFiles, recordStoreTrackingErrors, docsSubdirTrackingErrors } from "./validate-checks.mjs";

// `--check <id>[,<id>…]` runs only the named checks. Anything else on the command line is refused:
// a typo'd flag that ran the whole validation would read as a pass for the check the caller meant.
function parseCheckIds(args) {
  let ids = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    let value;
    if (arg === "--check") value = args[++i];
    else if (arg.startsWith("--check=")) value = arg.slice("--check=".length);
    else throw new Error(`unknown argument: ${arg}`);
    if (ids) throw new Error("--check given more than once — name every check in one comma-separated list");
    if (value === undefined || value.startsWith("--")) throw new Error("--check needs a comma-separated list of check ids");
    ids = value.split(",").map((id) => id.trim());
    if (ids.some((id) => id === "")) throw new Error(`--check list "${value}" has an empty check id`);
  }
  return ids === null ? null : [...new Set(ids)];
}

if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  let ids;
  try {
    ids = parseCheckIds(process.argv.slice(2));
  } catch (e) {
    console.error(`validate: ${e.message}`);
    process.exit(2);
  }
  const unknown = ids?.find((id) => !CHECKS.some((c) => c.id === id));
  if (unknown !== undefined) {
    console.error(`validate: unknown check id: ${unknown}`);
    process.exit(2);
  }
  const { status, stdout, stderr } = formatResult(runChecks(process.cwd(), ids));
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = status;
}
