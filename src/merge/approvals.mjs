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

export function approvalOf(record, step) {
  const approval = record.steps[step.id];
  if (!approval) return { state: "new", mode: null, previous: null };
  if (approval.hash !== step.hash) return { state: "changed", mode: null, previous: approval.text };
  if (approval.mode === "refuse") return { state: "refused", mode: null, previous: null };
  return { state: "approved", mode: approval.mode, previous: null };
}

export const outcomeOf = (record, pr, id) => record.merges[pr]?.[id] ?? null;
