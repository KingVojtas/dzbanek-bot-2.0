/** Pure decisions for the kitchen ledger. No database. */

export type LedgerKind = 'command' | 'button' | 'role';

export type VoiceStep = 'stay' | 'join' | 'leave' | 'move';

/** `/radio dedicate` from the command name plus its group and subcommand. */
export function commandLabel(
  commandName: string,
  group: string | null | undefined,
  sub: string | null | undefined,
): string {
  return [commandName, group, sub]
    .filter((part) => typeof part === 'string' && part.length > 0)
    .join(' ');
}

/** Button ids can carry a song key. Keep the prefix that says what was pressed. */
export function buttonLabel(customId: string): string {
  const clean = customId.trim();
  if (!clean) return 'button';
  return clean.length > 80 ? clean.slice(0, 80) : clean;
}

/** What a voice-state change means. The same channel, including two nulls, is a stay. */
export function voiceStep(
  fromChannelId: string | null | undefined,
  toChannelId: string | null | undefined,
): VoiceStep {
  const from = fromChannelId || null;
  const to = toChannelId || null;
  if (from === to) return 'stay';
  if (from && to) return 'move';
  if (to) return 'join';
  return 'leave';
}

/** True when this channel is the one Dzbanek is sitting in. That is "on the speaker". */
export function withSpeaker(
  botChannelId: string | null | undefined,
  channelId: string | null | undefined,
): boolean {
  return Boolean(botChannelId && channelId && botChannelId === channelId);
}

/** An open span needs a new row when Dzbanek enters or leaves that channel. */
export function speakerDrift(
  withBot: boolean,
  botChannelId: string | null | undefined,
  channelId: string,
): boolean {
  return withBot !== withSpeaker(botChannelId, channelId);
}

/** Whole seconds between two instants. A missing end is `now`. Clock skew counts as zero. */
export function spanSeconds(joinedAt: string, leftAt: string | null, now: number): number {
  const start = Date.parse(joinedAt);
  const end = leftAt ? Date.parse(leftAt) : now;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  return Math.round((end - start) / 1000);
}
