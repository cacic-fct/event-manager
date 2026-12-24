import { userMcpWriteExecution } from '../../mcp/shared/write-context';
import { formatEventLocation } from '@cacic-fct/shared-utils';
import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PUBLIC_EVENT_WHERE, PUBLIC_MAJOR_EVENT_WHERE } from '../../public-events/models';
import { currentUserAssociatedEventWhere } from '../events/map-event-ids';
import type { ScheduleChange, ScheduleSession, ScheduleSwitchReview } from './models';

export const activeParents: Prisma.EventWhereInput = {
  AND: [
    { OR: [{ majorEventId: null }, { majorEvent: PUBLIC_MAJOR_EVENT_WHERE }] },
    {
      OR: [
        { eventGroupId: null },
        {
          eventGroup: {
            deletedAt: null,
            OR: [{ majorEventId: null }, { majorEvent: PUBLIC_MAJOR_EVENT_WHERE }],
          },
        },
      ],
    },
  ],
};

export const sessionSelect = {
  id: true,
  name: true,
  emoji: true,
  startDate: true,
  endDate: true,
  locationName: true,
  locationDescription: true,
  isVirtual: true,
  eventGroupId: true,
  majorEventId: true,
  updatedAt: true,
  type: true,
} satisfies Prisma.EventSelect;

export type Session = Prisma.EventGetPayload<{ select: typeof sessionSelect }>;

export function overlaps(a: Pick<Session, 'startDate' | 'endDate'>, b: Pick<Session, 'startDate' | 'endDate'>) {
  return a.startDate < b.endDate && b.startDate < a.endDate;
}

export function session(event: Session): ScheduleSession {
  return {
    id: event.id,
    name: event.name,
    emoji: event.emoji,
    startDate: event.startDate,
    endDate: event.endDate,
    locationName: formatEventLocation(event),
  };
}

const enrollmentSelect = {
  id: true,
  createdAt: true,
  replacedAt: true,
  replacedEventId: true,
  reviewedScheduleRevision: true,
  reviewedScheduleAt: true,
} as const;

const parentSelect = {
  id: true,
  publicationState: true,
  unpublishedAt: true,
  deletedAt: true,
  subscriptionStartDate: true,
  subscriptionEndDate: true,
  rankedSubscriptionEnabled: true,
} satisfies Prisma.MajorEventSelect;

const scheduleFields = ['startDate', 'endDate', 'locationName', 'locationDescription', 'isVirtual'];

type Audit = { entityId: string; firstRecordedAt: Date; before: Prisma.JsonValue; changedFields: string[] };

// Audit snapshots are compact. Restore each changed field independently, newest first.
export function registrationSchedule(event: Session, since: Date, edits: Audit[]) {
  const previous = { ...event };
  for (const edit of edits) {
    if (edit.entityId !== event.id || edit.firstRecordedAt <= since) continue;
    const before = edit.before;
    if (!before || typeof before !== 'object' || Array.isArray(before)) continue;
    for (const key of ['startDate', 'endDate'] as const) {
      const value = before[key];
      if (typeof value === 'string' && Number.isFinite(Date.parse(value))) previous[key] = new Date(value);
    }
    if (typeof before['isVirtual'] === 'boolean') previous.isVirtual = before['isVirtual'];
    for (const key of ['locationName', 'locationDescription'] as const) {
      const value = before[key];
      if (typeof value === 'string' || value === null) previous[key] = value;
    }
  }
  return previous;
}

