import { Boom } from '@hapi/boom';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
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
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import type { AppConfig, StickerFit } from '../config.js';
import { convertToStickerMedia } from '../media/converter.js';
import {
  isAuthorizedGroup,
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

export type WhatsAppConnectionStatus = 'disconnected' | 'connecting' | 'connected';

export interface WhatsAppStatusSnapshot {
  status: WhatsAppConnectionStatus;
  userId?: string;
  userName?: string;
  connectedAt?: number;
  stickersGenerated: number;
  activeJobs: number;
  queuedJobs: number;
  hasSavedCreds: boolean;
  allowedGroups: string[];
  allowedCommunities: string[];
}

export interface WhatsAppGroupSummary {
  id: string;
  subject: string;
  isCommunity: boolean;
  linkedParent?: string;
  authorized: boolean;
  autoStickerEnabled: boolean;
}

interface VisualMediaRef {
  kind: 'video' | 'image' | 'sticker';
  mimetype: string;
  message: proto.IMessage;
  sourceKey: WAMessage['key'];
  isGifPlayback: boolean;
}

class AsyncConcurrencyQueue {
  private active = 0;
  private readonly pending: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {}

  get activeCount(): number {
    return this.active;
  }

  get queuedCount(): number {
    return this.pending.length;
  }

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

export class WhatsAppManager extends EventEmitter {
  readonly groupSettings: GroupSettingsStore;
  readonly logger: pino.Logger;
  private readonly jobQueue: AsyncConcurrencyQueue;
  private readonly botSentMessageIds = new BoundedIdSet();
  private readonly sentMessagesCache = new Map<string, proto.IMessage>();
  private readonly sentMessagesOrder: string[] = [];
  private readonly groupMetaCache = new Map<string, { meta: GroupMetadata; fetchedAt: number }>();
  private readonly commandCooldowns = new Map<string, number>();

  private currentSock: WASocket | undefined;
  private status: WhatsAppConnectionStatus = 'disconnected';
  private connectedAt: number | undefined;
  private stickersGenerated = 0;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private sessionEpoch = 0;
  private latestQr: string | undefined;
  private printTerminalQr = false;

  constructor(private readonly config: AppConfig, logger?: pino.Logger) {
    super();
    installSoundStickerProtoPatch();
    this.logger =
      logger ??
      pino({
        level: config.logLevel,
        transport: {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' },
        },
      });
    this.groupSettings = new GroupSettingsStore(config.dataDir);
    this.jobQueue = new AsyncConcurrencyQueue(config.maxConcurrentJobs);
  }

  async init(): Promise<void> {
    await this.groupSettings.load();
  }

  async hasSavedSession(): Promise<boolean> {
    try {
      const raw = await fs.readFile(path.join(this.config.authDir, 'creds.json'), 'utf8');
      const parsed = JSON.parse(raw) as { registered?: boolean; account?: unknown };
      return Boolean(parsed.registered || parsed.account);
    } catch {
      return false;
    }
  }

  async getStatusSnapshot(): Promise<WhatsAppStatusSnapshot> {
    const allowedGroups = Array.from(this.groupSettings.getRuntimeAllowedGroups());
    const allowedCommunities = Array.from(this.groupSettings.getRuntimeAllowedCommunities());

    return {
      status: this.status,
      userId: this.currentSock?.user?.id,
      userName: this.currentSock?.user?.name,
      connectedAt: this.connectedAt,
      stickersGenerated: this.stickersGenerated,
      activeJobs: this.jobQueue.activeCount,
      queuedJobs: this.jobQueue.queuedCount,
      hasSavedCreds: await this.hasSavedSession(),
      allowedGroups,
      allowedCommunities,
    };
  }

  async getParticipatingGroupsSnapshot(): Promise<WhatsAppGroupSummary[]> {
    if (!this.currentSock || this.status !== 'connected') return [];
    const groups = await this.currentSock.groupFetchAllParticipating();
    return Object.values(groups)
      .map((g) => {
        this.groupMetaCache.set(g.id, { meta: g, fetchedAt: Date.now() });
        return {
          id: g.id,
          subject: g.subject,
          isCommunity: Boolean(g.isCommunity),
          linkedParent: g.linkedParent,
          authorized: isChatAllowed(g.id, g, this.config, this.groupSettings),
          autoStickerEnabled: true,
        };
      })
      .sort((a, b) => a.subject.localeCompare(b.subject));
  }

  /** Starts a QR linking session, reusing an active QR if already waiting to prevent spam. */
  async startQrSession(options: { printTerminalQr?: boolean } = {}): Promise<string> {
    if (this.status === 'connected') {
      throw new Error('WhatsApp is already linked and active. Disconnect first to link another account.');
    }
    if (this.status === 'connecting' && this.latestQr) {
      return this.latestQr;
    }

    this.printTerminalQr = Boolean(options.printTerminalQr);
    this.reconnectAttempts = 0;
    await this.teardownSocketOnly();
    await fs.rm(this.config.authDir, { recursive: true, force: true });

    const qrPromise = new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error('Timed out waiting for WhatsApp QR code.'));
      }, 25_000);

      const onQr = (qr: string) => {
        cleanup();
        resolve(qr);
      };
      const onConnected = () => {
        cleanup();
        reject(new Error('WhatsApp connected before QR was needed.'));
      };
      const onClosed = (reason: string) => {
        cleanup();
        reject(new Error(`WhatsApp connection closed before generating QR (${reason}).`));
      };
      const cleanup = () => {
        clearTimeout(timeout);
        this.off('qr', onQr);
        this.off('connected', onConnected);
        this.off('closed', onClosed);
      };

      this.on('qr', onQr);
      this.on('connected', onConnected);
      this.on('closed', onClosed);
    });

    await this.connectInternal({ pairingPhone: '' });
    return qrPromise;
  }

  /** Starts a fresh pairing-code linking session for the given phone number. */
  async requestPairingSession(phoneDigits: string): Promise<string> {
    if (this.status === 'connected') {
      throw new Error('WhatsApp is already linked and active. Disconnect first to link another account.');
    }
    const sanitized = phoneDigits.replace(/\D/g, '');
    if (sanitized.length < 7 || sanitized.length > 15) {
      throw new Error('Invalid phone number. Include country code without + or spaces (7–15 digits).');
    }

    this.printTerminalQr = false;
    this.reconnectAttempts = 0;
    await this.teardownSocketOnly();
    await fs.rm(this.config.authDir, { recursive: true, force: true });

    const sock = await this.connectInternal({ pairingPhone: '' });
    await new Promise<void>((resolve, reject) => {
      if (this.latestQr) {
        resolve();
        return;
      }
      const timeout = setTimeout(() => {
        cleanup();
        resolve();
      }, 3000);
      const onQr = () => {
        cleanup();
        resolve();
      };
      const onClosed = (reason: string) => {
        cleanup();
        reject(new Error(`Connection closed before pairing code could be requested (${reason}).`));
      };
      const cleanup = () => {
        clearTimeout(timeout);
        this.off('qr', onQr);
        this.off('closed', onClosed);
      };
      this.on('qr', onQr);
      this.on('closed', onClosed);
    });

    const code = await sock.requestPairingCode(sanitized);
    this.logger.info({ phone: `+${sanitized}` }, 'Pairing Code generado para Discord');
    this.emit('pairing-code', code);
    return code;
  }

  async connectExistingOrCli(): Promise<void> {
    const hasSaved = await this.hasSavedSession();
    if (!hasSaved) {
      this.printTerminalQr = !this.config.pairingPhoneNumber;
    }
    await this.connectInternal({ pairingPhone: hasSaved ? '' : this.config.pairingPhoneNumber });
  }

  async disconnectAndClearAuth(): Promise<void> {
    const sock = this.currentSock;
    const wasConnected = this.status === 'connected';
    if (sock && wasConnected) {
      try {
        await Promise.race([
          sock.logout(),
          new Promise<void>((resolve) => setTimeout(resolve, 3000)),
        ]);
      } catch {
        // Ignore logout errors while clearing auth.
      }
    }
    await this.teardownSocketOnly();
    this.status = 'disconnected';
    this.connectedAt = undefined;
    this.latestQr = undefined;
    this.groupMetaCache.clear();
    await fs.rm(this.config.authDir, { recursive: true, force: true });
    this.emit('disconnected', 'manual');
  }

  async shutdown(): Promise<void> {
    await this.teardownSocketOnly();
    this.status = 'disconnected';
  }

  private async teardownSocketOnly(): Promise<void> {
    this.sessionEpoch++;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    const sock = this.currentSock;
    this.currentSock = undefined;
    this.latestQr = undefined;
    if (sock) {
      try {
        sock.end(undefined);
      } catch {
        // Ignore teardown errors.
      }
    }
  }

  private rememberSentMessage(sent: WAMessage | undefined): void {
    const id = sent?.key?.id;
    if (!id) return;
    this.botSentMessageIds.add(id);
    if (sent.message) {
      this.sentMessagesCache.set(id, sent.message);
      this.sentMessagesOrder.push(id);
      if (this.sentMessagesOrder.length > 300) {
        const oldest = this.sentMessagesOrder.shift();
        if (oldest) this.sentMessagesCache.delete(oldest);
      }
    }
  }

  private isCommandOnCooldown(key: string, cooldownMs = 2500): boolean {
    const now = Date.now();
    const prev = this.commandCooldowns.get(key) ?? 0;
    if (now - prev < cooldownMs) return true;
    this.commandCooldowns.set(key, now);
    if (this.commandCooldowns.size > 500) {
      const firstKey = this.commandCooldowns.keys().next().value;
      if (firstKey) this.commandCooldowns.delete(firstKey);
    }
    return false;
  }

  private async connectInternal(opts: { pairingPhone: string }): Promise<WASocket> {
    const epoch = ++this.sessionEpoch;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    this.status = 'connecting';
    this.latestQr = undefined;

    const { state, saveCreds } = await useMultiFileAuthState(this.config.authDir);

    let version: [number, number, number] | undefined;
    try {
      const liveWeb = await fetchLatestWaWebVersion({});
      if (liveWeb.isLatest) {
        version = liveWeb.version;
      } else {
        const fallback = await fetchLatestBaileysVersion();
        version = fallback.version;
      }
      this.logger.info({ version, live: liveWeb.isLatest }, 'Usando versión de WhatsApp Web');
    } catch (err) {
      this.logger.warn({ err }, 'No se pudo consultar la última versión de WA Web; usando versión por defecto');
    }

    const baileysLogger = this.logger.child({ module: 'baileys' }, { level: 'warn' });

    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
      },
      logger: baileysLogger,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      generateHighQualityLinkPreview: false,
      shouldSyncHistoryMessage: () => false,
      getMessage: async (key) => (key.id ? this.sentMessagesCache.get(key.id) : undefined),
      cachedGroupMetadata: async (jid) => this.groupMetaCache.get(jid)?.meta,
    });

    this.currentSock = sock;
    let pairingRequested = false;
    let credsSaveChain: Promise<void> = Promise.resolve();

    sock.ev.on('creds.update', () => {
      credsSaveChain = credsSaveChain.then(() => saveCreds()).catch((err) => {
        this.logger.error({ err }, 'Error guardando credenciales de WhatsApp');
      });
    });

    sock.ev.on('groups.update', (updates) => {
      for (const u of updates) {
        if (u.id) this.groupMetaCache.delete(u.id);
      }
    });

    sock.ev.on('group-participants.update', ({ id }) => {
      if (id) this.groupMetaCache.delete(id);
    });

    sock.ev.on('connection.update', async (update) => {
      if (epoch !== this.sessionEpoch) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        this.latestQr = qr;
        this.logger.info('Nuevo código QR generado por WhatsApp');
        this.emit('qr', qr);
        if (this.printTerminalQr && !opts.pairingPhone) {
          this.logger.info('Escanea este código QR con WhatsApp (Dispositivos vinculados):');
          qrcode.generate(qr, { small: true });
        }
      }

      if (
        opts.pairingPhone &&
        !state.creds.registered &&
        !pairingRequested &&
        (connection === 'connecting' || Boolean(qr))
      ) {
        pairingRequested = true;
        setTimeout(async () => {
          if (epoch !== this.sessionEpoch) return;
          try {
            const code = await sock.requestPairingCode(opts.pairingPhone);
            this.logger.info(`Código de emparejamiento (Pairing Code): ${code}`);
            this.emit('pairing-code', code);
          } catch (err) {
            pairingRequested = false;
            this.logger.error({ err }, 'Error solicitando Pairing Code');
          }
        }, 1500);
      }

      if (connection === 'open') {
        this.reconnectAttempts = 0;
        this.status = 'connected';
        this.connectedAt = Date.now();
        this.latestQr = undefined;
        this.logger.info({ user: sock.user?.id }, 'Bot de WhatsApp conectado');
        this.emit('connected', { userId: sock.user?.id, userName: sock.user?.name });
        await this.printParticipatingGroups();
      } else if (connection === 'close') {
        const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        this.status = 'disconnected';
        this.connectedAt = undefined;

        await credsSaveChain;

        if (loggedOut) {
          this.logger.error(
            `Sesión cerrada (${statusCode}). Se limpiarán las credenciales de "${this.config.authDir}".`
          );
          await fs.rm(this.config.authDir, { recursive: true, force: true });
          this.emit('closed', `loggedOut:${statusCode}`);
          return;
        }

        const saved = await this.hasSavedSession();
        const isRestartRequired = statusCode === DisconnectReason.restartRequired;

        if (!saved && !isRestartRequired && this.reconnectAttempts >= 2) {
          this.emit('closed', `status:${statusCode ?? 'unknown'}`);
          return;
        }

        if (!isRestartRequired) {
          this.reconnectAttempts++;
        }
        const delayMs = isRestartRequired
          ? 250
          : Math.min(30_000, 1500 * Math.min(this.reconnectAttempts, 10));
        this.logger.warn({ statusCode, delayMs, saved }, 'Conexión WhatsApp cerrada; reconectando...');
        this.reconnectTimer = setTimeout(() => {
          if (epoch !== this.sessionEpoch) return;
          void this.connectInternal({ pairingPhone: saved ? '' : opts.pairingPhone });
        }, delayMs);
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (epoch !== this.sessionEpoch || type !== 'notify') return;
      for (const msg of messages) {
        void this.processIncomingMessage(sock, msg).catch((err) => {
          this.logger.error({ err }, 'Error no controlado procesando mensaje');
        });
      }
    });

    return sock;
  }

  private async getGroupMeta(
    sock: WASocket,
    groupJid: string,
    forceRefresh = false
  ): Promise<GroupMetadata | undefined> {
    if (!forceRefresh) {
      const cached = this.groupMetaCache.get(groupJid);
      if (cached && Date.now() - cached.fetchedAt < 5 * 60_000) {
        return cached.meta;
      }
    }
    try {
      const meta = await sock.groupMetadata(groupJid);
      this.groupMetaCache.set(groupJid, { meta, fetchedAt: Date.now() });
      return meta;
    } catch (err) {
      this.logger.warn({ err, groupJid }, 'No se pudo obtener metadata del grupo');
      return undefined;
    }
  }

  private async safeReact(sock: WASocket, msg: WAMessage, emoji: string): Promise<void> {
    if (!emoji || !msg.key.remoteJid) return;
    try {
      const sent = await sock.sendMessage(msg.key.remoteJid, {
        react: { text: emoji, key: msg.key },
      });
      this.rememberSentMessage(sent);
    } catch (err) {
      this.logger.debug({ err, emoji }, 'No se pudo enviar reacción');
    }
  }

  private async safeDeleteMessage(sock: WASocket, msg: WAMessage): Promise<boolean> {
    const jid = msg.key.remoteJid;
    if (!jid || !msg.key.id) return false;
    try {
      const sent = await sock.sendMessage(jid, { delete: msg.key });
      this.rememberSentMessage(sent);
      return true;
    } catch (err) {
      this.logger.debug({ err, jid }, 'No se pudo borrar el mensaje original');
      return false;
    }
  }

  private async sendTextReply(sock: WASocket, msg: WAMessage, text: string): Promise<void> {
    const jid = msg.key.remoteJid;
    if (!jid) return;
    const sent = await sock.sendMessage(jid, { text }, { quoted: msg });
    this.rememberSentMessage(sent);
  }

  private async printParticipatingGroups(): Promise<void> {
    try {
      const groups = await this.getParticipatingGroupsSnapshot();
      this.logger.info(`Grupos y comunidades detectados (${groups.length}):`);
      for (const g of groups) {
        const roleTag = g.isCommunity
          ? 'COMUNIDAD'
          : g.linkedParent
            ? `SUBGRUPO (comunidad: ${g.linkedParent})`
            : 'GRUPO';
        const authorized = g.authorized ? 'AUTORIZADO' : 'bloqueado';
        this.logger.info(`  [${roleTag}] [${authorized}] "${g.subject}" -> ${g.id}`);
      }
      if (
        this.groupSettings.getRuntimeAllowedGroups().size === 0 &&
        this.groupSettings.getRuntimeAllowedCommunities().size === 0
      ) {
        this.logger.warn('No hay grupos activados aún. Escribe /ready como admin en el grupo donde quieras usar el bot.');
      }
    } catch (err) {
      this.logger.warn({ err }, 'No se pudo listar los grupos al iniciar');
    }
  }

  private async processIncomingMessage(sock: WASocket, msg: WAMessage): Promise<void> {
    const chatJid = msg.key.remoteJid;
    if (!chatJid || !msg.message) return;
    if (isJidStatusBroadcast(chatJid) || isJidNewsletter(chatJid)) return;
    if (this.botSentMessageIds.has(msg.key.id)) return;

    const unwrapped = unwrapExtendedMessageContent(msg.message);
    if (!unwrapped) return;

    const text = extractMessageText(unwrapped);
    const command = parseBotCommand(text, this.config.commandPrefixes);
    const isGroup = isJidGroup(chatJid);
    let groupMeta = isGroup ? await this.getGroupMeta(sock, chatJid) : undefined;
    const contextInfo = extractContextInfo(unwrapped);

    if (command?.kind === 'add_admin' || command?.kind === 'del_admin') {
      if (!isOwnerSender(msg, this.config, this.groupSettings)) return;
      if (this.isCommandOnCooldown(`adm:${chatJid}`)) return;

      const targetCandidate =
        contextInfo?.mentionedJid?.[0] || contextInfo?.participant || command.target;
      if (!targetCandidate) {
        await this.sendTextReply(
          sock,
          msg,
          'Responde al mensaje del usuario o indica su número (ej. `/addadmin 15551234567`).'
        );
        return;
      }

      if (command.kind === 'add_admin') {
        const norm = await this.groupSettings.addBotAdmin(targetCandidate);
        await this.sendTextReply(sock, msg, `*Administrador agregado:* \`${norm}\``);
      } else {
        const removed = await this.groupSettings.removeBotAdmin(targetCandidate);
        await this.sendTextReply(
          sock,
          msg,
          removed
            ? '*Permiso de administrador revocado.*'
            : '*Ese usuario no estaba en la lista de administradores del bot.*'
        );
      }
      return;
    }

    if (command?.kind === 'ready' || command?.kind === 'unready') {
      if (!isGroup) {
        if (isOwnerSender(msg, this.config, this.groupSettings)) {
          await this.sendTextReply(sock, msg, 'Usa este comando dentro de un grupo.');
        }
        return;
      }

      // Refresh group metadata if cached participants don't reflect a recent admin promotion.
      if (!isGroupAdminSender(msg, groupMeta, this.config, this.groupSettings)) {
        groupMeta = await this.getGroupMeta(sock, chatJid, true);
        if (!isGroupAdminSender(msg, groupMeta, this.config, this.groupSettings)) {
          return;
        }
      }

      if (this.isCommandOnCooldown(`ready:${chatJid}`)) return;

      const alreadyAuthorized = isAuthorizedGroup(chatJid, groupMeta, this.groupSettings);

      if (command.kind === 'ready') {
        if (alreadyAuthorized) {
          await this.sendTextReply(
            sock,
            msg,
            '*Este grupo ya se encuentra vinculado y activo.* No es necesario volver a autorizarlo; cualquier miembro o administrador puede enviar videos para convertirlos en sticker.'
          );
          return;
        }

        if (groupMeta?.isCommunity) {
          await this.groupSettings.addAllowedCommunity(chatJid);
        } else {
          await this.groupSettings.addAllowedGroup(chatJid);
        }
        await this.sendTextReply(
          sock,
          msg,
          `*Grupo autorizado.*\nCualquier miembro o administrador que envíe un video o GIF (máx. *${this.config.maxDurationSeconds}s*) recibirá su Sticker con Sonido automáticamente. Escribe \`/ayuda\` para ver los detalles.`
        );
        this.logger.info({ chatJid }, 'Grupo autorizado con /ready');
      } else {
        if (!alreadyAuthorized) {
          await this.sendTextReply(sock, msg, '*Este grupo no se encuentra autorizado actualmente.*');
          return;
        }
        await this.groupSettings.removeAllowedGroup(chatJid);
        await this.groupSettings.removeAllowedCommunity(chatJid);
        await this.sendTextReply(sock, msg, '*Grupo desactivado.* Escribe `/ready` para volver a autorizarlo.');
        this.logger.info({ chatJid }, 'Grupo desactivado con /unready');
      }
      return;
    }

    if (!isChatAllowed(chatJid, groupMeta, this.config, this.groupSettings)) {
      return;
    }

    if (command?.kind === 'help') {
      if (this.isCommandOnCooldown(`help:${chatJid}`)) return;
      const maxSec = this.config.maxDurationSeconds;
      const helpMsg = [
        '*Guía de Stickers con Sonido*',
        '',
        '• *Uso automático:* Cualquier miembro o administrador puede enviar un *video con audio* o *GIF* directamente al grupo.',
        '• *Proceso:* El bot reacciona al video mientras lo procesa y responde con el *Sticker con Sonido* sincronizado en alta calidad.',
        `• *Duración máxima:* Hasta *${maxSec} segundos* por video (si dura más, se toman automáticamente los primeros ${maxSec} segundos).`,
        '• *Calidad:* Resolución 512×512 fluida + audio Opus sincronizado (< 1 MB).',
        '• *Reproducción:* Toca el sticker generado para escuchar su sonido (requiere WhatsApp actualizado).',
      ].join('\n');
      await this.sendTextReply(sock, msg, helpMsg);
      return;
    }

    if (msg.key.fromMe && !this.config.processOwnMessages) return;

    const visual = extractVisualFromContent(unwrapped, msg.key, false);
    if (!visual) return;
    if (visual.kind === 'image' && !visual.isGifPlayback && !this.config.autoStickerIncludeImages) return;

    const includeAudio = !visual.isGifPlayback;
    const fit: StickerFit = this.config.stickerFit;

    // React first right away when a video arrives, keeping the original video message in chat.
    await this.safeReact(sock, msg, this.config.reactProcessing);

    await this.jobQueue.run(async () => {
      const t0 = Date.now();
      try {
        const visualBuffer = await downloadMediaMessage(
          { key: visual.sourceKey, message: visual.message },
          'buffer',
          {},
          {
            logger: this.logger.child({ module: 'baileys' }, { level: 'warn' }),
            reuploadRequest: sock.updateMediaMessage,
          }
        );

        const converted = await convertToStickerMedia({
          inputBuffer: visualBuffer,
          inputMime: visual.mimetype,
          includeAudio,
          packName: this.config.stickerPackName,
          author: this.config.stickerAuthor,
          emoji: this.config.stickerEmoji,
          fit,
          maxDurationSeconds: this.config.maxDurationSeconds,
          ffmpegPath: this.config.ffmpegPath,
          ffprobePath: this.config.ffprobePath,
        });

        const ephemeralExpiration =
          contextInfo?.expiration ?? groupMeta?.ephemeralDuration ?? undefined;

        const sent = await sendConvertedSticker(sock, chatJid, converted, {
          quoted: this.config.deleteSourceMessage ? undefined : msg,
          ephemeralExpiration,
          emoji: this.config.stickerEmoji,
          logger: this.logger.child({ module: 'baileys' }, { level: 'warn' }),
        });
        this.rememberSentMessage(sent);
        this.stickersGenerated++;

        if (this.config.deleteSourceMessage) {
          const deleted = await this.safeDeleteMessage(sock, msg);
          if (!deleted) {
            await this.safeReact(sock, msg, this.config.reactDone);
          }
        } else {
          await this.safeReact(sock, msg, this.config.reactDone);
        }

        this.logger.info(
          {
            chatJid,
            withSound: Boolean(converted.oggBuffer),
            webpBytes: converted.webpBuffer.length,
            oggBytes: converted.oggBuffer?.length ?? 0,
            ms: Date.now() - t0,
          },
          'Sticker enviado correctamente'
        );
      } catch (err) {
        this.logger.error({ err, chatJid }, 'Error procesando media para sticker');
        await this.safeReact(sock, msg, this.config.reactError);
        const detail = err instanceof Error ? err.message : 'Error inesperado al convertir el archivo';
        await this.sendTextReply(sock, msg, `No se pudo crear el sticker: ${detail}`);
      }
    });
  }
}
