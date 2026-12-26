// result-store.js — the per-lens result files the branch-review engine keeps under
// .devcycle/review/<round>/, so a stopped round loses nothing that finished.
//
// `<dir>/<lens>.json` maps a job key to `{ findings, strengths }`, and `_lenses.json` holds the
// round's lens set. A lens entry is keyed by a hash of what it reviewed, so a moved branch, a changed
// charter or an edited spec re-runs rather than replays.
//
// `_findings.json` is `{ reviewed, findings, groups }`: every finding under its `<lens>#<n>`
// reference, with the groups that may be one defect. `_refutation.json` is `{ reviewed, findings }`:
// the merged findings with their verdicts. `reviewed` is the `{ base, branch }` commits, or null
// without a saved lens set.
//
// CommonJS like the rest of workflows/lib; scripts/lens-results.mjs default-imports it.

"use strict";

const { createHash } = require("node:crypto");
const { readFileSync, mkdirSync } = require("node:fs");
const { join } = require("node:path");

const RESULT_DIR_SHAPE = /(^|\/)\.devcycle\/review\/[^/]+$/;
const LENS_SET_FILE = "_lenses.json";
// A round's findings under their references, what a verdict names.
const FINDINGS_FILE = "_findings.json";
const REFUTATION_FILE = "_refutation.json";

const contentKey = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

// A caller-supplied lens key becomes one path component: encoding removes every "/", and the
// ".json" suffix means no key can resolve to "." or "..".
const lensResultFile = (lensKey) => `${encodeURIComponent(lensKey)}.json`;

function readJsonObject(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// The review must survive a write that fails: a lost result file costs one re-run on resume, and
// failing the review for it would cost the whole round.
function createResultStore(dir, { atomicWrite, log }) {
  const write = (name, value) => {
    try {
      mkdirSync(dir, { recursive: true });
      atomicWrite(join(dir, name), JSON.stringify(value, null, 2) + "\n");
      return true;
    } catch (e) {
      log(`result file ${name} not written: ${e.message}`);
      return false;
    }
  };
  const files = new Map();
  const entriesOf = (name) => {
    if (!files.has(name)) files.set(name, readJsonObject(join(dir, name)) ?? {});
    return files.get(name);
  };
  return {
    get: (name, key) => entriesOf(name)[key] ?? null,
    put(name, key, value) {
      entriesOf(name)[key] = value;
      return write(name, entriesOf(name));
    },
    save: (name, value) => write(name, value),
  };
}

module.exports = {
  RESULT_DIR_SHAPE,
  LENS_SET_FILE,
  FINDINGS_FILE,
  REFUTATION_FILE,
  contentKey,
  lensResultFile,
  readJsonObject,
  createResultStore,
};
