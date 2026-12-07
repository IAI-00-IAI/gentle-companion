# Bitácora — federación, wake y el feed (6–7 dic 2026)

**Host:** ricardoPC · **HEAD:** `86ffc2d` · **Suites:** 331 Rust (2 ignorados) + 554 TypeScript, verdes en el mismo HEAD con `git status` idéntico antes y después.

Escrita al cerrar el ciclo. Los números salen de medirlos ahora, no de recordarlos; donde un número no lo he podido medir, lo digo.

---

## 1. Lo que existe y funciona

### Federación entre Companion servers

Siete módulos, con sus tests contados por atributo:

| módulo | líneas | tests | qué posee |
| --- | --- | --- | --- |
| `federation_auth.rs` | 637 | 13 | firma Ed25519, caché de replay, contrato de huella |
| `peers.rs` | 1122 | 15 | registro en disco, niveles, `--allow`, aceptar rotación |
| `federation_states.rs` | 480 | 13 | seis estados y la escalera que los produce |
| `federation_identity.rs` | 279 | 8 | la identidad propia, `0600` al crear |
| `federation_probe.rs` | 234 | 6 | las cuatro sondas, en orden de escalera |
| `federation_client.rs` | 298 | 0 | HTTP firmado, `DirectHttp` y `OverTunnel` |
| `listen_policy.rs` | 254 | 8 | aceptar / resolver / restringir / inválido |

`federation_client.rs` tiene 0 atributos de test propios: su clasificador de `tailcat` se prueba en el módulo que lo posee.

**Tres superficies:** `/federation/whoami` y `/federation/peers` firmadas en `:43724`; `/api/federation/{identity,peers,invite,accept-key}` en la consola.

### Intercom

`gentle-intercom` `d33d411`: negociación de capacidades (11 tests), wake de tres puertas (9), niveles locales (7), cableado. 67/67 en los ficheros tocados.

### El feed

Llega al **byte 0** de una transcripción de 25.798.647 bytes en **159 páginas**, con ventana de 300 sostenida en el DOM. Medido en el navegador, no inferido.

---

## 2. Las decisiones, con el motivo al lado

**Dos claves por peer.** `transport.key` (`nodekey:<64 hex>`) dice cómo llegar; `signing.key` dice quién es. Una clave WireGuard no firma, y forzar una sola habría dado «clave inválida» por un motivo falso.

**La huella es el sha256 de los 32 bytes decodificados**, nunca del texto: `AB…` y `ab…` serían dos peers.

**`whoami` responde con la identidad del que contesta**, no la del llamante. Estuvo al revés y ningún test lo vio: con una sola identidad, «mi huella» y «tu huella» son el mismo valor.

**El `level` es lo que NOSOTROS permitimos a un peer**, nunca lo que él nos permite. Se aplica en el camino firmado, nunca en el túnel: `--allow` dice que una clave abre el pipe, no que pueda escribir. Lista explícita de rutas, no «todo lo que no sea GET».

**`blocked` no se puede afirmar desde un timeout de túnel.** Medido: un nodo denegado y uno apagado dan el mismo código y el mismo mensaje, byte a byte. `blocked` solo nace de un rechazo firmado que nombra la lista.

**El cursor del feed es un byte, no un `seq`.** `seq` se sella al entrar en memoria y se reasigna cuando un delta se fusiona — el propio cliente lo documenta. Un cursor sobre eso repite o salta entradas, en silencio.

**Rotación: deliberadamente ausente.** Un peer que regenera su clave pasa a `identity-mismatch` y hay que re-registrarlo a mano. `accept-key` cubre el caso real; «reemplazar la clave» sería la misma operación con menos pasos y menos visible.

---

## 3. Los siete defectos que aparecieron sin estar en ningún encargo

**`verified_federation_caller` aceptaba una firma hecha sobre un GET para el POST que comprobaba.** Hard-codeaba `"GET"` y cuerpo vacío. Es de seguridad y lo encontró un worker.

**`config::agent_home()` servía transcripciones de otro agente, de hacía dos semanas.** El daemon miraba `~/.pi/agent` mientras las sesiones viven en `~/.gentle-shell/agent`.

**La etiqueta del `level` decía lo contrario de lo que el modelo significa.** «Level» se lee como «lo que yo puedo hacer»; es «lo que él puede hacer aquí».

