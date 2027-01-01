// Which server and repository `origin` is, and the `gh` that asks about it. gh is told the host in every
// call, so that neither GH_HOST nor a sign-in elsewhere answers for a same-named repository.
import { spawnSync } from "node:child_process";
import platform from "../../workflows/lib/platform.js";
import { hostedRepoOf } from "../core/git-identity.mjs";
import { gitIn } from "../core/git.mjs";

// No time limit: a slow answer is still an answer, and the session's own tool call bounds the run.
export function gh(checkout, args) {
  const spec = platform.spawnSpec("gh", args, { env: process.env });
  const r = spawnSync(spec.file, spec.args, { cwd: checkout, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...spec.options, windowsHide: true });
  if (!r.error && r.status === 0) return { ok: true, text: r.stdout };
  const last = (r.stderr ?? "").trim().split(/\r?\n/).pop();
  return { ok: false, reason: r.error ? `gh could not start: ${r.error.message}` : last || `gh exited ${r.status}` };
}

// A working gh sign-in is what shows a host other than github.com to be a GitHub Enterprise server. Asking
// reaches the server, so each host is asked once in a run.
const signIns = new Map();
function signedInTo(checkout, host) {
  if (!signIns.has(host)) signIns.set(host, gh(checkout, ["auth", "status", "--hostname", host]).ok);
  return signIns.get(host);
}

// `get-url` applies url.*.insteadOf, which a shorthand needs to name its host. A rewrite can also lead to a
// mirror or a cache, and then the address as configured still names the repository.
export function originOf(checkout) {
  const read = (args) => {
    const url = gitIn(checkout, args);
    return url.status === 0 ? hostedRepoOf(url.stdout, (host) => signedInTo(checkout, host)) : null;
  };
  const used = read(["remote", "get-url", "origin"]);
  if (used?.github) return used;
  const configured = read(["config", "--get", "remote.origin.url"]);
  return configured?.github ? configured : (used ?? configured);
}

// What approvals are stored and hashed under. github.com's is `owner/name` alone, as records written before
// other hosts were read have it.
const recordName = ({ host, name }) => (host === "github.com" ? name : `${host}/${name}`);

export function repoNameOf(checkout) {
  const origin = originOf(checkout);
  return origin?.github ? recordName(origin) : null;
}

// The parts of a record name, and `full`, the form `--repo` takes.
export function addressOf(record) {
  const parts = record.split("/");
  const host = parts.length === 3 ? parts.shift() : "github.com";
  const name = parts.join("/");
  return { host, name, full: `${host}/${name}` };
}

export function whyNotGitHub(origin) {
  if (!origin) return "there is no origin remote with a host/owner/repository address";
  const { host } = origin;
  return `origin is on ${host}, which is not github.com, and gh has no working sign-in there. For a GitHub Enterprise server, run gh auth login --hostname ${host}`;
}
