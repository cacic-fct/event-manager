import { ConflictException } from '@nestjs/common';
import { Permission } from '@cacic-fct/shared-permissions';
import { ScheduleRecoveryResolver } from './resolver';

const { jest } = import.meta;
const now = new Date('2032-06-04T15:00:00Z');
const hour = (offset: number) => new Date(+now + offset * 3_600_000);

function fixture(kind: 'seat' | 'selection' | 'snapshot' = 'seat') {
  const person = { id: 'participant' };
  const actor = { sub: 'account' };
  const users = {
    getAuthenticatedUser: jest.fn().mockReturnValue(actor),
    resolveCurrentUserContext: jest.fn().mockResolvedValue({ person }),
    requireCurrentPerson: jest.fn().mockResolvedValue(person),
  };
  const majorEvent = kind === 'seat' ? null : { id: 'major', publicationState: 'PUBLISHED' };
  const seat = { id: 'seat', createdAt: hour(-3), reviewedScheduleRevision: null };
  const participant = { reviewedRevision: null };
  const event = {
    id: 'session',
    name: 'Atividade',
    type: 'OTHER',
    startDate: hour(6),
    endDate: hour(7),
    locationName: 'Sala nova',
    deletedAt: kind === 'snapshot' ? hour(-1) : null,
    canceledAt: kind === 'snapshot' ? hour(-1) : null,
    publicationState: 'PUBLISHED',
    isPubliclyListed: true,
    eventGroupId: null,
    majorEventId: majorEvent?.id ?? null,
    majorEvent,
    subscriptions: kind === 'seat' ? [seat] : [],
    cancellationParticipants: kind === 'snapshot' ? [participant] : [],
    majorEventSelections:
      kind === 'selection'
        ? [
            {
              id: 'selection',
              createdAt: hour(-3),
              subscription: { majorEventId: 'major', subscriptionStatus: 'WAITING_RECEIPT_UPLOAD' },
            },
          ]
        : [],
  };
  const tx = {
    $executeRaw: jest.fn(),
    event: {
      findMany: jest.fn().mockResolvedValue([event]),
      findFirstOrThrow: jest.fn().mockResolvedValue(event),
    },
    auditLogEntry: {
      findMany: jest.fn().mockResolvedValue([
        {
          entityId: event.id,
          firstRecordedAt: hour(-1),
          changedFields: ['locationName'],
          before: { locationName: 'Sala antiga' },
        },
      ]),
    },
    eventSubscription: {
      findFirstOrThrow: jest.fn().mockResolvedValue({ id: seat.id }),
      findMany: jest.fn().mockResolvedValue([{ id: seat.id, event: { ...event, attendances: [] } }]),
      update: jest.fn(),
    },
    eventCancellationParticipant: { update: jest.fn() },
    majorEventSubscription: { findFirstOrThrow: jest.fn().mockResolvedValue({ id: 'registration' }) },
    majorEventSubscriptionEventSelection: { updateMany: jest.fn() },
  };
  const prisma = { ...tx, $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)) };
  const audit = { record: jest.fn() };
  const resolver = new ScheduleRecoveryResolver(prisma as never, users as never, audit as never);
  return { resolver, tx, users, audit, person, actor, event, seat, participant };
}

