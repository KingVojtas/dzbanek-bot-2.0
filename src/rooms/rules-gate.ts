import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ComponentType,
  EmbedBuilder,
  GuildMember,
  MessageFlags,
  OverwriteType,
  PermissionFlagsBits,
  Routes,
  type ButtonInteraction,
  type CategoryChannel,
  type Embed,
  type Client,
  type Guild,
  type GuildBasedChannel,
  type Message,
  type NewsChannel,
  type Role,
  type TextChannel,
  type VoiceChannel,
} from 'discord.js';
import { buildReplyEmbed } from '../core/embeds';
import type { Logger } from '../core/logger';
import { KITCHEN_LADDER } from '../greetings/tenure';
import type { Services } from '../core/types';
import { GAME_ROOMS, lobbyChannelName } from './game-lobby';

/** The rules room on dzbanek team. Other servers are skipped. */
const RULES_CHANNEL_ID = '1518078893880508436';
const MEMBER_ROLE_NAME = 'Member';
export const RULES_BUTTON_ID = 'rules:agree';
const REASON = 'Rules gate';
const RULES_COLOR = 0xc4783a;
const TOPIC = 'Read the rules, then press the button.';

const GAME_CHANNEL_IDS = new Set<string>(
  GAME_ROOMS.flatMap((game) => (game.channelId ? [game.channelId] : [])),
);

const TALK = {
  ViewChannel: true,
  SendMessages: true,
  ReadMessageHistory: true,
  AttachFiles: true,
  EmbedLinks: true,
  AddReactions: true,
  UseExternalEmojis: true,
} as const;

const READ_ONLY = {
  ViewChannel: true,
  ReadMessageHistory: true,
  SendMessages: false,
  AddReactions: false,
  CreatePublicThreads: false,
  CreatePrivateThreads: false,
  SendMessagesInThreads: false,
} as const;

const LISTEN = {
  ViewChannel: true,
  ReadMessageHistory: true,
} as const;

const VOICE = {
  ViewChannel: true,
  Connect: true,
  Speak: true,
  Stream: true,
  UseVAD: true,
} as const;

type GateChannel = TextChannel | NewsChannel | VoiceChannel | CategoryChannel;
type Grant = Record<string, boolean>;

export type RoomAccess = 'rules' | 'unchanged' | 'members';

/**
 * Public rooms close until someone agrees. Rooms already hidden, and the game
 * rooms, stay as they are. The rules room stays visible and read-only.
 */
export function accessForRoom(opts: {
  channelId: string;
  rulesChannelId: string;
  gameChannelIds: readonly string[];
  everyoneDeniedView: boolean;
  /** Set once this gate has already opened the room for Member. */
  memberHasOverwrite: boolean;
}): RoomAccess {
  if (opts.channelId === opts.rulesChannelId) return 'rules';
  if (opts.gameChannelIds.includes(opts.channelId)) return 'unchanged';
  if (opts.everyoneDeniedView && !opts.memberHasOverwrite) return 'unchanged';
  return 'members';
}

/** People already on the server when the gate appeared keep the open kitchen. */
export function wasHereBeforeGate(joinedAt: number | null, gateCreatedAt: number): boolean {
  return joinedAt != null && joinedAt <= gateCreatedAt;
}

/**
 * A short list means the fetch missed people. Two is slack for someone
 * joining or leaving while the pages come in. An empty list never covers.
 */
export function memberListCovers(listed: number, memberCount: number): boolean {
  if (listed <= 0) return false;
  if (memberCount <= 0) return true;
  return listed + 2 >= memberCount;
}

const opening = new Map<string, Promise<void>>();

export async function syncRulesGate(client: Client, log: Logger): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    try {
      await syncGuildGate(guild, log);
    } catch (error) {
      log.error(`Rules gate failed in ${guild.name}:`, error);
    }
  }
}

