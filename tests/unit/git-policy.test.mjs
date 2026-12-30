// scripts/git-policy.mjs: finish's push decision (#646). Each case is a throwaway repo with the user's and
// the system's git config shut out, a private CLAUDE_CONFIG_DIR and an empty managed directory, so only
// what a case writes counts.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import childProcess, { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { denyMatchesPush, effectiveGitPolicy, policyLine, REASONS } from "../../scripts/git-policy.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { makeRepo, sh } from "./helpers.mjs";

process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
const SCRIPT = join(process.cwd(), "scripts", "git-policy.mjs");

// A repo on main with a topic branch; `settings` files go under .claude/, `managed` under the managed dir.
function fixture({ settings = {}, managed = {} } = {}) {
  const repo = makeRepo();
  sh("git", ["branch", "-q", "topic"], { cwd: repo });
  const configDir = makeTempDir("devcycle-git-policy-config-");
  const managedDir = makeTempDir("devcycle-git-policy-managed-");
  const put = (path, body) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body));
  };
  for (const [name, body] of Object.entries(settings)) put(join(repo, ".claude", name), body);
  for (const [name, body] of Object.entries(managed)) put(join(managedDir, name), body);
  const env = { CLAUDE_CONFIG_DIR: configDir };
  return { repo, env, run: (configured, branch = "topic") => effectiveGitPolicy({ configured, branch, repoRoot: repo, env, managedDir }) };
}
const denyPush = { permissions: { deny: ["Bash(git push:*)"] } };

test("configured local-commits-only is the floor: kept, nothing read", () => {
  const result = fixture({ settings: { "settings.json": "{ not json" } }).run("local-commits-only", "main");
  assert.deepEqual(result, { configured: "local-commits-only", effective: "local-commits-only", reasons: [] });
  assert.equal(policyLine(result), "Git policy: local-commits-only (no override)");
});

test("open-pr on a topic branch with no deny rule stays open-pr", () => {
  assert.deepEqual(fixture().run("open-pr"), { configured: "open-pr", effective: "open-pr", reasons: [] });
});

test("a Bash(git push:*) deny in the project settings clamps to local-commits-only", () => {
  const result = fixture({ settings: { "settings.json": denyPush } }).run("open-pr");
  assert.deepEqual(result, { configured: "open-pr", effective: "local-commits-only", reasons: [REASONS.deny] });
  assert.equal(policyLine(result), "Git policy: configured open-pr → effective local-commits-only (a permission rule denies git push)");
});

test("one policy decision asks git no question twice", () => {
  const f = fixture();
  const { spawnSync: original } = childProcess;
  const calls = [];
  childProcess.spawnSync = (cmd, args, options) => {
    if (cmd === "git") calls.push(JSON.stringify([options?.cwd ?? null, options?.input ?? null, ...args]));
    return original(cmd, args, options);
  };
  syncBuiltinESMExports();
  try {
    assert.equal(f.run("open-pr").effective, "open-pr");
  } finally {
    childProcess.spawnSync = original;
    syncBuiltinESMExports();
  }
  assert.ok(calls.length > 0, "the recorder saw no git call");
  assert.deepEqual(calls.filter((call, i) => calls.indexOf(call) !== i), []);
});

test("an ask-only push rule does not clamp", () => {
  assert.equal(fixture({ settings: { "settings.json": { permissions: { ask: ["Bash(git push:*)"] } } } }).run("push-allowed").effective, "push-allowed");
});

test("a deny in a managed drop-in clamps", () => {
  const result = fixture({ managed: { "managed-settings.d/50-git.json": { permissions: { deny: ["Bash(git:*)"] } } } }).run("open-pr");
  assert.deepEqual(result.reasons, [REASONS.deny]);
});

test("DEVCYCLE_MANAGED_SETTINGS_DIR does not move the managed directory of the push decision", () => {
  const { repo, env } = fixture();
  const standIn = makeTempDir("devcycle-git-policy-stand-in-");
  writeFileSync(join(standIn, "managed-settings.json"), JSON.stringify(denyPush));
  // The default managed directory is the machine's own, so the two decisions are compared, not pinned.
  const decide = (extra) => effectiveGitPolicy({ configured: "open-pr", branch: "topic", repoRoot: repo, env: { ...env, ...extra } });
  assert.deepEqual(decide({ DEVCYCLE_MANAGED_SETTINGS_DIR: standIn }), decide({}));
});

test("the default branch with origin/HEAD unset clamps", () => {
  const result = fixture().run("push-allowed", "main");
  assert.deepEqual(result, { configured: "push-allowed", effective: "local-commits-only", reasons: [REASONS.protectedBranch] });
});

test("an integration branch clamps", () => {
  assert.deepEqual(fixture().run("open-pr", "dev").reasons, [REASONS.protectedBranch]);
});

test("both signals are named, joined in the handoff line", () => {
  const result = fixture({ settings: { "settings.json": denyPush } }).run("open-pr", "main");
  assert.deepEqual(result.reasons, [REASONS.deny, REASONS.protectedBranch]);
  assert.equal(policyLine(result), `Git policy: configured open-pr → effective local-commits-only (${REASONS.deny}; ${REASONS.protectedBranch})`);
});

test("cannot tell → local-commits-only: an unparseable settings file", () => {
  const result = fixture({ settings: { "settings.local.json": "{ not json" } }).run("open-pr");
  assert.equal(result.effective, "local-commits-only");
  assert.ok(result.reasons.length > 0 && result.reasons.every((r) => r.startsWith("cannot read the permission settings at ") && r.endsWith("settings.local.json")), result.reasons.join(" | "));
});

