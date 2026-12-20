import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { EventRecord } from '../selects';
import { requireChange, session, sessionSelect, switchReview } from './changes';

export async function majorReview(
  tx: Prisma.TransactionClient,
  personId: string,
  majorEventId: string,
  sourceId: string,
  now: Date,
  ranked: boolean,
  allocation: string[],
  selected: EventRecord[],
  subscription: { id: string; updatedAt: Date; paymentTier: string | null },
) {
  await requireChange(tx, personId, sourceId, majorEventId, now);
  const current = await tx.event.findMany({
    where: {
      OR: [{ majorEventId }, { majorEventId: null, eventGroup: { majorEventId } }],
      subscriptions: { some: { personId, deletedAt: null } },
      majorEventSelections: { some: { subscriptionId: subscription.id, deletedAt: null } },
    },
    select: {
      ...sessionSelect,
      publicationState: true,
      isPubliclyListed: true,
      attendances: { where: { personId }, select: { personId: true } },
    },
    orderBy: { id: 'asc' },
  });
  const previousIds = new Set(current.map((event) => event.id));
  const nextIds = new Set(allocation);
  const leaving = current.filter((event) => !nextIds.has(event.id));
  const joining = selected.filter((event) => nextIds.has(event.id) && !previousIds.has(event.id));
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
  const counts = await tx.eventSubscription.groupBy({
    by: ['eventId'],
    where: { deletedAt: null, eventId: { in: joining.map((event) => event.id) } },
    _count: { _all: true },
  });
  const seats = new Map(counts.map((row) => [row.eventId, row._count._all]));
  if (joining.some((event) => event.slots != null && (seats.get(event.id) ?? 0) >= event.slots)) {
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
    ],
  );
  return { review, previousIds: [...previousIds] };
}