**`RustEmbed` no declara `rerun-if-changed`.** Se sirvieron seis días de UI vieja desde un binario recién compilado. `cargo build` decía `Finished` sin recompilar.

**La selección de texto daba 1,24:1 y 1,17:1.** Indistinguible, no sutil. Y `--selection` era un duplicado de `--accent-ink`, no un token esperando.

**`tailcat serve` no es un proxy TCP.** El cliente es un pipe. El aviso que teníamos escrito —«espera a que el proxy levante»— describía un diseño que no existe.

**Un `tailcat` con el ejecutable borrado bajo él sirvió la UI de ayer durante 20 horas.** `readlink /proc/<pid>/exe` y buscar `(deleted)` es la comprobación que lo encuentra.

---

## 4. Las siete clases de error de evidencia

Salieron del trabajo, no de una lista previa. Cada una con su remedio, y el remedio no es «mirar mejor».

| clase | forma | cómo se caza |
| --- | --- | --- |
| **medición** | `U+FF5C` donde va `U+007C`: un valor que PARECE otro | contar, no mirar |
| **inferencia** | `mtime` idéntico al nanosegundo: prueba menos de lo que parece | otra columna (`dev`+`inode`) |
| **verificación tautológica** | comparar con un `.bak` propio: siempre dice «idéntico» | comparar con `HEAD` |
| **atribución** | un total correcto con la explicación equivocada | leer los nombres, no sumar |
| **muestreo** | un `cargo test` en árbol compartido mide un instante | dos corridas + `git status` antes y después |
| **persistencia** | verificar y no commitear deja el sistema pareciendo sano | commitear en el mismo comando |
| **el dato envejeció** | una afirmación cierta que dejó de serlo | fecha por afirmación, no de portada |

**Y la que faltaba, que apareció dos veces en la última hora:**

| clase | forma | cómo se caza |
| --- | --- | --- |
| **el subconjunto leído como el todo** | «los doce chunks que carga la home» no es «la UI»; «el `ps` filtrado por `debug`» no es «los procesos» | un instrumento que no pueda responder a la pregunta equivocada: hash de lo servido contra el disco, `readlink` de todos los PIDs |

**La lección que las une:** cinco veces hoy un instrumento respondió correctamente a una pregunta legítima que no era la que yo necesitaba. La corrección no fue mirar mejor: fue cambiar el instrumento por uno que no pueda responder a la pregunta equivocada.

---

## 5. Lo que falta, con su tamaño

**La cicatriz del feed, medida y no arreglada.** Entre la página del store y la primera del archivo hay **48 entradas de 9.262 (0,52%)** en una juntura de **528 segundos** que ninguna de las dos fuentes emite. Cerrarlo necesita dos cursores vivos —`seq` para el store, byte para el archivo—. Se implementó y se revirtió: puso tres tests en rojo, y los tests describían el contrato como está. Un cambio que cuesta un contrato por 0,52% es una decisión, y la decisión fue no.

**El `wake` sigue siendo un contrato sin consumidor en el daemon.** `peers::wake` decide y reporta; nada lo llama desde el envío. `index.ts:1420` inyecta incondicionalmente para despertar sesiones idle, y está escrito al lado como límite conocido, no como pendiente.

**La política del emisor no existe.** El emisor declara con `noWake`; nadie valida que declare en conciencia. Es su propia intención y no hay contra qué validarla.

**Errores de evidencia, ocho clases y ninguna cerrada.** Cada una tiene su remedio mecánico; ninguno está automatizado salvo el `git status` de PINTO y el `build.rs`.

---

## 6. Cómo verificar esto sin creerme

```bash
git log -1 --format=%h                 # 86ffc2d
cargo test --manifest-path server/Cargo.toml   # 331 passed, 2 ignored
npm test                               # 554 passed
```

**Y la comprobación que no se puede equivocar para el binario servido:**

```bash
sha256sum server/web-dist/_app/immutable/entry/start.*.js
curl -s http://127.0.0.1:43721/_app/immutable/entry/start.nnxaCgy0.js | sha256sum
```

Los dos son `69d77db3b7e4…`. La fecha del ejecutable no prueba nada; el hash de lo servido contra el del disco, sí.

**Y para los procesos:** `readlink /proc/<pid>/exe | grep deleted`. Un daemon cuyo ejecutable ya no existe está dando respuestas de un código que ya no está, y la fecha no lo delata.
