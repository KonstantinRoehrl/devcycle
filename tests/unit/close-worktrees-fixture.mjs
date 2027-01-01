// A repo with a pushed `dev`, linked worktrees beside it and a fake `gh` and `claude` whose answers a test sets.
import assert from "node:assert/strict";
import { realpathSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { scanWorktrees } from "../../src/worktree/worktree-scan.mjs";
import { GIT_IDENT, cleanEnv, commitAll, gitInit, makeFakeBin, sh, writeInto } from "./helpers.mjs";

const fakeTool = (name, answers, body) => makeFakeBin(name, answers ? `const answers = () => JSON.parse(require("node:fs").readFileSync(${JSON.stringify(answers)}, "utf8"));\n${body}` : "process.exit(1);\n");

export function fixture({ prs = {}, sessions = [], gh = true, claude = true } = {}) {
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
  const set = (next) => {
    if (next.prs) writeFileSync(prFile, JSON.stringify(next.prs));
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
  // tempRoots stands in for the system's temporary folder, which the whole fixture lies in.
  const scan = (cwd = repo) => scanWorktrees({ cwd, env, tempRoots: [join(home, "tmp")] });
  const one = async (name) => {
    const row = (await scan()).worktrees.find((w) => w.name === name);
    assert.ok(row, `no row for ${name}`);
    return row;
  };
  return { repo, home, env, at, add, git, scan, one, set };
}
