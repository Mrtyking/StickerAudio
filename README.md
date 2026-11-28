# StickerAudio Bot

Bot de WhatsApp construido con **Baileys v7** + **FFmpeg** para convertir videos, GIFs e imágenes en **Stickers con Sonido nativos de WhatsApp (Sound Stickers)**.

Cuando alguien envía un video o GIF en el grupo o comunidad configurada (de forma automática o con el comando `#s+a`), el bot:
1. Reacciona al mensaje con `⌛`.
2. Convierte la parte visual a WebP animado (`512×512`, < 1 MB) con metadatos EXIF de WhatsApp (`sticker-pack-name`, `sticker-pack-publisher` y `sound-sha256`).
3. Extrae y codifica la pista de audio en **Ogg/Opus** (`audio/ogg; codecs=opus`, mono, 48 kHz, < 1 MB).
4. Envía el sticker nativo con audio usando la estructura protobuf de WhatsApp (`audioStickerMessage` campo `134` → `StickerMessage` + `AudioMessage` campo `26`), citando el mensaje original.
5. Cambia la reacción a `✅`.

---

## Requisitos

- **Node.js** `>= 20`
- **FFmpeg** y **FFprobe** disponibles en el `PATH` del sistema (con soporte para `libwebp_anim`, `libwebp` y `libopus`), o configurados mediante `FFMPEG_PATH` / `FFPROBE_PATH` en `.env`.

Verifica FFmpeg en tu terminal:

```bash
ffmpeg -version
ffprobe -version
```

---

## Instalación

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

---

## Configuración (`.env`)

1. **Conexión a WhatsApp**
   - **Código QR (por defecto):** deja `PAIRING_PHONE_NUMBER=` vacío y escanea el QR que aparece en la terminal.
   - **Pairing Code:** coloca tu número en `PAIRING_PHONE_NUMBER` (código de país + número sin `+` ni espacios, por ejemplo `5215512345678`) y vincula con el código de 8 dígitos desde WhatsApp → *Dispositivos vinculados* → *Vincular con número de teléfono*.

2. **Grupos y Comunidades autorizadas**
   - Inicia el bot una primera vez (`npm run dev`). Al conectar, imprimirá en consola todos tus grupos y comunidades con su ID (`120363...@g.us`) y su comunidad padre (`linkedParent`).
   - También puedes escribir `#id` en cualquier grupo desde la cuenta conectada (o desde un número agregado en `OWNER_JIDS`).
   - Agrega el ID en `.env`:
     - Para un grupo puntual: `ALLOWED_GROUPS=120363XXXXXXXXXXXX@g.us`
     - Para **todos los subgrupos de una Comunidad**: `ALLOWED_COMMUNITIES=120363YYYYYYYYYYYY@g.us`

3. **Pack y autor del sticker**
   - `STICKER_PACK_NAME=StickerAudio`
   - `STICKER_AUTHOR=Mrtyking`
   - `STICKER_EMOJI=🔊`

4. **Modo de disparo**
   - `AUTO_STICKER_IN_ALLOWED_GROUPS=true`: convierte automáticamente cualquier video o GIF enviado al grupo autorizado sin necesidad de comando, **y además** permite comandos (`#s+a`, `#s`) en cualquier chat/grupo autorizado.
   - Si prefieres que solo responda al comando `#s+a` (como en el video de referencia), pon `AUTO_STICKER_IN_ALLOWED_GROUPS=false` o usa `#autosticker off` dentro del grupo.

---

## Ejecución

```bash
# Modo desarrollo (TypeScript directo)
npm run dev

# Compilar y ejecutar en producción
npm run build
npm start
```

---

## Comandos disponibles

| Comando | Descripción |
|---|---|
| `#s+a` | Convierte un video, GIF o imagen+audio citado en **Sticker con Sonido** (también acepta `!s+a`, `/s+a`). |
| `#s` | Convierte un video, GIF o imagen en sticker **sin audio**. |
| `#s+a crop` / `#s+a full` | Sobrescribe el ajuste visual (`crop` recorta al centro; `full` mantiene todo el cuadro). |
| `#autosticker on` / `off` | Activa o desactiva la conversión automática sin comandos en el grupo (solo admins/owner). |
| `#id` | Muestra el JID del chat y de la comunidad padre para copiarlo al `.env` (solo admins/owner). |
| `#ayuda` | Muestra los comandos y el estado del modo automático en el chat actual. |

> **Nota sobre compatibilidad:** Para reproducir el sonido de un Sound Sticker, quienes lo reciben en el grupo deben tener una versión reciente de WhatsApp (iOS/Android/Web con soporte de Stickers con Sonido). Si el cliente receptor aún no tiene la función habilitada en su versión de WhatsApp, verá el mensaje como no compatible hasta actualizar la app.

---

## Scripts y pruebas

```bash
npm run typecheck
npm test
npm run build
```
