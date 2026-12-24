#!/usr/bin/env node
// Forwarding stub, kept until #608 (docs/design/README.md § 20.3): the comparison is
// `contractStaleness` in scripts/self-dev-check.mjs, and this prints only its message. It does not run
// `--preflight`, which would rewrite the installed-plugin baseline the finish stage compares against.
// It gains no behaviour of its own: every comparison outcome exits 0, a usage error exits 1.
//   --plugin-root <path>  the installed plugin
//   --repo-root <path>    the repo whose evidence contract it is compared with
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { contractStaleness } from "./self-dev-check.mjs";

try {
  const { flags } = parseFlags(process.argv.slice(2), { "--plugin-root": "value", "--repo-root": "value" });
  const pluginRoot = requireValue(flags, "--plugin-root");
  if (pluginRoot === undefined) throw new Error("--plugin-root requires a path argument");
  const repoRoot = requireValue(flags, "--repo-root");
  if (repoRoot === undefined) throw new Error("--repo-root requires a path argument");
  console.log(contractStaleness({ pluginRoot, repoRoot }).message);
} catch (err) {
  console.error(`contract-staleness-check: ${err.message}`);
  process.exit(1);
}
