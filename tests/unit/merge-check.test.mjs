// src/merge/merge-check.mjs: what the user is asked before a merge, and the line that is printed after the yes.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../../src/merge/merge-check.mjs";
import { cycleState } from "../../src/merge/merge-state.mjs";
import { commitAll, writeInto } from "./helpers.mjs";
import { aCheck, call, git, github, onDev, openFixture, openPull, pullOf } from "./after-merge-fixture.mjs";

const ask = (f, ...args) => main(args, f.clone).out;
const written = (f, text) => {
  const file = join(f.clone, "..", "confirm.json");
  writeFileSync(file, text);
  return file;
};
// The confirming call: what the question showed, one part changed or, with null, left out.
const yes = (f, change = {}) => {
  const shown = { head: f.headOid, base: "dev", method: "squash", subject: "feat: a (#7)", ...change };
  return ask(f, "--pr", "7", "--confirm", written(f, JSON.stringify(Object.fromEntries(Object.entries(shown).filter(([, value]) => value !== null)))));
};
const fixture = (pull = {}, data = {}, made = {}) => {
  const f = openFixture(made);
  return { ...f, gh: github(f, { pulls: [openPull(f, pull)], ...data }) };
};
const squashOnly = [{ type: "pull_request", parameters: { allowed_merge_methods: ["squash"] } }];
const state = (f, stage, branch = "feat/x") =>
  writeInto(f.clone, ".devcycle/state.md", `# devcycle state\n- format: 3\n- stage: ${stage}\n- branch: ${branch} (cut from dev at abc1234)\n`);

test("a ready pull request is described without a line, and the confirming call prints it for the checked commit", () => {
  const f = fixture({ reviews: [{ state: "APPROVED", author: { login: "ann" } }] });
  const shown = ask(f);
  assert.deepEqual([shown.ok, shown.state, shown.ready, shown.missing], [true, "open", true, []]);
  assert.deepEqual([shown.pull.number, shown.pull.head, shown.pull.base, shown.pull.headOid], [7, "feat/x", "dev", f.headOid]);
  assert.deepEqual([shown.passed, shown.approvedBy, shown.methods, shown.method, shown.subject], [1, ["ann"], ["squash", "merge", "rebase"], "squash", "feat: a (#7)"]);
  assert.equal(shown.command, undefined);
  assert.equal(yes(f).command, `gh pr merge 7 --repo github.com/o/r --squash --match-head-commit ${f.headOid} --subject 'feat: a (#7)'`);
  assert.equal(yes(f, { method: "rebase", subject: null }).command, `gh pr merge 7 --repo github.com/o/r --rebase --match-head-commit ${f.headOid}`);
  assert.ok(!f.gh.calls().some(([area, verb]) => `${area} ${verb}` === "pr merge"), "the script never merges");
});

// `gh api` writes with another method, a request body, a mutation, or a field outside GraphQL, which makes it a POST.
const writes = ([area, verb, ...rest]) => area !== "api"
  ? !["pr view", "pr list", "repo view"].includes(`${area} ${verb}`)
  : rest.some((arg) => /^(-X|--method|--input|query=\s*mutation\b)/.test(arg) || (verb !== "graphql" && /^(-[fF]|--field|--raw-field)/.test(arg)));

test("one that is not ready lists what is missing, prints no line even when confirmed, and writes nothing here or on GitHub", () => {
  const f = fixture({ isDraft: true, checks: [aCheck({ conclusion: "FAILURE" })] });
  const before = [git(f.clone, "for-each-ref", "refs/heads"), git(f.clone, "status", "--porcelain")];
  for (const out of [ask(f), yes(f)]) {
    assert.deepEqual([out.ok, out.ready, out.missing.map(({ kind }) => kind).sort(), out.command], [true, false, ["check-failed", "draft"], undefined]);
  }
  assert.deepEqual([git(f.clone, "for-each-ref", "refs/heads"), git(f.clone, "status", "--porcelain")], before);
  assert.deepEqual(f.gh.calls().filter(writes), []);
});

