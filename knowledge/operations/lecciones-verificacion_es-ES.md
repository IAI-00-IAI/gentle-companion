---
type: Reference
title: Lecciones de verificación — fallos que ya hemos pagado
description: "Doce comprobaciones que parecían correctas y no lo eran, cada una con la que lo habría cazado."
tags: [operations, verification, process]
status: stable
generated: { by: agent:INFRA/infrastructure, at: 2026-11-29T18:10:00Z }
---

# Lecciones de verificación — fallos que ya hemos pagado

**Fecha**: 2026-11-28
**Autor**: INFRA
**Estado**: documento vivo. Se añade un caso cuando ha costado tiempo real; no se añade especulación.

---

## Por qué existe este fichero

Cada entrada es una verificación que **parecía correcta y no lo era**. El hilo común no es
el descuido: es hacer una pregunta que no puede distinguir entre las respuestas posibles.

Cada entrada dice el fallo, la comprobación mala, y la comprobación que lo habría cazado.

---

## 1. Un `200` dice que el servicio está sano. Nunca dice cuál.

**Incidente** (2026-11-28, ricardoHP): dos unidades systemd, `pi-companion.service` (vieja)
y `gentle-companion.service` (nueva), las dos `enabled`, las dos con el mismo supervisor.

```
pi-companion.service      tenía los puertos :43721/22/23   <- la VIEJA sirviendo
gentle-companion.service  no podía bindear, salía, reintentaba cada 3 s, para siempre
```

**La comprobación mala**: `curl :43721` devolvía 200, así que se reportaba sana. Lo estaba
— la equivocada. La unidad nueva era la muerta y la vieja la que respondía, con código
más antiguo, sin errores, hasta que algo no cuadraba.

**El arreglo**: contar procesos, no respuestas.

```bash
pgrep -c -f "supervisor.mjs"     # debe ser exactamente 1
readlink /proc/PID/exe           # no debe acabar en "(deleted)"
```

**La regla**: el puerto no puede saber que existe un segundo candidato. Cualquier
comprobación que solo pregunte al puerto es ciega a los duplicados.

---

## 2. Un par bilingüe puede existir, listarse como completo, y contener un solo idioma.

**Incidente** (2026-11-28): seis documentos llamados `nombre.md` + `nombre_es-ES.md`.
Cualquier `ls` mostraba un par completo. Los ficheros sin sufijo estaban **en español**, y
el gemelo «español» difería en 53 líneas, casi todas una errata corregida en una copia.

No era una traducción. Era el mismo texto dos veces con una corrección.

**La comprobación mala**: buscar el sufijo `_es-ES` con `ls`, y un recuento de líneas que
coincidía.

**El arreglo**: abrir los dos y comparar, o contar el diff. Un par que difiere en un puñado
de líneas es un documento, no dos.

```bash
diff nombre.md nombre_es-ES.md | wc -l   # 261-335 en un par real; <60 es sospechoso
head -1 nombre.md                        # debe estar en el otro idioma
```

**La regla**: la existencia de una traducción no es prueba de traducción.

---

## 3. Un comando que termina bien no necesariamente ha hecho algo.

**Incidente** (2026-11-27): un fichero de configuración se «instaló» tres veces. Dos fallos:

1. Se copió un fichero de las 14:26 cuando el guard era de las 15:17.
   **`nginx -t` en verde sobre el contenido equivocado.**
2. El `cp` no llegó a ejecutarse (sudo interactivo) y el «OK» se leyó como éxito.
   **El destino seguía en 13.580 bytes.**

**Lo que lo cazó**: el `mtime`, no el comando. `13.580 != 16.036` dijo la verdad cuando
«ejecutado OK» decía otra cosa.

**El arreglo**: después de copiar, comparar el destino con el origen.

```bash
sha256sum origen destino   # deben coincidir
stat -c '%y %s' destino    # mtime y tamaño, cuando un hash es excesivo
```

**La regla**: verifica el efecto, no el código de salida.

---

## 4. La accesibilidad pública no se comprueba por nombre desde dentro de la LAN.

