#!/usr/bin/env node
// The merge command line: what a pull request still needs, what the user is asked about it, and, once
// confirmed, the line that merges it. It prints that line and never runs it: the session runs it, where a
// permission rule on `gh pr merge` can see it.
import { parseFlags } from "../../scripts/cli-flags.mjs";
import { isMain } from "../../scripts/is-main.mjs";
import { gitIn } from "../core/git.mjs";
import { readJson } from "../core/json-file.mjs";
import { answered, checkoutOf, fetchMissing, fetchOrigin, need, numbered, printAnswer, Refusal } from "./command-line.mjs";
import { mergeLine, oddSubjects, offeredMethod, offeredSubject, stackedOn, startsOfMerge, unfinishedStage, unpushed, validSubject } from "./merge-offer.mjs";
import { findAnyPull, repoOf } from "./pull-request.mjs";
import { allowedMethods, judge, readFacts } from "./readiness.mjs";

const METHODS = ["squash", "merge", "rebase"];
const FLAGS = { "--pr": "value", "--branch": "value", "--confirm": "value" };

// What the user said yes to, or null on a call that only looks. It comes in a file, so that no branch name or
// subject, which others write, is quoted by hand on a shell line.
function confirmation(flags) {
  if (flags["--confirm"] === undefined) return null;
  need(flags, "--pr");
  let said;
  try {
    said = readJson(flags["--confirm"]);
  } catch (error) {
    throw new Refusal(`--confirm: ${error.message}`);
  }
  const text = (key) => {
    if (typeof said?.[key] !== "string" || !said[key]) throw new Refusal(`--confirm needs "${key}" as a text`);
    return said[key];
  };
  const head = text("head");
  const base = text("base");
  const method = text("method");
  if (!METHODS.includes(method)) throw new Refusal(`the method must be one of ${METHODS.join(", ")}`);
  const subject = method === "rebase" ? null : text("subject");
  if (subject !== null && !validSubject(subject))
    throw new Refusal("the subject must be one line in the Conventional Commit form, such as `fix: what changed`");
  return { head, base, method, subject };
}

function fetchForOffer(checkout, { number, base, headOid }) {
  const fetched = fetchOrigin(checkout, [`+refs/heads/${base}:refs/remotes/origin/${base}`]);
  if (fetched.status !== 0) throw new Refusal(`git fetch failed: ${fetched.stderr.trim().split(/\r?\n/).pop()}`);
  fetchMissing(checkout, headOid, `refs/pull/${number}/head`);
  if (gitIn(checkout, ["cat-file", "-e", `${headOid}^{commit}`]).status !== 0)
    throw new Refusal(`git could not fetch the latest commit of pull request #${number}`);
}

function check(checkout, argv) {
  const { flags } = parseFlags(argv, FLAGS, { requireValues: "nonEmpty" });
  if (flags["--pr"] !== undefined && flags["--branch"] !== undefined) throw new Refusal("give --pr or --branch, not both");
  const confirmed = confirmation(flags);
  const number = flags["--pr"] === undefined ? null : numbered(flags, "--pr");
  const found = findAnyPull({ checkout, number, branch: flags["--branch"] });
  if (found.reason) throw new Refusal(found.reason, found.candidates ? { candidates: found.candidates } : {});
  if (found.state !== "OPEN") return { state: found.state.toLowerCase(), number: found.number };

  const { facts, reason } = readFacts({ checkout, number: found.number });
  if (reason) throw new Refusal(reason);
  const { title, url, base, head, headOid, commitCount, changedFiles } = facts;
  const missing = judge(facts);
  const pull = { number: facts.number, title, url, base, head, headOid, commitCount, changedFiles };
  const answer = { state: "open", number: facts.number, pull, ready: missing.length === 0, missing };
  if (missing.length) return answer;

  const methods = allowedMethods(facts);
  if (confirmed) {
    const changed = [
      confirmed.head !== headOid && `The latest commit is now ${headOid.slice(0, 8)}, not the one you were asked about.`,
      confirmed.base !== base && `The base branch is now ${base}, not ${confirmed.base}.`,
      !methods.includes(confirmed.method) && `The method ${confirmed.method} is no longer allowed.`,
    ].filter(Boolean);
    if (changed.length) return { ...answer, changed };
    const { method, subject } = confirmed;
    return { ...answer, command: mergeLine({ repo: repoOf(checkout).full, number: facts.number, method, headOid, subject }) };
  }
  fetchForOffer(checkout, facts);
  return {
    ...answer,
    passed: facts.checks.filter((each) => !each.superseded && each.result === "passed").length,
    approvedBy: facts.approvedBy,
    methods,
    method: offeredMethod(checkout, facts, methods),
    subject: offeredSubject(title, facts.number),
    oddSubjects: oddSubjects(checkout, facts),
    starts: startsOfMerge(checkout, facts),
    unpushed: unpushed(checkout, facts),
    stackedOn: stackedOn(checkout, facts),
    unfinished: unfinishedStage(checkout, facts),
  };
}

export function main(argv, cwd = process.cwd()) {
  return answered(() => check(checkoutOf(cwd), argv));
}

if (isMain(import.meta.url, process.argv[1])) printAnswer(main(process.argv.slice(2)));
