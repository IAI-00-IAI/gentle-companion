# Métodos de conexión — guía para el operador

Cómo llegar a la **superficie de dispositivo** del companion desde un navegador, un bloque por
método, con los ajustes exactos, los comandos y el resultado que cabe esperar. Cada bloque
termina con sus límites y cómo deshacerlo.

**Por qué estos métodos, y qué debe respetar cada uno:** [connection-methods_es-ES.md](connection-methods_es-ES.md)
([en](connection-methods.md)). Esta guía es el cómo; ese plan es el porqué.

**Estado del código que describe esta guía** (main en `65f5e9f` y posteriores):

- Hay **tres interruptores de túnel independientes**: `tailcatEnabled`, `portalEnabled`,
  `sshEnabled`. **Se pueden encender a la vez** — el selector único (`tunnelMode`) está
  aparcado en la rama `feat/tunnel-mode` y **no** está en este código. Esta guía documenta lo
  que hace el código hoy.
- La **supervisión** del portal (un relay que deja de servir se detecta, la URL muerta deja
  de anunciarse, el hijo se sustituye con backoff) entró en `8e7e76f`; **el portal antiguo
  sin supervisión ya no existe**. Esta guía es para `65f5e9f` y posteriores.

## Qué se alcanza, y dónde viven los ajustes

| Superficie | Dirección | Nota |
| --- | --- | --- |
| **Superficie de dispositivo** | `127.0.0.1:43722` (por defecto; `deviceBind` o `GENTLE_COMPANION_DEVICE_ADDR`) | Es lo que alcanza **cada** método de esta guía. Empareja dispositivos, sirve la API y la interfaz. Exige token de dispositivo en toda ruta y un `Origin` admitido. |
| **Consola de administración** | `127.0.0.1:43721` | Solo loopback, **nunca** se expone con ningún método de aquí. |
| **Superficie HTTPS del dispositivo** (opcional) | puerto de dispositivo + 1 = `43723` (`GENTLE_COMPANION_TLS_PORT`) | Se activa con `GENTLE_COMPANION_TLS_CERT` / `GENTLE_COMPANION_TLS_KEY` (o el interruptor autofirmado). Ver [daemon-tls_es-ES.md](daemon-tls_es-ES.md). |

Todo se configura en **Ajustes → Túnel** y **Ajustes → Dispositivo** (o con los mismos nombres
por `PUT /api/settings`). Lecturas útiles mientras se sigue un bloque:

```sh
curl -s http://127.0.0.1:43721/api/context | python3 -m json.tool   # versión, build, si es remota
curl -s http://127.0.0.1:43721/api/settings | python3 -m json.tool  # estados + URLs descubiertas
```

Un cambio de ajustes es un cuerpo JSON parcial; los campos omitidos se quedan como estaban:

```sh
curl -s -X PUT http://127.0.0.1:43721/api/settings \
  -H 'content-type: application/json' \
  -d '{"publicUrl":"http://192.168.2.11:43722"}'
```

Después de cambiar el **bind** (`deviceBind`) **reinicia el daemon**: el bind se hace al
arrancar y la consola registra `the device-surface bind address changed; restart the daemon`.

Nombres de campo que se usan abajo, tal cual en `GET`/`PUT /api/settings`:
`publicUrl` · `deviceBind` · `allowedOrigins` · `tailcatEnabled` · `tailcatPort` ·
`tailcatAddress` · `portalEnabled` · `relayUrl` · `portalName` · `portalUrl` ·
`sshEnabled` · `sshHost` · `sshUser` · `sshPort` · `sshKeyPath` · `sshRemoteBind`.
Estados que devuelve la misma lectura: `tailcatStatus`, `portalStatus`, `sshStatus`,
`tailcatQrSvg`, `portalQrSvg`.

---

## 1 · LAN directa

**Necesitas:** un teléfono/ordenador en la **misma red** que el daemon. Nada más.

