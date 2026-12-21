#!/usr/bin/env node
// Forwarding stub, kept until #608 (docs/design/README.md § 20.3): the cross-reference checks live in
// scripts/validate.mjs as checks 4, 40 and 41, and this runs exactly those. It keeps the old exit
// semantics and gains no behaviour of its own.
//   --dir <path>  the tree to check, default the working directory
//   --strict      exit with validate's status; without it a finding (validate's exit 1) is advisory and
//                 exits 0, and any other outcome (validate's exit 2 or an unlisted code, or no spawn) exits 1
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFlags, requireValue } from "./cli-flags.mjs";

let dir;
let strict;
try {
  const { flags } = parseFlags(process.argv.slice(2), { "--dir": "value", "--strict": "none" });
  dir = resolve(requireValue(flags, "--dir") ?? process.cwd());
  strict = "--strict" in flags;
} catch (err) {
  console.error(`xref-check: ${err.message}`);
  process.exit(1);
}

const validate = join(dirname(fileURLToPath(import.meta.url)), "validate.mjs");
const run = spawnSync(process.execPath, [validate, "--check", "4,40,41"], { cwd: dir, encoding: "utf8" });
if (run.error || run.status === null) {
  console.error(`xref-check: could not run validate: ${run.error?.message ?? `killed by ${run.signal}`}`);
  process.exit(1);
}
process.stdout.write(run.stdout);
process.stderr.write(run.stderr);
process.exitCode = strict ? run.status : run.status === 0 || run.status === 1 ? 0 : 1;
