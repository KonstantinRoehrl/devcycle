import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { APPROVED_RE, DEFAULT_CLAIMS_PATH, checkClaims, executionRefusal, parseClaims, parseVerified, renderClaims, specApproval, withSpecApproval } from "../../src/plan/spec-claims.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, makeRepo, writeInto } from "./helpers.mjs";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../src/plan/spec-claims.mjs", import.meta.url));
const SPEC = "docs/spec.md";
const VERIFIED = [
  "Verified:",
  "- plan-check runs eight legs · paths: lib/legs.mjs · cmd: `grep -n LEGS lib/legs.mjs`",
  "- the sensor and the probe share a reader · paths: hooks/sensor.mjs, scripts/probe.mjs · cmd: `grep -n import hooks/sensor.mjs`",
  "- Node is pinned · paths: none · cmd: `cat .nvmrc`",
  "not a claim line",
].join("\n");

// A repo whose spec and cited files are committed, with the reviewer's Verified list saved beside it.
function reviewedRepo() {
  const repo = makeRepo();
  writeInto(repo, SPEC, "# Spec\n");
  writeInto(repo, "lib/legs.mjs", "export const LEGS = {};\n");
  writeInto(repo, "hooks/sensor.mjs", "import x from '../scripts/probe.mjs';\n");
  writeInto(repo, "scripts/probe.mjs", "export default 1;\n");
  commitAll(repo, "base");
  writeInto(repo, ".devcycle/spec-verified.md", VERIFIED);
  return repo;
}
const cli = (repo, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, encoding: "utf8" });
const writeClaims = (repo) => cli(repo, "write", "--spec", SPEC, "--verified", ".devcycle/spec-verified.md");

test("parseVerified: one entry per claim line, paths none is empty, other lines ignored", () => {
  assert.deepEqual(parseVerified(VERIFIED), [
    { claim: "plan-check runs eight legs", paths: ["lib/legs.mjs"], cmd: "grep -n LEGS lib/legs.mjs" },
    { claim: "the sensor and the probe share a reader", paths: ["hooks/sensor.mjs", "scripts/probe.mjs"], cmd: "grep -n import hooks/sensor.mjs" },
    { claim: "Node is pinned", paths: [], cmd: "cat .nvmrc" },
  ]);
});

test("renderClaims and parseClaims round-trip; a file of another shape parses to null", () => {
  const stamp = { specPath: SPEC, specSha256: "a".repeat(64), head: "b".repeat(40), written: "2026-11-19T10:00:00Z", claims: parseVerified(VERIFIED) };
  const text = renderClaims(stamp);
  assert.match(text, /^# Spec claims\n- spec: docs\/spec\.md\n- spec-sha256: a{64}\n- head: b{40}\n- written: 2026-11-19T10:00:00Z\n\n## Verified\n- plan-check runs eight legs · paths: lib\/legs\.mjs · cmd: `grep -n LEGS lib\/legs\.mjs`\n/);
  assert.match(text, /^- Node is pinned · paths: none · cmd: `cat \.nvmrc`$/m);
  assert.deepEqual(parseClaims(text), stamp);
  assert.equal(parseClaims("# Something else\n"), null);
  assert.equal(parseClaims(text.replace("b".repeat(40), "HEAD")), null);
});

test("write stamps the spec hash and HEAD into .devcycle/spec-claims.md", () => {
  const repo = reviewedRepo();
  const r = writeClaims(repo);
  assert.equal(r.status, 0, r.stderr);
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).stdout.trim();
  assert.match(r.stdout, new RegExp(`^spec-claims: wrote 3 claims to \\.devcycle/spec-claims\\.md \\(spec [0-9a-f]{12}, head ${head.slice(0, 12)}\\)\\n$`));
  const stamped = parseClaims(readFileSync(join(repo, DEFAULT_CLAIMS_PATH), "utf8"));
  assert.equal(stamped.head, head);
  assert.equal(stamped.claims.length, 3);
});

test("check: unchanged paths are verified; a claim citing no path is always re-verified", () => {
  const repo = reviewedRepo();
  writeClaims(repo);
  const r = cli(repo, "check", "--spec", SPEC);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "spec-claims: 2 verified, 1 to re-verify\n"
    + "verified: plan-check runs eight legs · paths: lib/legs.mjs\n"
    + "verified: the sensor and the probe share a reader · paths: hooks/sensor.mjs, scripts/probe.mjs\n"
    + "reverify: Node is pinned · paths: none\n");
  assert.deepEqual(checkClaims({ specPath: SPEC, root: repo }).verified.map((c) => c.claim),
    ["plan-check runs eight legs", "the sensor and the probe share a reader"]);
});