export async function scheduleChanges(
  tx: Prisma.TransactionClient,
  personId: string,
  now: Date,
  userId?: string,
  eventId?: string,
) {
  const registrations = await tx.event.findMany({
    where: {
      id: eventId,
      endDate: { gt: now },
      sportsMatch: { is: null },
      OR: [
        { subscriptions: { some: { personId, deletedAt: null } } },
        { canceledAt: { not: null }, cancellationParticipants: { some: { personId } } },
        {
          majorEventSelections: {
            some: {
              deletedAt: null,
              subscription: {
                personId,
                deletedAt: null,
                subscriptionStatus: { notIn: ['CONFIRMED', 'CANCELED'] },
              },
            },
          },
        },
      ],
    },
    select: {
      ...sessionSelect,
      canceledAt: true,
      cancellationParticipants: { where: { personId }, select: { reviewedRevision: true } },
      replacementEventId: true,
      autoSubscribe: true,
      unpublishedAt: true,
      deletedAt: true,
      publicationState: true,
      isPubliclyListed: true,
      majorEvent: { select: parentSelect },
      eventGroup: { select: { deletedAt: true, majorEvent: { select: parentSelect } } },
      subscriptions: {
        where: { personId, deletedAt: null },
        select: { ...enrollmentSelect, eventGroupSubscriptionId: true },
      },
      majorEventSelections: {
        where: {
          deletedAt: null,
          subscription: { personId, deletedAt: null, subscriptionStatus: { not: 'CANCELED' } },
        },
        select: { ...enrollmentSelect, subscription: { select: { majorEventId: true, subscriptionStatus: true } } },
      },
    },
    orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
  });
  if (!registrations.length) return [];
  const hiddenParentIds = registrations.flatMap((event) => {
    const parent = event.majorEvent ?? event.eventGroup?.majorEvent;
    return parent && parent.publicationState !== 'PUBLISHED' ? [parent.id] : [];
  });
  const registrationDates = registrations.flatMap((event) =>
    [...event.subscriptions, ...event.majorEventSelections].map((row) => +row.createdAt),
  );
  const edits = registrationDates.length
    ? await tx.auditLogEntry.findMany({
        where: {
          firstRecordedAt: { gt: new Date(Math.min(...registrationDates)) },
          OR: [
            {
              entityType: 'EVENT',
              entityId: { in: registrations.map((event) => event.id) },
              changedFields: { hasSome: [...scheduleFields, 'isPubliclyListed', 'publicationState'] },
            },
            ...(hiddenParentIds.length
              ? [
                  {
                    entityType: 'MAJOR_EVENT' as const,
                    entityId: { in: hiddenParentIds },
                    changedFields: { has: 'publicationState' },
                  },
                ]
              : []),
          ],
        },
        select: { entityType: true, entityId: true, firstRecordedAt: true, before: true, changedFields: true },
        orderBy: [{ firstRecordedAt: 'desc' }, { id: 'desc' }],
      })
    : [];
  const relatedIds = registrations.flatMap((event) =>
    [
      event.replacementEventId,
      event.subscriptions[0]?.replacedEventId,
      event.majorEventSelections[0]?.replacedEventId,
    ].filter((id): id is string => Boolean(id)),
  );
  const related = relatedIds.length
    ? await tx.event.findMany({
        where: { id: { in: relatedIds }, publicationState: 'PUBLISHED', isPubliclyListed: true },
        select: { ...sessionSelect, deletedAt: true },
      })
    : [];
  const relatedById = new Map(related.map((event) => [event.id, event]));
  const editsByEvent = new Map<string, Audit[]>();
  const parentUnpublishedAt = new Map<string, Date>();
  for (const edit of edits) {
    if (edit.entityType === 'MAJOR_EVENT') {
      const before = edit.before;
      if (
        before &&
        typeof before === 'object' &&
        !Array.isArray(before) &&
        before['publicationState'] === 'PUBLISHED' &&
        !parentUnpublishedAt.has(edit.entityId)
      ) {
        parentUnpublishedAt.set(edit.entityId, edit.firstRecordedAt);
      }
      continue;
    }
    const history = editsByEvent.get(edit.entityId) ?? [];
    history.push(edit);
    editsByEvent.set(edit.entityId, history);
  }
  const activePredecessors = new Set(
    registrations.flatMap((event) =>
      event.deletedAt || event.publicationState !== 'PUBLISHED' || !event.isPubliclyListed
        ? []
        : [...event.subscriptions, ...event.majorEventSelections].map((row) => row.replacedEventId),
    ),
  );
  const changes: ScheduleChange[] = [];
  for (const event of registrations) {
    const parent = event.majorEvent ?? event.eventGroup?.majorEvent;
    const allocated = event.subscriptions[0];
    const selection = event.majorEventSelections.find((item) => item.subscription.majorEventId === parent?.id);
    const enrollment = allocated ?? selection;
    if (!enrollment) {
      const participant = event.cancellationParticipants?.[0];
      if (!participant || !event.canceledAt || activePredecessors.has(event.id)) continue;
      const visible =
        event.publicationState === 'PUBLISHED' &&
        event.isPubliclyListed &&
        !event.eventGroup?.deletedAt &&
        [event.majorEvent, event.eventGroup?.majorEvent].every(
          (parent) => !parent || (!parent.deletedAt && parent.publicationState === 'PUBLISHED'),
        );
      const replacement = event.replacementEventId ? relatedById.get(event.replacementEventId) : null;
      const notice = {
        event: visible ? session(event) : { id: event.id, name: 'Atividade indisponível' },
        replacementId: replacement && !replacement.deletedAt ? replacement.id : null,
        majorEventId: parent?.id,
        ranked: Boolean(parent?.rankedSubscriptionEnabled),
      };
      const revision = createHash('sha256')
        .update(JSON.stringify([event.canceledAt, notice]))
        .digest('hex');
      changes.push({
        ...notice,
        kind: 'CANCELED',
        revision,
        reviewed: participant.reviewedRevision === revision,
        confirmed: false,
        restriction: 'Procure a organização para rever esta inscrição.',
        cancellationSnapshot: true,
        conflicts: [],
      });
      continue;
    }
    const since = enrollment.replacedAt ?? enrollment.createdAt;
    const history = (editsByEvent.get(event.id) ?? []).filter((edit) => edit.firstRecordedAt > since);
    const lastEdit = history.find((edit) => edit.changedFields.some((key) => scheduleFields.includes(key)));
    const transferred = enrollment.replacedAt && !lastEdit;
    const predecessor = transferred && enrollment.replacedEventId ? relatedById.get(enrollment.replacedEventId) : null;
    const replacement = event.replacementEventId ? relatedById.get(event.replacementEventId) : null;
    const removed = Boolean(event.deletedAt || event.eventGroup?.deletedAt || parent?.deletedAt);
    const hidden =
      event.publicationState !== 'PUBLISHED' ||
      !event.isPubliclyListed ||
      (parent && parent.publicationState !== 'PUBLISHED');
    const parentTransition = parent && (parent.unpublishedAt ?? parentUnpublishedAt.get(parent.id));
    const parentUnpublished =
      parentTransition && parentTransition > since && event.publicationState === 'PUBLISHED' && event.isPubliclyListed;
    // Hidden staff-only records have never been part of the participant's public schedule.
    if (
      hidden &&
      !removed &&
      !(event.unpublishedAt && event.unpublishedAt > since) &&
      !parentUnpublished &&
      !history.some((edit) =>
        edit.changedFields.some((field) => field === 'isPubliclyListed' || field === 'publicationState'),
      )
    )
      continue;
    const closed =
      parent &&
      ((parent.subscriptionStartDate && parent.subscriptionStartDate > now) ||
        (parent.subscriptionEndDate && parent.subscriptionEndDate < now));
    const restriction =
      parent &&
      (parent.deletedAt ||
        parent.publicationState !== 'PUBLISHED' ||
        !selection ||
        (allocated && selection.subscription.subscriptionStatus !== 'CONFIRMED') ||
        (event.autoSubscribe && !removed && !hidden))
        ? 'Procure a organização para rever esta inscrição.'
        : closed
          ? 'O período de inscrições está fechado.'
          : event.startDate <= now
            ? 'O horário de início já passou.'
            : null;
    const revision = createHash('sha256')
      .update(
        JSON.stringify([
          enrollment.id,
          since,
          lastEdit?.firstRecordedAt,
          removed,
          Boolean(hidden),
          event.id,
          event.startDate,
          event.endDate,
          formatEventLocation(event),
          event.deletedAt,
          event.unpublishedAt,
          event.eventGroup?.deletedAt,
          event.replacementEventId,
          ...(parentUnpublished ? [parentTransition] : []),
        ]),
      )
      .digest('hex');
    const reviewed = enrollment.reviewedScheduleRevision === revision;
    const baselineAt = enrollment.reviewedScheduleAt;
    const baseline = !reviewed && baselineAt && baselineAt > since ? baselineAt : since;
    const previous = predecessor ?? registrationSchedule(event, baseline, history);
    const moved = +previous.startDate !== +event.startDate || +previous.endDate !== +event.endDate;
    const relocated = session(previous).locationName !== session(event).locationName;
    if (!removed && !hidden && !moved && !relocated && !enrollment.replacedAt) continue;
    const kind = removed
      ? 'CANCELED'
      : hidden
        ? 'UNAVAILABLE'
        : transferred
          ? 'REPLACED'
          : moved
            ? 'MOVED'
            : 'LOCATION';
    changes.push({
      kind,
      revision,
      reviewed,
      previousName: predecessor?.name,
      replacementId: replacement && !replacement.deletedAt ? replacement.id : null,
      event: hidden ? { id: event.id, name: 'Atividade indisponível' } : session(event),
      previousStart: hidden || (transferred && !predecessor) ? undefined : previous.startDate,
      previousEnd: hidden ? undefined : previous.endDate,
      previousLocation: hidden ? undefined : session(previous).locationName,
      majorEventId: parent?.id,
      eventGroupId: restriction ? null : event.eventGroupId,
      ranked: Boolean(parent?.rankedSubscriptionEnabled),
      confirmed: Boolean(allocated),
      restriction,
      conflicts: [],
    });
  }
  const standaloneGroups = new Map(
    registrations.flatMap((event) => {
      const groupId = event.subscriptions[0]?.eventGroupSubscriptionId;
      return groupId ? [[event.id, groupId] as const] : [];
    }),
  );
  const groupIds = new Set<string>();
  for (const change of changes) {
    const groupId = standaloneGroups.get(change.event.id);
    if (groupId && !change.majorEventId && !change.restriction) groupIds.add(groupId);
  }
  if (groupIds.size) {
    const blocked = await tx.eventSubscription.findMany({
      where: {
        personId,
        deletedAt: null,
        eventGroupSubscriptionId: { in: [...groupIds] },
        event: { OR: [{ startDate: { lte: now } }, { attendances: { some: { personId } } }] },
      },
      select: { eventGroupSubscriptionId: true },
      distinct: ['eventGroupSubscriptionId'],
    });
    const blockedIds = new Set(blocked.map((seat) => seat.eventGroupSubscriptionId));
    for (const change of changes) {
      const groupId = standaloneGroups.get(change.event.id);
      if (groupId && !change.restriction && blockedIds.has(groupId)) {
        change.restriction = 'Não é possível trocar um grupo já iniciado ou com presença registrada.';
      }
    }
  }
  const movedIds = new Set(
    changes.filter((change) => change.kind === 'MOVED' || change.kind === 'REPLACED').map((change) => change.event.id),
  );
  const moved = registrations.filter((event) => movedIds.has(event.id));
  if (moved.length) {
    const commitments = await tx.event.findMany({
      where: {
        AND: [PUBLIC_EVENT_WHERE, activeParents, currentUserAssociatedEventWhere(personId, userId, now)],
        OR: moved.map((event) => ({ startDate: { lt: event.endDate }, endDate: { gt: event.startDate } })),
      },
      select: sessionSelect,
    });
    for (const change of changes) {
      const source = moved.find((event) => event.id === change.event.id);
      if (!source) continue;
      change.conflicts = commitments.filter((other) => other.id !== source.id && overlaps(source, other)).map(session);
    }
  }
  return changes;
}

