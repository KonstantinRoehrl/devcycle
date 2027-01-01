// hooks/lib/program-text.mjs: whether a program starts processes, and which git commands it names (#677).
import test from "node:test";
import assert from "node:assert/strict";
import { namedGits, startsProcesses } from "../../hooks/lib/program-text.mjs";
import { cpuMs } from "./helpers.mjs";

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

test("the everyday standard modules start nothing", () => {
  const python = ["argparse", "ast", "base64", "bisect", "contextlib", "copy", "dataclasses", "decimal", "enum", "fnmatch", "gzip", "heapq",
    "html", "io", "logging", "operator", "pprint", "random", "shlex", "shutil", "statistics", "struct", "tempfile", "traceback", "typing",
    "unicodedata", "urllib", "uuid", "warnings", "yaml", "zipfile", "zlib"];
  all(false, [...python.map((name) => `import ${name}`), "import urllib.parse", "import logging.handlers", "from yaml import safe_load",
    "import yaml\nyaml.safe_load(f)"]);
  const nodeModules = ["buffer", "events", "perf_hooks", "process", "querystring", "readline", "readline/promises", "stream",
    "stream/promises", "string_decoder", "timers", "timers/promises", "zlib"];
  all(false, [...nodeModules.map((name) => `import x from 'node:${name}';`), "const { argv, exit } = require('process');"]);
});

test("what an allowed module offers to start or build code still counts", () => {
  all(true, [
    "import logging.config", "from logging import config", "from logging.config import dictConfig",
    "from yaml import unsafe_load", "from yaml import Loader", "from yaml import *", "yaml.unsafe_load(f)", "y.load(f, Loader=y.UnsafeLoader)",
    "yaml.load(f, Loader=yaml.Loader)",
    "import { execve } from 'node:process';\nexecve(a, b)", "const { binding } = require('process');", "require('process').getBuiltinModule(x)",
    "import p from 'node:process';\np.execve(a, b)", "process.execve(a, b)",
  ]);
});

test("a `\\t` or `\\n` written in a fragment hides no call", () => {
  all(true, ["for f in x:\\n\\tos.system(f)", "\\tos.system(x)", "a\\n\\timport sh"], (text) => startsProcesses(text, { fragment: true }));
});

// A body of no known language may be a note: only words that read as an import statement count there.
test("a line of prose that starts with `import`, or names a process in brackets, starts nothing", () => {
  all(false, [
    "import of the module failed", "import checks are listed below", "see below\nimport and export rules", "import (see above)",
    "the build process [see #12] is slow", "process [see the log]",
  ]);
  all(true, ["import sh", "import os, sh", "  import pexpect as p", "from sh import (", "process['bind' + 'ing']", "process[name]", "process ['binding']"]);
});

// A report is read whole before a word in it counts: what no program says is prose (branch review round 3).
test("what no program can say is prose in a body of no known language", () => {
  const prose = [
    "import cycles, dead exports and `git reset --hard`.", "import cycles, dead exports and …", "import order, then cycles.",
    "Hygiene sweep: import cycles", "- sweep (round 2): import cycles", "the builders (eval, exec) are banned", "code builders (eval, exec), then more",
    "uses `x` (eval, exec)", "see process [1] here", "the build process [low] and the rest", "the review process [spec-reviewer] said so",
    "and process [a] too", `import the ${"next thing ".repeat(300)}`,
  ];
  all(false, prose);
  // A program of a known language is read strictly.
  all(true, ["import cycles, dead exports and more", "x: import cycles", "a process [low] b"], python);
});

test("a form a program can say keeps the strict reading in a body of no known language", () => {
  all(true, [
    "import cycles", "import cycles, exports", "x = 1; import sh", "if x: import sh", "else: import sh", "try: import sh", "class A(B): import sh",
    "with open(f) as g: import sh", "    b): import sh", `${"x".repeat(300)}: import sh`, "map(eval, rows)", "f = (eval, exec)",
    "for f in (eval, exec): f(s)", "(0, eval)(x)", "return (exec)", "run x (eval)(s)", "process['binding']", "x = process[name]",
    "return process [name]", "const p = process [name];",
    // A list longer than is read, every name of it listed so far.
    `import ${"re, ".repeat(600)}sh`,
  ]);
});

