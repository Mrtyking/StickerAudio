import { loadConfig } from './config.js';
import { startDiscordBot } from './discord/discordBot.js';
import { resolveFfmpegBinaries } from './media/ffmpegResolver.js';
import { WhatsAppManager } from './whatsapp/bot.js';

async function main(): Promise<void> {
  const config = loadConfig();
  await resolveFfmpegBinaries(config);
  const waManager = new WhatsAppManager(config);
  await waManager.init();

  let discordClient: Awaited<ReturnType<typeof startDiscordBot>> | undefined;

  if (config.discordToken) {
    discordClient = await startDiscordBot(config, waManager);
    if (await waManager.hasSavedSession()) {
      waManager.logger.info('Saved WhatsApp session found; connecting automatically...');
      await waManager.connectExistingOrCli();
    } else {
      waManager.logger.info(
        'No saved WhatsApp session yet. Use /setuppanel in Discord and click Generate QR Code or Pairing Code.'
      );
    }
  } else {
    await waManager.connectExistingOrCli();
  }

  const shutdown = async () => {
    waManager.logger.info('Shutting down StickerAudio Bot...');
    await waManager.shutdown();
    if (discordClient) {
      await discordClient.destroy();
    }
    process.exit(0);
  };

  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });
}

main().catch((err) => {
  console.error('Fatal error starting StickerAudio Bot:', err);
  process.exit(1);
});
