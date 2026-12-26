# server/vendor/tailcat — binarios de tailcat incluidos

Binarios precompilados del daemon de tailcat (`tailcat serve --json <port>`), usados
como último recurso cuando no se encuentra ningún `tailcat` en el PATH ni junto al
daemon (ver `server/src/tailcat.rs`). Son software opcional en tiempo de ejecución, no
código fuente.

## Origen y versión

- **Upstream:** [tailscale/tailcat](https://github.com/tailscale/tailcat), release
  **v0.7.0** (publicada el 2026-09-20), página de la release
  <https://github.com/tailscale/tailcat/releases/tag/v0.7.0>, checksums
  <https://github.com/tailscale/tailcat/releases/download/v0.7.0/checksums.txt>.
- **Cómo se obtuvieron:** cada binario se extrajo del archivo de release upstream de su
  plataforma — `tailcat_0.7.0_linux_amd64.tar.gz`, `tailcat_0.7.0_linux_arm64.tar.gz`,
  `tailcat_0.7.0_linux_armv7.tar.gz`, `tailcat_0.7.0_windows_amd64.zip`,
  `tailcat_0.7.0_windows_arm64.zip` — y es idéntico byte a byte al binario dentro de ese
  archivo. Los archivos se verificaron contra el `checksums.txt` de la release;
  `npm run check:vendors -- --online` vuelve a bajar ese fichero y compara los checksums
  fijados de los archivos.
- **Añadidos al repositorio:** commit `5746a58` («build: vendor tailcat binaries and
  WASM artifacts into the repository»).
- **macOS:** upstream no publica binario para macOS; el daemon usa el `tailcat` del
  sistema (brew / go / nix).

## Checksums y tamaños

| Fichero | Bytes | SHA-256 |
| --- | ---: | --- |
| `tailcat-amd64` (linux amd64) | 18.469.024 | `75da81231e01f2a52005f26f4eca6df4bce71cb694a42fa467a30e93c3d7a5b9` |
| `tailcat-arm64` (linux arm64) | 17.236.128 | `1f8e877f9080ab0436eaf2bb0d0712f190f56d30d3e78ece8d0680b280f1f955` |
| `tailcat-armv7` (linux armv7) | 17.432.736 | `930870d0ae44f766f70bcb74aa3f4e3b394dbe50350ddebbcc3fa45bf523258e` |
| `tailcat-win-amd64.exe` (windows amd64) | 18.498.560 | `58b20f596925445b0b4b66ae21104492a6a896e1c1aee66e338847688b8234e4` |
| `tailcat-win-arm64.exe` (windows arm64) | 16.956.416 | `0bce31f42af0ad0cd1006ede0c60d5ba05e3f4ab1d002a228b430f35f969eee8` |

Los mismos hashes están en [`vendor-manifest.sha256`](../../../vendor-manifest.sha256)
en la raíz del repositorio, junto con `bridge/vendor/`.

## Cómo verificar

```bash
npm run check:vendors              # local: manifiesto frente a los ficheros del árbol
npm run check:vendors -- --online  # además baja el checksums.txt upstream de v0.7.0
```

`tools/check-vendors.mjs` informa cada fichero como `ok` o `FAIL`, señala ficheros no
listados en los directorios vendor y sale con código 1 ante cualquier discrepancia.
Como `check:readme`, es una comprobación local previa a la release, no un job de CI.

## Cómo actualizar

1. Elige la tag de release upstream, descarga `checksums.txt` y los cinco archivos de
   plataforma, y verifica los archivos contra `checksums.txt`.
2. Extrae cada binario sobre el fichero de este directorio (mantén los nombres: son los
   que resuelve `server/src/tailcat.rs`), anota la versión nueva aquí, actualiza los
   checksums de archivos fijados en `tools/check-vendors.mjs` y regenera el manifiesto:

   ```bash
   sha256sum server/vendor/tailcat/tailcat-* bridge/vendor/main.wasm \
     bridge/vendor/main.wasm.gz bridge/vendor/wasm_exec.js > vendor-manifest.sha256
   ```

3. Ejecuta `npm run check:vendors` y `cargo test` en `server/`.

## Licencia

BSD 3-Clause License, Copyright (c) 2020 Tailscale Inc & contributors — texto completo
en [`THIRD-PARTY-LICENSES_es-ES.md`](../../../THIRD-PARTY-LICENSES_es-ES.md).
