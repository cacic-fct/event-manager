import type { Prisma } from '@prisma/client';

export async function moveEventCancellations(
  tx: Prisma.TransactionClient,
  sourcePersonId: string,
  targetPersonId: string,
): Promise<string[]> {
  const source = await tx.eventCancellationParticipant.findMany({
    where: { personId: sourcePersonId },
    select: { eventId: true },
  });
  if (!source.length) return [];

  const target = await tx.eventCancellationParticipant.findMany({
    where: { personId: targetPersonId, eventId: { in: source.map(({ eventId }) => eventId) } },
    select: { eventId: true },
  });
  // Each original row retains its acknowledgement when both people have the same notice.
  const existingEventIds = new Set(target.map(({ eventId }) => eventId));
  const movedEventIds = source.map(({ eventId }) => eventId).filter((eventId) => !existingEventIds.has(eventId));
  if (movedEventIds.length) {
    await tx.eventCancellationParticipant.updateMany({
      where: { personId: sourcePersonId, eventId: { in: movedEventIds } },
      data: { personId: targetPersonId },
    });
  }
  return movedEventIds;
}
