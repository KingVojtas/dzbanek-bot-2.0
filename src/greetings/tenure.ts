import type { Client, Guild, GuildMember } from 'discord.js';
import type { Logger } from '../core/logger';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One kitchen role at a time, from the day someone joins.
 * The next hour's pass takes the previous role off and puts the next one on.
 * Role ids belong to the server that created them; other servers are skipped.
 */
export const KITCHEN_LADDER = [
  { id: '1573797666889142272', name: 'Nováček', afterMs: 0 },
  { id: '1573797739899260948', name: 'Host', afterMs: DAY_MS },
  { id: '1573797809604395108', name: 'Štamgast', afterMs: 7 * DAY_MS },
  { id: '1573797865162145973', name: 'Kuchtík', afterMs: 30 * DAY_MS },
  { id: '1573797906811719900', name: 'Kuchař', afterMs: 90 * DAY_MS },
] as const;

/** Hourly, so a member moves the same day they cross a threshold. */
export const KITCHEN_ROLES_CRON = '0 * * * *';

const LADDER_IDS = new Set<string>(KITCHEN_LADDER.map((step) => step.id));
const REASON = 'Kitchen tenure';

export type KitchenRole = (typeof KITCHEN_LADDER)[number];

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
  if (member.user.bot) return;
  const joined = member.joinedTimestamp;
  if (joined == null) return;

  const guild = member.guild;
  if (!(await guildHasLadder(guild))) return;

  const blocked = ladderBlock(guild);
  if (blocked) {
    log.warn(`Kitchen roles: ${blocked} in ${guild.name}.`);
    return;
  }

  const target = kitchenRoleForStay(Date.now() - joined);
  const hasTarget = member.roles.cache.has(target.id);
  const stale = member.roles.cache.filter(
    (role) => LADDER_IDS.has(role.id) && role.id !== target.id,
  );
  if (hasTarget && stale.size === 0) return;
  if (!member.manageable) return;

  if (!hasTarget) await member.roles.add(target.id, REASON);
  if (stale.size > 0) await member.roles.remove([...stale.keys()], REASON);
  log.info(`Kitchen roles: ${member.displayName} is now ${target.name} in ${guild.name}.`);
}

/** Catch everyone up, including people who joined while the bot was off. */
export async function syncKitchenRoles(client: Client, log: Logger): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    try {
      if (!(await guildHasLadder(guild))) continue;
      const blocked = ladderBlock(guild);
      if (blocked) {
        log.warn(`Kitchen roles: ${blocked} in ${guild.name}.`);
        continue;
      }
      await guild.members.fetch();
      for (const member of guild.members.cache.values()) {
        try {
          await assignKitchenRole(member, log);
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

async function guildHasLadder(guild: Guild): Promise<boolean> {
  if (!guild.roles.cache.has(KITCHEN_LADDER[0].id)) await guild.roles.fetch();
  return KITCHEN_LADDER.some((step) => guild.roles.cache.has(step.id));
}

/** A missing role, or one sitting above the bot, blocks the whole ladder. */
function ladderBlock(guild: Guild): string | null {
  const missing: string[] = [];
  const above: string[] = [];
  for (const step of KITCHEN_LADDER) {
    const role = guild.roles.cache.get(step.id);
    if (!role) missing.push(step.name);
    else if (!role.editable) above.push(step.name);
  }
  if (missing.length > 0) return `missing ${missing.join(', ')}`;
  if (above.length > 0) return `the bot is below ${above.join(', ')}`;
  return null;
}