test("check: a cited path changed since the review HEAD, committed or not, re-verifies its claim", () => {
  const repo = reviewedRepo();
  writeClaims(repo);
  writeInto(repo, "scripts/probe.mjs", "export default 2;\n");
  assert.equal(cli(repo, "check", "--spec", SPEC).stdout,
    "spec-claims: 1 verified, 2 to re-verify\nverified: plan-check runs eight legs · paths: lib/legs.mjs\nreverify: the sensor and the probe share a reader · paths: hooks/sensor.mjs, scripts/probe.mjs\nreverify: Node is pinned · paths: none\n");
  commitAll(repo, "move the probe");
  assert.equal(checkClaims({ specPath: SPEC, root: repo }).reverify.length, 2);
});

test("check: an edited spec, a missing file and an unknown HEAD each send every claim back", () => {
  const repo = reviewedRepo();
  assert.equal(cli(repo, "check", "--spec", SPEC).stdout, "spec-claims: none — verify every claim\n");
  assert.equal(checkClaims({ specPath: SPEC, root: repo }).status, "absent");
  writeClaims(repo);
  const claimsFile = join(repo, DEFAULT_CLAIMS_PATH);
  const text = readFileSync(claimsFile, "utf8");
  writeInto(repo, DEFAULT_CLAIMS_PATH, text.replace(/^- head: [0-9a-f]{40}$/m, `- head: ${"0".repeat(40)}`));
  assert.equal(cli(repo, "check", "--spec", SPEC).stdout, "spec-claims: review HEAD unknown — verify every claim\n");
  assert.equal(checkClaims({ specPath: SPEC, root: repo }).reverify.length, 3);
  writeInto(repo, DEFAULT_CLAIMS_PATH, text);
  writeInto(repo, SPEC, "# Spec, revised\n");
  const r = cli(repo, "check", "--spec", SPEC);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "spec-claims: spec changed since review — verify every claim\n");
  assert.equal(checkClaims({ specPath: SPEC, root: repo }).status, "stale-spec");
});

test("check --in and write --out name another claims file", () => {
  const repo = reviewedRepo();
  const w = cli(repo, "write", "--spec", SPEC, "--verified", ".devcycle/spec-verified.md", "--out", "elsewhere/claims.md");
  assert.match(w.stdout, /wrote 3 claims to elsewhere\/claims\.md/);
  assert.equal(cli(repo, "check", "--spec", SPEC, "--in", "elsewhere/claims.md").stdout.split("\n")[0], "spec-claims: 2 verified, 1 to re-verify");
});

test("a usage error exits 2: no subcommand, an unknown flag, a missing --spec or input file", () => {
  const repo = reviewedRepo();
  for (const args of [[], ["read"], ["check"], ["check", "--spec", SPEC, "--bogus", "x"], ["write", "--spec", SPEC],
    ["write", "--spec", SPEC, "--verified", "missing.md"]]) {
    const r = cli(repo, ...args);
    assert.equal(r.status, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /^spec-claims: /);
  }
});

// Re-points the reviewer's Verified list at `lines` and stamps it, returning the write result.
const writeVerified = (repo, lines) => {
  writeInto(repo, ".devcycle/spec-verified.md", lines.join("\n"));
  return writeClaims(repo);
};
const claimOn = (claim, paths) => `- ${claim} · paths: ${paths} · cmd: \`true\``;
const checkLines = (repo) => cli(repo, "check", "--spec", SPEC).stdout.split("\n").slice(1).filter(Boolean);

test("check: a does-not-exist claim stays verified only while the path is absent", () => {
  const repo = reviewedRepo();
  writeVerified(repo, [claimOn("new.mjs does not exist", "scripts/new.mjs")]);
  assert.deepEqual(checkLines(repo), ["verified: new.mjs does not exist · paths: scripts/new.mjs"]);
  writeInto(repo, "scripts/new.mjs", "export {};\n");
  assert.deepEqual(checkLines(repo), ["reverify: new.mjs does not exist · paths: scripts/new.mjs"]);
});

