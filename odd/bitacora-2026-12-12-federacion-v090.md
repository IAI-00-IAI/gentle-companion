# Bitácora — federación entre servidores Companion, y la v0.9.0

**Host:** ricardoPC · **Fecha del ciclo:** 2026-12-12 21:00 · **HEAD publicado:** `c6e4de31` (público) · `1c5bb49` (dev y Forgejo)

**Suites al cierre:** 393 Rust (2 ignorados) · 758 TypeScript · `ui:check` 0 errores 0 avisos, medidos contra `1c5bb49`.

**Corrección, y es del tipo que esta bitácora cataloga:** la primera versión decía 385 y 742, que son los números de `c6e4de31` — el release — y no los del HEAD que la cabecera nombraba. **Un número correcto pegado al objeto equivocado.**

**Esta bitácora se escribe desde una sesión de respaldo.** Los números salen de medirlos contra el árbol y los remotos en el momento de escribirla, no de recordarlos. Donde un número no se pudo medir, lo dice.

---

## 1. Lo que hay y funciona

### Los módulos de federación, contados

| módulo | líneas | tests | qué posee |
| --- | --- | --- | --- |
| `federation_auth.rs` | 637 | 13 | firma Ed25519, caché de replay, contrato de huella |
| `peers.rs` | 1326 | 15 | registro en disco, niveles por peer y por sesión, aceptar rotación |
| `federation_states.rs` | 480 | 13 | los seis estados y la escalera que los produce |
| `federation_identity.rs` | 279 | 8 | la identidad propia, `0600` al crear |
| `federation_probe.rs` | 234 | 6 | las cuatro sondas, en orden de escalera |
| `federation_client.rs` | 694 | 0 | HTTP firmado, y las cuatro llamadas salientes |
| `listen_policy.rs` | 254 | 8 | aceptar / resolver / restringir / inválido |

**`FEDERATION_ROUTES` tiene siete entradas.** **Es la lista única de la que se monta la superficie, y una ruta no entra sin declarar su `Access`.**

**El tamaño del ciclo: 272 commits y 261 ficheros desde `v0.8.0`.**

### Lo que un operador puede hacer hoy

```
emparejar dos nodos            invitación, o alta directa con endpoint concreto
sondear                        cuatro sondas, seis estados, y el motivo del que falla
compartir sesiones             por sesión, con nivel read o write, o sin acotar
ver y operar las compartidas   con write se ven y operan igual que una propia
leer el feed                   proyectado, paginado, con canal push y sondeo de red
escribir en una ajena          con prefijo de origen escrito por el servidor que recibe
```

---

## 2. Las decisiones, con el motivo al lado

**Dos claves por peer.** `transport.key` (`nodekey:`) dice **por dónde se llega** y no firma; `signing.key` dice **quién es**. Una clave WireGuard no firma, y forzar una sola habría dado «clave inválida» por un motivo falso.

**La huella es el sha256 de los 32 bytes decodificados**, nunca del texto: `AB…` y `ab…` serían dos peers.

**El emisor no publica su dirección de `bind`.** Un `bind` en un documento que viaja a otra máquina dice «alcánzame» sobre un sitio que sólo existe en el emisor. Si no hay dirección concreta, el campo se omite.

**El sondeo necesita un `endpoint` concreto.** Omitido, el peer queda `not measured` — honesto, y no se distingue de un fallo si no se sabe.

**El nivel es lo que NOSOTROS permitimos a un peer**, y se aplica en el camino firmado, nunca en el túnel: `--allow` dice que una clave abre el pipe, no que pueda escribir. Lista explícita de rutas.

**La intersección se calcula en la ruta, nunca en el cliente.** Si el cliente tuviera que intersectar, uno modificado mostraría `write` donde hay `read`.

**El bridge no comprueba el nivel localmente.** El registro propio dice qué permitimos nosotros, la dirección contraria a la que hace falta; comprobarlo allí rechazaría operaciones que el peer habría permitido. **La puerta está en el peer.**

**Con `write`, la sesión federada se ve y opera igual que una propia.** La marca se mueve del peer al nivel efectivo de cada sesión, y el origen no se pierde: viaja en el prefijo de cada mensaje, escrito por el servidor que lo recibe.

**El feed proyecta en lista blanca.** Sin `cwd`, sin rutas, sin argumentos de herramienta: responde «qué pasó», no «dónde y con qué». Un campo que no está en la lista no sale, y añadir uno exige tocar la lista.

**El `404` es único** para «no existe», «no compartida», «acotada fuera» y «nombre inválido». Decirle a un llamante sin permiso si una sesión existe convierte la ruta en un oráculo.

**El canal empuja y el sondeo es la red.** El canal por el WebSocket de la consola, con `watched` en el agregado: si el watcher termina, el siguiente GET lo dice y el sondeo retoma, sin ventana en la que nadie mire.

**Un canal cerrado es una frase, no un error, y no borra el transcript.** Un lector que ve «error» no sabe si lo de arriba es real.

---

## 3. Los defectos que aparecieron sin estar en ningún encargo

**El relleno del feed tenía tres puertas, y se arreglaron de una en una.** `has_log` pregunta «¿existe la entrada?», no «¿hay mensajes?»; una sesión viva crea su entrada vacía desde el primer evento. Corregido el guard, quedaba el cuerpo; corregidos los dos, quedaba `ActivityStore::refill` con su propio `contains_key`. **Tres comprobaciones, una pregunta, y sólo la última escribe.** El síntoma era idéntico en los tres casos, y por eso parecía que el arreglo no servía.

**El cursor del feed federado leía `lastSeq` y el handler devuelve `seq`.** Así que era `null` **en todas las sesiones, por construcción** — no por el store ni por el peer. El cliente hacía lo correcto al tratarlo como «sin cursor»; el dato estaba mal.