describe('ScheduleRecoveryResolver', () => {
  beforeEach(() => jest.useFakeTimers({ now }));
  afterEach(() => jest.useRealTimers());

  it('does not run a participant query for an account without a linked person', async () => {
    const { resolver, tx, users, actor } = fixture();
    users.resolveCurrentUserContext.mockResolvedValue({ person: null });
    await expect(resolver.currentUserScheduleChanges({})).resolves.toEqual([]);
    expect(users.resolveCurrentUserContext).toHaveBeenCalledWith(actor, false, { requestContext: {} });
    expect(tx.event.findMany).not.toHaveBeenCalled();
  });

  it('binds a location acknowledgement and its audit to the active seat and skips a duplicate submission', async () => {
    const { resolver, tx, actor, person, audit, event, seat } = fixture();
    const [notice] = await resolver.currentUserScheduleChanges({});
    expect(notice).toMatchObject({ kind: 'LOCATION', previousLocation: 'Sala antiga', reviewed: false });
    await resolver.acknowledgeScheduleChange({}, event.id, notice.revision);
    expect(tx.eventSubscription.findFirstOrThrow).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { personId: person.id, eventId: event.id, deletedAt: null },
      }),
    );
    expect(tx.eventSubscription.update).toHaveBeenCalledWith({
      where: { id: seat.id },
      data: { reviewedScheduleAt: now, reviewedScheduleRevision: notice.revision },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actor,
        entityId: seat.id,
        entityType: 'EVENT_SUBSCRIPTION',
        scope: expect.objectContaining({ eventId: event.id, permission: Permission.Subscription.Update }),
        squashWindowMs: 0,
      }),
      tx,
    );
    Object.assign(seat, { reviewedScheduleRevision: notice.revision });
    await expect(resolver.acknowledgeScheduleChange({}, event.id, notice.revision)).resolves.toBe(true);
    expect(tx.eventSubscription.update).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledTimes(1);
  });

  it('acknowledges only the pending choice in this registration without confirming or allocating a seat', async () => {
    const { resolver, tx, actor, person, audit, event } = fixture('selection');
    const [notice] = await resolver.currentUserScheduleChanges({});
    expect(notice).toMatchObject({ confirmed: false, majorEventId: 'major' });
    await expect(resolver.scheduleAlternatives({}, event.id, 'major')).rejects.toThrow('não está disponível');
    await resolver.acknowledgeScheduleChange({}, event.id, notice.revision);
    expect(tx.majorEventSubscription.findFirstOrThrow).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { personId: person.id, majorEventId: 'major', deletedAt: null },
      }),
    );
    expect(tx.majorEventSubscriptionEventSelection.updateMany).toHaveBeenCalledWith({
      where: { eventId: event.id, subscriptionId: 'registration', deletedAt: null },
      data: { reviewedScheduleAt: now, reviewedScheduleRevision: notice.revision },
    });
    expect(tx.eventSubscription.update).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actor,
        entityType: 'MAJOR_EVENT_SUBSCRIPTION',
        entityId: 'registration',
        scope: { majorEventId: 'major', eventId: event.id, permission: Permission.Subscription.Update },
      }),
      tx,
    );
  });

  it('checks a cancellation again under the event lock and audits only the current snapshot', async () => {
    const { resolver, tx, person, actor, event, audit } = fixture('snapshot');
    const [previous] = await resolver.currentUserScheduleChanges({});
    event.name = 'Atividade atualizada';
    await expect(resolver.acknowledgeScheduleChange({}, event.id, previous.revision)).rejects.toThrow(
      ConflictException,
    );
    expect(tx.eventCancellationParticipant.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    const [current] = await resolver.currentUserScheduleChanges({});
    await resolver.acknowledgeScheduleChange({}, event.id, current.revision);
    expect(tx.$executeRaw.mock.invocationCallOrder[1]).toBeLessThan(tx.event.findMany.mock.invocationCallOrder[3]);
    expect(tx.eventCancellationParticipant.update).toHaveBeenCalledWith({
      where: { eventId_personId: { eventId: event.id, personId: person.id } },
      data: { reviewedAt: now, reviewedRevision: current.revision },
    });
    expect(tx.eventSubscription.update).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actor,
        entityId: event.id,
        entityType: 'EVENT',
        before: { scheduleReviewed: false },
        after: { scheduleReviewed: true },
      }),
      tx,
    );
  });

  it('presents all sessions of one alternative and refuses a stale choice once a sibling fills', async () => {
    const { resolver, tx, event } = fixture();
    const group = [8, 9].map((start) => ({
      ...event,
      id: 'activity-' + start,
      startDate: hour(start),
      endDate: hour(start + 1),
      eventGroupId: 'group',
      eventGroup: { name: 'Curso em duas partes', updatedAt: hour(-1) },
      slots: 1,
      _count: { subscriptions: 0 },
    }));
    function loadCandidates() {
      tx.event.findMany.mockResolvedValueOnce([event]).mockResolvedValueOnce([]).mockResolvedValueOnce(group);
    }
    loadCandidates();
    expect(await resolver.scheduleAlternatives({}, event.id)).toMatchObject([
      {
        name: 'Curso em duas partes',
        events: [{ id: 'activity-8' }, { id: 'activity-9' }],
      },
    ]);
    loadCandidates();
    expect(await resolver.reviewStandaloneSwitch({}, event.id, 'activity-9')).toMatchObject({
      leaving: [{ id: event.id }],
      joining: [{ id: 'activity-8' }, { id: 'activity-9' }],
      ranked: false,
    });
    group[0]._count.subscriptions = 1;
    loadCandidates();
    await expect(resolver.reviewStandaloneSwitch({}, event.id, 'activity-9')).rejects.toThrow(
      'não está mais disponível',
    );
    expect(tx.eventSubscription.update).not.toHaveBeenCalled();
  });
});
