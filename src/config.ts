import 'dotenv/config';
import path from 'node:path';

export type StickerFit = 'contain' | 'cover';

export interface AppConfig {
  pairingPhoneNumber: string;
  authDir: string;
  dataDir: string;
  allowedGroups: Set<string>;
  allowedCommunities: Set<string>;
  allowPrivateChats: boolean;
  ownerUsers: Set<string>;
  autoStickerInAllowedGroups: boolean;
  autoStickerIncludeImages: boolean;
  processOwnMessages: boolean;
  commandPrefixes: string[];
  stickerPackName: string;
  stickerAuthor: string;
  stickerEmoji: string;
  stickerFit: StickerFit;
  maxDurationSeconds: number;
  reactProcessing: string;
  reactDone: string;
  reactError: string;
  maxConcurrentJobs: number;
  ffmpegPath: string;
  ffprobePath: string;
  logLevel: string;
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  const norm = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'si', 'sí', 'on'].includes(norm)) return true;
  if (['0', 'false', 'no', 'off'].includes(norm)) return false;
  return fallback;
}

function parsePositiveInt(value: string | undefined, fallback: number, min = 1, max = 300): number {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed) || Number.isNaN(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function parseCsv(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Normalizes a group or community JID so bare numeric IDs work with @g.us. */
export function normalizeGroupJid(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.includes('@')) return trimmed.toLowerCase();
  return `${trimmed}@g.us`;
}

/** Extracts the bare user identifier (phone digits or LID user) for owner checks. */
export function normalizeUserIdentifier(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return '';
  const withoutDomain = trimmed.split('@')[0] ?? trimmed;
  const withoutDevice = withoutDomain.split(':')[0] ?? withoutDomain;
  return withoutDevice.replace(/^\+/, '');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const pairingDigits = (env.PAIRING_PHONE_NUMBER ?? '').replace(/\D/g, '');
  const fitRaw = (env.STICKER_FIT ?? 'contain').trim().toLowerCase();
  const stickerFit: StickerFit = fitRaw === 'cover' ? 'cover' : 'contain';
  const prefixes = parseCsv(env.COMMAND_PREFIXES);

  return {
    pairingPhoneNumber: pairingDigits,
    authDir: path.resolve(env.AUTH_DIR?.trim() || './auth_info'),
    dataDir: path.resolve(env.DATA_DIR?.trim() || './data'),
    allowedGroups: new Set(parseCsv(env.ALLOWED_GROUPS).map(normalizeGroupJid).filter(Boolean)),
    allowedCommunities: new Set(parseCsv(env.ALLOWED_COMMUNITIES).map(normalizeGroupJid).filter(Boolean)),
    allowPrivateChats: parseBool(env.ALLOW_PRIVATE_CHATS, false),
    ownerUsers: new Set(parseCsv(env.OWNER_JIDS).map(normalizeUserIdentifier).filter(Boolean)),
    autoStickerInAllowedGroups: parseBool(env.AUTO_STICKER_IN_ALLOWED_GROUPS, true),
    autoStickerIncludeImages: parseBool(env.AUTO_STICKER_INCLUDE_IMAGES, false),
    processOwnMessages: parseBool(env.PROCESS_OWN_MESSAGES, false),
    commandPrefixes: prefixes.length > 0 ? prefixes : ['#', '!', '/'],
    stickerPackName: (env.STICKER_PACK_NAME ?? 'StickerAudio').trim() || 'StickerAudio',
    stickerAuthor: (env.STICKER_AUTHOR ?? 'Mrtyking').trim() || 'Mrtyking',
    stickerEmoji: (env.STICKER_EMOJI ?? '🔊').trim() || '🔊',
    stickerFit,
    maxDurationSeconds: parsePositiveInt(env.MAX_DURATION_SECONDS, 15, 1, 120),
    reactProcessing: (env.REACT_PROCESSING ?? '⌛').trim() || '⌛',
    reactDone: (env.REACT_DONE ?? '✅').trim() || '✅',
    reactError: (env.REACT_ERROR ?? '❌').trim() || '❌',
    maxConcurrentJobs: parsePositiveInt(env.MAX_CONCURRENT_JOBS, 2, 1, 8),
    ffmpegPath: env.FFMPEG_PATH?.trim() || 'ffmpeg',
    ffprobePath: env.FFPROBE_PATH?.trim() || 'ffprobe',
    logLevel: env.LOG_LEVEL?.trim() || 'info',
  };
}
