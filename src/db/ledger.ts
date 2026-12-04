import { prisma } from './client';
import { speakerDrift, voiceStep, withSpeaker, type LedgerKind } from './ledger-rules';

export type { LedgerKind } from './ledger-rules';

export interface LedgerEventRow {
  guildId: string;
  userId: string;
  kind: LedgerKind;
  name: string;
}

export interface VoiceChangeRow {
  guildId: string;
  userId: string;
  fromChannelId: string | null;
  toChannelId: string | null;
  channelName?: string | null;
  withBot?: boolean;
  at?: Date;
}

export interface SittingRow {
  guildId: string;
  userId: string;
  channelId: string;
  channelName: string;
  withBot: boolean;
}

/** Tables the Mac mini adds on boot, same as the play log. */
export async function ensureLedgerTables(): Promise<void> {
  await prisma.$executeRawUnsafe(
    'CREATE TABLE IF NOT EXISTS "LedgerEvent" (' +
      '"id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, ' +
      '"guildId" TEXT NOT NULL, "userId" TEXT NOT NULL, "kind" TEXT NOT NULL, ' +
      '"name" TEXT NOT NULL, "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)',
  );
  await prisma.$executeRawUnsafe(
    'CREATE INDEX IF NOT EXISTS "LedgerEvent_guildId_userId_at_idx" ON "LedgerEvent"("guildId", "userId", "at")',
  );
  await prisma.$executeRawUnsafe(
    'CREATE INDEX IF NOT EXISTS "LedgerEvent_guildId_kind_at_idx" ON "LedgerEvent"("guildId", "kind", "at")',
  );
  await prisma.$executeRawUnsafe(
    'CREATE TABLE IF NOT EXISTS "VoiceSpan" (' +
      '"id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, ' +
      '"guildId" TEXT NOT NULL, "userId" TEXT NOT NULL, "channelId" TEXT NOT NULL, ' +
      '"joinedAt" DATETIME NOT NULL, "leftAt" DATETIME)',
  );
  await prisma.$executeRawUnsafe(
    'CREATE INDEX IF NOT EXISTS "VoiceSpan_guildId_userId_idx" ON "VoiceSpan"("guildId", "userId")',
  );
  const columns = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    'PRAGMA table_info("VoiceSpan")',
  );
  if (!columns.some((column) => column.name === 'channelName')) {
    await prisma.$executeRawUnsafe('ALTER TABLE "VoiceSpan" ADD COLUMN "channelName" TEXT');
  }
  if (!columns.some((column) => column.name === 'withBot')) {
    await prisma.$executeRawUnsafe(
      'ALTER TABLE "VoiceSpan" ADD COLUMN "withBot" INTEGER NOT NULL DEFAULT 0',
    );
  }
  await prisma.$executeRawUnsafe(
    'CREATE TABLE IF NOT EXISTS "LedgerWatch" ("id" INTEGER NOT NULL PRIMARY KEY, "seenAt" TEXT NOT NULL)',
  );
}

function stamp(at?: Date): string {
  return (at ?? new Date()).toISOString();
}

/** Last moment this process was still watching voice. A restart must not count the gap. */
export async function lastWatch(): Promise<string | null> {
  const rows = await prisma.$queryRawUnsafe<Array<{ seenAt: string }>>(
    'SELECT "seenAt" FROM "LedgerWatch" WHERE "id" = 1',
  );
  return rows[0]?.seenAt ?? null;
}

export async function touchWatch(at?: Date): Promise<void> {
  const seenAt = stamp(at);
  await prisma.$executeRawUnsafe(
    'INSERT INTO "LedgerWatch" ("id", "seenAt") VALUES (1, ?) ON CONFLICT("id") DO UPDATE SET "seenAt" = excluded."seenAt"',
    seenAt,
  );
}

/**
 * Close spans the bot is no longer watching.
 * With no earlier watch, the tail is unverified, so it is closed at the start and counts as zero.
 */
export async function closeUnwatched(at: string | null): Promise<void> {
  if (at) {
    await prisma.$executeRawUnsafe(
      'UPDATE "VoiceSpan" SET "leftAt" = ? WHERE "leftAt" IS NULL',
      at,
    );
    return;
  }
  await prisma.$executeRawUnsafe(
    'UPDATE "VoiceSpan" SET "leftAt" = "joinedAt" WHERE "leftAt" IS NULL',
  );
}