test("check: a gitignored file appearing at a cited path re-verifies the claim", () => {
  const repo = reviewedRepo();
  writeInto(repo, ".gitignore", "out/\n");
  commitAll(repo, "ignore out");
  writeVerified(repo, [claimOn("no build output", "out/bundle.js")]);
  assert.deepEqual(checkLines(repo), ["verified: no build output · paths: out/bundle.js"]);
  writeInto(repo, "out/bundle.js", "x\n");
  assert.deepEqual(checkLines(repo), ["reverify: no build output · paths: out/bundle.js"]);
});

test("check: a new untracked file under a cited directory re-verifies the claim", () => {
  const repo = reviewedRepo();
  writeVerified(repo, [claimOn("lib holds one module", "lib")]);
  assert.deepEqual(checkLines(repo), ["verified: lib holds one module · paths: lib"]);
  writeInto(repo, "lib/extra.mjs", "export {};\n");
  assert.deepEqual(checkLines(repo), ["reverify: lib holds one module · paths: lib"]);
});

test("check: a claim on a tracked file re-verifies while edited and reads verified again once reverted", () => {
  const repo = reviewedRepo();
  writeVerified(repo, [claimOn("legs exported", "lib/legs.mjs")]);
  writeInto(repo, "lib/legs.mjs", "export const LEGS = { a: 1 };\n");
  assert.deepEqual(checkLines(repo), ["reverify: legs exported · paths: lib/legs.mjs"]);
  writeInto(repo, "lib/legs.mjs", "export const LEGS = {};\n");
  assert.deepEqual(checkLines(repo), ["verified: legs exported · paths: lib/legs.mjs"]);
});

test("write: a claim whose cited file is dirty is dropped, so reverting the file cannot make it read verified", () => {
  const repo = reviewedRepo();
  writeInto(repo, "lib/legs.mjs", "export const LEGS = { dirty: true };\n");
  const r = writeVerified(repo, [claimOn("legs are dirty", "lib/legs.mjs"), claimOn("probe is stable", "scripts/probe.mjs")]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^spec-claims: wrote 1 claims to /);
  assert.match(r.stderr, /legs are dirty/);
  assert.doesNotMatch(r.stderr, /probe is stable/);
  assert.deepEqual(parseClaims(readFileSync(join(repo, DEFAULT_CLAIMS_PATH), "utf8")).claims.map((c) => c.claim), ["probe is stable"]);
  writeInto(repo, "lib/legs.mjs", "export const LEGS = {};\n");
  assert.deepEqual(checkLines(repo), ["verified: probe is stable · paths: scripts/probe.mjs"]);
});

test("write: a claim whose cited file is untracked or gitignored while present is dropped", () => {
  const repo = reviewedRepo();
  writeInto(repo, ".gitignore", "out/\n");
  commitAll(repo, "ignore out");
  writeInto(repo, "scripts/fresh.mjs", "export {};\n");
  writeInto(repo, "out/bundle.js", "x\n");
  const r = writeVerified(repo, [claimOn("fresh is small", "scripts/fresh.mjs"), claimOn("bundle is small", "out/bundle.js"), claimOn("probe is stable", "scripts/probe.mjs")]);
  assert.match(r.stdout, /^spec-claims: wrote 1 claims to /);
  assert.match(r.stderr, /fresh is small/);
  assert.match(r.stderr, /bundle is small/);
  assert.deepEqual(parseClaims(readFileSync(join(repo, DEFAULT_CLAIMS_PATH), "utf8")).claims.map((c) => c.claim), ["probe is stable"]);
});

test("write: a claim citing a glob path is dropped, since a glob cannot be compared literally", () => {
  const repo = reviewedRepo();
  const r = writeVerified(repo, [claimOn("lib modules are small", "lib/*.mjs"), claimOn("probe is stable", "scripts/probe.mjs")]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^spec-claims: wrote 1 claims to /);
  assert.match(r.stderr, /dropped "lib modules are small" — lib\/\*\.mjs: it holds glob characters/);
  assert.doesNotMatch(r.stderr, /probe is stable/);
});

test("check: a stamped claim citing a glob path is re-verified even though nothing changed", () => {
  const repo = reviewedRepo();
  writeVerified(repo, [claimOn("legs exported", "lib/legs.mjs")]);
  const text = readFileSync(join(repo, DEFAULT_CLAIMS_PATH), "utf8");
  for (const glob of ["lib/*.mjs", "lib/leg?.mjs", "lib/[l].mjs"]) {
    writeInto(repo, DEFAULT_CLAIMS_PATH, text.replace("paths: lib/legs.mjs", `paths: ${glob}`));
    assert.deepEqual(checkLines(repo), [`reverify: legs exported · paths: ${glob}`]);
  }
});

