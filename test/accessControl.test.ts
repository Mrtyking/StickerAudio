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
import { BoundedIdSet } from '../src/whatsapp/bot.js';

test('parseBotCommand recognizes /ready, /unready, /ayuda, /addadmin, and /deladmin', () => {
  const prefixes = ['/', '#', '!'];
  assert.deepEqual(parseBotCommand('/ready', prefixes), { kind: 'ready' });
  assert.deepEqual(parseBotCommand('/unready', prefixes), { kind: 'unready' });
  assert.deepEqual(parseBotCommand('/ayuda', prefixes), { kind: 'help' });
  assert.deepEqual(parseBotCommand('/help', prefixes), { kind: 'help' });
  assert.deepEqual(parseBotCommand('/addadmin @15551234567', prefixes), {
    kind: 'add_admin',
    target: '15551234567',
  });
  assert.deepEqual(parseBotCommand('/deladmin 15551234567', prefixes), {
    kind: 'del_admin',
    target: '15551234567',
  });
  assert.equal(parseBotCommand('#s+a', prefixes), undefined);
  assert.equal(parseBotCommand('#s', prefixes), undefined);
  assert.equal(parseBotCommand('hola que tal', prefixes), undefined);
});

test('/ready multi-group whitelist & botAdmins persistence across reloads', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wl-'));
  try {
    const cfg = loadConfig({
      ALLOW_PRIVATE_CHATS: 'false',
      OWNER_JIDS: '5215511112222@s.whatsapp.net',
      REACT_PROCESSING: '',
    });
    // Empty env string falls back to default reaction emoji and keeps source videos by default
    assert.equal(cfg.deleteSourceMessage, false);
    assert.equal(cfg.reactProcessing, '\u23f3');
    assert.equal(cfg.reactDone, '\u2705');

    const store = new GroupSettingsStore(dir);
    await store.load();

    const groupA = '120363000000000111@g.us';
    const groupB = '120363000000000333@g.us';
    const sub = {
      id: '120363000000000222@g.us',
      subject: 'Sub',
      linkedParent: '120363000000000999@g.us',
      participants: [],
    } as unknown as GroupMetadata;

    assert.equal(isAuthorizedGroup(groupA, undefined, store), false);

    // Authorize multiple groups simultaneously
    await store.addAllowedGroup(groupA);
    await store.addAllowedGroup(groupB);
    assert.equal(isAuthorizedGroup(groupA, undefined, store), true);
    assert.equal(isAuthorizedGroup(groupB, undefined, store), true);

    assert.equal(isAuthorizedGroup(sub.id, sub, store), false);
    await store.addAllowedCommunity('120363000000000999@g.us');
    assert.equal(isAuthorizedGroup(sub.id, sub, store), true);

    // Add delegated bot admin
    await store.addBotAdmin('15558889999@s.whatsapp.net');
    const delegatedMsg = {
      key: { remoteJid: groupA, fromMe: false, participant: '15558889999@s.whatsapp.net' },
    } as WAMessage;
    assert.equal(isOwnerSender(delegatedMsg, cfg, store), true);
    assert.equal(isGroupAdminSender(delegatedMsg, undefined, cfg, store), true);

    const reloaded = new GroupSettingsStore(dir);
    await reloaded.load();
    assert.equal(isChatAllowed(groupA, undefined, cfg, reloaded), true);
    assert.equal(isChatAllowed(groupB, undefined, cfg, reloaded), true);
    assert.equal(isOwnerSender(delegatedMsg, cfg, reloaded), true);

    await reloaded.removeBotAdmin('15558889999');
    assert.equal(isOwnerSender(delegatedMsg, cfg, reloaded), false);

    await reloaded.removeAllowedGroup(groupA);
    assert.equal(isChatAllowed(groupA, undefined, cfg, reloaded), false);
    assert.equal(isChatAllowed(groupB, undefined, cfg, reloaded), true);
    assert.equal(isChatAllowed('5215511112222@s.whatsapp.net', undefined, cfg, reloaded), false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('owner and group admin detection allows any group admin to authorize groups', () => {
  const cfg = loadConfig({ OWNER_JIDS: '5215511112222@s.whatsapp.net' });
  const meta = {
    id: '120363000000000222@g.us',
    subject: 'Sub',
    participants: [
      { id: '998877665544@lid', phoneNumber: '5215599998888@s.whatsapp.net', admin: 'admin' },
    ],
  } as unknown as GroupMetadata;

  const adminMsg = { key: { remoteJid: meta.id, fromMe: false, participant: '998877665544@lid' } } as WAMessage;
  const ownerMsg = {
    key: { remoteJid: meta.id, fromMe: false, participant: '1@lid', participantAlt: '5215511112222@s.whatsapp.net' },
  } as WAMessage;
  const selfMsg = { key: { remoteJid: meta.id, fromMe: true } } as WAMessage;
  const strangerMsg = { key: { remoteJid: meta.id, fromMe: false, participant: '777@lid' } } as WAMessage;

  assert.equal(isGroupAdminSender(adminMsg, meta, cfg), true);
  assert.equal(isOwnerSender(ownerMsg, cfg), true);
  assert.equal(isOwnerSender(selfMsg, cfg), true);
  assert.equal(isOwnerSender(strangerMsg, cfg), false);
  assert.equal(isOwnerSender(adminMsg, cfg), false);
});

test('BoundedIdSet deduplicates repeated incoming message keys and evicts oldest entries cleanly', () => {
  const seen = new BoundedIdSet(3);
  seen.add('chat1:MSG_A');
  seen.add('chat1:MSG_B');
  seen.add('chat1:MSG_C');

  assert.equal(seen.has('chat1:MSG_A'), true);
  assert.equal(seen.has('chat1:MSG_B'), true);

  seen.add('chat1:MSG_D');
  assert.equal(seen.has('chat1:MSG_A'), false);
  assert.equal(seen.has('chat1:MSG_D'), true);
});