export async function handleRulesButton(
  interaction: ButtonInteraction,
  services: Services,
): Promise<void> {
  if (interaction.customId !== RULES_BUTTON_ID) {
    await interaction.deferUpdate();
    return;
  }
  const guild = interaction.guild;
  if (!guild) {
    await reply(interaction, 'warn', 'This can only be used in a server.');
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const member = await guildMember(interaction);
  if (!member) {
    await reply(interaction, 'warn', 'This can only be used in a server.');
    return;
  }

  let role = memberRole(guild);
  if (!role) {
    await guild.roles.fetch();
    role = memberRole(guild);
  }
  if (!role || !role.editable) {
    await reply(interaction, 'warn', 'My role has to sit above the Member role.');
    return;
  }
  if (member.roles.cache.has(role.id)) {
    await reply(interaction, 'success', 'You’re already in.');
    return;
  }

  try {
    await member.roles.add(role.id, REASON);
  } catch (error) {
    services.logger.warn(
      `Rules gate: could not let ${member.displayName} in at ${guild.name}:`,
      error,
    );
    await reply(
      interaction,
      'warn',
      'Discord wouldn’t let me change your roles. My role has to sit above yours.',
    );
    return;
  }
  await reply(interaction, 'success', 'You’re in. The rest of the kitchen is open.');
  services.logger.info(`Rules gate: ${member.displayName} agreed in ${guild.name}.`);
}

function syncGuildGate(guild: Guild, log: Logger): Promise<void> {
  const current = opening.get(guild.id);
  if (current) return current;
  const run = openGuildGate(guild, log).finally(() => opening.delete(guild.id));
  opening.set(guild.id, run);
  return run;
}

async function openGuildGate(guild: Guild, log: Logger): Promise<void> {
  const anchor = KITCHEN_LADDER[0].id;
  if (!anchor || !guild.roles.cache.has(anchor)) await guild.roles.fetch();
  if (!anchor || !guild.roles.cache.has(anchor)) return;

  if (!guild.channels.cache.has(RULES_CHANNEL_ID)) await guild.channels.fetch();
  const rules = await ensureRulesChannel(guild, log);
  if (!rules) return;

  const role = await ensureMemberRole(guild, log);
  if (!role.editable) {
    log.warn(`Rules gate: the bot is below ${role.name} in ${guild.name}.`);
    return;
  }

  await grantExistingMembers(guild, role, log);
  await lockRooms(guild, rules, role, log);
  await publishRules(rules, log);
}

async function ensureRulesChannel(guild: Guild, log: Logger): Promise<TextChannel | null> {
  const known = guild.channels.cache.get(RULES_CHANNEL_ID);
  const found =
    known ??
    guild.channels.cache.find(
      (channel) =>
        channel.type === ChannelType.GuildText &&
        !channel.parentId &&
        channel.name.endsWith('rules'),
    );
  if (found?.type === ChannelType.GuildText) {
    if (found.parentId) await found.setParent(null, { reason: REASON });
    if (found.position !== 0) {
      await found.setPosition(0, { reason: REASON }).catch((error: unknown) => {
        log.warn(`Rules gate: could not move ${found.name} to the top:`, error);
      });
    }
    if (found.topic !== TOPIC) await found.setTopic(TOPIC, REASON);
    return found;
  }

  const created = await guild.channels.create({
    name: '📜・rules',
    type: ChannelType.GuildText,
    position: 0,
    topic: TOPIC,
    reason: REASON,
  });
  log.info(`Rules gate: opened ${created.name} in ${guild.name}.`);
  return created;
}

async function ensureMemberRole(guild: Guild, log: Logger): Promise<Role> {
  const existing = memberRole(guild);
  if (existing) return existing;
  const created = await guild.roles.create({
    name: MEMBER_ROLE_NAME,
    colors: { primaryColor: 0x99aab5 },
    hoist: false,
    mentionable: false,
    permissions: 0n,
    reason: REASON,
  });
  log.info(`Rules gate: created ${created.name} in ${guild.name}.`);
  return created;
}

async function grantExistingMembers(guild: Guild, role: Role, log: Logger): Promise<void> {
  const members = await listMembers(guild);
  if (!memberListCovers(members.length, guild.memberCount)) {
    throw new Error(
      `member list is short (${members.length}/${guild.memberCount}); leaving the doors open`,
    );
  }
  let granted = 0;
  for (const member of members) {
    if (member.user.bot) continue;
    if (!wasHereBeforeGate(member.joinedTimestamp, role.createdTimestamp)) continue;
    if (member.roles.cache.has(role.id)) continue;
    try {
      await member.roles.add(role.id, REASON);
      granted += 1;
    } catch (error) {
      log.warn(`Rules gate: could not open the kitchen for ${member.displayName}:`, error);
    }
  }
  if (granted > 0) log.info(`Rules gate: opened the kitchen for ${granted} people already here.`);
}

/** Pages from the HTTP member list. The gateway list is easy to rate-limit on boot. */
async function listMembers(guild: Guild): Promise<GuildMember[]> {
  const members: GuildMember[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await guild.members.list({ limit: 1000, after });
    for (const member of page.values()) members.push(member);
    if (page.size < 1000) return members;
    const last = page.last();
    if (!last || last.id === after) return members;
    after = last.id;
  }
}

async function lockRooms(guild: Guild, rules: TextChannel, role: Role, log: Logger): Promise<void> {
  // Decide from the HTTP list. The cache can still be missing a deny at ready,
  // and a missing deny looks like a public room.
  const raw = (await guild.client.rest.get(Routes.guildChannels(guild.id))) as ApiChannel[];
  const rawById = new Map(raw.map((channel) => [channel.id, channel]));
  const everyoneId = guild.roles.everyone.id;
  let changed = 0;
  for (const channel of guild.channels.cache.values()) {
    if (channel.isThread()) continue;
    if (!isGateChannel(channel)) continue;
    const live = rawById.get(channel.id);
    if (!live) continue;
    const rows = live.permission_overwrites ?? [];
    const access = accessForRoom({
      channelId: channel.id,
      rulesChannelId: rules.id,
      gameChannelIds: [...GAME_CHANNEL_IDS],
      everyoneDeniedView: rawDeniesView(rows, everyoneId),
      memberHasOverwrite: rows.some((row) => row.id === role.id),
    });
    try {
      if (access === 'rules') {
        if (await applyGrant(channel, everyoneId, READ_ONLY)) changed += 1;
        if (await applyGrant(channel, role.id, READ_ONLY)) changed += 1;
        continue;
      }
      if (access === 'unchanged') continue;
      // Grant first. A crash before the @everyone deny can be finished next pass.
      const grant = memberGrant(channel, rows, everyoneId);
      if (grant && (await applyGrant(channel, role.id, grant))) changed += 1;
      if (await applyGrant(channel, everyoneId, { ViewChannel: false })) changed += 1;
    } catch (error) {
      log.warn(`Rules gate: could not lock #${channel.name} in ${guild.name}:`, error);
    }
  }
  changed += await lockUncachedRooms(guild, rules.id, role, raw, log);
  if (changed > 0) log.info(`Rules gate: locked the public rooms in ${guild.name}.`);
}

type ApiOverwrite = { id: string; type: number; allow: string; deny: string };
type ApiChannel = {
  id: string;
  type: number;
  name?: string;
  permission_overwrites?: ApiOverwrite[];
};

const THREAD_TYPES = new Set<number>([
  ChannelType.AnnouncementThread,
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
]);

/**
 * discord.js drops channel types it does not know, so those rooms never reach
 * the cache loop. Discord's own server-hub is one of them.
 */
async function lockUncachedRooms(
  guild: Guild,
  rulesChannelId: string,
  role: Role,
  raw: readonly ApiChannel[],
  log: Logger,
): Promise<number> {
  let changed = 0;
  for (const channel of raw) {
    if (guild.channels.cache.has(channel.id) || THREAD_TYPES.has(channel.type)) continue;
    const rows = channel.permission_overwrites ?? [];
    const access = accessForRoom({
      channelId: channel.id,
      rulesChannelId,
      gameChannelIds: [...GAME_CHANNEL_IDS],
      everyoneDeniedView: rows.some(
        (row) => row.id === guild.id && (BigInt(row.deny) & PermissionFlagsBits.ViewChannel) !== 0n,
      ),
      memberHasOverwrite: rows.some((row) => row.id === role.id),
    });
    if (access !== 'members') continue;
    const next = mergeOverwrite(
      mergeOverwrite(rows, guild.id, OverwriteType.Role, { ViewChannel: false }),
      role.id,
      OverwriteType.Role,
      LISTEN,
    );
    if (overwritesMatch(rows, next)) continue;
    try {
      await guild.client.rest.patch(Routes.channel(channel.id), {
        body: { permission_overwrites: next },
        reason: REASON,
      });
      changed += 1;
    } catch (error) {
      log.warn(
        `Rules gate: could not lock #${channel.name ?? channel.id} in ${guild.name}:`,
        error,
      );
    }
  }
  return changed;
}

/** Keep every other overwrite, and set only the bits in `grant`. */
export function mergeOverwrite(
  rows: readonly ApiOverwrite[],
  id: string,
  type: number,
  grant: Grant,
): ApiOverwrite[] {
  const existing = rows.find((row) => row.id === id);
  let allow = BigInt(existing?.allow ?? 0);
  let deny = BigInt(existing?.deny ?? 0);
  for (const [key, allowed] of Object.entries(grant)) {
    const bit = PermissionFlagsBits[key as keyof typeof PermissionFlagsBits];
    if (typeof bit !== 'bigint') continue;
    if (allowed) {
      allow |= bit;
      deny &= ~bit;
    } else {
      deny |= bit;
      allow &= ~bit;
    }
  }
  const next = {
    id,
    type: existing?.type ?? type,
    allow: allow.toString(),
    deny: deny.toString(),
  };
  return [...rows.filter((row) => row.id !== id), next];
}

function overwritesMatch(current: readonly ApiOverwrite[], next: readonly ApiOverwrite[]): boolean {
  if (current.length !== next.length) return false;
  return next.every((row) => {
    const prev = current.find((item) => item.id === row.id);
    return (
      prev != null &&
      BigInt(prev.allow) === BigInt(row.allow) &&
      BigInt(prev.deny) === BigInt(row.deny)
    );
  });
}

function memberGrant(
  channel: GateChannel,
  rows: readonly ApiOverwrite[],
  everyoneId: string,
): Grant | null {
  if (channel.type === ChannelType.GuildCategory) return null;
  if (channel.type === ChannelType.GuildVoice) return VOICE;
  if (channel.type === ChannelType.GuildAnnouncement) return LISTEN;
  if (rawDenies(rows, everyoneId, PermissionFlagsBits.SendMessages)) return READ_ONLY;
  return TALK;
}

async function publishRules(channel: TextChannel, log: Logger): Promise<void> {
  const payload = rulesPayload(channel.guild);
  const recent = await channel.messages.fetch({ limit: 30 });
  const mine = recent.find(
    (message) => message.author.id === channel.client.user?.id && isRulesMessage(message),
  );
  if (!mine) {
    const sent = await channel.send(payload);
    await sent.pin(REASON).catch((error: unknown) => {
      log.warn(`Rules gate: could not pin the rules in ${channel.guild.name}:`, error);
    });
    log.info(`Rules gate: posted the rules in ${channel.guild.name}.`);
    return;
  }
  const embed = mine.embeds[0];
  const next = payload.embeds[0];
  if (embed && sameRulesCard(embed, next)) return;
  await mine.edit(payload);
  log.info(`Rules gate: updated the rules in ${channel.guild.name}.`);
}

/** Fields always sit under the description, so the rules and the how-to stay one block. */
const HOUSE_RULES: readonly (readonly [string, string])[] = [
  ['🤝 **1. Be decent**', 'Argue the point, not the person. No slurs, harassment, or piling on.'],
  [
    '🚫 **2. No spam or self-promo**',
    'No ads, scam links, unsolicited invites, or pinging the whole room.',
  ],
  [
    '⚖️ **3. Keep it clean & legal**',
    'Follow Discord ToS. No NSFW, gore, or anything that would get the kitchen shut down.',
  ],
  [
    '📌 **4. Use the right channels**',
    'Keep topics in their proper rooms so the place stays readable.',
  ],
  ['🎙️ **5. Respect voice chat**', 'No mic spam, ear-rape, soundboard abuse, or channel hopping.'],
  [
    '🔒 **6. No drama or doxxing**',
    "Keep personal beef out of public chat and never share anyone's private info.",
  ],
  ['🧠 **7. Use common sense**', "Don't hunt for loopholes. If it feels shady, don't do it."],
  [
    '🛡️ **8. Staff have the last word**',
    'Respect moderation decisions. If something feels off, bring it up calmly in DMs.',
  ],
];

function rulesDescription(games: string): string {
  const rules = HOUSE_RULES.map(([heading, text]) => `${heading}\n${text}`).join('\n\n');
  return [
    'The rest of the kitchen stays shut until you agree.',
    '',
    rules,
    '',
    '────────────',
    '',
    '🔑 **How it works**',
    '• **Getting in:** Press **I agree** once. The doors open, and they stay open.',
    '• **Game rooms:** Open ' +
      games +
      ' and press the game you play to unlock its channel. ' +
      'Press the same button again to close the door.',
  ].join('\n');
}

function rulesPayload(guild: Guild): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  const games = gamesChannelMention(guild);
  return {
    embeds: [
      new EmbedBuilder()
        .setColor(RULES_COLOR)
        .setTitle('🏠 House rules')
        .setDescription(rulesDescription(games))
        .setFooter({ text: "🍪 One press, and you're in." }),
    ],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(RULES_BUTTON_ID)
          .setLabel('I agree')
          .setEmoji('🍪')
          .setStyle(ButtonStyle.Success),
      ),
    ],
  };
}

