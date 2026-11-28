import assert from 'node:assert/strict';
import test from 'node:test';
import { ComponentType, PermissionFlagsBits, type APIInteractionGuildMember } from 'discord.js';
import { loadConfig } from '../src/config.js';
import { canUseControlPanel, isGuildAllowed, memberHasRole } from '../src/discord/discordGuard.js';
import {
  BANNER_ATTACHMENT_NAME,
  buildActiveServersContainer,
  buildMainPanelContainer,
  buildPairingCodeContainer,
  buildQrContainer,
  buildStatusContainer,
  formatPairingCode,
  PANEL_BUTTON_IDS,
  QR_ATTACHMENT_NAME,
} from '../src/discord/panelBuilder.js';

test('discordGuard enforces guild whitelist and allowed role / admin access', () => {
  const cfg = loadConfig({
    DISCORD_ALLOWED_GUILD_IDS: '1539196908130533427',
    DISCORD_ALLOWED_ROLE_ID: '1539196908130533429',
  });

  assert.equal(isGuildAllowed('1539196908130533427', cfg.discordAllowedGuildIds), true);
  assert.equal(isGuildAllowed('999999999999999999', cfg.discordAllowedGuildIds), false);
  assert.equal(isGuildAllowed(null, cfg.discordAllowedGuildIds), false);

  const memberWithRole = { roles: ['1539196908130533429'] } as unknown as APIInteractionGuildMember;
  const memberWithoutRole = { roles: ['111111111111111111'] } as unknown as APIInteractionGuildMember;

  assert.equal(memberHasRole(memberWithRole, '1539196908130533429'), true);
  assert.equal(memberHasRole(memberWithoutRole, '1539196908130533429'), false);

  assert.equal(canUseControlPanel(memberWithRole, '0', cfg), true);
  assert.equal(canUseControlPanel(memberWithoutRole, '0', cfg), false);
  assert.equal(
    canUseControlPanel(memberWithoutRole, PermissionFlagsBits.Administrator.toString(), cfg),
    true
  );
});

test('panelBuilder generates valid Components V2 Container with MediaGallery and Section buttons', () => {
  const cfg = loadConfig({
    DISCORD_PANEL_TITLE: 'StickerAudio Sync',
    DISCORD_ACCENT_COLOR: '#5865F2',
    DISCORD_QR_WIDTH: '3840',
  });

  const panelJson = buildMainPanelContainer(cfg, true).toJSON();
  assert.equal(panelJson.type, ComponentType.Container);
  assert.equal(panelJson.accent_color, 0x5865f2);

  const serialized = JSON.stringify(panelJson);
  assert.equal(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(serialized), false, 'Panel must not contain emojis');

  const separators = panelJson.components.filter((c) => c.type === ComponentType.Separator);
  assert.equal(separators.length, 5);

  const gallery = panelJson.components.find((c) => c.type === ComponentType.MediaGallery);
  assert.ok(gallery && 'items' in gallery);
  assert.equal(gallery.items[0]?.media.url, `attachment://${BANNER_ATTACHMENT_NAME}`);

  const sections = panelJson.components.filter((c) => c.type === ComponentType.Section);
  assert.equal(sections.length, 4);

  const buttonIds = sections.map((s) => ('accessory' in s && 'custom_id' in s.accessory ? s.accessory.custom_id : ''));
  assert.deepEqual(buttonIds, [
    PANEL_BUTTON_IDS.QR,
    PANEL_BUTTON_IDS.PAIRING,
    PANEL_BUTTON_IDS.STATUS,
    PANEL_BUTTON_IDS.DISCONNECT,
  ]);

  const qrJson = buildQrContainer(cfg, 3840).toJSON();
  const qrGallery = qrJson.components.find((c) => c.type === ComponentType.MediaGallery);
  assert.ok(qrGallery && 'items' in qrGallery);
  assert.equal(qrGallery.items[0]?.media.url, `attachment://${QR_ATTACHMENT_NAME}`);

  assert.equal(formatPairingCode('abcd1234'), 'ABCD-1234');
  const pairJson = buildPairingCodeContainer(cfg, '15551234567', 'abcd1234').toJSON();
  assert.equal(pairJson.type, ComponentType.Container);

  const statusJson = buildStatusContainer(cfg, {
    status: 'connected',
    userId: '15551234567@s.whatsapp.net',
    userName: 'Bot',
    connectedAt: Date.now(),
    stickersGenerated: 3,
    activeJobs: 0,
    queuedJobs: 0,
    hasSavedCreds: true,
    allowedGroups: ['120363000000000001@g.us'],
    allowedCommunities: [],
  }).toJSON();
  assert.equal(statusJson.type, ComponentType.Container);
  const statusSerialized = JSON.stringify(statusJson);
  assert.equal(statusSerialized.includes('Metadata'), false);
  assert.equal(statusSerialized.includes('Activated Groups'), false);
  assert.equal(statusSerialized.includes('NexOAuth2'), true);
  assert.equal(serialized.includes('NexOAuth2'), true);

  const serversJson = buildActiveServersContainer(
    cfg,
    {
      status: 'connected',
      userId: '14015385814:24@s.whatsapp.net',
      userName: 'Owner',
      connectedAt: Date.now(),
      stickersGenerated: 5,
      activeJobs: 0,
      queuedJobs: 0,
      hasSavedCreds: true,
      allowedGroups: ['120363000000000001@g.us'],
      allowedCommunities: [],
    },
    [
      {
        id: '120363000000000001@g.us',
        subject: 'Sticker Group',
        isCommunity: false,
        memberCount: 24,
        authorized: true,
        autoStickerEnabled: true,
      },
      {
        id: '120363000000000999@g.us',
        subject: 'Private Blocked Chat',
        isCommunity: false,
        memberCount: 5,
        authorized: false,
        autoStickerEnabled: true,
      },
    ]
  ).toJSON();
  const serversSerialized = JSON.stringify(serversJson);
  assert.equal(serversSerialized.includes('Sticker Group'), true);
  assert.equal(serversSerialized.includes('Private Blocked Chat'), false);
  assert.equal(serversSerialized.includes('NexOAuth2'), true);
});

test('src/ contains zero hardcoded emoji characters', async () => {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2300}-\u{23FF}]/u;

  async function scanDir(dir: string): Promise<void> {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await scanDir(full);
      } else if (entry.name.endsWith('.ts')) {
        const content = await fs.readFile(full, 'utf8');
        assert.equal(emojiRegex.test(content), false, `Found emoji in ${full}`);
      }
    }
  }

  await scanDir(path.resolve('src'));
});
