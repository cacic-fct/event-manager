import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { EventRecord } from '../selects';
import { ensureTierEventLimits, type PriceTierEventPolicy } from '../major-events/tier-event-policy';
import { overlaps, requireChange, session, sessionSelect, switchReview } from './changes';

export async function majorReview(
  tx: Prisma.TransactionClient,
  personId: string,
  majorEventId: string,
  sourceId: string,
  now: Date,
  ranked: boolean,
  allocate: (preserved: ReadonlyArray<{ id: string; type: string }>) => Promise<string[]>,
  selected: EventRecord[],
  selectableIds: ReadonlySet<string>,
  subscription: { id: string; updatedAt: Date; paymentTier: string | null },
  policy: PriceTierEventPolicy,
) {
  await requireChange(tx, personId, sourceId, majorEventId, now);
  const current = await tx.event.findMany({
    where: {
      OR: [{ majorEventId }, { majorEventId: null, eventGroup: { majorEventId } }],
      subscriptions: { some: { personId, deletedAt: null } },
    },
    select: {
      ...sessionSelect,
      publicationState: true,
      isPubliclyListed: true,
      deletedAt: true,
      majorEventSelections: {
        where: { subscriptionId: subscription.id, deletedAt: null },
        select: { id: true },
      },
      attendances: { where: { personId }, select: { personId: true } },
    },
    orderBy: { id: 'asc' },
  });
  const ownedIds = new Set(current.filter((event) => !event.deletedAt).map((event) => event.id));
  const previous = current.filter((event) => event.majorEventSelections.length);
  const previousIds = new Set(previous.map((event) => event.id));
  const preserved = previous.filter(
    (event) =>
      event.id !== sourceId &&
      (event.startDate <= now || event.attendances.length || (!event.deletedAt && !selectableIds.has(event.id))),
  );
  const preservedIds = preserved.map((event) => event.id);
  const allocation = await allocate(preserved);
  const nextIds = new Set([...allocation, ...preservedIds]);
  const effectiveEvents = new Map([...selected, ...preserved].map((event) => [event.id, event]));
  ensureTierEventLimits(
    policy,
    [...effectiveEvents.values()].filter((event) => nextIds.has(event.id)),
  );
  const leaving = previous.filter((event) => !nextIds.has(event.id));
  const joining = selected.filter((event) => nextIds.has(event.id) && !previousIds.has(event.id));
  const newSeats = joining.filter((event) => !ownedIds.has(event.id));
  if (!leaving.some((event) => event.id === sourceId)) {
    throw new BadRequestException('Retire a atividade alterada da nova seleção para concluir a troca.');
  }
  if (
    leaving.some((event) => event.startDate <= now || event.attendances.length) ||
    joining.some(
      (event) => event.startDate <= now || (event.subscriptionStartDate && event.subscriptionStartDate > now),
    )
  ) {
    throw new BadRequestException(
      'A troca inclui uma atividade já iniciada, com presença ou fora do período de inscrição.',
    );
  }
  if (joining.some((event) => preserved.some((other) => !other.deletedAt && overlaps(event, other)))) {
    throw new BadRequestException('Uma das novas atividades coincide com uma inscrição mantida.');
  }
  const counts = newSeats.length
    ? await tx.eventSubscription.groupBy({
        by: ['eventId'],
        where: { deletedAt: null, eventId: { in: newSeats.map((event) => event.id) } },
        _count: { _all: true },
      })
    : [];
  const seats = new Map(counts.map((row) => [row.eventId, row._count._all]));
  if (newSeats.some((event) => event.slots != null && (seats.get(event.id) ?? 0) >= event.slots)) {
    throw new BadRequestException('Uma das atividades ficou sem vagas.');
  }
  const review = switchReview(
    leaving.map((event) =>
      event.publicationState === 'PUBLISHED' && event.isPubliclyListed
        ? session(event)
        : { id: event.id, name: 'Atividade indisponível' },
    ),
    joining.map(session),
    ranked,
    [
      personId,
      sourceId,
      subscription.id,
      subscription.updatedAt,
      subscription.paymentTier,
      selected.map((event) => [event.id, event.startDate, event.endDate]),
      allocation,
      preservedIds,
    ],
  );
  return { review, previousIds: [...previousIds], preservedIds, allocation: [...nextIds] };
}
