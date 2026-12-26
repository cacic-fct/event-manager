import { ConflictException, ForbiddenException } from '@nestjs/common';
import { activeParents } from '../current-user/recovery/changes';
import { PUBLIC_REGULAR_EVENT_WHERE } from '../public-events/models';
import { EventCancellationResolver } from './event-cancellation.resolver';
import { cancellationPlan } from './event-cancellation';
const { jest } = import.meta;

function fixture() {
  const common = {
    eventGroupId: null,
    majorEventId: null,
    audience: 'PUBLIC',
    type: 'OTHER',
    startDate: new Date('2099-05-01T12:00Z'),
    endDate: new Date('2099-05-01T13:00Z'),
    majorEventSelections: [],
    attendances: [],
    publicationState: 'PUBLISHED',
  };
  const source = {
    ...common,
    id: 'source',
    name: 'Oficina',
    subscriptions: [4, 2, 1, 3].map((n) => ({
      id: 'seat-' + n,
      personId: 'p' + n,
      createdAt: new Date(n),
      imageLicenseAgreementAccepted: n !== 2,
    })),
  };
  const destination = {
    ...common,
    id: 'target',
    name: 'Outra oficina',
    allowSubscription: true,
    slots: 1,
    formLinks: [],
    requiresImageLicenseAgreement: true,
    audienceInvitations: [],
    subscriptions: [],
  };
  const tx = {
    event: {
      findFirst: jest.fn().mockImplementation(({ where }) => (where.id === 'source' ? source : destination)),
      findMany: jest.fn().mockResolvedValue([
        {
          subscriptions: [{ personId: 'p1' }],
          lecturers: [],
          attendanceCollectors: [],
        },
      ]),
      update: jest.fn(),
    },
    eventCancellationParticipant: { createMany: jest.fn() },
    majorEvent: { findFirstOrThrow: jest.fn() },
    eventScheduleDeliveryOutbox: { create: jest.fn() },
    majorEventSubscription: { findMany: jest.fn(), updateMany: jest.fn() },
    eventSubscription: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    majorEventSubscriptionEventSelection: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  };
  const prisma = { ...tx, $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) => fn(tx)) };
  const policy = { assertPermissions: jest.fn() };
  const frozen = { forTransaction: jest.fn().mockReturnValue({ assertEventMutable: jest.fn() }) };
  const audit = { record: jest.fn() };
  const effects = { syncEvents: jest.fn(), requestScheduleNoticeFlush: jest.fn() };
  const tickets = { forEvents: jest.fn() };
  const resolver = new EventCancellationResolver(
    prisma as never,
    policy as never,
    frozen as never,
    { assertEventDeleteAllowed: jest.fn() } as never,
    audit as never,
    { refresh: jest.fn() } as never,
    { refreshForEventPersons: jest.fn() } as never,
    tickets as never,
    { archiveResponsesForSubscriptionScope: jest.fn().mockResolvedValue([]), emitResultsDeltas: jest.fn() } as never,
    effects as never,
  );
  return { resolver, tx, policy, destination, source, audit, effects, tickets };
}

