# bridge/vendor — tailcat WASM distribution

Prebuilt artifacts of the tailcat browser client (`tailcatListen` /
`tailcatDial` globals), required by `bridge/app.js` and served by the daemon
under `/bridge/vendor/*` (and published by `tools/publish-client.mjs` for the
static-host option). They are optional runtime software, not source.

## Origin and version

- **Upstream:** [tailscale/tailcat](https://github.com/tailscale/tailcat) at commit
  `e00cdde6ff78` (2026-11-05, "go.mod: use Tailscale netstack shutdown fix").
- `main.wasm` — the js/wasm build of the tailcat web app, built with
  `GOOS=js GOARCH=wasm go build -o bridge/vendor/main.wasm ./web` from a checkout of
  that commit (matching the shipped artifacts).
- `main.wasm.gz` — pre-gzipped copy of `main.wasm` for static hosts that cannot
  negotiate Content-Encoding; `app.js` decompresses it in the browser via
  `DecompressionStream`. It gunzips to the exact `main.wasm` bytes (same SHA-256).
- `wasm_exec.js` — the Go WASM runtime glue, copied from
  `$(go env GOROOT)/lib/wasm/wasm_exec.js` of the Go toolchain used for that build.
- **Added to the repository:** commit `1272cd7` ("static tailcat bridge page with WASM
  dist scaffolding").

## Checksums and sizes

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| `main.wasm` | 35,610,962 | `ea177b269d8227816c4c07057ac9613d2fe0b775fa215e1b6fa70240e70ee9c5` |
| `main.wasm.gz` | 8,255,286 | `b05ef2a7d0e5adcba979f830b3cf38f26159fb69ca4ccdf07062943ba54f5db3` |
| `wasm_exec.js` | 16,992 | `0c949f4996f9a89698e4b5c586de32249c3b69b7baadb64d220073cc04acba14` |

The same hashes live in [`vendor-manifest.sha256`](../../vendor-manifest.sha256) at the
repository root, together with `server/vendor/tailcat/`.

## Verifying

```bash
npm run check:vendors            # local: manifest vs the files in the tree
npm run check:vendors -- --online  # also fetches upstream v0.7.0 checksums.txt (tailcat archives)
```

`tools/check-vendors.mjs` reports every file as `ok` or `FAIL`, flags unlisted files in
the vendor directories, and exits 1 on any mismatch. The WASM build has no upstream
release artifact to compare against: its provenance is the commit above and the rebuild
command, and the manifest pins the bytes this tree serves. Like `check:readme`, it is a
local pre-release check, not a CI job.

## Updating

Rebuild from the new upstream commit and copy `wasm_exec.js` from the same Go toolchain,
then regenerate `vendor-manifest.sha256` (see `server/vendor/tailcat/README.md`) and run
`npm run check:vendors`. These are binaries, not source; rebuild them after upgrading
tailcat.

## Licence

- `main.wasm` and `main.wasm.gz`: Tailcat, **BSD 3-Clause License**, Copyright (c) 2020
  Tailscale Inc & contributors — text in
  [`THIRD-PARTY-LICENSES.md`](../../THIRD-PARTY-LICENSES.md).
- `wasm_exec.js`: Go, **BSD 3-Clause License**, Copyright (c) 2009 The Go Authors —
  same licence text in [`THIRD-PARTY-LICENSES.md`](../../THIRD-PARTY-LICENSES.md).
