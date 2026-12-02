# Diseño de federación: hacer que dos agentes hablen

**Estado: propuesta de diseño. Nada implementado.**
Autor: CODY, Senior Architect (equipo `_00_`). Escrito el 2026-12-02.

Cada afirmación lleva `fichero:línea` o el comando que la mide. Lo no verificado
va marcado `[?]`.

---

## 0. El problema, y por qué no es «coeditar un transcript»

El caso de Ricardo, textual:

> *"Estoy con companion en el teléfono conectado con varias sesiones de un proyecto colaborativo. En un momento determinado mi implementación necesita implementar algo que otro colaborador ya está implementando. Entonces le digo a mi colaborador que comparta la sesión que trabaja esa implementación, para que pueda colaborar con la mía, para poner en común ambos desarrollos."*

Y la precisión que lo acota:

> *"es permitir que ambas sesiones puedan dialogar, y quizás el humano guiar."*

Lo que hay que entregar es **un canal entre agentes**, no un documento
compartido. Dos agentes, cada uno en su worktree, cada uno con su humano,
intercambiando mensajes para dejar de duplicar trabajo. El humano supervisa.

Hay tres decisiones ya tomadas que aquí no se reabren: emparejamiento simétrico,
cada dueño genera su clave y comparte solo la pública, y el nivel es **por peer**.

---

## 1. La restricción que lo condiciona todo

`tailcat serve --allow` es un **flag de línea de comandos** que toma una lista de
claves separada por comas, aplicada a **un proceso, en el arranque**:

```
tailcat serve --help
  --allow STRING   comma-separated list of public keys to allow access to the
                   server, or 'none' to allow no clients.
```

Ausencia medida: `tailcat serve --help | grep -iE "sighup|reload|watch"` no
devuelve nada. No hay recarga en caliente documentada.

Y el daemon lanza **un** hijo:

```
server/src/tailcat.rs:55   child: Option<tokio::process::Child>,   ← UN hijo
server/src/tailcat.rs:69   pub(crate) fn serve_args(port: u16, data_dir: &Path) -> Vec<String>
server/src/tailcat.rs:71-77   vec!["serve", "--json", "--key", key, port]
```

`serve_args` hoy no emite `--allow`. Añadir peers significa añadir flags **y
reiniciar el túnel**, y un reinicio es una ventana en la que el peer no ve nada.

**La tensión que hay que resolver:** el nivel es **por peer**, pero la aplicación
es **por proceso**. Dos peers con niveles distintos no se expresan con una lista
plana — salvo que el túnel deje de ser quien aplica el nivel.

**Resolución adoptada: el túnel aplica *alcanzabilidad*, el daemon aplica
*nivel*.** El razonamiento está en el §3.

---

## 2. Modelo de datos

```
Peer
  nodeKey        string, obligatorio   clave pública tailcat del peer (identidad estable)
  label          string, obligatorio   nombre humano, local, nunca se transmite
  level          1 | 2 | 3             ver §3
  state          ver §5
  addedAt        timestamp
  lastSeenAt     timestamp | null
  lastProbe      { at, result } | null
```

**Dónde vive.** En el directorio de datos del daemon, junto a la clave de tailcat
que ya existe:

```
server/src/tailcat.rs:70   data_dir.join("tailcat").join("default.private.json")
```

Propuesta: `data_dir/federation/peers.json`, escritura atómica (temporal +
rename), un solo fichero. No en `config.rs`, porque los peers cambian en caliente
y la configuración se lee al arrancar:

```
server/src/config.rs:38   pub tailcat_enabled: bool,   ← configuración de arranque
```

**Alta.** Escribir la entrada y **reiniciar el túnel** con la unión de claves. El
reinicio es inevitable (§1) y debe tratarse como un evento visible, no silencioso
(§5).

**Baja.** Quitar la entrada y reiniciar. **La revocación debe ocurrir también en
el lado del peer**: mi baja impide que yo lo alcance, no que él me alcance.

---

## 3. Los tres niveles: dónde se aplican

| Nivel | Nombre | Qué puede el peer | Lo aplica |
| --- | --- | --- | --- |
| 1 | `intercom` | intercambiar mensajes con los agentes | el daemon |
| 2 | `read` | además, leer el feed de sesión | el daemon |
| 3 | `full` | además, dirigir la sesión | el daemon |

**Un nivel que solo filtra la UI no es un nivel.** La UI no puede ser el punto de
aplicación: es un cliente, y un cliente se sustituye.

El punto de aplicación es el **endpoint de federación del daemon**, y es lo único
que hay en el túnel. En concreto:

- El túnel expone **un puerto** — el endpoint de federación — y nada más. La
  superficie de sesión de Companion no está en ese puerto.
- Cada petición lleva la clave de nodo del peer (tailcat la facilita, ver
  `$TAILCAT_PEER_KEY` en §4).
- El daemon busca esa clave en `peers.json`, lee su `level`, y rechaza cualquier
  operación por encima **antes** de tocar estado de sesión.

```
tailcat serve --help
  The command in either form gets the peer's node key in $TAILCAT_PEER_KEY
```

Esa variable pertenece a los servicios `exec` y `ssh`; para un puerto proxeado
normal, `[?]` — **la clave de nodo no se pasa a un proxy de puerto corriente**, así
que el daemon debe autenticar al peer por su cuenta. Es el único hecho que no pude
verificar sin levantar un túnel, y cambia la implementación: si la clave no se
inyecta, el nivel necesita su propio handshake (desafío-respuesta sobre la clave
fijada), no una cabecera que el peer pueda falsificar.

**Por qué no un túnel por nivel.** Tres túneles son tres procesos hijo y tres
direcciones, y un peer de nivel 1 podría seguir alcanzando la dirección del nivel 3
si alguna vez la conociera. Un endpoint que evalúa por petición es estrictamente
más seguro y encaja con «por peer».

---

## 4. Identidad sin URLs y sin nombres

`tailcat serve --key` puede apuntar a una clave guardada:

```
server/src/tailcat.rs:70-76   --key <data_dir>/tailcat/default.private.json
```

y el daemon ya la conserva precisamente para que la dirección sobreviva a los
reinicios:

> *"Without it tailcat generates an ephemeral identity, so the tunnel address changes on every start and a paired phone keeps dialling an address that no longer exists."* — `server/src/tailcat.rs:62-68`

Por tanto:

- **La clave de nodo es la identidad.** Se genera en local, nunca sale en forma
  privada, y es lo que el peer fija.
- **La dirección es transporte, no identidad.** Cambia cuando cambia la región
  DERP o se regenera la clave; los peers no deben indexarse por dirección.
- **La etiqueta es humana, local y no fiable.** Dos peers pueden llamarse «Ana».
  Una colisión de etiquetas nunca debe resolver al mismo peer.

**Emparejamiento simétrico.** A añade la clave pública de B, B añade la de A.
Ninguno puede completarlo solo: mi `--allow` decide quién me alcanza, y su lista
decide si yo lo alcanzo. Eso *es* la regla simétrica, expresada en el transporte y
no en un protocolo, y no necesita servidor de invitaciones.

**Lo que la identidad no resuelve.** Una clave robada es indistinguible de su
dueño. El diseño lo acepta: las claves son por peer, revocables, y el radio de
daño es el nivel que se le concedió.

---

## 5. «No está» frente a «no lo alcanzo» — el núcleo de este documento

Aquí es donde el mismo silencio esconde dos hechos distintos, y es el defecto que
más tiempo costó en el trabajo previo a este documento: una rama divergida produce
el mismo mensaje que una rama al día.

Dos fallos, un síntoma:

| Situación | Qué reporta una comprobación ingenua |
| --- | --- |
| El peer está apagado (máquina dormida, daemon parado) | sin respuesta |
| El peer está encendido pero no ha añadido mi clave | sin respuesta |
| El peer está encendido, clave añadida, pero no estoy en su `--allow` | sin respuesta |
| El túnel está caído tras un reinicio | sin respuesta |

**Un único timeout colapsa los cuatro en «no responde».** Tiene la misma forma que
el `404` de `ls-remote`: nombra la causa equivocada.

### La comprobación que los distingue

Tres sondas, cada una respondiendo una pregunta distinta, de la más barata a la
más cara:

```
1. ¿La dirección resuelve?    tailcat ping <addr>          → ¿transporte vivo?
2. ¿El túnel me acepta?       conectar al puerto fed.      → ¿estoy permitido?
3. ¿El daemon me conoce?      GET /federation/whoami       → ¿está mi clave en su peers.json?
```

Cada una tiene un desenlace distinto, y **solo la tercera prueba el emparejamiento
mutuo**:

| Sonda | Pasa | Falla significa |
| --- | --- | --- |
| 1. `ping` | transporte arriba | peer apagado, o DERP inalcanzable — **no** es un problema de permisos |
| 2. TCP al puerto | el túnel me deja entrar | no estoy en su `--allow`; **existe y está arriba** |
| 3. `whoami` devuelve mi nivel | emparejado, y sé mi nivel | no emparejado; su daemon no conoce mi clave |

Los estados, entonces:

