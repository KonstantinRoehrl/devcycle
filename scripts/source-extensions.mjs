// Owns SOURCE_EXTENSIONS, the one set of source-code extensions, read by the hygiene sweep (languages
// its scanners did not read), its test-hygiene scanner, `plan-check.mjs`, `brief-completeness-check.mjs`
// and `blast-radius-check.mjs`. It imports nothing, so any of them can load it without an import cycle.

// General-purpose source languages only: no markup, data, lockfiles, images or docs.
export const SOURCE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".vue", ".svelte", ".py", ".go", ".rs", ".cs", ".vb",
  ".fs", ".java", ".kt", ".kts", ".scala", ".groovy", ".rb", ".php", ".swift", ".m", ".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh", ".mm", ".dart", ".lua", ".pl", ".r",
  ".jl", ".ex", ".exs", ".erl", ".hs", ".clj", ".sh", ".bash", ".ps1"]);
