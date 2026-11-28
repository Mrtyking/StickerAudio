import { Client, GatewayIntentBits } from 'discord.js';
import { loadConfig } from '../src/config.js';

const cfg = loadConfig();
console.log('Token length:', cfg.discordToken.length, '| Whitelisted guilds:', [...cfg.discordAllowedGuildIds]);

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
client.on('error', (e) => console.error('CLIENT ERROR:', e));
client.once('clientReady', (rc) => {
  console.log('READY AS:', rc.user.tag);
  console.log('GUILDS:', [...rc.guilds.cache.values()].map((g) => `${g.id}:${g.name}`));
  void client.destroy().then(() => process.exit(0));
});
setTimeout(() => {
  console.error('TIMEOUT 15s');
  process.exit(1);
}, 15_000);
await client.login(cfg.discordToken);