function gamesChannelMention(guild: Guild): string {
  const name = lobbyChannelName();
  const channel = guild.channels.cache.find(
    (item) => item.type === ChannelType.GuildText && item.name === name,
  );
  return channel ? `<#${channel.id}>` : '#games';
}

function sameRulesCard(current: Embed, next: EmbedBuilder): boolean {
  const fields = next.data.fields ?? [];
  return (
    current.title === next.data.title &&
    current.description === next.data.description &&
    current.footer?.text === next.data.footer?.text &&
    current.fields.length === fields.length &&
    current.fields.every(
      (field, index) => field.name === fields[index]?.name && field.value === fields[index]?.value,
    )
  );
}

function isRulesMessage(message: Message): boolean {
  for (const row of message.components) {
    if (row.type !== ComponentType.ActionRow) continue;
    for (const component of row.components) {
      if (component.type === ComponentType.Button && component.customId === RULES_BUTTON_ID) {
        return true;
      }
    }
  }
  return false;
}

function memberRole(guild: Guild): Role | undefined {
  return guild.roles.cache.find((role) => role.name === MEMBER_ROLE_NAME && !role.managed);
}

function isGateChannel(channel: GuildBasedChannel): channel is GateChannel {
  return (
    channel.type === ChannelType.GuildText ||
    channel.type === ChannelType.GuildAnnouncement ||
    channel.type === ChannelType.GuildVoice ||
    channel.type === ChannelType.GuildCategory
  );
}

