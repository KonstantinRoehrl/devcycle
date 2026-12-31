// scripts/md-field.mjs
// The readers over devcycle's state / checkpoint / record files that sit beside the single
// "- key: value" line parser, src/core/pure/md-field-core.mjs's `field`: fieldText, for callers
// needing string semantics (`.split(",")`, defaulting), and the single scan of a per-file record
// directory, which the promotions and maintenance-findings stores share.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { field } from "../src/core/pure/md-field-core.mjs";

export const fieldText = (text, key) => field(text, key) ?? "";

// A record's title is its first "# " heading; a record with none, or a blank one, reads as "".
export const recordTitle = (text) => (String(text).match(/^# (.*)$/m) ?? [, ""])[1].trim();

// Every record file in a store directory: each "*.md" but README.md, in name order, read whole.
// A missing directory is an empty store, not an error.
export function readRecordDir(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md") && f !== "README.md")
    .sort()
    .map((file) => {
      const text = readFileSync(join(dir, file), "utf8");
      return { file, text, title: recordTitle(text) };
    });
}
