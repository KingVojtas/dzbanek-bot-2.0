import type { Client, Guild, GuildMember, Role } from 'discord.js';
import type { Logger } from '../core/logger';

const DAY_MS = 24 * 60 * 60 * 1000;
/** The ladder counts a year as 365 days from the join, not a calendar date. */
const YEAR_MS = 365 * DAY_MS;

/**
 * One kitchen role at a time, from the day someone joins.
 * The next hour's pass takes the previous role off and puts the next one on.
 * Fixed ids belong to dzbanek team. A null id is created there on boot.
 * Other servers are skipped.
 */
export const KITCHEN_LADDER = [
  { id: '1573797666889142272', name: 'Nováček', afterMs: 0 },
  { id: '1573797739899260948', name: 'Host', afterMs: DAY_MS },
  { id: '1573797809604395108', name: 'Štamgast', afterMs: 7 * DAY_MS },
  { id: '1573797865162145973', name: 'Kuchtík', afterMs: 30 * DAY_MS },
  { id: '1573797906811719900', name: 'Kuchař', afterMs: 90 * DAY_MS },
  { id: null, name: 'Šéfkuchař', afterMs: 180 * DAY_MS, color: 0xd4ac0d },
  { id: null, name: 'Mistr kuchyně', afterMs: YEAR_MS, color: 0x6e2c00 },
  { id: '1573797957948412074', name: 'Strážce trouby', afterMs: 2 * YEAR_MS },
  { id: null, name: 'Duše kuchyně', afterMs: 4 * YEAR_MS, color: 0xf5c16c },
] as const;

/** Hourly, so a member moves the same day they cross a threshold. */
export const KITCHEN_ROLES_CRON = '0 * * * *';

const REASON = 'Kitchen tenure';

export type KitchenRole = (typeof KITCHEN_LADDER)[number];

export interface ResolvedKitchenRole {
  id: string;
  name: string;
  afterMs: number;
}

const opening = new Map<string, Promise<ResolvedKitchenRole[] | null>>();

/** The role someone should wear after `stayMs` on the server. A future join date stays Nováček. */
export function kitchenRoleForStay(stayMs: number): KitchenRole {
  const stay = Number.isFinite(stayMs) && stayMs > 0 ? stayMs : 0;
  let current: KitchenRole = KITCHEN_LADDER[0];
  for (const step of KITCHEN_LADDER) {
    if (stay >= step.afterMs) current = step;
  }
  return current;
}

/**
 * Put the earned role on and take the other kitchen roles off.
 * No-op for bots, for servers without this ladder, and when the roles already match.
 */
export async function assignKitchenRole(member: GuildMember, log: Logger): Promise<void> {
  if (member.user.bot || member.joinedTimestamp == null) return;
  const ladder = await ensureKitchenLadder(member.guild, log);
  if (!ladder) return;
  await applyKitchenRole(member, ladder, Date.now() - member.joinedTimestamp, log);
}

/** Catch everyone up, including people who joined while the bot was off. */
export async function syncKitchenRoles(client: Client, log: Logger): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    try {
      const ladder = await ensureKitchenLadder(guild, log);
      if (!ladder) continue;
      await guild.members.fetch();
      for (const member of guild.members.cache.values()) {
        try {
          if (member.user.bot || member.joinedTimestamp == null) continue;
          await applyKitchenRole(member, ladder, Date.now() - member.joinedTimestamp, log);
        } catch (error) {
          log.warn(
            `Kitchen roles: could not update ${member.displayName} in ${guild.name}:`,
            error,
          );
        }
      }
    } catch (error) {
      log.error(`Kitchen roles failed in ${guild.name}:`, error);
    }
  }
}

/** Create the newer kitchen ranks, then keep the whole ladder in join order. */
export function ensureKitchenLadder(
  guild: Guild,
  log: Logger,
): Promise<ResolvedKitchenRole[] | null> {
  const current = opening.get(guild.id);
  if (current) return current;
  const run = openKitchenLadder(guild, log).finally(() => opening.delete(guild.id));
  opening.set(guild.id, run);
  return run;
}

async function openKitchenLadder(guild: Guild, log: Logger): Promise<ResolvedKitchenRole[] | null> {
  const anchorId = KITCHEN_LADDER[0].id;
  if (!anchorId || !guild.roles.cache.has(anchorId)) await guild.roles.fetch();
  if (!anchorId || !guild.roles.cache.has(anchorId)) return null;

  const resolved: ResolvedKitchenRole[] = [];
  const roles: Role[] = [];
  for (const step of KITCHEN_LADDER) {
    const role = await resolveStep(guild, step, log);
    if (!role) {
      log.warn(`Kitchen roles: missing ${step.name} in ${guild.name}.`);
      return null;
    }
    resolved.push({ id: role.id, name: step.name, afterMs: step.afterMs });
    roles.push(role);
  }

  const above = roles.filter((role) => !role.editable).map((role) => role.name);
  if (above.length > 0) {
    log.warn(`Kitchen roles: the bot is below ${above.join(', ')} in ${guild.name}.`);
    return null;
  }

  await stackLadder(guild, roles, log);
  return resolved;
}

async function resolveStep(guild: Guild, step: KitchenRole, log: Logger): Promise<Role | null> {
  if (step.id) return guild.roles.cache.get(step.id) ?? null;
  const named = guild.roles.cache.find((role) => role.name === step.name && !role.managed);
  if (named) {
    if (!named.hoist) await named.edit({ hoist: true, reason: REASON });
    return named;
  }
  const created = await guild.roles.create({
    name: step.name,
    colors: { primaryColor: step.color },
    hoist: true,
    mentionable: false,
    permissions: 0n,
    reason: REASON,
  });
  log.info(`Kitchen roles: created ${created.name} in ${guild.name}.`);
  return created;
}

/** Nováček stays put. Each next rank sits one step above the previous. */
async function stackLadder(guild: Guild, roles: Role[], log: Logger): Promise<void> {
  const base = roles[0]?.position;
  if (base === undefined) return;
  if (roles.every((role, index) => role.position === base + index)) return;
  try {
    await guild.roles.setPositions(roles.map((role, index) => ({ role, position: base + index })));
    log.info(`Kitchen roles: stacked the ladder in ${guild.name}.`);
  } catch (error) {
    log.warn(`Kitchen roles: could not stack the ladder in ${guild.name}:`, error);
  }
}

async function applyKitchenRole(
  member: GuildMember,
  ladder: readonly ResolvedKitchenRole[],
  stayMs: number,
  log: Logger,
): Promise<void> {
  const earned = kitchenRoleForStay(stayMs);
  const target = ladder.find((step) => step.name === earned.name);
  if (!target) return;

  const ids = new Set(ladder.map((step) => step.id));
  const hasTarget = member.roles.cache.has(target.id);
  const stale = member.roles.cache.filter((role) => ids.has(role.id) && role.id !== target.id);
  if (hasTarget && stale.size === 0) return;
  // The server owner is never `manageable`, but a lower kitchen role can still be set.
  if (!member.manageable && member.id !== member.guild.ownerId) return;

  if (!hasTarget) await member.roles.add(target.id, REASON);
  if (stale.size > 0) await member.roles.remove([...stale.keys()], REASON);
  log.info(`Kitchen roles: ${member.displayName} is now ${target.name} in ${member.guild.name}.`);
  try {
    const { noteEvent } = await import('../db/ledger');
    await noteEvent({
      guildId: member.guild.id,
      userId: member.id,
      kind: 'role',
      name: target.name,
    });
  } catch (error) {
    log.debug('Ledger:', error);
  }
}
