# bridge/vendor — distribución WASM de tailcat

Artefactos precompilados del cliente de navegador tailcat (globales `tailcatListen` /
`tailcatDial`), necesarios para `bridge/app.js` y servidos por el daemon bajo
`/bridge/vendor/*` (y publicados por `tools/publish-client.mjs` para la opción de host
estático). Son software opcional en tiempo de ejecución, no código fuente.

## Origen y versión

- **Upstream:** [tailscale/tailcat](https://github.com/tailscale/tailcat) en el commit
  `e00cdde6ff78` (2026-11-05, «go.mod: use Tailscale netstack shutdown fix»).
- `main.wasm` — la build js/wasm de la aplicación web tailcat, generada con
  `GOOS=js GOARCH=wasm go build -o bridge/vendor/main.wasm ./web` desde un checkout de
  ese commit (correspondiente a los artefactos incluidos).
- `main.wasm.gz` — copia precomprimida con gzip de `main.wasm` para hosts estáticos que
  no pueden negociar Content-Encoding; `app.js` la descomprime en el navegador mediante
  `DecompressionStream`. Descomprimida da exactamente los bytes de `main.wasm` (mismo
  SHA-256).
- `wasm_exec.js` — el pegamento del runtime WASM de Go, copiado de
  `$(go env GOROOT)/lib/wasm/wasm_exec.js` de la toolchain de Go usada para esa build.
- **Añadidos al repositorio:** commit `1272cd7` («static tailcat bridge page with WASM
  dist scaffolding»).

## Checksums y tamaños

| Fichero | Bytes | SHA-256 |
| --- | ---: | --- |
| `main.wasm` | 35.610.962 | `ea177b269d8227816c4c07057ac9613d2fe0b775fa215e1b6fa70240e70ee9c5` |
| `main.wasm.gz` | 8.255.286 | `b05ef2a7d0e5adcba979f830b3cf38f26159fb69ca4ccdf07062943ba54f5db3` |
| `wasm_exec.js` | 16.992 | `0c949f4996f9a89698e4b5c586de32249c3b69b7baadb64d220073cc04acba14` |

Los mismos hashes están en [`vendor-manifest.sha256`](../../vendor-manifest.sha256) en la
raíz del repositorio, junto con `server/vendor/tailcat/`.

## Cómo verificar

```bash
npm run check:vendors              # local: manifiesto frente a los ficheros del árbol
npm run check:vendors -- --online  # además baja el checksums.txt upstream de v0.7.0 (archivos de tailcat)
```

`tools/check-vendors.mjs` informa cada fichero como `ok` o `FAIL`, señala ficheros no
listados en los directorios vendor y sale con código 1 ante cualquier discrepancia. La
build WASM no tiene artefacto upstream de release con el que compararse: su procedencia
es el commit de arriba y el comando de reconstrucción, y el manifiesto fija los bytes que
este árbol sirve. Como `check:readme`, es una comprobación local previa a la release, no
un job de CI.

## Cómo actualizar

Reconstruye desde el commit upstream nuevo y copia `wasm_exec.js` de la misma toolchain
de Go, regenera `vendor-manifest.sha256` (ver `server/vendor/tailcat/README_es-ES.md`) y
ejecuta `npm run check:vendors`. Son binarios, no código fuente; recompílalos tras
actualizar tailcat.

## Licencia

- `main.wasm` y `main.wasm.gz`: Tailcat, **BSD 3-Clause License**, Copyright (c) 2020
  Tailscale Inc & contributors — texto en
  [`THIRD-PARTY-LICENSES_es-ES.md`](../../THIRD-PARTY-LICENSES_es-ES.md).
- `wasm_exec.js`: Go, **BSD 3-Clause License**, Copyright (c) 2009 The Go Authors —
  mismo texto de licencia en
  [`THIRD-PARTY-LICENSES_es-ES.md`](../../THIRD-PARTY-LICENSES_es-ES.md).