test("cannot tell → local-commits-only: a deny list that is not an array", () => {
  const result = fixture({ settings: { "settings.json": { permissions: { deny: "Bash(git push:*)" } } } }).run("open-pr");
  assert.equal(result.effective, "local-commits-only");
  assert.ok(result.reasons.every((r) => r.startsWith("cannot read the permission settings at ")), result.reasons.join(" | "));
});

test("cannot tell → local-commits-only: a settings file or rule list of an unexpected shape", () => {
  for (const body of ["[]", "null", { permissions: "deny everything" }, { permissions: { deny: ["Bash(git push:*)", 7] } }]) {
    const result = fixture({ settings: { "settings.json": body } }).run("open-pr");
    assert.equal(result.effective, "local-commits-only", JSON.stringify(body));
    assert.ok(result.reasons.length > 0 && result.reasons.every((r) => r.startsWith("cannot read the permission settings at ")), `${JSON.stringify(body)}: ${result.reasons.join(" | ")}`);
  }
});

test("cannot tell → local-commits-only: no default-branch candidate resolves", () => {
  const { repo, env } = fixture();
  sh("git", ["branch", "-qD", "topic"], { cwd: repo });
  sh("git", ["branch", "-qm", "main", "topic"], { cwd: repo });
  const result = effectiveGitPolicy({ configured: "open-pr", branch: "topic", repoRoot: repo, env, managedDir: makeTempDir("devcycle-git-policy-managed-") });
  assert.deepEqual(result.reasons, [REASONS.noDefault]);
});

test("cannot tell → local-commits-only: an unknown policy, no branch, an unknown platform", () => {
  const f = fixture();
  assert.deepEqual(f.run("yolo"), { configured: "yolo", effective: "local-commits-only", reasons: [REASONS.unknownPolicy("yolo")] });
  assert.deepEqual(f.run("open-pr", "").reasons, [REASONS.noBranch]);
  const odd = effectiveGitPolicy({ configured: "open-pr", branch: "topic", repoRoot: f.repo, env: f.env, platform: "plan9" });
  assert.deepEqual(odd.reasons, [REASONS.unknownPlatform("plan9")]);
});

test("denyMatchesPush follows Claude Code's Bash rule grammar, clamping on any push the rule could deny", () => {
  for (const rule of ["Bash", "Bash(*)", "Bash(git:*)", "Bash(git *)", "Bash(git*)", "Bash(git push)", "Bash(git push:*)", "Bash(git push *)", "Bash(git push origin main)", "Bash(*push*)", "Bash(git push -u origin topic)"])
    assert.equal(denyMatchesPush(rule, "topic"), true, rule);
  for (const rule of ["Bash(git log *)", "Bash(git pull:*)", "Bash(npm *)", "Read(./.env)", "WebFetch", "Bash(gh pr create *)", "Bash(git:* push)"])
    assert.equal(denyMatchesPush(rule, "topic"), false, rule);
});

test("CLI: reads the policy and branch from the state file and prints the effective policy and the handoff line", () => {
  const { repo, env } = fixture({ settings: { "settings.json": denyPush } });
  const state = join(repo, ".devcycle", "state.md");
  mkdirSync(dirname(state));
  writeFileSync(state, `# devcycle state\n- stage: finish\n- root: ${repo}\n- branch: topic (cut from main at abc1234)\n- knobs: profile=standard gitPolicy=open-pr docTrackingPolicy=standard\n`);
  const cliEnv = { ...process.env, ...env };
  const text = spawnSync(process.execPath, [SCRIPT, "--state", state], { encoding: "utf8", env: cliEnv, cwd: repo });
  assert.equal(text.status, 0, text.stderr);
  assert.equal(text.stdout, "effective: local-commits-only\nGit policy: configured open-pr → effective local-commits-only (a permission rule denies git push)\n");
  const json = spawnSync(process.execPath, [SCRIPT, "--state", state, "--json"], { encoding: "utf8", env: cliEnv, cwd: repo });
  assert.deepEqual(JSON.parse(json.stdout), { configured: "open-pr", effective: "local-commits-only", reasons: [REASONS.deny] });
});

test("cannot tell → local-commits-only: git cannot be run, in-process and through the CLI", () => {
  const { repo, env, run } = fixture();
  const state = join(repo, ".devcycle", "state.md");
  mkdirSync(dirname(state));
  writeFileSync(state, `# devcycle state\n- stage: finish\n- root: ${repo}\n- branch: topic (cut from main at abc1234)\n- knobs: profile=standard gitPolicy=open-pr\n`);
  const noGit = { ...process.env, ...env, PATH: "/nonexistent" };
  const cli = spawnSync(process.execPath, [SCRIPT, "--state", state], { encoding: "utf8", env: noGit, cwd: repo });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout.split("\n")[0], "effective: local-commits-only");
  assert.ok(cli.stdout.includes(REASONS.gitFailed), cli.stdout);
  const json = spawnSync(process.execPath, [SCRIPT, "--state", state, "--json"], { encoding: "utf8", env: noGit, cwd: repo });
  assert.deepEqual(JSON.parse(json.stdout), { configured: "open-pr", effective: "local-commits-only", reasons: [REASONS.gitFailed] });

  const savedPath = process.env.PATH;
  process.env.PATH = "/nonexistent";
  try {
    assert.deepEqual(run("push-allowed").reasons, [REASONS.gitFailed]);
  } finally {
    process.env.PATH = savedPath;
  }
});

test("CLI: an unreadable state file clamps, and a missing --state is a usage error", () => {
  const { repo, env } = fixture();
  const r = spawnSync(process.execPath, [SCRIPT, "--state", join(repo, "absent.md")], { encoding: "utf8", env: { ...process.env, ...env }, cwd: repo });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^effective: local-commits-only\n/);
  const usage = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /--state/);
});
