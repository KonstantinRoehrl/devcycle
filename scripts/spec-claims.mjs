#!/usr/bin/env node
// The spec-claims handoff (spec §9.7). Brainstorm's coordinator records the spec reviewer's confirmed
// claims, stamped with the spec's content hash and HEAD; planning's feasibility gate later trusts a
// claim only while the spec is byte-identical and no path the claim cites has changed since that
// HEAD, and re-verifies everything else. A claim citing no path can never be shown unchanged.
// The file also owns the spec-approval marker (#541): `approve` stamps the state file's `spec:` row
// with `(spec approved <sha8>)`, and `specApproval` reads it back, current only while the spec's
// content hash still starts with that sha8, so a resumed cycle can tell an approval the user already
// gave from one the spec has since outgrown.
// It owns the plan approval too (#833, references/plan-approval.md): the `- plan-approved: <sha8>` row
// that `approve-plan` writes, and `executionRefusal`, which holds execution back without it.
// `approve-plan` also removes a `walk=session` drive row (scripts/drive-row-core.mjs). In a
// delegated cycle (#722, references/delegated-approval.md) it also writes the agent's mark,
// `(spec approved <sha8> by agent)`, and the refusal asks for a current spec approval as well.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { atomicWrite } from "./atomic-write.mjs";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { delegationOf } from "./delegation.mjs";
import { walksInSession } from "./drive-row-core.mjs";
import { field } from "../src/core/pure/md-field-core.mjs";
import { withoutStateRow, withStateRow } from "./handoff-mark.mjs";
import { isMain } from "./is-main.mjs";
import { now } from "./stamp.mjs";

export const DEFAULT_CLAIMS_PATH = ".devcycle/spec-claims.md";

export const APPROVED_RE = /\s*\(spec approved ([0-9a-f]{8})( by agent)?\)/;
const EVERY_APPROVAL = new RegExp(APPROVED_RE.source, "g");

/** The `spec:` row's value with every earlier approval dropped and the one `by` names appended last. */
export const withSpecApproval = (specRowValue, sha8, by = "user") =>
  `${specRowValue.replace(EVERY_APPROVAL, "").trimEnd()} (spec approved ${sha8}${by === "user" ? "" : " by agent"})`;

// The `key` row's path: its first whitespace-delimited token, or null when the row is absent or names none.
function rowPath(stateText, key) {
  const path = field(stateText, key)?.split(/\s+/)[0] ?? "";
  return ["", "<tbd>"].includes(path) || path.startsWith("none") ? null : path;
}

const VERIFIED_LINE = /^- (.+?) · paths: (.+?) · cmd: `(.+)`\s*$/;

/** One entry per `- <claim> · paths: <p>[, <p>…] · cmd: `<command>`` line; every other line is ignored. */
export function parseVerified(text) {
  const claims = [];
  for (const line of text.split("\n")) {
    const m = VERIFIED_LINE.exec(line);
    if (!m) continue;
    const paths = m[2].trim() === "none" ? [] : m[2].split(",").map((p) => p.trim()).filter(Boolean);
    claims.push({ claim: m[1].trim(), paths, cmd: m[3] });
  }
  return claims;
}

const pathsText = (paths) => (paths.length ? paths.join(", ") : "none");
const claimLine = ({ claim, paths, cmd }) => `- ${claim} · paths: ${pathsText(paths)} · cmd: \`${cmd}\``;

export function renderClaims({ specPath, specSha256, head, written, claims }) {
  return [
    "# Spec claims",
    `- spec: ${specPath}`,
    `- spec-sha256: ${specSha256}`,
    `- head: ${head}`,
    `- written: ${written}`,
    "",
    "## Verified",
    ...claims.map(claimLine),
    "",
  ].join("\n");
}

const HEADER_FIELD = (name, pattern) => new RegExp(`^- ${name}: (${pattern})$`, "m");

/** The object renderClaims wrote, or null when the text is not a spec-claims file. */
export function parseClaims(text) {
  const [head, ...rest] = text.split(/^## Verified$/m);
  if (rest.length !== 1 || !/^# Spec claims$/m.test(head)) return null;
  const pick = (name, pattern) => HEADER_FIELD(name, pattern).exec(head)?.[1] ?? null;
  const fields = {
    specPath: pick("spec", ".+"),
    specSha256: pick("spec-sha256", "[0-9a-f]{64}"),
    head: pick("head", "[0-9a-f]{40}"),
    written: pick("written", ".+"),
  };
  if (Object.values(fields).some((v) => v === null)) return null;
  return { ...fields, claims: parseVerified(rest[0]) };
}

const sha256Of = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const git = (root, args) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });

