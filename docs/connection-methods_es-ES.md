---
type: Plan
title: Más métodos de conexión además del túnel Tailcat
description: Qué alcanza hoy al daemon y dónde acaba cada camino de verdad, qué caminos nuevos merece la pena tener, las restricciones que todos deben respetar y un plan por fases que empieza por la documentación.
status: draft
tags: [plan, conexión, túnel, remoto]
generated: { by: process:sofy-session-01a2117c, at: 2026-12-20T13:30:00+01:00 }
---

# Más métodos de conexión además del túnel Tailcat

> **Solo es un plan.** Nada de lo que sigue está implementado por este documento. Lo que se
> describe del comportamiento actual se leyó del árbol; lo relativo a relay-tunnel, de
> `/media/home1/Trabajo/IAI/relay-tunnel/README.md`.

## 1. Qué existe hoy, y dónde acaba cada camino de verdad

| Camino | Cómo funciona hoy | Límite real |
| --- | --- | --- |
| **LAN directa** | El cliente sondea `/api/context` directamente y, si responde, mantiene HTTP + WS contra el daemon (la escalera de alcanzabilidad, `knowledge/architecture/overview.md`). La superficie de dispositivo escucha en `127.0.0.1:43722` por defecto; `device_bind`, `GENTLE_COMPANION_DEVICE_ADDR` o un `GENTLE_COMPANION_PUBLIC_URL` con IP literal le hacen escuchar en una dirección de LAN (`remote_bind_addr`, `server/src/main.rs:239-260`). | Solo la misma red. HTTP plano: ni service worker, ni instalación, ni notificaciones push; recargar fuera de la red falla. |
| **Túnel Tailcat (interruptor)** | `Ajustes → Túnel` ejecuta `tailcat serve --json <puerto>` como hijo, lee la dirección `tc…` y expone el puerto **de dispositivo** a través de DERP. La dirección y el puerto llegan al móvil en la respuesta de reclamo y en el fragmento `#tunnel=&port=` del QR (nunca se envían a un servidor). El cliente cae a él cuando falla el sondeo directo. | Experimental. No hay transferencia binaria por el túnel; recargar la página fuera de la red falla (HTTP plano); hace falta el binario de tailcat; la dirección del túnel es una credencial; el puerto expuesto solo es seguro porque la superficie de dispositivo sigue pidiendo el token. |
| **Proxy inverso / URL pública** | `GENTLE_COMPANION_PUBLIC_URL=https://…` + `GENTLE_COMPANION_ALLOWED_ORIGINS`. Un proxy con certificado de confianza termina TLS delante de la superficie **de dispositivo**. El cliente corre en contexto seguro: instalación PWA, service worker, notificaciones. | Hace falta un nombre público, un certificado y un proxy siempre encendido que alcance el puerto de loopback del dispositivo. Nada que programar; la documentación es escasa. |
| **Consola de administración** | `127.0.0.1:43721`, solo loopback, impuesto al arrancar (`listen_addr`, `server/src/main.rs:57-88`; `server/src/listen_policy.rs`: «loopback is the only accepted kind»). | **Nunca se expone.** Ni por ninguno de los métodos siguientes, ni por ningún proxy. |

Sobre qué significa hoy «el servidor distingue lo local de lo ajeno»: **no** mira la dirección de origen. Tiene dos superficies con guardas distintas: la consola es solo loopback (sin credencial, origen estricto) y la superficie de dispositivo valida `Origin` más un token bearer de dispositivo en cada ruta (`knowledge/architecture/http-surfaces.md`, `auth.md`). Una red no es «de confianza» por sí misma.

## 2. Métodos nuevos razonables

### a. relay-tunnel como sidecar
`relay-tunnel` (Go, QUIC, agujereado de NAT con relay de reserva) conecta dos máquinas a través de un **servidor de rendezvous** (señalización WS `:7000` + UDP `:7001` de reflexión tipo STUN y relay de reserva). `expose` corre en la máquina a alcanzar y es deny-by-default (`--allow-dial` / `--allow host:port`); `connect` corre en el cliente y da `-L [laddr:]lport:rhost:rport` (o `-D` SOCKS5). QUIC/TLS 1.3 de extremo a extremo, la huella del certificado efímero del host fijada por el canal de señalización; el servidor ve cifrado.

