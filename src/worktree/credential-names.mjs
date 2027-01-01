// Whether a path looks like it holds a credential, by its name and folders alone; the content is never read.
// The `secrets-config` risk signal owns the shared patterns; its figures are calibrated, so names it lacks are added here.
import { posix } from "node:path";
import { BUILTIN_SIGNALS } from "../../scripts/risk-signals.mjs";

const ANYWHERE = "**/";
const SIGNAL_MATCHERS = BUILTIN_SIGNALS.find((s) => s.id === "secrets-config").matchers
  .filter((m) => m.on === "path")
  .map(({ glob, notGlob }) => ({ glob: glob.replace(ANYWHERE, ""), notGlob: notGlob?.replace(ANYWHERE, "") }));

// Only a file format may follow the marker: any other suffix, as in `.env.example.local`, names a real override.
const TEMPLATE = /\.(example|sample|template|dist)(\.(env|json|ya?ml|toml|ini|conf|cfg|xml|properties|tfvars|pem|key|txt|md|js|ts|py|php))?$|^(example|sample|template|dist)\.env$/;
const PUBLIC_KEY = /\.pub$/;
const NAMES = new Set([".netrc", "_netrc", ".npmrc", ".pypirc", ".pgpass", ".htpasswd", ".git-credentials", ".dockercfg"]);
const NAME_PATTERNS = [/_(rsa|dsa|ecdsa|ed25519)$/, /\.(env|tfvars|ovpn|kdbx)$/, /\.tfstate(\.|$)/, /service[-_]?account.*\.json$/, /credential|secret|passw(or)?d/];
const FOLDERS = new Set([".ssh", ".aws", ".gnupg", "secrets", ".secrets", "credentials", ".credentials"]);

// A glob's leading `*` does not match a dot, so a hidden name is also tried without its dots and behind a letter.
const spellings = (name) => [name, name.replace(/^\.+/, ""), `x${name}`];

export function looksLikeCredential(path) {
  const parts = path.replaceAll("\\", "/").toLowerCase().split("/").filter(Boolean);
  const name = parts.at(-1) ?? "";
  if (TEMPLATE.test(name) || PUBLIC_KEY.test(name)) return false;
  if (NAMES.has(name) || NAME_PATTERNS.some((p) => p.test(name))) return true;
  if (parts.slice(0, -1).some((folder) => FOLDERS.has(folder))) return true;
  if (name === "config.json" && parts.at(-2) === ".docker") return true;
  return SIGNAL_MATCHERS.some(({ glob, notGlob }) =>
    spellings(name).some((s) => posix.matchesGlob(s, glob) && !(notGlob && posix.matchesGlob(s, notGlob))));
}