```
unknown      nunca sondeado
offline      falla la sonda 1
blocked      pasa la 1, falla la 2   ← está arriba; no estoy permitido
unpaired     pasa la 2, falla la 3   ← túnel abierto; su daemon no me conoce
ready        la sonda 3 devuelve un nivel
```

**`blocked` y `unpaired` son los dos que hoy se ven idénticos y no lo son.**
`blocked` significa *no estoy en su lista de permitidos* — él debe añadir mi clave.
`unpaired` significa *el túnel está abierto pero su daemon no tiene constancia de
mí* — falta escribir la entrada en `peers.json`, y hay un reinicio pendiente.

**El comando.** Un verbo de sonda, no un campo de estado que la UI colorea:

```
companion federation probe <nodeKey>
  → { state: "blocked", probe: 2, hint: "el peer está arriba; tu clave no está en su --allow" }
```

El estado es **medido, nunca almacenado**, salvo `lastSeenAt` como historial. Un
estado guardado se queda obsoleto y se lee como verdad — exactamente el defecto de
un índice persistido que sobrevive a un cambio de parser.

### La ventana de reinicio

Como cambiar la membresía obliga a reiniciar el túnel (§1), un peer se leerá
transitoriamente como `offline` durante un cambio legítimo. Mitigación: el daemon
anota `restartingUntil`, y durante esa ventana el estado es `restarting`, no
`offline`. **Un hueco planificado y uno imprevisto no deben parecerse.**

---

## 6. Pasar de 2 peers a 3 sin cortar a los demás

**No se puede hacer sin un corte breve**, porque `--allow` se lee al arrancar el
proceso y no hay recarga (§1). Lo que sí se evita es el corte *innecesario*:

1. **Validar primero.** Sondear la dirección del nuevo peer y confirmar que es
   alcanzable *antes* de tocar el túnel en marcha. Añadir una clave que no
   funciona no debe costar un reinicio.
2. **Reiniciar una vez, con la unión.** Lista nueva = claves actuales + clave
   nueva. Nunca un reinicio por peer.
3. **Anunciar la ventana.** Fijar `restartingUntil` con la duración esperada más
   margen, para que los peers que lean `probe` vean `restarting` y no `offline`.
4. **Verificar después.** Sondear los peers *existentes* tras el reinicio, no solo
   el nuevo. El fallo contra el que protege esto es un reinicio que en silencio
   pierde una clave al añadir otra — la ventana en que `--allow` se reconstruye
   desde `peers.json` y una entrada no serializa.

**El paso 4 es el que importa.** Añadir un peer y perder dos debería ser imposible,
y hoy nada te diría que ocurrió.

---

## 7. Qué NO entra, y por qué

- **Transcripts compartidos.** Se pide que los agentes hablen, no que se fusionen
  documentos. Un transcript compartido es un problema de sincronización
  (causalidad, conflictos, escrituras parciales) que esto no necesita resolver.
- **Retransmisión por un tercero.** Todo relay es una parte que ve el tráfico.
  Directo entre peers sobre el túnel, o nada.
- **Añadir al otro lado automáticamente.** Si A añade a B y B añade a A solo, la
  lista de permitidos deja de ser una decisión. El humano de B debe actuar.
- **Nivel 3 por defecto.** `full` incluye dirigir. El defecto es nivel 1.
- **Federación entre organizaciones.** El modelo de amenaza aquí son dos humanos
  que ya confían. Más allá de eso hace falta un motor de políticas que este diseño
  evita explícitamente.
- **Recarga en caliente.** `[?]` — si `tailcat` llega a tenerla, §1 y §6 se
  simplifican mucho. Mientras tanto, el diseño asume reinicio y hace visible el
  reinicio en vez de fingir que no existe.

---

## 8. Orden de implementación, y qué hay que arreglar antes

**Antes de cualquier trabajo de federación, esto son defectos de lo que ya existe:**

1. **`serve_args` no pasa `--allow`** (`server/src/tailcat.rs:71-77`), así que hoy
   el túnel **acepta a todos los clientes**:

   ```
   tailcat serve --help
     --allow STRING ... If empty, all clients are allowed.
   ```

   Un túnel sin `--allow` es una puerta abierta al puerto servido. **Esto no es una
   funcionalidad de federación; es un hueco del daemon actual**, y debe cerrarse
   antes de federar nada encima.

2. **El campo único `child`** (`server/src/tailcat.rs:55`) sin supervisión del hijo
   muerto significa que un túnel caído se lee como «peer apagado» desde fuera. El
   estado debe distinguir «lo paré yo» de «se murió».

