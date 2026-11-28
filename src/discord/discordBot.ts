import {
  ActionRowBuilder,
  AttachmentBuilder,
  Client,
  GatewayIntentBits,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  type Interaction,
} from 'discord.js';
import fs from 'node:fs/promises';
import QRCode from 'qrcode';
import type { AppConfig } from '../config.js';
import type { WhatsAppManager } from '../whatsapp/bot.js';
import {
  canUseControlPanel,
  isAdminPermissions,
  isGuildAllowed,
} from './discordGuard.js';
import {
  BANNER_ATTACHMENT_NAME,
  buildMainPanelContainer,
  buildNoticeContainer,
  buildPairingCodeContainer,
  buildQrContainer,
  buildStatusContainer,
  PAIRING_MODAL_ID,
  PAIRING_PHONE_INPUT_ID,
  PANEL_BUTTON_IDS,
  QR_ATTACHMENT_NAME,
} from './panelBuilder.js';

const V2_EPHEMERAL_FLAGS = MessageFlags.Ephemeral | MessageFlags.IsComponentsV2;

function buildSlashCommands() {
  const setupPanel = new SlashCommandBuilder()
    .setName('setuppanel')
    .setDescription('Deploy the WhatsApp Sound Stickers sync panel in this channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addChannelOption((opt) =>
      opt
        .setName('channel')
        .setDescription('Target channel to post the panel (defaults to current channel)')
        .setRequired(false)
    );

  const waGroup = new SlashCommandBuilder()
    .setName('wagroup')
    .setDescription('Manage authorized WhatsApp groups and communities')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((sub) =>
      sub.setName('list').setDescription('List authorized and detected WhatsApp groups/communities')
    )
    .addSubcommand((sub) =>
      sub
        .setName('allow')
        .setDescription('Authorize a WhatsApp group JID')
        .addStringOption((opt) =>
          opt.setName('jid').setDescription('WhatsApp group JID (e.g. 120363...@g.us)').setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('community')
        .setDescription('Authorize an entire WhatsApp Community parent JID')
        .addStringOption((opt) =>
          opt.setName('jid').setDescription('WhatsApp community JID (e.g. 120363...@g.us)').setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Remove a runtime-authorized WhatsApp group or community JID')
        .addStringOption((opt) =>
          opt.setName('jid').setDescription('WhatsApp group or community JID').setRequired(true)
        )
    );

  return [setupPanel.toJSON(), waGroup.toJSON()];
}

async function registerGuildCommands(config: AppConfig, logger: WhatsAppManager['logger']): Promise<void> {
  if (!config.discordClientId) {
    logger.warn('DISCORD_CLIENT_ID is empty; skipping automatic slash command registration.');
    return;
  }
  const rest = new REST({ version: '10' }).setToken(config.discordToken);
  const body = buildSlashCommands();

  // Clear global commands so commands only exist on whitelisted guilds.
  await rest.put(Routes.applicationCommands(config.discordClientId), { body: [] });

  for (const guildId of config.discordAllowedGuildIds) {
    await rest.put(Routes.applicationGuildCommands(config.discordClientId, guildId), { body });
    logger.info({ guildId }, 'Discord slash commands registered for whitelisted guild');
  }
}

async function generate4kQrBuffer(qrString: string, width: number): Promise<Buffer> {
  return QRCode.toBuffer(qrString, {
    type: 'png',
    width,
    margin: 4,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#000000FF',
      light: '#FFFFFFFF',
    },
  });
}

async function checkFileExists(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

export async function startDiscordBot(
  config: AppConfig,
  waManager: WhatsAppManager
): Promise<Client> {
  const logger = waManager.logger;
  const client = new Client({
    intents: [GatewayIntentBits.Guilds],
  });

  async function enforceWhitelist(): Promise<void> {
    for (const guild of client.guilds.cache.values()) {
      if (!isGuildAllowed(guild.id, config.discordAllowedGuildIds)) {
        logger.warn({ guildId: guild.id, name: guild.name }, 'Leaving non-whitelisted Discord guild');
        try {
          await guild.leave();
        } catch (err) {
          logger.error({ err, guildId: guild.id }, 'Failed leaving non-whitelisted guild');
        }
      }
    }
  }

  async function replyNotice(
    interaction: Extract<Interaction, { reply: Function; deferred?: boolean; replied?: boolean }>,
    title: string,
    description: string,
    accentColor = config.discordAccentColor
  ): Promise<void> {
    const container = buildNoticeContainer(title, description, accentColor);
    if ('deferred' in interaction && (interaction.deferred || interaction.replied)) {
      await interaction.editReply({
        components: [container],
        files: [],
        attachments: [],
        flags: MessageFlags.IsComponentsV2,
      });
    } else {
      await interaction.reply({
        components: [container],
        flags: V2_EPHEMERAL_FLAGS,
      });
    }
  }

  async function handleSetupPanel(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!isAdminPermissions(interaction.memberPermissions)) {
      await replyNotice(
        interaction,
        'Permission Denied',
        'Only server administrators can deploy the panel.',
        0xed4245
      );
      return;
    }

    const chosenChannel = interaction.options.getChannel('channel') ?? interaction.channel;
    if (!chosenChannel || !('send' in chosenChannel) || typeof chosenChannel.send !== 'function') {
      await replyNotice(
        interaction,
        'Invalid Channel',
        'Select a text channel where the bot has permission to send messages.',
        0xed4245
      );
      return;
    }

    await interaction.deferReply({ flags: V2_EPHEMERAL_FLAGS });

    const hasBanner = await checkFileExists(config.discordBannerPath);
    const files = hasBanner
      ? [new AttachmentBuilder(config.discordBannerPath, { name: BANNER_ATTACHMENT_NAME })]
      : [];
    const panelContainer = buildMainPanelContainer(config, hasBanner);

    await chosenChannel.send({
      components: [panelContainer],
      files,
      flags: MessageFlags.IsComponentsV2,
    });

    await replyNotice(
      interaction,
      'Panel Deployed',
      `The sync panel has been posted to <#${chosenChannel.id}>.`,
      0x57f287
    );
  }

  async function handleWaGroupCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!isAdminPermissions(interaction.memberPermissions)) {
      await replyNotice(
        interaction,
        'Permission Denied',
        'Only server administrators can manage authorized WhatsApp groups.',
        0xed4245
      );
      return;
    }

    await interaction.deferReply({ flags: V2_EPHEMERAL_FLAGS });
    const sub = interaction.options.getSubcommand();

    if (sub === 'list') {
      const snapshot = await waManager.getStatusSnapshot();
      const groups = await waManager.getParticipatingGroupsSnapshot();
      await interaction.editReply({
        components: [buildStatusContainer(config, snapshot, groups)],
        flags: MessageFlags.IsComponentsV2,
      });
      return;
    }

    const rawJid = interaction.options.getString('jid', true);
    if (sub === 'allow') {
      const norm = await waManager.groupSettings.addAllowedGroup(rawJid);
      await replyNotice(
        interaction,
        'WhatsApp Group Authorized',
        `Added \`${norm}\` to authorized groups.`,
        0x57f287
      );
      return;
    }

    if (sub === 'community') {
      const norm = await waManager.groupSettings.addAllowedCommunity(rawJid);
      await replyNotice(
        interaction,
        'WhatsApp Community Authorized',
        `Added community \`${norm}\`. All subgroups linked to this community are now authorized.`,
        0x57f287
      );
      return;
    }

    if (sub === 'remove') {
      const removedG = await waManager.groupSettings.removeAllowedGroup(rawJid);
      const removedC = await waManager.groupSettings.removeAllowedCommunity(rawJid);
      const desc =
        removedG || removedC
          ? `Removed \`${rawJid}\` from runtime allowlist.`
          : `\`${rawJid}\` was not in the runtime allowlist (check \`.env\` if configured statically).`;
      await replyNotice(interaction, 'WhatsApp Allowlist Updated', desc);
    }
  }

  function attachLiveLinkUpdater(
    interaction: Extract<Interaction, { editReply: Function }>,
    options: { listenForQrRefresh: boolean }
  ): void {
    const timeout = setTimeout(() => {
      cleanup();
    }, 120_000);

    const onQr = async (nextQr: string) => {
      if (!options.listenForQrRefresh) return;
      try {
        const png = await generate4kQrBuffer(nextQr, config.discordQrWidth);
        await interaction.editReply({
          components: [buildQrContainer(config, config.discordQrWidth)],
          files: [new AttachmentBuilder(png, { name: QR_ATTACHMENT_NAME })],
          attachments: [],
          flags: MessageFlags.IsComponentsV2,
        });
      } catch {
        cleanup();
      }
    };

    const onConnected = async (info: { userId?: string; userName?: string }) => {
      cleanup();
      try {
        const container = buildNoticeContainer(
          'WhatsApp Linked Successfully',
          [
            `Connected account: \`${info.userId ?? 'unknown'}\`${info.userName ? ` (${info.userName})` : ''}`,
            'Your session is now active 24/7. Send a video or GIF in your authorized WhatsApp group or community to test Sound Stickers!',
          ].join('\n'),
          0x57f287
        );
        await interaction.editReply({
          components: [container],
          files: [],
          attachments: [],
          flags: MessageFlags.IsComponentsV2,
        });
      } catch {
        // Ephemeral token may have expired; ignore silently.
      }
    };

    const onClosed = async (reason: string) => {
      cleanup();
      try {
        await interaction.editReply({
          components: [
            buildNoticeContainer(
              'Linking Session Ended',
              `The WhatsApp linking session closed (${reason}). Click **Generate QR Code** or **Pairing Code** to try again.`,
              0xed4245
            ),
          ],
          files: [],
          attachments: [],
          flags: MessageFlags.IsComponentsV2,
        });
      } catch {
        // Ignore expired interaction edits.
      }
    };

    const cleanup = () => {
      clearTimeout(timeout);
      waManager.off('qr', onQr);
      waManager.off('connected', onConnected);
      waManager.off('closed', onClosed);
    };

    if (options.listenForQrRefresh) {
      waManager.on('qr', onQr);
    }
    waManager.on('connected', onConnected);
    waManager.on('closed', onClosed);
  }

  client.once('clientReady', async (readyClient) => {
    logger.info({ tag: readyClient.user.tag }, 'Discord bot ready');
    await enforceWhitelist();
    try {
      await registerGuildCommands(config, logger);
    } catch (err) {
      logger.error({ err }, 'Failed registering Discord slash commands');
    }
  });

  client.on('guildCreate', async (guild) => {
    if (!isGuildAllowed(guild.id, config.discordAllowedGuildIds)) {
      logger.warn({ guildId: guild.id, name: guild.name }, 'Unauthorized guild joined; leaving immediately');
      try {
        await guild.leave();
      } catch (err) {
        logger.error({ err, guildId: guild.id }, 'Failed leaving unauthorized guild');
      }
    }
  });

  client.on('interactionCreate', async (interaction) => {
    if (!interaction.inGuild() || !isGuildAllowed(interaction.guildId, config.discordAllowedGuildIds)) {
      if (interaction.guild) {
        void interaction.guild.leave().catch(() => {});
      }
      if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
        await interaction.reply({
          content: 'This bot is not authorized in this Discord server.',
          flags: MessageFlags.Ephemeral,
        });
      }
      return;
    }

    try {
      if (interaction.isChatInputCommand()) {
        if (interaction.commandName === 'setuppanel') {
          await handleSetupPanel(interaction);
        } else if (interaction.commandName === 'wagroup') {
          await handleWaGroupCommand(interaction);
        }
        return;
      }

      if (interaction.isButton()) {
        if (!canUseControlPanel(interaction.member, interaction.memberPermissions, config)) {
          await replyNotice(
            interaction,
            'Access Restricted',
            'You do not have the required role to use this panel.',
            0xed4245
          );
          return;
        }

        if (interaction.customId === PANEL_BUTTON_IDS.QR) {
          await interaction.deferReply({ flags: V2_EPHEMERAL_FLAGS });
          try {
            const qrString = await waManager.startQrSession();
            const pngBuffer = await generate4kQrBuffer(qrString, config.discordQrWidth);
            await interaction.editReply({
              components: [buildQrContainer(config, config.discordQrWidth)],
              files: [new AttachmentBuilder(pngBuffer, { name: QR_ATTACHMENT_NAME })],
              flags: MessageFlags.IsComponentsV2,
            });
            attachLiveLinkUpdater(interaction, { listenForQrRefresh: true });
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Unable to generate QR code.';
            await replyNotice(interaction, 'QR Generation Failed', msg, 0xed4245);
          }
          return;
        }

        if (interaction.customId === PANEL_BUTTON_IDS.PAIRING) {
          const snapshot = await waManager.getStatusSnapshot();
          if (snapshot.status === 'connected') {
            await replyNotice(
              interaction,
              'Already Connected',
              `WhatsApp is already linked as \`${snapshot.userId ?? 'unknown'}\`. Use **Disconnect** first to link another account.`,
              0xfee75c
            );
            return;
          }

          const modal = new ModalBuilder()
            .setCustomId(PAIRING_MODAL_ID)
            .setTitle('Link WhatsApp with Pairing Code')
            .addComponents(
              new ActionRowBuilder<TextInputBuilder>().addComponents(
                new TextInputBuilder()
                  .setCustomId(PAIRING_PHONE_INPUT_ID)
                  .setLabel('Phone number (country code, no + or spaces)')
                  .setPlaceholder('15551234567')
                  .setStyle(TextInputStyle.Short)
                  .setMinLength(7)
                  .setMaxLength(18)
                  .setRequired(true)
              )
            );
          await interaction.showModal(modal);
          return;
        }

        if (interaction.customId === PANEL_BUTTON_IDS.STATUS) {
          await interaction.deferReply({ flags: V2_EPHEMERAL_FLAGS });
          const snapshot = await waManager.getStatusSnapshot();
          const groups = await waManager.getParticipatingGroupsSnapshot();
          await interaction.editReply({
            components: [buildStatusContainer(config, snapshot, groups)],
            flags: MessageFlags.IsComponentsV2,
          });
          return;
        }

        if (interaction.customId === PANEL_BUTTON_IDS.DISCONNECT) {
          await interaction.deferReply({ flags: V2_EPHEMERAL_FLAGS });
          await waManager.disconnectAndClearAuth();
          await replyNotice(
            interaction,
            'Session Disconnected',
            'WhatsApp has been unlinked and stored credentials were removed from the server.',
            0xed4245
          );
          return;
        }
      }

      if (interaction.isModalSubmit() && interaction.customId === PAIRING_MODAL_ID) {
        if (!canUseControlPanel(interaction.member, interaction.memberPermissions, config)) {
          await replyNotice(
            interaction,
            'Access Restricted',
            'You do not have the required role to use this panel.',
            0xed4245
          );
          return;
        }

        await interaction.deferReply({ flags: V2_EPHEMERAL_FLAGS });
        const rawPhone = interaction.fields.getTextInputValue(PAIRING_PHONE_INPUT_ID);
        const digits = rawPhone.replace(/\D/g, '');
        try {
          const code = await waManager.requestPairingSession(digits);
          await interaction.editReply({
            components: [buildPairingCodeContainer(config, digits, code)],
            flags: MessageFlags.IsComponentsV2,
          });
          attachLiveLinkUpdater(interaction, { listenForQrRefresh: false });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Unable to generate pairing code.';
          await replyNotice(interaction, 'Pairing Failed', msg, 0xed4245);
        }
      }
    } catch (err) {
      logger.error({ err }, 'Unhandled Discord interaction error');
      if (interaction.isRepliable()) {
        try {
          await replyNotice(
            interaction,
            'Unexpected Error',
            'An error occurred while processing your request.',
            0xed4245
          );
        } catch {
          // Ignore follow-up reply failures.
        }
      }
    }
  });

  await client.login(config.discordToken);
  return client;
}
