// src/merge/: which pull request an after-merge run is about, and what is left to do for it.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { commitAll, writeInto } from "./helpers.mjs";
import { call, declare, git, github, mergedFixture, moveTo, onDev, pullOf, storeText } from "./after-merge-fixture.mjs";

const plan = (f, ...args) => call(f.clone, "plan", "--git-policy", "open-pr", ...args);
const cycle = (f, stage, branch = "feat/x") =>
  writeInto(f.clone, ".devcycle/state.md", `# devcycle state\n- format: 3\n- stage: ${stage}\n- branch: ${branch} (cut from dev at abc1234)\n`);
const refs = (f) => git(f.clone, "for-each-ref");
const away = (f) => git(f.clone, "checkout", "-q", "--detach", "origin/dev");
const behind = (f) => git(f.clone, "branch", "--no-track", "dev", "origin/main");
const own = (f) => { writeInto(f.clone, "b.txt", "b\n"); commitAll(f.clone, "chore: own"); };
const worktree = (f, branch) => { git(f.clone, "worktree", "add", "-q", `${f.clone}-wt`, branch); return `${f.clone}-wt`; };

test("a number, a finished cycle and a branch merged by hand give the same plan", () => {
  const f = mergedFixture();
  github(f, { pulls: [pullOf(f, { body: "Closes #1" })], issues: { 1: { title: "One", state: "OPEN" } } });
  const facts = ({ pull, issues, declared, setup }) => ({ pull, issues, declared, setup });
  const byNumber = plan(f, "--pr", "7");
  assert.deepEqual([byNumber.ok, byNumber.pull.number, byNumber.pull.mergedBy, byNumber.pull.base, byNumber.pull.mergeCommit], [true, 7, "ann", "dev", f.mergeCommit]);
  assert.deepEqual(facts(plan(f)), facts(byNumber), "the current branch");
  cycle(f, "done");
  away(f);
  assert.deepEqual(facts(plan(f)), facts(byNumber), "the state file's branch");
});

test("a branch name used again is not taken for the merged pull request", () => {
  const f = mergedFixture();
  github(f);
  own(f);
  const found = plan(f);
  assert.equal(found.ok, false);
  assert.match(found.reason, /number/);
  assert.equal(plan(f, "--pr", "7").generic.local.status, "blocked");
});

test("two merged pull requests from one deleted branch ask for the number", () => {
  const f = mergedFixture();
  github(f, { pulls: [pullOf(f), pullOf(f, { number: 5, title: "feat: first try" })] });
  cycle(f, "done");
  away(f);
  git(f.clone, "branch", "-D", "feat/x");
  const found = plan(f);
  assert.equal(found.ok, false);
  assert.deepEqual(found.candidates.map((c) => c.number).sort(), [5, 7]);
});

test("an unmerged pull request, and a gh that cannot answer, stop with the reason and change nothing", () => {
  const f = mergedFixture();
  const gh = github(f, { pulls: [pullOf(f, { state: "OPEN", mergedAt: null, mergeCommit: null })] });
  git(f.clone, "update-ref", "refs/remotes/origin/dev", "origin/main");
  const before = refs(f);
  for (const args of [[], ["--pr", "7"]]) {
    const open = plan(f, ...args);
    assert.equal(open.ok, false);
    assert.match(open.reason, /open/i);
  }
  gh.set({ down: true });
  assert.match(plan(f, "--pr", "7").reason, /not logged in/);
  assert.equal(refs(f), before);
});

test("an integration or default branch is never looked up, and every question names this repo", () => {
  const f = mergedFixture();
  const gh = github(f, { pulls: [pullOf(f, { number: 9, headRefName: "dev", baseRefName: "main" })] });
  git(f.clone, "checkout", "-q", "dev");
  assert.equal(plan(f).ok, false);
  gh.set({ pulls: [pullOf(f, { body: "Closes #1" })], issues: { 1: { title: "One", state: "OPEN" } } });
  assert.equal(plan(f, "--pr", "7").ok, true);
  assert.ok(!gh.calls().some((args) => args[args.indexOf("--head") + 1] === "dev"));
  for (const args of gh.calls()) assert.ok(args.some((arg) => /^(github\.com\/|repos\/)o\/r(\/|$)/.test(arg)), args.join(" "));
});