1. Ata la superficie de dispositivo a una dirección de la LAN y dile al daemon qué dirección
   publicar:
   ```sh
   curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' \
     -d '{"deviceBind":"0.0.0.0:43722","publicUrl":"http://192.168.2.11:43722"}'
   ```
   (cambia `192.168.2.11` por la dirección LAN de esta máquina). Reinicia el daemon.
2. En el teléfono, abre `http://192.168.2.11:43722`. El cliente sondea `/api/context`; cuando
   responde, se queda en el camino directo.
3. Empareja desde **Ajustes → Dispositivos** (o con el QR, que codifica `publicUrl`).

**Resultado esperado:** `curl -s http://192.168.2.11:43722/api/context` contesta `200` con
JSON (`"remote": true`); la interfaz carga en esa dirección; el emparejamiento funciona.

**Límites:** solo la misma red. HTTP plano: sin service worker, sin instalación, sin avisos.
El token de dispositivo se sigue exigiendo en toda ruta.

**Deshacer:** borra `deviceBind` y `publicUrl` (o pon el valor anterior), reinicia el daemon:
```sh
curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' \
  -d '{"deviceBind":"","publicUrl":""}'
```

---

## 2 · Túnel Tailcat

**Necesitas:** el binario `tailcat` (incluido en Linux y Windows; en macOS `brew install
tailcat`), que se encuentre en `PATH`, en el directorio de trabajo o en `bin/`.

1. Actívalo: **Ajustes → Túnel → Tailcat** (o `PUT /api/settings {"tailcatEnabled":true}`).
   Con `tailcatPort` en `0` reenvía al puerto de dispositivo.
2. El daemon arranca `tailcat serve --json --key <directorio de datos>/tailcat/default.private.json
   --allow <peers> <puerto>` y guarda la dirección en `tailcatAddress` (`tc…`).
3. **Ajustes → Túnel** muestra la dirección con botón de copiar y un QR (`tailcatQrSvg`
   codifica la URL de emparejamiento con `#tunnel=<dirección>&port=<puerto>` en el fragmento
   — el fragmento nunca llega a un servidor). Escanéalo desde el teléfono fuera de la LAN.

**Resultado esperado:** `GET /api/settings` muestra
`"tailcatStatus": {"enabled": true, "running": true, "address": "tc…", "port": 43722, "error": ""}`;
el teléfono carga y empareja.

**Límites:** experimental; HTTP plano por el túnel (sin PWA; recargar fuera de la red falla);
sin transferencias binarias por el túnel; la dirección es una credencial; el relay es de
terceros (DERP de Tailscale).

**Deshacer:** **Ajustes → Túnel → Tailcat apagado** (`{"tailcatEnabled":false}`) — para el
hijo y limpia `tailcatAddress`.

---

## 3 · Red privada (Tailscale / WireGuard)

**Necesitas:** la misma red privada en la máquina del daemon y en el teléfono (Tailscale,
WireGuard o cualquier VPN con direcciones enrutables). Sin túnel y sin servidor público.

1. Apunta la dirección de la máquina del daemon en esa red, p. ej. `100.64.0.5`.
2. Publícala:
   ```sh
   curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' \
     -d '{"deviceBind":"100.64.0.5:43722","publicUrl":"http://100.64.0.5:43722"}'
   ```
   Reinicia el daemon.
3. En el teléfono (en la misma red privada) abre `http://100.64.0.5:43722` y empareja.

**Resultado esperado:** `curl -s http://100.64.0.5:43722/api/context` → `200` JSON; la
interfaz carga y empareja.

**Límites:** solo llegan los dispositivos de esa red privada — que es justo la idea (no se
publica nada). Sigue siendo HTTP plano: para la PWA y los avisos añade HTTPS (ver
[daemon-tls_es-ES.md](daemon-tls_es-ES.md), o sírvela con un proxy del bloque 8).

**Deshacer:** borra `deviceBind` / `publicUrl` y reinicia.