/** People already sitting when the bot looks. The clock starts now, not when they first sat down. */
export async function seedSitting(rows: SittingRow[], at?: Date): Promise<void> {
  const joinedAt = stamp(at);
  for (const row of rows) {
    if (!row.guildId || !row.userId || !row.channelId) continue;
    const open = await prisma.$queryRawUnsafe<Array<{ id: number }>>(
      'SELECT "id" FROM "VoiceSpan" WHERE "guildId" = ? AND "userId" = ? AND "leftAt" IS NULL LIMIT 1',
      row.guildId,
      row.userId,
    );
    if (open.length > 0) continue;
    await prisma.$executeRawUnsafe(
      'INSERT INTO "VoiceSpan" ("guildId", "userId", "channelId", "channelName", "withBot", "joinedAt") VALUES (?, ?, ?, ?, ?, ?)',
      row.guildId,
      row.userId,
      row.channelId,
      row.channelName.slice(0, 80),
      row.withBot ? 1 : 0,
      joinedAt,
    );
  }
}

/** Dzbanek moved. Split the sittings whose speaker flag would now be wrong. */
export async function retagSpeaker(
  guildId: string,
  botChannelId: string | null,
  at?: Date,
): Promise<void> {
  if (!guildId) return;
  const when = stamp(at);
  const open = await prisma.$queryRawUnsafe<
    Array<{ userId: string; channelId: string; channelName: string | null; withBot: number }>
  >(
    'SELECT "userId", "channelId", "channelName", "withBot" FROM "VoiceSpan" WHERE "guildId" = ? AND "leftAt" IS NULL',
    guildId,
  );
  for (const span of open) {
    if (!speakerDrift(Number(span.withBot) === 1, botChannelId, span.channelId)) continue;
    const withBot = withSpeaker(botChannelId, span.channelId) ? 1 : 0;
    await prisma.$executeRawUnsafe(
      'UPDATE "VoiceSpan" SET "leftAt" = ? WHERE "guildId" = ? AND "userId" = ? AND "leftAt" IS NULL',
      when,
      guildId,
      span.userId,
    );
    await prisma.$executeRawUnsafe(
      'INSERT INTO "VoiceSpan" ("guildId", "userId", "channelId", "channelName", "withBot", "joinedAt") VALUES (?, ?, ?, ?, ?, ?)',
      guildId,
      span.userId,
      span.channelId,
      span.channelName,
      withBot,
      when,
    );
  }
}

/** One command, button, or role change. Callers catch: a full ledger must not break the kitchen. */
export async function noteEvent(row: LedgerEventRow): Promise<void> {
  if (!row.guildId || !row.userId || !row.name) return;
  await prisma.$executeRawUnsafe(
    'INSERT INTO "LedgerEvent" ("guildId", "userId", "kind", "name") VALUES (?, ?, ?, ?)',
    row.guildId,
    row.userId,
    row.kind,
    row.name,
  );
}

/** Open a span when someone sits down, close it when they leave, and do both on a move. */
export async function noteVoiceChange(row: VoiceChangeRow): Promise<void> {
  if (!row.guildId || !row.userId) return;
  const step = voiceStep(row.fromChannelId, row.toChannelId);
  if (step === 'stay') return;
  const at = (row.at ?? new Date()).toISOString();
  if (step === 'leave' || step === 'move') {
    await prisma.$executeRawUnsafe(
      'UPDATE "VoiceSpan" SET "leftAt" = ? WHERE "guildId" = ? AND "userId" = ? AND "leftAt" IS NULL',
      at,
      row.guildId,
      row.userId,
    );
  }
  if ((step === 'join' || step === 'move') && row.toChannelId) {
    const channelName = (row.channelName || '').trim().slice(0, 80) || null;
    await prisma.$executeRawUnsafe(
      'INSERT INTO "VoiceSpan" ("guildId", "userId", "channelId", "channelName", "withBot", "joinedAt") VALUES (?, ?, ?, ?, ?, ?)',
      row.guildId,
      row.userId,
      row.toChannelId,
      channelName,
      row.withBot ? 1 : 0,
      at,
    );
  }
}
