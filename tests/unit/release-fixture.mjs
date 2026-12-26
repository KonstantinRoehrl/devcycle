// Runs a release script against a throwaway git repo and a fake `gh` placed first on PATH.
// `log` is the commit subjects, newest first; `associated` maps a subject to the pull requests
// GitHub associates with that commit, each merged unless it says `merged: false`; `bodies` maps a PR number to its body, or to `{ title?, body, base? }`.
import { spawnSync } from "node:child_process";
import { delimiter } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { gitInit, makeFakeBin } from "./helpers.mjs";

const MERGED_AT = "2026-01-01T00:00:00Z";
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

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
  // Each arm answers the call whose second argument (the `gh api` path) matches, first match wins.
  const commitArms = Object.entries(associated).map(([subject, pulls]) => ({
    pattern: `commits/${escapeRegex(shaOf.get(subject))}/pulls$`,
    stdout: JSON.stringify(
      pulls.map(({ number, base, merged = true }) => ({ number, base: { ref: base }, merged_at: merged ? MERGED_AT : null })),
    ),
  }));
  const pullArms = Object.entries(bodies).map(([number, entry]) => {
    const { title = `PR ${number}`, body, base = "dev" } = typeof entry === "string" ? { body: entry } : entry;
    return { pattern: `pulls/${number}$`, stdout: JSON.stringify({ title, body, base: { ref: base } }) };
  });
  const arms = [...commitArms, ...pullArms, { pattern: "commits/.*/pulls$", stdout: "[]" }];

  const ghBin = makeFakeBin("gh", `
const arms = ${JSON.stringify(arms)};
const arm = arms.find(({ pattern }) => new RegExp(pattern).test(process.argv[3] ?? ""));
if (!arm) { process.stderr.write("gh: Not Found (HTTP 404)\\n"); process.exit(1); }
process.stdout.write(arm.stdout);
`);

  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  return spawnSync("node", [script, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...env, PATH: `${ghBin}${delimiter}${process.env.PATH}` },
  });
}
