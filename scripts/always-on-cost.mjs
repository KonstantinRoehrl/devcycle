#!/usr/bin/env node
// The plugin's always-on token cost: the figure `claude plugin details` reports for what the plugin adds
// to every session, and with --diff <ref> its change against that ref. Warn-only: the report prints a
// `::warning` workflow command when the figure grew or could not be measured, and exits 0 either way.
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import platform from "../workflows/lib/platform.js";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { isMain } from "./is-main.mjs";
import { makeTempDir } from "./temp-dir.mjs";

const CELL = "(?:<\\s*|~)?[\\d.,]+k?";
const ROW = new RegExp(`^\\s*(\\S+)\\s+(${CELL})\\s+(${CELL})\\s*$`);

export function parseDetails(text) {
  const lines = text.split("\n");
  const total = text.match(/^\s*Always-on:\s+~?(\d[\d,]*)\s*tok/m);
  const header = lines.findIndex((l) => /^\s*component\s+always-on\s+on-invoke\s*$/.test(l));
  const components = [];
  if (header !== -1) {
    for (const line of lines.slice(header + 1)) {
      if (line.trim() === "") break;
      const row = line.match(ROW);
      if (row) components.push({ name: row[1], alwaysOn: row[2], onInvoke: row[3] });
    }
  }
  return { alwaysOn: total ? Number(total[1].replaceAll(",", "")) : null, components };
}

const unmeasured = (error) => ({ alwaysOn: null, components: [], error });

// The config dir is emptied on purpose: a signed-in, online CLI counts on a different path (~1,367 vs
// ~991 for this plugin, measured 2026-12-10) than an unauthenticated one, so a developer's machine and a
// CI runner would otherwise report figures that cannot be compared.
export function measure(pluginDir, { env = process.env } = {}) {
  let name;
  try {
    name = JSON.parse(readFileSync(join(pluginDir, ".claude-plugin", "plugin.json"), "utf8")).name;
  } catch (err) {
    return unmeasured(`cannot read ${join(".claude-plugin", "plugin.json")}: ${err.code ?? err.message}`);
  }
  const configDir = makeTempDir("always-on-config-");
  try {
    const childEnv = { ...env, CLAUDE_CONFIG_DIR: configDir, CI: "true" };
    const spec = platform.spawnSpec("claude", ["--plugin-dir", pluginDir, "plugin", "details", name], { env: childEnv });
    const r = spawnSync(spec.file, spec.args, {
      encoding: "utf8",
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      ...spec.options,
      windowsHide: true,
    });
    if (r.error) return unmeasured(`claude could not start (${r.error.code ?? r.error.message})`);
    if (r.status !== 0) return unmeasured(r.stderr.split("\n")[0].trim() || `claude exited ${r.status}`);
    const parsed = parseDetails(r.stdout);
    if (parsed.alwaysOn === null) return unmeasured("claude plugin details printed no Always-on line");
    return { ...parsed, error: null };
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
}

const git = (root, args) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });

function measureAt(root, ref) {
  const dir = makeTempDir("always-on-base-");
  try {
    const added = git(root, ["worktree", "add", "--detach", dir, ref]);
    if (added.status !== 0) return unmeasured(`cannot check out ${ref}: ${added.stderr.split("\n")[0].trim()}`);
    return measure(dir);
  } finally {
    git(root, ["worktree", "remove", "--force", dir]);
  }
}

const signed = (n) => (n > 0 ? `+${n}` : `${n}`);

function summaryMarkdown(ref, base, head) {
  const figure = (m) => (m.error === null ? String(m.alwaysOn) : "—");
  const delta = base.error === null && head.error === null ? signed(head.alwaysOn - base.alwaysOn) : "—";
  return [
    "### Always-on token cost",
    "",
    "Estimate from `claude plugin details`, run offline; a signed-in CLI reports a different figure.",
    "",
    "| | always-on tok |",
    "| --- | ---: |",
    `| base (${ref}) | ${figure(base)} |`,
    `| head | ${figure(head)} |`,
    `| delta | ${delta} |`,
    ...(head.components.length
      ? [
          "",
          "| component | always-on | on-invoke |",
          "| --- | ---: | ---: |",
          ...head.components.map((c) => `| ${c.name} | ${c.alwaysOn} | ${c.onInvoke} |`),
        ]
      : []),
    "",
    "",
  ].join("\n");
}

function usage(message) {
  console.error(`always-on-cost: ${message}`);
  console.error("always-on-cost: usage: always-on-cost.mjs [--diff <git-ref> [--summary <path>]]");
  process.exit(2);
}

function main(argv) {
  let flags;
  let ref;
  let summary;
  try {
    ({ flags } = parseFlags(argv, { "--diff": "value", "--summary": "value" }));
    ref = requireValue(flags, "--diff", "a git ref");
    summary = requireValue(flags, "--summary");
  } catch (err) {
    usage(err.message);
  }
  if (summary !== undefined && ref === undefined) usage("--summary needs --diff <git-ref>");
  const root = process.cwd();
  if (ref !== undefined && git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).status !== 0)
    usage(`unknown git ref "${ref}"`);

  const head = measure(root);
  if (ref === undefined) {
    if (head.error !== null) return console.log(`always-on: not measured — ${head.error}`);
    console.log(`always-on: ${head.alwaysOn} tok (claude plugin details, offline estimate)`);
    for (const c of head.components) console.log(`${c.name}  ${c.alwaysOn}  ${c.onInvoke}`);
    return;
  }

  const base = measureAt(root, ref);
  // The step summary is a file the runner renders; stdout is where it parses the `::warning` line.
  if (summary !== undefined) appendFileSync(summary, summaryMarkdown(ref, base, head));
  else {
    const figure = (m) => (m.error === null ? `${m.alwaysOn} tok` : "not measured");
    console.log(`base ${ref}: ${figure(base)}`);
    console.log(`head: ${figure(head)}`);
    if (base.error === null && head.error === null) console.log(`delta: ${signed(head.alwaysOn - base.alwaysOn)} tok`);
  }
  const failed = head.error !== null ? { side: "the head", error: head.error } : base.error !== null ? { side: `base ${ref}`, error: base.error } : null;
  if (failed) {
    console.log(`::warning title=Always-on token cost not measured::${failed.side} could not be measured: ${failed.error}`);
  } else if (head.alwaysOn > base.alwaysOn) {
    console.log(
      `::warning title=Always-on token cost grew::Always-on token cost grew from ${base.alwaysOn} to ${head.alwaysOn} tok (${signed(head.alwaysOn - base.alwaysOn)}) against ${ref}.`
    );
  }
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