Aplicado a lo nuestro:
- En el host: `relay-tunnel expose --server wss://<rendezvous>/signal --allow 127.0.0.1:43722` — **solo el puerto de dispositivo**, nunca el `43721`.
- En el cliente: `relay-tunnel connect --server … --code CODE -L 127.0.0.1:9000:127.0.0.1:43722` y abrir `http://127.0.0.1:9000`.
- Costes: un servidor de rendezvous que ambos extremos alcancen (propio — recomendado — o de terceros); UDP de salida (y el puerto UDP del servidor abierto); el código de sesión es un secreto que condiciona el emparejamiento; y hace falta un agente en el cliente, así que **es una respuesta para escritorio/portátil, no para un navegador de móvil** (un móvil necesitaría un cliente relay-tunnel nativo o de Termux).
- Origen: el navegador abre `http://127.0.0.1:9000`, que **no** está en la lista permitida de la superficie de dispositivo (lista los orígenes de loopback del puerto *remoto*, la URL pública y `GENTLE_COMPANION_ALLOWED_ORIGINS`) → hay que añadir `GENTLE_COMPANION_ALLOWED_ORIGINS=http://127.0.0.1:9000`. No hace falta código para eso.
- Confianza: un binario Go de terceros es cadena de suministro; el servidor de rendezvous ve metadatos (quién, cuándo, volumen) aunque no el contenido; puede negar servicio.

### b. Proxy inverso público (ya soportado)
No hay nada que construir para que funcione. Falta **recetario** (Caddy, nginx, Cloudflare Tunnel) y un hueco pequeño: `GENTLE_COMPANION_ALLOWED_ORIGINS` es solo variable de entorno mientras `public_url` es un campo de Ajustes; un campo de Ajustes para orígenes extra haría la combinación alcanzable desde la consola. Es el único camino que además ofrece HTTPS para PWA/notificaciones.

### c. Tailscale / red privada
Sin código: instalar Tailscale en ambos extremos, poner `device_bind` (o la URL pública) a la IP de la tailnet y añadir ese origen. El daemon ya permite un bind de dispositivo fuera de loopback. Merece una receta en la documentación; cuesta una cuenta e instalación de tailnet.

### d. Cloudflare Tunnel / frp / ssh -R
Los tres son proxies inversos con otro nombre: apuntarlos a `127.0.0.1:43722` y poner `GENTLE_COMPANION_PUBLIC_URL` al nombre https resultante. Cloudflare Tunnel da HTTPS gratis; `ssh -R` necesita un servidor; frp necesita un servidor. Solo recetas.

### e. LAN directa (ya funciona)
Ya es el primer peldaño de la escalera. Nada que añadir salvo documentar `device_bind` y el límite del HTTP plano; el descubrimiento mDNS es agradable pero no un hueco.

### Recomendación, por orden
1. **Documentación + el campo de Ajustes de orígenes permitidos** (llega al mayor número con el menor código): recetas para proxy inverso, Cloudflare Tunnel, `ssh -R`, Tailscale, y el sidecar relay-tunnel como camino avanzado.
2. **relay-tunnel como sidecar documentado primero** (sin código: el operador ejecuta `expose` + `connect`, pone el origen) — el único método que funciona sin IP pública **y** sin depender del relay de un solo proveedor, y el único que mantiene el tráfico entre pares cuando puede.
3. Automatizar el sidecar tras un interruptor de Ajustes (como tailcat) solo cuando se haya usado a mano lo bastante para conocer sus modos de fallo.
4. Sin lógica de «Wi-Fi de confianza» y sin ninguna nueva puerta de autenticación (ver abajo).

## 3. Restricciones que todo método debe respetar

Es la mitad del plan que no cambia con el método:

1. **La consola de administración es solo loopback y no se expone nunca.** `listen_policy` rechaza al arrancar cualquier otra dirección de administración; cualquier túnel o proxy debe reenviar solo `127.0.0.1:43722` (el puerto de dispositivo). Un método que no pueda limitarse a un puerto no es aceptable.
2. **La superficie de dispositivo conserva sus dos guardas**: `require_device_origin` (lista permitida = orígenes de loopback de la dirección remota real + `GENTLE_COMPANION_PUBLIC_URL` + `GENTLE_COMPANION_ALLOWED_ORIGINS`) y el token bearer de dispositivo en cada ruta (HTTP `Authorization: Bearer`, WS subprotocolo `token.<token>`). Un nombre, puerto o host estático nuevos añaden un origen permitido — a propósito, por el operador.
3. **HTTPS es el único camino a la PWA y a las notificaciones.** Service worker, instalación y push exigen contexto seguro: un certificado real para un nombre real (proxy inverso, Caddy, Cloudflare Tunnel; `pairing_https` autofirmado no basta en una IP pelada). Un camino HTTP plano sigue sirviendo para la sesión viva pero no para recargar fuera de la red.
4. **El emparejamiento sigue con el QR**: token de invitación (64 hex) + código (8 hex, 32 bits, limitado a 10 fallos / 600 s); el QR es `{public_url}/pair?invite=…` y, cuando hay coordenadas, un fragmento `#tunnel=&port=` que los navegadores nunca envían a un servidor. Cualquier método nuevo entrega sus coordenadas igual (respuesta de reclamo + fragmento), nunca por una petición.
5. **Los secretos fuera del servidor y de los logs**: la dirección de tailcat y el código de sesión de relay-tunnel son credenciales — trátalos como un código de emparejamiento; nunca en un fichero publicado, un log o una query string.
6. **Sin caso especial «Wi-Fi de confianza» hoy, y ninguno propuesto.** Ese concepto no existe en el árbol (grep por `README.md`, `docs/`, `knowledge/` y `server/src/`: nada). El token de dispositivo es barato y se comprueba en cada ruta; saltarlo en una «red conocida» convertiría cada red así en un sitio donde el token no hace falta. Si el producto quiere más adelante una red de confianza, es una decisión aparte con su propio plan, no una propiedad de un método de conexión.

## 4. Si se adoptara relay-tunnel: qué habría que tocar

- **Servidor de rendezvous**: ¿propio? El README dice que el servidor hace falta al iniciar la sesión y durante toda la sesión relevada; uno propio es un binario más + UDP 7001 abierto + TLS en la señalización (`wss://`). Usar el de otro es exposición de disponibilidad y metadatos sin contrato. Recomendación: que el operador aporte la URL (`relay_server_url`), documentado; opcionalmente documentar una unidad systemd.
- **Modelo de Ajustes**: el de tailcat es `tailcat_enabled: bool`, `tailcat_address: String`, `tailcat_port: u16` en `config.rs:58-66`, persistido en `state.json`, arrancado/parado en `main.rs:3676-3745` con un proceso hijo y un espejo de loopback cuando el bind de dispositivo no es loopback. relay-tunnel lo replicaría: `relay_tunnel_enabled`, `relay_server_url`, `relay_code` (secreto), quizá `relay_local_port`. **Por sesión no es posible por naturaleza**: la superficie de dispositivo es un único escuchador de todo el daemon; todas las sesiones de Pi detrás comparten el puerto. «Por sesión» solo podría significar por instancia del daemon.
- **Daemon**: un proceso hijo como tailcat (`expose`), leyendo el código que imprime, guardándolo, reiniciando al cambiar el ajuste, limpiándolo al desactivar, y un objetivo de loopback igual que tailcat.
- **Lado cliente**: `connect` corre donde está el navegador — en un escritorio, el portátil; el navegador del móvil no tiene cliente relay-tunnel. Así que la UI no puede marcarlo desde el móvil salvo que enviáramos un cliente nativo o usáramos un proxy.
- **UI**: una tercera opción en `Ajustes → Túnel` (off / tailcat / relay-tunnel), mostrando el servidor de relay, el código de sesión con copia + QR, y estado como el verde/ámbar/rojo de tailcat. Nada más cambia en la consola ni en la superficie de dispositivo.
- **Tests**: parseo y validación de config; un hijo falso como los tests de tailcat (`tailcat_tests.rs`) para arrancar/reiniciar/parar; nada de extremo a extremo en CI sin servidor de rendezvous (sería una comprobación manual documentada).
- **Interruptor**: sí, tras un interruptor de Ajustes como tailcat, apagado por defecto — toda la función es «otra forma de salir», no un valor por defecto.