export async function requireChange(
  tx: Prisma.TransactionClient,
  personId: string,
  eventId: string,
  majorEventId: string | null,
  now: Date,
) {
  const change = (await scheduleChanges(tx, personId, now)).find((item) => item.event.id === eventId);
  if (!change?.confirmed || change.restriction || (change.majorEventId ?? null) !== majorEventId) {
    throw new BadRequestException('Esta troca não está disponível. Atualize o Meu dia.');
  }
  return change;
}

export function switchReview(
  leaving: ScheduleSession[],
  joining: ScheduleSession[],
  ranked: boolean,
  state: unknown,
): ScheduleSwitchReview {
  if (!leaving.length || !joining.length) {
    throw new BadRequestException('Escolha uma nova atividade com vaga antes de trocar.');
  }
  const revision = createHash('sha256').update(JSON.stringify({ leaving, joining, ranked, state })).digest('hex');
  return { leaving, joining, ranked, revision };
}

export function checkReview(review: ScheduleSwitchReview, revision?: string | null) {
  const agent = userMcpWriteExecution.getStore();
  if (agent && agent.reviewMetadata?.['approvalMode'] !== 'REVIEW') {
    throw new BadRequestException('A troca de vagas exige sua confirmação. Revise a troca no Meu dia.');
  }
  if (revision !== review.revision) {
    throw new ConflictException('A programação ou as vagas mudaram. Revise a troca novamente.');
  }
}