test("write: a claim whose cited path sits under a regular file is dropped without crashing", { skip: process.platform === "win32" && "POSIX only: a path under a regular file fails with ENOTDIR, which Windows reports as an absent path" }, () => {
  const repo = reviewedRepo();
  const r = writeVerified(repo, [claimOn("legs has a child", "lib/legs.mjs/x"), claimOn("probe is stable", "scripts/probe.mjs")]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^spec-claims: wrote 1 claims to /);
  assert.match(r.stderr, /dropped "legs has a child" — lib\/legs\.mjs\/x: /);
  assert.deepEqual(parseClaims(readFileSync(join(repo, DEFAULT_CLAIMS_PATH), "utf8")).claims.map((c) => c.claim), ["probe is stable"]);
});

test("write and check: a plain tracked unchanged path is still verified", () => {
  const repo = reviewedRepo();
  const r = writeVerified(repo, [claimOn("probe is stable", "scripts/probe.mjs")]);
  assert.match(r.stdout, /^spec-claims: wrote 1 claims to /);
  assert.equal(r.stderr, "");
  assert.deepEqual(checkLines(repo), ["verified: probe is stable · paths: scripts/probe.mjs"]);
});

test("write: a claim citing a magic pathspec is dropped, since git would not read it literally", () => {
  const repo = reviewedRepo();
  writeInto(repo, "x.mjs", "untracked\n");
  const r = writeVerified(repo, [claimOn("x is stable", ":/x.mjs"), claimOn("probe is stable", "scripts/probe.mjs")]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^spec-claims: wrote 1 claims to /);
  assert.match(r.stderr, /dropped "x is stable" — :\/x\.mjs: it starts with ":", a git magic pathspec/);
});

test("check: a stamped claim citing a magic pathspec is re-verified", () => {
  const repo = reviewedRepo();
  writeInto(repo, "x.mjs", "untracked\n");
  writeVerified(repo, [claimOn("legs exported", "lib/legs.mjs")]);
  const text = readFileSync(join(repo, DEFAULT_CLAIMS_PATH), "utf8");
  for (const magic of [":/x.mjs", ":(top)x.mjs"]) {
    writeInto(repo, DEFAULT_CLAIMS_PATH, text.replace("paths: lib/legs.mjs", `paths: ${magic}`));
    assert.deepEqual(checkLines(repo), [`reverify: legs exported · paths: ${magic}`]);
  }
});

const sha8Of = (text) => createHash("sha256").update(text).digest("hex").slice(0, 8);

test("withSpecApproval appends the approval last, keeps the review annotation and replaces an earlier approval (#541)", () => {
  assert.equal(withSpecApproval("docs/s.md (spec review: clean)", "0123abcd"), "docs/s.md (spec review: clean) (spec approved 0123abcd)");
  assert.equal(withSpecApproval("docs/s.md (spec review: clean) (spec approved 00000000)", "0123abcd"), "docs/s.md (spec review: clean) (spec approved 0123abcd)");
  assert.equal(withSpecApproval("docs/s.md", "0123abcd"), "docs/s.md (spec approved 0123abcd)");
  assert.equal("x (spec approved 0123abcd)".match(APPROVED_RE)?.[1], "0123abcd");
});

