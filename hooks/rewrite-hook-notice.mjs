#!/usr/bin/env node
// SessionStart hook (#620, docs/platform-notes.md § (q)): a session whose settings register a hook that
// rewrites Bash commands gets the one-Bash-call-per-response rule at its start, because auto mode reviews
// a Bash call before the rewriter runs and then refuses the rewritten call and every other call in that
// response. The rule's wording stays with references/delegation.md § One Bash call per response.
// Only reads: never blocks and always exits 0, whatever it reads.
// Detection is bounded to the files scripts/claude-settings.mjs's settingsFiles reads, so a rewriter
// registered in another plugin's hooks, in managed settings or through --settings is not detected.
// KNOWN_REWRITERS holds RTK because its `rtk hook claude` answers PreToolUse with `updatedInput`.
import { readFileSync } from "node:fs";
import { readSection } from "../scripts/read-section.mjs";
import { settingsFiles } from "../scripts/claude-settings.mjs";
import { isMain } from "../scripts/is-main.mjs";

export const KNOWN_REWRITERS = [{ name: "RTK", pattern: /\brtk\s+hook\b/ }];

function matchesBash(matcher) {
  if (matcher === undefined || matcher === "" || matcher === "*" || matcher === "Bash") return true;
  try {
    return new RegExp(`^(?:${matcher})$`).test("Bash");
  } catch {
    return false;
  }
}

export function findRewriter(files) {
  for (const { settings } of files) {
    const entries = settings?.hooks?.PreToolUse;
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!matchesBash(entry?.matcher) || !Array.isArray(entry?.hooks)) continue;
      for (const hook of entry.hooks) {
        if (hook?.type !== "command" || typeof hook.command !== "string") continue;
        const known = KNOWN_REWRITERS.find(({ pattern }) => pattern.test(hook.command));
        if (known) return { name: known.name, command: hook.command };
      }
    }
  }
  return null;
}

export function rewriteHookNotice({ env, cwd, root }) {
  const rewriter = findRewriter(settingsFiles(env, cwd));
  if (!rewriter) return null;
  let rule;
  try {
    rule = readSection("references/delegation.md", "one-bash-call-per-response", root);
  } catch {
    rule = "Read references/delegation.md § One Bash call per response.";
  }
  return `devcycle: your ${rewriter.name} hook rewrites Bash commands after auto mode reviews them (\`${rewriter.command}\`), so auto mode refuses the rewritten call and every other call in its response. Follow this rule in this session:\n\n${rule}`;
}

function main() {
  const input = JSON.parse(readFileSync(0, "utf8") || "{}");
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  const notice = rewriteHookNotice({ env: process.env, cwd });
  if (typeof notice === "string") {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: notice } }));
  }
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    main();
  } catch {
    // a notice hook never blocks and writes nothing it cannot stand behind
  }
  process.exit(0);
}