// Why `path` is not what the claim saw at `head`, or null when it is. `git diff --quiet` alone exits 0
// for a path that is untracked, ignored or absent, so each case is asked separately; any git call that
// does not exit as documented counts as a change.
function changeSince(root, head, path) {
  if (/[*?[]/.test(path)) return "it holds glob characters, so it cannot be compared literally";
  if (path.startsWith(":")) return "it starts with \":\", a git magic pathspec, so it cannot be compared literally";
  const tracked = git(root, ["ls-tree", "-r", "--name-only", head, "--", path]);
  if (tracked.status !== 0) return "git could not list it";
  if (tracked.stdout.trim() === "") {
    try {
      return lstatSync(resolve(root, path), { throwIfNoEntry: false }) === undefined ? null : "it exists but was not tracked at that HEAD";
    } catch {
      return "the filesystem could not be read";
    }
  }
  if (git(root, ["diff", "--quiet", head, "--", path]).status !== 0) return "it differs from that HEAD";
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "--", path]);
  if (untracked.status !== 0) return "git could not list its untracked files";
  return untracked.stdout.trim() === "" ? null : "an untracked file sits under it";
}

const pathsUnchangedSince = (root, head, paths) => paths.length > 0 && paths.every((p) => changeSince(root, head, p) === null);

export function checkClaims({ specPath, claimsPath = DEFAULT_CLAIMS_PATH, root = process.cwd() }) {
  const file = resolve(root, claimsPath);
  const stamped = existsSync(file) ? parseClaims(readFileSync(file, "utf8")) : null;
  if (!stamped) return { status: "absent", verified: [], reverify: [] };
  const spec = resolve(root, specPath);
  if (!existsSync(spec) || sha256Of(spec) !== stamped.specSha256)
    return { status: "stale-spec", verified: [], reverify: stamped.claims };
  if (git(root, ["cat-file", "-e", `${stamped.head}^{commit}`]).status !== 0)
    return { status: "no-head", verified: [], reverify: stamped.claims };
  const verified = [];
  const reverify = [];
  for (const c of stamped.claims) {
    (pathsUnchangedSince(root, stamped.head, c.paths) ? verified : reverify).push(c);
  }
  return { status: "ok", verified, reverify };
}

// Whether the file at `path` still hashes to `sha8`; no path, or one that cannot be read, does not.
function hashesTo(root, path, sha8) {
  try {
    return path !== null && sha256Of(resolve(root, path)).startsWith(sha8);
  } catch {
    return false;
  }
}

/**
 * The approval the state file's `spec:` row records, or null when it records none. `current` unless
 * `stale`: "undelegated" for an agent's approval whose delegation no longer stands, else "changed"
 * once the spec no longer hashes to it.
 */
export function specApproval(stateText, root) {
  // The last mark: an older devcycle appends its own behind an agent's, which its pattern misses.
  const [, sha8, agent] = [...(field(stateText, "spec") ?? "").matchAll(EVERY_APPROVAL)].at(-1) ?? [];
  if (!sha8) return null;
  const by = agent ? "agent" : "user";
  let stale = null;
  if (by === "agent" && delegationOf(stateText) !== "standing") stale = "undelegated";
  else if (!hashesTo(root, rowPath(stateText, "spec"), sha8)) stale = "changed";
  return { sha8, by, current: stale === null, stale };
}

/**
 * Why a cycle may not enter or, once `started`, go on with execution; else null. Every cycle with a plan
 * needs the user's approval of it, and one with a `delegated:` row a current spec approval too.
 */
export function executionRefusal(stateText, root, { started = false } = {}) {
  const delegated = delegationOf(stateText) !== null;
  // A run started before #833 has no `plan-approved:` row to show, and `plan: none` has no plan to approve.
  if (!delegated && (started || rowPath(stateText, "plan") === null)) return null;
  const refuse = (why, command) => `approval needed: ${why} — ask the user, as references/plan-approval.md says, then run spec-claims.mjs ${command}`;
  const approved = field(stateText, "plan-approved") ?? "";
  if (!/^[0-9a-f]{8}$/.test(approved)) return refuse("the user has not approved the plan", "approve-plan");
  // A run edits its own plan, so past the start only the approval's presence can still be asked.
  if (started) return null;
  if (!hashesTo(root, rowPath(stateText, "plan"), approved)) return refuse("the plan changed since the user approved it", "approve-plan");
  if (delegated && !specApproval(stateText, root)?.current) {
    const why = rowPath(stateText, "spec") === null ? "the spec: row names none, so write the design document and name it there" : "the spec has no current approval";
    return refuse(why, "approve");
  }
  return null;
}

const USAGE = "usage: spec-claims.mjs write --spec <path> --verified <file> [--out <path>] | check --spec <path> [--in <path>] | approve --spec <path> --state <path> [--delegated] | approve-plan --plan <path> --state <path>";

function usageError(msg) {
  console.error(`spec-claims: ${msg}`);
  process.exit(2);
}