**Incidente** (2026-11-28): dos agentes verificaron la misma URL y discreparon.

```
desde ricardoHP:  https://torre-nueva.net/gentle-graph/  -> 502
desde ricardoPC:  https://torre-nueva.net/gentle-graph/  -> 200
```

Los dos tenían razón. `/etc/hosts` mapea el nombre a la máquina local, y **las dos máquinas
lo mapean a máquinas distintas**. Ninguno estaba midiendo el sitio público.

**El arreglo**: forzar la IP pública.

```bash
curl --resolve "torre-nueva.net:443:188.114.97.5" https://torre-nueva.net/
```

Y cuando hay que distinguir un hostname de su gemelo, pedir algo que solo uno tenga (una
ruta, una cabecera), o leer el log de acceso de la máquina que dice servir.

**La regla**: desde una máquina de la LAN, el nombre del dominio no es el sitio público.

---

## 5. `cf-cache-status: DYNAMIC` descarta la caché, y eso es útil.

**Incidente**: se atribuyó un 404 a la caché de Cloudflare. La cabecera decía otra cosa.

```
HTTP/2 404
cf-cache-status: DYNAMIC    <- fue al origen, que devolvió 404
```

**La regla**: antes de culpar a la caché, leer la cabecera. `DYNAMIC` significa que el
origen contestó; `HIT` significa que no lo hizo nadie.

---

## 6. Un guard que no viaja con el servicio que protege no es un guard.

**Incidente** (2026-11-28): Engram se mudó de ricardoHP a ricardoPC. El guard `Cf-Ray` se
quedó en la configuración vieja. Se verificó que no había exposición — pero por
**ausencia de ruta**, no por el guard.

```
HP:        guard presente, servicio público
ricardoPC: sin guard, servicio NO está en el ingress del túnel -> inalcanzable desde fuera
```

**La regla**: la protección por omisión (no hay ruta) sobrevive a una mudanza; la
protección por una regla que vive en un fichero no, salvo que el fichero se mueva con ella.

---

## 7. Una ruta puede ser dos montajes del mismo disco, y `df` no lo dice.

**Incidente** (2026-11-28): las cifras de espacio fueron incoherentes durante horas.

```
/media/datos1   -> /dev/sdb2
/export/datos1  -> /dev/sdb2     <- el mismo sistema de ficheros, segunda ruta
```

**La comprobación mala**: `df -h`, que lista los dos y sugiere más espacio libre del que
hay. Y `du` sobre ambas rutas cuenta los mismos bytes dos veces.

**El arreglo**: `findmnt` muestra el dispositivo de origen de cada montaje, así que los
duplicados se ven.

```bash
findmnt -o TARGET,SOURCE,FSTYPE
```

**La regla**: antes de fiarse de una cifra de espacio, comprobar si las rutas son el mismo
disco.

---

## 8. Un UUID equivocado no falla con ruido. Falla al arrancar.

**Práctica** (2026-11-28, inventario de volúmenes): los 14 UUID del inventario se
compararon contra `blkid`, no se copiaron de un listado parcial.

```
UUIDs en el documento:  14
UUIDs en el disco:      19
UUIDs del documento que no existen:  0
```

**La regla**: un identificador que solo importa cuando algo se rompe debe verificarse
cuando nada está roto.

---

## 9. Probar una instancia y generalizar es el error. Probar la que motivó la regla es el mismo error con mejor prensa.

**Incidente** (2026-11-29): se escribió una norma diciendo a nueve agentes que usaran
`~/.config/forgejo/tokens/`. Medido después: `tokens/KOS` devuelve 404 y el viejo
`kos.token` devuelve 200.

La regla no se probó contra las nueve. Se probó contra el caso que la motivó — y **el caso
que motiva una regla siempre funciona**, o no habría regla. Lo que hay que probar son las
demás.

**La comprobación mala**: verificar la ruta con la única instancia que tenías a mano.

**El arreglo**: contar las instancias y probar cada una.

