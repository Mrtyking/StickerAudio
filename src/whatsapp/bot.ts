import { Boom } from '@hapi/boom';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  isJidGroup,
  isJidNewsletter,
  isJidStatusBroadcast,
  makeCacheableSignalKeyStore,
  proto,
  useMultiFileAuthState,
  type GroupMetadata,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import type { AppConfig, StickerFit } from '../config.js';
import { convertToStickerMedia } from '../media/converter.js';
import {
  isChatAllowed,
  isGroupAdminSender,
  isOwnerSender,
  parseBotCommand,
} from './accessControl.js';
import { GroupSettingsStore } from './groupSettings.js';
import {
  installSoundStickerProtoPatch,
  unwrapExtendedMessageContent,
} from './soundStickerProto.js';
import { sendConvertedSticker } from './soundStickerSender.js';

interface VisualMediaRef {
  kind: 'video' | 'image' | 'sticker';
  mimetype: string;
  message: proto.IMessage;
  sourceKey: WAMessage['key'];
  isGifPlayback: boolean;
}

interface AudioMediaRef {
  mimetype: string;
  message: proto.IMessage;
  sourceKey: WAMessage['key'];
}

class AsyncConcurrencyQueue {
  private active = 0;
  private readonly pending: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrency) {
      await new Promise<void>((resolve) => this.pending.push(resolve));
    }
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      const next = this.pending.shift();
      if (next) next();
    }
  }
}

class BoundedIdSet {
  private readonly ids = new Set<string>();
  private readonly order: string[] = [];

  constructor(private readonly capacity = 500) {}

  add(id: string | null | undefined): void {
    if (!id || this.ids.has(id)) return;
    this.ids.add(id);
    this.order.push(id);
    if (this.order.length > this.capacity) {
      const oldest = this.order.shift();
      if (oldest) this.ids.delete(oldest);
    }
  }

  has(id: string | null | undefined): boolean {
    return Boolean(id && this.ids.has(id));
  }
}

function extractMessageText(content: proto.IMessage | undefined): string {
  if (!content) return '';
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.videoMessage?.caption ||
    content.imageMessage?.caption ||
    content.documentMessage?.caption ||
    ''
  );
}

function extractContextInfo(content: proto.IMessage | undefined): proto.IContextInfo | undefined {
  if (!content) return undefined;
  return (
    content.extendedTextMessage?.contextInfo ??
    content.videoMessage?.contextInfo ??
    content.imageMessage?.contextInfo ??
    content.audioMessage?.contextInfo ??
    content.documentMessage?.contextInfo ??
    content.stickerMessage?.contextInfo ??
    undefined
  );
}

function extractVisualFromContent(
  content: proto.IMessage | undefined,
  key: WAMessage['key'],
  allowStickerSource: boolean
): VisualMediaRef | undefined {
  if (!content) return undefined;
  if (content.videoMessage) {
    return {
      kind: 'video',
      mimetype: content.videoMessage.mimetype || 'video/mp4',
      message: { videoMessage: content.videoMessage },
      sourceKey: key,
      isGifPlayback: Boolean(content.videoMessage.gifPlayback),
    };
  }
  if (content.imageMessage) {
    return {
      kind: 'image',
      mimetype: content.imageMessage.mimetype || 'image/jpeg',
      message: { imageMessage: content.imageMessage },
      sourceKey: key,
      isGifPlayback: false,
    };
  }
  if (allowStickerSource && content.stickerMessage) {
    return {
      kind: 'sticker',
      mimetype: content.stickerMessage.mimetype || 'image/webp',
      message: { stickerMessage: content.stickerMessage },
      sourceKey: key,
      isGifPlayback: false,
    };
  }
  if (content.documentMessage) {
    const mime = (content.documentMessage.mimetype || '').toLowerCase();
    if (mime.startsWith('video/')) {
      return {
        kind: 'video',
        mimetype: mime,
        message: { documentMessage: content.documentMessage },
        sourceKey: key,
        isGifPlayback: false,
      };
    }
    if (mime.startsWith('image/')) {
      return {
        kind: mime.includes('webp') ? 'sticker' : 'image',
        mimetype: mime,
        message: { documentMessage: content.documentMessage },
        sourceKey: key,
        isGifPlayback: mime.includes('gif'),
      };
    }
  }
  return undefined;
}

