// The one owner of screening third-party text through scratch copies before an intake passes it on.
// Redaction is a gate: each text is written to its own file, the redactor rewrites the files in
// place, each one is read back, and no failure passes the original on.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

export const defaultRedactRunner = (dir) =>
  execFileSync("node", [join(SCRIPT_DIR, "redaction-check.mjs"), "--auto-redact", "--dir", dir], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

// Removes this run's raw copies, and those only, and builds the error that says why. The redactor
// names files; the caller's labels say which piece of text each one held.
function redactionFailure(err, copies, files) {
  const left = files.filter((file) => {
    try {
      rmSync(file, { force: true });
      return false;
    } catch {
      // Must not replace the redaction reason: a copy still there is named in the message instead.
      return existsSync(file);
    }
  });
  const labels = new Map(copies.map((c) => [c.name, c.label]));
  const names = new RegExp([...labels.keys()].map((n) => n.replaceAll(".", "\\.")).join("|"), "g");
  const reason = (String(err.stderr ?? "").trim() || err.message).replace(names, (name) => labels.get(name));
  const manual = left.map((file) => `; delete ${file} yourself, it may hold raw text`).join("");
  return new Error(`${reason}${manual}`);
}

// `copies` is { name, text, label }[]; returns the redacted texts in the same order, or throws.
export function redactThroughCopies(dir, copies, redactRunner) {
  if (!copies.length) return [];
  const files = dir ? copies.map((c) => join(dir, c.name)) : [];
  try {
    if (!dir) throw new Error("no scratch directory");
    mkdirSync(dir, { recursive: true });
    copies.forEach((c, i) => writeFileSync(files[i], c.text));
    redactRunner(dir);
    return files.map((file) => readFileSync(file, "utf8"));
  } catch (err) {
    throw redactionFailure(err, copies, files);
  }
}
