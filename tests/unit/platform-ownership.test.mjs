import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const LAYER = "workflows/lib/platform.js";
const TOOL_CALL = /([A-Za-z_$][\w$.]*)\(\s*["'`](claude|gh|codex|sh|ps|kill|\/bin\/sh)["'`]\s*[,)]/g;
const PLATFORM_READ = /\bprocess\.platform\b|\bos\.platform\(\)|import\s*\{[^}]*\bplatform\b[^}]*\}\s*from\s*["'](?:node:)?os["']/g;
// A call that hands a tool name to one of these wrappers is allowed: each resolves its command
// through the layer's spawnSpec in `home` (its default launcher, where a test can inject another).
const WRAPPERS = {
  "workflows/lib/agent-cli.js": { callees: ["run"], home: "workflows/lib/agent-cli.js" },
  "workflows/review-panel.js": { callees: ["run"], home: "workflows/lib/agent-cli.js" },
  "scripts/pr-review-post.mjs": { callees: ["exec"], home: "scripts/pr-review-intake.mjs" },
  "scripts/pr-review-intake.mjs": { callees: ["exec"], home: "scripts/pr-review-intake.mjs" },
  "scripts/issue-triage-git.mjs": { callees: ["call"], home: "scripts/issue-triage-git.mjs" },
};

// Comments may name a platform check or a tool; only code counts.
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const lineOf = (text, index) => text.slice(0, index).split("\n").length;

function offenders(file, text) {
  const body = code(text);
  const allowed = ["spawnSpec", "promptArgs", ...(WRAPPERS[file]?.callees ?? [])]; // both are layer functions that resolve a command and never launch it
  const found = [];
  for (const m of body.matchAll(PLATFORM_READ)) found.push([lineOf(body, m.index), m[0].includes("import") ? "platform from node:os" : m[0]]);
  for (const m of body.matchAll(TOOL_CALL)) {
    const callee = m[1].split(".").at(-1);
    if (!allowed.includes(callee)) found.push([lineOf(body, m.index), `${callee}("${m[2]}")`]);
  }
  return found.sort((a, b) => a[0] - b[0]).map(([line, what]) => `${file}:${line}: ${what}`);
}

const productFiles = () => ["scripts", "hooks", "workflows"].flatMap((dir) =>
  readdirSync(join(ROOT, dir), { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && /\.[cm]?js$/.test(e.name))
    .map((e) => relative(ROOT, join(e.parentPath ?? e.path, e.name)).replaceAll("\\", "/")));

test("the scanner finds a platform check, a direct tool launch and a tool handed to an unlisted wrapper, and skips comments", () => {
  const text = [
    'if (process.platform === "win32") x();',
    'const r = spawnSync("ps", ["-l"]);',
    'call("gh", ["api"]);',
    "// process.platform and spawnSync(\"sh\") in a comment are not code",
    'import { platform, tmpdir } from "node:os";',
    'const ok = spawnSync(process.execPath, ["x"]); /* run("claude") */',
    'cp.execFileSync("/bin/sh", ["-c", "true"]);',
  ].join("\n");
  assert.deepEqual(offenders("scripts/x.mjs", text), [
    "scripts/x.mjs:1: process.platform",
    'scripts/x.mjs:2: spawnSync("ps")',
    'scripts/x.mjs:3: call("gh")',
    "scripts/x.mjs:5: platform from node:os",
    'scripts/x.mjs:7: execFileSync("/bin/sh")',
  ]);
});

test("a tool name handed to the layer's promptArgs is allowed, like one handed to spawnSpec", () => {
  const text = [
    'const { args, input } = promptArgs("claude", argv, prompt, { env });',
    'const spec = platform.spawnSpec("gh", ["api"]);',
  ].join("\n");
  assert.deepEqual(offenders("workflows/lib/x.js", text), []);
});

test("a listed wrapper may take a tool name in its own file, and nowhere else", () => {
  assert.deepEqual(offenders("scripts/pr-review-post.mjs", 'exec("gh", ["pr", "view"]);'), []);
  assert.deepEqual(offenders("scripts/other.mjs", 'exec("gh", ["pr", "view"]);'), ['scripts/other.mjs:1: exec("gh")']);
  assert.deepEqual(offenders("scripts/other.mjs", 'const spec = platform.spawnSpec("gh", ["pr", "view"]);'), []);
});

// On Windows a bare "gh" misses an npm .cmd shim and a fake first on PATH and finds a real gh.exe
// later on it (#419 RC4), and a bare "sh" or "ps" may be missing or another program; the layer
// resolves each one, and only it reads the platform.
test("every OS difference and every bare-name tool launch in product code lives in the layer", () => {
  const found = productFiles().filter((file) => file !== LAYER).flatMap((file) => offenders(file, readFileSync(join(ROOT, file), "utf8")));
  assert.deepEqual(found, []);
});

test("each listed wrapper resolves its command through the layer's spawnSpec", () => {
  for (const home of new Set(Object.values(WRAPPERS).map((w) => w.home)))
    assert.match(code(readFileSync(join(ROOT, home), "utf8")), /\bspawnSpec\(/, `${home} must build its launch with spawnSpec`);
});
