import { isJidGroup, type GroupMetadata, type WAMessage } from '@whiskeysockets/baileys';
import { normalizeUserIdentifier, type AppConfig } from '../config.js';
import type { GroupSettingsStore } from './groupSettings.js';

export type ParsedCommand =
  | { kind: 'ready' }
  | { kind: 'unready' }
  | { kind: 'help' };

export function parseBotCommand(text: string, prefixes: string[]): ParsedCommand | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;

  const prefix = prefixes.find((p) => p && trimmed.startsWith(p));
  if (!prefix) return undefined;

  const body = trimmed.slice(prefix.length).trim();
  if (!body) return undefined;

  const cmd = (body.split(/\s+/)[0] ?? '').toLowerCase();

  if (cmd === 'ready') {
    return { kind: 'ready' };
  }
  if (cmd === 'unready') {
    return { kind: 'unready' };
  }
  if (['ayuda', 'help', 'info', 'reglas'].includes(cmd)) {
    return { kind: 'help' };
  }
  return undefined;
}

export function isOwnerSender(msg: WAMessage, config: AppConfig): boolean {
  if (msg.key.fromMe) return true;
  const candidates = [msg.key.participant, msg.key.participantAlt, msg.key.remoteJid, msg.key.remoteJidAlt]
    .filter((v): v is string => Boolean(v))
    .map(normalizeUserIdentifier);

  return candidates.some((id) => config.ownerUsers.has(id));
}

export function isGroupAdminSender(
  msg: WAMessage,
  metadata: GroupMetadata | undefined,
  config: AppConfig
): boolean {
  if (isOwnerSender(msg, config)) return true;
  if (!metadata) return false;

  const senderIds = new Set(
    [msg.key.participant, msg.key.participantAlt]
      .filter((v): v is string => Boolean(v))
      .map(normalizeUserIdentifier)
      .filter(Boolean)
  );
  if (senderIds.size === 0) return false;

  return metadata.participants.some((p) => {
    const isAdmin = p.isAdmin || p.isSuperAdmin || p.admin === 'admin' || p.admin === 'superadmin';
    if (!isAdmin) return false;
    const pIds = [p.id, p.phoneNumber, p.lid].filter((v): v is string => Boolean(v)).map(normalizeUserIdentifier);
    return pIds.some((id) => senderIds.has(id));
  });
}

/** A group is authorized only after the bot owner ran /ready in it (stored in the settings store). */
export function isAuthorizedGroup(
  chatJid: string,
  metadata: GroupMetadata | undefined,
  store: GroupSettingsStore
): boolean {
  const normalized = chatJid.toLowerCase();
  if (store.getRuntimeAllowedGroups().has(normalized)) return true;
  if (store.getRuntimeAllowedCommunities().has(normalized)) return true;

  const linkedParent = metadata?.linkedParent?.toLowerCase();
  return Boolean(linkedParent && store.getRuntimeAllowedCommunities().has(linkedParent));
}

export function isChatAllowed(
  chatJid: string,
  metadata: GroupMetadata | undefined,
  config: AppConfig,
  store: GroupSettingsStore
): boolean {
  if (isJidGroup(chatJid)) {
    return isAuthorizedGroup(chatJid, metadata, store);
  }
  return config.allowPrivateChats;
}
