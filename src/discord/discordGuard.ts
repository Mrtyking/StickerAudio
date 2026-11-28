import {
  PermissionFlagsBits,
  type APIInteractionGuildMember,
  type GuildMember,
  type PermissionsBitField,
} from 'discord.js';
import type { AppConfig } from '../config.js';

export function isGuildAllowed(
  guildId: string | null | undefined,
  allowedGuildIds: ReadonlySet<string>
): boolean {
  if (!guildId || allowedGuildIds.size === 0) return false;
  return allowedGuildIds.has(guildId);
}

export function memberHasRole(
  member: GuildMember | APIInteractionGuildMember | null | undefined,
  roleId: string
): boolean {
  if (!member || !roleId) return false;
  const roles = member.roles;
  if (Array.isArray(roles)) {
    return roles.includes(roleId);
  }
  return roles.cache.has(roleId);
}

export function isAdminPermissions(
  permissions: Readonly<PermissionsBitField> | string | null | undefined
): boolean {
  if (!permissions) return false;
  if (typeof permissions === 'string') {
    const bits = BigInt(permissions);
    return (bits & PermissionFlagsBits.Administrator) === PermissionFlagsBits.Administrator;
  }
  return permissions.has(PermissionFlagsBits.Administrator);
}

export function canUseControlPanel(
  member: GuildMember | APIInteractionGuildMember | null | undefined,
  memberPermissions: Readonly<PermissionsBitField> | string | null | undefined,
  config: AppConfig
): boolean {
  if (isAdminPermissions(memberPermissions)) return true;
  if (!config.discordAllowedRoleId) return false;
  return memberHasRole(member, config.discordAllowedRoleId);
}
