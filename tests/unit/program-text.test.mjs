// hooks/lib/program-text.mjs: whether a program starts processes, and which git commands it names (#677).
import test from "node:test";
import assert from "node:assert/strict";
import { namedGits, startsProcesses } from "../../hooks/lib/program-text.mjs";

const starts = (text, backticksRun = false) => startsProcesses(text, { backticksRun });

test("a program that can start a process is told from one that only edits text", () => {
  for (const text of [
    "import subprocess\nsubprocess.run(x)", "await asyncio.create_subprocess_exec(x)", "await asyncio.create_subprocess_shell(x)","os.system(x)", "os.popen(x)", "os.execvp(a, b)", "exec(open('s').read())",
    'require("child_process")', 'const { spawnSync: s } = x', "execFileSync(a)", "eval(x)", "new Function(x)",
    'system("ls");', "qx{ls}", "%x(ls)", 'Open3.capture2("ls")', 'IO.popen("ls")',
  ]) assert.equal(starts(text), true, text);
  for (const text of ["s = open('f').read()", "/a/.exec(line)", "const system = 1;", "items.map(function (x) {})","print('a `git status` note')", "the executed plan"])
    assert.equal(starts(text), false, text);
});

test("a backtick starts a process only where the language runs it", () => {
  assert.equal(starts("`ls`", true), true);
  assert.equal(starts("`ls`", false), false);
});

const words = (text) => namedGits(text).map((git) => git.words);

test("namedGits reads an argument list, a command string and a chained command", () => {
  assert.deepEqual(words("run(['git', 'reset', '--hard'], check=True)"), [["reset", "--hard"]]);
  assert.deepEqual(words('spawnSync("git", ["-C", dir, "status"])'), [null]);
  assert.deepEqual(words('spawnSync("git", ["-C", "x", "status"])'), [["-C", "x", "status"]]);
  assert.deepEqual(words('os.system("cd x && git checkout -- .")'), [["checkout", "--", "."]]);
  assert.deepEqual(words('sh("git log -1 | head", cwd)'), [["log", "-1"]]);
});

test("a git whose command is a variable or prose has no words, and one inside a sentence is not a command", () => {
  assert.deepEqual(words('run(["git", *args])'), [null]);
  assert.deepEqual(words('f"git {cmd}"'), [null]);
  assert.deepEqual(words("# the git repository"), [null]);
  assert.deepEqual(words("see block-destructive-git.mjs and .git/config"), []);
  assert.deepEqual(namedGits("# never run git reset here").map((git) => git.asCommand), [false]);
  assert.deepEqual(namedGits("'git reset'").map((git) => git.asCommand), [true]);
});

test("a library that runs commands, a shell shebang and an aliased call count as starting a process", () => {
  assert.deepEqual([
    "import { $ } from 'zx';", "const sh = require('shelljs');", "await import('zx/core')", "import \"zx/globals\";", "import {\n  $\n} from 'zx';",
    "import sh\nsh.bash(x)", "from sh import bash", "import os as o\no.system(x)", "from os import system as s", "import pexpect",
    "#!/bin/sh\nls", "#!/usr/bin/env bash\nls", "system @c;", "system $c;",
    "import { $ } from './node_modules/zx/build/index.js';", "require('../node_modules/shelljs')",
  ].filter((text) => !starts(text)), []);
  assert.deepEqual([
    "import fs from 'node:fs';", "const p = require('path');", "import x from './x.mjs';", "import y from '/tmp/y.mjs';",
    "import platform\nplatform.system()", "platform.system( )", "#!/usr/bin/env node\n1", "#!/usr/bin/env python3\n1", "import os, re\nfrom pathlib import Path",
  ].filter((text) => starts(text)), []);
});

test("a git command too long to read to its end ends in a word nothing read-only takes", () => {
  const long = "x".repeat(2000);
  assert.deepEqual(words(`git status ${long}`).map((read) => read?.at(-1)), ["--output"]);
  assert.deepEqual(words(`["git", "branch", "--list", "${long}", "-D"]`), [["branch", "--list", "--output"]]);
  assert.deepEqual(words(`run(["git", "log", ref])\n${long}`), [["log"]]);
});

test("a call through a here-document or a Perl quote, and a package re-exported, start a process", () => {
  assert.deepEqual([
    "system <<~SH\n  ls\nSH", "system <<-SH\nls\nSH", "system qw(\nls\n);", "system q{ls};", "exec qq{ls};",
    "export * from 'zx/globals';", "export { $ } from 'zx';",
  ].filter((text) => !starts(text)), []);
  assert.deepEqual([
    "export * from './x.mjs';", "export { readFileSync } from 'node:fs';", "the system q. of the day", "system quota",
    "s = 'system <<~SH'", "note = 'exec <<EOF is shell'", "// export these from 'a'",
  ].filter((text) => starts(text)), []);
});

test("a long run of blanks after import is read in linear time", () => {
  const started = Date.now();
  assert.equal(starts(`import${" ".repeat(60000)}x`), false);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
});

test("namedGits reads a large text in linear time", () => {
  const text = "# see git status in the notes of this long line of prose\n".repeat(8000);
  const started = Date.now();
  assert.equal(namedGits(text).length, 8000);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
});
