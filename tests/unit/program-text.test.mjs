// hooks/lib/program-text.mjs: whether a program starts processes, and which git commands it names (#677).
import test from "node:test";
import assert from "node:assert/strict";
import { namedGits, startsProcesses } from "../../hooks/lib/program-text.mjs";

const starts = (text, options) => startsProcesses(text, options);
// A program the guard knows the language of, on a line that runs nothing else.
const python = (text) => startsProcesses(text, { language: "python", stringsAreData: true });
const node = (text) => startsProcesses(text, { language: "node", stringsAreData: true });
// Every row is asked before the assertion, so a red run names all the rows that differ, not the first.
function all(want, texts, ask = starts) {
  assert.deepEqual(texts.filter((text) => ask(text) !== want), [], `expected ${want} for each of these`);
}

test("a program that imports only modules which start nothing does not start a process", () => {
  all(false, [
    "import re, json\nfrom pathlib import Path", "from __future__ import annotations", "import os, sys\nprint(os.environ.get('X'), sys.argv)",
    "import os.path\nos.path.join(a, b)", "from os import (\n    path,  # one\n    sep,\n)", "from os.path import join as j", "import textwrap as t",
    "import platform\nplatform.system()", "platform.system( )", "if x:\n    import json", "from pathlib import \\\n    Path",
    "import fs from 'node:fs';", "const p = require('path');", "import {\n  readFileSync,\n} from \"node:fs\";",
    "import test from 'node:test';\nimport assert from 'node:assert/strict';", "const { join } = await import('node:path');",
    "export { readFileSync } from 'node:fs';",
    "s = open('f').read()", "/a/.exec(line)", "re.compile('x')", "const system = 1;", "items.map(function (x) {})", "the executed plan",
    "if (require.main === module) main();", "import.meta.url", "// export these from 'a'",
  ]);
});

test("any other import starts processes, however it is written", () => {
  all(true, [
    "import subprocess\nsubprocess.run(x)", "import os, sh", "import sys, pexpect", "import sh\nsh.bash(x)", "from sh import bash",
    "from os import (\n    system as run,\n)", "from os import (system\n    as run)", "import os, \\\n    sh", "x = 1; import sh", "try: import sh\nexcept E: pass",
    "import trio", "import asyncio", "from . import helper", "from helper import run", "from json import (", "from os import *",
    "import os as o\no.system(x)", "from os import system as s", "import pexpect",
    'require("child_process")', "import { $ } from 'zx';", "const sh = require('shelljs');", "await import('zx/core')", "import \"zx/globals\";",
    "import {\n  $\n} from 'zx';", "export * from 'zx/globals';", "export { $ } from 'zx';", "import cluster from 'node:cluster';",
    "import { Worker } from 'node:worker_threads';", "import { createRequire } from 'node:module';", "import test from 'test';",
    "import { $ } from './node_modules/zx/build/index.js';", "require('../node_modules/shelljs')",
  ]);
});

test("a process call an allowed module or the language offers starts processes", () => {
  all(true, [
    "import os\nos.system(x)", "os.popen(x)", "os.execvp(a, b)", "os.posix_spawn(p, a, e)", "os.posix_spawnp('sh', a, e)", "os.spawnv(1, a)", "os.fork()",
    "pathlib.os.system(x)", "import os\ngetattr(os, 'sys' + 'tem')(x)", "import os\np = os\np.system(x)", "import os\nos.__dict__['system'](x)",
    "eval(x)", "exec(open('s').read())", "compile(s, 'f', 'exec')", "__import__('os')", "import importlib", "f = exec\nf(s)", "map(eval, rows)",
    "sys.modules['os']", "__builtins__.exec", "new Function(x)", "Function(x)()", "process.binding('spawn_sync')",
    "process.getBuiltinModule('child_process')", "process.dlopen(m, f)", "process.mainModule.require(x)", "process['bind' + 'ing']",
    "await import(name)", "require(name)", "require('child_' + 'process')", "const r = require;", "(0, eval)(x)",
    "import { run } from 'node:test';", "import * as t from 'node:test';\nt.run(o)", "import t from 'node:test';\nt.run(o)",
  ]);
});

// A heredoc may append to a file that holds the import already.
test("a call that runs a command counts where no import of it is in sight", () => {
  all(true, [
    'spawnSync("x", a)', "cp.spawn(x)", "execSync(x)", "execFileSync(a)", "subprocess.run(x)", "await asyncio.create_subprocess_exec(x)",
  ]);
  all(false, ["node --test tests/unit/spawn-guard.test.mjs", "the spawned agent (and its subprocess)", "const subprocess = 1;"]);
});

test("a comment or a string of a program of known language starts nothing", () => {
  all(false, [
    "# a fork (of the repo)\nnote = 'git stash'\nprint(note)", "# never eval(x) or import sh\nprint(1)", "print('import subprocess; os.system(x)')",
    'x = """\nimport sh\nos.fork()\n"""\nprint(x)', "s = r'\\' # os.system(x)'", "print(f'{a}')",
  ], python);
  all(false, [
    "// eval(x) is banned\nconsole.log(1)", "/* require(name) */\n1", "console.log('new Function(x)')", "const s = \"import { $ } from 'zx'\";",
    "const t = `never exec(it)`;",
  ], node);
});

