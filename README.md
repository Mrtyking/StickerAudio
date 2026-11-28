# StickerAudio Bot

Bot de WhatsApp + panel de control en **Discord Components V2** construido con **Baileys v7**, **discord.js v14** y **FFmpeg** para convertir videos y GIFs en **Stickers con Sonido nativos de WhatsApp (Sound Stickers)** en alta definición y sincronizados al ritmo del audio.

---

## Características

- **Panel y Comandos Discord Components V2 (`/setuppanel` y `/servers`):**
  - `/setuppanel`: despliega el contenedor V2 en inglés con banner animado (`assets/nobody.gif`), estado personalizado `https://nexoauth2.com/`, pie de página `by NexOAuth2` y botones integrados (**Generate QR Code**, **Pairing Code**, **Check Status**, **Disconnect**).
  - `/servers`: muestra en tiempo real los grupos y comunidades de WhatsApp donde el bot está autorizado y funcionando (nombre del grupo, tipo, miembros e ID), ocultando cualquier chat no autorizado.
- **Seguridad y Anti-Spam:**
  - **Server Whitelist (`DISCORD_ALLOWED_GUILD_IDS`):** soporta uno o varios servidores autorizados de Discord simultáneamente; si el bot es añadido a un servidor no autorizado, se sale automáticamente.
  - **Control por Rol (`DISCORD_ALLOWED_ROLE_ID`):** solo miembros con el rol configurado (o administradores) pueden usar el panel.
  - **Detección de sesión/grupo ya vinculado:** tanto en Discord (`/setuppanel`, QR, Pairing Code) como en WhatsApp (`/ready`) detecta si ya está activo y responde sin duplicar ni reiniciar sesiones.
- **Stickers con Sonido HD sincronizados y Multi-Grupo:**
  - **Múltiples grupos/comunidades simultáneos:** cualquier administrador de un grupo donde esté el bot (o el owner / admins delegados con `/addadmin`) puede autorizar el grupo con `/ready`.
  - **Para todos en el grupo autorizado:** una vez autorizado, cualquier miembro o administrador que envíe un video, GIF o **enlace de TikTok / Instagram Reel** recibe su **Sticker con Sonido** automáticamente.
  - **TikTok e Instagram HD sin marca de agua:** al pegar un link de TikTok o Instagram en el grupo, el bot reacciona al enlace (`⏳`), envía el **video en HD sin marca de agua** (`✅`), reacciona enseguida a ese video (`⏳`) y responde con el **Sticker con Sonido** sincronizado (`✅`).
  - **Reacción sin borrar el video:** el bot primero reacciona al video enviado (`⏳`), codifica audio + animación en paralelo, responde citando el video con el sticker HD (`512×512` `lanczos` hasta `24 fps` + audio **Ogg/Opus** `64 kbps` 48 kHz sincronizado con `PTS=0`) y actualiza la reacción (`✅`), conservando el video original en el chat.

---

## Requisitos

- **Node.js** `>= 20`
- **FFmpeg** y **FFprobe** en `PATH` (o descarga automática integrada con `ffmpeg-static` / `@ffprobe-installer/ffprobe`).

---

## Instalación y configuración

```bash
git clone https://github.com/Mrtyking/StickerAudio.git
cd StickerAudio
npm install
cp .env.example .env
```

Configura las variables principales en `.env`:

- **Discord:** `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_ALLOWED_GUILD_IDS`, `DISCORD_ALLOWED_ROLE_ID`, `DISCORD_BANNER_PATH=./assets/nobody.gif`.
- **WhatsApp:** `OWNER_JIDS`, `STICKER_PACK_NAME`, `STICKER_AUTHOR` (los grupos se autorizan en vivo con `/ready`).

---

## Comandos en WhatsApp

La conversión de videos y GIFs en grupos autorizados es **100% automática** para todos los participantes del grupo (miembros y administradores), conservando el video original.

| Comando | Descripción |
|---|---|
| `/ready` | Autoriza el grupo o comunidad actual (cualquier **Admin del grupo**, owner o admin del bot). Si ya está vinculado, avisa sin duplicar. |
| `/unready` | Desactiva el grupo o comunidad actual (Admin del grupo, owner o admin del bot). |
| `/addadmin` | Otorga permisos de admin del bot a otro usuario respondiendo a su mensaje o indicando su número (solo owner / admins del bot). |
| `/deladmin` | Revoca permisos de admin del bot a un usuario (solo owner / admins del bot). |
| `/ayuda` | Muestra la guía de uso y el límite máximo de duración por video (`15s` por defecto). |

---

## Despliegue en Veltramon

1. Conecta el repositorio `Mrtyking/StickerAudio` (rama `main`) en Veltramon.
2. Comandos: **install** `npm install --ignore-scripts` · **start** `npm run start` (ejecuta directo con `tsx src/index.ts` y descarga `ffmpeg-static` bajo demanda si el contenedor no trae `ffmpeg`).
3. Carga las variables de entorno en el panel de Veltramon (nunca subas `.env` al repositorio).
4. Para aplicar nuevos commits de GitHub en Veltramon, usa **Reinstall / Redeploy** (un simple *Restart* reutiliza el código en caché).

## Scripts y pruebas

```bash
npm run typecheck
npm test
npm run build
```