function write(flags) {
  const specPath = requireValue(flags, "--spec") ?? usageError(`write needs --spec — ${USAGE}`);
  const verifiedPath = requireValue(flags, "--verified") ?? usageError(`write needs --verified — ${USAGE}`);
  const out = requireValue(flags, "--out") ?? DEFAULT_CLAIMS_PATH;
  for (const p of [specPath, verifiedPath]) if (!existsSync(p)) usageError(`not found: ${p}`);
  const head = git(process.cwd(), ["rev-parse", "HEAD"]);
  if (head.status !== 0) usageError(`no git HEAD in ${process.cwd()}`);
  const root = process.cwd();
  const claims = [];
  for (const c of parseVerified(readFileSync(verifiedPath, "utf8"))) {
    const changed = c.paths.map((p) => [p, changeSince(root, head.stdout.trim(), p)]).find(([, why]) => why !== null);
    if (changed) console.error(`spec-claims: dropped "${c.claim}" — ${changed[0]}: ${changed[1]}, so the claim could not be trusted later`);
    else claims.push(c);
  }
  const stamp = { specPath, specSha256: sha256Of(specPath), head: head.stdout.trim(), written: now(), claims };
  mkdirSync(dirname(resolve(out)), { recursive: true });
  atomicWrite(resolve(out), renderClaims(stamp));
  console.log(`spec-claims: wrote ${stamp.claims.length} claims to ${out} (spec ${stamp.specSha256.slice(0, 12)}, head ${stamp.head.slice(0, 12)})`);
}

const VERIFY_ALL = {
  absent: "spec-claims: none — verify every claim",
  "stale-spec": "spec-claims: spec changed since review — verify every claim",
  "no-head": "spec-claims: review HEAD unknown — verify every claim",
};

function check(flags) {
  const specPath = requireValue(flags, "--spec") ?? usageError(`check needs --spec — ${USAGE}`);
  const r = checkClaims({ specPath, claimsPath: requireValue(flags, "--in") ?? DEFAULT_CLAIMS_PATH });
  if (r.status !== "ok") return void console.log(VERIFY_ALL[r.status]);
  console.log(`spec-claims: ${r.verified.length} verified, ${r.reverify.length} to re-verify`);
  for (const c of r.verified) console.log(`verified: ${c.claim} · paths: ${pathsText(c.paths)}`);
  for (const c of r.reverify) console.log(`reverify: ${c.claim} · paths: ${pathsText(c.paths)}`);
}

const real = (path) => {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
};

const sha8Of = (path) => sha256Of(path).slice(0, 8);

function approve(flags) {
  const specPath = requireValue(flags, "--spec") ?? usageError(`approve needs --spec — ${USAGE}`);
  const statePath = requireValue(flags, "--state") ?? usageError(`approve needs --state — ${USAGE}`);
  for (const p of [specPath, statePath]) if (!existsSync(p)) usageError(`not found: ${p}`);
  const text = readFileSync(statePath, "utf8");
  const by = flags["--delegated"] ? "agent" : "user";
  if (by === "agent") {
    if (delegationOf(text) !== "standing") usageError(`${statePath} records no standing delegation, so the spec approval is the user's to give`);
    if (field(text, "stage") !== "brainstorm" || rowPath(text, "plan") !== null) usageError("brainstorm is over, so the spec approval is the user's to give");
  }
  const recorded = rowPath(text, "spec");
  if (recorded === null) usageError(`${statePath} has no spec: path to approve`);
  const root = field(text, "root");
  const base = root && !["none", "<tbd>"].includes(root) ? root : dirname(dirname(resolve(statePath)));
  if (real(specPath) !== real(resolve(base, recorded))) usageError(`${specPath} is not the state file's spec: path (${recorded})`);
  const sha8 = sha8Of(specPath);
  atomicWrite(resolve(statePath), withStateRow(text, "spec", withSpecApproval(field(text, "spec"), sha8, by)));
  console.log(`spec-claims: approved ${specPath} (${sha8})`);
}

// The plan is named by flag, not read off the `plan:` row, which may still say none at this gate.
function approvePlan(flags) {
  const planPath = requireValue(flags, "--plan") ?? usageError(`approve-plan needs --plan — ${USAGE}`);
  const statePath = requireValue(flags, "--state") ?? usageError(`approve-plan needs --state — ${USAGE}`);
  for (const p of [planPath, statePath]) if (!existsSync(p)) usageError(`not found: ${p}`);
  const text = readFileSync(statePath, "utf8");
  const sha8 = sha8Of(planPath);
  // The in-session yes was given for the plan approved then, so a newly approved one runs as waves until asked again.
  const kept = walksInSession(field(text, "drive")) ? withoutStateRow(text, "drive") : text;
  atomicWrite(resolve(statePath), withStateRow(kept, "plan-approved", sha8));
  console.log(`spec-claims: plan approved ${planPath} (${sha8})`);
}

const COMMANDS = {
  write: { flags: { "--spec": "value", "--verified": "value", "--out": "value" }, run: write },
  check: { flags: { "--spec": "value", "--in": "value" }, run: check },
  approve: { flags: { "--spec": "value", "--state": "value", "--delegated": "none" }, run: approve },
  "approve-plan": { flags: { "--plan": "value", "--state": "value" }, run: approvePlan },
};

function main([command, ...argv]) {
  if (!Object.hasOwn(COMMANDS, command ?? "")) usageError(USAGE);
  let flags;
  try {
    ({ flags } = parseFlags(argv, COMMANDS[command].flags));
  } catch (e) {
    usageError(`${e.message} — ${USAGE}`);
  }
  try {
    COMMANDS[command].run(flags);
  } catch (e) {
    usageError(e.message);
  }
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
