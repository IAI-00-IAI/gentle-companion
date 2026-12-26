# Third-party licenses

This project may use or reference the following third-party software.

## Tailcat

Tailcat is optional runtime software used by Gentle Companion's tunnel feature. It is licensed under the **BSD 3-Clause License**.

Bundled copies live in the repository and are documented with their origin, version and SHA-256 in [`server/vendor/tailcat/README.md`](server/vendor/tailcat/README.md) (the five `tailcat` binaries, upstream v0.7.0) and [`bridge/vendor/README.md`](bridge/vendor/README.md) (the browser WASM client `main.wasm`, `main.wasm.gz` and `wasm_exec.js`). The hashes are pinned in [`vendor-manifest.sha256`](vendor-manifest.sha256) and checked by `npm run check:vendors`.

Copyright (c) 2020 Tailscale Inc & contributors.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS OR BUSINESS INTERRUPTION), HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## Go (`wasm_exec.js`)

`bridge/vendor/wasm_exec.js` is the Go WASM runtime glue copied from the Go toolchain's `lib/wasm/wasm_exec.js`. Go is licensed under the **BSD 3-Clause License**, Copyright (c) 2009 The Go Authors; the licence terms are the same three-clause text above with that copyright holder.