---

## 4 · Túnel Portal — relay propio

**Necesitas:** un host público (un VPS) con un dominio (p. ej. `relay.example.com`) cuyo
certificado obtenga el relay por ACME (p. ej. con un token de DNS de Cloudflare), el puerto
443 libre y `go` para construir dos binarios.

1. Construye los binarios (`portal` en la máquina del daemon, `portal-relay` en el VPS):
   ```sh
   git clone https://github.com/gosuda/portal-tunnel
   cd portal-tunnel
   go build -trimpath -ldflags "-s -w" -o portal-relay ./cmd/relay-server
   go build -trimpath -ldflags "-s -w" -o portal       ./cmd/portal-tunnel
   sudo install -m 0755 portal-relay /usr/local/bin/   # en el VPS
   sudo install -m 0755 portal       /usr/local/bin/   # en la máquina del daemon
   ```
2. Entorno del VPS, `/etc/portal-relay.env`:
   ```dotenv
   PORTAL_URL=https://relay.example.com
   SNI_PORT=443
   IDENTITY_PATH=/var/lib/portal-relay
   APPROVAL_MODE=manual
   # ACME con tu proveedor DNS (ejemplo de Cloudflare)
   ACME_DNS_PROVIDER=cloudflare
   CLOUDFLARE_TOKEN=<token con Zone:Read y DNS:Edit>
   ```
3. Unidad systemd del VPS, `/etc/systemd/system/portal-relay.service`:
   ```ini
   [Unit]
   Description=Portal relay
   After=network-online.target
   Wants=network-online.target

   [Service]
   ExecStart=/usr/local/bin/portal-relay
   EnvironmentFile=/etc/portal-relay.env
   StateDirectory=portal-relay
   User=portal
   Restart=on-failure

   [Install]
   WantedBy=multi-user.target
   ```
   `systemctl enable --now portal-relay`; el registro DNS de `relay.example.com` apunta al
   VPS y `journalctl -u portal-relay -n 30` muestra que arrancó. Con `APPROVAL_MODE=manual`
   aprueba el contrato nuevo en `/admin` del relay (con `ADMIN_TOKEN`), o empieza con `auto`
   para la primera prueba.
4. En la máquina del daemon, **Ajustes → Túnel → Portal**:
   ```sh
   curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' \
     -d '{"portalEnabled":true,"relayUrl":"https://relay.example.com","portalName":"companion"}'
   ```
   (`portalName` es una etiqueta DNS única de ≤63 caracteres; un nombre fijo es lo que mantiene
   la dirección del QR entre reinicios.)
5. El daemon ejecuta `portal expose 127.0.0.1:43722 --relays https://relay.example.com
   --discovery=false --name companion --identity-path <directorio de datos>/portal/identity.json
   --log-format json`. Cuando informa `relay_status state=ready`, la URL pasa a `portalUrl` y a
   **Dirección pública** (`publicUrl`): p. ej. `https://companion.relay.example.com/`.
   **Ajustes → Túnel** muestra la URL, su botón de copiar y el QR de emparejamiento
   (`portalQrSvg`).