test("a fragment's import list is prose only where no statement takes its words", () => {
  const fragment = (text) => startsProcesses(text, { fragment: true });
  all(false, ["import check: $?", "import check done"], fragment);
  all(true, ["import $MOD", "import %s", "import sh", "import sh as s, os", "see; import sh $FLAGS", "import check, sh", "import sh.x, y"], fragment);
});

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
    `${"'".repeat(60000)}`, `${"require(".repeat(8000)}`, ": import re, re ".repeat(20000),
  ];
  for (const text of texts) {
    for (const options of [{}, { language: "python", stringsAreData: true }, { language: "node", stringsAreData: true }, { fragment: true }]) {
      const used = cpuMs(() => startsProcesses(text, options));
      // 3,000 ms is the limit the git guard's own timing tests use; quadratic reading of the long
      // blank or quote runs takes longer than that.
      assert.ok(used < 3000, `used ${used} ms of CPU for ${text.slice(0, 20)}`);
    }
  }
});

test("namedGits says whether more words of a git may follow the ones it read", () => {
  const whole = (text) => namedGits(text).map((git) => git.whole);
  assert.deepEqual([
    "git log -1", "git log; ls", "(git log)", "`git log`", "'git log'", "git log --grep=\"a b\" | cat", "run([\"git\", \"log\"])", "run(\"git\", [\"log\"])",
    "git log ${BASE}..HEAD", "git log $'a' \"b\\.c\"", "git diff -- ${=F} ${#F}",
    "git log @{u}..HEAD", "git rev-parse HEAD^{tree} 2>&1", "git log --grep=\"x$\" -- *.md # $why", "x=`cd a && git log -1`", "echo \"`git log`\"", "execSync('git log')", "files=($(git ls-files))", "x='a'; git log -1",
    // Behind a value or an array that closed, and in a substitution inside one, a command ends where it does anywhere.
    "x=\"a #b\"; git log -1", "x=\"$(cd d && git log -1)\"", "x=\"`git log -1`\"", "f=(a \")\"); git log -1", "x=${y:-\"}\"}; git log -1", "echo \"d=$d\"; git log -1", "echo 'a\nb'; git log -1", "cat <<E\nit's\nE\ngit log -1", "sh <<E\ngit log -1\nE", "echo \"$(cat <<E\nE\n)\"\ncat <<F\nx\nF\ngit log -1", "grep 'a\\' f\ngit log -1", "cat <<A <<B\nx\nA\nit's\nB\ngit log -1", "cat <<-E\n\tit's\n\tE\ngit log -1", "# it's\ngit log -1", "git log --grep=\"'x'\" -1", "x; `grep -n 'a=\"b\"\\|c' f` `git log`",
  ].flatMap(whole), Array(35).fill(true));
  assert.deepEqual([
    "git log `x`", "git log $(x)", "git log --grep=\"a;b\" -1", "git log --grep=\"a\nb\" -1", "git log a';'b -1", "git log a\\;b -1", "git log \\\n-1", "git log --grep=\"a)b\" -1", "git log [a]b -1", "\"git\" \"log\" -1", "run([\"git\", \"log\", x])",
    // Whatever cuts the words, something opened among them may still take more.
    "git log $(a; b)", "git log $(\nb\n)", "git log <(a && b)", "git log @(a|b)", "git log ${X:-;} -1", "git log ${X:-\n} -1", "git log $[\n1\n] -1",
    // An escaped quote pairs with none.
    "git log $'a\\';' -1", "git log \"a\\\";b\" -1", "git log a\\'';' -1",
    // Quoted as another command's argument it may be printed or kept and run with what follows.
    "$(echo 'git log') -1", "`echo \"git log\"` -1", "echo 'git log'; ls $(pwd)", "sh -c 'git log' && ls",
    // A `${…}` with an operator writes words of its own.
    "git log ${X:---output=f}", "git log ${X//a/b}",
    // A `]` never ends a command, and braces other than a name's and a revision's are not read.
    "git log ] -1", "git log x] -1", "git log {a,b} -1",
    // One level of quoting up, an escaped quote or a quote of the other kind pairs differently.
    "git log \"b\\\"c\"", "git log \"'\" -1",
    // The quote or backtick in front closes there, or more follows the quote that cut the reading.
    "''git log '' -1", "''git log -e ';' -1", "'a; 'git log -e ';' -1", "x=' git log -e ;'", "set -- '\ngit log\n'", "x='\n''git log\n'", "set -- \"\\\ngit log\n\"", "x=$(cat <<X\ngit log\nX\n); $x", "cat <<A <<B\nx\nA\n'\nB\nset -- '\ngit log\n'", "cat <<E\n\tE\n'\nE\nset -- '\ngit log\n'","x=`cat <<X\ngit log\nX\n`; $x","run(\"git log \" + flags)", "`true `git log `x`", "echo don't 'git log'", "sh -c 'git log' -1", "eval 'git log'$x",
    // A list read to its end has commas between its items.
    "\"git\" \"log\" ]",
    // In a `${…}` or an array a separator or a line break ends no command.
    "${X=git log ;} -1", "c=(git log\n-1)", "${X-\"}\" git log\n}",
    // A quoted value is split at its line breaks when it is run, and may be followed there by more words.
    "x='git log'", "x=$e'\ngit log\n'", "c=(a \")\" git log\n-1)",
    // An escape in `$'…'` may spell an option.
    "git log $'\\x2d-output=f'",
    // Inside a quoted string a separator or a line break ends a command only where the string is run as a script.
    "x='a; git log;'", "x='true;git log\n'", "x=\"a;'git log;'\"", "x=y\\;'git log'", "x=`:`'git log'", "x=\\ #';git log;'",
    // A comment inside backticks ends with them, so the one behind the words opens a substitution.
    "x=`true # c`; git log `x`",
    // A delimiter is the whole word, quotes off, or the body's lone quote or backtick pairs with one behind it.
    "cat <<'E'F\n'\nEF\nx='a; git log;'", "cat <<E\"F\"\n`\nEF\ngit log `x`",
    // A backtick that does not pair on its own line leaves nothing behind it certain.
    "x=`\ny`; z=`git log `x`",
  ].flatMap(whole), Array(66).fill(false));
  // The closing quote is the last character read, and the string goes on behind it.
  assert.deepEqual(whole(`run("git log ${"x".repeat(494)}" + flags)`), [false]);
});

test("namedGits reads a git written as a variable's default", () => {
  assert.deepEqual(words("${GIT:-git} reset; ${GIT-git} log; ${a[0]:-git} log; ${1:-git} log"), [["}", "reset"], ["}", "log"], ["}", "log"], ["}", "log"]]);
  assert.deepEqual(words("a-git reset; x-git; ${a}-git reset; --git reset"), []);
});

test("namedGits reads a large text in linear time", () => {
  // 32,000 lines, so a quadratic read misses the 3,000 ms bound; at 8,000 it can stay under it.
  const text = "# see git status in the notes of this long line of prose\n".repeat(32000);
  let found;
  const used = cpuMs(() => { found = namedGits(text).length; });
  assert.equal(found, 32000);
  assert.ok(used < 3000, `used ${used} ms of CPU`);
  // Read to a `(`, where no command ends, so a pattern that splits a name more than one way tries every split.
  const names = cpuMs(() => namedGits(`git log ${"$abcdefgh ".repeat(10)}(`));
  assert.ok(names < 3000, `used ${names} ms of CPU`);
});
