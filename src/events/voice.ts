import { Events, type Client, type VoiceState } from 'discord.js';
import { noteVoiceChange } from '../db/ledger';
import type { Services } from '../core/types';

/** Remember how long each person sits in a voice channel. Bots are left out. */
export function registerVoiceLedger(client: Client, services: Services): void {
  client.on(Events.VoiceStateUpdate, (previous: VoiceState, next: VoiceState) => {
    const user = next.member?.user ?? previous.member?.user;
    if (user?.bot) return;
    const userId = next.id || previous.id;
    if (!userId) return;
    void noteVoiceChange({
      guildId: next.guild.id,
      userId,
      fromChannelId: previous.channelId,
      toChannelId: next.channelId,
    }).catch((error) => {
      services.logger.debug('Ledger voice:', error);
    });
  });
}