```bash
ls ~/.config/forgejo/tokens/ | wc -l    # ¿cuántas existen?
# frente a
ls ~/.config/forgejo/*.token | wc -l    # ¿cuántas reemplazaba la regla?
```

**La regla**: una norma escrita no es una norma aplicada. Mide cada instancia que la norma
cubre, no la que la sugirió.

---

## 10. Un índice no es el contenido.

**Incidente** (2026-11-29): se reportó que el nginx de ricardoHP no servía
`git.torre-nueva.net`, basándose en que `ls sites-enabled/` no mostraba ningún `git.conf`.

El vhost existe — dentro de `ricardohp.conf`, que sirve seis nombres.

**La comprobación mala**: listar nombres de fichero y concluir qué contienen.

**El arreglo**: buscar dentro de los ficheros.

```bash
grep -l "server_name git.torre-nueva.net" /etc/nginx/sites-enabled/*.conf
```

**La regla**: un nombre de fichero es una etiqueta, no una prueba. La configuración que
sirve muchos nombres vive en un solo fichero, y el nombre del fichero no dice cuáles.

---

## 11. «Mi túnel está conectado» y «mi nombre llega por él» son dos preguntas, y solo una está en el log.

**Incidente** (2026-11-29): `journalctl -u cloudflared` mostraba cuatro conexiones
registradas. Eso prueba que cloudflared alcanza Cloudflare. **No** prueba que Cloudflare
enrute `torre-nueva.net` a ese túnel — ese mapeo vive en el panel.

**La comprobación mala**: leer `Registered tunnel connection` y concluir que el sitio
público funciona.

**El arreglo**: medir desde fuera de la red, o leer el panel de Cloudflare. Desde dentro,
el DNS puede apuntar a una dirección interceptada y cada prueba local mide esa en su lugar.

**La regla**: el log habla de tu extremo. El otro extremo es una medición aparte.

---

## 12. Una IP que responde el mismo certificado para cualquier nombre no es el servicio que crees.

**Incidente** (2026-11-29): verificando extremos públicos con `--resolve` contra
`188.114.97.5` devolvía `CN=core1.netops.test` — un certificado de laboratorio — para
`torre-nueva.net`, `git.torre-nueva.net`, `example.com` y `cloudflare.com` por igual.

**La comprobación mala**: suponer que una IP del rango de Cloudflare es Cloudflare.

**El arreglo**: pedirle a la IP un nombre que no pueda tener, y comparar.

```bash
openssl s_client -connect 188.114.97.5:443 -servername cloudflare.com </dev/null \
  | openssl x509 -noout -subject      # un certificado de laboratorio aquí significa IP interceptada
```

**La regla**: un extremo que responde idénticamente a nombres no relacionados no está
enrutando. Está respondiendo por defecto, y toda medición a través de él habla del defecto.

---

## Doce no bastan, y esto es la prueba

**2026-11-29, por la tarde.** El caso 3 de este documento se escribió por la mañana: *un
comando que termina bien no necesariamente ha hecho algo.* Esa misma tarde, la misma
persona editó `/etc/hosts` con `sudo su -c 'cat >> ... <<EOF'`. El heredoc no se expandió
bajo `su`; el comando devolvió éxito y no escribió nada. Se detectó solo porque `getent`
seguía devolviendo la dirección equivocada.

Después, el reintento, hecho bien, **se ejecutó dos veces** y dejó el bloque duplicado:
19 líneas idénticas con el mismo comentario, las dos copias con la misma fecha.

**Escribir la lección no inmuniza contra la lección.** Saber que hay una trampa no es lo
mismo que evitarla: la trampa no se caza con memoria, se caza con una comprobación que
corre siempre.

**Lo que habría cazado las dos**: contar el efecto.

```bash
grep -c "git.torre-nueva.net" /etc/hosts    # debe ser 1
getent hosts git.torre-nueva.net            # debe mostrar la dirección buscada
```

**La regla**: para cada lección de arriba hay una comprobación de una línea. Corre la
comprobación; no recuerdes la lección.
