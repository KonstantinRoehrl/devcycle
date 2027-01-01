// src/merge/: what a repo declares for after a merge, what the user approved, and what ran.
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { commandLine, DECLARATION, readDeclaration } from "../../src/merge/declared-steps.mjs";
import { originOf, repoNameOf, whyNotGitHub } from "../../src/merge/github.mjs";
import { makeRepo, writeInto } from "./helpers.mjs";
import { call, cloneOf, declare, git, github, mergedFixture, moveTo, onDev, storeText } from "./after-merge-fixture.mjs";

const SKILL = ".claude/skills/release/SKILL.md";
const skill = (issues = "Comment on them.", other = "Tag it.") => `# Release\n\n## Issue work\n\n${issues}\n\n## Release flow\n\n${other}\n`;
const FOLLOW = { id: "issues", title: "Issue work", follow: `${SKILL}#issue-work` };
const RUN = { id: "log", title: "Log the merge", run: ["node", "tools/log.mjs", "{pr}"] };
const LOG = 'import { appendFileSync } from "node:fs";\nappendFileSync("log.txt", `${process.argv[2]}\\n`);\n';
const fixture = (steps = [FOLLOW, RUN]) => mergedFixture({ steps, files: { [SKILL]: skill(), "tools/log.mjs": LOG } });
const read = (f) => readDeclaration({ checkout: f.clone, base: "dev" });
const stepOf = (f, id) => read(f).steps.find((step) => step.id === id);
const approve = (f, id, mode = "auto") => call(f.clone, "approve", "--base", "dev", "--id", id, "--hash", stepOf(f, id).hash, "--mode", mode);
const start = (f, id, ...more) => call(f.clone, "start", "--base", "dev", "--pr", "7", "--merge-commit", f.mergeCommit, "--id", id, ...more);
const finish = (f, id, status) => call(f.clone, "finish", "--pr", "7", "--id", id, "--status", status);

test("a declared step runs once: the second run changes no file, no ref and no record", () => {
  const f = fixture();
  assert.equal(approve(f, "log").ok, true);
  const first = start(f, "log");
  assert.equal(first.command, "node tools/log.mjs 7");
  execFileSync(process.execPath, first.command.split(" ").slice(1), { cwd: f.clone });
  assert.equal(finish(f, "log", "done").ok, true);
  const before = [storeText(f.clone), git(f.clone, "status", "--porcelain"), git(f.clone, "for-each-ref"), readFileSync(join(f.clone, "log.txt"), "utf8")];
  assert.equal(start(f, "log").skip, "done");
  assert.equal(finish(f, "log", "done").ok, true);
  assert.deepEqual([storeText(f.clone), git(f.clone, "status", "--porcelain"), git(f.clone, "for-each-ref"), readFileSync(join(f.clone, "log.txt"), "utf8")], before);
});

