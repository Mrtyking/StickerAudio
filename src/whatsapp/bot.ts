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
import type pino from 'pino';
import qrcode from 'qrcode-terminal';
import { normalizeUserIdentifier, type AppConfig, type StickerFit } from '../config.js';
import { createAppLogger, createSilentLogger } from '../logger.js';
import { convertToStickerMedia } from '../media/converter.js';
import {
  downloadSocialVideo,
  extractSocialVideoUrl,
} from '../media/socialDownloader.js';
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
  isAuxiliaryAssociatedMessage,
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
  memberCount: number;
  authorized: boolean;
  autoStickerEnabled: boolean;
}

interface VisualMediaRef {
  kind: 'video' | 'image' | 'sticker';
  mimetype: string;
  message: proto.IMessage;
  sourceKey: WAMessage['key'];
  isGifPlayback: boolean;
  fileSha256?: string;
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

export class BoundedIdSet {
  private readonly ids = new Set<string>();
  private readonly order: string[] = [];

  constructor(private readonly capacity = 2000) {}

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

function bytesToBase64(bytes: Uint8Array | null | undefined): string | undefined {
  if (!bytes || bytes.length === 0) return undefined;
  return Buffer.from(bytes).toString('base64');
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
      fileSha256: bytesToBase64(content.videoMessage.fileSha256 ?? content.videoMessage.mediaKey),
    };
  }
  if (content.imageMessage) {
    return {
      kind: 'image',
      mimetype: content.imageMessage.mimetype || 'image/jpeg',
      message: { imageMessage: content.imageMessage },
      sourceKey: key,
      isGifPlayback: false,
      fileSha256: bytesToBase64(content.imageMessage.fileSha256 ?? content.imageMessage.mediaKey),
    };
  }
  if (allowStickerSource && content.stickerMessage) {
    return {
      kind: 'sticker',
      mimetype: content.stickerMessage.mimetype || 'image/webp',
      message: { stickerMessage: content.stickerMessage },
      sourceKey: key,
      isGifPlayback: false,
      fileSha256: bytesToBase64(content.stickerMessage.fileSha256 ?? content.stickerMessage.mediaKey),
    };
  }
  if (content.documentMessage) {
    const mime = (content.documentMessage.mimetype || '').toLowerCase();
    const docSha = bytesToBase64(
      content.documentMessage.fileSha256 ?? content.documentMessage.mediaKey
    );
    if (mime.startsWith('video/')) {
      return {
        kind: 'video',
        mimetype: mime,
        message: { documentMessage: content.documentMessage },
        sourceKey: key,
        isGifPlayback: false,
        fileSha256: docSha,
      };
    }
    if (mime.startsWith('image/')) {
      return {
        kind: mime.includes('webp') ? 'sticker' : 'image',
        mimetype: mime,
        message: { documentMessage: content.documentMessage },
        sourceKey: key,
        isGifPlayback: mime.includes('gif'),
        fileSha256: docSha,
      };
    }
  }
  return undefined;
}

