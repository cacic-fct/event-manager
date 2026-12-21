import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PUBLIC_EVENT_WHERE, publicRegularSubscriptionEventWhere } from '../../public-events/models';
import { currentUserAssociatedEventWhere, currentUserSportsMatchWhere } from '../events/map-event-ids';
import { MAJOR_EVENT_BASE_SELECT } from '../selects';
import {
  ensureTierEventLimits,
  getTierEligibleEvents,
  resolvePriceTierEventPolicy,
} from '../major-events/tier-event-policy';
import { activeParents, overlaps, session, sessionSelect, switchReview } from './changes';
import type { ScheduleChange } from './models';

export async function alternatives(
  tx: Prisma.TransactionClient,
  personId: string,
  change: ScheduleChange,
  now: Date,
  targetId?: string,
  sourceEnrollments?: Awaited<ReturnType<typeof standaloneLeaving>>,
) {
  const majorEventId = change.majorEventId ?? null;
  if (!majorEventId) {
    const leaving = sourceEnrollments ?? (await standaloneLeaving(tx, personId, change.event.id));
    if (ineligibleStandaloneSource(leaving, now)) return [];
  }
  const source = await tx.event.findFirstOrThrow({ where: { id: change.event.id }, select: sessionSelect });
  const major = majorEventId
    ? await tx.majorEvent.findFirstOrThrow({
        where: { id: majorEventId, deletedAt: null, publicationState: 'PUBLISHED' },
        select: {
          ...MAJOR_EVENT_BASE_SELECT,
          subscriptions: { where: { personId, deletedAt: null }, select: { paymentTier: true } },
        },
      })
    : null;
  const policy = major && resolvePriceTierEventPolicy(major, major.subscriptions[0]?.paymentTier);
  const scope: Prisma.EventWhereInput = majorEventId
    ? { OR: [{ majorEventId }, { eventGroup: { majorEventId } }] }
    : { majorEventId: null, OR: [{ eventGroupId: null }, { eventGroup: { majorEventId: null } }] };
  const [commitments, available, groupPolicy] = await Promise.all([
    tx.event.findMany({
      where: {
        AND: [PUBLIC_EVENT_WHERE, activeParents, currentUserAssociatedEventWhere(personId, undefined, now)],
        endDate: { gt: now },
      },
      select: {
        ...sessionSelect,
        eventGroup: { select: { majorEventId: true } },
        subscriptions: { where: { personId, deletedAt: null }, select: { id: true } },
        lecturers: { where: { personId }, select: { personId: true } },
        attendanceCollectors: { where: { personId }, select: { personId: true } },
        sportsMatch: { where: currentUserSportsMatchWhere(personId), select: { id: true } },
      },
    }),
    tx.event.findMany({
      where: { AND: [publicRegularSubscriptionEventWhere(now), activeParents, scope] },
      select: {
        ...sessionSelect,
        slots: true,
        subscriptionStartDate: true,
        autoSubscribe: true,
        eventGroup: { select: { name: true, updatedAt: true } },
        _count: { select: { subscriptions: { where: { deletedAt: null } } } },
      },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    }),
    policy?.restrictEventSelection
      ? tx.event.findMany({
          where: { AND: [scope], deletedAt: null },
          select: { id: true, eventGroupId: true },
        })
      : undefined,
  ]);
  const retained = commitments.filter(
    (event) =>
      (event.id !== source.id && (!source.eventGroupId || source.eventGroupId !== event.eventGroupId)) ||
      event.lecturers.length ||
      event.attendanceCollectors.length ||
      event.sportsMatch,
  );
  const events = policy ? getTierEligibleEvents(policy, available, groupPolicy) : available;
  const groups = new Map<string, typeof events>();
  for (const event of events) {
    const key = event.eventGroupId ?? event.id;
    const group = groups.get(key) ?? [];
    group.push(event);
    groups.set(key, group);
  }
  const choices = [...groups.values()].filter((group) => {
    if (targetId && !group.some((event) => event.id === targetId)) return false;
    if (
      group.some(
        (event) =>
          event.id === source.id ||
          (source.eventGroupId && event.eventGroupId === source.eventGroupId) ||
          event.startDate <= now ||
          (event.subscriptionStartDate && event.subscriptionStartDate > now) ||
          (event.slots != null && event._count.subscriptions >= event.slots) ||
          retained.some((other) => {
            const committed =
              other.subscriptions.length ||
              other.lecturers.length ||
              other.attendanceCollectors.length ||
              other.sportsMatch;
            return committed && (other.id === event.id || overlaps(event, other));
          }),
      )
    )
      return false;
    if (policy) {
      try {
        ensureTierEventLimits(policy, [
          ...group,
          ...retained.filter(
            (event) =>
              (event.majorEventId ?? event.eventGroup?.majorEventId) === majorEventId && event.subscriptions.length,
          ),
        ]);
      } catch (error) {
        if (error instanceof BadRequestException) return false;
        throw error;
      }
    }
    return true;
  });
  // Prefer the organizer's replacement, then similar activities closest in time.
  return choices
    .sort(
      ([a], [b]) =>
        Number(b.id === change.replacementId) - Number(a.id === change.replacementId) ||
        Number(b.type === source.type) - Number(a.type === source.type) ||
        Math.abs(+a.startDate - +source.startDate) - Math.abs(+b.startDate - +source.startDate),
    )
    .slice(0, 6);
}

async function standaloneLeaving(tx: Prisma.TransactionClient, personId: string, eventId: string) {
  const original = await tx.eventSubscription.findFirstOrThrow({
    where: { personId, eventId, deletedAt: null },
    select: { id: true, eventGroupSubscriptionId: true },
  });
  return tx.eventSubscription.findMany({
    where: {
      personId,
      deletedAt: null,
      ...(original.eventGroupSubscriptionId
        ? { eventGroupSubscriptionId: original.eventGroupSubscriptionId }
        : { id: original.id }),
    },
    select: {
      id: true,
      event: {
        select: {
          ...sessionSelect,
          publicationState: true,
          isPubliclyListed: true,
          eventGroup: { select: { majorEventId: true } },
          attendances: { where: { personId }, select: { personId: true } },
        },
      },
    },
    orderBy: { eventId: 'asc' },
  });
}

function ineligibleStandaloneSource(leaving: Awaited<ReturnType<typeof standaloneLeaving>>, now: Date) {
  return leaving.some(
    ({ event }) =>
      event.startDate <= now || event.majorEventId || event.eventGroup?.majorEventId || event.attendances.length,
  );
}

export async function standaloneReview(
  tx: Prisma.TransactionClient,
  personId: string,
  change: ScheduleChange,
  targetId: string,
  now: Date,
) {
  const leaving = await standaloneLeaving(tx, personId, change.event.id);
  if (ineligibleStandaloneSource(leaving, now)) {
    throw new BadRequestException('Não é possível trocar um grupo já iniciado ou com presença registrada.');
  }
  const [group] = await alternatives(tx, personId, change, now, targetId, leaving);
  if (!group) throw new BadRequestException('A alternativa não está mais disponível.');
  return switchReview(
    leaving.map(({ event }) =>
      event.publicationState === 'PUBLISHED' && event.isPubliclyListed
        ? session(event)
        : { id: event.id, name: 'Atividade indisponível' },
    ),
    group.map(session),
    false,
    [personId, leaving.map((item) => item.id), group.map((e) => [e.updatedAt, e.eventGroup?.updatedAt])],
  );
}
