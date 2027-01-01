// A repo with a pushed `dev`, linked worktrees beside it and a fake `gh` and `claude` whose answers a test sets.
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeCheckpoint } from "../../scripts/dream.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import platform from "../../workflows/lib/platform.js";
import { closeWorktree } from "../../src/worktree/worktree-close.mjs";
import { scanWorktrees } from "../../src/worktree/worktree-scan.mjs";
import { GIT_IDENT, cleanEnv, commitAll, gitInit, makeFakeBin, sh, writeInto } from "./helpers.mjs";

// One transcript row in the folder Claude Code keeps for a worktree, last written at `iso`.
export function session(f, name, id, iso) {
  const file = writeInto(f.env.CLAUDE_CONFIG_DIR, join("projects", platform.projectSlug(f.at(name)), `${id}.jsonl`),
    `${JSON.stringify({ type: "user", sessionId: id, cwd: f.at(name), timestamp: iso, message: { role: "user", content: "hello" } })}\n`);
  utimesSync(file, new Date(iso), new Date(iso));
  return file;
}

export const checkpoint = (f, iso) => writeCheckpoint(f.repo, { lastDreamedThrough: iso, lastArtifact: null });

const DREAM = fileURLToPath(new URL("../../scripts/dream.mjs", import.meta.url));

const fakeTool = (name, answers, body) => makeFakeBin(name, answers ? `const answers = () => JSON.parse(require("node:fs").readFileSync(${JSON.stringify(answers)}, "utf8"));\n${body}` : "process.exit(1);\n");

export function fixture({ prs = {}, sessions = [], gh = true, claude = true, setup } = {}) {
  const home = realpathSync.native(makeTempDir("devcycle-close-worktrees-"));
  const repo = join(home, "repo");
  const remote = join(home, "remote.git");
  const git = (dir, ...args) => sh("git", ["-C", dir, ...args], { env: cleanEnv() }).trim();

  sh("git", ["init", "-q", "--bare", remote], { env: cleanEnv() });
  writeInto(repo, ".gitignore", ".devcycle/\nnotes/\nbuild/\nnode_modules/\n");
  writeInto(repo, "base.txt", "base\n");
  gitInit(repo, ["-b", "dev"]);
  commitAll(repo, "init");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "origin", "dev");
  git(repo, "fetch", "-q");

  const prFile = join(home, "prs.json");
  const sessionFile = join(home, "sessions.json");
  let pulls = prs;
  const set = (next) => {
    if (next.prs) writeFileSync(prFile, JSON.stringify((pulls = next.prs)));
    if (next.sessions) writeFileSync(sessionFile, JSON.stringify(next.sessions));
  };
  set({ prs, sessions });

  const bins = [
    fakeTool("gh", gh && prFile, `const a = process.argv.slice(2);
if (a.slice(0, 5).join(" ") !== "pr list --state all --head") process.exit(1);
process.stdout.write(JSON.stringify(answers()[a[5]] ?? []));`),
    fakeTool("claude", claude && sessionFile, `if (process.argv.slice(2).join(" ") !== "agents --json") process.exit(1);
process.stdout.write(JSON.stringify(answers()));`),
  ];
  const env = {
    ...cleanEnv(),
    PATH: [...bins, process.env.PATH].join(delimiter),
    CLAUDE_CONFIG_DIR: join(home, "claude"),
    DEVCYCLE_RUNS_DIR: join(home, "runs"),
  };
  // The run records are found through this process's own environment, which must not be the developer's.
  process.env.DEVCYCLE_RUNS_DIR = env.DEVCYCLE_RUNS_DIR;
  mkdirSync(join(env.CLAUDE_CONFIG_DIR, "projects"), { recursive: true });

  const at = (name) => (name === "repo" ? repo : join(home, "wt", name));
  const add = (name, { commit = false, push = false } = {}) => {
    const path = at(name);
    git(repo, "worktree", "add", "-q", "--no-track", "-b", `feat/${name}`, path, "origin/dev");
    if (commit) {
      writeInto(path, `${name}.txt`, `${name}\n`);
      git(path, "add", "-A");
      git(path, ...GIT_IDENT, "commit", "-qm", name);
    }
    if (push) git(path, "push", "-q", "origin", `feat/${name}`);
    return path;
  };
  if (setup) writeInto(repo, ".claude/devcycle-worktree.json", JSON.stringify(setup));

  // A pushed branch whose pull request was merged at its last commit.
  const ready = (name) => {
    const path = add(name, { commit: true, push: true });
    set({ prs: { ...pulls, [`feat/${name}`]: [{ number: 7, state: "MERGED", headRefOid: git(path, "rev-parse", "HEAD"), baseRefName: "dev" }] } });
    return path;
  };
  // tempRoots stands in for the system's temporary folder, which the whole fixture lies in.
  const scan = (cwd = repo) => scanWorktrees({ cwd, env, tempRoots: [join(home, "tmp")] });
  // Closes what the board just showed; `answers` are added to it, `options` go to closeWorktree.
  const close = async (name, answers = {}, options = {}) => {
    const row = (await scan()).worktrees.find((w) => w.name === name);
    return closeWorktree({ cwd: repo, env, tempRoots: [join(home, "tmp")], answers: { path: at(name), fingerprint: row?.fingerprint, ...answers }, ...options });
  };
  const learnPlan = () => JSON.parse(sh(process.execPath, [DREAM, "--plan"], { cwd: repo, env }));
  const one = async (name) => {
    const row = (await scan()).worktrees.find((w) => w.name === name);
    assert.ok(row, `no row for ${name}`);
    return row;
  };
  return { repo, home, env, at, add, ready, git, scan, one, close, learnPlan, set };
}
