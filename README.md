# pi-telegram

Puente privado de topics de Telegram para Pi. Cada instancia conserva un topic persistente y envía sus Rich Messages salientes directamente mediante Bot API. Los nombres de topics son inmutables después de crearse: no se llama a `editForumTopic` ni se envían avisos online/offline.

## Arquitectura

Un **hub genérico** ejecutado con Bun es el único proceso que consume `getUpdates` para el bot. Expone WebSocket autenticado a los clientes Pi de cualquier máquina. Un cliente registra `instanceId`, `chatId` y `threadId`; el hub reenvía el `TelegramMessage` al topic registrado que esté online. El protocolo JSON está versionado (`version: 1`) y la primera trama incluye el secreto compartido. Los clientes reconectan con backoff exponencial. El hub no conoce ni depende de exe.dev.

El cliente aplica de nuevo autorización, routing y estado local antes de entregar mensajes. `/status` y `/mute` se ejecutan localmente y nunca se envían al LLM; el resto se entrega a Pi. Los topics se crean perezosamente en el primer envío saliente y entonces se registran en el hub.

El offset de Bot API se guarda atómicamente en el directorio de datos del hub, con permisos `0700/0600`. En su primera inicialización el hub consulta sólo el último update y lo descarta; después procesa desde el offset persistido. `hub.lock` impide iniciar dos pollers en el mismo directorio de despliegue.

## Configuración

Los clientes leen variables de entorno o `~/.pi/agent/telegram.json`:

```json
{
  "botToken": "…",
  "allowedUserId": 123456,
  "privateChatId": 123456,
  "hubUrl": "wss://hub.example.invalid/telegram",
  "hubSecret": "un-secreto-largo"
}
```

Equivalentes: `PI_TELEGRAM_BOT_TOKEN`, `PI_TELEGRAM_OWNER_USER_ID`, `PI_TELEGRAM_PRIVATE_CHAT_ID`, `PI_TELEGRAM_HUB_URL`, `PI_TELEGRAM_HUB_SECRET` y `PI_TELEGRAM_DATA_DIR`. El token y secreto nunca se registran en logs. El hub usa además `PI_TELEGRAM_HUB_HOST` (por defecto `127.0.0.1`) y `PI_TELEGRAM_HUB_PORT` (por defecto `8787`). Para arrancarlo:

```bash
bun install
PI_TELEGRAM_HUB_SECRET='…' bun run hub
bun run validate
```

Mantenga secretos fuera del repositorio.

## Despliegue

El hub debe tener una única instancia por directorio de estado. Publique el WebSocket mediante HTTPS/WSS con el reverse proxy que corresponda a su red; no asuma puertos directos ni un hostname concreto.

### exe.dev

exe.dev es una VM Linux persistente. En producción use `systemd` (tmux sólo para depuración), secretos fuera del repositorio y un reverse proxy HTTPS/WSS según el routing real de la VM. Ejemplo deliberadamente genérico de unidad:

```ini
[Service]
WorkingDirectory=/ruta/al/repo
EnvironmentFile=/ruta/privada/pi-telegram.env
ExecStart=/ruta/a/bun run hub
Restart=always
```

Ajuste usuario, rutas, proxy y certificados a la VM; este proyecto no despliega ni presupone esos valores.

Los nombres visibles siguen el contexto Git: `repo` en la rama principal, `branch · repo` en otras ramas y el directorio fuera de Git. La actividad de subagentes sólo bloquea la quiescencia de salida; nunca se reenvía a Telegram.