function rawDenies(rows: readonly ApiOverwrite[], id: string, bit: bigint): boolean {
  const row = rows.find((item) => item.id === id);
  if (!row) return false;
  return (BigInt(row.deny) & bit) !== 0n;
}

function rawDeniesView(rows: readonly ApiOverwrite[], id: string): boolean {
  return rawDenies(rows, id, PermissionFlagsBits.ViewChannel);
}

async function applyGrant(channel: GateChannel, id: string, grant: Grant): Promise<boolean> {
  if (grantMatches(channel, id, grant)) return false;
  await channel.permissionOverwrites.edit(id, grant, { reason: REASON });
  return true;
}

function grantMatches(channel: GateChannel, id: string, grant: Grant): boolean {
  const row = channel.permissionOverwrites.cache.get(id);
  if (!row) return false;
  return Object.entries(grant).every(([key, allowed]) => {
    const bit = PermissionFlagsBits[key as keyof typeof PermissionFlagsBits];
    if (typeof bit !== 'bigint') return false;
    return allowed ? row.allow.has(bit) && !row.deny.has(bit) : row.deny.has(bit);
  });
}

async function guildMember(interaction: ButtonInteraction): Promise<GuildMember | null> {
  if (interaction.member instanceof GuildMember) return interaction.member;
  if (!interaction.guild) return null;
  return interaction.guild.members.fetch(interaction.user.id).catch(() => null);
}

async function reply(
  interaction: ButtonInteraction,
  tone: 'success' | 'warn',
  description: string,
): Promise<void> {
  const embeds = [buildReplyEmbed(tone, description)];
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply({ embeds });
    return;
  }
  await interaction.reply({ embeds, flags: MessageFlags.Ephemeral });
}
