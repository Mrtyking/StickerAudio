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
          '-# WhatsApp Sound Stickers Synchronization',
          'Link your WhatsApp account with a high-definition **4K QR code** or an **8-character pairing code** and keep the session active permanently.',
          '',
          `Send a video or GIF in your configured WhatsApp group or community (or use \`#s+a\`), and the bot reacts with ${config.reactProcessing} and replies with a native **Sound Sticker** (${config.reactDone}).`,
        ].join('\n')
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
    )
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            '**Link Device (4K QR Code)**\nGenerate a 4K resolution QR code and scan it from your phone.'
          )
        )
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(PANEL_BUTTON_IDS.QR)
            .setLabel('Generate QR Code')
            .setStyle(ButtonStyle.Primary)
        )
    )
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            '**Link via Pairing Code**\nEnter your phone number to receive an 8-character pairing code.'
          )
        )
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(PANEL_BUTTON_IDS.PAIRING)
            .setLabel('Pairing Code')
            .setStyle(ButtonStyle.Secondary)
        )
    )
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            '**System Status**\nCheck live connection state, active WhatsApp session, and authorized groups.'
          )
        )
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(PANEL_BUTTON_IDS.STATUS)
            .setLabel('Check Status')
            .setStyle(ButtonStyle.Secondary)
        )
    )
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            '**Sign Out**\nUnlink the device and delete stored WhatsApp credentials from the server.'
          )
        )
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(PANEL_BUTTON_IDS.DISCONNECT)
            .setLabel('Disconnect')
            .setStyle(ButtonStyle.Danger)
        )
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(false)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        '-# Your session remains active 24/7 • Never share your QR or pairing code'
      )
    );

  return container;
}

export function buildQrContainer(
  config: AppConfig,
  qrWidth: number,
  note = 'Open WhatsApp → Settings → Linked Devices → Link a Device and scan this 4K QR code.'
): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(config.discordAccentColor)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`### WhatsApp 4K QR Code (${qrWidth}×${qrWidth})`)
    )
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(`attachment://${QR_ATTACHMENT_NAME}`)
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`${note}\n-# This QR refreshes automatically if it expires before scanning.`)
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
          `Phone number: \`+${phoneDigits}\``,
          `\`\`\`\n${formatted}\n\`\`\``,
          '1. Open **WhatsApp** on your phone → **Linked Devices** → **Link a Device**.',
          '2. Tap **Link with phone number instead** and enter the code above.',
          '-# Waiting for confirmation from WhatsApp…',
        ].join('\n')
      )
    );
}

export function buildStatusContainer(
  config: AppConfig,
  snapshot: WhatsAppStatusSnapshot,
  groups: WhatsAppGroupSummary[]
): ContainerBuilder {
  const statusBadge =
    snapshot.status === 'connected'
      ? '🟢 Connected'
      : snapshot.status === 'connecting'
        ? '🟡 Connecting'
        : '🔴 Disconnected';

  const uptimeText = snapshot.connectedAt
    ? `<t:${Math.floor(snapshot.connectedAt / 1000)}:R>`
    : 'Not connected';

  const lines = [
    `### ${config.discordPanelTitle} — System Status`,
    `**WhatsApp Connection:** ${statusBadge}`,
    `**Account:** ${snapshot.userId ? `\`${snapshot.userId}\`${snapshot.userName ? ` (${snapshot.userName})` : ''}` : 'None linked'}`,
    `**Connected Since:** ${uptimeText}`,
    `**Stickers Generated:** ${snapshot.stickersGenerated}`,
    `**FFmpeg Queue:** ${snapshot.activeJobs} active / ${snapshot.queuedJobs} queued`,
    `**Sticker Pack:** \`${config.stickerPackName}\` · \`${config.stickerAuthor}\``,
    `**Activated Groups:** ${snapshot.allowedGroups.length > 0 ? snapshot.allowedGroups.map((g) => `\`${g}\``).join(', ') : '_None — send /ready in a WhatsApp group_'}`,
    `**Activated Communities:** ${snapshot.allowedCommunities.length > 0 ? snapshot.allowedCommunities.map((c) => `\`${c}\``).join(', ') : '_None_'}`,
  ];

  const container = new ContainerBuilder()
    .setAccentColor(snapshot.status === 'connected' ? 0x57f287 : config.discordAccentColor)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')));

  if (groups.length > 0) {
    const preview = groups.slice(0, 12).map((g) => {
      const kind = g.isCommunity ? 'Community' : g.linkedParent ? 'Subgroup' : 'Group';
      const auth = g.authorized ? '✅' : '⛔';
      return `${auth} **${g.subject}** (${kind}) → \`${g.id}\``;
    });
    const extra = groups.length > 12 ? `\n-# …and ${groups.length - 12} more groups` : '';
    container
      .addSeparatorComponents(
        new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
      )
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
