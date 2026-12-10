// Owns turning a file URL into a filesystem path for hooks/devcycle-mod.mjs. That module runs without
// Node, so it cannot use node:url's fileURLToPath; this is its node-free stand-in.
// A Windows file URL's pathname is `/C:/…`, and a path with the slash before the drive letter is not
// one Windows resolves, so the slash goes. The result keeps forward slashes, which Windows accepts.
export function fileUrlPath(url) {
  return decodeURIComponent(new URL(String(url)).pathname).replace(/^\/(?=[A-Za-z]:\/)/, "");
}
