// Runs a release script against a throwaway git repo and a stub `gh` placed first on PATH.
// `log` is the commit subjects, newest first; `associated` maps a subject to the pull requests
// GitHub associates with that commit; `bodies` maps a PR number to its body, or to `{ title?, body, base? }`.
import { spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { gitInit } from "./helpers.mjs";

const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const NOT_FOUND = `  *) echo "gh: Not Found (HTTP 404)" >&2; exit 1;;`;

export function runReleaseScript({ script, args, log, associated = {}, bodies = {} }) {
  const dir = makeTempDir("release-fixture-");
  const git = (...gitArgs) => spawnSync("git", gitArgs, { cwd: dir, encoding: "utf8" });
  gitInit(dir);
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  for (const subject of [...log].reverse()) git("commit", "-q", "--allow-empty", "-m", subject);

  const shaOf = new Map(
    git("log", "--format=%H %s")
      .stdout.split("\n")
      .filter(Boolean)
      .map((line) => [line.slice(41), line.slice(0, 40)]),
  );
  const commitArms = Object.entries(associated).map(([subject, pulls]) => {
    const json = JSON.stringify(pulls.map(({ number, base }) => ({ number, base: { ref: base } })));
    return `  *commits/${shaOf.get(subject)}/pulls) printf '%s' ${quote(json)};;`;
  });
  const pullArms = Object.entries(bodies).map(([number, entry]) => {
    const { title = `PR ${number}`, body, base = "dev" } = typeof entry === "string" ? { body: entry } : entry;
    return `  *pulls/${number}) printf '%s' ${quote(JSON.stringify({ title, body, base: { ref: base } }))};;`;
  });
  const arms = [...commitArms, ...pullArms, `  *commits/*/pulls) printf '[]';;`, NOT_FOUND];

  const stub = join(dir, "gh");
  writeFileSync(stub, `#!/bin/sh\ncase "$2" in\n${arms.join("\n")}\nesac\n`);
  chmodSync(stub, 0o755);

  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  return spawnSync("node", [script, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...env, PATH: `${dir}${delimiter}${process.env.PATH}` },
  });
}