test("specApproval: null without the annotation, current while the hash matches, stale once the spec changes (#541)", () => {
  const dir = makeTempDir("spec-approval-");
  try {
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(join(dir, "docs", "spec.md"), "approved text\n");
    const sha = sha8Of("approved text\n");
    assert.equal(specApproval("- spec: docs/spec.md (spec review: clean)\n", dir), null);
    assert.deepEqual(specApproval(`- spec: docs/spec.md (spec review: clean) (spec approved ${sha})\n`, dir), { sha8: sha, by: "user", current: true, stale: null });
    writeFileSync(join(dir, "docs", "spec.md"), "edited after approval\n");
    assert.deepEqual(specApproval(`- spec: docs/spec.md (spec approved ${sha})\n`, dir), { sha8: sha, by: "user", current: false, stale: "changed" });
    rmSync(join(dir, "docs", "spec.md"));
    assert.deepEqual(specApproval(`- spec: docs/spec.md (spec approved ${sha})\n`, dir), { sha8: sha, by: "user", current: false, stale: "changed" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("approve writes the annotation onto the spec: row and leaves every other row byte-equal (#541)", () => {
  const repo = makeRepo();
  const before = "# devcycle state\n- stage: brainstorm\n- spec: docs/spec.md (spec review: clean)\n- plan: none\n- updated: 2026-01-01T00:00:00Z\n";
  writeInto(repo, SPEC, "# Spec\n");
  writeInto(repo, ".devcycle/state.md", before);
  const r = spawnSync("node", [SCRIPT, "approve", "--spec", SPEC, "--state", ".devcycle/state.md"], { cwd: repo, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const sha = sha8Of("# Spec\n");
  assert.equal(readFileSync(join(repo, ".devcycle/state.md"), "utf8"), before.replace("(spec review: clean)", `(spec review: clean) (spec approved ${sha})`));
  assert.ok(r.stdout.includes(`spec-claims: approved ${SPEC} (${sha})`), r.stdout);
});

test("approve refuses a --spec that is not the state file's spec: path, and writes nothing (#541)", () => {
  const repo = makeRepo();
  const before = "# devcycle state\n- stage: brainstorm\n- spec: docs/other.md\n";
  writeInto(repo, SPEC, "# Spec\n");
  writeInto(repo, "docs/other.md", "# Other\n");
  writeInto(repo, ".devcycle/state.md", before);
  const r = spawnSync("node", [SCRIPT, "approve", "--spec", SPEC, "--state", ".devcycle/state.md"], { cwd: repo, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /spec-claims: .*is not the state file's spec: path/);
  assert.equal(readFileSync(join(repo, ".devcycle/state.md"), "utf8"), before);
});

const DELEGATED = '- delegated: triage, brainstorm — "Judge for yourself, including approval of the spec."';
const WITHDRAWN = "- delegated: withdrawn 2026-12-27T20:00:00Z";
// A cycle whose spec and plan exist, as the delegated-approval calls find it.
function delegatedCycle({ stage = "brainstorm", spec = "", plan = "none", rows = [DELEGATED] } = {}) {
  const repo = makeRepo();
  writeInto(repo, SPEC, "# Spec\n");
  writeInto(repo, "docs/plan.md", "# Plan\n");
  const text = ["# devcycle state", `- stage: ${stage}`, `- spec: ${SPEC} (spec review: clean)${spec}`, `- plan: ${plan}`, ...rows, ""].join("\n");
  writeInto(repo, ".devcycle/state.md", text);
  return { repo, text, state: () => readFileSync(join(repo, ".devcycle/state.md"), "utf8") };
}
const SPEC_SHA = sha8Of("# Spec\n");
const PLAN_SHA = sha8Of("# Plan\n");
const BY_AGENT = ` (spec approved ${SPEC_SHA} by agent)`;
const approveDelegated = (repo) => cli(repo, "approve", "--spec", SPEC, "--state", ".devcycle/state.md", "--delegated");

test("withSpecApproval marks an agent's approval, and either form replaces the other (#722)", () => {
  assert.equal(withSpecApproval("docs/s.md (spec approved 00000000)", "0123abcd", "agent"), "docs/s.md (spec approved 0123abcd by agent)");
  assert.equal(withSpecApproval("docs/s.md (spec approved 00000000 by agent)", "0123abcd"), "docs/s.md (spec approved 0123abcd)");
});

test("specApproval: an agent's approval counts only while the delegation stands and the spec is unchanged (#722)", () => {
  const at = (opts) => {
    const c = delegatedCycle({ spec: BY_AGENT, ...opts });
    return specApproval(c.text, c.repo);
  };
  assert.deepEqual(at(), { sha8: SPEC_SHA, by: "agent", current: true, stale: null });
  for (const rows of [[], [WITHDRAWN], ["- delegated: yes"]])
    assert.deepEqual(at({ rows }), { sha8: SPEC_SHA, by: "agent", current: false, stale: "undelegated" }, rows.join());
  assert.deepEqual(at({ spec: " (spec approved 00000000 by agent)" }), { sha8: "00000000", by: "agent", current: false, stale: "changed" });
  assert.equal(at({ spec: `${BY_AGENT} (spec approved ${SPEC_SHA})`, rows: [] }).by, "user", "the last mark counts");
});

test("approve --delegated writes the agent's mark while brainstorm is open (#722)", () => {
  const c = delegatedCycle();
  const r = approveDelegated(c.repo);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(c.state(), c.text.replace("(spec review: clean)", `(spec review: clean)${BY_AGENT}`));
});

test("approve --delegated is refused without a standing delegation and once brainstorm is over (#722)", () => {
  for (const [opts, why] of [
    [{ rows: [] }, /no standing delegation/],
    [{ rows: [WITHDRAWN] }, /no standing delegation/],
    [{ rows: ["- delegated: triage"] }, /no standing delegation/],
    [{ stage: "planning" }, /brainstorm is over/],
    [{ plan: "docs/plan.md" }, /brainstorm is over/],
  ]) {
    const c = delegatedCycle(opts);
    const r = approveDelegated(c.repo);
    assert.equal(r.status, 2, r.stdout);
    assert.match(r.stderr, why);
    assert.equal(c.state(), c.text);
  }
});

test("approve-plan records the user's plan approval, delegated or not (#722, #833)", () => {
  const approvePlan = (repo) => cli(repo, "approve-plan", "--plan", "docs/plan.md", "--state", ".devcycle/state.md");
  for (const rows of [[DELEGATED], [WITHDRAWN], []]) {
    const c = delegatedCycle({ stage: "planning", rows });
    const r = approvePlan(c.repo);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(c.state(), `${c.text}- plan-approved: ${PLAN_SHA}\n`);
  }
});

test("approve-plan drops a walk=session drive row, so a newly approved plan needs the offer accepted again", () => {
  const stamp = "chosen=2026-12-30T10:00:00Z via=answer";
  for (const [row, kept] of [
    [`- drive: manual ${stamp} walk=session`, false],
    [`- drive: manual ${stamp}`, true],
    ["- drive: auto model=m effort=default opted=2026-12-30T10:00:00Z via=answer", true],
  ]) {
    const c = delegatedCycle({ stage: "planning", rows: [row] });
    const r = cli(c.repo, "approve-plan", "--plan", "docs/plan.md", "--state", ".devcycle/state.md");
    assert.equal(r.status, 0, r.stderr);
    const expected = kept ? c.text : c.text.replace(`${row}\n`, "");
    assert.equal(c.state(), `${expected}- plan-approved: ${PLAN_SHA}\n`, row);
  }
});

test("executionRefusal: a delegated cycle needs the user's plan approval and a current spec approval (#722)", () => {
  const refusal = (opts, started) => {
    const c = delegatedCycle({ stage: "planning", plan: "docs/plan.md", spec: BY_AGENT, ...opts });
    return executionRefusal(c.text, c.repo, { started });
  };
  const approved = `- plan-approved: ${PLAN_SHA}`;
  const edited = "- plan-approved: 00000000";
  assert.equal(refusal({ rows: [DELEGATED, approved] }), null);
  assert.match(refusal(), /^approval needed: the user has not approved the plan/);
  assert.match(refusal({ rows: [DELEGATED, edited] }), /^approval needed: the plan changed since/);
  assert.match(refusal({ rows: [DELEGATED, approved], spec: " (spec approved 00000000 by agent)" }), /^approval needed: the spec has no current approval/);
  assert.match(refusal({ rows: [WITHDRAWN, approved] }), /^approval needed: the spec has no current approval/);
  assert.equal(refusal({ rows: [WITHDRAWN, approved], spec: ` (spec approved ${SPEC_SHA})` }), null);
  assert.equal(refusal({ rows: [DELEGATED, edited] }, true), null, "a run edits its plan");
  assert.match(refusal({}, true), /has not approved the plan/);
});

test("executionRefusal: every cycle with a plan needs the user's approval of it, until its run has started (#833)", () => {
  const refusal = (rows, opts = {}, started = false) => {
    const c = delegatedCycle({ stage: "planning", plan: "docs/plan.md", rows, ...opts });
    return executionRefusal(c.text, c.repo, { started });
  };
  assert.match(refusal([]), /^approval needed: the user has not approved the plan — .*references\/plan-approval\.md.* spec-claims\.mjs approve-plan$/);
  assert.match(refusal(["- plan-approved: 00000000"]), /^approval needed: the plan changed since the user approved it/);
  assert.equal(refusal([`- plan-approved: ${PLAN_SHA}`]), null, "only a delegated cycle's spec approval is asked here");
  assert.equal(refusal([], {}, true), null, "a run started before the update has no row");
  assert.equal(refusal([], { plan: "none" }), null, "no plan, nothing to approve");
});