test("nothing starts without an approval, and listing starts nothing", () => {
  const f = fixture();
  const listed = call(f.clone, "steps", "--base", "dev", "--pr", "7");
  assert.deepEqual(listed.steps.map((s) => [s.id, s.approval.state, s.outcome]), [["issues", "new", null], ["log", "new", null]]);
  assert.match(listed.steps[0].text, /^## Issue work\n\nComment on them\./);
  for (const id of ["issues", "log"]) {
    const refused = start(f, id);
    assert.deepEqual([refused.ok, refused.approval], [false, "new"]);
    assert.equal(refused.text ?? refused.command, undefined, "a refused step hands out nothing to carry out");
  }
  assert.equal(git(f.clone, "status", "--porcelain"), "");
});

test("a follow step hands over its approved section with the facts of the merge", () => {
  const f = fixture();
  assert.equal(approve(f, "issues", "show").ok, true);
  const started = start(f, "issues");
  assert.equal(started.mode, "show");
  assert.match(started.text, /Comment on them\./);
  assert.doesNotMatch(started.text, /Release flow/);
  assert.deepEqual(started.facts, { pr: 7, base: "dev", mergeCommit: f.mergeCommit, mainCheckout: f.clone });
});

const CHANGES = [
  ["the step's own entry", "log", (dir) => declare(dir, [FOLLOW, { ...RUN, run: [...RUN.run, "--force"] }])],
  ["the section a step follows", "issues", (dir) => writeInto(dir, SKILL, skill("Close them all."))],
  ["a file a command names", "log", (dir) => writeInto(dir, "tools/log.mjs", `${LOG}// more\n`)],
];
for (const [what, id, change] of CHANGES)
  test(`a change to ${what} asks again before it starts, and shows the approved text`, () => {
    const f = fixture();
    approve(f, "issues");
    approve(f, "log");
    onDev(f, change);
    const refused = start(f, id);
    assert.deepEqual([refused.ok, refused.approval], [false, "changed"]);
    const listed = call(f.clone, "steps", "--base", "dev").steps.find((s) => s.id === id);
    assert.ok(listed.approval.previous, "the approved text is kept to show what changed");
    const other = id === "log" ? "issues" : "log";
    assert.equal(call(f.clone, "steps", "--base", "dev").steps.find((s) => s.id === other).approval.state, "approved");
  });

test("an edit to another section, and CRLF line ends, keep the approval", () => {
  const f = fixture();
  approve(f, "issues");
  onDev(f, (dir) => writeInto(dir, SKILL, skill("Comment on them.", "Do it differently.").replaceAll("\n", "\r\n")));
  assert.equal(start(f, "issues").ok, true);
});

test("a hash the user was not shown approves nothing", () => {
  const f = fixture();
  const shown = stepOf(f, "issues").hash;
  onDev(f, (dir) => writeInto(dir, SKILL, skill("Close them all.")));
  assert.equal(call(f.clone, "approve", "--base", "dev", "--id", "issues", "--hash", shown, "--mode", "auto").ok, false);
  assert.equal(start(f, "issues").approval, "new");
});

test("a command waits while this checkout's copy of a file it names is not the approved one", () => {
  const f = fixture();
  onDev(f, (dir) => writeInto(dir, "tools/log.mjs", `${LOG}// newer\n`));
  approve(f, "log");
  const waiting = start(f, "log");
  assert.deepEqual([waiting.ok, waiting.stale], [false, ["tools/log.mjs"]]);
  assert.equal(call(f.clone, "steps", "--base", "dev", "--pr", "7").steps[1].outcome, null, "a step that waits has not started");
  writeFileSync(join(f.clone, "tools/log.mjs"), `${LOG}// newer\n`.replaceAll("\n", "\r\n"));
  assert.equal(start(f, "log").ok, true);
});

test("a no to a step holds for that text only", () => {
  const f = fixture();
  approve(f, "issues", "refuse");
  assert.equal(start(f, "issues").approval, "refused");
  onDev(f, (dir) => writeInto(dir, SKILL, skill("Close them all.")));
  assert.equal(start(f, "issues").approval, "changed");
});

test("started and never finished asks; failed runs again; declined is settled unless asked for by name", () => {
  const f = fixture();
  approve(f, "log");
  start(f, "log");
  assert.equal(start(f, "log").ask, "interrupted");
  assert.equal(start(f, "log", "--again").command, "node tools/log.mjs 7");
  finish(f, "log", "failed");
  assert.equal(start(f, "log").command, "node tools/log.mjs 7");
  finish(f, "log", "declined");
  assert.equal(start(f, "log").skip, "declined");
  assert.equal(start(f, "log", "--again").ok, true);
  assert.equal(finish(f, "issues", "done").ok, false, "a step that never started is not done");
});

test("the answers of the generic steps are kept under ids no declared step can have", () => {
  const f = fixture();
  for (const id of ["generic:comment-12", "generic:remote-branch", "generic:switch", "generic:setup"]) assert.equal(finish(f, id, "declined").ok, true, id);
  assert.equal(finish(f, "generic:anything", "declined").ok, false);
});

test("the approval belongs to this repo in this checkout: worktrees share it, a second clone and another repo there do not", () => {
  const f = fixture();
  approve(f, "issues");
  const worktree = `${f.clone}-wt`;
  git(f.clone, "worktree", "add", "-q", "--detach", worktree, "origin/dev");
  const state = (dir) => call(dir, "steps", "--base", "dev").steps.find((s) => s.id === "issues").approval.state;
  assert.equal(state(worktree), "approved");
  assert.equal(state(cloneOf(f.origin, "second")), "new");
  git(f.clone, "config", "remote.origin.url", "https://github.com/o/other.git");
  assert.equal(state(f.clone), "new");
});

test("an unreadable record stops the command instead of reading as no record", () => {
  const f = fixture();
  approve(f, "issues");
  writeFileSync(call(f.clone, "steps", "--base", "dev").record, "{");
  const broken = call(f.clone, "steps", "--base", "dev");
  assert.equal(broken.ok, false);
  assert.match(broken.reason, /\.json/);
});

test("the base's declaration wins over the checkout's, whose own counts when the base has none", () => {
  const f = fixture([FOLLOW]);
  declare(f.clone, [RUN]);
  assert.deepEqual([read(f).source, read(f).steps.map((s) => s.id)], ["base", ["issues"]]);
  const bare = mergedFixture({ files: { "tools/log.mjs": LOG } });
  assert.deepEqual(read(bare), { source: null, steps: [], unknown: [], error: null });
  declare(bare.clone, [RUN]);
  assert.deepEqual([read(bare).source, read(bare).steps.map((s) => s.id)], ["checkout", ["log"]]);
});

const VIA_FLAG = [
  ["a flag's value", "--import=./tools/reg.mjs", { "tools/reg.mjs": "a\n" }, "tools/reg.mjs"],
  ["a value after a second =", "--env=HOOK=tools/reg.mjs", { "tools/reg.mjs": "a\n" }, "tools/reg.mjs"],
  ["a value joined to a short flag", "-ftools/Makefile", { "tools/Makefile": "a\n" }, "tools/Makefile"],
  ["a file named with @", "@tools/body.json", { "tools/body.json": "{}\n" }, "tools/body.json"],
  ["a folder run by its index", "tools/notify", { "tools/notify/index.js": "a\n" }, "tools/notify/index.js"],
  ["a folder's package main", "tools/notify", { "tools/notify/package.json": '{"main":"lib/go"}', "tools/notify/lib/go.js": "a\n" }, "tools/notify/lib/go.js"],
  ["a name without its ending", "tools/gen", { "tools/gen.js": "a\n" }, "tools/gen.js"],
];
for (const [what, part, files, named] of VIA_FLAG)
  test(`a file a command names by ${what} is shown, and a change to it asks again`, () => {
    const f = mergedFixture({ steps: [{ ...RUN, run: ["node", part] }], files });
    assert.ok(call(f.clone, "steps", "--base", "dev").steps[0].text.includes(`--- ${named}\n`), "the file is shown");
    approve(f, "log");
    onDev(f, (dir) => writeInto(dir, named, `${files[named]}\n`));
    assert.equal(start(f, "log").approval, "changed");
  });

test("a folder's Makefile is listed once, whatever the disk makes of its case", () => {
  const f = mergedFixture({ steps: [{ ...RUN, run: ["make", "-C", "tools"] }], files: { "tools/Makefile": "all:\n" } });
  assert.deepEqual(stepOf(f, "log").files.map((file) => file.path), ["tools/Makefile"]);
});

test("a file the base does not hold is shown from this checkout, and asks again however it changes", () => {
  const f = mergedFixture({ steps: [{ ...RUN, run: ["node", "tools/gen.mjs"] }] });
  writeInto(f.clone, "tools/gen.mjs", "first\n");
  assert.match(call(f.clone, "steps", "--base", "dev").steps[0].text, /--- tools\/gen\.mjs\nfirst/);
  approve(f, "log");
  assert.equal(start(f, "log").ok, true);
  writeInto(f.clone, "tools/gen.mjs", "second\n");
  assert.equal(start(f, "log", "--again").approval, "changed");
});

test("a file that appears after the approval asks again", () => {
  const f = mergedFixture({ steps: [{ ...RUN, run: ["node", "tools/gen.mjs"] }] });
  approve(f, "log");
  writeInto(f.clone, "tools/gen.mjs", "built later\n");
  assert.equal(start(f, "log").approval, "changed");
});

const BYTES = [
  ["bytes that are no UTF-8", [0x41, 0x80, 0x81, 0x0a], [0x41, 0x90, 0xff, 0x0a]],
  ["a CRLF inside a binary file", [0x00, 0x0d, 0x0a], [0x00, 0x0a]],
];
for (const [what, from, to] of BYTES)
  test(`a change of ${what} asks again`, () => {
    const f = mergedFixture({ steps: [{ ...RUN, run: ["sh", "tools/bin"] }], files: { "tools/bin": Buffer.from(from) } });
    assert.match(call(f.clone, "steps", "--base", "dev").steps[0].text, /--- tools\/bin\n\(not UTF-8 text: \d+ bytes, sha256 [0-9a-f]{64}\)/);
    approve(f, "log");
    assert.equal(start(f, "log").ok, true);
    onDev(f, (dir) => writeInto(dir, "tools/bin", Buffer.from(to)));
    assert.equal(start(f, "log", "--again").approval, "changed");
  });

const OUTSIDE = [
  ["an absolute argument", ["sh", "/tmp/x.sh"]],
  ["an absolute flag value", ["node", "--config=/tmp/x.json"]],
  ["a flag value out of the repo", ["node", "--config=../outside.json"]],
  ["a short flag's value out of the repo", ["cc", "-I../include"]],
  ["a Windows drive path", ["node", "C:\\tools\\x.mjs"]],
  ["a file URL", ["node", "--import=file:///tmp/x.mjs"]],
];
for (const [what, run] of OUTSIDE)
  test(`a command with ${what} is refused`, () => {
    const f = mergedFixture({ steps: [{ ...RUN, run }] });
    assert.deepEqual(read(f).steps, []);
    assert.match(read(f).error, /run points outside the repo/);
  });

test("the program itself may be an absolute path", () => {
  const f = mergedFixture({ steps: [{ ...RUN, run: ["/bin/sh", "tools/log.sh"] }], files: { "tools/log.sh": "a\n" } });
  assert.deepEqual([read(f).error, stepOf(f, "log").files.map((file) => file.path)], [null, ["tools/log.sh"]]);
});

const LINKS = [["inside the repo", "real"], ["out of the repo", "../outside"]];
for (const [what, target] of LINKS)
  test(`a command that reaches a file through a linked folder ${what} is refused`, () => {
    const f = mergedFixture({ steps: [RUN], files: { "real/log.mjs": LOG } });
    onDev(f, (dir) => {
      writeInto(dir, "target", target);
      git(dir, "update-index", "--add", "--cacheinfo", `120000,${git(dir, "hash-object", "-w", "target")},tools`);
      git(dir, "commit", "-qm", "chore: link");
      git(dir, "checkout", "-q", "--", "tools");
    });
    assert.deepEqual(read(f).steps, []);
    assert.match(read(f).error, /tools\/log\.mjs is a link/);
  });

const REFUSED = [
  ["https://gitlab.com/o/r.git", /origin is on gitlab\.com.*gh has no working sign-in.*gh auth login --hostname gitlab\.com/],
  ["https://github.example.com/o/r.git", /origin is on github\.example\.com/],
  ["/srv/git/r.git", /no origin remote with a host\/owner\/repository address/],
];
test("an origin that is not on GitHub gets no approval and hands out nothing", () => {
  const f = fixture();
  const gh = github(f, { signedIn: ["ghe.example.com"] });
  approve(f, "log");
  for (const [url, reason] of REFUSED) {
    git(f.clone, "config", "remote.origin.url", url);
    const refused = start(f, "log");
    assert.deepEqual([refused.ok, refused.command], [false, undefined], url);
    assert.match(refused.reason, reason, url);
  }
  assert.deepEqual([...new Set(gh.calls().map((args) => args.slice(0, 2).join(" ")))], ["auth status"]);
});

test("an origin written as a url.*.insteadOf shorthand is read as the address git rewrites it to", () => {
  const f = fixture();
  github(f, { signedIn: ["ghe.example.com"] });
  for (const [to, from] of [["https://github.com/", "gh:"], ["https://github.com/o/", "mine:"], ["https://ghe.example.com/", "work:"], ["https://gitlab.com/", "gl:"]])
    git(f.clone, "config", `url.${to}.insteadOf`, from);
  const at = (url) => {
    git(f.clone, "config", "remote.origin.url", url);
    return f.clone;
  };
  assert.deepEqual(["gh:o/r", "mine:r", "work:o/r"].map((url) => repoNameOf(at(url))), ["o/r", "o/r", "ghe.example.com/o/r"]);
  assert.match(whyNotGitHub(originOf(at("gl:o/r"))), /origin is on gitlab\.com,/);
});

test("a github.com record stays named and hashed by owner/name alone", () => {
  const f = fixture();
  approve(f, "issues");
  const record = JSON.parse(storeText(f.clone));
  const stands = "## Issue work\n\nComment on them.";
  assert.deepEqual([record.repo, record.steps.issues.hash],
    ["o/r", createHash("sha256").update(JSON.stringify(["o/r", FOLLOW, stands])).digest("hex")]);
});

test("on a GitHub Enterprise origin a step is approved and run, and a same-named repository elsewhere approves nothing", () => {
  const f = fixture();
  github(f, { signedIn: ["ghe.example.com"] });
  approve(f, "log");
  const onDotCom = stepOf(f, "log").hash;
  moveTo(f, "git@ghe.example.com:O/R.git");
  assert.equal(start(f, "log").approval, "new");
  assert.notEqual(stepOf(f, "log").hash, onDotCom);
  assert.equal(approve(f, "log").ok, true);
  assert.equal(start(f, "log").command, "node tools/log.mjs 7");
  assert.equal(JSON.parse(storeText(f.clone)).repo, "ghe.example.com/o/r");
  git(f.clone, "config", "remote.origin.url", "https://github.com/o/r.git");
  assert.equal(start(f, "log").approval, "new");
});

const BROKEN = [
  ["text that is no JSON", "{", /does not parse/],
  ["no steps", { steps: [] }, /steps/],
  ["an id used twice", { steps: [FOLLOW, { ...RUN, id: "issues" }] }, /issues/],
  ["an id with a colon", { steps: [{ ...RUN, id: "generic:setup" }] }, /generic:setup/],
  ["both kinds at once", { steps: [{ ...FOLLOW, run: ["node"] }] }, /follow.*run|run.*follow/],
  ["neither kind", { steps: [{ id: "x", title: "X" }] }, /follow.*run|run.*follow/],
  ["a path out of the repo", { steps: [{ ...FOLLOW, follow: "../other/notes.md" }] }, /outside/],
  ["a command argument out of the repo", { steps: [{ ...RUN, run: ["node", "tools/../../x.mjs"] }] }, /outside/],
  ["a file that is not there", { steps: [{ ...FOLLOW, follow: "docs/none.md" }] }, /docs\/none\.md/],
  ["a section that is not there", { steps: [{ ...FOLLOW, follow: `${SKILL}#none` }] }, /none/],
  ["a symbolic link", { steps: [{ ...FOLLOW, follow: "docs/link.md" }] }, /link/],
];
for (const [what, declaration, reason] of BROKEN)
  test(`a declaration with ${what} gives its reason and no step`, () => {
    const f = fixture();
    onDev(f, (dir) => {
      writeInto(dir, DECLARATION, typeof declaration === "string" ? declaration : JSON.stringify(declaration));
      writeInto(dir, "target", "../outside.md");
      git(dir, "update-index", "--add", "--cacheinfo", `120000,${git(dir, "hash-object", "-w", "target")},docs/link.md`);
      git(dir, "commit", "-qm", "chore: link");
      git(dir, "checkout", "-q", "--", "docs/link.md");
    });
    const { steps, error } = read(f);
    assert.deepEqual(steps, []);
    assert.match(error, reason);
  });

test("an unknown key is named and changes nothing else", () => {
  const f = fixture();
  onDev(f, (dir) => writeInto(dir, DECLARATION, JSON.stringify({ steps: [{ ...FOLLOW, when: "always" }], version: 2 })));
  assert.deepEqual([read(f).unknown.sort(), read(f).steps.length, read(f).error], [["issues.when", "version"], 1, null]);
});

test("the printed command is one safe shell line, and a placeholder counts only as a whole element", () => {
  const facts = { pr: 7, base: "dev", mergeCommit: "abc", mainCheckout: "/r" };
  const line = commandLine({ entry: { run: ["node", "a b", "it's", "$(x)", "{base}", "x{pr}"] } }, facts);
  assert.equal(line, `node 'a b' 'it'\\''s' '$(x)' dev 'x{pr}'`);
});

test("without a GitHub remote the command says so", () => {
  const out = call(makeRepo(), "steps", "--base", "dev");
  assert.equal(out.ok, false);
  assert.match(out.reason, /remote/);
});

test("never-offer is stored beside the approvals and keeps them", () => {
  const f = fixture();
  approve(f, "issues");
  assert.equal(call(f.clone, "never-offer").ok, true);
  assert.equal(JSON.parse(storeText(f.clone)).setup, "never");
  assert.equal(start(f, "issues").ok, true);
});
