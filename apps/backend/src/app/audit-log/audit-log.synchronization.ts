import { type AuditLogEntry as PrismaAuditLogEntry } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TypesenseSearchService } from '../search/typesense-search.service';
import { type AuditPrismaClient } from './audit-log.types';
import { userMcpDomainTransaction, userMcpSnapshotTransaction } from '../mcp/shared/write-context';
import { auditBatchId } from './audit-transaction-context';

const AUDIT_LOG_SYNC_RETRY_DELAYS_MS = [25, 100, 500, 1_000, 2_500] as const;

export function synchronizeAuditLogEntry(
  entry: PrismaAuditLogEntry,
  prisma: AuditPrismaClient,
  committedPrisma: PrismaService,
  typesenseSearch: TypesenseSearchService,
): void {
  // The durable batch outbox will synchronize these entries only after the database commits.
  if (auditBatchId(prisma)) return;
  if (prisma === committedPrisma) {
    void typesenseSearch.upsertAuditLogEntry(entry).catch(() => undefined);
    return;
  }

  // Timers must inherit no personal transaction: the read must observe only
  // committed data, including when a calendar write redirects the root client.
  userMcpDomainTransaction.exit(() =>
    userMcpSnapshotTransaction.exit(() => {
      setImmediate(() => {
        void synchronizeCommittedAuditLogEntry(entry, committedPrisma, typesenseSearch).catch(() => undefined);
      });
    }),
  );
}

async function synchronizeCommittedAuditLogEntry(
  expectedEntry: PrismaAuditLogEntry,
  prisma: PrismaService,
  typesenseSearch: TypesenseSearchService,
  attempt = 0,
): Promise<void> {
  const entry = await prisma.auditLogEntry.findUnique({
    where: { id: expectedEntry.id },
  });
  if (!entry || entry.lastRecordedAt.getTime() < expectedEntry.lastRecordedAt.getTime()) {
    scheduleCommittedAuditLogEntryRetry(expectedEntry, prisma, typesenseSearch, attempt);
    return;
  }

  await typesenseSearch.upsertAuditLogEntry(entry);
}

function scheduleCommittedAuditLogEntryRetry(
  expectedEntry: PrismaAuditLogEntry,
  prisma: PrismaService,
  typesenseSearch: TypesenseSearchService,
  attempt: number,
): void {
  const delayMs = AUDIT_LOG_SYNC_RETRY_DELAYS_MS[attempt];
  if (delayMs === undefined) {
    return;
  }

  setTimeout(() => {
    void synchronizeCommittedAuditLogEntry(expectedEntry, prisma, typesenseSearch, attempt + 1).catch(() => undefined);
  }, delayMs);
}