**Los dos proxies de consola no estaban montados en el device.** El navegador recibía la portada de la SPA con `200` y caía al túnel como plan B. **El cliente rechazaba correctamente una respuesta que no era JSON** — el mensaje «no devolvió una respuesta de workspace» era literal.

**`/api/` caía al catch-all de la SPA.** Una ruta no registrada devolvía una página con `200`. **Tres rutas distintas nos costaron un diagnóstico cada una antes de arreglar la clase.**

**El `watched` existía como prop y nadie lo llenaba.** El canal estaba construido y desconectado: siempre `false`, el sondeo no paraba, el `watch` no se enviaba. **La causa fue un `git diff` cuyo rango no incluía su propia base.**

**La fila federada era `session-row` sin `clay` y con `background: transparent` encima** — no tenía la superficie ni la sombra, y encima lo desactivaba a mano. No era «un fondo distinto»: era **ninguno**.

**La paginación existía y no se alcanzaba: no había contenedor que acotara la altura.** `min-height: 0` en cada nivel de la cadena es lo que permite que un hijo flex se encoja por debajo de su contenido.

**El service worker nunca pedía un worker nuevo ni escuchaba `controllerchange`.** Un arreglo desplegado podía tardar un día en verse, o no verse. **No era caché: era que nadie preguntaba.**

---

## 4. Las clases de error de evidencia, y las que añadió este ciclo

Las ocho anteriores siguen en pie. **Este ciclo añadió cuatro, y las cuatro son de instrumento, no de atención.**

**El instrumento responde a otra pregunta.** `grep '"ask"'` no matchea `asks`, y el fichero no estaba en `server/src`. **Antes de escribir «no existe», escribir qué se buscó: patrón y sitio.** Si el patrón o el sitio estaban mal, el que lee puede verlo.

**El verificador que da un número plausible y falso.** Contar llaves en un fichero de tests: 192 `{` contra 176 `}` en un fichero que pasa, porque hay llaves dentro de regex. **El verificador de un fichero es que cargue.**

**El patch del rango no incluye su base.** `git diff A B` no trae lo que está en `A`. Y `git cherry` compara patch-ids: tras un rebase dice «no aplicado» aunque el contenido esté dentro. **Con un rebase, la pregunta «¿está contenido?» necesita otro instrumento: el blob.**

**El reloj virtualizado.** Un test que termina en 60 ms con «no llegó el evento» puede tener el `sleep` sin avanzar, porque estos tests corren con `test-util` de tokio. **Parecía un push roto y era el reloj.**

**Y una que no es de evidencia sino de oficio:** **un commit no está publicado porque `git rev-parse` devuelva el hash.** `git rev-list --count dev/main..main` sí lo dice, y es un número que se puede leer en voz alta. **Pasó tres veces en este ciclo, y las tres lo encontró otro.**

---

## 5. Lo que falta, con su tamaño

**La prueba del push entre dos máquinas: hecha, y cambia lo que hay que decir.** **23 `federated.event` en 3 s desde el HP al PC, en un socket propio, sin página, sin feed y sin sondeo** (`verify/federated-channel-probe.mjs`, `6443eb3`). **Y entregó cruzando versiones** — el HP servía `0.8.0` cuando se midió. **Lo que sigue sin probarse es el último tramo: que la pantalla reciba ese evento y lo pinte sin esperar al sondeo.** **El criterio para saberlo: si la línea llega en menos de 4 s del gesto, fue el canal; si llega en el tick, fue el sondeo.** **Los dos README y la guía dicen «entre dos daemons en un proceso» y ya se quedaron cortos.**

**Siete ramas de federación fuera de `main` en el remoto.** Casi todas viejas y contenidas por merge. **Hay que revisarlas una a una antes de borrar**: este ciclo demostró que «contenido por merge» y «contenido por rebase» se distinguen por el blob, no por `cherry`.

**La migración de `PI_INTERCOM_*`.** Doce sitios en cinco ficheros, con el helper `envRenamed` probado y la política decidida. **No se empezó al final de un contexto, y el motivo está escrito: los tres bugs de esa noche salieron de cambios en masa sin margen para verificar cada uno.**

**`Restart=always` en la unidad del HP.** Relanza el daemon entre la parada y la copia del binario, así que el despliegue no queda instalado hasta matar por PID y ver cero binds.

**Y el HP no es buen destino para compilar:** el build murió con `SIGKILL` por memoria con 6 GB libres y 4 GB de swap en uso; con `-j 2` compiló en 2m19s.

---

## 6. Cómo verificar esto sin creerme

```bash
git -C <árbol> rev-parse --short HEAD        # el árbol
git ls-remote --heads dev main               # el privado
git ls-remote --heads forgejo main           # el espejo
git ls-remote --heads origin main            # el público, sólo releases
```

**Al cerrar el ciclo:** `dev` = `forgejo` = `1c5bb49`, `origin` = `c6e4de31`.

**Las suites, y el discriminador:** `cargo test --manifest-path server/Cargo.toml` y `npm run test:extension`, **con `git status` idéntico antes y después.** Sin lo segundo, dos corridas iguales sólo prueban que el árbol estaba quieto.

**Y la comprobación que no puede equivocarse para lo servido:**

```bash
sha256sum server/web-dist/_app/immutable/nodes/8.*.js
curl -s http://127.0.0.1:43721/_app/immutable/nodes/8.<hash>.js | sha256sum
```

**Y las dos que cazan el despliegue a medias, que mordió tres veces:**

```bash
grep -rl 'federated.watch' server/web-dist/_app/immutable/ | wc -l   # 0 = la UI no se reconstruyó
readlink /proc/<pid>/exe                                             # debug = el binario viejo
```
