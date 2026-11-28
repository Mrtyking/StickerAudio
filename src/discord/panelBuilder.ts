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
          '`STICKERS` **Automatic Conversion** — Run `/ready` inside your WhatsApp group or community. Any video or GIF sent is automatically converted into a native Sound Sticker and cleaned up.',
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
            '`03` **System Status**\n-# Check live connection health, linked session, and activated groups.'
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
        '-# Your session stays active 24/7  •  Never share your QR code or pairing code'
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
        `${note}\n-# The QR code refreshes automatically if it expires before scanning.`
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
      new TextDisplayBuilder().setContent('-# Waiting for confirmation from your device')
    );
}

export function buildStatusContainer(
  config: AppConfig,
  snapshot: WhatsAppStatusSnapshot,
  groups: WhatsAppGroupSummary[]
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
    `\`PACK\` **Metadata:** \`${config.stickerPackName}\` · \`${config.stickerAuthor}\``,
    `\`GROUPS\` **Activated Groups:** ${snapshot.allowedGroups.length > 0 ? snapshot.allowedGroups.map((g) => `\`${g}\``).join(', ') : 'None (send `/ready` in a WhatsApp group)'}`,
    ...(snapshot.allowedCommunities.length > 0
      ? [
          `\`COMMUNITIES\` **Activated Communities:** ${snapshot.allowedCommunities.map((c) => `\`${c}\``).join(', ')}`,
        ]
      : []),
  ];

  const container = new ContainerBuilder()
    .setAccentColor(snapshot.status === 'connected' ? 0x57f287 : config.discordAccentColor)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')));

  if (groups.length > 0) {
    const preview = groups.slice(0, 12).map((g) => {
      const kind = g.isCommunity ? 'Community' : g.linkedParent ? 'Subgroup' : 'Group';
      const stateTag = g.authorized ? '`ACTIVE`' : '`INACTIVE`';
      return `${stateTag} **${g.subject}** (${kind}) — \`${g.id}\``;
    });
    const extra = groups.length > 12 ? `\n-# ...and ${groups.length - 12} additional groups` : '';
    container
      .addSeparatorComponents(createDivider())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**Detected WhatsApp Groups (${groups.length})**\n${preview.join('\n')}${extra}`
        )
      );
  }

  return container;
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
    );
}