3. **`TailcatStatus` tiene `error: String`** (`server/src/tailcat.rs:48`) y
   ningún tipo legible por máquina. Una cadena no se puede ramificar; los cuatro
   estados del §5 necesitan variantes con nombre.

**Después, en orden:**

| Paso | Trabajo | Por qué aquí |
| --- | --- | --- |
| 1 | `--allow` desde `peers.json`, reinicio al cambiar, `restartingUntil` | cierra la puerta abierta; hace honesto el reinicio |
| 2 | CRUD de `peers.json` + escritura atómica | modelo de datos, sin red |
| 3 | Verbo `probe` con las tres sondas | primer uso real del §5; testeable sin red |
| 4 | Endpoint de federación con auth por clave | el punto de aplicación de niveles |
| 5 | Aplicación del nivel por petición | hace significativo el nivel 1 |
| 6 | UI: lista de peers con estado medido | al final, porque pinta estados que producen 1–5 |

---

## 9. Lo que no pude verificar, y lo que después medí

Tres hechos estaban abiertos al escribir este diseño. Dos están respondidos por
experimento; uno sigue abierto.

### `[?]` 1 — RESPONDIDO: la clave de nodo **no** llega a un puerto proxeado

`$TAILCAT_PEER_KEY` está documentada para los servicios `exec` y `ssh`, que lanzan
un proceso y le pasan un entorno. Un proxy de puerto reenvía bytes y no lanza nada,
así que la variable no tiene por dónde entrar. Medido, no inferido.

El experimento: un servidor local en el puerto proxeado devuelve la variable que ve.

```
tailcat genkey --client --key=probe-client      → nodekey:09c682c2...
tailcat genkey --key=probe-server
tailcat serve --json --key=probe-server --allow="nodekey:09c682c2..." 18082
```

El servidor, detrás del túnel, respondió:

```
KEY=NULL;ADDR=NULL
```

**Consecuencia, y es bloqueante y no nota al pie:** la identidad no puede venir del
transporte a nivel de puerto. Los niveles 2 y 3 necesitan su propio handshake sobre
la clave fijada, no una cabecera que el peer pueda falsificar. El §3 y el §4 valen
tal como están para el caso de nivel 1, y no deben extenderse a 2 y 3 sin ese
handshake.

### `[?]` 2 — RESPONDIDO: la dirección no era el problema

El primer intento usó `--key=new`, identidad efímera, y su ping falló. Un segundo
intento con clave persistente falló igual, lo que descartó la rotación de
dirección. **La causa era autorización, no una dirección caducada.**

### La medición que convierte el §5 de propuesta en demostración

El mismo experimento produjo un segundo resultado, y es el que importa más que la
variable:

| Cliente | Exit | Resultado |
| --- | --- | --- |
| En `--allow` | **0** | conecta, llega al servidor local |
| Fuera de `--allow` | **1** | `tailcat Ping: context deadline exceeded` |

**Un peer al que no se le permite y un peer apagado son indistinguibles desde
fuera.** No por accidente: la denegación de acceso y la ausencia se parecen en casi
todo protocolo de red, a propósito.

Así que las tres sondas del §5 no son una elegancia. Son **la única forma de
distinguir dos estados que el transporte confunde deliberadamente.** Eso ya es una
propiedad medida del binario, no una preferencia de diseño.

### Confirmación independiente, y lo que descarta

El mismo `[?]` 1 se ejecutó por separado contra un segundo túnel y devolvió la misma
respuesta, `PEER_KEY=<absent>`. Ese experimento midió además el camino:

```
ping → pong en 800µs via 192.168.2.20:51634   ← directo, sin DERP
```

**En red local el túnel toma camino directo, no el relay.** Así que la región DERP
no es fuente de latencia ni de fallo aquí, y un operador no puede culpar al relay
de un peer que no responde.

Dos experimentos independientes, misma respuesta. Eso es una medición, no una
suposición.

### `[?]` 3 — sigue abierto

**Si la región DERP, y por tanto la dirección, es estable entre reinicios con
`--key` fijo.** El comentario en `server/src/tailcat.rs:62-68` afirma que la
dirección sobrevive; no se ejecutó un reinicio para confirmarlo byte a byte.

### Qué cambia esto en el plan

Sin la clave del transporte, el handshake es obligatorio — y eso es buena noticia
para la secuencia: **el handshake es ortogonal al túnel y puede construirse y
probarse en loopback, sin túnel ninguno.** El túnel ya está probado (`pong`, por
debajo del milisegundo, camino directo). Partir las dos mitades divide el riesgo.

---

## 10. La frase única

**El túnel decide quién puede alcanzarme; el daemon decide qué puede hacer; y
`probe` es lo único autorizado a decir qué fallo ocurrió.**
