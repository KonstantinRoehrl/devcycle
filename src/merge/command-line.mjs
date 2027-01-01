// What the command lines of src/merge/ share: how a call is refused, how it reaches the checkout and its
// origin, and how it answers.
import { resolve } from "node:path";
import { gitIn } from "../core/git.mjs";

export class Refusal extends Error {
  constructor(reason, more = {}) {
    super(reason);
    this.more = more;
  }
}

// Git prints forward slashes on Windows too; the paths handed out are the platform's.
export function checkoutOf(cwd) {
  const top = gitIn(cwd, ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0) throw new Refusal("this folder is not in a git checkout");
  return resolve(top.stdout.trim());
}

export function need(flags, name) {
  if (flags[name] === undefined) throw new Refusal(`${name} is required`);
  return flags[name];
}

export function numbered(flags, name) {
  const value = need(flags, name);
  if (!/^[1-9]\d*$/.test(value)) throw new Refusal(`${name} must be a number, not ${value}`);
  return Number(value);
}

// A missing login fails a fetch instead of waiting for someone to type one.
export const fetchOrigin = (checkout, refspecs) =>
  gitIn(checkout, ["fetch", "--quiet", "origin", ...refspecs], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

// For a commit no fetched branch holds: a deleted branch's head stays under refs/pull, and a merge commit is
// handed out by its id. Where this fails, the state that needs the commit says so.
export function fetchMissing(checkout, oid, ref) {
  if (gitIn(checkout, ["cat-file", "-e", `${oid}^{commit}`]).status !== 0) fetchOrigin(checkout, [ref]);
}

// A thrown error is an answer too, so that every call prints JSON.
export function answered(run) {
  try {
    return { code: 0, out: { ok: true, ...run() } };
  } catch (error) {
    return { code: 1, out: { ok: false, reason: error.message, ...error.more } };
  }
}

export function printAnswer({ code, out }) {
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  process.exitCode = code;
}
