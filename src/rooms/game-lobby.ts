import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ComponentType,
  EmbedBuilder,
  GuildMember,
  MessageFlags,
  PermissionFlagsBits,
  type ButtonInteraction,
  type Client,
  type Guild,
  type Message,
  type Role,
  type TextChannel,
} from 'discord.js';
import { buildReplyEmbed } from '../core/embeds';
import type { Logger } from '../core/logger';
import type { Services } from '../core/types';
import { decorateChannelName } from './channel-name';

/** Button custom ids start with this. The rest is the game key. */
export const GAME_BUTTON_PREFIX = 'game:';

const LOBBY_COLOR = 0xc4783a;
const REASON = 'Game lobby';

/**
 * Rooms that already exist under podchaty on dzbanek team.
 * Other servers do not have these ids, so the lobby is skipped there.
 */
export const GAME_ROOMS = [
  {
    key: 'dayz',
    label: 'DayZ',
    emoji: '🧟',
    channelId: '1524382954225143878',
    color: 0x6b8f71,
  },
  {
    key: 'minecraft',
    label: 'Minecraft',
    emoji: '⛏️',
    channelId: '1511382459508588695',
    color: 0x5d8a3a,
  },
  {
    key: 'arc',
    label: 'Arc Raiders',
    emoji: '🎯',
    channelId: '1561854496672583702',
    color: 0xe07a3d,
  },
  {
    key: 'wow',
    label: 'World of Warcraft',
    emoji: '🐉',
    channelId: '1573683590628376660',
    color: 0xf4c430,
  },
  {
    key: 'robrun',
    label: 'Rob Run',
    emoji: '🏃',
    channelId: null,
    color: 0x2e86de,
  },
] as const;

export type GameRoom = (typeof GAME_ROOMS)[number];

const ROOM_GRANT = {
  ViewChannel: true,
  SendMessages: true,
  ReadMessageHistory: true,
  AttachFiles: true,
  EmbedLinks: true,
  AddReactions: true,
  UseExternalEmojis: true,
} as const;

const LOBBY_DENY = [
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.AddReactions,
  PermissionFlagsBits.CreatePublicThreads,
  PermissionFlagsBits.CreatePrivateThreads,
  PermissionFlagsBits.SendMessagesInThreads,
] as const;

const opening = new Map<string, Promise<void>>();

/** `🎮・games`, same mark the room command would pick for "games". */
export function lobbyChannelName(): string | null {
  return decorateChannelName('games', 'text')?.name ?? null;
}

export function gameRoomForButton(customId: string): GameRoom | null {
  if (!customId.startsWith(GAME_BUTTON_PREFIX)) return null;
  const key = customId.slice(GAME_BUTTON_PREFIX.length);
  return GAME_ROOMS.find((game) => game.key === key) ?? null;
}

/** Post the locked table, and keep each game role able to open its room. */
export async function syncGameLobby(client: Client, log: Logger): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    try {
      await syncGuildLobby(guild, log);
    } catch (error) {
      log.error(`Game lobby failed in ${guild.name}:`, error);
    }
  }
}

