import { prisma } from './client';
import { voiceStep, type LedgerKind } from './ledger-rules';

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
  at?: Date;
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
    await prisma.$executeRawUnsafe(
      'INSERT INTO "VoiceSpan" ("guildId", "userId", "channelId", "joinedAt") VALUES (?, ?, ?, ?)',
      row.guildId,
      row.userId,
      row.toChannelId,
      at,
    );
  }
}