describe('canceling an activity', () => {
  it('moves only eligible seats in original registration order and audits in the same transaction', async () => {
    const { resolver, tx, audit, effects, tickets } = fixture();
    const context = { req: { user: { sub: 'organizer' } } } as never;
    const plan = await resolver.previewEventCancellation(context, 'source', 'target');
    expect(plan).toMatchObject({
      total: 4,
      moving: 1,
      blocked: [
        { reason: 'Conflito de horário', count: 1 },
        { reason: 'Aceite de imagem pendente', count: 1 },
        { reason: 'Sem vagas', count: 1 },
      ],
    });
    expect(JSON.stringify(plan)).not.toContain('seat-');
    expect(tx.event.update).not.toHaveBeenCalled();
    await resolver.cancelEvent(context, 'source', plan.revision, 'target');
    expect(tx.eventSubscription.updateMany).toHaveBeenCalledWith({
      where: { eventId: 'source', id: { in: ['seat-3'] }, deletedAt: null },
      data: expect.objectContaining({ replacedEventId: 'source', eventId: 'target' }),
    });
    expect(tickets.forEvents).toHaveBeenCalledWith(tx, ['source', 'target'], 'p3');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { sub: 'organizer' },
        entityId: 'seat-3',
        after: { eventId: 'target', personId: 'p3' },
      }),
      tx,
    );
    expect(tx.event.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ replacementEventId: 'target', canceledAt: expect.any(Date) }),
      }),
    );
    expect(effects.requestScheduleNoticeFlush).toHaveBeenCalled();
    expect(tx.eventScheduleDeliveryOutbox.create).toHaveBeenCalledWith({
      data: {
        eventId: 'source',
        revision: expect.any(Date),
        canceled: true,
        recipientSnapshot: true,
        projectionEventIds: ['source', 'target'],
        formIds: [],
      },
    });
  });

  it('does not change the source when the reviewed capacity is stale or transfer permissions are denied', async () => {
    const { resolver, tx, policy, destination } = fixture();
    const plan = await resolver.previewEventCancellation({}, 'source', 'target');
    destination.slots = 0;
    await expect(resolver.cancelEvent({}, 'source', plan.revision, 'target')).rejects.toThrow(ConflictException);
    policy.assertPermissions.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ForbiddenException());
    await expect(resolver.cancelEvent({}, 'source', plan.revision, 'target')).rejects.toThrow(ForbiddenException);
    expect(tx.eventSubscription.updateMany).not.toHaveBeenCalled();
    expect(tx.event.update).not.toHaveBeenCalled();
  });

  it('keeps ranked allocations for participant choice and blocks an incompatible price tier', async () => {
    const { tx, destination, source } = fixture();
    Object.assign(destination, { majorEventId: 'major', slots: 5, requiresImageLicenseAgreement: false });
    Object.assign(source, {
      majorEventId: 'major',
      majorEventSelections: source.subscriptions.map((item) => ({
        id: 'choice-' + item.id,
        createdAt: item.createdAt,
        subscription: {
          id: 'sub-' + item.id,
          personId: item.personId,
          majorEventId: 'major',
          subscriptionStatus: 'CONFIRMED',
          paymentTier: item.personId === 'p3' ? 'restricted' : 'open',
          subscriptionFlow: item.personId === 'p4' ? 'RANKED_VOTING' : 'REGULAR',
        },
      })),
    });
    const majorEvent = {
      findFirstOrThrow: jest.fn().mockResolvedValue({
        id: 'major',
        isPaymentRequired: true,
        majorEventPrices: [
          {
            tiers: [
              { name: 'open' },
              { name: 'restricted', restrictEventSelection: true, allowedEventIds: ['source'] },
            ],
          },
        ],
      }),
    };
    tx.event.findMany.mockResolvedValueOnce([source, destination]);
    const plan = await cancellationPlan({ ...tx, majorEvent } as never, source.id, destination.id);
    expect(plan.moving.map((item) => item.personId)).toEqual(['p2']);
    expect(plan.preview.blocked).toContainEqual({ reason: 'A vaga por preferência exige confirmação', count: 1 });
    expect(plan.preview.blocked).toContainEqual({ reason: 'Faixa de pagamento incompatível', count: 1 });
  });

  it('supports cancellation without a replacement, rejects self-replacement and incompatible groups', async () => {
    const { tx, destination } = fixture();
    const plan = await cancellationPlan(tx as never, 'source');
    expect(plan.preview).toMatchObject({ total: 4, moving: 0 });
    await expect(cancellationPlan(tx as never, 'source', 'source')).rejects.toThrow('outro evento');
    Object.assign(destination, { eventGroupId: 'different' });
    await expect(cancellationPlan(tx as never, 'source', 'target')).rejects.toThrow('mesmo grupo');
  });

  it('keeps cancellation history for automatic participants without a seat or selection', async () => {
    const { resolver, tx, source } = fixture();
    Object.assign(source, { autoSubscribe: true, majorEventId: 'major' });
    tx.majorEvent.findFirstOrThrow.mockResolvedValue({
      isPaymentRequired: true,
      majorEventPrices: [
        {
          tiers: [
            { name: 'open' },
            { name: 'allowed', restrictEventSelection: true, allowedEventIds: ['source'] },
            { name: 'excluded', restrictEventSelection: true, allowedEventIds: ['different-activity'] },
          ],
        },
      ],
    });
    tx.majorEventSubscription.findMany.mockResolvedValue([
      { personId: 'automatic', paymentTier: 'allowed' },
      { personId: 'excluded', paymentTier: 'excluded' },
      { personId: 'unrestricted', paymentTier: 'open' },
    ]);

    const plan = await resolver.previewEventCancellation({}, 'source');
    expect(plan).toMatchObject({ total: 6, moving: 0, blocked: [{ reason: 'Sem substituto', count: 6 }] });
    expect(tx.majorEventSubscription.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          majorEventId: 'major',
          personId: { notIn: expect.arrayContaining(['p1', 'p2', 'p3', 'p4']) },
          subscriptionStatus: { in: ['WAITING_RECEIPT_UPLOAD', 'RECEIPT_UNDER_REVIEW', 'CONFIRMED'] },
        }),
      }),
    );
    await resolver.cancelEvent({}, 'source', plan.revision);
    expect(tx.majorEventSubscription.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ personId: { in: ['p4', 'p2', 'p1', 'p3', 'automatic', 'unrestricted'] } }),
        data: { canceledEventIds: { push: 'source' } },
      }),
    );
    expect(tx.eventCancellationParticipant.createMany).toHaveBeenCalledWith({
      data: ['p4', 'p2', 'p1', 'p3', 'automatic', 'unrestricted'].map((personId) => ({ eventId: 'source', personId })),
    });
    expect(tx.eventSubscription.updateMany).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'counts eligible automatic participants in an inherited group (source automatic: %s)',
    async (autoSubscribe) => {
      const { tx, source } = fixture();
      Object.assign(source, {
        autoSubscribe,
        eventGroupId: 'group',
        eventGroup: { majorEventId: 'major' },
        subscriptionEndDate: new Date('2000-01-01'),
      });
      const sibling = { id: 'sibling', eventGroupId: 'group', autoSubscribe: !autoSubscribe };
      tx.event.findMany.mockResolvedValueOnce([source, sibling]).mockResolvedValueOnce([source, sibling]);
      tx.majorEvent.findFirstOrThrow.mockResolvedValue({
        isPaymentRequired: true,
        majorEventPrices: [
          {
            tiers: [
              { name: 'allowed', restrictEventSelection: true, allowedEventIds: ['source', 'sibling'] },
              { name: 'partial', restrictEventSelection: true, allowedEventIds: ['source'] },
              { name: 'open' },
            ],
          },
        ],
      });
      tx.majorEventSubscription.findMany.mockResolvedValue([
        { personId: 'automatic', paymentTier: 'allowed' },
        { personId: 'excluded', paymentTier: 'partial' },
        { personId: 'unrestricted', paymentTier: 'open' },
      ]);

      const plan = await cancellationPlan(tx as never, source.id);

      expect(plan.preview.total).toBe(autoSubscribe ? 6 : 5);
      expect(plan.participantIds).toContain('automatic');
      expect(plan.participantIds).not.toContain('excluded');
      expect(plan.participantIds.includes('unrestricted')).toBe(autoSubscribe);
      expect(tx.event.findMany).toHaveBeenCalledWith({
        where: {
          eventGroupId: 'group',
          AND: [
            activeParents,
            PUBLIC_REGULAR_EVENT_WHERE,
            { OR: [{ majorEventId: 'major' }, { eventGroup: { majorEventId: 'major', deletedAt: null } }] },
          ],
        },
        select: { id: true, eventGroupId: true, autoSubscribe: true },
      });
    },
  );
});

it('overrides only capacity and binds the override to the reviewed plan', async () => {
  const { resolver, destination } = fixture();
  destination.slots = 0;
  const regular = await resolver.previewEventCancellation({}, 'source', 'target');
  const forced = await resolver.previewEventCancellation({}, 'source', 'target', true);
  expect(regular.moving).toBe(0);
  expect(forced.moving).toBe(2);
  expect(forced.blocked.map((item) => item.reason)).toEqual(['Conflito de horário', 'Aceite de imagem pendente']);
  await expect(resolver.cancelEvent({}, 'source', regular.revision, 'target', true)).rejects.toThrow(ConflictException);
});

it('archives without a replacement and preserves registrations', async () => {
  const { resolver, tx } = fixture();
  const plan = await resolver.previewEventCancellation({}, 'source');
  await resolver.cancelEvent({}, 'source', plan.revision);
  expect(tx.eventSubscription.updateMany).not.toHaveBeenCalled();
  expect(tx.event.update).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ canceledAt: expect.any(Date), replacementEventId: null }),
    }),
  );
});
