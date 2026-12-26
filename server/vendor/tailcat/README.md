# server/vendor/tailcat — bundled tailcat binaries

Prebuilt binaries of the tailcat daemon (`tailcat serve --json <port>`), used as the
last-resort fallback when no `tailcat` is found on PATH or next to the daemon (see
`server/src/tailcat.rs`). They are optional runtime software, not source.

## Origin and version

- **Upstream:** [tailscale/tailcat](https://github.com/tailscale/tailcat), release
  **v0.7.0** (published 2026-09-20), release page
  <https://github.com/tailscale/tailcat/releases/tag/v0.7.0>, checksums
  <https://github.com/tailscale/tailcat/releases/download/v0.7.0/checksums.txt>.
- **How they were obtained:** each binary was extracted from the upstream release
  archive for its platform — `tailcat_0.7.0_linux_amd64.tar.gz`,
  `tailcat_0.7.0_linux_arm64.tar.gz`, `tailcat_0.7.0_linux_armv7.tar.gz`,
  `tailcat_0.7.0_windows_amd64.zip`, `tailcat_0.7.0_windows_arm64.zip` — and is
  byte-identical to the binary inside that archive. The archives were verified against
  the release's `checksums.txt`; `npm run check:vendors -- --online` re-fetches that
  file and compares the pinned archive checksums.
- **Added to the repository:** commit `5746a58` ("build: vendor tailcat binaries and
  WASM artifacts into the repository").
- **macOS:** upstream publishes no macOS binary; the daemon uses the system `tailcat`
  (brew / go / nix).

## Checksums and sizes

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| `tailcat-amd64` (linux amd64) | 18,469,024 | `75da81231e01f2a52005f26f4eca6df4bce71cb694a42fa467a30e93c3d7a5b9` |
| `tailcat-arm64` (linux arm64) | 17,236,128 | `1f8e877f9080ab0436eaf2bb0d0712f190f56d30d3e78ece8d0680b280f1f955` |
| `tailcat-armv7` (linux armv7) | 17,432,736 | `930870d0ae44f766f70bcb74aa3f4e3b394dbe50350ddebbcc3fa45bf523258e` |
| `tailcat-win-amd64.exe` (windows amd64) | 18,498,560 | `58b20f596925445b0b4b66ae21104492a6a896e1c1aee66e338847688b8234e4` |
| `tailcat-win-arm64.exe` (windows arm64) | 16,956,416 | `0bce31f42af0ad0cd1006ede0c60d5ba05e3f4ab1d002a228b430f35f969eee8` |

The same hashes live in [`vendor-manifest.sha256`](../../../vendor-manifest.sha256) at
the repository root, together with `bridge/vendor/`.

## Verifying

```bash
npm run check:vendors            # local: manifest vs the files in the tree
npm run check:vendors -- --online  # also fetches upstream v0.7.0 checksums.txt
```

`tools/check-vendors.mjs` reports every file as `ok` or `FAIL`, flags unlisted files in
the vendor directories, and exits 1 on any mismatch. Like `check:readme`, it is a local
pre-release check, not a CI job.

## Updating

1. Pick the upstream release tag, download `checksums.txt` and the five platform
   archives, verify the archives against `checksums.txt`.
2. Extract each binary over the file in this directory (keep the file names: they are
   what `server/src/tailcat.rs` resolves), record the new version here, update the
   archive checksums pinned in `tools/check-vendors.mjs`, and regenerate the manifest:

   ```bash
   sha256sum server/vendor/tailcat/tailcat-* bridge/vendor/main.wasm \
     bridge/vendor/main.wasm.gz bridge/vendor/wasm_exec.js > vendor-manifest.sha256
   ```

3. Run `npm run check:vendors` and `cargo test` in `server/`.

## Licence

BSD 3-Clause License, Copyright (c) 2020 Tailscale Inc & contributors — full text in
[`THIRD-PARTY-LICENSES.md`](../../../THIRD-PARTY-LICENSES.md).
