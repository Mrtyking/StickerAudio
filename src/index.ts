import { loadConfig } from './config.js';
import { startDiscordBot } from './discord/discordBot.js';
import { createAppLogger, formatErrorSummary } from './logger.js';
import { resolveFfmpegBinaries } from './media/ffmpegResolver.js';
import { WhatsAppManager } from './whatsapp/bot.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const rootLogger = createAppLogger(config.logLevel);
  const sysLog = rootLogger.child({ scope: 'SYSTEM' });

  await resolveFfmpegBinaries(config);
  const waManager = new WhatsAppManager(config, rootLogger);
  await waManager.init();

  let discordClient: Awaited<ReturnType<typeof startDiscordBot>> | undefined;

  if (config.discordToken) {
    discordClient = await startDiscordBot(config, waManager);
    if (await waManager.hasSavedSession()) {
      await waManager.connectExistingOrCli();
    } else {
      rootLogger
        .child({ scope: 'WHATSAPP' })
        .info('Standby — link device via Discord /setuppanel');
    }
  } else {
    await waManager.connectExistingOrCli();
  }

  const shutdown = async () => {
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

  process.on('unhandledRejection', (reason) => {
    sysLog.error({ err: reason }, 'Unhandled promise rejection');
  });
}

main().catch((err) => {
  process.stderr.write(`[FATAL] [SYSTEM  ] Startup failed — ${formatErrorSummary(err)}\n`);
  process.exit(1);
});
