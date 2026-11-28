import fs from 'node:fs/promises';
import path from 'node:path';

export class GroupSettingsStore {
  private readonly filePath: string;
  private overrides: Record<string, boolean> = {};

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'group-settings.json');
  }

  async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const clean: Record<string, boolean> = {};
        for (const [key, val] of Object.entries(parsed)) {
          if (typeof val === 'boolean') {
            clean[key.toLowerCase()] = val;
          }
        }
        this.overrides = clean;
      }
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT') {
        throw err;
      }
    }
  }

  isAutoStickerEnabled(groupJid: string, defaultEnabled: boolean): boolean {
    const key = groupJid.toLowerCase();
    if (key in this.overrides) {
      return Boolean(this.overrides[key]);
    }
    return defaultEnabled;
  }

  async setAutoSticker(groupJid: string, enabled: boolean): Promise<void> {
    this.overrides[groupJid.toLowerCase()] = enabled;
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify(this.overrides, null, 2), 'utf8');
  }
}