// The host a recorded gh call names, however that call takes it.
const hostOf = (args) => {
  const at = args.indexOf("--hostname");
  if (at !== -1) return args[at + 1];
  if (args[0] === "api") return null;
  const repo = args.includes("--repo") ? args[args.indexOf("--repo") + 1] : args[2];
  return repo.split("/").length === 3 ? repo.split("/")[0] : null;
};
const HOSTS = [["github.com", "https://github.com/o/r.git"], ["ghe.example.com", "https://ghe.example.com/o/r.git"]];
for (const [host, url] of HOSTS)
  test(`every gh call of a run names ${host}, so neither GH_HOST nor another sign-in can answer`, () => {
    const f = mergedFixture();
    const linked = { number: 1, repository: { name: "r", owner: { login: "o" } } };
    const gh = github(f, { signedIn: ["ghe.example.com"], pulls: [pullOf(f, { closingIssuesReferences: [linked] })], issues: { 1: { title: "One", state: "OPEN" } } });
    moveTo(f, url);
    const body = writeInto(f.clone, ".devcycle/comment.md", "Done in #7.\n");
    const found = plan(f);
    assert.deepEqual([found.ok, found.issues?.map((issue) => issue.number)], [true, [1]], found.reason);
    assert.equal(call(f.clone, "comment", "--pr", "7", "--issue", "1", "--body-file", body).ok, true);
    const calls = gh.calls();
    for (const args of calls) if (args[0] !== "auth") assert.equal(hostOf(args), host, args.join(" "));
    const kinds = new Set(calls.map((args) => (args[0] === "api" ? (args.includes("user") ? "api user" : "api comments") : `${args[0]} ${args[1]}`)));
    for (const kind of ["pr view", "pr list", "repo view", "issue view", "issue comment", "api user", "api comments"])
      assert.ok(kinds.has(kind), kind);
    assert.equal(calls.some((args) => args[0] === "auth"), host !== "github.com", "github.com needs no sign-in evidence");
  });

test("issues: what the pull request closes or references, and where each one stands", () => {
  const f = mergedFixture();
  const linked = (number, name) => ({ number, repository: { name, owner: { login: "O" } } });
  const body = "Closes #1, fixes #4.\nRefs #2, #3 and #1. `Closes #8`";
  const issue = (state) => ({ title: "T", state });
  const gh = github(f, {
    pulls: [pullOf(f, { body, closingIssuesReferences: [linked(5, "r"), linked(6, "elsewhere")] })],
    issues: { 1: issue("OPEN"), 2: issue("OPEN"), 3: { ...issue("MERGED"), url: "https://github.com/o/r/pull/3" }, 4: issue("CLOSED") },
  });
  const rows = () => plan(f, "--pr", "7").issues.map((i) => [i.number, i.relation, i.standing]);
  assert.deepEqual(rows(), [[1, "closes", "waits-for-default"], [2, "refs", "referenced"], [4, "closes", "closed"], [5, "closes", "unknown"]]);
  git(f.origin, "merge", "--squash", "-q", "dev");
  commitAll(f.origin, "chore: release");
  assert.equal(rows()[0][2], "open-on-default", "a release that squashed the change");
  const main = mergedFixture();
  gh.set({ pulls: [pullOf(main, { body, baseRefName: "main" })] });
  assert.equal(plan(main, "--pr", "7").issues[0].standing, "open-on-default", "a base that is the default branch");
});

test("only a comment written after the merge that names this pull request counts", () => {
  const f = mergedFixture();
  const comment = (body, created_at, html_url) => ({ body, created_at, html_url, updated_at: "2027-01-02T00:00:00Z" });
  const late = "2027-01-01T11:00:00Z";
  github(f, {
    pulls: [pullOf(f, { body: "Refs #1, #2, #3, #4" })],
    issues: Object.fromEntries([1, 2, 3, 4].map((n) => [n, { title: "T", state: "OPEN" }])),
    comments: {
      1: [comment("Planned in #7.", "2026-12-31T00:00:00Z", "early")],
      2: [comment("See #70 and x#7.", late, "other")],
      3: [comment("Done in #7.", late, "short")],
      4: [comment("Nice."), comment("https://github.com/o/r/pull/7 has it", late, "long")],
    },
  });
  call(f.clone, "finish", "--pr", "7", "--id", "generic:comment-2", "--status", "declined");
  const { issues } = plan(f, "--pr", "7");
  assert.deepEqual(issues.map((i) => i.commented), [null, null, "short", "long"]);
  assert.deepEqual(issues.map((i) => i.answer), [null, "declined", null, null]);
});