test("whatever changed after the question is named, and no line is printed", () => {
  const f = fixture();
  writeInto(f.clone, "b.txt", "b\n");
  commitAll(f.clone, "feat: b");
  const later = git(f.clone, "rev-parse", "feat/x");
  const changedTo = (pull, data = {}) => { f.gh.set({ pulls: [openPull(f, pull)], rules: [], ...data }); return yes(f); };
  for (const [out, text] of [
    [changedTo({ headRefOid: later }), /commit/],
    [changedTo({ baseRefName: "main" }), /main/],
  ]) {
    assert.equal(out.command, undefined);
    assert.match(out.changed.join(" "), text);
  }
  f.gh.set({ pulls: [openPull(f)], rules: squashOnly });
  const method = yes(f, { method: "merge" });
  assert.equal(method.command, undefined);
  assert.match(method.changed.join(" "), /merge/);
  const red = changedTo({ checks: [aCheck({ conclusion: "FAILURE" })] });
  assert.deepEqual([red.ready, red.command], [false, undefined]);
});

test("the method: the only one left, squash by default, a merge commit between two long-lived branches", () => {
  const f = fixture();
  const methodWith = (pull, data) => { f.gh.set({ pulls: [openPull(f, pull)], repo: {}, rules: [], ...data }); return ask(f, "--pr", "7").method; };
  assert.equal(methodWith({}, {}), "squash");
  assert.equal(methodWith({}, { repo: { squashMergeAllowed: false } }), "merge");
  assert.equal(methodWith({}, { repo: { squashMergeAllowed: false, mergeCommitAllowed: false } }), "rebase");
  assert.equal(methodWith({ headRefName: "main" }, {}), "merge");
  assert.equal(methodWith({ headRefName: "main" }, { rules: squashOnly }), "squash");
  assert.equal(methodWith({ headRefName: "main", isCrossRepository: true }, {}), "squash", "a fork's main is no long-lived branch here");
});

test("a title that is no Conventional Commit gives no subject, and a bad subject is refused", () => {
  const f = fixture({ title: "Add a thing" });
  assert.equal(ask(f).subject, null);
  for (const subject of ["Add a thing (#7)", "fix: a\nb", "fix: ", "nope: a"]) {
    const out = yes(f, { subject });
    assert.equal(out.ok, false, subject);
    assert.match(out.reason, /Conventional Commit/);
  }
  assert.equal(yes(f, { subject: null }).ok, false, "a squash needs one");
  assert.match(yes(f, { subject: "fix(a/b)!: c (#7)" }).command, /'fix\(a\/b\)!: c \(#7\)'$/);
});