export async function handleGameButton(
  interaction: ButtonInteraction,
  services: Services,
): Promise<void> {
  const game = gameRoomForButton(interaction.customId);
  if (!game) {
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

  let role = gameRole(guild, game.label);
  if (!role) {
    await guild.roles.fetch();
    role = gameRole(guild, game.label);
  }
  // `manageable` is false for the server owner, but a role below the bot can still be added.
  if (!role || !role.editable) {
    await reply(interaction, 'warn', 'My role has to sit above the game roles.');
    return;
  }

  const channel = textChannel(guild, game.channelId);
  try {
    if (member.roles.cache.has(role.id)) {
      await member.roles.remove(role.id, REASON);
      await reply(interaction, 'success', `${game.label} goes back on the shelf.`);
      return;
    }
    await member.roles.add(role.id, REASON);
  } catch (error) {
    services.logger.warn(
      `Game lobby: could not change ${game.label} for ${member.displayName} in ${guild.name}:`,
      error,
    );
    await reply(
      interaction,
      'warn',
      'Discord wouldn’t let me change your roles. My role has to sit above yours.',
    );
    return;
  }

  const door = channel ? ` The door is open: ${channel}.` : '';
  await reply(interaction, 'success', `${game.label} is yours.${door}`);
  services.logger.info(`Game lobby: ${member.displayName} took ${game.label} in ${guild.name}.`);
}

function gameRole(guild: Guild, name: string): Role | undefined {
  return guild.roles.cache.find((candidate) => candidate.name === name && !candidate.managed);
}

function syncGuildLobby(guild: Guild, log: Logger): Promise<void> {
  const current = opening.get(guild.id);
  if (current) return current;
  const run = openGuildLobby(guild, log).finally(() => opening.delete(guild.id));
  opening.set(guild.id, run);
  return run;
}

async function openGuildLobby(guild: Guild, log: Logger): Promise<void> {
  const anchor = GAME_ROOMS.find((game) => game.channelId)?.channelId;
  if (!anchor) return;
  if (!guild.channels.cache.has(anchor)) await guild.channels.fetch();
  const fixed = GAME_ROOMS.filter((game) => game.channelId);
  const present = fixed.flatMap((game) => {
    const channel = textChannel(guild, game.channelId);
    return channel ? [channel] : [];
  });
  if (present.length === 0) return;
  if (present.length !== fixed.length) {
    log.warn(`Game lobby: ${fixed.length - present.length} room(s) missing in ${guild.name}.`);
  }

  await guild.roles.fetch();
  const parentId = present[0]?.parentId ?? null;
  for (const game of GAME_ROOMS) {
    const channel = await ensureGameChannel(guild, game, parentId, log);
    if (!channel) continue;
    const role = await ensureGameRole(guild, game, log);
    if (!role.editable) {
      log.warn(`Game lobby: the bot is below ${role.name} in ${guild.name}.`);
      continue;
    }
    await allowRole(channel, role, log, guild.name);
  }

  const name = lobbyChannelName();
  if (!name) return;
  const lobby = await ensureLobbyChannel(guild, name, parentId, log);
  if (!lobby) return;
  await publishLobby(lobby, log);
}

async function ensureGameChannel(
  guild: Guild,
  game: GameRoom,
  parentId: string | null,
  log: Logger,
): Promise<TextChannel | null> {
  if (game.channelId) return textChannel(guild, game.channelId);
  const decorated = decorateChannelName(game.label, 'text');
  if (!decorated) return null;
  const found = guild.channels.cache.find(
    (channel): channel is TextChannel =>
      channel.type === ChannelType.GuildText &&
      channel.parentId === parentId &&
      (channel.name === decorated.name || channel.name.endsWith(`\u30fb${decorated.slug}`)),
  );
  if (found) return found;

  const created = await guild.channels.create({
    name: decorated.name,
    type: ChannelType.GuildText,
    parent: parentId,
    topic: 'The games button opens this door.',
    permissionOverwrites: [
      {
        id: guild.roles.everyone.id,
        deny: [PermissionFlagsBits.ViewChannel],
      },
    ],
    reason: REASON,
  });
  log.info(`Game lobby: opened ${created.name} in ${guild.name}.`);
  return created;
}

async function ensureGameRole(guild: Guild, game: GameRoom, log: Logger): Promise<Role> {
  const existing = guild.roles.cache.find((role) => role.name === game.label && !role.managed);
  if (existing) return existing;
  const created = await guild.roles.create({
    name: game.label,
    colors: { primaryColor: game.color },
    hoist: false,
    mentionable: false,
    permissions: 0n,
    reason: REASON,
  });
  log.info(`Game lobby: created ${created.name} in ${guild.name}.`);
  return created;
}

async function allowRole(
  channel: TextChannel,
  role: Role,
  log: Logger,
  guildName: string,
): Promise<void> {
  const allow = channel.permissionOverwrites.cache.get(role.id)?.allow;
  const open =
    allow &&
    (Object.keys(ROOM_GRANT) as (keyof typeof ROOM_GRANT)[]).every((key) =>
      allow.has(PermissionFlagsBits[key]),
    );
  if (open) return;
  await channel.permissionOverwrites.edit(role, ROOM_GRANT, { reason: REASON });
  log.info(`Game lobby: ${role.name} opens #${channel.name} in ${guildName}.`);
}

async function ensureLobbyChannel(
  guild: Guild,
  name: string,
  parentId: string | null,
  log: Logger,
): Promise<TextChannel | null> {
  const found = guild.channels.cache.find(
    (channel) =>
      channel.type === ChannelType.GuildText &&
      channel.name === name &&
      channel.parentId === parentId,
  );
  const me = guild.members.me ?? (await guild.members.fetchMe());
  if (found && found.type === ChannelType.GuildText) {
    await lockLobby(found, guild, me.id);
    return found;
  }

  const created = await guild.channels.create({
    name,
    type: ChannelType.GuildText,
    parent: parentId,
    position: 0,
    topic: 'Press a button for a game role and its room.',
    permissionOverwrites: [
      {
        id: guild.roles.everyone.id,
        deny: [PermissionFlagsBits.ViewChannel, ...LOBBY_DENY],
      },
      {
        id: me.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ManageMessages,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.ReadMessageHistory,
        ],
      },
    ],
    reason: REASON,
  });
  log.info(`Game lobby: opened ${created.name} in ${guild.name}.`);
  return created;
}

