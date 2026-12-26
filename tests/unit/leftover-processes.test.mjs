import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { BOUNDED_FORM, MIN_AGE_SECONDS, MIN_GROUP_CPU, formatReport, formatUnavailable, leftoverGroups, scanLeftovers } from "../../scripts/leftover-processes.mjs";
import platform from "../../workflows/lib/platform.js";
import { makeFakeBin } from "./helpers.mjs";

const { parsePosixPs } = platform;
const fromPs = (text) => leftoverGroups(parsePosixPs(text));

const SCRIPT = fileURLToPath(new URL("../../scripts/leftover-processes.mjs", import.meta.url));
const row = (pid, ppid, pgid, tty, etime, cpu, command) => `${pid} ${ppid} ${pgid} ${tty} ${etime} ${cpu} ${command}`;
const orphan = (pid, pgid, cpu = 98, etime = "02:00") => row(pid, 1, pgid, "??", etime, cpu, "/bin/zsh -c while :; do :; done");

test("a group modelled on the incident is one leftover: thirty loops at 11% each", () => {
  const rows = Array.from({ length: 30 }, (_, k) => orphan(1000 + k, 500, 11));
  const [group, ...rest] = fromPs(rows.join("\n"));
  assert.deepEqual(rest, []);
  assert.deepEqual([group.pgid, group.processes, Math.round(group.cpu)], [500, 30, 330]);
});

test("a live leader excludes the group", () => {
  assert.deepEqual(fromPs([row(500, 400, 500, "??", "05:00", 0, "leader"), orphan(501, 500)].join("\n")), []);
});

test("a hot worker under an idle orphan wrapper counts, summed over the whole group", () => {
  const groups = fromPs([row(601, 1, 600, "??", "05:00", 0, "npm test"), row(602, 601, 600, "??", "05:00", 98, "node worker")].join("\n"));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].command, "node worker");
});

test("a group with no parent-1 member, or only on a terminal, is not a leftover", () => {
  assert.deepEqual(fromPs(row(701, 650, 700, "??", "05:00", 98, "x")), []);
  assert.deepEqual(fromPs(row(701, 1, 700, "ttys003", "05:00", 98, "x")), []);
  assert.equal(fromPs(row(701, 1, 700, "?", "05:00", 98, "x")).length, 1, "Linux spells no terminal as ?");
});

test("both thresholds are inclusive at the constant", () => {
  assert.equal(MIN_GROUP_CPU, 50);
  assert.equal(MIN_AGE_SECONDS, 60);
  assert.deepEqual(fromPs(orphan(801, 800, 49.9)), []);
  assert.equal(fromPs(orphan(801, 800, 50)).length, 1);
  assert.deepEqual(fromPs(orphan(801, 800, 98, "00:59")), []);
  assert.equal(fromPs(orphan(801, 800, 98, "01:00")).length, 1);
});

test("the group's age is its oldest member's", () => {
  const [group] = fromPs([orphan(801, 800, 98, "00:10"), orphan(802, 800, 0, "03:00")].join("\n"));
  assert.equal(group.ageSeconds, 180);
});

test("every etime form parses", () => {
  const age = (etime) => parsePosixPs(row(1, 1, 1, "??", etime, 0, "x"))[0].ageSeconds;
  assert.equal(age("00:59"), 59);
  assert.equal(age("01:00:00"), 3600);
  assert.equal(age("01-22:06:56"), 86400 + 22 * 3600 + 6 * 60 + 56);
});

test("idle helpers that match the signature stay out: the measured Chrome and npm rows", () => {
  const rows = [row(901, 1, 900, "??", "01-02:00:00", 0, "Chrome Helper"), row(911, 1, 910, "??", "03:00:00", 0, "npm exec ng serve")];
  assert.deepEqual(fromPs(rows.join("\n")), []);
});

test("process group 1 and below is never reported: its kill would reach everything", () => {
  assert.deepEqual(fromPs(row(50, 1, 1, "??", "05:00", 98, "x")), []);
  assert.deepEqual(fromPs(row(50, 1, 0, "??", "05:00", 98, "x")), []);
});