export class WhatsAppManager extends EventEmitter {
  readonly groupSettings: GroupSettingsStore;
  readonly logger: pino.Logger;
  private readonly waLog: pino.Logger;
  private readonly mediaLog: pino.Logger;
  private readonly baileysLog: pino.Logger;
  private readonly jobQueue: AsyncConcurrencyQueue;
  private readonly botSentMessageIds = new BoundedIdSet(1000);
  private readonly processedIncomingIds = new BoundedIdSet(2500);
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
    this.logger = logger ?? createAppLogger(config.logLevel);
    this.waLog = this.logger.child({ scope: 'WHATSAPP' });
    this.mediaLog = this.logger.child({ scope: 'MEDIA' });
    this.baileysLog = createSilentLogger();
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
          memberCount: g.size ?? g.participants?.length ?? 0,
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
    this.waLog.debug(`Pairing code generated for +${sanitized}`);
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
    this.waLog.info('Session disconnected manually and credentials cleared');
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
        sock.ev.removeAllListeners('messages.upsert');
        sock.ev.removeAllListeners('connection.update');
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
    if (this.currentSock) {
      try {
        this.currentSock.ev.removeAllListeners('messages.upsert');
        this.currentSock.ev.removeAllListeners('connection.update');
        this.currentSock.end(undefined);
      } catch {
        // Ignore cleanup errors on previous socket.
      }
      this.currentSock = undefined;
    }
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
      this.waLog.debug(`Using WA Web v${version.join('.')}`);
    } catch (err) {
      this.waLog.warn({ err }, 'Could not fetch latest WA Web version; using built-in fallback');
    }

    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, this.baileysLog),
      },
      logger: this.baileysLog,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      generateHighQualityLinkPreview: false,
      shouldSyncHistoryMessage: ({ syncType }) =>
        syncType === proto.HistorySync.HistorySyncType.INITIAL_BOOTSTRAP ||
        syncType === proto.HistorySync.HistorySyncType.PUSH_NAME ||
        syncType === proto.HistorySync.HistorySyncType.NON_BLOCKING_DATA,
      getMessage: async (key) => (key.id ? this.sentMessagesCache.get(key.id) : undefined),
      cachedGroupMetadata: async (jid) => this.groupMetaCache.get(jid)?.meta,
    });

    this.currentSock = sock;
    let pairingRequested = false;
    let credsSaveChain: Promise<void> = Promise.resolve();

    sock.ev.on('creds.update', () => {
      credsSaveChain = credsSaveChain.then(() => saveCreds()).catch((err) => {
        this.waLog.error({ err }, 'Failed saving WhatsApp credentials');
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
        this.waLog.debug('QR refreshed');
        this.emit('qr', qr);
        if (this.printTerminalQr && !opts.pairingPhone) {
          this.waLog.info('Scan this QR code in WhatsApp > Linked Devices:');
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
            this.waLog.info(`Pairing Code: ${code}`);
            this.emit('pairing-code', code);
          } catch (err) {
            pairingRequested = false;
            this.waLog.error({ err }, 'Pairing code request failed');
          }
        }, 1500);
      }

      if (connection === 'open') {
        this.reconnectAttempts = 0;
        this.status = 'connected';
        this.connectedAt = Date.now();
        this.latestQr = undefined;
        const account = sock.user?.id ? `+${normalizeUserIdentifier(sock.user.id)}` : 'linked';
        const activeCount =
          this.groupSettings.getRuntimeAllowedGroups().size +
          this.groupSettings.getRuntimeAllowedCommunities().size;
        this.waLog.info(`Connected (${account}) | Authorized groups: ${activeCount}`);
        this.emit('connected', { userId: sock.user?.id, userName: sock.user?.name });
        void this.warmGroupCacheSilently();
      } else if (connection === 'close') {
        const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        this.status = 'disconnected';
        this.connectedAt = undefined;

        await credsSaveChain;

        if (loggedOut) {
          this.waLog.warn(`Session logged out from device (code ${statusCode}) — credentials cleared`);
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
        if (!isRestartRequired) {
          this.waLog.warn(
            `Disconnected (code ${statusCode ?? 'network'}) — reconnecting in ${(delayMs / 1000).toFixed(1)}s`
          );
        }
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
          this.waLog.error({ err }, `Unhandled message error (${msg.key.remoteJid ?? 'unknown'})`);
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
      this.waLog.warn({ err }, `Group metadata fetch failed (${groupJid})`);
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
      this.waLog.debug({ err }, 'Reaction skipped');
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
      this.waLog.debug({ err }, 'Source message delete skipped');
      return false;
    }
  }

  private async sendTextReply(sock: WASocket, msg: WAMessage, text: string): Promise<void> {
    const jid = msg.key.remoteJid;
    if (!jid) return;
    const sent = await sock.sendMessage(jid, { text }, { quoted: msg });
    this.rememberSentMessage(sent);
  }

  private async warmGroupCacheSilently(): Promise<void> {
    try {
      await this.getParticipatingGroupsSnapshot();
    } catch (err) {
      this.waLog.debug({ err }, 'Initial group cache warmup skipped');
    }
  }

  private async processIncomingMessage(sock: WASocket, msg: WAMessage): Promise<void> {
    const chatJid = msg.key.remoteJid;
    if (!chatJid || !msg.message) return;
    if (isJidStatusBroadcast(chatJid) || isJidNewsletter(chatJid)) return;
    if (this.botSentMessageIds.has(msg.key.id)) return;

    // Skip WhatsApp HD/HEVC dual-upload child stanzas (iOS/Android send SD parent + HD/HEVC child
    // as two separate messages for a single HD video) and edited-caption messages.
    if (isAuxiliaryAssociatedMessage(msg.message)) return;

    const unwrapped = unwrapExtendedMessageContent(msg.message);
    if (!unwrapped) return;

    const text = extractMessageText(unwrapped);
    const command = parseBotCommand(text, this.config.commandPrefixes);
    const visual = extractVisualFromContent(unwrapped, msg.key, false);
    const socialUrl = !command && !visual ? extractSocialVideoUrl(text) : undefined;

    // Ignore messages without commands, media, or TikTok/Instagram links before claiming msg.key.id
    // so undecrypted SenderKey stubs do not consume the message ID prior to retry delivery.
    if (!command && !visual && !socialUrl) return;

    // Synchronous message-ID deduplication BEFORE any await: blocks duplicate Baileys
    // event-buffer flushes, companion deviceSentMessage echoes, and PDO placeholder resends.
    const msgDedupeKey = msg.key.id ? `${chatJid}:${msg.key.id}` : undefined;
    if (msgDedupeKey) {
      if (this.processedIncomingIds.has(msgDedupeKey)) return;
      this.processedIncomingIds.add(msgDedupeKey);
    }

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
        this.waLog.debug(`Group authorized via /ready (${chatJid})`);
      } else {
        if (!alreadyAuthorized) {
          await this.sendTextReply(sock, msg, '*Este grupo no se encuentra autorizado actualmente.*');
          return;
        }
        await this.groupSettings.removeAllowedGroup(chatJid);
        await this.groupSettings.removeAllowedCommunity(chatJid);
        await this.sendTextReply(sock, msg, '*Grupo desactivado.* Escribe `/ready` para volver a autorizarlo.');
        this.waLog.debug(`Group deactivated via /unready (${chatJid})`);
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
        '• *Videos y GIFs:* Envía cualquier *video con audio* o *GIF* al grupo y el bot responderá automáticamente con su *Sticker con Sonido*.',
        '• *TikTok e Instagram sin marca de agua:* Envía un enlace de *TikTok* o *Instagram Reel*; el bot descargará primero el *video en HD sin marca de agua* y enseguida te enviará su *Sticker con Sonido*.',
        `• *Duración máxima del sticker:* Hasta *${maxSec} segundos* (si el video dura más, el sticker toma los primeros ${maxSec} segundos y conserva el video completo arriba).`,
        '• *Calidad:* Resolución 512×512 fluida + audio Opus sincronizado (< 1 MB).',
        '• *Reproducción:* Toca el sticker generado para escuchar su sonido (requiere WhatsApp actualizado).',
      ].join('\n');
      await this.sendTextReply(sock, msg, helpMsg);
      return;
    }

    if (msg.key.fromMe && !this.config.processOwnMessages) return;

    if (socialUrl) {
      if (this.isCommandOnCooldown(`link:${chatJid}:${socialUrl.url}`, 20_000)) {
        return;
      }

      // Step 1: React with processing state to the link message right away.
      await this.safeReact(sock, msg, this.config.reactProcessing);

      await this.jobQueue.run(async () => {
        let sentVideoMsg: WAMessage | undefined;
        const ephemeralExpiration =
          contextInfo?.expiration ?? groupMeta?.ephemeralDuration ?? undefined;

        try {
          const downloaded = await downloadSocialVideo(socialUrl);

          sentVideoMsg = await sock.sendMessage(
            chatJid,
            {
              video: downloaded.buffer,
              mimetype: downloaded.mime,
            },
            {
              quoted: msg,
              ephemeralExpiration,
            }
          );
          this.rememberSentMessage(sentVideoMsg);
          await this.safeReact(sock, msg, this.config.reactDone);

          // Step 2: React with processing state to the newly sent clean HD video, then convert & send Sound Sticker.
          if (sentVideoMsg) {
            await this.safeReact(sock, sentVideoMsg, this.config.reactProcessing);
          }

          const converted = await convertToStickerMedia({
            inputBuffer: downloaded.buffer,
            inputMime: downloaded.mime,
            includeAudio: true,
            packName: this.config.stickerPackName,
            author: this.config.stickerAuthor,
            emoji: this.config.stickerEmoji,
            fit: this.config.stickerFit,
            maxDurationSeconds: this.config.maxDurationSeconds,
            ffmpegPath: this.config.ffmpegPath,
            ffprobePath: this.config.ffprobePath,
          });

          const sentSticker = await sendConvertedSticker(sock, chatJid, converted, {
            quoted: sentVideoMsg ?? msg,
            ephemeralExpiration,
            emoji: this.config.stickerEmoji,
            logger: this.baileysLog,
          });
          this.rememberSentMessage(sentSticker);
          this.stickersGenerated++;

          if (sentVideoMsg) {
            await this.safeReact(sock, sentVideoMsg, this.config.reactDone);
          }
        } catch (err) {
          this.mediaLog.error(
            { err },
            `Social link pipeline failed (${socialUrl.platform} in ${chatJid})`
          );
          const targetMsg = sentVideoMsg ?? msg;
          await this.safeReact(sock, targetMsg, this.config.reactError);
          const detail =
            err instanceof Error ? err.message : 'No se pudo procesar el enlace enviado';
          await this.sendTextReply(
            sock,
            targetMsg,
            sentVideoMsg
              ? `No se pudo crear el sticker: ${detail}`
              : `No se pudo descargar el video sin marca de agua: ${detail}`
          );
        }
      });
      return;
    }

    if (!visual) return;
    if (visual.kind === 'image' && !visual.isGifPlayback && !this.config.autoStickerIncludeImages) return;

    // Secondary media SHA-256 deduplication per chat + sender to block duplicate companion stanzas
    // even if WhatsApp assigns distinct stanza IDs during HD media sync.
    if (visual.fileSha256) {
      const senderKey = normalizeUserIdentifier(
        msg.key.fromMe
          ? sock.user?.id || 'me'
          : msg.key.participant || msg.key.participantAlt || chatJid
      );
      if (this.isCommandOnCooldown(`media:${chatJid}:${senderKey}:${visual.fileSha256}`, 25_000)) {
        return;
      }
    }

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
            logger: this.baileysLog,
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
          logger: this.baileysLog,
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

        this.mediaLog.debug(
          `Sticker sent (${chatJid}) in ${Date.now() - t0}ms | webp=${converted.webpBuffer.length}B ogg=${converted.oggBuffer?.length ?? 0}B`
        );
      } catch (err) {
        this.mediaLog.error({ err }, `Sticker conversion failed (${chatJid})`);
        await this.safeReact(sock, msg, this.config.reactError);
        const detail = err instanceof Error ? err.message : 'Error inesperado al convertir el archivo';
        await this.sendTextReply(sock, msg, `No se pudo crear el sticker: ${detail}`);
      }
    });
  }
}
