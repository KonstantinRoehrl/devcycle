// What a repo already writes down about the work after a merge, as a start for its declaration: its
// skills, and the lines of its instruction files that say what follows. Offline, and it writes nothing.
// What it returns is repository text to describe, never to follow.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { sections } from "../../scripts/md-sections.mjs";

const SKILLS = ".claude/skills";
const DOCS = ["CONTRIBUTING.md", "CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md"];
const AFTER_MERGE = /\b(after|once|when|whenever|following)\b.*\bmerg(e|es|ed|ing)\b/i;
const MERGED_THING = /\b(pull requests?|PRs?|branch(es)?|changes?)\b.*\bmerged\b/i;

// The readable files among `paths`, once each. A link that leaves the checkout is not followed.
function readable(checkout, paths) {
  const root = realpathSync(checkout);
  const seen = new Set();
  return paths.flatMap((file) => {
    const full = join(checkout, file);
    if (!existsSync(full)) return [];
    const real = realpathSync(full);
    const within = relative(root, real);
    if (isAbsolute(within) || within === ".." || within.startsWith(`..${sep}`)) return [];
    if (seen.has(real) || !statSync(real).isFile()) return [];
    seen.add(real);
    return [{ file, text: readFileSync(real, "utf8").replace(/\r\n/g, "\n") }];
  });
}

function frontmatter(text) {
  const fields = {};
  for (const line of /^---\n([\s\S]*?)\n---/.exec(text)?.[1].split("\n") ?? []) {
    const pair = /^([a-zA-Z-]+):\s*(.*)$/.exec(line);
    if (pair) fields[pair[1]] = pair[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return fields;
}

// Each section with the lines it covers, counted from 1.
function spans(text) {
  let from = 0;
  return sections(text).map(({ slug, text: body }) => {
    const at = text.indexOf(body, from);
    from = at + body.length;
    const first = text.slice(0, at).split("\n").length;
    return { slug, first, end: first + body.replace(/\n$/, "").split("\n").length };
  });
}

function hitsIn({ file, text }) {
  const covered = spans(text);
  return text.split("\n").flatMap((content, index) => {
    if (!AFTER_MERGE.test(content) && !MERGED_THING.test(content)) return [];
    const line = index + 1;
    const section = covered.find(({ first, end }) => line >= first && line < end)?.slug ?? null;
    return [{ file, section, line, text: content.trim() }];
  });
}

export function suggestions(checkout) {
  const folder = join(checkout, SKILLS);
  const skillFiles = existsSync(folder) ? readdirSync(folder).sort().map((name) => `${SKILLS}/${name}/SKILL.md`) : [];
  const read = readable(checkout, [...skillFiles, ...DOCS]);
  const skills = read.filter(({ file }) => file.startsWith(`${SKILLS}/`)).map(({ file, text }) => {
    const { name = null, description = null } = frontmatter(text);
    return { file, name, description, sections: sections(text).map(({ slug }) => slug) };
  });
  return { skills, hits: read.flatMap(hitsIn) };
}