const BASE = [
  ["has no local copy", () => {}, "done"],
  ["is level", (f) => git(f.clone, "branch", "dev", "origin/dev"), "done"],
  ["is behind and checked out nowhere", behind, "todo"],
  ["is behind and checked out here", (f) => { behind(f); git(f.clone, "checkout", "-q", "dev"); writeInto(f.clone, "new.txt", "n\n"); }, "todo"],
  ["has an uncommitted change here", (f) => { behind(f); git(f.clone, "checkout", "-q", "dev"); writeInto(f.clone, "README.md", "mine\n"); }, "blocked", /uncommitted/],
  ["is held by another worktree", (f) => { behind(f); worktree(f, "dev"); }, "blocked", /-wt/],
  ["has commits of its own", (f) => { behind(f); git(f.clone, "checkout", "-q", "dev"); own(f); }, "blocked", /commit/],
];
const LOCAL = [
  ["is gone", (f) => { away(f); git(f.clone, "branch", "-D", "feat/x"); }, "done"],
  ["is held by nobody", away, "todo"],
  ["is checked out in the main checkout", () => {}, "ask"],
  ["is checked out here with an uncommitted change", (f) => writeInto(f.clone, "a.txt", "mine\n"), "blocked", /uncommitted/],
  ["has a commit the pull request lacks", (f) => { own(f); away(f); }, "blocked", /commit/],
  ["is held by a linked worktree", (f) => { away(f); worktree(f, "feat/x"); }, "blocked", /-wt/],
  ["is an integration branch", (f) => { away(f); git(f.clone, "branch", "develop", "feat/x"); return { headRefName: "develop" }; }, "blocked", /integration/],
];
const REMOTE = [
  ["is gone", (f) => git(f.origin, "branch", "-D", "feat/x"), "done"],
  ["still is the pull request's commit", () => {}, "ask"],
  ["is held locally by a worktree", (f) => { away(f); worktree(f, "feat/x"); }, "ask"],
  ["has a later commit", (f) => { own(f); git(f.clone, "push", "-q", "origin", "feat/x"); }, "blocked", /commit/],
  ["belongs to a fork", () => ({ isCrossRepository: true }), "blocked", /fork/],
  ["is an integration branch", (f) => { git(f.origin, "branch", "develop", "feat/x"); return { headRefName: "develop" }; }, "blocked", /integration/],
];
for (const [part, table] of [["base", BASE], ["local", LOCAL], ["remote", REMOTE]])
  for (const [what, arrange, status, reason] of table)
    test(`the ${part} branch ${what}: ${status}`, () => {
      const f = mergedFixture();
      const change = arrange(f);
      github(f, { pulls: [pullOf(f, typeof change === "object" ? change : {})] });
      const state = plan(f, "--pr", "7").generic[part];
      assert.equal(state.status, status);
      if (reason) assert.match(`${state.reason} ${state.worktree ?? ""}`, reason);
    });

// Git allows these in a branch name, and a folder may be called so too.
for (const [base, folder] of [["dev;mkdir${IFS}ran", "-wt"], ["dev$(mkdir${IFS}ran)", "-wt$HOME"]])
  test(`the pasted command for the base ${base} held elsewhere fast-forwards it and runs nothing else`, () => {
    const f = mergedFixture();
    git(f.origin, "branch", base, "dev");
    git(f.clone, "fetch", "-q");
    git(f.clone, "branch", "--no-track", base, "origin/main");
    git(f.clone, "worktree", "add", "-q", `${f.clone}${folder}`, base);
    github(f, { pulls: [pullOf(f, { baseRefName: base })] });
    const { command } = plan(f, "--pr", "7").generic.base;
    const ran = spawnSync("sh", ["-c", command], { cwd: f.clone, encoding: "utf8" });
    assert.equal(ran.status, 0, `${command}\n${ran.stderr}`);
    assert.equal(existsSync(join(f.clone, "ran")), false, command);
    assert.equal(git(f.clone, "rev-parse", `refs/heads/${base}`), git(f.clone, "rev-parse", `refs/remotes/origin/${base}`));
  });