async function lockLobby(channel: TextChannel, guild: Guild, botId: string): Promise<void> {
  const everyone = channel.permissionOverwrites.cache.get(guild.roles.everyone.id);
  const locked = LOBBY_DENY.every((bit) => everyone?.deny.has(bit));
  if (!locked) {
    await channel.permissionOverwrites.edit(
      guild.roles.everyone,
      {
        SendMessages: false,
        AddReactions: false,
        CreatePublicThreads: false,
        CreatePrivateThreads: false,
        SendMessagesInThreads: false,
      },
      { reason: REASON },
    );
  }
  const bot = channel.permissionOverwrites.cache.get(botId);
  if (!bot?.allow.has(PermissionFlagsBits.SendMessages)) {
    await channel.permissionOverwrites.edit(
      botId,
      {
        ViewChannel: true,
        SendMessages: true,
        ManageMessages: true,
        EmbedLinks: true,
        ReadMessageHistory: true,
      },
      { reason: REASON },
    );
  }
}

async function publishLobby(channel: TextChannel, log: Logger): Promise<void> {
  const payload = lobbyPayload();
  const recent = await channel.messages.fetch({ limit: 30 });
  const mine = recent.find(
    (message) => message.author.id === channel.client.user?.id && isLobbyMessage(message),
  );
  if (!mine) {
    const sent = await channel.send(payload);
    await sent.pin(REASON).catch((error: unknown) => {
      log.warn(`Game lobby: could not pin the table in ${channel.guild.name}:`, error);
    });
    log.info(`Game lobby: posted the table in ${channel.guild.name}.`);
    return;
  }
  if (lobbyMatches(mine)) return;
  await mine.edit(payload);
  log.info(`Game lobby: updated the table in ${channel.guild.name}.`);
}

function lobbyPayload(): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
  return {
    embeds: [
      new EmbedBuilder()
        .setColor(LOBBY_COLOR)
        .setTitle('Pick a table')
        .setDescription(
          'Press a game. You get the role, and the door to that room opens.\n' +
            'Press the same button again and both go back on the shelf.',
        )
        .setFooter({ text: 'One button, one room' }),
    ],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        GAME_ROOMS.map((game) =>
          new ButtonBuilder()
            .setCustomId(`${GAME_BUTTON_PREFIX}${game.key}`)
            .setLabel(game.label)
            .setEmoji(game.emoji)
            .setStyle(ButtonStyle.Secondary),
        ),
      ),
    ],
  };
}

function isLobbyMessage(message: Message): boolean {
  return lobbyButtonIds(message).some((id) => id.startsWith(GAME_BUTTON_PREFIX));
}

function lobbyMatches(message: Message): boolean {
  const embed = message.embeds[0];
  const next = lobbyPayload().embeds[0];
  if (!embed || embed.title !== next.data.title || embed.description !== next.data.description) {
    return false;
  }
  const ids = new Set(lobbyButtonIds(message));
  return GAME_ROOMS.every((game) => ids.has(`${GAME_BUTTON_PREFIX}${game.key}`));
}

function lobbyButtonIds(message: Message): string[] {
  const ids: string[] = [];
  for (const row of message.components) {
    if (row.type !== ComponentType.ActionRow) continue;
    for (const component of row.components) {
      if (component.type === ComponentType.Button && component.customId) {
        ids.push(component.customId);
      }
    }
  }
  return ids;
}

function textChannel(guild: Guild, id: string | null): TextChannel | null {
  if (!id) return null;
  const channel = guild.channels.cache.get(id);
  return channel?.type === ChannelType.GuildText ? channel : null;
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
