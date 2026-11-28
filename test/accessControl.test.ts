import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';
import type { GroupMetadata, WAMessage } from '@whiskeysockets/baileys';
import { loadConfig } from '../src/config.js';
import {
  isAuthorizedGroup,
  isChatAllowed,
  isGroupAdminSender,
  isOwnerSender,
  parseBotCommand,
} from '../src/whatsapp/accessControl.js';
import { GroupSettingsStore } from '../src/whatsapp/groupSettings.js';

test('parseBotCommand recognizes #s+a, #s, /ready, /unready and admin commands', () => {
  const prefixes = ['#', '!', '/'];
  assert.deepEqual(parseBotCommand('#s+a', prefixes), { kind: 'sticker_with_audio', fitOverride: undefined });
  assert.deepEqual(parseBotCommand('!s+a crop', prefixes), { kind: 'sticker_with_audio', fitOverride: 'cover' });
  assert.deepEqual(parseBotCommand('/s full', prefixes), { kind: 'sticker_no_audio', fitOverride: 'contain' });
  assert.deepEqual(parseBotCommand('/ready', prefixes), { kind: 'ready' });
  assert.deepEqual(parseBotCommand('/unready', prefixes), { kind: 'unready' });
  assert.deepEqual(parseBotCommand('#autosticker off', prefixes), { kind: 'toggle_autosticker', enabled: false });
  assert.deepEqual(parseBotCommand('#id', prefixes), { kind: 'get_id' });
  assert.equal(parseBotCommand('hola que tal', prefixes), undefined);
});

test('/ready whitelist: only activated groups (or subgroups of an activated community) are allowed', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wl-'));
  try {
    const cfg = loadConfig({ ALLOW_PRIVATE_CHATS: 'false', OWNER_JIDS: '5215511112222@s.whatsapp.net' });
    const store = new GroupSettingsStore(dir);
    await store.load();

    const sub = { id: '120363000000000222@g.us', subject: 'Sub', linkedParent: '120363000000000999@g.us', participants: [] } as unknown as GroupMetadata;
    assert.equal(isAuthorizedGroup('120363000000000111@g.us', undefined, store), false);

    await store.addAllowedGroup('120363000000000111@g.us');
    assert.equal(isAuthorizedGroup('120363000000000111@g.us', undefined, store), true);
    assert.equal(isAuthorizedGroup('120363000000000333@g.us', undefined, store), false);

    assert.equal(isAuthorizedGroup(sub.id, sub, store), false);
    await store.addAllowedCommunity('120363000000000999@g.us');
    assert.equal(isAuthorizedGroup(sub.id, sub, store), true);

    // persisted across restarts
    const reloaded = new GroupSettingsStore(dir);
    await reloaded.load();
    assert.equal(isChatAllowed('120363000000000111@g.us', undefined, cfg, reloaded), true);

    await reloaded.removeAllowedGroup('120363000000000111@g.us');
    assert.equal(isChatAllowed('120363000000000111@g.us', undefined, cfg, reloaded), false);
    assert.equal(isChatAllowed('5215511112222@s.whatsapp.net', undefined, cfg, reloaded), false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('owner / admin detection', () => {
  const cfg = loadConfig({ OWNER_JIDS: '5215511112222@s.whatsapp.net' });
  const meta = {
    id: '120363000000000222@g.us',
    subject: 'Sub',
    participants: [{ id: '998877665544@lid', phoneNumber: '5215599998888@s.whatsapp.net', admin: 'admin' }],
  } as unknown as GroupMetadata;

  const adminMsg = { key: { remoteJid: meta.id, fromMe: false, participant: '998877665544@lid' } } as WAMessage;
  const ownerMsg = { key: { remoteJid: meta.id, fromMe: false, participant: '1@lid', participantAlt: '5215511112222@s.whatsapp.net' } } as WAMessage;
  const selfMsg = { key: { remoteJid: meta.id, fromMe: true } } as WAMessage;
  const strangerMsg = { key: { remoteJid: meta.id, fromMe: false, participant: '777@lid' } } as WAMessage;

  assert.equal(isGroupAdminSender(adminMsg, meta, cfg), true);
  assert.equal(isOwnerSender(ownerMsg, cfg), true);
  assert.equal(isOwnerSender(selfMsg, cfg), true);
  assert.equal(isOwnerSender(strangerMsg, cfg), false);
  assert.equal(isOwnerSender(adminMsg, cfg), false);
});