// This project's own code, imported by path, is taken as starting nothing; the program may have written
// the file itself, so its strings count then.
test("a Node import of a file path starts nothing, and leaves the program's strings to be judged", () => {
  all(false, ["import x from './x.mjs';", "import y from '/tmp/y.mjs';", "export * from '../z.mjs';", "await import('./a.mjs');"]);
  all(true, ["import x from './x.mjs';\nfs.writeFileSync('t.mjs', 'eval(1)');"], node);
  all(false, ["import x from './x.mjs';\n// eval(1)\nconsole.log('a note');"], node);
});

test("what cannot be told from code is judged as code", () => {
  // A nested quote splits an f-string, so nothing is dropped; a `/` may start a regex that holds a quote.
  all(true, ['x = f"{"#"}"; import sh', "print(f'{os.system(x)}')", "import sh '"], python);
  all(true, ["const r = /'/g;\neval(x)", "`${eval(x)}`", "x = 'open\neval(x)"], node);
  // Strings are judged where another program on the line may run what this one writes.
  all(true, ["print('os.system(x)')"], (text) => startsProcesses(text, { language: "python" }));
  all(false, ["# os.system(x)\nprint(1)"], (text) => startsProcesses(text, { language: "python" }));
  // Of an unknown language nothing is a comment.
  all(true, ["# os.system(x)", "// eval(x)"]);
});

test("an import anywhere in a fragment of the command line counts", () => {
  all(true, ["s/x/import subprocess/", "see; import sh", "a\\nimport sh"], (text) => startsProcesses(text, { fragment: true }));
  all(false, ["=== check ===", "import json"], (text) => startsProcesses(text, { fragment: true }));
});

test("a shebang counts unless the program it names is Python or Node", () => {
  all(true, ["#!/bin/sh\nls", "#!/usr/bin/env bash\nls", "#!/bin/sh # node wrapper\nls", "#!/usr/bin/env perl\n1", "#!/usr/bin/ruby\n1", "#!/opt/node/bin/sh\nls"]);
  all(false, ["#!/usr/bin/env node\n1", "#!/usr/bin/env python3\n1", "#!/usr/bin/env -S node --no-warnings\n1", "#!/usr/local/bin/python3.12\n1"]);
});

const words = (text) => namedGits(text).map((git) => git.words);

test("namedGits reads an argument list, a command string and a chained command", () => {
  assert.deepEqual(words("run(['git', 'reset', '--hard'], check=True)"), [["reset", "--hard"]]);
  assert.deepEqual(words('spawnSync("git", ["-C", dir, "status"])'), [["-C"]]);
  assert.deepEqual(words('spawnSync("git", ["-C", "x", "status"])'), [["-C", "x", "status"]]);
  assert.deepEqual(words('os.system("cd x && git checkout -- .")'), [["checkout", "--", "."]]);
  assert.deepEqual(words('sh("git log -1 | head", cwd)'), [["log", "-1"]]);
  assert.deepEqual(words("run(['git','--namespace','x','reset','--hard'])"), [["--namespace", "x", "reset", "--hard"]]);
});

test("a redirection ends no command a program names", () => {
  assert.deepEqual(words("os.system('git branch 2>&1 -D x')"), [["branch", "2>&1", "-D", "x"]]);
  assert.deepEqual(words("os.system('git branch &>/dev/null -D x')"), [["branch", "&>/dev/null", "-D", "x"]]);
  assert.deepEqual(words("os.system('git tag 2>&1 -d v1')"), [["tag", "2>&1", "-d", "v1"]]);
  assert.deepEqual(words("os.system('git status & git log')"), [["status"], ["log"]]);
});

test("a git before a variable or prose names no command, and one inside a sentence is not a command", () => {
  assert.deepEqual(words('run(["git", *args])'), [[]]);
  assert.deepEqual(words("see block-destructive-git.mjs and .git/config"), []);
  assert.deepEqual(namedGits("# never run git reset here").map((git) => git.asCommand), [false]);
  assert.deepEqual(namedGits("'git reset'").map((git) => git.asCommand), [true]);
});

test("a git command too long to read to its end ends in a word nothing read-only takes", () => {
  const long = "x".repeat(2000);
  assert.deepEqual(words(`git status ${long}`).map((read) => read?.at(-1)), ["--output"]);
  assert.deepEqual(words(`["git", "branch", "--list", "${long}", "-D"]`), [["branch", "--list", "--output"]]);
  assert.deepEqual(words(`run(["git", "log", ref])\n${long}`), [["log"]]);
});

test("long runs of blanks, quotes and brackets are read in linear time", () => {
  const texts = [
    `import${" ".repeat(60000)}re`, `import ${"{ ".repeat(30000)}`, `from a import (${" ".repeat(60000)}`, `${"import x\n".repeat(20000)}`,
    `${"'".repeat(60000)}`, `${"require(".repeat(8000)}`,
  ];
  for (const text of texts) {
    for (const options of [{}, { language: "python", stringsAreData: true }, { language: "node", stringsAreData: true }, { fragment: true }]) {
      const started = Date.now();
      startsProcesses(text, options);
      assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms for ${text.slice(0, 20)}`);
    }
  }
});

test("namedGits reads a large text in linear time", () => {
  const text = "# see git status in the notes of this long line of prose\n".repeat(8000);
  const started = Date.now();
  assert.equal(namedGits(text).length, 8000);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
});
