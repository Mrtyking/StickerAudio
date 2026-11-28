import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeGroupJid, normalizeUserIdentifier } from '../config.js';

interface PersistedSettingsFile {
  autoSticker?: Record<string, boolean>;
  allowedGroups?: string[];
  allowedCommunities?: string[];
  botAdmins?: string[];
}

export class GroupSettingsStore {
  private readonly filePath: string;
  private autoOverrides: Record<string, boolean> = {};
  private extraAllowedGroups = new Set<string>();
  private extraAllowedCommunities = new Set<string>();
  private extraBotAdmins = new Set<string>();

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'group-settings.json');
  }

  async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;

      const obj = parsed as PersistedSettingsFile & Record<string, unknown>;
      if (obj.autoSticker && typeof obj.autoSticker === 'object') {
        for (const [k, v] of Object.entries(obj.autoSticker)) {
          if (typeof v === 'boolean') this.autoOverrides[k.toLowerCase()] = v;
        }
      } else {
        for (const [k, v] of Object.entries(obj)) {
          if (typeof v === 'boolean') this.autoOverrides[k.toLowerCase()] = v;
        }
      }

      if (Array.isArray(obj.allowedGroups)) {
        for (const g of obj.allowedGroups) {
          if (typeof g === 'string' && g.trim()) {
            this.extraAllowedGroups.add(normalizeGroupJid(g));
          }
        }
      }
      if (Array.isArray(obj.allowedCommunities)) {
        for (const c of obj.allowedCommunities) {
          if (typeof c === 'string' && c.trim()) {
            this.extraAllowedCommunities.add(normalizeGroupJid(c));
          }
        }
      }
      if (Array.isArray(obj.botAdmins)) {
        for (const a of obj.botAdmins) {
          const norm = normalizeUserIdentifier(String(a ?? ''));
          if (norm) this.extraBotAdmins.add(norm);
        }
      }
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT') {
        throw err;
      }
    }
  }

  private async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const data: PersistedSettingsFile = {
      autoSticker: this.autoOverrides,
      allowedGroups: Array.from(this.extraAllowedGroups),
      allowedCommunities: Array.from(this.extraAllowedCommunities),
      botAdmins: Array.from(this.extraBotAdmins),
    };
    const tmpPath = `${this.filePath}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    await fs.rename(tmpPath, this.filePath);
  }

  isAutoStickerEnabled(groupJid: string, defaultEnabled: boolean): boolean {
    const key = groupJid.toLowerCase();
    if (key in this.autoOverrides) {
      return Boolean(this.autoOverrides[key]);
    }
    return defaultEnabled;
  }

  async setAutoSticker(groupJid: string, enabled: boolean): Promise<void> {
    this.autoOverrides[groupJid.toLowerCase()] = enabled;
    await this.persist();
  }

  getRuntimeAllowedGroups(): ReadonlySet<string> {
    return this.extraAllowedGroups;
  }

  getRuntimeAllowedCommunities(): ReadonlySet<string> {
    return this.extraAllowedCommunities;
  }

  getBotAdmins(): ReadonlySet<string> {
    return this.extraBotAdmins;
  }

  async addBotAdmin(userIdOrJid: string): Promise<string> {
    const norm = normalizeUserIdentifier(userIdOrJid);
    if (norm) {
      this.extraBotAdmins.add(norm);
      await this.persist();
    }
    return norm;
  }

  async removeBotAdmin(userIdOrJid: string): Promise<boolean> {
    const norm = normalizeUserIdentifier(userIdOrJid);
    const removed = this.extraBotAdmins.delete(norm);
    if (removed) await this.persist();
    return removed;
  }

  async addAllowedGroup(groupJid: string): Promise<string> {
    const norm = normalizeGroupJid(groupJid);
    this.extraAllowedGroups.add(norm);
    await this.persist();
    return norm;
  }

  async removeAllowedGroup(groupJid: string): Promise<boolean> {
    const norm = normalizeGroupJid(groupJid);
    const removed = this.extraAllowedGroups.delete(norm);
    if (removed) await this.persist();
    return removed;
  }

  async addAllowedCommunity(communityJid: string): Promise<string> {
    const norm = normalizeGroupJid(communityJid);
    this.extraAllowedCommunities.add(norm);
    await this.persist();
    return norm;
  }

  async removeAllowedCommunity(communityJid: string): Promise<boolean> {
    const norm = normalizeGroupJid(communityJid);
    const removed = this.extraAllowedCommunities.delete(norm);
    if (removed) await this.persist();
    return removed;
  }
}
