// What the user approved or refused, and what ran for which merge: one record per main checkout, kept on
// this machine and outside every repository, so that nothing a repository holds can approve itself.
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { atomicWrite } from "../../scripts/atomic-write.mjs";
import { withFileLock } from "../../scripts/file-lock.mjs";
import { mainCheckout } from "../core/git-identity.mjs";
import { readJsonOrNull } from "../core/json-file.mjs";
import { isPlainObject } from "../core/pure/plain-object.mjs";
import { repoSlug } from "../core/run-store.mjs";
import { shownText } from "./declared-steps.mjs";
import { originOf, repoNameOf, whyNotGitHub } from "./github.mjs";

const storeDir = () => process.env.DEVCYCLE_AFTER_MERGE_DIR ?? join(homedir(), ".claude", "devcycle", "after-merge");
export const recordFile = (checkout) => join(storeDir(), `${repoSlug(mainCheckout(checkout))}.json`);

export function readRecord(checkout) {
  const repo = repoNameOf(checkout);
  if (!repo) throw new Error(`the after-merge steps need a repository on GitHub: ${whyNotGitHub(originOf(checkout))}`);
  const file = recordFile(checkout);
  const empty = { repo, steps: {}, merges: {} };
  if (!existsSync(file)) return empty;
  const record = readJsonOrNull(file);
  if (!isPlainObject(record) || typeof record.repo !== "string" || !isPlainObject(record.steps) || !isPlainObject(record.merges))
    throw new Error(`${file} is not a readable after-merge record; remove it to approve the steps again`);
  // A record of another repository at the same path approves nothing here.
  return record.repo === repo ? record : empty;
}

// `change` edits the record in place; returning false leaves the file as it is.
export function changeRecord(checkout, change) {
  const file = recordFile(checkout);
  mkdirSync(storeDir(), { recursive: true });
  return withFileLock(file, () => {
    const record = readRecord(checkout);
    if (change(record) !== false) atomicWrite(file, `${JSON.stringify(record, null, 2)}\n`);
    return record;
  });
}

// One answer for each text a step was shown with, oldest first: two bases may hold different texts under one
// id. The latest is the step's entry itself and holds the others.
function answersOf(record, id) {
  if (!record.steps[id]) return [];
  const { earlier = [], ...latest } = record.steps[id];
  return [...earlier, latest];
}

export function keepAnswer(record, step, mode) {
  const earlier = answersOf(record, step.id).filter(({ hash }) => hash !== step.hash);
  record.steps[step.id] = { hash: step.hash, mode, text: shownText(step), earlier };
}

export function approvalOf(record, step) {
  const answers = answersOf(record, step.id);
  const approval = answers.find(({ hash }) => hash === step.hash);
  if (!approval) {
    const compared = answers.findLast(({ mode }) => mode !== "refuse") ?? answers.at(-1);
    return compared ? { state: "changed", mode: null, previous: compared.text } : { state: "new", mode: null, previous: null };
  }
  if (approval.mode === "refuse") return { state: "refused", mode: null, previous: null };
  return { state: "approved", mode: approval.mode, previous: null };
}

export const outcomeOf = (record, pr, id) => record.merges[pr]?.[id] ?? null;
