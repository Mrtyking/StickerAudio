import { loadConfig } from './config.js';
import { startStickerAudioBot } from './whatsapp/bot.js';

const config = loadConfig();

startStickerAudioBot(config).catch((err) => {
  console.error('Error fatal iniciando StickerAudio Bot:', err);
  process.exit(1);
});
