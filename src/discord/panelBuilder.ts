import {
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
} from 'discord.js';
import type { AppConfig } from '../config.js';
import type { WhatsAppGroupSummary, WhatsAppStatusSnapshot } from '../whatsapp/bot.js';

export const PANEL_BUTTON_IDS = {
  QR: 'wa_panel:qr',
  PAIRING: 'wa_panel:pairing',
  STATUS: 'wa_panel:status',
  DISCONNECT: 'wa_panel:disconnect',
} as const;

export const PAIRING_MODAL_ID = 'wa_panel:pairing_modal';
export const PAIRING_PHONE_INPUT_ID = 'wa_panel:phone_input';
export const BANNER_ATTACHMENT_NAME = 'nobody.gif';
export const QR_ATTACHMENT_NAME = 'whatsapp-qr-4k.png';

const BRAND_FOOTER = 'by [NexOAuth2](https://nexoauth2.com/)';

function createDivider(): SeparatorBuilder {
  return new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true);
}

export function buildMainPanelContainer(
  config: AppConfig,
  hasBannerAttachment: boolean
): ContainerBuilder {
  const container = new ContainerBuilder().setAccentColor(config.discordAccentColor);

  if (hasBannerAttachment) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(`attachment://${BANNER_ATTACHMENT_NAME}`)
      )
    );
  }

  container
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          `## ${config.discordPanelTitle}`,
          '-# WhatsApp Synchronization & Sound Stickers',
          '',
          '`SESSION` **Permanent Connection** — Link your WhatsApp account in high-definition 4K QR or with an 8-character pairing code and keep the session active 24/7.',
          '',
          '`STICKERS` **Automatic Conversion** — Run `/ready` as group admin inside any WhatsApp group where the bot is present. Send any video, GIF, or TikTok / Instagram link to get the watermark-free HD video and synchronized Sound Sticker.',
        ].join('\n')
      )
    )
    .addSeparatorComponents(createDivider())
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            '`01` **Link Device (4K QR)**\n-# Generate a high-definition 4K QR code and scan it from your phone.'
          )
        )
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(PANEL_BUTTON_IDS.QR)
            .setLabel('Generate QR Code')
            .setStyle(ButtonStyle.Primary)
        )
    )
    .addSeparatorComponents(createDivider())
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            '`02` **Link via Pairing Code**\n-# Enter your phone number to receive an 8-character linking code.'
          )
        )
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(PANEL_BUTTON_IDS.PAIRING)
            .setLabel('Pairing Code')
            .setStyle(ButtonStyle.Secondary)
        )
    )
    .addSeparatorComponents(createDivider())
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            '`03` **System Status**\n-# Check live connection health and active WhatsApp session.'
          )
        )
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(PANEL_BUTTON_IDS.STATUS)
            .setLabel('Check Status')
            .setStyle(ButtonStyle.Secondary)
        )
    )
    .addSeparatorComponents(createDivider())
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            '`04` **Close Session**\n-# Unlink the device and delete stored credentials from the server.'
          )
        )
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(PANEL_BUTTON_IDS.DISCONNECT)
            .setLabel('Disconnect')
            .setStyle(ButtonStyle.Danger)
        )
    )
    .addSeparatorComponents(createDivider())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# Your session stays active 24/7  •  Never share your QR code or pairing code  •  ${BRAND_FOOTER}`
      )
    );

  return container;
}

export function buildQrContainer(
  config: AppConfig,
  qrWidth: number,
  note = '`SCAN` **Open WhatsApp** — Go to **Settings > Linked Devices > Link a Device** and scan the 4K QR code above.'
): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(config.discordAccentColor)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### WhatsApp 4K QR Code\n-# High-definition ${qrWidth}x${qrWidth} resolution`
      )
    )
    .addSeparatorComponents(createDivider())
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(`attachment://${QR_ATTACHMENT_NAME}`)
      )
    )
    .addSeparatorComponents(createDivider())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `${note}\n-# The QR code refreshes automatically if it expires before scanning  •  ${BRAND_FOOTER}`
      )
    );
}

export function formatPairingCode(rawCode: string): string {
  const clean = rawCode.trim().toUpperCase();
  if (clean.length === 8 && !clean.includes('-')) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean;
}

export function buildPairingCodeContainer(
  config: AppConfig,
  phoneDigits: string,
  code: string
): ContainerBuilder {
  const formatted = formatPairingCode(code);
  return new ContainerBuilder()
    .setAccentColor(config.discordAccentColor)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          '### WhatsApp Pairing Code',
          `-# Target number: +${phoneDigits}`,
          `\`\`\`\n${formatted}\n\`\`\``,
          '`01` **Open Linked Devices** — Go to **WhatsApp > Linked Devices > Link a Device**.',
          '`02` **Use Phone Number** — Tap **Link with phone number instead** and enter the code above.',
        ].join('\n')
      )
    )
    .addSeparatorComponents(createDivider())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# Waiting for confirmation from your device  •  ${BRAND_FOOTER}`
      )
    );
}