6. Compruébalo y ábrelo en el teléfono:
   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' https://companion.relay.example.com/api/context   # 200
   ```

**Resultado esperado:** `GET /api/settings` muestra
`"portalStatus": {"enabled": true, "running": true, "url": "https://companion.relay.example.com/", "relayUrl": "https://relay.example.com", "name": "companion", "error": ""}`,
`portalUrl` y `publicUrl` con esa URL, y un `portalQrSvg` no nulo. La URL contesta `200`; el
teléfono la abre con certificado real (PWA, avisos).

**Dónde termina el TLS:** en el proceso `portal expose` de tu máquina — el relay solo lee el
SNI y reenvía texto cifrado, así que no ve el token de dispositivo. La clave de firma del
certificado del relay sigue dentro del límite de confianza (un relay hostil podría
suplantar).

**Límites:** el relay tiene que seguir siendo alcanzable; siempre se pasa
`--discovery=false`, así que se usa exactamente este relay. Un nombre ya cogido en el relay
cae a la URL canónica. Si el relay deja de servir (`connecting`, `failed`, aprobación,
deselección), el túnel se marca caído, `portalUrl`/`publicUrl` dejan de anunciar la URL
muerta y tras 60 s se sustituye el hijo con backoff (5 s → 60 s); `portalStatus` /
`portal.update` llevan el estado.

**Deshacer:** **Ajustes → Túnel → Portal apagado** (`{"portalEnabled":false}`): para el hijo,
limpia `portalUrl` y la Dirección pública *si la había puesto el portal*; si ya no quieres el
relay, `systemctl disable --now portal-relay`.

---

## 5 · Túnel Portal — un relay público (de terceros)

Igual que el bloque 4, con uno de los relays del registro del proyecto (`registry.json` del
repositorio de portal-tunnel). **Medido el 2026-12-18, uno a uno, 7 s por túnel, `curl
/api/context` sobre la URL anunciada:**

| Relay | Resultado al crearlo |
| --- | --- |
| `https://gosunuts.xyz/` | 200 |
| `https://portal.thumbgo.kr/` | 200 |
| `https://portal.rabbitson87.dev/` | 200 |
| `https://portal.dawnfullstack.com/` | 200 |
| `https://portal.damn.it.com/` | 200 (un túnel nuevo) |
| `https://portal.dps0340.win/` | 200 |
| `https://s-h.day/` | sin línea `ready` |
| `https://kakashit.org` | sin línea `ready` |

**6 de 8 sirven al crearlo.** Y uno de ellos (`portal.damn.it.com`) contestó `200` y minutos
después dejó de contestar TLS (`unexpected eof`) con el hijo aún vivo — el caso para el que se
escribió la supervisión del portal. **Una línea `ready` no garantiza que siga fluyendo.**

1. Ajustes → Túnel → Portal encendido, con una URL concreta de la tabla en `relayUrl`, un
   `portalName`, y sin discovery (el daemon pasa siempre `--discovery=false`):
   ```sh
   curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' \
     -d '{"portalEnabled":true,"relayUrl":"https://portal.rabbitson87.dev/","portalName":"companion"}'
   ```
2. Espera a `portalStatus.running: true` y su `url`; compruébalo con curl como en el bloque 4.

**Límites:** el relay es **de terceros** — ve quién conecta, cuándo y cuánto (metadatos); no
lee el contenido (el TLS termina en tu `portal expose`). Aceptable como último recurso, para
sesiones desechables. La lista de arriba cambia: mide antes de confiar en uno.

**Deshacer:** como el bloque 4.

---

## 6 · SSH — el modo simple (`ssh -L`)

**Necesitas:** acceso SSH a la máquina que ejecuta el daemon (el mismo PC, o cualquier máquina
con `ssh` a ella). **Nada que configurar en el daemon salvo un origen admitido.**

1. Reenvía el puerto de dispositivo por SSH:
   ```sh
   ssh -N -L 8443:127.0.0.1:43722 user@la-maquina-del-companion
   ```
   (usa `-L` sin `-N` si además quieres consola).
2. Añade el origen que verá el navegador — la superficie de dispositivo rechaza orígenes
   desconocidos: **Ajustes → Orígenes extra** (`allowedOrigins`), o
   ```sh
   curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' \
     -d '{"allowedOrigins":["http://127.0.0.1:8443"]}'
   ```
3. Abre `http://127.0.0.1:8443` y empareja. Si emparejas **desde otro dispositivo** por el
   mismo reenvío, pon también `publicUrl` a `http://127.0.0.1:8443` para que el QR apunte ahí.

**Resultado esperado (medido):** `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8443/api/context`
→ `200` con el origen en la lista; **`403`** cuando `http://127.0.0.1:8443` no está en
`allowedOrigins`. Añadido: `200`.