test("the remote branch stays while an open pull request is based on it or the git policy keeps pushes out", () => {
  const f = mergedFixture();
  const gh = github(f);
  for (const policy of [["--git-policy", "local-commits-only"], []]) {
    const { remote } = call(f.clone, "plan", "--pr", "7", ...policy).generic;
    assert.equal(remote.status, "blocked");
    assert.match(remote.reason, /policy/);
  }
  gh.set({ pulls: [pullOf(f), pullOf(f, { number: 8, state: "OPEN", baseRefName: "feat/x", headRefName: "feat/y" })] });
  const { remote } = plan(f, "--pr", "7").generic;
  assert.equal(remote.status, "blocked");
  assert.match(remote.reason, /#8/);
});

test("from a linked worktree the branch it stands on is left to that worktree", () => {
  const f = mergedFixture();
  github(f);
  away(f);
  const wt = worktree(f, "feat/x");
  const { local } = call(wt, "plan", "--pr", "7").generic;
  assert.deepEqual([local.status, local.worktree], ["blocked", wt]);
});

test("the cycle counts only when this checkout's state file is about the pull request's branch", () => {
  const f = mergedFixture();
  github(f);
  const state = () => plan(f, "--pr", "7").generic.cycle;
  assert.equal(state(), null);
  cycle(f, "finish", "feat/other");
  assert.equal(state(), null);
  cycle(f, "done");
  assert.equal(state().status, "done");
  cycle(f, "finish");
  assert.equal(state().status, "todo");
  own(f);
  assert.equal(state().status, "blocked", "a cycle that went on after the merge is not closed");
});

test("a base a stopped bisect holds is not updated", () => {
  const f = mergedFixture();
  github(f);
  behind(f);
  const wt = worktree(f, "dev");
  git(wt, "bisect", "start");
  git(wt, "checkout", "-q", "--detach");
  const { base } = plan(f, "--pr", "7").generic;
  assert.equal(base.status, "blocked");
  assert.match(base.reason, /bisect of dev/);
});

// A commit on the pull request that was made on GitHub and never pulled here, with the branch deleted since.
function headMoved(f) {
  git(f.origin, "checkout", "-q", "feat/x");
  writeInto(f.origin, "c.txt", "c\n");
  commitAll(f.origin, "chore: applied suggestion");
  const headRefOid = git(f.origin, "rev-parse", "HEAD");
  git(f.origin, "checkout", "-q", "main");
  git(f.origin, "branch", "-D", "feat/x");
  return headRefOid;
}

test("a pull request head that moved on GitHub is fetched before the cycle is compared with it", () => {
  const f = mergedFixture();
  const headRefOid = headMoved(f);
  github(f, { pulls: [pullOf(f, { headRefOid })] });
  cycle(f, "finish");
  const missing = plan(f, "--pr", "7");
  assert.equal(missing.ok, true);
  assert.equal(missing.generic.cycle.status, "blocked");
  assert.match(missing.generic.cycle.reason, /is not here/);
  git(f.origin, "update-ref", "refs/pull/7/head", headRefOid);
  assert.equal(plan(f, "--pr", "7").generic.cycle.status, "todo");
});

test("the remote branch stays while another open pull request comes from it", () => {
  const f = mergedFixture();
  const from = (change) => pullOf(f, { number: 8, state: "OPEN", baseRefName: "main", ...change });
  const gh = github(f, { pulls: [pullOf(f), from()] });
  const remote = () => plan(f, "--pr", "7").generic.remote;
  assert.deepEqual([remote().status, remote().reason], ["blocked", "#8 is still open on this branch"]);
  gh.set({ pulls: [pullOf(f), from({ isCrossRepository: true })] });
  assert.equal(remote().status, "ask", "a fork's branch of the same name is not this one");
});

const RUN = { id: "log", title: "Log the merge", run: ["node", "tools/log.mjs", "{pr}"] };
const LOG = 'import { writeFileSync } from "node:fs";\nwriteFileSync("log.txt", "ran");\n';

test("declared steps show what they wait for, and the plan starts none and writes nothing", () => {
  const f = mergedFixture({ steps: [RUN], files: { "tools/log.mjs": LOG } });
  github(f);
  const step = () => plan(f, "--pr", "7").declared.steps[0];
  const approve = (mode) => {
    const { hash } = call(f.clone, "steps", "--base", "dev").steps[0];
    assert.equal(call(f.clone, "approve", "--base", "dev", "--id", "log", "--hash", hash, "--mode", mode).ok, true);
  };
  const finish = (status) => call(f.clone, "finish", "--pr", "7", "--id", "log", "--status", status);
  const start = (...more) => call(f.clone, "start", "--base", "dev", "--pr", "7", "--merge-commit", f.mergeCommit, "--id", "log", ...more);
  assert.equal(step().status, "needs-approval");
  approve("refuse");
  assert.equal(step().status, "declined");
  approve("auto");
  assert.deepEqual([step().status, step().mode], ["todo", "auto"]);
  const before = [storeText(f.clone), refs(f)];
  step();
  assert.deepEqual([storeText(f.clone), refs(f)], before);
  assert.equal(existsSync(join(f.clone, "log.txt")), false);
  start();
  assert.equal(step().status, "interrupted");
  finish("failed");
  assert.equal(step().status, "todo");
  start();
  finish("done");
  assert.equal(step().status, "done");
  onDev(f, (dir) => writeInto(dir, "tools/log.mjs", `${LOG}// newer\n`));
  assert.equal(step().status, "done", "a later change does not reopen a finished step");
});

test("an approved command whose file differs in this checkout says which", () => {
  const f = mergedFixture({ steps: [RUN], files: { "tools/log.mjs": LOG } });
  github(f);
  onDev(f, (dir) => writeInto(dir, "tools/log.mjs", `${LOG}// newer\n`));
  const { hash } = call(f.clone, "steps", "--base", "dev").steps[0];
  call(f.clone, "approve", "--base", "dev", "--id", "log", "--hash", hash, "--mode", "auto");
  assert.deepEqual(plan(f, "--pr", "7").declared.steps[0].stale, ["tools/log.mjs"]);
});

test("setup is offered only without any declaration, and not again after a no", () => {
  const f = mergedFixture();
  github(f, { pulls: [pullOf(f), pullOf(f, { number: 9 })] });
  assert.equal(plan(f, "--pr", "7").setup, "offer");
  call(f.clone, "finish", "--pr", "7", "--id", "generic:setup", "--status", "declined");
  assert.equal(plan(f, "--pr", "7").setup, null);
  assert.equal(plan(f, "--pr", "9").setup, "offer", "not now holds for one merge");
  call(f.clone, "never-offer");
  assert.equal(plan(f, "--pr", "9").setup, null);
  const broken = mergedFixture();
  declare(broken.clone, "none");
  const { setup, declared } = plan(broken, "--pr", "7");
  assert.equal(setup, null);
  assert.match(declared.error, /steps/);
});

test("complete: nothing is open for this merge, whatever is blocked and whatever came to the base later", () => {
  const f = mergedFixture();
  github(f);
  const complete = () => plan(f, "--pr", "7").complete;
  git(f.clone, "checkout", "-q", "dev");
  const wt = worktree(f, "feat/x");
  git(f.origin, "branch", "-D", "feat/x");
  assert.equal(complete(), false, "the setup offer is open");
  call(f.clone, "never-offer");
  assert.equal(complete(), true, "a branch a worktree holds is not this run's to remove");
  onDev(f, (dir) => writeInto(dir, "later.txt", "l\n"));
  assert.deepEqual([plan(f, "--pr", "7").generic.base.status, complete()], ["todo", true]);
  cycle(f, "finish");
  assert.equal(complete(), false, "an open cycle");
  cycle(f, "done");
  git(f.clone, "worktree", "remove", "--force", wt);
  assert.equal(complete(), false, "a local branch to delete");
});

test("a no to the switch or to the remote branch settles it for this pull request", () => {
  const f = mergedFixture();
  github(f);
  for (const id of ["generic:switch", "generic:remote-branch"]) call(f.clone, "finish", "--pr", "7", "--id", id, "--status", "declined");
  const { local, remote } = plan(f, "--pr", "7").generic;
  assert.deepEqual([local.status, remote.status], ["declined", "declined"]);
});

test("an answer holds for the text it was given to, however the bases take turns", () => {
  const follow = { id: "issues", title: "Issue work", follow: "notes.md" };
  const f = mergedFixture({ steps: [follow], files: { "notes.md": "Comment on them.\n" } });
  onDev(f, (dir) => writeInto(dir, "notes.md", "Close them.\n"));
  const listed = (base) => call(f.clone, "steps", "--base", base).steps[0].approval;
  const answer = (base, mode) => {
    const { hash } = call(f.clone, "steps", "--base", base).steps[0];
    assert.equal(call(f.clone, "approve", "--base", base, "--id", "issues", "--hash", hash, "--mode", mode).ok, true);
  };
  const states = () => ["dev", "main"].map((base) => [listed(base).state, listed(base).mode]);
  answer("dev", "refuse");
  answer("main", "auto");
  assert.deepEqual(states(), [["refused", null], ["approved", "auto"]]);
  onDev(f, (dir) => writeInto(dir, "notes.md", "Label them.\n"));
  assert.deepEqual([listed("dev").state, listed("dev").previous], ["changed", "Comment on them."], "compared with an approved text, not a refused one");
  answer("dev", "show");
  assert.deepEqual(states(), [["approved", "show"], ["approved", "auto"]]);
  answer("main", "refuse");
  assert.deepEqual(states(), [["approved", "show"], ["refused", null]], "a second answer replaces the first");
});

// `stack/one` takes the pull request's merge, goes into main by a squash and is deleted, as GitHub does it.
function stackedAndDeleted(f, before = () => {}) {
  git(f.origin, "checkout", "-q", "-b", "stack/one", "dev");
  writeInto(f.origin, "s.txt", "s\n");
  commitAll(f.origin, "feat: stacked");
  const oid = git(f.origin, "rev-parse", "HEAD");
  before();
  git(f.origin, "checkout", "-q", "main");
  git(f.origin, "merge", "--squash", "-q", "stack/one");
  commitAll(f.origin, "chore: the stack");
  git(f.origin, "branch", "-D", "stack/one");
  return pullOf(f, { baseRefName: "stack/one", mergeCommit: { oid }, body: "Closes #1" });
}
const ONE = { 1: { title: "One", state: "OPEN" } };
const tracked = (f) => git(f.clone, "for-each-ref", "--format=%(refname)", "refs/remotes/origin/stack");

test("a base branch that is gone from origin leaves the rest of the run working", () => {
  const f = mergedFixture({ steps: [RUN], files: { "tools/log.mjs": LOG } });
  github(f, { pulls: [stackedAndDeleted(f)], issues: ONE });
  const found = plan(f, "--pr", "7");
  assert.equal(found.ok, true, found.reason);
  assert.equal(found.generic.base.status, "done");
  assert.deepEqual(found.issues.map((issue) => issue.standing), ["open-on-default"], "the merge commit came with no branch");
  assert.deepEqual([found.declared.source, found.declared.steps[0].status], ["checkout", "needs-approval"]);
  assert.equal(found.generic.local.status, "blocked");
  assert.match(found.generic.local.reason, /no stack\/one to switch to/);
  assert.equal(call(f.clone, "switch-to-base", "--pr", "7").ok, false);
  away(f);
  assert.equal(call(f.clone, "delete-branch", "--pr", "7", "--where", "local").changed, true);
});

test("a deleted base's last copy here is dropped, so neither its branch nor its declaration is read from it", () => {
  const f = mergedFixture({ steps: [RUN], files: { "tools/log.mjs": LOG } });
  const pull = stackedAndDeleted(f, () => {
    git(f.clone, "fetch", "-q");
    git(f.clone, "branch", "--no-track", "stack/one", "origin/dev");
  });
  github(f, { pulls: [pull], issues: ONE });
  assert.notEqual(tracked(f), "");
  const { ok, reason, generic } = plan(f, "--pr", "7");
  assert.equal(ok, true, reason);
  assert.equal(tracked(f), "");
  assert.deepEqual([generic.base.status, generic.local.status], ["blocked", "ask"], "the local copy can still be switched to");
  assert.match(generic.base.reason, /deleted/);
  assert.equal(call(f.clone, "update-base", "--pr", "7").ok, false);
  assert.equal(call(f.clone, "steps", "--base", "stack/one").source, "checkout");
});

test("a fetch that fails for any other reason still stops the run", () => {
  const f = mergedFixture();
  github(f, { pulls: [pullOf(f, { baseRefName: "stack/one" })] });
  git(f.clone, "config", "--unset-all", `url.${f.origin}.insteadOf`);
  git(f.clone, "config", `url.${join(f.clone, "nowhere")}.insteadOf`, "https://github.com/o/r.git");
  const found = plan(f, "--pr", "7");
  assert.equal(found.ok, false);
  assert.match(found.reason, /git fetch failed/);
});

test("a head that moved on GitHub and was never pulled here is still found by its branch", () => {
  const f = mergedFixture();
  const headRefOid = headMoved(f);
  git(f.origin, "update-ref", "refs/pull/7/head", headRefOid);
  // GitHub lists only part of a long pull request's commits, so the tip here need not be among them.
  github(f, { pulls: [pullOf(f, { headRefOid, commits: [{ oid: headRefOid }] })] });
  const found = plan(f);
  assert.deepEqual([found.ok, found.pull?.number], [true, 7], found.reason);
});