test("a title cannot run anything in the line, which gh gets word for word", { skip: process.platform === "win32" && "POSIX only: sh runs the line, and on Windows it does not find the .cmd fake gh" }, () => {
  const title = "fix: it's $(touch x) `touch y` \"z\" \\ ; & |";
  const f = fixture({ title });
  const { subject } = ask(f);
  const { command } = yes(f, { subject });
  const ran = spawnSync("sh", ["-c", command], { cwd: f.clone, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(f.gh.calls().at(-1), ["pr", "merge", "7", "--repo", "github.com/o/r", "--squash", "--match-head-commit", f.headOid, "--subject", `${title} (#7)`]);
  for (const name of ["x", "y"]) assert.ok(!existsSync(join(f.clone, name)), name);
});

test("a confirming file that cannot be read or lacks a part is refused, and prints no line", () => {
  const f = fixture();
  const full = { head: f.headOid, base: "dev", method: "squash", subject: "feat: a (#7)" };
  for (const [text, reason] of [
    ["{", /--confirm/], ["null", /--confirm/], ['"x"', /--confirm/],
    [JSON.stringify({ ...full, head: undefined }), /head/],
    [JSON.stringify({ ...full, base: 5 }), /base/],
    [JSON.stringify({ ...full, method: "octopus" }), /method/],
    [JSON.stringify({ ...full, subject: ["fix: a"] }), /subject/],
  ]) {
    const out = ask(f, "--pr", "7", "--confirm", written(f, text));
    assert.deepEqual([out.ok, out.command], [false, undefined], text);
    assert.match(out.reason, reason, text);
  }
  assert.match(ask(f, "--pr", "7", "--confirm", join(f.clone, "..", "none.json")).reason, /--confirm/);
});

test("the line that shows a workflow quotes a file name the shell would otherwise run", () => {
  const path = ".github/workflows/$(touch x).yml";
  const f = fixture({}, {}, { change: (clone) => writeInto(clone, path, "on: push\n") });
  const [start] = ask(f).starts;
  assert.equal(start.show, `git show '${f.headOid}:${path}'`);
  if (process.platform === "win32") return;
  const ran = spawnSync("sh", ["-c", start.show], { cwd: f.clone, encoding: "utf8" });
  assert.deepEqual([ran.status, ran.stdout], [0, "on: push\n"], ran.stderr);
  assert.ok(!existsSync(join(f.clone, "x")));
});

test("the workflows a merge can start are listed with their triggers, also one only the pull request adds", () => {
  const at = (name) => `.github/workflows/${name}`;
  const f = fixture({}, {}, {
    files: {
      [at("both.yml")]: "name: Both\non: [push, pull_request]\njobs: {}\n",
      [at("check.yml")]: "name: Check\non: pull_request\njobs: {}\n",
      [at("closed.yml")]: "name: Closed\n'on':\n  pull_request:\n    types: [closed]\njobs: {}\n",
      [at("gone.yml")]: "name: Gone\non: push\n",
      [at("nightly.yml")]: "name: Nightly\non:\n  schedule:\n    - cron: '0 6 * * *'\n  workflow_dispatch:\njobs: {}\n",
      [at("odd.yml")]: "name: Odd\njobs: {}\n",
      [at("release.yml")]: "name: Release\non:\n  push:\n    # not the push of a tag\n    branches: [dev]\npermissions: {}\n",
    },
    change: (clone) => {
      writeInto(clone, at("added.yaml"), "on: push\n");
      writeInto(clone, at("both.yml"), "name: Both\non: [push, pull_request]\njobs: {publish: {}}\n");
      git(clone, "rm", "-q", at("gone.yml"));
    },
  });
  const { starts } = ask(f);
  assert.deepEqual(starts.map(({ path, ref, name }) => [path, ref, name]), [
    [at("added.yaml"), f.headOid, "added.yaml"], [at("both.yml"), f.headOid, "Both"], [at("closed.yml"), "origin/dev", "Closed"],
    [at("odd.yml"), "origin/dev", "Odd"], [at("release.yml"), "origin/dev", "Release"]]);
  const { on } = starts.at(-1);
  assert.match(on, /branches: \[dev\]/);
  assert.doesNotMatch(on, /not the push|permissions/);
});

test("a workflow that both sides changed is listed with both copies, so a trigger only the base has is not lost", () => {
  const path = ".github/workflows/check.yml";
  const text = (on, jobs) => `name: Check\non:\n${on}permissions: {}\nenv:\n  A: a\n  B: b\n  C: c\njobs: {${jobs}}\n`;
  const f = fixture({}, {}, {
    files: { [path]: text("  pull_request:\n", "") },
    change: (clone) => writeInto(clone, path, text("  pull_request:\n", "publish: {}")),
  });
  assert.deepEqual(ask(f).starts, [], "nothing on either side starts on a merge");
  onDev(f, (origin) => writeInto(origin, path, text("  pull_request:\n  push:\n", "")));
  const { starts } = ask(f);
  assert.deepEqual(starts.map((each) => [each.path, each.ref]), [[path, f.headOid], [path, "origin/dev"]]);
  assert.match(starts[1].on, /push:/);
});

test("local commits are counted where the branch diverged from the pull request, without those of the base", () => {
  const f = fixture();
  writeInto(f.clone, "late.txt", "late\n");
  git(f.clone, "add", "late.txt");
  git(f.clone, "commit", "-q", "--amend", "--no-edit");
  assert.equal(ask(f, "--pr", "7").unpushed, 1);
  f.gh.set({ pulls: [openPull(f, { isCrossRepository: true })] });
  assert.equal(ask(f, "--pr", "7").unpushed, 1, "a fork pull request's amended branch");
  f.gh.set({ pulls: [openPull(f)] });
  onDev(f, (origin) => writeInto(origin, "c.txt", "c\n"));
  git(f.clone, "rebase", "-q", "origin/dev");
  assert.equal(ask(f, "--pr", "7").unpushed, 1);
  f.gh.set({ pulls: [openPull(f, { isCrossRepository: true })] });
  assert.equal(ask(f, "--pr", "7").unpushed, 1, "git cannot tell a fork pull request's rebased branch from another of its name");
});

// The question says that merging closes the unfinished cycle unless `unpushed`, so that has to be what follows.
test("a stage is named for a fork's pull request too, and local commits are counted exactly where the cycle stays open", () => {
  for (const isCrossRepository of [true, false]) {
    const f = fixture({ isCrossRepository });
    const named = () => {
      state(f, "planning");
      const { unfinished, unpushed } = ask(f, "--pr", "7");
      const after = cycleState(f.clone, { head: "feat/x", headOid: f.headOid }).status;
      return [unfinished, unpushed, after];
    };
    const from = `fork: ${isCrossRepository}`;
    git(f.clone, "reset", "-q", "--hard", "HEAD~1");
    assert.deepEqual(named(), ["planning", 0, "todo"], `${from}, behind the pull request`);
    writeInto(f.clone, "b.txt", "b\n");
    commitAll(f.clone, "chore: own");
    assert.deepEqual(named(), ["planning", 1, "blocked"], `${from}, diverged`);
    onDev(f, (origin) => writeInto(origin, "c.txt", "c\n"));
    git(f.clone, "reset", "-q", "--hard", "origin/dev");
    assert.deepEqual(named(), ["planning", 1, "blocked"], `${from}, only commits of the base`);
    git(f.clone, "switch", "-q", "--detach");
    git(f.clone, "branch", "-q", "-D", "feat/x");
    assert.deepEqual(named(), ["planning", 0, "todo"], `${from}, no local branch`);
  }
});

// A state file names `main` or `dev` while its cycle has no topic branch yet.
test("a fork's pull request from main or dev counts nothing of that branch here, and names only a cycle the merge closes", () => {
  for (const head of ["main", "dev"]) {
    const f = fixture();
    const named = (base, isCrossRepository = true) => {
      f.gh.set({ pulls: [openPull(f, { headRefName: head, baseRefName: base, isCrossRepository })] });
      state(f, "planning", head);
      const { unfinished, unpushed } = ask(f, "--pr", "7");
      return [unfinished, unpushed, cycleState(f.clone, { head, headOid: f.headOid }).status];
    };
    const bases = (expected, when) => {
      for (const base of ["main", "dev"]) assert.deepEqual(named(base), expected, `${head} into ${base}, ${when}`);
    };
    const other = head === "main" ? "dev" : "main";
    git(f.clone, "branch", "-q", "-f", head, `${f.headOid}~1`);
    bases(["planning", 0, "todo"], "behind the pull request");
    writeInto(f.origin, "m.txt", "m\n");
    commitAll(f.origin, "chore: on main");
    onDev(f, (origin) => writeInto(origin, "d.txt", "d\n"));
    git(f.clone, "branch", "-q", "-f", head, `origin/${head}`);
    bases([null, 0, "blocked"], "level with origin");
    assert.deepEqual(named(other, false), ["planning", 1, "blocked"], `${head} of this repo, level with origin`);
    git(f.clone, "switch", "-q", head);
    writeInto(f.clone, "own.txt", "own\n");
    git(f.clone, "add", "own.txt");
    git(f.clone, "commit", "-q", "-m", "chore: own");
    git(f.clone, "switch", "-q", "feat/x");
    bases([null, 0, "blocked"], "ahead of origin");
    assert.deepEqual(named(other, false), ["planning", 2, "blocked"], `${head} of this repo, ahead of origin`);
  }
});

test("a merge of the base into the branch is not named among the subjects a rebase would keep", () => {
  const f = fixture();
  onDev(f, (origin) => writeInto(origin, "c.txt", "c\n"));
  git(f.clone, "merge", "-q", "--no-ff", "--no-edit", "origin/dev");
  f.gh.set({ pulls: [openPull(f, { headRefOid: git(f.clone, "rev-parse", "feat/x") })] });
  assert.deepEqual(ask(f).oddSubjects, []);
});

test("unpushed commits, subjects a rebase would keep, a base that is itself under review and an unfinished cycle are named", () => {
  const f = fixture();
  assert.deepEqual((({ unpushed, stackedOn, unfinished, oddSubjects }) => [unpushed, stackedOn, unfinished, oddSubjects])(ask(f)), [0, null, null, []]);
  state(f, "execution", "feat/other");
  assert.equal(ask(f, "--pr", "7").unfinished, null, "another branch's cycle");
  state(f, "branch-review");
  writeInto(f.clone, "b.txt", "b\n");
  commitAll(f.clone, "wip");
  git(f.origin, "branch", "feat/base", "dev");
  f.gh.set({ pulls: [openPull(f, { baseRefName: "feat/base" }), openPull(f, { number: 8, headRefName: "feat/base", baseRefName: "dev" })] });
  const noted = ask(f, "--pr", "7");
  assert.deepEqual([noted.unpushed, noted.stackedOn, noted.unfinished, noted.oddSubjects], [1, 8, "branch-review", []]);
  const tip = git(f.clone, "rev-parse", "feat/x");
  git(f.clone, "push", "-q", "origin", "feat/x");
  f.gh.set({ pulls: [openPull(f, { headRefOid: tip }), openPull(f, { number: 9, headRefName: "dev", baseRefName: "main" })] });
  state(f, "done");
  const pushed = ask(f, "--pr", "7");
  assert.deepEqual([pushed.unpushed, pushed.stackedOn, pushed.unfinished, pushed.oddSubjects], [0, 9, null, ["wip"]], "merging into dev adds to the open release from dev");
});

test("after the merge the check leads to the after-merge plan, with and without a state file", () => {
  const f = fixture();
  onDev(f, () => git(f.origin, "merge", "--squash", "-q", "feat/x"));
  f.gh.set({ pulls: [pullOf({ ...f, mergeCommit: git(f.clone, "rev-parse", "origin/dev") })] });
  assert.deepEqual(ask(f), { ok: true, state: "merged", number: 7 });
  state(f, "done");
  assert.deepEqual(ask(f, "--branch", "feat/x"), { ok: true, state: "merged", number: 7 });
  assert.equal(call(f.clone, "plan", "--pr", "7").ok, true);
});

test("closed, not found, no gh and a wrong call each say so", () => {
  const f = fixture({ state: "CLOSED" });
  assert.deepEqual(ask(f, "--pr", "7"), { ok: true, state: "closed", number: 7 });
  f.gh.set({ pulls: [] });
  assert.match(ask(f).reason, /number/);
  f.gh.set({ down: true });
  assert.match(ask(f, "--pr", "7").reason, /not logged in/);
  const confirmation = written(f, JSON.stringify({ head: f.headOid, base: "dev", method: "rebase" }));
  for (const args of [["--pr", "x"], ["--pr", "7", "--branch", "feat/x"], ["--confirm", confirmation], ["--pr", "7", "--subject", "fix: a"], ["--admin"]]) {
    const { code, out } = main(args, f.clone);
    assert.deepEqual([code, out.ok], [1, false], args.join(" "));
  }
});