**Límites:** HTTP plano — sin service worker, sin instalación, sin avisos. Para HTTPS, reenvía
al listener TLS del daemon (`ssh -N -L 8443:127.0.0.1:43723 …` con `GENTLE_COMPANION_TLS_CERT/KEY`
configurado y un certificado que cuadre con el nombre que abres) y usa `https://…`; un
certificado autofirmado/local provoca el aviso del navegador y no da el service worker sin
confiarlo.

**Deshacer:** Ctrl-C a la sesión ssh; quita el origen de `allowedOrigins`.

---

## 7 · SSH — el túnel inverso del daemon (`ssh -R`)

**Necesitas:** un host propio con `sshd` (un VPS) y acceso por clave desde la máquina del
daemon (`BatchMode=yes` — sin pregunta de contraseña). **Esta es la variante hacia fuera; los
bloques 6 y 3 no necesitan VPS.**

1. Clave y acceso (en la máquina del daemon):
   ```sh
   ssh-keygen -t ed25519 -f ~/.ssh/companion_tunnel
   ssh-copy-id -i ~/.ssh/companion_tunnel.pub deploy@vps.example.com
   ssh -i ~/.ssh/companion_tunnel -o BatchMode=yes deploy@vps.example.com true   # debe salir 0
   ```
2. **El TLS termina en el daemon (preferido):** dale un certificado real para el nombre que
   apuntará al VPS (`GENTLE_COMPANION_TLS_CERT` / `GENTLE_COMPANION_TLS_KEY`, p. ej. de un
   certificado Let's Encrypt DNS-01) y reinicia el daemon. El listener HTTPS está en el
   puerto de dispositivo + 1 (`43723`, o `GENTLE_COMPANION_TLS_PORT`); el `-R` del daemon apunta
   ahí, así que `sshd` solo mueve texto cifrado.
3. En el VPS: `GatewayPorts yes` en `sshd_config`, recarga sshd y el puerto remoto libre
   (`443`).
4. **Ajustes → Túnel → SSH**:
   ```sh
   curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' -d '{
     "sshEnabled": true,
     "sshHost": "vps.example.com",
     "sshUser": "deploy",
     "sshPort": 22,
     "sshKeyPath": "/home/me/.ssh/companion_tunnel",
     "sshRemoteBind": "0.0.0.0:443",
     "publicUrl": "https://companion.example.com"
   }'
   ```
   `publicUrl` la pones tú: aquí el daemon no descubre ninguna URL. El nombre DNS de
   `publicUrl` apunta al VPS.
5. Mira el estado y la URL:
   ```sh
   curl -s http://127.0.0.1:43721/api/settings | python3 -m json.tool   # sshStatus.running: true
   curl -s -o /dev/null -w '%{http_code}\n' https://companion.example.com/api/context   # 200
   ```

**Resultado esperado:** `"sshStatus": {"enabled": true, "running": true, "host": "vps.example.com", "error": ""}`;
la URL contesta `200` con certificado de confianza; el teléfono la abre (PWA, avisos).

**Medido en local (sin VPS):** con TLS configurado en el daemon, el destino del `-R` es el
listener HTTPS (`43723`), y la URL que se abre es el **bind remoto** que elijas — p. ej.
`ssh -R 127.0.0.1:43740:127.0.0.1:43723 …` lo publica en `localhost:43740`, y `curl -k
https://127.0.0.1:43740/api/context` contesta `200` (el `-k` por el certificado local).
El `43723` interno es el destino, no la dirección a la que se hace curl.

**Límites:** sin TLS configurado en el daemon el `-R` reenvía al puerto de dispositivo en
plano — entonces pon un proxy inverso con el certificado en el VPS y ata el lado remoto a
loopback (`sshRemoteBind: "127.0.0.1:43723"`); ahí el TLS termina en el proxy.
`BatchMode=yes` exige clave o agente; `StrictHostKeyChecking=accept-new` fija la clave del
host al primer contacto (pré-siémbrala con `ssh-keyscan <host> >> ~/.ssh/known_hosts`).
Reconexión con backoff (5 s → 60 s); una salida temprana deja la última línea de stderr en
`sshStatus.error` (p. ej. `Permission denied (publickey)`).

**Deshacer:** **Ajustes → Túnel → SSH apagado** (`{"sshEnabled":false}`) para el hijo y el
supervisor; el resto de la configuración se queda.

---

## 8 · Cloudflare Tunnel / proxy inverso propio

**Necesitas:** un hostname que controles y un proxy que termine TLS y llegue al puerto de
dispositivo en loopback del daemon — `cloudflared`, nginx o Caddy.

1. `cloudflared` (ejemplo):
   ```sh
   cloudflared tunnel login
   cloudflared tunnel create companion
   cloudflared tunnel route dns companion companion.example.com
   ```
   Configuración (`~/.cloudflared/config.yml`):
   ```yaml
   tunnel: companion
   ingress:
     - hostname: companion.example.com
       service: http://127.0.0.1:43722
     - service: http_status:404
   ```
   `cloudflared tunnel run companion` (o instálalo como servicio).
   Con nginx/Caddy el equivalente es `proxy_pass http://127.0.0.1:43722;` detrás de un
   certificado para el hostname.
2. Dile al daemon su origen público — **Ajustes → Dirección pública** (`publicUrl`); el
   hostname entra en la lista de orígenes por `publicUrl` (usa `allowedOrigins` para otros
   hostnames):
   ```sh
   curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' \
     -d '{"publicUrl":"https://companion.example.com"}'
   ```
3. Comprueba:
   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' https://companion.example.com/api/context   # 200
   ```

**Resultado esperado:** la URL contesta `200`; el navegador carga la interfaz por HTTPS (PWA,
avisos) y empareja con el QR construido desde `publicUrl`.

**Límites:** **tu proxy termina el TLS** — su operador (tú, en tu VPS; o Cloudflare) ve las
peticiones en claro, incluido el token de dispositivo. Es la diferencia con los bloques 4 y
7, donde el TLS termina en nuestro proceso. El daemon tiene que ser alcanzable en
`127.0.0.1:43722` desde el proxy (la misma máquina, o el puerto reenviado allí, bloques 6/7).

**Deshacer:** para el proxy/túnel; limpia `publicUrl` (y el hostname de `allowedOrigins` si lo
añadiste ahí).

---

## Ejemplos medidos (las pruebas reales detrás de esta guía)

- **Portal, relay público (0.9.15, 2026-12-18):** relay `portal.damn.it.com`, nombre
  `gentletestpc` → `portalUrl https://gentletestpc.portal.damn.it.com:443`; `curl` → `200
  text/html`; `/api/context` → `200`. Minutos después la misma URL dio `TLS unexpected eof`
  con el hijo `portal expose` aún vivo (antes de que existiera la supervisión); apagar y
  encender el portal dio una URL nueva en `portal.rabbitson87.dev` → `200` otra vez. La tabla
  del bloque 5 es ese mismo barrido.
- **`ssh -L` (bloque 6):** la superficie de dispositivo contestó `200` por el reenvío con
  `http://127.0.0.1:8443` en `allowedOrigins`, y `403` sin él; añadir el origen lo dejó en
  `200`.
- **`ssh -R` con TLS en el daemon (bloque 7):** el `-R` apuntó al listener HTTPS (`43723`)
  a través del bind remoto `127.0.0.1:43740`; `curl -k https://127.0.0.1:43740/api/context`
  → `200`.

Nada más de esta guía se presenta como medido: los bloques describen el comportamiento
instalado, y cuando un paso depende de tu infraestructura (DNS, certificados, una clave SSH)
el paso lo dice.
