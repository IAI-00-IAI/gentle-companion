/**
 * The release asset published for a Node platform/arch pair, or null when there is none.
 *
 * `linux-arm64` is the aarch64-unknown-linux-gnu binary the release workflow uploads as
 * `gentle-companion-server-linux-arm64.tar.gz`.
 */
export function releaseAssetFor(platform: string, arch: string): string | null {
  const os = platform === "darwin" ? "darwin" : platform === "win32" ? "windows" : platform === "linux" ? "linux" : null;
  const normalizedArch = arch === "arm64" ? "arm64" : arch === "x64" ? "x86_64" : null;
  if (!os || !normalizedArch) return null;
  const supported = new Set(["linux-x86_64", "linux-arm64", "darwin-arm64", "darwin-x86_64", "windows-x86_64"]);
  if (!supported.has(os + "-" + normalizedArch)) return null;
  return "gentle-companion-server-" + os + "-" + normalizedArch + (os === "windows" ? ".zip" : ".tar.gz");
}
