// How version numbers read and compare, always by number: as text, "0.10.1" sorts before "0.4.0".
export const SEMVER_RE = /^\d+\.\d+\.\d+$/;

export const versionParts = (version) => String(version).split(".").map(Number);

// Orders two exact major.minor.patch versions.
export function cmpSemver(a, b) {
  const pa = versionParts(a);
  const pb = versionParts(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

// Orders any two version labels: a missing part counts as 0, and two that are not both numbers compare as text.
export function compareVersions(a, b) {
  const pa = versionParts(a);
  const pb = versionParts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0, y = pb[i] ?? 0;
    if (Number.isNaN(x) || Number.isNaN(y)) return String(a).localeCompare(String(b));
    if (x !== y) return x - y;
  }
  return 0;
}

// Whether `version` starts with a major.minor.patch at or above `floor`, given as its three numbers. False
// where it does not start with one.
export function atLeast(version, floor) {
  const parts = String(version ?? "").match(/^(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number);
  if (!parts) return false;
  for (let i = 0; i < 3; i++) if (parts[i] !== floor[i]) return parts[i] > floor[i];
  return true;
}
