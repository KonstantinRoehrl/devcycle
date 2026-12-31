// The test-hygiene sweep's one reader of test files: the framework vocabulary table and an extractor
// that cuts a test file into units (tests and disabled groups) with their markers and assertions,
// and a resolver that names each unit's subjects: the symbols and files its test file reaches in source.
// The vocabulary (openers, skip forms, assertion and mock-interaction patterns) lives only here;
// `hygiene-scanners-tests.mjs` applies the rules to what this returns and never names a framework.
// No parser dependency: a masking pass blanks comments and string contents, then a line-and-brace
// scan (indentation for Python, attributes and annotations read above a method) finds the spans.
import { isBuiltin } from "node:module";
import { extname, posix } from "node:path";
import { testFileClass } from "./generated-paths.mjs";
import { escapeRegExp } from "../src/core/pure/regex.mjs";

const LANGUAGE_BY_EXT = {
  ".js": "js", ".mjs": "js", ".cjs": "js", ".jsx": "js", ".ts": "js", ".tsx": "js", ".mts": "js", ".cts": "js",
  ".py": "py", ".go": "go", ".rs": "rs", ".cs": "cs", ".java": "java",
};
export const TEST_UNIT_EXTENSIONS = Object.keys(LANGUAGE_BY_EXT);

const MOCK_PY = /\.assert_(?:called\w*|any_call|has_calls|not_called|awaited\w*|any_await|has_awaits|not_awaited)\s*\(/;
const MOCK_MOQ = /\.(?:Verify|VerifyGet|VerifySet|VerifyNoOtherCalls)\s*\(/;
const MOCK_MOCKITO = /(?<![\w$])(?:Mockito\.)?(?:verify|verifyNoMoreInteractions|verifyNoInteractions|inOrder)\s*\(/; // unconfirmed: verifyNoInteractions, inOrder
const MOCK_JEST = /\.(?:toHaveBeenCalled\w*|toHaveBeenLastCalledWith|toHaveBeenNthCalledWith|toBeCalled\w*)\s*\(/; // unconfirmed: toBeCalled*
const JS_ROW = { lang: "js", skipMods: ["skip"], focusMods: [], todoMods: [], condMods: [], skipAliases: [], focusAliases: [], skipOption: false, noBodyTodo: false, bodySkip: [] };
const JUNIT_ASSERTION = /(?<![\w$])(?:(?:Assert|Assertions)\.)?(?:assert[A-Z]\w*|fail)\s*\(/; // unconfirmed: Assert.assert<Name>(
const JUNIT_TEST_ATTRS = ["Test"];

export const FRAMEWORKS = [
  { ...JS_ROW, id: "node-test", docs: ["https://nodejs.org/api/test.html"],
    uses: /(?:from\s*|require\(\s*|import\s*)["']node:test["']/,
    tests: ["test", "it", "t.test"], groups: ["describe", "suite"], skipOption: true,
    bodySkip: [{ re: /(?<![\w$.])t\.skip\s*\(/g, form: "t.skip", shape: "first" }],
    assertion: /(?<![\w$])(?:t\.)?assert(?:\.\w+)*\s*\(/, mock: null },
  { ...JS_ROW, id: "jest", docs: ["https://jestjs.io/docs/api", "https://jestjs.io/docs/expect", "https://jestjs.io/docs/mock-function-api"],
    uses: /[\s\S]*/,
    tests: ["test", "it", "xit", "xtest", "fit"], groups: ["describe", "xdescribe", "fdescribe"],
    skipAliases: ["xit", "xtest", "xdescribe"], focusAliases: ["fit", "fdescribe"], focusMods: ["only"], todoMods: ["todo"],
    assertion: /(?<![\w$.])expect(?:\.(?:assertions|hasAssertions))?\s*\(|\.expect\s*\(/, mock: MOCK_JEST }, // `.expect(` is a supertest chain call
  { ...JS_ROW, id: "vitest", docs: ["https://vitest.dev/api/test.html", "https://vitest.dev/api/expect.html"],
    uses: /(?:from\s*|require\(\s*|import\s*)["']vitest(?:\/[^"']*)?["']/,
    tests: ["test", "it"], groups: ["describe"], focusMods: ["only"], todoMods: ["todo"], condMods: ["skipIf", "runIf"],
    skipOption: true, noBodyTodo: true,
    bodySkip: [{ re: /(?<![\w$.])(?:context|ctx)\.skip\s*\(/g, form: "context.skip", shape: "condReason" }],
    assertion: /(?<![\w$.])expect(?:\.(?:soft|poll|assertions|hasAssertions|unreachable))?\s*\(|\.expect\s*\(|(?<![\w$.])assert(?:\.\w+)+\s*\(/,
    mock: /\.(?:toHaveBeenCalled\w*|toHaveBeenLastCalledWith|toHaveBeenNthCalledWith)\s*\(/ },
  { ...JS_ROW, id: "mocha", docs: ["https://mochajs.org/declaring/inclusive-tests", "https://mochajs.org/declaring/pending-tests",
    "https://www.chaijs.com/api/assert/", "https://sinonjs.org/releases/latest/assertions/"],
    uses: /["'](?:chai|sinon|mocha)["']|\bthis\.skip\s*\(/,
    tests: ["it", "specify", "xit"], groups: ["describe", "context", "xdescribe"], // unconfirmed: specify, context, xit, xdescribe
    skipAliases: ["xit", "xdescribe"], focusMods: ["only"], noBodyTodo: true,
    bodySkip: [{ re: /(?<![\w$.])this\.skip\s*\(/g, form: "this.skip()", shape: "none" }],
    assertion: /(?<![\w$.])(?:assert(?:\.\w+)+|expect)\s*\(|\.expect\s*\(|\.should\b|(?<![\w$])sinon\.assert\.\w+\s*\(/,
    mock: /(?<![\w$])sinon\.assert\.(?:called\w*|callCount|notCalled|neverCalledWith\w*|alwaysCalledWith\w*|callOrder)\s*\(/ },
  { id: "pytest", lang: "py", docs: ["https://docs.pytest.org/en/stable/how-to/skipping.html", "https://docs.python.org/3/library/unittest.mock.html"],
    skipAttrs: [{ re: /^(?:pytest\.)?mark\.skip$/, shape: "kw" }, { re: /^(?:pytest\.)?mark\.skipif$/, shape: "cond" }],
    bodySkip: [{ re: /(?<![\w.])pytest\.skip\s*\(/g, form: "pytest.skip", shape: "kw" },
      { re: /(?<![\w.])pytest\.importorskip\s*\(/g, form: "pytest.importorskip", shape: "none" }],
    assertion: /(?:^|;)[ \t]*assert\b|\bpytest\.raises\s*\(/m, // unconfirmed: pytest.raises
    mock: MOCK_PY },
  { id: "unittest", lang: "py", docs: ["https://docs.python.org/3/library/unittest.html"],
    skipAttrs: [{ re: /^(?:unittest\.)?skip$/, shape: "first" }, { re: /^(?:unittest\.)?skip(?:If|Unless)$/, shape: "cond" }],
    bodySkip: [{ re: /\bself\.skipTest\s*\(/g, form: "self.skipTest", shape: "first" },
      { re: /\braise\s+(?:unittest\.)?SkipTest\s*\(/g, form: "unittest.SkipTest", shape: "first" }],
    assertion: /\bself\.(?:assert\w+|fail)\s*\(|(?:^|;)[ \t]*assert\b/m, mock: MOCK_PY },
  { id: "go-testing", lang: "go", docs: ["https://pkg.go.dev/testing", "https://pkg.go.dev/github.com/stretchr/testify/assert",
    "https://pkg.go.dev/github.com/stretchr/testify/mock"],
    bodySkip: [{ re: /(?<![\w$])t\.Skip(?:f|Now)?\s*\(/g, form: null, shape: "raw" }],
    assertion: /(?<![\w$])t\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)\s*\(|(?<![\w$.])(?:assert|require)\.[A-Z]\w*\s*\(/,
    mock: /\.(?:AssertExpectations|AssertCalled|AssertNotCalled|AssertNumberOfCalls)\s*\(/ },
  { id: "rust", lang: "rs", docs: ["https://doc.rust-lang.org/reference/attributes/testing.html"],
    testAttrs: ["test"], skipAttrs: [{ re: /^ignore$/, shape: "eq" }], bodySkip: [],
    assertion: /(?<!\w)(?:debug_)?assert(?:_eq|_ne)?!\s*\(/, mock: null },
  { id: "xunit", lang: "cs", docs: ["https://xunit.net/docs/getting-started/v3/cmdline", "https://api.xunit.net/v3/"],
    uses: /\busing\s+Xunit\b/, testAttrs: ["Fact", "Theory"], skipAttrs: [{ re: /^(?:Fact|Theory)$/, shape: "props" }],
    bodySkip: [{ re: /(?<![\w$])Assert\.Skip\s*\(/g, form: "Assert.Skip", shape: "first" },
      { re: /(?<![\w$])Assert\.Skip(?:Unless|When)\s*\(/g, form: "Assert.SkipUnless", shape: "cond" }],
    assertion: /(?<![\w$])Assert\.\w+\s*\(/, mock: MOCK_MOQ },
  { id: "nunit", lang: "cs", docs: ["https://docs.nunit.org/articles/nunit/writing-tests/attributes/ignore.html",
    "https://docs.nunit.org/articles/nunit/writing-tests/attributes/explicit.html"],
    uses: /\busing\s+NUnit\.Framework\b/, testAttrs: ["Test", "TestCase"], skipAttrs: [{ re: /^(?:Ignore|Explicit)$/, shape: "first" }], bodySkip: [],
    assertion: /(?<![\w$])(?:Classic)?Assert\.\w+\s*\(/, mock: MOCK_MOQ },
  { id: "mstest", lang: "cs", docs: ["https://learn.microsoft.com/dotnet/core/testing/unit-testing-mstest-writing-tests-attributes",
    "https://learn.microsoft.com/dotnet/core/testing/unit-testing-mstest-writing-tests-assertions"],
    uses: /\busing\s+Microsoft\.VisualStudio\.TestTools\.UnitTesting\b/, testAttrs: ["TestMethod"],
    skipAttrs: [{ re: /^Ignore$/, shape: "first" }, { re: /^(?:OS|CI)Condition$/, shape: "cond" }], bodySkip: [],
    assertion: /(?<![\w$])Assert\.\w+\s*\(/, mock: MOCK_MOQ },
  { id: "junit4", lang: "java", docs: ["https://junit.org/junit4/javadoc/latest/org/junit/Ignore.html",
    "https://junit.org/junit4/javadoc/latest/org/junit/Assume.html", "https://site.mockito.org/javadoc/current/org/mockito/Mockito.html"],
    uses: /\borg\.junit\.(?!jupiter)/, testAttrs: JUNIT_TEST_ATTRS, skipAttrs: [{ re: /^Ignore$/, shape: "first" }],
    bodySkip: [{ re: /(?<![\w$])Assume\.assume\w+\s*\(/g, form: "Assume.assume", shape: "cond" }],
    assertion: JUNIT_ASSERTION, mock: MOCK_MOCKITO },
  { id: "junit5", lang: "java", docs: ["https://docs.junit.org/5.14.5/user-guide/",
    "https://docs.junit.org/5.14.5/api/org.junit.jupiter.api/org/junit/jupiter/api/Disabled.html"],
    uses: /\borg\.junit\.jupiter\b/, testAttrs: [...JUNIT_TEST_ATTRS, "RepeatedTest", "ParameterizedTest", "TestFactory", "TestTemplate"],
    skipAttrs: [{ re: /^Disabled$/, shape: "first" }, { re: /^(?:Disabled|Enabled)[A-Z]\w*$/, shape: "cond" }],
    bodySkip: [{ re: /(?<![\w$])Assumptions\.assume\w+\s*\(/g, form: "Assumptions.assume", shape: "cond" }],
    assertion: JUNIT_ASSERTION, mock: MOCK_MOCKITO },
];

const byId = (id) => FRAMEWORKS.find((f) => f.id === id);
// Which row reads a file of a language, first match wins: jest is the fallback for any other JS file.
const PRECEDENCE = { js: ["node-test", "vitest", "mocha", "jest"], cs: ["xunit", "nunit", "mstest"], java: ["junit5", "junit4"] };

// ---- masking: comments and string contents become spaces, newlines and offsets stay ----

const SYNTAX = {
  js: { line: "//", block: true, quotes: "'\"`" },
  py: { line: "#", block: false, quotes: "'\"", triple: "'\"" },
  go: { line: "//", block: true, quotes: "'\"`", rawQuote: "`" },
  rs: { line: "//", block: true, quotes: "\"" },
  cs: { line: "//", block: true, quotes: "'\"", triple: "\"", verbatim: true },
  java: { line: "//", block: true, quotes: "'\"", triple: "\"" },
};
const RUST_RAW_STRING = /r(#*)"/y;
const REGEX_PRECEDED_BY_WORD = /(?:^|[^\w$.])(?:return|typeof|case|in|of|instanceof|void|delete|yield|await|else|do)$/;
const RUST_CHAR = /'(?:\\[^'\n]*|[^\\'\n])'/y;

// Whether a `/` after the text before it starts a regular expression rather than a division.
function startsRegex(before) {
  const trimmed = before.trimEnd();
  if (trimmed === "") return true;
  const last = trimmed[trimmed.length - 1];
  if (/[\w$]/.test(last)) return REGEX_PRECEDED_BY_WORD.test(trimmed);
  return !")]".includes(last);
}

function mask(text, lang) {
  const syntax = SYNTAX[lang];
  const out = text.split("");
  const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " "; };
  const closeQuote = (from, quote, escapes, multiline) => {
    let j = from;
    while (j < text.length && text[j] !== quote) {
      if (text[j] === "\n" && !multiline) return j;
      j += escapes && text[j] === "\\" ? 2 : 1;
    }
    return Math.min(j, text.length);
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (text.startsWith(syntax.line, i)) {
      const eol = text.indexOf("\n", i);
      const end = eol < 0 ? text.length : eol;
      blank(i, end);
      i = end;
    } else if (syntax.block && c === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      const end = close < 0 ? text.length : close + 2;
      blank(i, end);
      i = end;
    } else if (lang === "js" && c === "/" && startsRegex(out.slice(Math.max(0, i - 40), i).join(""))) {
      let j = i + 1, inClass = false;
      for (; j < text.length && text[j] !== "\n"; j++) {
        if (text[j] === "\\") j++;
        else if (text[j] === "[") inClass = true;
        else if (text[j] === "]") inClass = false;
        else if (text[j] === "/" && !inClass) break;
      }
      if (text[j] === "/") { blank(i + 1, j); i = j + 1; } else i += 1;
    } else if (lang === "rs" && c === "r" && !/\w/.test(text[i - 1] ?? "") && (RUST_RAW_STRING.lastIndex = i, RUST_RAW_STRING.test(text))) {
      const hashes = text.slice(i + 1, RUST_RAW_STRING.lastIndex - 1);
      const close = text.indexOf(`"${hashes}`, RUST_RAW_STRING.lastIndex);
      const end = close < 0 ? text.length : close;
      blank(RUST_RAW_STRING.lastIndex, end);
      i = Math.min(text.length, end + 1 + hashes.length);
    } else if (lang === "rs" && c === "'") {
      RUST_CHAR.lastIndex = i;
      if (RUST_CHAR.test(text)) { blank(i + 1, RUST_CHAR.lastIndex - 1); i = RUST_CHAR.lastIndex; } else i += 1;
    } else if (syntax.quotes.includes(c)) {
      if (syntax.triple?.includes(c) && text.startsWith(c.repeat(3), i)) {
        const close = text.indexOf(c.repeat(3), i + 3);
        const end = close < 0 ? text.length : close;
        blank(i + 3, end);
        i = Math.min(text.length, end + 3);
        continue;
      }
      const verbatim = syntax.verbatim && c === "\"" && text[i - 1] === "@";
      let j = i + 1;
      for (;;) {
        j = closeQuote(j, c, !verbatim && c !== syntax.rawQuote, c === "`" || verbatim);
        if (verbatim && text[j] === "\"" && text[j + 1] === "\"") { j += 2; continue; }
        break;
      }
      blank(i + 1, j);
      i = Math.min(text.length, j + 1);
    } else i += 1;
  }
  return out.join("");
}

function prepare(text, lang) {
  const masked = mask(text, lang);
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  const lineOf = (offset) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };
  return { text, masked, lang, starts, lineOf, lines: text.split("\n"), maskedLines: masked.split("\n") };
}

// ---- small readers over masked text ----

const CLOSER = { "(": ")", "[": "]", "{": "}" };
function closeOf(masked, open) {
  const opener = masked[open], closer = CLOSER[opener];
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    if (masked[i] === opener) depth++;
    else if (masked[i] === closer && --depth === 0) return i;
  }
  return -1;
}

const skipSpaces = (masked, from) => {
  let i = from;
  while (i < masked.length && /\s/.test(masked[i])) i++;
  return i;
};

// Top-level comma-separated pieces between a bracket pair, with their offsets.
function splitArgs({ text, masked }, open, close) {
  const args = [];
  let depth = 0, from = open + 1;
  const push = (to) => args.push({ start: from, end: to, text: text.slice(from, to).trim() });
  for (let i = open + 1; i < close; i++) {
    const c = masked[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) { push(i); from = i + 1; }
  }
  push(close);
  return args.filter((a, i) => a.text !== "" || i < args.length - 1);
}

const STRING_LITERAL = /^[@$rRbBfFuU]{0,3}(?:"""([\s\S]*)"""|'''([\s\S]*)'''|"((?:[^"\\]|\\[\s\S])*)"|'((?:[^'\\]|\\[\s\S])*)'|`([\s\S]*)`)$/;
const literal = (piece) => {
  const m = STRING_LITERAL.exec(piece.trim());
  return m ? (m.slice(1).find((g) => g !== undefined) ?? "") : null;
};
const literalOrText = (piece) => literal(piece) ?? piece;

// The arguments of the first call or parenthesis group in a fragment of source (an attribute, a decorator).
function argsOf(fragment, lang) {
  const masked = mask(fragment, lang);
  const open = masked.indexOf("(");
  if (open < 0) return [];
  const close = closeOf(masked, open);
  return close < 0 ? [] : splitArgs({ text: fragment, masked }, open, close).map((a) => a.text);
}

// ---- skip shapes: how the arguments of a skip marker give its reason or its condition ----

function skipShape(shape, args, whole = null) {
  const first = args[0] === undefined ? null : literalOrText(args[0]);
  switch (shape) {
    case "first": return { reason: first, conditional: false };
    case "none": return { reason: null, conditional: false };
    case "cond": return args.length ? { reason: args[0], conditional: true } : { reason: null, conditional: false };
    case "kw": {
      const kw = args.map((a) => /^reason\s*=\s*([\s\S]*)$/.exec(a)).find(Boolean);
      return { reason: kw ? literalOrText(kw[1]) : first, conditional: false };
    }
    case "raw": {
      if (!args.length) return { reason: null, conditional: false };
      return { reason: args.length === 1 ? literalOrText(args[0]) : (whole ?? args.join(", ")).trim(), conditional: false };
    }
    case "condReason": {
      if (!args.length) return { reason: null, conditional: false };
      if (args.length === 1 && literal(args[0]) !== null) return { reason: literal(args[0]), conditional: false };
      return { reason: args[0], conditional: true };
    }
    case "eq": {
      const m = /=\s*([\s\S]*)$/.exec(whole ?? "");
      return { reason: m ? literalOrText(m[1]) : null, conditional: false };
    }
    case "props": {
      for (const arg of args) {
        const prop = /^(Skip|SkipUnless|SkipWhen)\s*=\s*([\s\S]*)$/.exec(arg);
        if (prop) return { reason: literalOrText(prop[2]), conditional: prop[1] !== "Skip" };
      }
      return null;
    }
    default: throw new Error(`unknown skip shape ${shape}`);
  }
}

const marker = (form, line, { reason = null, conditional = false, focus = false, todo = false } = {}) =>
  ({ form, line, reason, conditional, focus, todo });

// ---- conditions: is a skip call inside an `if`? ----

function ifCondition(src, from, openIdx) {
  const { masked, text } = src;
  let headStart = from;
  for (let i = openIdx - 1; i >= from; i--) if (";{}".includes(masked[i])) { headStart = i + 1; break; }
  const head = /^\s*(?:else\s+)?if\b\s*(.*?)\s*$/ds.exec(masked.slice(headStart, openIdx));
  if (!head) return null;
  const [a, b] = head.indices[1];
  let [start, end] = [headStart + a, headStart + b];
  if (masked[start] === "(" && closeOf(masked, start) === end - 1) { start += 1; end -= 1; }
  return text.slice(start, end).trim();
}

function braceGuard(src, from, at) {
  const { masked, text } = src;
  const lineStart = Math.max(masked.lastIndexOf("\n", at - 1) + 1, from);
  const inline = /\bif\s*\((.*)\)\s*$/d.exec(masked.slice(lineStart, at));
  if (inline) return text.slice(lineStart + inline.indices[1][0], lineStart + inline.indices[1][1]).trim();
  let depth = 0;
  for (let i = at - 1; i >= from; i--) {
    const c = masked[i];
    if (c === "}") depth++;
    else if (c === "{") {
      if (depth > 0) { depth--; continue; }
      const cond = ifCondition(src, from, i);
      if (cond !== null) return cond;
    }
  }
  return null;
}

const indentOf = (line) => /^[ \t]*/.exec(line)[0].length;

function indentGuard(src, defLine, at) {
  const row = src.lineOf(at) - 1;
  const lineMasked = src.maskedLines[row];
  const col = at - src.starts[row];
  const IF_BLOCK = /^\s*(?:if|elif)\s+(.+?):\s*$/d;
  const inline = IF_BLOCK.exec(lineMasked.slice(0, col));
  if (inline) return src.lines[row].slice(inline.indices[1][0], inline.indices[1][1]).trim();
  let level = indentOf(lineMasked);
  for (let k = row - 1; k > defLine; k--) {
    const line = src.maskedLines[k];
    if (line.trim() === "" || indentOf(line) >= level) continue;
    level = indentOf(line);
    const hit = IF_BLOCK.exec(line);
    if (hit) return src.lines[k].slice(hit.indices[1][0], hit.indices[1][1]).trim();
  }
  return null;
}

// ---- JavaScript and TypeScript ----

const ARG_MODS = new Set(["each", "skipIf", "runIf", "for"]);
// A dotted name after an opener that is none of these is a property read (`it.body`), not a test call.
const KNOWN_MODS = new Set([...ARG_MODS, "skip", "only", "todo", "concurrent", "sequential", "shuffle", "failing", "fails"]);
const MODIFIER = /\.\s*([A-Za-z_$][\w$]*)/y;

function optionSkip(src, args) {
  const options = args.slice(1).find((a) => a.text.startsWith("{"));
  if (!options) return null;
  const maskedOptions = src.masked.slice(options.start, options.end);
  const hit = /\bskip\s*:\s*([^,}]*)/d.exec(maskedOptions);
  if (!hit) return null;
  const value = src.text.slice(options.start + hit.indices[1][0], options.start + hit.indices[1][1]).trim();
  if (/^(?:false|null|undefined|0)$/.test(value)) return null;
  if (value === "true") return { reason: null, conditional: false };
  const given = literal(value);
  return given !== null ? { reason: given, conditional: false } : { reason: value, conditional: true };
}

function staticJsMarker(src, row, call) {
  const { base, at, mods, args } = call;
  const line = src.lineOf(at);
  if (row.skipAliases.includes(base)) return marker(base, line);
  if (row.focusAliases.includes(base)) return marker(base, line, { focus: true });
  for (const mod of mods) {
    const form = `${base}.${mod.name}`, modLine = src.lineOf(mod.at);
    if (row.skipMods.includes(mod.name)) return marker(form, modLine);
    if (row.focusMods.includes(mod.name)) return marker(form, modLine, { focus: true });
    if (row.todoMods.includes(mod.name)) return marker(form, modLine, { todo: true });
    if (row.condMods.includes(mod.name)) return marker(form, modLine, { reason: mod.args, conditional: true });
  }
  const option = row.skipOption ? optionSkip(src, args) : null;
  if (option) return marker("{ skip }", line, option);
  const bare = args.length === 1 && !mods.some((m) => m.name === "each");
  return row.noBodyTodo && !row.groups.includes(base) && bare ? marker(base, line, { todo: true }) : null;
}

function readModifiers(src, from) {
  const { masked, text } = src;
  const mods = [];
  let p = from;
  for (;;) {
    MODIFIER.lastIndex = p;
    const hit = MODIFIER.exec(masked);
    if (!hit) break;
    if (!KNOWN_MODS.has(hit[1])) return null;
    const mod = { name: hit[1], at: hit.index, args: null };
    p = MODIFIER.lastIndex;
    if (ARG_MODS.has(mod.name)) {
      const q = skipSpaces(masked, p);
      if (masked[q] === "(") {
        const close = closeOf(masked, q);
        if (close < 0) return null;
        mod.args = text.slice(q + 1, close).trim();
        p = close + 1;
      } else if (masked[q] === "`") {
        const close = masked.indexOf("`", q + 1);
        if (close < 0) return null;
        p = close + 1;
      }
    }
    mods.push(mod);
  }
  return { mods, end: p };
}

function jsUnits(src, row) {
  const names = [...row.tests, ...row.groups].sort((a, b) => b.length - a.length);
  const head = new RegExp(`(?<![\\w$.])(?:${names.map(escapeRegExp).join("|")})(?![\\w$])`, "g");
  const units = [];
  for (const m of src.masked.matchAll(head)) {
    const chain = readModifiers(src, m.index + m[0].length);
    if (!chain) continue;
    const { mods, end } = chain;
    const open = skipSpaces(src.masked, end);
    if (src.masked[open] !== "(") continue;
    const close = closeOf(src.masked, open);
    if (close < 0) continue;
    const args = splitArgs(src, open, close);
    const call = { base: m[0], at: m.index, mods, args };
    units.push({ row, kind: row.groups.includes(m[0]) ? "group" : "test", name: args[0] ? literalOrText(args[0].text) : "",
      start: m.index, end: close + 1, bodyStart: open + 1, disabled: staticJsMarker(src, row, call) });
  }
  return units;
}

// ---- Python ----

const PY_CLASS = /^(\s*)class\s+(\w+)\s*(?:\(([^)]*)\))?\s*:/;
const PY_DEF = /^(\s*)(?:async\s+)?def\s+(\w+)\s*\(/;

function pyBlockEnd(lines, from, indent) {
  let last = from;
  for (let j = from + 1; j < lines.length; j++) {
    if (lines[j].trim() === "") continue;
    if (indentOf(lines[j]) <= indent) break;
    last = j;
  }
  return last;
}

function pyHeaderEnd(lines, from) {
  let depth = 0;
  for (let j = from; j < lines.length; j++) {
    for (const c of lines[j]) depth += "([{".includes(c) ? 1 : ")]}".includes(c) ? -1 : 0;
    if (depth <= 0) return j;
  }
  return lines.length - 1;
}

function pyDecorators(src) {
  const pending = new Map();
  const byLine = new Map();
  const rows = src.maskedLines;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].trim() === "") continue;
    if (/^\s*@/.test(rows[i])) {
      const end = pyHeaderEnd(rows, i);
      const hit = /^\s*@\s*([\w.]+)/.exec(rows[i]);
      const raw = src.lines.slice(i, end + 1).join("\n");
      const list = pending.get(indentOf(rows[i])) ?? [];
      if (hit) list.push({ name: hit[1], rest: raw.slice(raw.indexOf(hit[1]) + hit[1].length), line: i + 1 });
      pending.set(indentOf(rows[i]), list);
      i = end;
      continue;
    }
    byLine.set(i, pending.get(indentOf(rows[i])) ?? []);
    pending.clear();
  }
  return byLine;
}

function attributeMarker(src, row, attrs) {
  for (const attr of attrs) {
    for (const rule of row.skipAttrs) {
      if (!rule.re.test(attr.name)) continue;
      const shape = skipShape(rule.shape, argsOf(attr.rest, src.lang), attr.rest);
      if (shape) return marker(attr.name, attr.line, shape);
    }
  }
  return null;
}

function pyUnits(src) {
  const rows = src.maskedLines;
  const decorators = pyDecorators(src);
  const classes = [];
  const defs = [];
  rows.forEach((line, i) => {
    const cls = PY_CLASS.exec(line);
    if (cls) classes.push({ name: cls[2], indent: cls[1].length, line: i, end: pyBlockEnd(rows, i, cls[1].length), bases: cls[3] ?? "" });
    const def = PY_DEF.exec(line);
    if (def) defs.push({ name: def[2], indent: def[1].length, line: i });
  });
  const unittestRow = byId("unittest"), pytestRow = byId("pytest");
  const units = [];
  const groupFor = (line, indent) => classes.filter((c) => c.line < line && c.end >= line && c.indent < indent).pop();
  for (const cls of classes) {
    const row = /(?:^|[.\s,])TestCase\b/.test(cls.bases) ? unittestRow : pytestRow;
    const disabled = attributeMarker(src, row, decorators.get(cls.line) ?? []);
    cls.row = row;
    units.push({ row, kind: "group", name: cls.name, start: src.starts[cls.line], end: src.starts[cls.end] + rows[cls.end].length, bodyStart: src.starts[cls.line], disabled });
  }
  for (const def of defs.filter((d) => d.name.startsWith("test"))) {
    const cls = groupFor(def.line, def.indent);
    if (cls ? cls.row === pytestRow && !/^Test/.test(cls.name) : def.indent > 0) continue;
    const row = cls ? cls.row : pytestRow;
    const header = pyHeaderEnd(rows, def.line);
    const end = pyBlockEnd(rows, def.line, def.indent);
    units.push({ row, kind: "test", name: def.name, start: src.starts[def.line], end: src.starts[end] + rows[end].length,
      bodyStart: header + 1 < rows.length ? src.starts[header + 1] : src.text.length, defLine: def.line,
      disabled: attributeMarker(src, row, decorators.get(def.line) ?? []) });
  }
  const module = /^pytestmark\s*=\s*.*\bmark\.skip\s*\(/m.exec(src.masked);
  if (module) {
    const reason = skipShape("kw", argsOf(src.text.slice(module.index + module[0].length - 1), "py"));
    units.push({ row: pytestRow, kind: "group", name: src.fileName, start: 0, end: src.text.length, bodyStart: 0, moduleLevel: true,
      disabled: marker("pytestmark", src.lineOf(module.index), reason) });
  }
  return units;
}

// ---- Go ----

const GO_TEST_FUNC = /\bfunc\s+(Test\w*)\s*\(\s*\w+\s+\*testing\.T\s*\)\s*\{/g;
const GO_SUBTEST = /(?<![\w$.])t\.Run\s*\(/g;

function goUnits(src) {
  const row = byId("go-testing");
  const units = [];
  for (const m of src.masked.matchAll(GO_TEST_FUNC)) {
    const open = m.index + m[0].length - 1;
    const close = closeOf(src.masked, open);
    if (close >= 0) units.push({ row, kind: "test", name: m[1], start: m.index, end: close + 1, bodyStart: open + 1, disabled: null });
  }
  for (const m of src.masked.matchAll(GO_SUBTEST)) {
    const open = m.index + m[0].length - 1;
    const close = closeOf(src.masked, open);
    if (close < 0) continue;
    const args = splitArgs(src, open, close);
    units.push({ row, kind: "test", name: args[0] ? literalOrText(args[0].text) : "", start: m.index, end: close + 1, bodyStart: open + 1, disabled: null });
  }
  return units;
}

// ---- attribute and annotation languages: Rust, C# and Java ----

const ATTRIBUTE_START = { rs: /^[ \t]*#\[/gm, cs: /^[ \t]*\[/gm, java: /^[ \t]*@(?!interface\b)/gm };
const CS_ATTRIBUTE_NAME = /^(?:(?:assembly|module|type|method|field|property|param|return|event)\s*:\s*)?([\w.]+)/;
const CLASS_DECL = /\b(?:class|struct|record)\s+([A-Za-z_]\w*)/;

function parseAttributes(src, at) {
  const { masked, text, lang } = src;
  if (lang === "java") {
    const hit = /@\s*([\w.]+)\s*/y;
    hit.lastIndex = at;
    const m = hit.exec(masked);
    if (!m) return null;
    let end = hit.lastIndex;
    if (masked[end] === "(") { const close = closeOf(masked, end); if (close < 0) return null; end = close + 1; }
    const nameEnd = at + m[0].indexOf(m[1]) + m[1].length;
    return { end, attrs: [{ name: m[1].split(".").pop(), rest: text.slice(nameEnd, end), at }] };
  }
  const open = masked.indexOf("[", at);
  const close = closeOf(masked, open);
  if (close < 0) return null;
  const attrs = lang === "rs" ? [{ start: open + 1, text: text.slice(open + 1, close).trim() }] : splitArgs(src, open, close).map((a) => ({ start: a.start, text: a.text }));
  return { end: close + 1, attrs: attrs.map((a) => {
    const head = (lang === "cs" ? CS_ATTRIBUTE_NAME : /^([\w:.]+)/).exec(a.text);
    return head ? { name: head[1], rest: a.text.slice(head[0].length), at: a.start } : { name: "", rest: "", at: a.start };
  }) };
}

function attributeRuns(src) {
  const { masked, lang } = src;
  const runs = [];
  let consumed = 0;
  for (const m of masked.matchAll(ATTRIBUTE_START[lang])) {
    if (m.index < consumed) continue;
    const attrs = [];
    let p = masked.indexOf(lang === "java" ? "@" : lang === "rs" ? "#" : "[", m.index);
    let more = true;
    while (more) {
      const group = parseAttributes(src, p);
      if (!group) break;
      attrs.push(...group.attrs.map((a) => ({ ...a, line: src.lineOf(a.at) })));
      p = skipSpaces(masked, group.end);
      more = lang === "java" ? masked[p] === "@" : lang === "rs" ? masked.startsWith("#[", p) : masked[p] === "[";
    }
    consumed = p;
    let depth = 0, term = p;
    for (; term < masked.length; term++) {
      const c = masked[term];
      if (c === "(") depth++;
      else if (c === ")") depth--;
      else if (depth === 0 && (c === "{" || c === ";" || (c === "=" && masked[term + 1] === ">"))) break;
    }
    runs.push({ attrs, declStart: p, term, termChar: masked[term] === "=" ? "=>" : masked[term], decl: masked.slice(p, term) });
  }
  return runs;
}

function declaredBody(src, run) {
  if (run.termChar === "{") {
    const close = closeOf(src.masked, run.term);
    return close < 0 ? null : { bodyStart: run.term + 1, end: close + 1 };
  }
  if (run.termChar === "=>") {
    const semi = src.masked.indexOf(";", run.term);
    return semi < 0 ? null : { bodyStart: run.term + 2, end: semi + 1 };
  }
  return null;
}

function attributedUnits(src, row) {
  const units = [];
  const classes = [];
  const gather = (re) => { for (const m of src.masked.matchAll(re)) { const open = src.masked.indexOf("{", m.index); const close = open < 0 ? -1 : closeOf(src.masked, open); if (close >= 0) classes.push({ name: m[1], start: m.index, end: close + 1, open }); } };
  if (src.lang !== "rs") gather(new RegExp(`${CLASS_DECL.source}[^{;()]*\\{`, "g"));
  for (const run of attributeRuns(src)) {
    const testAttr = run.attrs.some((a) => row.testAttrs.includes(a.name));
    const cls = CLASS_DECL.exec(run.decl);
    if (cls && src.lang !== "rs") {
      const disabled = attributeMarker(src, row, run.attrs);
      const decl = classes.find((c) => c.name === cls[1] && c.start >= run.declStart);
      if (disabled && decl) units.push({ row, kind: "group", name: cls[1], start: decl.start, end: decl.end, bodyStart: decl.open + 1, disabled });
      continue;
    }
    if (!testAttr) continue;
    const named = src.lang === "rs" ? /\bfn\s+([A-Za-z_]\w*)/.exec(run.decl) : /([A-Za-z_]\w*)\s*(?:<[^>()]*>)?\s*\(/.exec(run.decl);
    const body = declaredBody(src, run);
    if (!named || !body) continue;
    units.push({ row, kind: "test", name: named[1], start: run.declStart + named.index, ...body, disabled: attributeMarker(src, row, run.attrs) });
  }
  for (const c of classes) if (!units.some((u) => u.kind === "group" && u.start === c.start)) units.push({ row, kind: "group", name: c.name, start: c.start, end: c.end, bodyStart: c.open + 1, disabled: null });
  return units;
}

// ---- local helpers: functions in the same file whose own body asserts ----

const NOT_A_DEFINITION = new Set(["if", "for", "while", "switch", "catch", "using", "lock", "foreach", "return", "fixed", "else", "new", "throw"]);
const DEFINITIONS = {
  js: [{ re: /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g, open: true },
    { re: /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=>]+)?=>/g, open: false }],
  go: [{ re: /\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/g, open: true }],
  rs: [{ re: /\bfn\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(/g, open: true }],
  cs: [{ re: /(?<![\w$])(?:[\w<>[\],.?]+\s+)+([A-Za-z_]\w*)\s*\(/g, open: true }],
  java: [{ re: /(?<![\w$])(?:[\w<>[\],.?]+\s+)+([A-Za-z_]\w*)\s*\(/g, open: true }],
};
const BLOCK_AFTER_PARAMS = /[^{};=]*\{/y;

function definitionSpans(src) {
  const spans = [];
  if (src.lang === "py") {
    src.maskedLines.forEach((line, i) => {
      const def = PY_DEF.exec(line);
      if (!def) return;
      const end = pyBlockEnd(src.maskedLines, i, def[1].length);
      spans.push({ name: def[2], from: src.starts[i], to: src.starts[end] + src.maskedLines[end].length });
    });
    return spans;
  }
  for (const { re, open } of DEFINITIONS[src.lang]) {
    for (const m of src.masked.matchAll(re)) {
      if (NOT_A_DEFINITION.has(m[1])) continue;
      let from, to;
      if (open) {
        const paren = m.index + m[0].length - 1;
        const close = closeOf(src.masked, paren);
        if (close < 0) continue;
        BLOCK_AFTER_PARAMS.lastIndex = close + 1;
        if (!BLOCK_AFTER_PARAMS.test(src.masked)) continue;
        from = BLOCK_AFTER_PARAMS.lastIndex - 1;
        to = closeOf(src.masked, from) + 1;
      } else {
        from = skipSpaces(src.masked, m.index + m[0].length);
        to = src.masked[from] === "{" ? closeOf(src.masked, from) + 1 : src.masked.slice(from).search(/;|\n/) + from;
      }
      if (to > from) spans.push({ name: m[1], from, to });
    }
  }
  return spans;
}

// ---- assertions imported by name from node:assert: `strictEqual(...)` beside `assert.strictEqual(...)` ----

const ASSERT_MODULE = String.raw`["'](?:node:)?assert(?:/strict)?["']`;
const ASSERT_IMPORT = new RegExp(String.raw`import\s+([^'";]*?)\s+from\s*${ASSERT_MODULE}`, "g");
const ASSERT_REQUIRE = new RegExp(String.raw`(?:const|let|var)\s*(\{[^}]*\}|[\w$]+)\s*=\s*require\(\s*${ASSERT_MODULE}\s*\)`, "g");

// The call pattern of every local name the file binds to node:assert, or null: a named import is called directly, a default or namespace import by member.
function importedAssertCall(text) {
  const direct = [], member = [];
  for (const [, clause] of [...text.matchAll(ASSERT_IMPORT), ...text.matchAll(ASSERT_REQUIRE)]) {
    const braces = /\{([^}]*)\}/.exec(clause);
    const lead = clause.slice(0, braces ? braces.index : undefined).replace(/,\s*$/, "").replace(/^\*\s*as\s+/, "").trim();
    if (/^[A-Za-z_$][\w$]*$/.test(lead)) member.push(lead);
    for (const item of (braces?.[1] ?? "").split(",")) {
      const m = /^\s*([\w$]+)(?:\s*(?:as|:)\s*([\w$]+))?\s*$/.exec(item);
      if (m) direct.push(m[2] ?? m[1]);
    }
  }
  const alternatives = [...direct.map((n) => `${escapeRegExp(n)}\\s*\\(`), ...member.map((n) => `${escapeRegExp(n)}(?:\\.\\w+)*\\s*\\(`)];
  return alternatives.length ? new RegExp(`(?<![\\w$.])(?:${alternatives.join("|")})`) : null;
}

const assertsIn = (src, row, slice) => row.assertion.test(slice) || (row.mock?.test(slice) ?? false) || (src.importedAssert?.test(slice) ?? false);

const spansOf = (src) => (src.spans ??= definitionSpans(src));

function assertingHelpers(src, row, unitNames) {
  const spans = spansOf(src).filter((s) => !unitNames.has(s.name));
  const names = new Set();
  const asserts = (s) => assertsIn(src, row, src.masked.slice(s.from, s.to));
  for (const s of spans) if (asserts(s)) names.add(s.name);
  for (let pass = 0; pass < 3; pass++) {
    const before = names.size;
    for (const s of spans) {
      if (names.has(s.name)) continue;
      const body = src.masked.slice(s.from, s.to);
      if ([...names].some((n) => new RegExp(`(?<![\\w$])${escapeRegExp(n)}\\s*\\(`).test(body))) names.add(s.name);
    }
    if (names.size === before) break;
  }
  return names;
}

// Every name a text mentions as a bare identifier, or as a member of `self` or `this`: what it could call or pass on.
const IDENTIFIER = /(?<![\w$.])(?:(?:self|this)\.)?([A-Za-z_$][\w$]*)/g;
const identifiers = (text) => new Set([...text.matchAll(IDENTIFIER)].map((m) => m[1]));

// The text of the file's own functions a body names, and those they name in turn: a helper that asserts nothing itself may still call, through an import, one that does.
function reachedLocalText(src, byName, maskedBody) {
  if (!byName.size) return { raw: "", masked: "" };
  byName.named ??= new RegExp(`(?<![\\w$.])(?:(?:self|this)\\.)?(${[...byName.keys()].map(escapeRegExp).join("|")})(?![\\w$])`, "g");
  const { named } = byName;
  const done = new Set(), raw = [], masked = [], todo = [maskedBody];
  while (todo.length) {
    for (const [, id] of todo.pop().matchAll(named)) {
      if (done.has(id)) continue;
      done.add(id);
      for (const s of byName.get(id)) { raw.push(src.text.slice(s.from, s.to)); masked.push(src.masked.slice(s.from, s.to)); todo.push(masked.at(-1)); }
    }
  }
  return { raw: raw.join("\n"), masked: masked.join("\n") };
}

// ---- unit assembly: group, markers inside bodies, assertions ----

const HELPER_NAME = /assert|expect|verify|check|should/i;
const CALL = /((?:[\w$]+\.)*[\w$]+)\s*\(/g;

function bodyMarker(src, unit, nested) {
  const guard = src.lang === "py" ? (at) => indentGuard(src, unit.defLine, at) : (at) => braceGuard(src, unit.bodyStart, at);
  const found = [];
  for (const entry of unit.row.bodySkip) {
    for (const m of src.masked.slice(unit.bodyStart, unit.end).matchAll(entry.re)) {
      const at = unit.bodyStart + m.index;
      if (nested.some((n) => at >= n.start && at < n.end)) continue;
      const open = at + m[0].length - 1;
      const close = closeOf(src.masked, open);
      if (close < 0) continue;
      const args = splitArgs(src, open, close).map((a) => a.text);
      const shape = skipShape(entry.shape, args, src.text.slice(open + 1, close)) ?? { reason: null, conditional: false };
      const cond = guard(at);
      const form = entry.form ?? m[0].replace(/\s*\(\s*$/, "");
      found.push({ at, marker: marker(form, src.lineOf(at), cond !== null ? { reason: cond, conditional: true } : shape) });
    }
  }
  return found.sort((a, b) => a.at - b.at)[0]?.marker ?? null;
}

function scanBody(src, unit, helpers) {
  const { row } = unit;
  const assertions = [], mockAssertions = [], unknownHelpers = [];
  const helperCall = helpers.size ? new RegExp(`(?<![\\w$])(?:${[...helpers].map(escapeRegExp).join("|")})\\s*\\(`) : null;
  const first = src.lineOf(unit.bodyStart), last = src.lineOf(Math.max(unit.bodyStart, unit.end - 1));
  for (let n = first; n <= last; n++) {
    const lineStart = src.starts[n - 1];
    const seg = src.masked.slice(Math.max(lineStart, unit.bodyStart), Math.min(lineStart + src.maskedLines[n - 1].length, unit.end));
    const isMock = row.mock?.test(seg) ?? false;
    if (isMock || row.assertion.test(seg) || src.importedAssert?.test(seg) || helperCall?.test(seg)) assertions.push(src.lines[n - 1].trim());
    if (isMock) mockAssertions.push(src.lines[n - 1].trim());
  }
  for (const m of src.masked.slice(unit.bodyStart, unit.end).matchAll(CALL)) {
    const called = m[1];
    const vocabulary = row.assertion.test(`${called}(`) || row.mock?.test(`${called}(`);
    if (HELPER_NAME.test(called) && !vocabulary && !helpers.has(called.split(".").pop()) && !unknownHelpers.includes(called)) unknownHelpers.push(called);
  }
  return { assertions, mockAssertions, unknownHelpers };
}

function assemble(src, raws) {
  raws.sort((a, b) => a.start - b.start);
  const tests = raws.filter((u) => u.kind === "test");
  const names = new Set(tests.map((u) => u.name));
  const helperSets = new Map();
  const helpersFor = (row) => {
    if (!helperSets.has(row.id)) helperSets.set(row.id, assertingHelpers(src, row, names));
    return helperSets.get(row.id);
  };
  let localFunctions = null;
  const localFunctionsOf = () => (localFunctions ??= Map.groupBy(spansOf(src).filter((s) => !names.has(s.name)), (s) => s.name));
  const units = [];
  for (const u of raws) {
    const nested = tests.filter((o) => o !== u && o.start >= u.start && o.end <= u.end && (o.start > u.start || o.end < u.end));
    const enclosing = raws.filter((g) => g.kind === "group" && !g.moduleLevel && g !== u && g.start <= u.start && g.end >= u.end
      && (g.start < u.start || g.end > u.end)).pop();
    const disabled = u.disabled ?? (u.kind === "test" ? bodyMarker(src, u, nested) : null);
    if (u.kind === "group" && !disabled) continue;
    const scanned = u.kind === "test" ? scanBody(src, u, helpersFor(u.row)) : { assertions: [], mockAssertions: [], unknownHelpers: [] };
    const maskedBody = src.masked.slice(u.start, u.end);
    const helper = u.kind === "test" ? reachedLocalText(src, localFunctionsOf(), maskedBody) : { raw: "", masked: "" };
    units.push({ framework: u.row.id, kind: u.kind, name: u.name, group: enclosing?.name ?? null, line: src.lineOf(u.start),
      endLine: src.lineOf(Math.max(u.start, u.end - 1)), body: src.text.slice(u.start, u.end), maskedBody, helperBody: helper.raw, maskedHelperBody: helper.masked, ...scanned, disabled });
  }
  return units;
}

function rowFor(lang, file, text) {
  if (lang === "py") return true;
  if (lang === "go") return file.endsWith("_test.go") ? byId("go-testing") : null;
  if (lang === "rs") return byId("rust");
  return PRECEDENCE[lang].map(byId).find((r) => r.uses.test(text)) ?? null;
}

export function extractTestUnits(file, text) {
  const lang = LANGUAGE_BY_EXT[extname(file)];
  const row = lang ? rowFor(lang, file, text) : null;
  if (!row) return [];
  const src = { ...prepare(text, lang), fileName: file.split("/").pop() };
  if (lang === "js") src.importedAssert = importedAssertCall(text);
  const raws = { js: () => jsUnits(src, row), py: () => pyUnits(src), go: () => goUnits(src),
    rs: () => attributedUnits(src, row), cs: () => attributedUnits(src, row), java: () => attributedUnits(src, row) }[lang]();
  return assemble(src, raws);
}

// ---- tautologies: an assertion that cannot fail ----

const EQUALITY_CALLS = [
  /(?<![\w$])assert(?:\.\w+)*\.(?:equal|equals|strictEqual|deepEqual|deepStrictEqual|is)\s*\(/g,
  /(?<![\w$])self\.assert(?:Equal|Is)\s*\(/g,
  /(?<![\w$])assert(?:Equals|Same)\s*\(/g,
  /(?<![\w$])Assert\.(?:Equal|AreEqual|Same|AreSame)\s*\(/g,
  /(?<![\w$])(?:assert|require)\.(?:Equal|EqualValues|Exactly|Same)\s*\(/g,
  /(?<!\w)assert_eq!\s*\(/g,
];
const TRUTH_CALL = /(?<![\w$])(?:assert(?:\.(?:ok|isTrue|True))?|self\.assertTrue|assertTrue|Assert\.(?:True|IsTrue)|assert!)\s*\(\s*(?:t\s*,\s*)?(?:true|True)\s*[,)]/g;
const TRUTH_STATEMENT = /^\s*assert\s+True\b/;
const PY_ASSERT_STATEMENT = /^\s*assert\s+(.+?)\s*$/;
const squash = (s) => s.replace(/\s+/g, "");

// Walks source text outside string literals, reporting each character with its bracket depth.
function scanTop(text, from, visit) {
  let depth = 0, quote = null;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = null; continue; }
    if (c === "'" || c === "\"" || c === "`") quote = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    if (visit(i, depth) === false) return;
  }
}

function topLevelSplit(text, separator) {
  const parts = [];
  let from = 0, skipUntil = 0;
  scanTop(text, 0, (i, depth) => {
    if (i >= skipUntil && depth === 0 && text.startsWith(separator, i)) { parts.push(text.slice(from, i)); from = i + separator.length; skipUntil = from; }
  });
  parts.push(text.slice(from));
  return parts;
}

function callArgs(line, open) {
  let close = -1;
  scanTop(line, open, (i, depth) => { if (depth === 0 && i > open) { close = i; return false; } return true; });
  return close < 0 ? null : { args: topLevelSplit(line.slice(open + 1, close), ","), close };
}

const QUOTED_STRING = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
const CALL_EXPRESSION = /[\w$)\]]\s*\(/;
const hasCall = (operand) => CALL_EXPRESSION.test(operand.replace(QUOTED_STRING, '""'));
// Two identical operands cannot differ only while neither calls anything: `equal(f(x), f(x))` is a determinism check.
const sameText = (a, b) => a !== undefined && b !== undefined && squash(a) !== "" && squash(a) === squash(b) && !hasCall(a);

// Whether every assertion on a source line is an equality of identical call-free text or a truth of the literal true.
export function isTautology(line) {
  const verdicts = [];
  for (const re of EQUALITY_CALLS) {
    for (const m of line.matchAll(re)) {
      const call = callArgs(line, m.index + m[0].length - 1);
      if (!call) continue;
      const [a, b] = call.args[0]?.trim() === "t" ? call.args.slice(1) : call.args;
      verdicts.push(sameText(a, b));
    }
  }
  for (const m of line.matchAll(/(?<![\w$])expect\s*\(/g)) {
    const subject = callArgs(line, m.index + m[0].length - 1);
    const matcher = subject && /^\s*\.\s*(?:toBe|toEqual|toStrictEqual)\s*\(/.exec(line.slice(subject.close + 1));
    const expected = matcher && callArgs(line, subject.close + 1 + matcher[0].length - 1);
    if (expected) verdicts.push(sameText(subject.args[0], expected.args[0]));
  }
  for (const _ of line.matchAll(TRUTH_CALL)) verdicts.push(true);
  if (TRUTH_STATEMENT.test(line)) verdicts.push(true);
  const statement = PY_ASSERT_STATEMENT.exec(line);
  if (statement && !TRUTH_STATEMENT.test(line)) {
    const sides = topLevelSplit(topLevelSplit(statement[1], ",")[0], "==");
    if (sides.length === 2) verdicts.push(sameText(sides[0], sides[1]));
  }
  return verdicts.length > 0 && verdicts.every(Boolean);
}


// ---- subjects: the source symbols and files a test reaches ----

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const wordRegex = (name, flags = "") => new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`, flags);
const mentions = (text, name) => wordRegex(name).test(text);
const TS_EXTS = [".ts", ".tsx", ".mts", ".cts"];
const JS_EXTS = [".js", ".mjs", ".cjs", ".jsx"];
const JS_IMPORT = /import\s+(?:type\s+)?([^'";]*?)\s+from\s*["']([^"']+)["']/g;
const JS_REQUIRE = /(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\(\s*["']([^"']+)["']\s*\)/g;
const JS_NAMESPACE = /import\s+(?:type\s+)?\*\s+as\s+([\w$]+)\s+from\s*["']([^"']+)["']/g;
const JS_WHOLE_MODULE = /(?:const|let|var)\s+([\w$]+)\s*=\s*(?:await\s+)?(?:require|import)\(\s*["']([^"']+)["']\s*\)/g;
const JS_DESTRUCTURED_IMPORT = /(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:await\s+)?import\(\s*["']([^"']+)["']\s*\)/g;
const JS_REEXPORT_NAMED = /export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
const JS_REEXPORT_NAMESPACE = /export\s+\*\s+as\s+([\w$]+)\s+from\s*["']([^"']+)["']/g;
const JS_REEXPORT_STAR = /export\s+\*\s+from\s*["']([^"']+)["']|module\.exports\s*=\s*require\(\s*["']([^"']+)["']\s*\)/g;
const JS_INLINE_LOAD = /(?<![\w$.])(?:require|import)\(\s*["']([^"']+)["']\s*\)/g;
const PY_PLAIN_IMPORT = /^[ \t]*import\s+([\w.]+)(?:\s+as\s+(\w+))?[ \t]*$/gm;
const PY_IMPORT = /^[ \t]*from\s+(\.*[\w.]*)\s+import\s+(\([^)]*\)|[^\n#]+)/gm;
const JAVA_PACKAGE = /^\s*package\s+([\w.]+)\s*;/m;
const JAVA_STATIC_IMPORT = /^\s*import\s+static\s+([\w.]+)\.(\w+|\*)\s*;/gm;
const JAVA_IMPORT = /^\s*import\s+([\w.]+)\.(\w+)\s*;/gm;
const JAVA_WILDCARD_IMPORT = /^\s*import\s+(?!static\b)([\w.]+)\.\*\s*;/gm;
const JAVA_FRAMEWORK_PACKAGE = /^(?:javax?|org\.junit|org\.mockito|org\.hamcrest|org\.opentest4j)(?:\.|$)/;
const JAVA_LANG_CLASSES = new Set(["String", "StringBuilder", "Math", "Integer", "Long", "Short", "Byte", "Double", "Float", "Boolean", "Character", "Number", "System", "Thread", "Object", "Class", "Runtime", "Enum"]);
const JAVA_CLASS = /\b(?:class|interface|enum|record)\s+(\w+)/g;
const DOTNET_USING = /^\s*using\s+([\w.]+)\s*;/gm;
const DOTNET_NAMESPACE = /^\s*namespace\s+([\w.]+)/gm;
const DOTNET_TYPE = /\b(?:class|record|struct|interface|enum)\s+(\w+)/g;
const GO_DECLARATION = /^(?:func|type|var|const)\s+([A-Za-z_]\w*)/gm;
const GO_FUNCTION = /^func\s+([A-Za-z_]\w*)\s*[(\[]/gm;
const GO_METHOD = /^func\s+\(\s*(?:\w+\s+)?\*?\s*[A-Za-z_]\w*(?:\[[^\]]*\])?\s*\)\s*([A-Za-z_]\w*)\s*[(\[]/gm;
const GO_GROUP_OPEN = /^(?:var|const|type)\s*\(\s*$/;
const RUST_TEST_MODULE = /#\[cfg\(test\)\]\s*(?:#\[[^\]]*\]\s*)*(?:pub\s+)?mod\s+\w+\s*\{/g;
const RUST_USE = /^\s*(?:pub\s+)?use\s+([\w:]+)::(\{[^}]*\}|\w+(?:\s+as\s+\w+)?|\*)\s*;/gm;
const RUST_MOD = /^\s*(?:pub\s+)?mod\s+(\w+)\s*;/gm;
const RUST_STD_CRATES = new Set(["std", "core", "alloc"]);
const RUST_LOCAL_ROOTS = new Set(["crate", "super", "self"]);
const RUST_DECLARATION = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:const|async|unsafe)\s+)*(?:fn|struct|enum|static(?:\s+mut)?|const)\s+(\w+)/gm;
const SUBPROCESS_CALL = /(?<![\w$.])(?:spawn|spawnSync|execFile|execFileSync|fork|exec|execSync)\s*\(|\b(?:child_process|cp)\.(?:spawn|spawnSync|execFile|execFileSync|fork|exec|execSync)\s*\(|\bsubprocess\.(?:run|Popen|check_output|call)\s*\(/;
const STRING_TOKEN = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'/g;
const MAX_PATH_LITERAL = 200;

const isSource = (f) => testFileClass(f) === null;
const lastSegment = (path) => path.slice(path.lastIndexOf("/") + 1);

// What one scan learns about its tracked-file list once, so a specifier never walks the whole list: the sorted paths grouped by file name (a path that ends in another shares its file name), the set of paths, and the targets already resolved. Keyed on the list itself; a list that has grown or shrunk since is indexed again.
const fileIndexes = new WeakMap();
function fileIndex(files) {
  const known = fileIndexes.get(files);
  if (known?.count === files.length) return known;
  const sorted = [...files].sort(byText);
  const byName = new Map();
  for (const f of sorted) {
    const name = lastSegment(f);
    if (byName.has(name)) byName.get(name).push(f);
    else byName.set(name, [f]);
  }
  const index = { count: files.length, tracked: new Set(sorted), byName, targets: new Map() };
  fileIndexes.set(files, index);
  return index;
}

const tail = (files, path) => (fileIndex(files).byName.get(lastSegment(path)) ?? []).filter((f) => f === path || f.endsWith(`/${path}`));

// A resolution that depends only on the specifier, the importing directory and the importing file's extension is computed once per scan.
function resolvedOnce(ctx, key, resolve) {
  const { targets } = fileIndex(ctx.files);
  if (!targets.has(key)) targets.set(key, resolve());
  return targets.get(key);
}

function jsFamilies(file) {
  return TS_EXTS.includes(extname(file)) ? [TS_EXTS, JS_EXTS] : [JS_EXTS, TS_EXTS];
}

function resolveRelative(file, spec, tracked, accept = isSource) {
  const base = posix.join(posix.dirname(file), spec);
  const tries = [base, ...jsFamilies(file).flat().map((e) => base + e), ...jsFamilies(file).flat().map((e) => `${base}/index${e}`)];
  return tries.find((t) => tracked.has(t) && accept(t)) ?? null;
}

// Every named, default or destructured-require binding of a JS file: the module specifier, the exported name and the local name.
function jsImports(text) {
  const found = [];
  const add = (spec, symbol, local) => found.push({ spec, symbol, local });
  for (const [, clause, spec] of text.matchAll(JS_IMPORT)) {
    const braces = /\{([^}]*)\}/.exec(clause);
    const lead = clause.slice(0, braces ? braces.index : undefined).replace(/,\s*$/, "").trim();
    if (/^[A-Za-z_$][\w$]*$/.test(lead)) add(spec, "default", lead);
    for (const item of (braces?.[1] ?? "").split(",")) {
      const m = /^\s*(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(item);
      if (m) add(spec, m[1], m[2] ?? m[1]);
    }
  }
  for (const [, names, spec] of text.matchAll(JS_REQUIRE)) {
    for (const item of names.split(",")) {
      const m = /^\s*([\w$]+)(?:\s*:\s*([\w$]+))?\s*$/.exec(item);
      if (m) add(spec, m[1], m[2] ?? m[1]);
    }
  }
  return found;
}

// The locals of a JS test file bound to a source module without a named static import (namespace import, whole-module require or dynamic import, destructured dynamic import), which the test reaches without naming the module's symbols. A destructured require is a named binding already.
function wholeModuleLocals(file, text, tracked) {
  const bound = [
    ...[...text.matchAll(JS_NAMESPACE), ...text.matchAll(JS_WHOLE_MODULE)].map(([, local, spec]) => ({ locals: [local], spec })),
    ...[...text.matchAll(JS_DESTRUCTURED_IMPORT)].map(([, names, spec]) => ({ locals: names.split(",").map((item) => /([\w$]+)\s*$/.exec(item)?.[1]).filter(Boolean), spec })),
  ];
  return bound.filter(({ spec }) => spec.startsWith(".") && resolveRelative(file, spec, tracked)).flatMap(({ locals }) => locals);
}

function loadsSourceInline(file, body, tracked) {
  return [...body.matchAll(JS_INLINE_LOAD)].some(([, spec]) => spec.startsWith(".") && resolveRelative(file, spec, tracked));
}

function jsBindings(file, text, tracked) {
  return jsImports(text).flatMap(({ spec, symbol, local }) => {
    const target = spec.startsWith(".") ? resolveRelative(file, spec, tracked) : null;
    return target ? [{ file: target, symbol, local }] : [];
  });
}

function pyRelativeCandidates(file, mod) {
  const dots = /^\.*/.exec(mod)[0].length;
  const path = mod.slice(dots).split(".").filter(Boolean).join("/");
  if (!dots || !path) return [];
  let dir = posix.dirname(file);
  for (let i = 1; i < dots; i++) dir = posix.dirname(dir);
  return [`${path}.py`, `${path}/__init__.py`].map((c) => posix.join(dir, c));
}

function pyModuleFile(file, mod, files) {
  const dots = /^\.*/.exec(mod)[0].length;
  const path = mod.slice(dots).split(".").filter(Boolean).join("/");
  if (!path) return null;
  if (dots) return pyRelativeCandidates(file, mod).find((c) => fileIndex(files).tracked.has(c) && isSource(c)) ?? null;
  const candidates = [`${path}.py`, `${path}/__init__.py`];
  return candidates.flatMap((c) => tail(files, c)).find(isSource) ?? null;
}

function pyBindings(file, text, files) {
  const found = [];
  for (const [, mod, names] of text.matchAll(PY_IMPORT)) {
    const target = pyModuleFile(file, mod, files);
    if (!target) continue;
    for (const item of names.replace(/[()]/g, "").split(",")) {
      const m = /^\s*(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(item);
      if (m) found.push({ file: target, symbol: m[1], local: m[2] ?? m[1] });
    }
  }
  return found;
}

// ---- helpers a test reaches: a call the test file's own text cannot show asserts or not ----

const JS_FRAMEWORK_PACKAGE = /^(?:vitest|mocha|chai|sinon|jest|@jest\/globals)$/;
const ALIAS_PREFIX = /^(?:[@~]\/|#\/?)/;
const DEFAULT_EXPORT_NAME = [
  /export\s+default\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/,
  /export\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/m,
  /module\.exports\s*=\s*(?:async\s+)?(?:function\s*\*?\s*)?([A-Za-z_$][\w$]*)\s*[;(]/,
];

// Where a JS module specifier leads, as { source, testSide, unreadable }: a tracked source file, a test-side module, or a package or alias no tracked file backs (unreadable). Null for what no helper comes from: a node builtin, a test framework, a relative path nothing tracked backs.
const jsTarget = (file, spec, ctx) => resolvedOnce(ctx, `js\0${extname(file)}\0${posix.dirname(file)}\0${spec}`, () => resolveJsTarget(file, spec, ctx));

function resolveJsTarget(file, spec, ctx) {
  if (spec.startsWith(".")) {
    const source = resolveRelative(file, spec, ctx.tracked);
    const joined = posix.join(posix.dirname(file), spec);
    const testSide = !source && Boolean(resolveRelative(file, spec, ctx.tracked, (t) => !isSource(t)) || testFileClass(joined) || testFileClass(joined + extname(file)));
    return source || testSide ? { source, testSide, unreadable: false } : null;
  }
  if (isBuiltin(spec) || JS_FRAMEWORK_PACKAGE.test(spec)) return null;
  const base = spec.replace(ALIAS_PREFIX, "");
  const hit = [base, ...jsFamilies(file).flat().flatMap((e) => [base + e, `${base}/index${e}`])].flatMap((c) => tail(ctx.files, c))[0];
  return hit ? { source: isSource(hit) ? hit : null, testSide: !isSource(hit), unreadable: false } : { source: null, testSide: false, unreadable: true };
}

// Where a Python module leads, absolute or relative: a tracked source file or a tracked test-side module. Null for the standard library and installed packages.
const pyTarget = (file, mod, ctx) => resolvedOnce(ctx, `py\0${posix.dirname(file)}\0${mod}`, () => resolvePyTarget(file, mod, ctx));

function resolvePyTarget(file, mod, ctx) {
  const dots = /^\.*/.exec(mod)[0].length;
  const path = mod.slice(dots).split(".").filter(Boolean).join("/");
  if (!path) return null;
  const source = pyModuleFile(file, mod, ctx.files);
  const candidates = dots ? pyRelativeCandidates(file, mod) : [`${path}.py`, `${path}/__init__.py`];
  const testSide = !source && (dots ? candidates.some((c) => ctx.tracked.has(c) || testFileClass(c)) : candidates.some((c) => tail(ctx.files, c).length > 0));
  return source || testSide ? { source, testSide, unreadable: false } : null;
}

const fileTarget = (target) => ({ source: target && isSource(target) ? target : null, testSide: Boolean(target) && !isSource(target), unreadable: !target });

function jsHelperBindings(file, text, ctx) {
  const out = [];
  const add = (spec, local, symbol, member) => {
    const target = jsTarget(file, spec, ctx);
    if (target) out.push({ local, symbol, member, ...target });
  };
  for (const { spec, symbol, local } of jsImports(text)) add(spec, local, symbol, false);
  for (const [, local, spec] of [...text.matchAll(JS_NAMESPACE), ...text.matchAll(JS_WHOLE_MODULE)]) add(spec, local, null, true);
  for (const [, names, spec] of text.matchAll(JS_DESTRUCTURED_IMPORT)) {
    for (const item of names.split(",")) {
      const m = /^\s*([\w$]+)(?:\s*:\s*([\w$]+))?\s*$/.exec(item);
      if (m) add(spec, m[2] ?? m[1], m[1], false);
    }
  }
  return out;
}

// `from pkg import helpers` binds a submodule when `pkg/helpers.py` is tracked, so a call through it is a member call on that module.
function pyHelperBindings(file, text, ctx) {
  const out = [];
  for (const [, mod, names] of text.matchAll(PY_IMPORT)) {
    const target = pyTarget(file, mod, ctx);
    for (const item of names.replace(/[()]/g, "").split(",")) {
      const m = /^\s*(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(item);
      if (!m) continue;
      const submodule = pyTarget(file, mod.endsWith(".") ? mod + m[1] : `${mod}.${m[1]}`, ctx);
      if (submodule) out.push({ local: m[2] ?? m[1], symbol: null, member: true, ...submodule });
      else if (target) out.push({ local: m[2] ?? m[1], symbol: m[1], member: false, ...target });
    }
  }
  for (const [, mod, alias] of text.matchAll(PY_PLAIN_IMPORT)) {
    const target = alias || !mod.includes(".") ? pyTarget(file, mod, ctx) : null;
    if (target) out.push({ local: alias ?? mod, symbol: null, member: true, ...target });
  }
  return out;
}

// Every package-level function and every method another file of the Go package declares: a test-side one is a helper the sweep never reads. A method is called on a value, so it binds by its name after a dot.
function goHelperBindings(file, ctx) {
  return ctx.files.filter((f) => f !== file && f.endsWith(".go") && posix.dirname(f) === posix.dirname(file)).flatMap((f) => {
    const text = ctx.read(f) ?? "";
    const methods = [...new Set([...text.matchAll(GO_METHOD)].map((m) => m[1]))];
    return [...[...text.matchAll(GO_FUNCTION)].map((m) => ({ local: m[1], symbol: m[1], member: false, ...fileTarget(f) })),
      ...methods.map((name) => ({ local: name, symbol: name, member: false, method: true, ...fileTarget(f) }))];
  });
}

const methodNames = (text, lang) => [...new Set(definitionSpans(prepare(text, lang)).map((s) => s.name))];

function javaHelperBindings(file, text, ctx) {
  const out = [];
  for (const [, owner, name] of text.matchAll(JAVA_STATIC_IMPORT)) {
    const target = tail(ctx.files, `${owner.replaceAll(".", "/")}.java`)[0];
    if (!target && /^javax?\./.test(owner)) continue;
    for (const symbol of name === "*" ? (target ? methodNames(ctx.read(target) ?? "", "java") : []) : [name]) out.push({ local: symbol, symbol, member: false, ...fileTarget(target) });
  }
  const tracked = javaBindings(file, text, ctx.files, () => true);
  for (const b of tracked) out.push({ local: b.local, symbol: null, member: true, ...fileTarget(b.file) });
  for (const [, pkg, name] of text.matchAll(JAVA_IMPORT)) {
    if (!JAVA_FRAMEWORK_PACKAGE.test(pkg) && !tracked.some((b) => b.local === name)) out.push({ local: name, symbol: null, member: true, ...fileTarget(undefined) });
  }
  const wildcards = [];
  for (const [, pkg] of text.matchAll(JAVA_WILDCARD_IMPORT)) {
    if (JAVA_FRAMEWORK_PACKAGE.test(pkg)) continue;
    const classes = javaPackageFiles(pkg, ctx);
    if (classes.length) for (const f of classes) out.push({ local: posix.basename(f, ".java"), symbol: null, member: true, ...fileTarget(f) });
    else wildcards.push(pkg);
  }
  if (wildcards.length) {
    const known = new Set([...JAVA_LANG_CLASSES, ...out.map((b) => b.local), ...[...text.matchAll(JAVA_CLASS)].map((m) => m[1])]);
    out.push({ local: `${wildcards[0]}.*`, any: true, known, ...fileTarget(undefined) });
  }
  return out;
}

// The tracked Java files whose directory is the package's, wherever the source root sits.
function javaPackageFiles(pkg, ctx) {
  const dir = pkg.replaceAll(".", "/");
  return resolvedOnce(ctx, `java\0${dir}`, () => ctx.files.filter((f) => f.endsWith(".java") && (posix.dirname(f) === dir || posix.dirname(f).endsWith(`/${dir}`))));
}

function rustModuleFile(file, name, ctx) {
  const own = [posix.join(posix.dirname(file), `${name}.rs`), posix.join(posix.dirname(file), name, "mod.rs")].find((c) => ctx.tracked.has(c));
  return own ?? [`${name}.rs`, `${name}/mod.rs`].flatMap((c) => tail(ctx.files, c))[0] ?? null;
}

function rustHelperBindings(file, text, ctx) {
  const out = [];
  const declared = new Set([...text.matchAll(RUST_MOD)].map((m) => m[1]));
  for (const name of declared) {
    const target = rustModuleFile(file, name, ctx);
    if (target) out.push({ local: name, symbol: null, member: true, sep: "::", ...fileTarget(target) });
  }
  for (const [, path, item] of text.matchAll(RUST_USE)) {
    const segments = path.split("::");
    if (RUST_STD_CRATES.has(segments[0])) continue;
    const owner = segments.filter((s) => !RUST_LOCAL_ROOTS.has(s)).at(-1);
    const target = owner ? rustModuleFile(file, owner, ctx) : null;
    if (!target && (RUST_LOCAL_ROOTS.has(segments[0]) || declared.has(segments[0]))) continue;
    const items = item === "*" ? (target ? methodNames(ctx.read(target) ?? "", "rs").map((n) => [n, n]) : [])
      : item.replace(/[{}]/g, "").split(",").flatMap((i) => { const m = /^\s*(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(i); return m && m[1] !== "self" ? [[m[1], m[2] ?? m[1]]] : []; });
    for (const [symbol, local] of items) out.push({ local, symbol, member: false, sep: "::", ...fileTarget(target) });
  }
  return out;
}

function helperBindingsFor(lang, file, text, ctx) {
  switch (lang) {
    case "js": return jsHelperBindings(file, text, ctx);
    case "py": return pyHelperBindings(file, text, ctx);
    case "go": return goHelperBindings(file, ctx);
    case "java": return javaHelperBindings(file, text, ctx);
    case "rs": return rustHelperBindings(file, text, ctx);
    default: return [];
  }
}

// What a source file's text yields, kept for every test file of a scan that reaches it: one reader is one scan.
const sourceInfoCaches = new WeakMap();
function sourceInfos(read) {
  if (!sourceInfoCaches.has(read)) sourceInfoCaches.set(read, new Map());
  return sourceInfoCaches.get(read);
}

function sourceInfo(target, ctx) {
  const key = `${target}\0${ctx.row.id}`;
  if (!ctx.cache.has(key)) {
    const text = ctx.read(target);
    const lang = LANGUAGE_BY_EXT[extname(target)];
    const src = text == null || !lang ? null : { ...prepare(text, lang), importedAssert: lang === "js" ? importedAssertCall(text) : null };
    ctx.cache.set(key, src && { text, lang, masked: src.masked, spans: spansOf(src), asserting: assertingHelpers(src, ctx.row, new Set()), defined: new Set(spansOf(src).map((s) => s.name)), fileAsserts: assertsIn(src, ctx.row, src.masked) });
  }
  return ctx.cache.get(key);
}

// The modules a source file takes `name` from instead of defining it: named and star re-exports, and an import it passes on.
function forwardsOf(info, name) {
  info.forwards ??= forwardsByKind(info);
  const { reexports, stars, namespaces, imports } = info.forwards;
  return [...(reexports.get(name) ?? []), ...stars.map((spec) => ({ spec, symbol: name })), ...(namespaces.get(name) ?? []), ...(imports.get(name) ?? [])];
}

// Every forward of a source file in the order `forwardsOf` lists them, parsed once: each kept under the name it exports or binds.
function forwardsByKind(info) {
  const forwards = { reexports: new Map(), stars: [], namespaces: new Map(), imports: new Map() };
  const add = (kind, name, forward) => forwards[kind].set(name, [...(forwards[kind].get(name) ?? []), forward]);
  if (info.lang === "js") {
    for (const [, clause, spec] of info.text.matchAll(JS_REEXPORT_NAMED)) {
      for (const item of clause.split(",")) {
        const m = /^\s*(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(item);
        if (m) add("reexports", m[2] ?? m[1], { spec, symbol: m[1] });
      }
    }
    for (const [, star, whole] of info.text.matchAll(JS_REEXPORT_STAR)) forwards.stars.push(star ?? whole);
    for (const [, namespace, spec] of info.text.matchAll(JS_REEXPORT_NAMESPACE)) add("namespaces", namespace, { spec, symbol: "*" });
    for (const i of jsImports(info.text)) add("imports", i.local, { spec: i.spec, symbol: i.symbol });
  } else if (info.lang === "py") {
    for (const [, mod, names] of info.text.matchAll(PY_IMPORT)) {
      for (const item of names.replace(/[()]/g, "").split(",")) {
        const m = /^\s*(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(item);
        if (m) add("imports", m[2] ?? m[1], { spec: mod, symbol: m[1] });
      }
    }
  }
  return forwards;
}

// Every module a source file takes names from instead of defining them, whichever name: all its forwards, the star ones as the whole module.
function allForwards(info) {
  info.forwards ??= forwardsByKind(info);
  const { reexports, stars, namespaces, imports } = info.forwards;
  return [...[...reexports.values()].flat(), ...stars.map((spec) => ({ spec, symbol: "*" })), ...[...namespaces.values()].flat(), ...[...imports.values()].flat()];
}

// The text a source file declares `name` with when it is no function the sweep reads: a constant or a module-level name bound to an expression, which may be an import passed on.
const ALIAS_DECLARATION = {
  js: (name) => new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+${escapeRegExp(name)}\\s*(?::[^=]+)?=\\s*([^;\\n]*)`),
  py: (name) => new RegExp(`^${escapeRegExp(name)}\\s*=\\s*(.*)$`, "m"),
};

// The bodies of a source file's function `name`, as masked text for what it names and raw text for the specifiers it loads.
function bodiesOf(info, name) {
  const spans = (info.spansByName ??= Map.groupBy(info.spans, (s) => s.name)).get(name) ?? [];
  if (spans.length) return spans.map((s) => ({ masked: info.masked.slice(s.from, s.to), raw: info.text.slice(s.from, s.to) }));
  const alias = ALIAS_DECLARATION[info.lang]?.(name).exec(info.masked);
  return alias ? [{ masked: alias[1], raw: info.text.slice(alias.index, alias.index + alias[0].length) }] : [];
}

const recognisedBy = (row) => (call) => row.assertion.test(call) || (row.mock?.test(call) ?? false);

// A source file's own imports and sibling declarations, and what each of its functions does with them, read again when the tracked-file list has changed since.
function bindingsOf(target, info, ctx) {
  const index = fileIndex(ctx.files);
  if (info.bindingsIndex !== index) { info.bindings = helperBindingsFor(info.lang, target, info.text, ctx); info.bindingsIndex = index; info.facts = new Map(); }
  return info.bindings;
}

// What the bodies of a source file's function `name` use: each import or module loaded in place with the member used, and the functions of the same file they name.
function factsOf(target, info, name, ctx) {
  const bindings = bindingsOf(target, info, ctx);
  if (info.facts.has(name)) return info.facts.get(name);
  const recognised = recognisedBy(ctx.row);
  const facts = { uses: [], locals: new Set() };
  for (const { masked, raw } of bodiesOf(info, name)) {
    for (const b of bindings) for (const use of bindingUses(b, masked, recognised)) facts.uses.push({ target: b, use });
    for (const load of inlineLoads(target, raw, ctx)) facts.uses.push({ target: load.target, use: load.member });
    for (const id of identifiers(masked)) if (info.defined.has(id)) facts.locals.add(id);
  }
  info.facts.set(name, facts);
  return facts;
}

// Whether the body of `name`, or of a function of the same file it names, uses an import that may assert: the call that leaves the file is where a helper of a source module reaches an assertion the test never sees.
function bodyReaches(target, info, name, ctx, seen) {
  const done = new Set(), todo = [name];
  while (todo.length) {
    const next = todo.pop();
    if (done.has(next)) continue;
    done.add(next);
    const { uses, locals } = factsOf(target, info, next, ctx);
    if (uses.some((u) => reaches(u.target, u.use, ctx, seen))) return true;
    todo.push(...locals);
  }
  return false;
}

// Whether a use of a tracked source file's export `name` (or "*", any of them) may assert: its body does, it forwards to or calls into a module that may, or the file asserts somewhere and `name` has no body the sweep can read. A name met again on the way is a cycle and adds nothing.
function exportReaches(target, name, ctx, seen) {
  const key = `${target}\0${name}`;
  if (seen.has(key)) return false;
  seen.add(key);
  const info = sourceInfo(target, ctx);
  if (!info) return true;
  const resolve = info.lang === "py" ? pyTarget : jsTarget;
  const through = (f) => { const next = resolve(target, f.spec, ctx); return next && reaches(next, f.symbol, ctx, seen); };
  if (name === "*") return info.fileAsserts || allForwards(info).some(through) || bodyReachesAny(target, info, ctx, seen);
  const own = name === "default" ? DEFAULT_EXPORT_NAME.map((re) => re.exec(info.text)?.[1]).find(Boolean) ?? name : name;
  if (info.asserting.has(name) || info.asserting.has(own)) return true;
  if (forwardsOf(info, own).some(through) || bodyReaches(target, info, own, ctx, seen)) return true;
  return info.fileAsserts && !info.defined.has(own);
}

// Whether any function of a source file uses an import that may assert.
function bodyReachesAny(target, info, ctx, seen) {
  return [...info.defined].some((name) => bodyReaches(target, info, name, ctx, seen));
}

const reaches = (target, name, ctx, seen) => target.testSide || target.unreadable || (Boolean(target.source) && exportReaches(target.source, name, ctx, seen));

// A whole query from a test file, answered once per scan for each export it asks about: the visited set only cuts cycles, so a query that starts fresh gives the same answer every time.
const reachesOnce = (target, name, ctx) => (target.source
  ? resolvedOnce(ctx, `reach\0${ctx.row.id}\0${target.source}\0${name}`, () => reaches(target, name, ctx, new Set()))
  : reaches(target, name, ctx, new Set()));

// How a text uses a binding: the members it reads through it, "*" for the whole of it (passed on, aliased or indexed by a computed key), and nothing when it never names it. A call the language row recognises as an assertion is no use. A direct call and a mention that is not one count alike: a callee the sweep cannot follow may be the one that asserts.
function bindingUses(b, text, recognised) {
  if (b.any) return anyQualifiedCall(b, text, recognised) ? ["*"] : [];
  if (!text.includes(b.local)) return [];
  const local = escapeRegExp(b.local), sep = escapeRegExp(b.sep ?? ".");
  if (b.method) return (b.methodCall ??= new RegExp(`(?<!(?:^|[^\\w$])[tb])\\.\\s*${local}\\s*\\(`)).test(text) ? [b.symbol] : [];
  b.mention ??= new RegExp(`(?<![\\w$.${b.sep ? ":" : ""}])${local}(?![\\w$])`, "g");
  b.chain ??= new RegExp(`((?:\\??${sep}[\\w$]+)*)\\s*\\(`, "y");
  b.read ??= new RegExp(`\\s*\\??${sep}\\s*([\\w$]+)`, "y");
  b.index ??= /\s*\??\.?\s*\[\s*(?:["']([\w$]+)["']\s*\])?/y;
  const members = new Set();
  for (const m of text.matchAll(b.mention)) {
    const end = m.index + m[0].length;
    b.chain.lastIndex = end;
    const call = b.chain.exec(text);
    const parts = call ? call[1].replaceAll("?", "").split(b.sep ?? ".").filter(Boolean) : [];
    if (call && recognised(`${b.local}${parts.map((p) => `${b.sep ?? "."}${p}`).join("")}(`)) continue;
    if (!b.member) members.add(b.symbol);
    else if (call) members.add(parts[0] ?? "default");
    else {
      b.read.lastIndex = end;
      b.index.lastIndex = end;
      members.add((b.read.exec(text) ?? b.index.exec(text))?.[1] ?? "*");
    }
  }
  return [...members];
}

// Every `Name.member(` call in a text that no binding of the file and no class it declares accounts for: the calls a wildcard import of a package the sweep cannot read may stand for.
const QUALIFIED_CALL = /(?<![\w$.])([A-Z][\w$]*)\.[\w$]+\s*\(/g;
const anyQualifiedCall = (b, text, recognised) => [...text.matchAll(QUALIFIED_CALL)].some((m) => !b.known.has(m[1]) && !recognised(m[0]));

// A module loaded in place, not bound to a name: `require("./g").inner(v)`, `(await import("./g")).inner`. One bound to a name is read through that binding.
const INLINE_LOAD_USE = /(?<![\w$.])(?:require|import)\(\s*["']([^"']+)["']\s*\)\)?(?:\s*\.\s*([\w$]+))?/g;
function inlineLoads(file, text, ctx) {
  const loads = [];
  for (const m of text.matchAll(INLINE_LOAD_USE)) {
    if (/=\s*(?:await\s+)?\(?\s*$/.test(text.slice(Math.max(0, m.index - 40), m.index))) continue;
    const target = jsTarget(file, m[1], ctx);
    if (target) loads.push({ spec: m[1], member: m[2] ?? "*", target });
  }
  return loads;
}

// A Rust call through a path with no `use`: `super::helpers::run_case(1)`. The module that path names is the one the call reaches; a path that names no module file stands for this file or its parent, which the sweep reads only when it declares the function.
const RUST_INLINE_PATH = /(?<![\w:])(?:crate|super|self)((?:::[A-Za-z_]\w*)*)::([A-Za-z_]\w*)\s*\(/g;
function rustInlinePaths(file, maskedText, text, ctx) {
  const reached = [];
  for (const m of maskedText.matchAll(RUST_INLINE_PATH)) {
    const owner = m[1].split("::").filter((p) => p && !RUST_LOCAL_ROOTS.has(p)).at(-1);
    const target = owner ? rustModuleFile(file, owner, ctx) : null;
    const known = target ? fileTarget(target) : methodNames(text, "rs").includes(m[2]) ? null : fileTarget(null);
    if (known && reachesOnce(known, m[2], ctx)) reached.push(`${owner ? `${owner}::` : ""}${m[2]}`);
  }
  return reached;
}

function goDeclarations(text) {
  const names = [...text.matchAll(GO_DECLARATION)].map((m) => m[1]);
  let group = false;
  for (const line of text.split("\n")) {
    if (group && /^\)/.test(line)) group = false;
    const member = group ? /^\s+([A-Za-z_]\w*)/.exec(line) : null;
    if (member) names.push(member[1]);
    if (GO_GROUP_OPEN.test(line)) group = true;
  }
  return names;
}

function outsideTestModules(text) {
  let rest = "", from = 0, usesSuper = false;
  for (const m of text.matchAll(RUST_TEST_MODULE)) {
    if (m.index < from) continue;
    let depth = 0, end = m.index + m[0].length - 1;
    for (; end < text.length; end++) {
      if (text[end] === "{") depth++;
      else if (text[end] === "}" && --depth === 0) break;
    }
    usesSuper ||= /use\s+super::\*/.test(text.slice(m.index, end));
    rest += text.slice(from, m.index);
    from = end + 1;
  }
  return usesSuper ? rest + text.slice(from) : null;
}

function declaredBindings(files, read, accept, names) {
  return files.filter(accept).flatMap((f) => names(read(f) ?? "", f).map((symbol) => ({ file: f, symbol, local: symbol })));
}

function javaBindings(file, text, files, accept = isSource) {
  const found = [];
  for (const [, pkg, name] of text.matchAll(JAVA_IMPORT)) {
    const target = tail(files, `${pkg.replaceAll(".", "/")}/${name}.java`).find(accept);
    if (target) found.push({ file: target, symbol: name, local: name });
  }
  const pkg = JAVA_PACKAGE.exec(text)?.[1].replaceAll(".", "/");
  if (pkg) {
    for (const f of files) {
      if (f !== file && f.endsWith(".java") && accept(f) && (posix.dirname(f) === pkg || posix.dirname(f).endsWith(`/${pkg}`))) {
        found.push({ file: f, symbol: posix.basename(f, ".java"), local: posix.basename(f, ".java") });
      }
    }
  }
  return found;
}

function dotnetBindings(text, files, read) {
  const used = new Set([...text.matchAll(DOTNET_USING)].map((m) => m[1]));
  const inUsed = (src) => [...src.matchAll(DOTNET_NAMESPACE)].some((m) => used.has(m[1]));
  return declaredBindings(files, read, (f) => f.endsWith(".cs") && isSource(f) && inUsed(read(f) ?? ""),
    (src) => [...src.matchAll(DOTNET_TYPE)].map((m) => m[1]));
}

function bindingsFor(lang, file, text, { files, read }, tracked) {
  switch (lang) {
    case "js": return jsBindings(file, text, tracked);
    case "py": return pyBindings(file, text, files);
    case "go": return declaredBindings(files, read, (f) => f.endsWith(".go") && isSource(f) && posix.dirname(f) === posix.dirname(file), goDeclarations);
    case "rs": {
      const outside = outsideTestModules(text);
      return outside === null ? [] : [...outside.matchAll(RUST_DECLARATION)].map((m) => ({ file, symbol: m[1], local: m[1] }));
    }
    case "java": return javaBindings(file, text, files);
    case "cs": return dotnetBindings(text, files, read);
    default: return [];
  }
}

// String literals that name a tracked source file: as a path (beside the test, then from the repo root) or as a bare file name only one file carries.
function spawnedFiles(file, text, files, tracked) {
  const names = Map.groupBy(files.filter(isSource), (f) => posix.basename(f));
  const found = new Set();
  for (const m of text.matchAll(STRING_TOKEN)) {
    const value = m[1] ?? m[2];
    if (!value || value.length > MAX_PATH_LITERAL || /\s/.test(value)) continue;
    const hit = [posix.join(posix.dirname(file), value), posix.normalize(value)].find((p) => tracked.has(p) && isSource(p))
      ?? (names.get(value)?.length === 1 ? names.get(value)[0] : null);
    if (hit) found.add(hit);
  }
  return [...found].sort(byText);
}

export function resolveSubjects(file, text, units, { files, read }) {
  const lang = LANGUAGE_BY_EXT[extname(file)];
  const { tracked } = fileIndex(files);
  const bindings = lang ? bindingsFor(lang, file, text, { files, read }, tracked) : [];
  const fileSubjects = (lang === "js" || lang === "py") && SUBPROCESS_CALL.test(text) ? spawnedFiles(file, text, files, tracked) : [];
  const wholeModules = lang === "js" ? wholeModuleLocals(file, text, tracked) : [];
  const unresolved = (unit) => lang === "js" && (wholeModules.some((local) => mentions(unit.body, local)) || loadsSourceInline(file, unit.body, tracked));
  const ctx = { files, read, tracked, cache: sourceInfos(read) };
  const helperBindings = lang ? helperBindingsFor(lang, file, text, ctx) : [];
  // The helpers a unit uses whose body the sweep cannot read: the file's own helpers by name, and every import, alias, member, wildcard, qualified path or sibling declaration it uses that leads to a test-side module, an unreadable package or a source body that may assert, or that calls into one. A name nothing in the file binds is a language or framework built-in and is not followed.
  const unrecognizedHelpers = (unit) => {
    if (unit.kind !== "test") return unit.unknownHelpers;
    const row = byId(unit.framework);
    const rowCtx = { ...ctx, row };
    const called = new Set(unit.unknownHelpers);
    const frameworkNames = new Set([...(row.tests ?? []), ...(row.groups ?? [])]);
    const recognised = recognisedBy(row);
    const raw = unit.helperBody ? `${unit.body}\n${unit.helperBody}` : unit.body;
    const masked = unit.helperBody ? `${unit.maskedBody}\n${unit.maskedHelperBody}` : unit.maskedBody;
    for (const b of helperBindings) {
      if (frameworkNames.has(b.local) || (!b.any && !raw.includes(b.local))) continue;
      if (bindingUses(b, masked, recognised).some((use) => reachesOnce(b, use, rowCtx))) called.add(b.local);
    }
    if (lang === "js") {
      for (const load of inlineLoads(file, raw, ctx)) if (reachesOnce(load.target, load.member, rowCtx)) called.add(`${load.spec}.${load.member}`);
    }
    if (lang === "rs") {
      for (const fn of rustInlinePaths(file, masked, text, rowCtx)) called.add(fn);
    }
    return [...called];
  };
  return units.map((unit) => {
    const named = new Map();
    for (const b of bindings) if (mentions(unit.body, b.local)) named.set(`${b.file}#${b.symbol}`, { symbol: b.symbol, file: b.file });
    const subjects = [...named.values()].sort((a, b) => byText(a.file, b.file) || byText(a.symbol, b.symbol));
    return { ...unit, subjects, fileSubjects, unresolved: unresolved(unit), unknownHelpers: unrecognizedHelpers(unit) };
  });
}

const LOCAL_DECLARATIONS = {
  js: /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g,
  py: /^[ \t]*([A-Za-z_]\w*)\s*=(?!=)/gm,
  go: /^[ \t]*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:=/gm,
  rs: /\blet\s+(?:mut\s+)?([A-Za-z_]\w*)/g,
  java: /\bvar\s+(\w+)\s*=/g,
  cs: /\bvar\s+(\w+)\s*=/g,
};

// A unit's assertion lines with its own local variables blanked to `_` and whitespace removed, so two tests that assert the same thing compare equal.
export function normalizedAssertions(file, unit) {
  const declaration = LOCAL_DECLARATIONS[LANGUAGE_BY_EXT[extname(file)]];
  const locals = declaration ? [...unit.body.matchAll(declaration)].flatMap((m) => m[1].split(",").map((n) => n.trim())) : [];
  return unit.assertions.map((line) => locals.reduce((acc, name) => acc.replace(wordRegex(name, "g"), "_"), line).replace(/\s+/g, ""));
}