test("a row that does not parse is skipped, never fatal", () => {
  assert.deepEqual(parsePosixPs("\nnot a row\n  1 2\n"), []);
});

test("the report is one line per group, says whose it cannot know, and gives the kill and the form", () => {
  const groups = fromPs([...Array.from({ length: 30 }, (_, k) => orphan(1000 + k, 500, 11)), orphan(2000, 1999, 11), orphan(2001, 1999, 50)].join("\n"));
  const report = formatReport(groups);
  assert.equal(report.split("\n").filter((line) => line.startsWith("- group ")).length, 2);
  assert.match(report, /- group 500: 30 processes, 330% CPU, oldest 2m,/);
  assert.match(report, /kill -- -500/);
  assert.match(report, /on this machine/);
  assert.doesNotMatch(report, /this session started/);
  assert.ok(report.includes(BOUNDED_FORM));
  assert.equal(formatReport([]), "");
});

test("a command in the report is truncated and cannot break out of its line or code span", () => {
  const [group] = fromPs(row(801, 1, 800, "??", "05:00", 98, `sh -c \`x\`\u0007 ${"y".repeat(200)}`));
  const line = formatReport([group]).split("\n").find((l) => l.startsWith("- group "));
  const command = line.match(/`([^`]*)`: `kill/)[1];
  assert.ok(command.length <= 81, command);
  assert.doesNotMatch(command, /\u0007/);
});

test("a listing that fails is unavailable, never no leftovers, and the CLI says so", () => {
  const failing = makeFakeBin("ps", "process.stderr.write('ps: unknown option -- x\\n'); process.exit(1);");
  const env = { ...process.env, DEVCYCLE_PS: join(failing, "ps") };
  assert.deepEqual(scanLeftovers({ env }), { ok: false, reason: "ps exited 1: ps: unknown option -- x" });
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `${formatUnavailable("ps exited 1: ps: unknown option -- x")}\n`);
  assert.equal(formatUnavailable("x"), "devcycle: this machine's processes cannot be listed, so leftover process groups cannot be checked: x. Nothing was killed.");
});

// A cold PowerShell start can outlast the listing's own limit, which the leftover hook's five seconds
// set. These tests are about a listing that arrives, so on Windows that one failure, and no other, is
// asked again, and each repeat is printed.
function arrivedListing(t, opts) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const listing = platform.listProcesses(opts);
    const slowStart = platform.isWindows() && !listing.ok && /through PowerShell.*ETIMEDOUT/.test(listing.reason);
    if (!slowStart || Date.now() >= deadline) return listing;
    t.diagnostic(`asked again: ${listing.reason}`);
  }
}

test("the real listing sees a bounded child in its own group, and no leftover while it leads", async (t) => {
  const sh = platform.shCommand("sleep 90");
  const child = spawn(sh.file, sh.args, { detached: true, stdio: "ignore", windowsHide: true });
  await new Promise((resolve) => child.once("spawn", resolve));
  const target = platform.treeTarget(child, { viaMsysSh: true });
  t.after(() => { try { platform.signalTree(target, "SIGKILL"); } catch { /* already gone */ } });
  const listing = arrivedListing(t);
  assert.equal(listing.ok, true, listing.reason);
  assert.ok(listing.rows.some((p) => p.pgid === target.pgid), "the child's group is listed");
  assert.equal(leftoverGroups(listing.rows).some((g) => g.pgid === target.pgid), false);
});

test("the real listing arrives in an environment holding little more than PATH", { skip: process.platform !== "win32" && "Windows only: PowerShell needs PSModulePath" }, (t) => {
  const listing = arrivedListing(t, { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } });
  assert.equal(listing.ok, true, listing.reason);
  assert.ok(listing.rows.length > 0);
});

test("run directly it exits 0", () => {
  const r = spawnSync("node", [SCRIPT], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
