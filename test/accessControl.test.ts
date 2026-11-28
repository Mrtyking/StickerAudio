import assert from 'node:assert/strict';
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

test('parseBotCommand recognizes #s+a, #s, fit overrides, and admin commands', () => {
  const prefixes = ['#', '!', '/'];
  assert.deepEqual(parseBotCommand('#s+a', prefixes), {
    kind: 'sticker_with_audio',
    fitOverride: undefined,
  });
  assert.deepEqual(parseBotCommand('!s+a crop', prefixes), {
    kind: 'sticker_with_audio',
    fitOverride: 'cover',
  });
  assert.deepEqual(parseBotCommand('/s full', prefixes), {
    kind: 'sticker_no_audio',
    fitOverride: 'contain',
  });
  assert.deepEqual(parseBotCommand('#autosticker off', prefixes), {
    kind: 'toggle_autosticker',
    enabled: false,
  });
  assert.deepEqual(parseBotCommand('#id', prefixes), { kind: 'get_id' });
  assert.equal(parseBotCommand('hola que tal', prefixes), undefined);
});

test('accessControl authorizes configured groups and community subgroups via linkedParent', () => {
  const cfg = loadConfig({
    ALLOWED_GROUPS: '120363000000000111@g.us',
    ALLOWED_COMMUNITIES: '120363000000000999',
    ALLOW_PRIVATE_CHATS: 'false',
    OWNER_JIDS: '5215511112222@s.whatsapp.net',
  });

  const subgroupMeta = {
    id: '120363000000000222@g.us',
    subject: 'Stickers de la comunidad',
    linkedParent: '120363000000000999@g.us',
    participants: [
      { id: '998877665544@lid', phoneNumber: '5215599998888@s.whatsapp.net', admin: 'admin' },
    ],
  } as GroupMetadata;

  assert.equal(isAuthorizedGroup('120363000000000111@g.us', undefined, cfg), true);
  assert.equal(isAuthorizedGroup('120363000000000222@g.us', subgroupMeta, cfg), true);
  assert.equal(isAuthorizedGroup('120363000000000333@g.us', undefined, cfg), false);
  assert.equal(isChatAllowed('5215511112222@s.whatsapp.net', undefined, cfg), false);

  const adminMsg = {
    key: {
      remoteJid: '120363000000000222@g.us',
      fromMe: false,
      participant: '998877665544@lid',
      participantAlt: '5215599998888@s.whatsapp.net',
    },
  } as WAMessage;

  const ownerMsg = {
    key: {
      remoteJid: '120363000000000333@g.us',
      fromMe: false,
      participant: '11223344@lid',
      participantAlt: '5215511112222@s.whatsapp.net',
    },
  } as WAMessage;

  assert.equal(isGroupAdminSender(adminMsg, subgroupMeta, cfg), true);
  assert.equal(isOwnerSender(ownerMsg, cfg), true);
});