## 5. Fases

| Fase | Qué | ¿Código? | Valor |
| --- | --- | --- | --- |
| **0** | Recetas en el README: proxy inverso (Caddy/nginx), Cloudflare Tunnel, `ssh -R`, Tailscale, LAN `device_bind`, y el sidecar relay-tunnel a mano. Más el campo de Ajustes de orígenes permitidos. | solo docs (el campo es un pequeño añadido a Ajustes) | La mayoría de usuarios ya pueden alcanzar el daemon hoy; la documentación vuelve usables los caminos soportados. |
| **1** | Sidecar relay-tunnel documentado y probado (instalado por el operador, no lanzado por el daemon): comando `expose`, comando `connect`, el único origen permitido, la higiene del código de sesión. | ninguno | Funciona hoy sin IP pública; el único método nuevo que apenas depende de un servidor que ejecutemos nosotros. |
| **2** | Interruptor relay-tunnel gestionado por el daemon (hijo como tailcat, código en ajustes, estado + QR en Ajustes → Túnel). | medio | Sin pasos de terminal para el usuario. |
| **3** | Extras opcionales solo si se piden: cliente nativo para móviles; recetas de autoconfiguración; mDNS. | grande | — |

**Mínimo de la fase 1 que da valor sin tocar código**: el sidecar relay-tunnel más una variable de entorno. En el host:

```
relay-tunnel expose --server wss://<rendezvous>/signal --allow 127.0.0.1:43722
```

en el cliente:

```
relay-tunnel connect --server wss://<rendezvous>/signal --code <CODE> -L 127.0.0.1:9000:127.0.0.1:43722
```

y `GENTLE_COMPANION_ALLOWED_ORIGINS=http://127.0.0.1:9000` en el daemon.

## Riesgos que conviene dejar escritos

- **Una segunda superficie expuesta es una segunda oportunidad de exponer la consola.** Solo el puerto de dispositivo; el de administración no se reenvía nunca.
- **Los orígenes permitidos crecen con cada camino.** Un host estático público o un puerto localhost nuevo es un origen en el que el daemon confiará para upgrades de WebSocket y mutaciones; el operador debe añadirlo a propósito.
- **Binarios y servidores de terceros** (relay-tunnel, tailcat, Cloudflare): cadena de suministro y metadatos. El payload de relay-tunnel sigue cifrado con QUIC por el relay; el servidor de rendezvous sigue sabiendo quién se encuentra con quién.
- **El hueco del móvil**: relay-tunnel tal como está diseñado es un cliente de escritorio. Un móvil necesita un proxy con HTTPS (el camino del proxy inverso), no este.
- **Dos túneles experimentales a la vez** (tailcat + relay-tunnel) multiplican los modos de fallo; los ajustes deben dejar obvio cuál está activo, y la escalera del cliente hoy solo conoce dos peldaños.

## Fuentes leídas

- `/media/home1/Trabajo/IAI/relay-tunnel/README.md` (funciones, dos puertos, expose/connect, flags de política, cómo funciona, resiliencia, modelo de seguridad, hoja de ruta).
- `knowledge/architecture/overview.md` (dos superficies, escalera de alcanzabilidad), `http-surfaces.md` (reglas de origen), `auth.md` (ciclo de vida de credenciales, invitaciones, revocación), `process-model.md` (decisión de bind).
- `README.md`: «Tailcat tunnel» y «Serving the client over HTTPS», tabla de variables de entorno.
- `server/src/main.rs` (`listen_addr`, `remote_bind_addr`, hijo tailcat alrededor de `:3676-3745`), `server/src/listen_policy.rs`, `server/src/config.rs` (campos de ajustes).
