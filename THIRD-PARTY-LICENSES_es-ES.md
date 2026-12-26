# Licencias de terceros

Este proyecto puede usar o hacer referencia al siguiente software de terceros. Las licencias legales se proporcionan únicamente en su texto original en inglés; esta traducción es informativa.

## Tailcat

Tailcat es software de ejecución opcional usado por la función de túnel de Gentle Companion. Está licenciado bajo la **Licencia BSD de 3 cláusulas**.

Las copias incluidas viven en el repositorio y están documentadas con su origen, versión y SHA-256 en [`server/vendor/tailcat/README_es-ES.md`](server/vendor/tailcat/README_es-ES.md) (los cinco binarios `tailcat`, upstream v0.7.0) y [`bridge/vendor/README_es-ES.md`](bridge/vendor/README_es-ES.md) (el cliente WASM de navegador `main.wasm`, `main.wasm.gz` y `wasm_exec.js`). Los hashes están fijados en [`vendor-manifest.sha256`](vendor-manifest.sha256) y los comprueba `npm run check:vendors`.

Copyright (c) 2020 Tailscale Inc & contributors.

La redistribución y el uso en formas binarias o de código fuente, con o sin modificaciones, están permitidos siempre que se cumplan las siguientes condiciones:

1. Las redistribuciones de código fuente deben conservar el aviso de copyright anterior, esta lista de condiciones y el siguiente descargo de responsabilidad.

2. Las redistribuciones en forma binaria deben reproducir el aviso de copyright anterior, esta lista de condiciones y el siguiente descargo de responsabilidad en la documentación y/u otros materiales suministrados con la distribución.

3. Ni el nombre del titular de los derechos de autor ni los nombres de sus colaboradores pueden usarse para promover o avalar productos derivados de este software sin permiso previo específico por escrito.

ESTE SOFTWARE SE PROPORCIONA POR LOS TITULARES DE LOS DERECHOS DE AUTOR Y LOS COLABORADORES "TAL CUAL" Y CUALQUIER GARANTÍA EXPRESA O IMPLÍCITA, INCLUIDAS, ENTRE OTRAS, LAS GARANTÍAS IMPLÍCITAS DE COMERCIABILIDAD E IDONEIDAD PARA UN FIN DETERMINADO, QUEDA EXCLUIDA. EN NINGÚN CASO EL TITULAR DE LOS DERECHOS DE AUTOR O LOS COLABORADORES SERÁN RESPONSABLES DE NINGÚN DAÑO DIRECTO, INDIRECTO, INCIDENTAL, ESPECIAL, EJEMPLAR O CONSECUENTE (INCLUIDAS, ENTRE OTRAS, LA ADQUISICIÓN DE BIENES O SERVICIOS SUSTITUTIVOS, LA PÉRDIDA DE USO, DATOS O BENEFICIOS, O LA INTERRUPCIÓN DEL NEGOCIO), SEA CUAL SEA SU CAUSA Y SEGÚN CUALQUIER TEORÍA DE RESPONSABILIDAD, YA SEA POR CONTRATO, RESPONSABILIDAD ESTRICTA O AGRAVIO (INCLUIDA LA NEGLIGENCIA O CUALQUIER OTRA), QUE SURJA DE CUALQUIER MANERA del uso de este software, incluso si se ha advertido de la posibilidad de tales daños.

## Go (`wasm_exec.js`)

`bridge/vendor/wasm_exec.js` es el pegamento del runtime WASM de Go copiado de `lib/wasm/wasm_exec.js` de la toolchain de Go. Go está licenciado bajo la **Licencia BSD de 3 cláusulas**, Copyright (c) 2009 The Go Authors; los términos de licencia son el mismo texto de tres cláusulas de arriba con ese titular de derechos.

---

El texto legal vinculante en inglés se encuentra en [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).
