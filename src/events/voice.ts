import { Events, type Client, type VoiceState } from 'discord.js';
import {
  closeUnwatched,
  lastWatch,
  noteVoiceChange,
  retagSpeaker,
  seedSitting,
  touchWatch,
  type SittingRow,
} from '../db/ledger';
import { withSpeaker } from '../db/ledger-rules';
import type { Services } from '../core/types';

const WATCH_MS = 60_000;

function remember(work: Promise<void>, services: Services): void {
  void work.catch((error) => {
    services.logger.debug('Ledger voice:', error);
  });
}

/** People already in a channel. The clock starts at this look, never earlier. */
function sittings(client: Client): SittingRow[] {
  const rows: SittingRow[] = [];
  for (const guild of client.guilds.cache.values()) {
    const botChannelId = guild.members.me?.voice.channelId ?? null;
    for (const channel of guild.channels.cache.values()) {
      if (!channel.isVoiceBased()) continue;
      for (const member of channel.members.values()) {
        if (member.user.bot) continue;
        rows.push({
          guildId: guild.id,
          userId: member.id,
          channelId: channel.id,
          channelName: channel.name,
          withBot: withSpeaker(botChannelId, channel.id),
        });
      }
    }
  }
  return rows;
}

/** Remember how long each person sits in a voice channel, and whether Dzbanek is in it. */
export function registerVoiceLedger(client: Client, services: Services): void {
  client.once(Events.ClientReady, (ready) => {
    remember(
      (async () => {
        const seen = await lastWatch();
        await closeUnwatched(seen);
        const at = new Date();
        await seedSitting(sittings(ready), at);
        await touchWatch(at);
      })(),
      services,
    );
  });

  const timer = setInterval(() => remember(touchWatch(), services), WATCH_MS);
  timer.unref?.();

  client.on(Events.VoiceStateUpdate, (previous: VoiceState, next: VoiceState) => {
    const user = next.member?.user ?? previous.member?.user;
    if (user?.bot) {
      remember(retagSpeaker(next.guild.id, next.channelId), services);
      remember(touchWatch(), services);
      return;
    }
    const userId = next.id || previous.id;
    if (!userId) return;
    remember(
      noteVoiceChange({
        guildId: next.guild.id,
        userId,
        fromChannelId: previous.channelId,
        toChannelId: next.channelId,
        channelName: next.channel?.name ?? null,
        withBot: withSpeaker(next.guild.members.me?.voice.channelId, next.channelId),
      }),
      services,
    );
    remember(touchWatch(), services);
  });
}