export function buildStatusContainer(
  config: AppConfig,
  snapshot: WhatsAppStatusSnapshot
): ContainerBuilder {
  const statusBadge =
    snapshot.status === 'connected'
      ? '`ONLINE`'
      : snapshot.status === 'connecting'
        ? '`CONNECTING`'
        : '`OFFLINE`';

  const uptimeText = snapshot.connectedAt
    ? `<t:${Math.floor(snapshot.connectedAt / 1000)}:R>`
    : 'Not connected';

  const accountText = snapshot.userId
    ? `\`${snapshot.userId}\`${snapshot.userName ? ` (${snapshot.userName})` : ''}`
    : 'No account linked';

  const lines = [
    `### ${config.discordPanelTitle} — System Status`,
    '-# Live diagnostic overview',
    '',
    `\`STATE\` **Connection:** ${statusBadge}`,
    `\`ACCOUNT\` **Linked Device:** ${accountText}`,
    `\`UPTIME\` **Connected Since:** ${uptimeText}`,
    `\`STATS\` **Stickers Generated:** \`${snapshot.stickersGenerated}\``,
    `\`QUEUE\` **FFmpeg Workers:** \`${snapshot.activeJobs}\` active / \`${snapshot.queuedJobs}\` queued`,
  ];

  return new ContainerBuilder()
    .setAccentColor(snapshot.status === 'connected' ? 0x57f287 : config.discordAccentColor)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')))
    .addSeparatorComponents(createDivider())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${BRAND_FOOTER}`));
}

export function buildActiveServersContainer(
  config: AppConfig,
  snapshot: WhatsAppStatusSnapshot,
  groups: WhatsAppGroupSummary[]
): ContainerBuilder {
  const activeGroups = groups.filter((g) => g.authorized);
  const statusBadge =
    snapshot.status === 'connected'
      ? '`ONLINE`'
      : snapshot.status === 'connecting'
        ? '`CONNECTING`'
        : '`OFFLINE`';

  const accountText = snapshot.userId
    ? `\`${snapshot.userId.split(':')[0]}@s.whatsapp.net\``
    : 'No account linked';

  const storedTotal = snapshot.allowedGroups.length + snapshot.allowedCommunities.length;
  const runningCount = snapshot.status === 'connected' ? activeGroups.length : storedTotal;

  const headerLines = [
    `### ${config.discordPanelTitle} — Active WhatsApp Servers`,
    '-# Authorized WhatsApp groups & communities currently running Sound Stickers',
    '',
    `\`STATE\` **Session:** ${statusBadge} (${accountText})`,
    `\`ACTIVE\` **Authorized Servers:** \`${runningCount}\``,
  ];

  let bodyText: string;
  if (snapshot.status !== 'connected') {
    bodyText =
      storedTotal > 0
        ? [
            '`STANDBY` **WhatsApp Offline** — Link the session from `/setuppanel` to view live group names.',
            ...snapshot.allowedGroups
              .slice(0, 15)
              .map((jid, idx) => `\`${String(idx + 1).padStart(2, '0')}\` \`${jid}\` · \`GROUP\``),
            ...snapshot.allowedCommunities
              .slice(0, 10)
              .map((jid, idx) => `\`C${idx + 1}\` \`${jid}\` · \`COMMUNITY\``),
          ].join('\n')
        : '`NONE` **No Active Servers** — Link WhatsApp and send `/ready` as admin inside a group.';
  } else if (activeGroups.length === 0) {
    bodyText =
      '`NONE` **No Active Servers Yet** — Send `/ready` as group admin inside any WhatsApp group where the bot is present.';
  } else {
    const visible = activeGroups.slice(0, 15);
    const entries = visible.map((g, idx) => {
      const num = String(idx + 1).padStart(2, '0');
      const kindBadge = g.isCommunity
        ? '`COMMUNITY`'
        : g.linkedParent
          ? '`SUBGROUP`'
          : '`GROUP`';
      const safeName = g.subject.replace(/[`\r\n]+/g, ' ').trim() || 'Unnamed Group';
      const membersInfo = g.memberCount > 0 ? `Members: \`${g.memberCount}\`  •  ` : '';
      return `\`${num}\` **${safeName}** · ${kindBadge}\n-# ${membersInfo}ID: \`${g.id}\``;
    });
    if (activeGroups.length > visible.length) {
      entries.push(`-# ...and ${activeGroups.length - visible.length} more active servers`);
    }
    bodyText = entries.join('\n\n');
  }

  return new ContainerBuilder()
    .setAccentColor(snapshot.status === 'connected' ? 0x57f287 : config.discordAccentColor)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(headerLines.join('\n')))
    .addSeparatorComponents(createDivider())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(bodyText))
    .addSeparatorComponents(createDivider())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# Manage authorization in WhatsApp with /ready and /unready  •  ${BRAND_FOOTER}`
      )
    );
}

export function buildNoticeContainer(
  title: string,
  description: string,
  accentColor = 0x5865f2
): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(accentColor)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`### ${title}\n${description}`)
    )
    .addSeparatorComponents(createDivider())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${BRAND_FOOTER}`));
}
