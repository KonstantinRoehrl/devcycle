import { test } from "node:test";
import assert from "node:assert/strict";
import { symlinkSync, writeFileSync, realpathSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { isMain } from "../../scripts/is-main.mjs";
import "./helpers.mjs";

const IS_MAIN = new URL("../../scripts/is-main.mjs", import.meta.url).href;

// A CLI that prints "ran" when isMain says it is the entry, plus a symlink pointing at it.
function symlinkedCli() {
  const dir = realpathSync(makeTempDir("is-main"));
  const real = join(dir, "cli.mjs");
  writeFileSync(real, `import { isMain } from ${JSON.stringify(IS_MAIN)};\nif (isMain(import.meta.url, process.argv[1])) console.log("ran");\n`);
  const link = join(dir, "link.mjs");
  symlinkSync(real, link);
  return { real, link };
}

test("isMain: an entry reached through a symlink still counts as main (#147)", () => {
  const { real, link } = symlinkedCli();
  assert.equal(spawnSync(process.execPath, [link], { encoding: "utf8" }).stdout.trim(), "ran");
  assert.equal(spawnSync(process.execPath, [real], { encoding: "utf8" }).stdout.trim(), "ran");
});

test("isMain: no entry, an unresolvable entry, or another file is not main", () => {
  const here = pathToFileURL(realpathSync(fileURLToPath(new URL(import.meta.url)))).href;
  assert.equal(isMain(here, undefined), false);
  assert.equal(isMain(here, "/nonexistent/entry.mjs"), false);
  assert.equal(isMain(here, fileURLToPath(new URL("../../scripts/is-main.mjs", import.meta.url))), false);
});

// That flag keeps import.meta.url on the symlink path, so resolving only the entry side never matches.
test("isMain: a symlinked entry still counts as main under --preserve-symlinks-main", () => {
  const { link } = symlinkedCli();
  const r = spawnSync(process.execPath, ["--preserve-symlinks-main", link], { encoding: "utf8" });
  assert.equal(r.stdout.trim(), "ran", r.stderr);
});

const REPO = fileURLToPath(new URL("../..", import.meta.url));

// One line holding `import.meta.url`, a comparison and an entry path nothing resolved: the shape that
// skips main() behind a symlink. `isMain(import.meta.url, process.argv[1])` compares nothing itself.
const comparesDirectly = (line) =>
  /import\.meta\.url/.test(line) && /[!=]==?/.test(line) && /process\.argv\[1\]/.test(line) && !/realpathSync\(process\.argv\[1\]\)/.test(line);

test("no script or hook compares import.meta.url with process.argv[1] directly (#727)", () => {
  const offenders = ["scripts", "src", "hooks"].flatMap((dir) =>
    readdirSync(join(REPO, dir), { recursive: true })
      .filter((name) => name.endsWith(".mjs"))
      .flatMap((name) => readFileSync(join(REPO, dir, name), "utf8").split("\n")
        .flatMap((line, i) => (comparesDirectly(line) ? [`${dir}/${name}:${i + 1}`] : []))));
  assert.deepEqual(offenders, [], "use isMain(import.meta.url, process.argv[1]) from scripts/is-main.mjs");
});

test("a script run through a symlinked scripts directory still does its work (#727)", () => {
  const link = join(makeTempDir("is-main-dir-"), "scripts");
  symlinkSync(join(REPO, "scripts"), link, "junction");
  const r = spawnSync(process.execPath, [join(link, "stamp.mjs"), "now"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^\d{4}-\d{2}-\d{2}T/);
});

test("importing evidence-completeness-check.mjs does not run its CLI (#727)", () => {
  const url = new URL("../../scripts/evidence-completeness-check.mjs", import.meta.url).href;
  const body = `const { CONTRACT_VERSION } = await import(${JSON.stringify(url)}); console.log(typeof CONTRACT_VERSION);`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", body], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "number");
});
