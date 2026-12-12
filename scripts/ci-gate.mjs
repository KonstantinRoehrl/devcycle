#!/usr/bin/env node
// Decides validate.yml's `CI passed` check from the results of the jobs it needs. Reads
// $NEEDS_JSON (`toJSON(needs)`) and $WINDOWS_REQUIRED from the environment.
import { pathToFileURL } from "node:url";

/** The jobs whose `skipped` result can count as a pass. */
export const SKIPPABLE = Object.freeze(["windows", "pr-title", "pr-issue-reference", "commit-convention"]);

/** Passes only when every needed job succeeded or was allowed to skip; `windows` may skip only
 *  when it was not required. */
export function gateVerdict(needs, { windowsRequired }) {
  const failures = [];
  for (const [id, { result }] of Object.entries(needs)) {
    if (result === "success") continue;
    if (result !== "skipped" || !SKIPPABLE.includes(id)) failures.push(`${id}: ${result}`);
    else if (id === "windows" && windowsRequired) failures.push("windows: skipped, but the changes job said Windows must run");
  }
  return { ok: failures.length === 0, failures };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { ok, failures } = gateVerdict(JSON.parse(process.env.NEEDS_JSON), {
    windowsRequired: process.env.WINDOWS_REQUIRED !== "false",
  });
  if (ok) {
    console.log("CI passed: every needed job succeeded or was allowed to skip");
    process.exit(0);
  }
  console.error(failures.join("\n"));
  process.exit(1);
}
