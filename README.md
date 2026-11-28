# StickerAudio Bot

Bot de WhatsApp + panel de control en **Discord Components V2** construido con **Baileys v7**, **discord.js v14** y **FFmpeg** para convertir videos, GIFs e imágenes en **Stickers con Sonido nativos de WhatsApp (Sound Stickers)**.

---

## Características

- **Panel Discord Components V2 (`/setuppanel`):**
  - Contenedor V2 en inglés con banner animado (`assets/nobody.gif`), barra lateral de color y botones integrados dentro de cada `Section`:
    - **Generate QR Code:** genera un código **QR en 4K (`3840×3840` PNG)** efímero y se actualiza automáticamente al escanearlo.
    - **Pairing Code:** abre un modal para ingresar el número telefónico y entrega un código de vinculación de 8 caracteres.
    - **Check Status:** muestra estado en vivo, sesión activa, trabajos FFmpeg, grupos/comunidades detectadas y autorizadas.
    - **Disconnect:** cierra sesión en WhatsApp y limpia las credenciales guardadas.
- **Seguridad en Discord:**
  - **Server Whitelist (`DISCORD_ALLOWED_GUILD_IDS`):** si el bot es añadido a cualquier servidor que no esté en la whitelist, se sale automáticamente al iniciar o al dispararse `guildCreate`.
  - **Control por Rol (`DISCORD_ALLOWED_ROLE_ID`):** solo miembros con el rol configurado (o administradores) pueden interactuar con los botones del panel.
- **Stickers con Sonido nativos de WhatsApp:**
  - Reacciona con `⌛` al recibir un video o GIF en el grupo/comunidad autorizada.
  - Convierte el video/GIF a WebP `512×512` (`<= 950 KB`) con metadatos EXIF de WhatsApp (`sticker-pack-name`, `sticker-pack-publisher` y `sound-sha256`).
  - Extrae y codifica la pista de audio en **Ogg/Opus** (`audio/ogg; codecs=opus`, mono, 48 kHz, `<= 950 KB`).
  - Envía el mensaje en formato nativo `audioStickerMessage` (campo `134` → `StickerMessage` + `AudioMessage` campo `26`) citando el mensaje original y cambia la reacción a `✅`.

---

## Requisitos

- **Node.js** `>= 20`
- **FFmpeg** y **FFprobe** disponibles en el `PATH` del sistema (con `libwebp_anim`, `libwebp` y `libopus`), o configurados mediante `FFMPEG_PATH` / `FFPROBE_PATH` en `.env`.

```bash
ffmpeg -version
ffprobe -version
```

---

## Instalación y configuración

```bash
git clone https://github.com/Mrtyking/StickerAudio.git
cd StickerAudio
npm install
cp .env.example .env
```

En Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

Configura las variables principales en `.env`:

- **Discord:** `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_ALLOWED_GUILD_IDS`, `DISCORD_ALLOWED_ROLE_ID`, `DISCORD_BANNER_PATH=./assets/nobody.gif`.
- **WhatsApp:** `STICKER_PACK_NAME`, `STICKER_AUTHOR` (los grupos se activan con `/ready`, sin tocar el `.env`).

---

## Ejecución

```bash
# Modo desarrollo
npm run dev

# Compilar y ejecutar en producción
npm run build
npm start
```

### Uso en Discord

1. Invita el bot al servidor autorizado (`DISCORD_ALLOWED_GUILD_IDS`, solo necesita permisos para enviar mensajes, adjuntar archivos y usar comandos slash; no requiere *Privileged Intents*).
2. Un administrador ejecuta `/setuppanel` en el canal donde quedará el panel permanente.
3. Los usuarios con el rol `DISCORD_ALLOWED_ROLE_ID` pueden pulsar **Generate QR Code** (4K) o **Pairing Code** para vincular WhatsApp.
4. Una vez conectado, ve al grupo de WhatsApp donde quieras usar el bot y escribe **`/ready`** (ver abajo). No hace falta copiar IDs ni tocar el `.env`.

### Activar un grupo con `/ready`

- Escribe `/ready` dentro del grupo (o de la comunidad) desde **tu cuenta vinculada** (o un número de `OWNER_JIDS`). Nadie más puede activarlo.
- El grupo queda en la whitelist y se guarda en `data/group-settings.json`.
- `/unready` lo desactiva. Fuera de los grupos activados el bot no responde.
- Si lo ejecutas en la comunidad padre, quedan activados todos sus subgrupos.
- En Discord, `/wagroup list` (o **Check Status**) muestra los grupos activados.

### Comandos en WhatsApp

| Comando | Descripción |
|---|---|
| `#s+a` | Convierte un video, GIF o imagen+audio citado en **Sticker con Sonido** (también acepta `!s+a`, `/s+a`). |
| `#s` | Convierte un video, GIF o imagen en sticker **sin audio**. |
| `#s+a crop` / `#s+a full` | Sobrescribe el ajuste visual (`crop` recorta al centro; `full` mantiene todo el cuadro). |
| `#autosticker on` / `off` | Activa o desactiva la conversión automática sin comandos en el grupo (solo admins/owner). |
| `#id` | Muestra el JID del chat y de la comunidad padre (solo admins/owner). |
| `#ayuda` | Muestra los comandos y el estado del modo automático. |

---

## Despliegue en Veltramon (vía repositorio)

1. Conecta el repositorio `Mrtyking/StickerAudio` (rama `main`) en tu bot de Veltramon.
2. Comandos: **install** `npm install --ignore-scripts` · **start** `npm run start` (ejecuta TypeScript directo con tsx; no necesita build). También puedes usar el `Dockerfile` incluido.
3. **No subas el `.env`** (está en `.gitignore`). Carga las variables en el panel de Veltramon: `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_ALLOWED_GUILD_IDS`, `DISCORD_ALLOWED_ROLE_ID`, etc. (ver `.env.example`).
4. Si el host no tiene FFmpeg, el bot usa automáticamente los binarios incluidos (`@ffmpeg-installer/ffmpeg` / `@ffprobe-installer/ffprobe`, que funcionan aunque la instalación use `--ignore-scripts`).
5. Mantén `auth_info/` y `data/` en almacenamiento persistente para no perder la sesión de WhatsApp en cada reinicio.

## Scripts y pruebas

```bash
npm run typecheck
npm test
npm run build
```