function extractAudioFromContent(
  content: proto.IMessage | undefined,
  key: WAMessage['key']
): AudioMediaRef | undefined {
  if (!content) return undefined;
  if (content.audioMessage) {
    return {
      mimetype: content.audioMessage.mimetype || 'audio/ogg; codecs=opus',
      message: { audioMessage: content.audioMessage },
      sourceKey: key,
    };
  }
  if (content.videoMessage) {
    return {
      mimetype: content.videoMessage.mimetype || 'video/mp4',
      message: { videoMessage: content.videoMessage },
      sourceKey: key,
    };
  }
  if (content.documentMessage) {
    const mime = (content.documentMessage.mimetype || '').toLowerCase();
    if (mime.startsWith('audio/') || mime.startsWith('video/')) {
      return {
        mimetype: mime,
        message: { documentMessage: content.documentMessage },
        sourceKey: key,
      };
    }
  }
  return undefined;
}

export async function startStickerAudioBot(config: AppConfig): Promise<void> {
  installSoundStickerProtoPatch();

  const logger = pino({
    level: config.logLevel,
    transport: {
      target: 'pino-pretty',
      options: { colorize: true, translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' },
    },
  });

  const groupSettings = new GroupSettingsStore(config.dataDir);
  await groupSettings.load();

  const jobQueue = new AsyncConcurrencyQueue(config.maxConcurrentJobs);
  const botSentMessageIds = new BoundedIdSet();
  const groupMetaCache = new Map<string, { meta: GroupMetadata; fetchedAt: number }>();

  let currentSock: WASocket | undefined;
  let reconnectAttempts = 0;

  async function getGroupMeta(sock: WASocket, groupJid: string): Promise<GroupMetadata | undefined> {
    const cached = groupMetaCache.get(groupJid);
    if (cached && Date.now() - cached.fetchedAt < 5 * 60_000) {
      return cached.meta;
    }
    try {
      const meta = await sock.groupMetadata(groupJid);
      groupMetaCache.set(groupJid, { meta, fetchedAt: Date.now() });
      return meta;
    } catch (err) {
      logger.warn({ err, groupJid }, 'No se pudo obtener metadata del grupo');
      return undefined;
    }
  }

  async function safeReact(sock: WASocket, msg: WAMessage, emoji: string): Promise<void> {
    if (!msg.key.remoteJid) return;
    try {
      const sent = await sock.sendMessage(msg.key.remoteJid, {
        react: { text: emoji, key: msg.key },
      });
      botSentMessageIds.add(sent?.key.id);
    } catch (err) {
      logger.debug({ err, emoji }, 'No se pudo enviar reacción');
    }
  }

  async function sendTextReply(sock: WASocket, msg: WAMessage, text: string): Promise<void> {
    const jid = msg.key.remoteJid;
    if (!jid) return;
    const sent = await sock.sendMessage(jid, { text }, { quoted: msg });
    botSentMessageIds.add(sent?.key.id);
  }

  async function printParticipatingGroups(sock: WASocket): Promise<void> {
    try {
      const groups = await sock.groupFetchAllParticipating();
      const entries = Object.values(groups);
      logger.info(`Grupos y comunidades detectados (${entries.length}):`);
      for (const g of entries) {
        groupMetaCache.set(g.id, { meta: g, fetchedAt: Date.now() });
        const roleTag = g.isCommunity
          ? 'COMUNIDAD'
          : g.linkedParent
            ? `SUBGRUPO (comunidad: ${g.linkedParent})`
            : 'GRUPO';
        const authorized = isChatAllowed(g.id, g, config) ? 'AUTORIZADO' : 'bloqueado';
        logger.info(`  [${roleTag}] [${authorized}] "${g.subject}" -> ${g.id}`);
      }
      if (config.allowedGroups.size === 0 && config.allowedCommunities.size === 0) {
        logger.warn(
          'ALLOWED_GROUPS y ALLOWED_COMMUNITIES están vacíos en .env. Copia uno de los IDs de arriba o escribe #id en tu grupo.'
        );
      }
    } catch (err) {
      logger.warn({ err }, 'No se pudo listar los grupos al iniciar');
    }
  }

  async function processIncomingMessage(sock: WASocket, msg: WAMessage): Promise<void> {
    const chatJid = msg.key.remoteJid;
    if (!chatJid || !msg.message) return;
    if (isJidStatusBroadcast(chatJid) || isJidNewsletter(chatJid)) return;
    if (botSentMessageIds.has(msg.key.id)) return;

    const unwrapped = unwrapExtendedMessageContent(msg.message);
    if (!unwrapped) return;

    const text = extractMessageText(unwrapped);
    const command = parseBotCommand(text, config.commandPrefixes);
    const isGroup = isJidGroup(chatJid);
    const groupMeta = isGroup ? await getGroupMeta(sock, chatJid) : undefined;

    if (command?.kind === 'get_id') {
      if (!isOwnerSender(msg, config) && !(isGroup && isGroupAdminSender(msg, groupMeta, config))) {
        return;
      }
      const lines = [
        `*ID de este chat:* \`${chatJid}\``,
        ...(groupMeta?.subject ? [`*Nombre:* ${groupMeta.subject}`] : []),
        ...(groupMeta?.linkedParent
          ? [`*Comunidad padre (ALLOWED_COMMUNITIES):* \`${groupMeta.linkedParent}\``]
          : []),
        `*Estado en .env:* ${isChatAllowed(chatJid, groupMeta, config) ? 'Autorizado ✅' : 'No autorizado ⚠️'}`,
      ];
      await sendTextReply(sock, msg, lines.join('\n'));
      return;
    }

    if (!isChatAllowed(chatJid, groupMeta, config)) {
      return;
    }

    if (command?.kind === 'help') {
      const p = config.commandPrefixes[0] ?? '#';
      const autoActive = isGroup
        ? groupSettings.isAutoStickerEnabled(chatJid, config.autoStickerInAllowedGroups)
        : false;
      const helpMsg = [
        '*StickerAudio Bot*',
        `• Envía un video o GIF con \`${p}s+a\` (o responde a uno) para crear un *Sticker con Sonido*.`,
        `• Usa \`${p}s\` para crear un sticker *sin audio*.`,
        `• Opcional: añade \`crop\` o \`full\` al comando (ej. \`${p}s+a crop\`).`,
        ...(isGroup
          ? [
              `• Modo automático en este grupo: *${autoActive ? 'Activado' : 'Desactivado'}* (${p}autosticker on|off).`,
            ]
          : []),
      ].join('\n');
      await sendTextReply(sock, msg, helpMsg);
      return;
    }

    if (command?.kind === 'toggle_autosticker') {
      if (!isGroup) return;
      if (!isGroupAdminSender(msg, groupMeta, config)) {
        await sendTextReply(sock, msg, 'Solo administradores del grupo pueden cambiar el modo automático.');
        return;
      }
      const current = groupSettings.isAutoStickerEnabled(chatJid, config.autoStickerInAllowedGroups);
      const next = command.enabled ?? !current;
      await groupSettings.setAutoSticker(chatJid, next);
      await sendTextReply(
        sock,
        msg,
        next
          ? 'Modo automático *activado* en este grupo: cualquier video o GIF se convertirá en sticker.'
          : 'Modo automático *desactivado* en este grupo: usa `#s+a` o `#s` para crear stickers.'
      );
      return;
    }

    const isStickerCommand =
      command?.kind === 'sticker_with_audio' || command?.kind === 'sticker_no_audio';
    const contextInfo = extractContextInfo(unwrapped);
    const quotedUnwrapped = contextInfo?.quotedMessage
      ? unwrapExtendedMessageContent(contextInfo.quotedMessage)
      : undefined;
    const quotedKey: WAMessage['key'] = {
      remoteJid: chatJid,
      id: contextInfo?.stanzaId ?? msg.key.id,
      fromMe: false,
      participant: contextInfo?.participant ?? undefined,
    };

    const directVisual = extractVisualFromContent(unwrapped, msg.key, false);
    const quotedVisual = isStickerCommand
      ? extractVisualFromContent(quotedUnwrapped, quotedKey, true)
      : undefined;
    const visual = directVisual ?? quotedVisual;
    if (!visual) return;

    const autoEnabledForGroup =
      isGroup && groupSettings.isAutoStickerEnabled(chatJid, config.autoStickerInAllowedGroups);

    if (!isStickerCommand) {
      if (!autoEnabledForGroup) return;
      if (msg.key.fromMe && !config.processOwnMessages) return;
      if (visual.kind === 'image' && !visual.isGifPlayback && !config.autoStickerIncludeImages) return;
    }

    const includeAudio =
      command?.kind === 'sticker_no_audio'
        ? false
        : command?.kind === 'sticker_with_audio'
          ? true
          : !visual.isGifPlayback;

    const externalAudioRef =
      includeAudio && (visual.kind === 'image' || visual.kind === 'sticker')
        ? extractAudioFromContent(quotedUnwrapped, quotedKey)
        : undefined;

    const fit: StickerFit = command?.fitOverride ?? config.stickerFit;

    await jobQueue.run(async () => {
      await safeReact(sock, msg, config.reactProcessing);

      try {
        const visualBuffer = await downloadMediaMessage(
          { key: visual.sourceKey, message: visual.message },
          'buffer',
          {},
          { logger, reuploadRequest: sock.updateMediaMessage }
        );

        let externalAudioBuffer: Buffer | undefined;
        if (externalAudioRef) {
          externalAudioBuffer = await downloadMediaMessage(
            { key: externalAudioRef.sourceKey, message: externalAudioRef.message },
            'buffer',
            {},
            { logger, reuploadRequest: sock.updateMediaMessage }
          );
        }

        const converted = await convertToStickerMedia({
          inputBuffer: visualBuffer,
          inputMime: visual.mimetype,
          externalAudioBuffer,
          includeAudio,
          packName: config.stickerPackName,
          author: config.stickerAuthor,
          emoji: config.stickerEmoji,
          fit,
          maxDurationSeconds: config.maxDurationSeconds,
          ffmpegPath: config.ffmpegPath,
          ffprobePath: config.ffprobePath,
        });

        const ephemeralExpiration =
          contextInfo?.expiration ?? groupMeta?.ephemeralDuration ?? undefined;

        const sent = await sendConvertedSticker(sock, chatJid, converted, {
          quoted: msg,
          ephemeralExpiration,
          emoji: config.stickerEmoji,
          logger,
        });
        botSentMessageIds.add(sent?.key.id);

        await safeReact(sock, msg, config.reactDone);
        logger.info(
          {
            chatJid,
            withSound: Boolean(converted.oggBuffer),
            webpBytes: converted.webpBuffer.length,
            oggBytes: converted.oggBuffer?.length ?? 0,
          },
          'Sticker enviado correctamente'
        );
      } catch (err) {
        logger.error({ err, chatJid }, 'Error procesando media para sticker');
        await safeReact(sock, msg, config.reactError);
        const detail = err instanceof Error ? err.message : 'Error inesperado al convertir el archivo';
        await sendTextReply(sock, msg, `No se pudo crear el sticker: ${detail}`);
      }
    });
  }

  async function connect(): Promise<void> {
    const { state, saveCreds } = await useMultiFileAuthState(config.authDir);

    let version: [number, number, number] | undefined;
    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest.version;
      logger.info({ version }, 'Usando versión de WhatsApp Web');
    } catch (err) {
      logger.warn({ err }, 'No se pudo consultar la última versión de WA Web; usando versión por defecto');
    }

    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, logger),
      },
      logger,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      generateHighQualityLinkPreview: false,
      cachedGroupMetadata: async (jid) => {
        const cached = groupMetaCache.get(jid);
        return cached?.meta;
      },
    });

    currentSock = sock;
    let pairingRequested = false;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('groups.update', (updates) => {
      for (const u of updates) {
        if (u.id) groupMetaCache.delete(u.id);
      }
    });

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr && !config.pairingPhoneNumber) {
        logger.info('Escanea este código QR con WhatsApp (Dispositivos vinculados):');
        qrcode.generate(qr, { small: true });
      }

      if (
        config.pairingPhoneNumber &&
        !state.creds.registered &&
        !pairingRequested &&
        (connection === 'connecting' || Boolean(qr))
      ) {
        pairingRequested = true;
        setTimeout(async () => {
          try {
            const code = await sock.requestPairingCode(config.pairingPhoneNumber);
            logger.info(`Código de emparejamiento (Pairing Code): ${code}`);
          } catch (err) {
            pairingRequested = false;
            logger.error({ err }, 'Error solicitando Pairing Code');
          }
        }, 1500);
      }

      if (connection === 'open') {
        reconnectAttempts = 0;
        logger.info({ user: sock.user?.id }, 'Bot conectado a WhatsApp');
        await printParticipatingGroups(sock);
      } else if (connection === 'close') {
        const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        if (loggedOut) {
          logger.error(
            `Sesión cerrada (${statusCode}). Elimina la carpeta "${config.authDir}" y vuelve a vincular.`
          );
          return;
        }
        reconnectAttempts++;
        const delayMs = Math.min(30_000, 1500 * Math.min(reconnectAttempts, 10));
        logger.warn({ statusCode, delayMs }, 'Conexión cerrada; reconectando...');
        setTimeout(() => {
          void connect();
        }, delayMs);
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        void processIncomingMessage(sock, msg).catch((err) => {
          logger.error({ err }, 'Error no controlado procesando mensaje');
        });
      }
    });
  }

  process.once('SIGINT', () => {
    logger.info('Cerrando bot...');
    currentSock?.end(undefined);
    process.exit(0);
  });

  await connect();
}
