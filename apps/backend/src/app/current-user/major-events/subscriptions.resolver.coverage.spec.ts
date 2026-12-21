import { BadRequestException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AuditLogEntityType, AuditLogOperation, Prisma, SubscriptionStatus } from '@prisma/client';
import { publicFixtureDateFromNow } from '@cacic-fct/event-manager-public-testing';
import { buildSchema, graphql, type GraphQLResolveInfo } from 'graphql';
import {
  CurrentUserMajorEventSubscriptionsResolver,
  majorEventIncludesEventRegistration,
} from './subscriptions.resolver';
import {
  createPublicEventRecord,
  createPublicMajorEventRecord,
} from '../../public-events/testing/public-event-record.fixtures';
import { CurrentUserMajorEventSubscriptionService } from './subscription.service';
import { RATE_LIMIT_METADATA_KEY } from '../../rate-limit/rate-limit.decorator';
import { RATE_LIMIT_POLICIES } from '../../rate-limit/rate-limit.policies';
import { RateLimitGuard } from '../../rate-limit/rate-limit.guard';
const { jest } = import.meta;

describe('CurrentUserMajorEventSubscriptionsResolver', () => {
  it('declares the mutation rate-limit guard and resource identity metadata', () => {
    const handler = CurrentUserMajorEventSubscriptionsResolver.prototype.upsertCurrentUserMajorEventSubscription;

    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([RateLimitGuard]);
    expect(Reflect.getMetadata(RATE_LIMIT_METADATA_KEY, handler)).toEqual({
      policy: RATE_LIMIT_POLICIES.majorEventSubscription,
      resources: [{ source: 'args', path: 'input.majorEventId' }],
    });
  });

  it('returns no subscriptions or feed items when the authenticated user has no local person projection', async () => {
    const harness = createHarness();
    harness.currentUserContext.resolveCurrentUserContext.mockResolvedValue({ person: null });

    await expect(harness.resolver.currentUserMajorEventSubscriptions({ req: {} } as never)).resolves.toEqual([]);
    await expect(harness.resolver.currentUserMajorEventFeed({ req: {} } as never)).resolves.toEqual([]);
    await expect(
      harness.resolver.currentUserMajorEventSubscription('major-1', { req: {} } as never),
    ).resolves.toBeNull();

    expect(harness.publicEvents.hasPaymentInfoTable).not.toHaveBeenCalled();
    expect(harness.prisma.majorEventSubscription.findMany).not.toHaveBeenCalled();
    expect(harness.prisma.majorEventSubscription.findFirst).not.toHaveBeenCalled();
  });

  it('maps the current-user major-event subscription list without adding private persistence fields', async () => {
    const harness = createHarness();
    const event = eventRecord('event-1');
    const majorEvent = majorEventRecord();
    const publicMajorEvent = { id: 'major-1', name: 'Major event' };
    const subscription = subscriptionRecord(majorEvent);
    harness.currentUserContext.resolveCurrentUserContext.mockResolvedValue({ person: { id: 'person-1' } });
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(true);
    harness.prisma.majorEventSubscription.findMany.mockResolvedValue([subscription]);
    harness.majorEventSubscriptions.getSelectedEventsByMajorEvent.mockResolvedValue(new Map([['major-1', [event]]]));
    harness.mapper.mapPublicMajorEvent.mockReturnValue(publicMajorEvent);

    await expect(harness.resolver.currentUserMajorEventSubscriptions({ req: {} } as never)).resolves.toEqual([
      {
        id: 'subscription-1',
        majorEventId: 'major-1',
        majorEvent: publicMajorEvent,
        subscriptionStatus: SubscriptionStatus.WAITING_RECEIPT_UPLOAD,
        amountPaid: 2500,
        paymentDate: subscription.paymentDate,
        paymentTier: 'student',
        imageLicenseAgreementAccepted: false,
        selectedEvents: [event],
        notSubscribedEvents: [],
      },
    ]);

    expect(harness.publicEvents.getMajorEventSubscriptionSelect).toHaveBeenCalledWith(true);
    expect(harness.majorEventSubscriptions.getSelectedEventsByMajorEvent).toHaveBeenCalledWith('person-1', ['major-1']);
  });

  it('returns an empty list when the person has no active major-event subscriptions', async () => {
    const harness = createHarness();
    harness.currentUserContext.resolveCurrentUserContext.mockResolvedValue({ person: { id: 'person-1' } });
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.prisma.majorEventSubscription.findMany.mockResolvedValue([]);

    await expect(harness.resolver.currentUserMajorEventSubscriptions({ request: {} } as never)).resolves.toEqual([]);

    expect(harness.majorEventSubscriptions.getSelectedEventsByMajorEvent).not.toHaveBeenCalled();
  });

  it('delegates the current-user major-event feed with the person id and schema capability flag', async () => {
    const harness = createHarness();
    const feed = [{ id: 'major-1', majorEventId: 'major-1', selectedEvents: [], notSubscribedEvents: [] }];
    harness.currentUserContext.resolveCurrentUserContext.mockResolvedValue({ person: { id: 'person-1' } });
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.majorEventSubscriptions.getCurrentUserMajorEventFeedItems.mockResolvedValue(feed);

    await expect(harness.resolver.currentUserMajorEventFeed({ req: {} } as never)).resolves.toBe(feed);

    expect(harness.majorEventSubscriptions.getCurrentUserMajorEventFeedItems).toHaveBeenCalledWith('person-1', false, {
      includeSelectedEvents: true,
    });
  });

  it('passes through an empty major-event ID so the feed stays scoped', async () => {
    const harness = createHarness();
    harness.currentUserContext.resolveCurrentUserContext.mockResolvedValue({ person: { id: 'person-1' } });

    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);

    await harness.resolver.currentUserMajorEventFeed({}, undefined, '');

    expect(harness.majorEventSubscriptions.getCurrentUserMajorEventFeedItems).toHaveBeenCalledWith('person-1', false, {
      includeSelectedEvents: true,
      majorEventId: '',
    });
  });

  it('skips payment capability and selected-activity reads for the participation list query', async () => {
    const harness = createHarness();
    harness.currentUserContext.resolveCurrentUserContext.mockResolvedValue({ person: { id: 'person-1' } });
    harness.majorEventSubscriptions.getCurrentUserMajorEventFeedItems.mockResolvedValue([]);
    const result = await graphql({
      schema: buildSchema('type Query { feed: [Item!]! } type Item { id: ID! }'),
      source: '{ feed { id } }',
      rootValue: {
        feed: (_args: unknown, _context: unknown, info: GraphQLResolveInfo) =>
          harness.resolver.currentUserMajorEventFeed({ req: {} } as never, info),
      },
    });

    expect(result.errors).toBeUndefined();
    expect(harness.publicEvents.hasPaymentInfoTable).not.toHaveBeenCalled();
    expect(harness.majorEventSubscriptions.getCurrentUserMajorEventFeedItems).toHaveBeenCalledWith('person-1', false, {
      includeSelectedEvents: false,
    });
  });

  it('maps a current-user major-event subscription and selected-event projections', async () => {
    const harness = createHarness();
    const majorEvent = majorEventRecord();
    const subscription = subscriptionRecord(majorEvent);
    const selectedEvents = [eventRecord('event-1')];
    const notSubscribedEvents = [eventRecord('event-2')];
    const publicMajorEvent = { id: 'major-1', name: 'Major event' };
    harness.currentUserContext.resolveCurrentUserContext.mockResolvedValue({ person: { id: 'person-1' } });
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.prisma.majorEventSubscription.findFirst.mockResolvedValue(subscription);
    harness.majorEventSubscriptions.getMajorEventSubscriptionEvents.mockResolvedValue({
      selectedEvents,
      notSubscribedEvents,
    });
    harness.mapper.mapPublicMajorEvent.mockReturnValue(publicMajorEvent);

    await expect(
      harness.resolver.currentUserMajorEventSubscription('major-1', { request: {} } as never),
    ).resolves.toEqual({
      id: 'subscription-1',
      majorEventId: 'major-1',
      majorEvent: publicMajorEvent,
      subscriptionStatus: SubscriptionStatus.WAITING_RECEIPT_UPLOAD,
      amountPaid: 2500,
      paymentDate: subscription.paymentDate,
      paymentTier: 'student',
      imageLicenseAgreementAccepted: false,
      selectedEvents,
      notSubscribedEvents,
    });

    expect(harness.majorEventSubscriptions.getMajorEventSubscriptionEvents).toHaveBeenCalledWith('person-1', 'major-1');
  });

  it('does not build an activity program for a subscription query that only needs its status', async () => {
    const harness = createHarness();
    harness.currentUserContext.resolveCurrentUserContext.mockResolvedValue({ person: { id: 'person-1' } });
    harness.prisma.majorEventSubscription.findFirst.mockResolvedValue(subscriptionRecord(majorEventRecord()));
    const result = await graphql({
      schema: buildSchema('type Query { subscription: Subscription } type Subscription { id: ID! }'),
      source: '{ subscription { id } }',
      rootValue: {
        subscription: (_args: unknown, _context: unknown, info: GraphQLResolveInfo) =>
          harness.resolver.currentUserMajorEventSubscription('major-1', {}, info),
      },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data?.subscription).toEqual({ id: 'subscription-1' });
    expect(harness.majorEventSubscriptions.getMajorEventSubscriptionEvents).not.toHaveBeenCalled();
    expect(harness.publicEvents.hasPaymentInfoTable).not.toHaveBeenCalled();
  });

  it('returns null for a public major event with no current-user subscription', async () => {
    const harness = createHarness();
    harness.currentUserContext.resolveCurrentUserContext.mockResolvedValue({ person: { id: 'person-1' } });
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.prisma.majorEventSubscription.findFirst.mockResolvedValue(null);
    harness.publicEvents.requirePublicMajorEvent.mockResolvedValue({ id: 'major-1' });

    await expect(
      harness.resolver.currentUserMajorEventSubscription('major-1', { req: {} } as never),
    ).resolves.toBeNull();

    expect(harness.publicEvents.requirePublicMajorEvent).toHaveBeenCalledWith('major-1');
  });

  it('propagates current-user query failures without leaking a fallback subscription', async () => {
    const harness = createHarness();
    const failure = new Error('Major-event query failed.');
    harness.currentUserContext.resolveCurrentUserContext.mockRejectedValue(failure);

    await expect(harness.resolver.currentUserMajorEventFeed({ req: {} } as never)).rejects.toBe(failure);
  });

  it('rejects a regular upsert with no selected events before mutating persistence', async () => {
    const harness = createHarness();
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEventRecord());
    harness.majorEventSubscriptions.normalizeSelectedEventIds.mockReturnValue([]);

    await expect(
      harness.resolver.upsertCurrentUserMajorEventSubscription({ majorEventId: 'major-1', selectedEventIds: [] }, {
        req: {},
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(harness.frozenResources.assertMajorEventMutable).toHaveBeenCalledWith('major-1', harness.user, 'edit');
    expect(harness.prisma.majorEvent.findFirst).toHaveBeenCalled();
    expect(harness.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('defaults omitted event-registration permissions to enabled for existing tiers', () => {
    expect(
      majorEventIncludesEventRegistration(
        {
          isPaymentRequired: true,
          majorEventPrices: [{ tiers: [{ name: 'Comunidade', includesSportsRegistration: false }] }],
        },
        'comunidade',
      ),
    ).toBe(true);
  });

  it.each([
    { selectedEventIds: ['event-1'] },
    { selectedEventIds: [], desiredCourses: 1 },
    { selectedEventIds: [], desiredLectures: 1 },
    { selectedEventIds: [], desiredUncategorized: 1 },
  ])('rejects activity selections or counts for an event-disabled tier: %j', async (selection) => {
    const harness = createHarness();
    const majorEvent = majorEventRecord({
      isPaymentRequired: true,
      majorEventPrices: [
        {
          id: 'price-1',
          type: 'TIERED',
          tiers: [
            {
              id: 'tier-sports',
              name: 'Somente torneio',
              value: 5000,
              includesSportsRegistration: true,
              includesEventRegistration: false,
            },
          ],
        },
      ],
    });
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEvent);
    harness.majorEventSubscriptions.resolveSelfServicePayment.mockReturnValue({
      amountPaid: 5000,
      paymentTier: 'Somente torneio',
    });

    await expect(
      harness.resolver.upsertCurrentUserMajorEventSubscription(
        { majorEventId: 'major-1', ...selection, paymentTier: 'Somente torneio' },
        { req: {} } as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(harness.prisma.event.findMany).not.toHaveBeenCalled();
    expect(harness.prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'allows eventless registration with sports permission %s and skips automatic events',
    async (includesSportsRegistration) => {
      const harness = createHarness();
      const majorEvent = majorEventRecord({
        isPaymentRequired: true,
        majorEventPrices: [
          {
            id: 'price-1',
            type: 'TIERED',
            tiers: [
              {
                id: 'tier-sports',
                name: 'Somente torneio',
                value: 5000,
                includesSportsRegistration,
                includesEventRegistration: false,
              },
            ],
          },
        ],
      });
      const updatedSubscription = {
        ...subscriptionRecord(majorEvent),
        subscriptionStatus: SubscriptionStatus.WAITING_RECEIPT_UPLOAD,
        amountPaid: 5000,
        paymentTier: 'Somente torneio',
      };
      const tx = createUpsertTransaction(majorEvent, eventRecord('auto-event'), updatedSubscription);
      harness.currentUserContext.requireCurrentPerson.mockResolvedValue({ id: 'person-1' });
      harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
      harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEvent);
      harness.majorEventSubscriptions.resolveSelfServicePayment.mockReturnValue({
        amountPaid: 5000,
        paymentTier: 'Somente torneio',
      });
      harness.prisma.$transaction.mockImplementation((operation: (transaction: unknown) => Promise<unknown>) =>
        operation(tx),
      );
      harness.mapper.mapPublicMajorEvent.mockReturnValue({ id: 'major-1', name: 'Major event' });

      await expect(
        harness.resolver.upsertCurrentUserMajorEventSubscription(
          { majorEventId: 'major-1', selectedEventIds: [], paymentTier: 'Somente torneio' },
          { req: {} } as never,
        ),
      ).resolves.toEqual(
        expect.objectContaining({
          paymentTier: 'Somente torneio',
          selectedEvents: [],
        }),
      );

      expect(harness.prisma.event.findMany).not.toHaveBeenCalled();
      expect(tx.event.findMany).not.toHaveBeenCalled();
      expect(harness.majorEventSubscriptions.ensureMajorEventEventLimits).not.toHaveBeenCalled();
      expect(harness.majorEventSubscriptions.ensureMajorEventScheduleHasNoConflicts).not.toHaveBeenCalled();
      expect(harness.majorEventSubscriptions.ensureEventGroupsAreFullySelected).not.toHaveBeenCalled();
      expect(harness.eventForms.submitSubscriptionFlowResponses).toHaveBeenCalledWith(
        tx,
        'person-1',
        undefined,
        expect.objectContaining({ selectedEventIds: new Set() }),
        harness.user,
      );
    },
  );

  it('confirms a zero-valued tier and passes its authoritative amount to status resolution', async () => {
    const harness = createHarness();
    const majorEvent = majorEventRecord({
      isPaymentRequired: true,
      majorEventPrices: [
        {
          id: 'price-1',
          type: 'TIERED',
          tiers: [
            {
              id: 'tier-free',
              name: 'Participação',
              value: 0,
              includesSportsRegistration: false,
              includesEventRegistration: false,
            },
          ],
        },
      ],
    });
    const updatedSubscription = subscriptionRecord(majorEvent, {
      subscriptionStatus: SubscriptionStatus.CONFIRMED,
      amountPaid: 0,
      paymentTier: 'Participação',
    });
    const tx = createUpsertTransaction(majorEvent, eventRecord('unused-event'), updatedSubscription);
    harness.currentUserContext.requireCurrentPerson.mockResolvedValue({ id: 'person-1' });
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEvent);
    harness.majorEventSubscriptions.resolveSelfServicePayment.mockReturnValue({
      amountPaid: 0,
      paymentTier: 'Participação',
    });
    harness.majorEventSubscriptions.resolveNextSubscriptionStatus.mockReturnValue(SubscriptionStatus.CONFIRMED);
    harness.prisma.$transaction.mockImplementation((operation: (transaction: unknown) => Promise<unknown>) =>
      operation(tx),
    );
    harness.mapper.mapPublicMajorEvent.mockReturnValue({ id: 'major-1', name: 'Major event' });

    await expect(
      harness.resolver.upsertCurrentUserMajorEventSubscription(
        { majorEventId: 'major-1', selectedEventIds: [], paymentTier: 'Participação' },
        { req: {} } as never,
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        subscriptionStatus: SubscriptionStatus.CONFIRMED,
        amountPaid: 0,
        paymentTier: 'Participação',
      }),
    );

    expect(harness.majorEventSubscriptions.resolveNextSubscriptionStatus).toHaveBeenCalledWith(true, 0, undefined);
    expect(tx.majorEventSubscription.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amountPaid: 0,
        paymentTier: 'Participação',
        subscriptionStatus: SubscriptionStatus.CONFIRMED,
      }),
    });
  });

  it('rechecks event-registration permission inside the serializable transaction', async () => {
    const harness = createHarness();
    const preflightMajorEvent = majorEventRecord({
      isPaymentRequired: true,
      majorEventPrices: [
        {
          id: 'price-1',
          type: 'TIERED',
          tiers: [
            {
              id: 'tier-events',
              name: 'Atividades',
              value: 3000,
              includesSportsRegistration: false,
              includesEventRegistration: true,
            },
          ],
        },
      ],
    });
    const transactionMajorEvent = majorEventRecord({
      ...preflightMajorEvent,
      majorEventPrices: [
        {
          id: 'price-1',
          type: 'TIERED',
          tiers: [
            {
              id: 'tier-events',
              name: 'Atividades',
              value: 3000,
              includesSportsRegistration: false,
              includesEventRegistration: false,
            },
          ],
        },
      ],
    });
    const selectedEvent = eventRecord('event-1');
    const tx = createUpsertTransaction(transactionMajorEvent, selectedEvent, subscriptionRecord(transactionMajorEvent));
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.prisma.majorEvent.findFirst.mockResolvedValue(preflightMajorEvent);
    harness.prisma.event.findMany.mockResolvedValueOnce([selectedEvent]).mockResolvedValueOnce([]);
    harness.majorEventSubscriptions.resolveSelfServicePayment.mockReturnValue({
      amountPaid: 3000,
      paymentTier: 'Atividades',
    });
    tx.majorEvent.findFirst.mockResolvedValue(transactionMajorEvent);
    harness.prisma.$transaction.mockImplementation((operation: (transaction: unknown) => Promise<unknown>) =>
      operation(tx),
    );

    await expect(
      harness.resolver.upsertCurrentUserMajorEventSubscription(
        { majorEventId: 'major-1', selectedEventIds: ['event-1'], paymentTier: 'Atividades' },
        { req: {} } as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(tx.majorEventSubscription.create).not.toHaveBeenCalled();
    expect(tx.event.findMany).not.toHaveBeenCalled();
  });

  it('rechecks the selected tier event whitelist inside the serializable transaction', async () => {
    const harness = createHarness();
    const preflightMajorEvent = majorEventRecord({
      isPaymentRequired: true,
      majorEventPrices: [tierPrice(['event-1'])],
    });
    const transactionMajorEvent = majorEventRecord({
      isPaymentRequired: true,
      majorEventPrices: [tierPrice(['event-2'])],
    });
    const selectedEvent = eventRecord('event-1');
    const tx = createUpsertTransaction(transactionMajorEvent, selectedEvent, subscriptionRecord(transactionMajorEvent));
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.prisma.majorEvent.findFirst.mockResolvedValue(preflightMajorEvent);
    harness.prisma.event.findMany
      .mockResolvedValueOnce([selectedEvent])
      .mockResolvedValueOnce([{ id: 'event-1', eventGroupId: null }]);
    harness.majorEventSubscriptions.resolveSelfServicePayment.mockReturnValue({
      amountPaid: 3000,
      paymentTier: 'Student',
    });
    tx.majorEvent.findFirst.mockResolvedValue(transactionMajorEvent);
    tx.event.findMany
      .mockReset()
      .mockResolvedValueOnce([selectedEvent])
      .mockResolvedValueOnce([{ id: 'event-1', eventGroupId: null }]);
    harness.prisma.$transaction.mockImplementation((operation: (transaction: unknown) => Promise<unknown>) =>
      operation(tx),
    );

    await expect(
      harness.resolver.upsertCurrentUserMajorEventSubscription(
        { majorEventId: 'major-1', selectedEventIds: ['event-1'], paymentTier: 'Student' },
        { req: {} } as never,
      ),
    ).rejects.toThrow('O evento event-1 não é permitido para a faixa selecionada.');

    expect(tx.majorEventSubscription.create).not.toHaveBeenCalled();
    expect(tx.majorEventSubscriptionEventSelection.createMany).not.toHaveBeenCalled();
  });

  it('denies an allowed child when another active child in its group is absent from the tier whitelist', async () => {
    const harness = createHarness();
    const majorEvent = majorEventRecord({
      isPaymentRequired: true,
      majorEventPrices: [tierPrice(['event-1'])],
    });
    const selectedEvent = { ...eventRecord('event-1'), eventGroupId: 'group-1' };
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEvent);
    harness.prisma.event.findMany.mockResolvedValueOnce([selectedEvent]).mockResolvedValueOnce([
      { id: 'event-1', eventGroupId: 'group-1' },
      { id: 'hidden-event', eventGroupId: 'group-1' },
    ]);
    harness.majorEventSubscriptions.resolveSelfServicePayment.mockReturnValue({
      amountPaid: 3000,
      paymentTier: 'Student',
    });

    await expect(
      harness.resolver.upsertCurrentUserMajorEventSubscription(
        { majorEventId: 'major-1', selectedEventIds: ['event-1'], paymentTier: 'Student' },
        { req: {} } as never,
      ),
    ).rejects.toThrow('não permite todos os eventos do grupo');

    expect(harness.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('allows image consent after registration closes and before the event ends without changing registration', async () => {
    const harness = createHarness();
    const majorEvent = majorEventRecord({
      requiresImageLicenseAgreement: true,
      subscriptionEndDate: new Date(publicFixtureDateFromNow(-1)),
    });
    const acceptedSubscription = subscriptionRecord(majorEvent, {
      imageLicenseAgreementAccepted: true,
      paymentTier: 'student',
      amountPaid: 2500,
    });
    const tx = {
      majorEvent: { findFirst: jest.fn().mockResolvedValue(majorEvent) },
      majorEventSubscription: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({ id: 'subscription-1' })
          .mockResolvedValueOnce(acceptedSubscription),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const selectedEvents = [eventRecord('original-event')];
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEvent);
    harness.prisma.$transaction.mockImplementation((operation: (transaction: unknown) => Promise<unknown>) =>
      operation(tx),
    );
    harness.majorEventSubscriptions.getMajorEventSubscriptionEvents.mockResolvedValue({
      selectedEvents,
      notSubscribedEvents: [],
    });
    harness.mapper.mapPublicMajorEvent.mockReturnValue({ id: 'major-1', name: 'Major event' });

    await expect(
      harness.resolver.upsertCurrentUserMajorEventSubscription(
        {
          majorEventId: 'major-1',
          selectedEventIds: ['attacker-event'],
          paymentTier: 'attacker-tier',
          desiredCourses: 9,
          desiredLectures: 8,
          desiredUncategorized: 7,
          imageLicenseAgreementAccepted: true,
        },
        { req: {} } as never,
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        paymentTier: 'student',
        amountPaid: 2500,
        imageLicenseAgreementAccepted: true,
        selectedEvents,
      }),
    );

    expect(tx.majorEventSubscription.updateMany).toHaveBeenCalledWith({
      where: { id: 'subscription-1', imageLicenseAgreementAccepted: false },
      data: { imageLicenseAgreementAccepted: true },
    });
    expect(harness.prisma.event.findMany).not.toHaveBeenCalled();
    expect(harness.majorEventSubscriptions.resolveSelfServicePayment).not.toHaveBeenCalled();
    expect(harness.eventForms.submitSubscriptionFlowResponses).not.toHaveBeenCalled();
  });

  it('returns canonical selections for a confirmed consent-only update while registration is open', async () => {
    const harness = createHarness();
    const majorEvent = majorEventRecord({ requiresImageLicenseAgreement: true });
    const requestedEvent = eventRecord('requested-event');
    const accepted = subscriptionRecord(majorEvent, {
      subscriptionStatus: SubscriptionStatus.CONFIRMED,
      imageLicenseAgreementAccepted: true,
      selectedEvents: [{ id: 'original-selection' }],
      sportsTournamentParticipants: [],
    });
    const existingConsentSubscription = { ...accepted, imageLicenseAgreementAccepted: false };
    const tx = createUpsertTransaction(majorEvent, requestedEvent, accepted);
    tx.majorEventSubscription.findFirst
      .mockReset()
      .mockResolvedValueOnce(existingConsentSubscription)
      .mockResolvedValueOnce(accepted);
    tx.majorEventSubscription.updateMany.mockResolvedValue({ count: 1 });
    harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEvent);
    harness.prisma.event.findMany.mockResolvedValueOnce([requestedEvent]).mockResolvedValueOnce([]);
    harness.prisma.$transaction.mockImplementation((operation: (transaction: unknown) => Promise<unknown>) =>
      operation(tx),
    );
    const canonical = { selectedEvents: [{ id: 'original-event' }], notSubscribedEvents: [{ id: 'waitlisted-event' }] };
    harness.majorEventSubscriptions.getMajorEventSubscriptionEvents.mockResolvedValue(canonical);

    const result = await harness.resolver.upsertCurrentUserMajorEventSubscription(
      {
        majorEventId: 'major-1',
        selectedEventIds: ['requested-event'],
        imageLicenseAgreementAccepted: true,
      },
      { req: {} } as never,
    );

    expect(result).toEqual(expect.objectContaining(canonical));
    expect(tx.majorEventSubscriptionEventSelection.createMany).not.toHaveBeenCalled();
    expect(tx.majorEventSubscriptionEventSelection.updateMany).not.toHaveBeenCalled();
    expect(tx.majorEventSubscription.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'subscription-1', imageLicenseAgreementAccepted: false },
        data: { imageLicenseAgreementAccepted: true },
      }),
    );
  });

  it('maps a successful self-service upsert, records the actor, and emits form deltas', async () => {
    const harness = createHarness();
    const majorEvent = majorEventRecord();
    const selectedEvent = eventRecord('event-1');
    const updatedSubscription = {
      ...subscriptionRecord(majorEvent),
      subscriptionStatus: SubscriptionStatus.CONFIRMED,
    };
    const tx = createUpsertTransaction(majorEvent, selectedEvent, updatedSubscription);
    harness.currentUserContext.requireCurrentPerson.mockResolvedValue({ id: 'person-1' });
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEvent);
    harness.prisma.majorEventSubscription.findFirst.mockResolvedValue(null);
    harness.prisma.event.findMany.mockResolvedValueOnce([selectedEvent]).mockResolvedValueOnce([]);
    harness.prisma.$transaction.mockImplementation((operation: (transaction: unknown) => Promise<unknown>) =>
      operation(tx),
    );
    harness.mapper.mapPublicMajorEvent.mockReturnValue({ id: 'major-1', name: 'Major event' });
    harness.mapper.mapPublicEvent.mockImplementation((event: { id: string }) => ({ id: event.id }));

    await expect(
      harness.resolver.upsertCurrentUserMajorEventSubscription(
        { majorEventId: 'major-1', selectedEventIds: ['event-1'] },
        { req: {} } as never,
      ),
    ).resolves.toEqual({
      id: 'subscription-1',
      majorEventId: 'major-1',
      majorEvent: { id: 'major-1', name: 'Major event' },
      subscriptionStatus: SubscriptionStatus.CONFIRMED,
      amountPaid: 2500,
      paymentDate: updatedSubscription.paymentDate,
      paymentTier: 'student',
      imageLicenseAgreementAccepted: false,
      selectedEvents: [{ id: 'event-1' }],
      notSubscribedEvents: [],
    });

    expect(harness.auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: harness.user,
        operation: AuditLogOperation.USER_CREATE,
        entityId: 'subscription-1',
        after: expect.objectContaining({
          id: 'subscription-1',
          majorEventId: 'major-1',
          personId: 'person-1',
          selectedEventIds: ['event-1'],
        }),
      }),
      tx,
    );
    expect(harness.auditLog.record.mock.calls[0][0].after).not.toHaveProperty('majorEvent');
    expect(harness.eventForms.submitSubscriptionFlowResponses).toHaveBeenCalledWith(
      tx,
      'person-1',
      undefined,
      expect.objectContaining({ majorEventId: 'major-1' }),
      harness.user,
    );
    expect(harness.eventForms.emitResultsDeltas).toHaveBeenCalledWith([]);
    expect(harness.attendanceCategories.refreshForMajorEventPerson).toHaveBeenCalledWith('major-1', 'person-1', tx);
  });

  it.each([
    { initialCount: 4, finalCount: 4, sameGroup: false },
    { initialCount: 4, finalCount: 5, sameGroup: false },
    { initialCount: 5, finalCount: 5, sameGroup: false },
    { initialCount: 4, finalCount: 4, sameGroup: true },
  ])(
    'batches ranked counts and persists preferences ($initialCount initially, $finalCount finally, grouped = $sameGroup)',
    async ({ initialCount, finalCount, sameGroup }) => {
      const harness = createHarness();
      const majorEvent = majorEventRecord({ rankedSubscriptionEnabled: true });
      const events = [
        { ...eventRecord('event-1'), slots: 5, eventGroupId: sameGroup ? 'group-1' : null },
        { ...eventRecord('event-2'), slots: 3 },
        {
          ...eventRecord('event-3'),
          slots: null,
          eventGroupId: sameGroup ? 'group-1' : null,
          startDate: new Date(Date.now() + 4 * 86_400_000),
          endDate: new Date(Date.now() + 4 * 86_400_000 + 3_600_000),
        },
      ];
      const updated = subscriptionRecord(majorEvent, { subscriptionStatus: SubscriptionStatus.CONFIRMED });
      const tx = createUpsertTransaction(majorEvent, events[0], updated);
      tx.event.findMany.mockReset().mockResolvedValueOnce(events).mockResolvedValueOnce([]);
      tx.eventSubscription.groupBy
        .mockResolvedValueOnce([
          { eventId: 'event-1', _count: { _all: initialCount } },
          { eventId: 'event-2', _count: { _all: 5 } },
        ])
        .mockResolvedValueOnce([{ eventId: 'event-1', _count: { _all: finalCount } }]);
      harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEvent);
      harness.prisma.majorEventSubscription.findFirst.mockResolvedValue(null);
      harness.prisma.event.findMany.mockResolvedValueOnce(events).mockResolvedValueOnce([]);
      harness.prisma.$transaction.mockImplementation((operation: (transaction: unknown) => Promise<unknown>) =>
        operation(tx),
      );
      harness.majorEventSubscriptions.resolveRankedDesiredCounts.mockReturnValue({
        desiredCourses: 2,
        desiredLectures: 0,
        desiredUncategorized: 0,
      });
      const allocator = new CurrentUserMajorEventSubscriptionService(harness.prisma as never, harness.mapper as never);
      harness.majorEventSubscriptions.allocateRankedEventIds.mockImplementation(
        allocator.allocateRankedEventIds.bind(allocator),
      );
      harness.mapper.mapPublicMajorEvent.mockReturnValue({ id: 'major-1' });
      harness.mapper.mapPublicEvent.mockImplementation((event: { id: string }) => ({ id: event.id }));

      const operation = harness.resolver.upsertCurrentUserMajorEventSubscription(
        { majorEventId: 'major-1', selectedEventIds: ['event-3', 'event-2', 'event-1'] },
        { req: {} } as never,
      );
      if (initialCount === 4 && finalCount === 5) {
        await expect(operation).rejects.toThrow('Event event-1 has no available slots');
        expect(tx.eventSubscription.createMany).not.toHaveBeenCalled();
      } else {
        await operation;
        expect(tx.eventSubscription.createMany).toHaveBeenCalledWith(
          expect.objectContaining({
            data: (initialCount === 5 ? ['event-3'] : ['event-3', 'event-1']).map((eventId) =>
              expect.objectContaining({ eventId }),
            ),
          }),
        );
      }

      expect(tx.majorEventSubscriptionEventSelection.createMany).toHaveBeenCalledWith({
        data: [
          { subscriptionId: 'subscription-1', eventId: 'event-3', preferenceOrder: 0 },
          { subscriptionId: 'subscription-1', eventId: 'event-2', preferenceOrder: 1 },
          { subscriptionId: 'subscription-1', eventId: 'event-1', preferenceOrder: sameGroup ? 0 : 2 },
        ],
      });
      expect(tx.eventSubscription.groupBy).toHaveBeenCalledTimes(initialCount === 5 ? 1 : 2);
      expect(tx.eventSubscription.groupBy).toHaveBeenNthCalledWith(1, {
        by: ['eventId'],
        where: { eventId: { in: ['event-3', 'event-2', 'event-1'] }, deletedAt: null, personId: { not: 'person-1' } },
        _count: { _all: true },
      });
      if (initialCount !== 5) {
        expect(tx.eventSubscription.groupBy).toHaveBeenNthCalledWith(2, {
          by: ['eventId'],
          where: { eventId: { in: ['event-1'] }, deletedAt: null },
          _count: { _all: true },
        });
      }
      expect(tx.eventSubscription.count).not.toHaveBeenCalled();
      expect(tx.majorEventSubscriptionEventSelection.updateMany).not.toHaveBeenCalled();
      expect(harness.majorEventSubscriptions.allocateRankedEventIds).toHaveBeenCalledWith(
        [
          expect.objectContaining({ id: 'event-3', slotsAvailable: null }),
          expect.objectContaining({ id: 'event-2', slotsAvailable: 0 }),
          expect.objectContaining({ id: 'event-1', slotsAvailable: 5 - initialCount }),
        ],
        expect.any(Object),
        expect.any(Object),
      );
    },
  );

  it.each([false, true])(
    'only writes changed existing preference groups (already ordered = %s)',
    async (alreadyOrdered) => {
      const harness = createHarness();
      const majorEvent = majorEventRecord({ rankedSubscriptionEnabled: true });
      const events = [
        { ...eventRecord('event-1'), slots: null, eventGroupId: 'group-1' },
        { ...eventRecord('event-2'), slots: null, eventGroupId: 'group-1' },
        { ...eventRecord('event-3'), slots: null },
      ];
      const selectedEventIds = ['event-1', 'event-2', 'event-3'];
      const currentOrders = alreadyOrdered ? [0, 0, 2] : [2, 2, 0];
      const selections = selectedEventIds.map((eventId, index) => ({
        eventId,
        preferenceOrder: currentOrders[index],
      }));
      const existing = subscriptionRecord(majorEvent, {
        selectedEvents: [{ id: 'selection-1' }],
        sportsTournamentParticipants: [],
      });
      const updated = subscriptionRecord(majorEvent, { subscriptionStatus: SubscriptionStatus.CONFIRMED });
      const tx = createUpsertTransaction(majorEvent, events[0], updated);
      tx.majorEventSubscription.findFirst
        .mockReset()
        .mockResolvedValueOnce(existing)
        .mockResolvedValueOnce(existing)
        .mockResolvedValueOnce({ id: 'subscription-1', subscriptionStatus: SubscriptionStatus.CONFIRMED })
        .mockResolvedValueOnce(updated);
      tx.majorEventSubscriptionEventSelection.findMany.mockResolvedValue(selections);
      tx.event.findMany.mockReset().mockResolvedValueOnce(events).mockResolvedValueOnce(events.slice(0, 2));
      harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEvent);
      harness.prisma.majorEventSubscription.findFirst.mockResolvedValue(existing);
      harness.prisma.event.findMany.mockResolvedValueOnce(events).mockResolvedValueOnce(events.slice(0, 2));
      harness.prisma.$transaction.mockImplementation((operation: (transaction: unknown) => Promise<unknown>) =>
        operation(tx),
      );
      harness.majorEventSubscriptions.resolveRankedDesiredCounts.mockReturnValue({
        desiredCourses: 0,
        desiredLectures: 0,
        desiredUncategorized: 3,
      });
      harness.majorEventSubscriptions.allocateRankedEventIds.mockReturnValue(selectedEventIds);
      harness.majorEventSubscriptions.resolveNextSubscriptionStatus.mockReturnValue(SubscriptionStatus.CONFIRMED);
      harness.mapper.mapPublicMajorEvent.mockReturnValue({ id: 'major-1' });
      harness.mapper.mapPublicEvent.mockImplementation((event: { id: string }) => ({ id: event.id }));

      await harness.resolver.upsertCurrentUserMajorEventSubscription({ majorEventId: 'major-1', selectedEventIds }, {
        req: {},
      } as never);

      expect(tx.majorEventSubscriptionEventSelection.createMany).not.toHaveBeenCalled();
      if (alreadyOrdered) {
        expect(tx.majorEventSubscriptionEventSelection.updateMany).not.toHaveBeenCalled();
      } else {
        expect(tx.majorEventSubscriptionEventSelection.updateMany).toHaveBeenCalledTimes(2);
        expect(tx.majorEventSubscriptionEventSelection.updateMany).toHaveBeenCalledWith({
          where: { subscriptionId: 'subscription-1', deletedAt: null, eventId: { in: ['event-1', 'event-2'] } },
          data: { preferenceOrder: 0 },
        });
        expect(tx.majorEventSubscriptionEventSelection.updateMany).toHaveBeenCalledWith({
          where: { subscriptionId: 'subscription-1', deletedAt: null, eventId: { in: ['event-3'] } },
          data: { preferenceOrder: 2 },
        });
      }
    },
  );

  it('reuses an active staff enrollment for a child linked through its event group', async () => {
    const harness = createHarness();
    const majorEvent = majorEventRecord();
    const selectedEvent = { ...eventRecord('event-1'), majorEventId: null, eventGroupId: 'group-1' };
    const existingSubscription = subscriptionRecord(majorEvent, {
      subscriptionStatus: SubscriptionStatus.WAITING_RECEIPT_UPLOAD,
    });
    const updatedSubscription = subscriptionRecord(majorEvent, {
      subscriptionStatus: SubscriptionStatus.CONFIRMED,
    });
    const tx = createUpsertTransaction(majorEvent, selectedEvent, updatedSubscription);
    tx.majorEventSubscription.findFirst
      .mockReset()
      .mockResolvedValueOnce({
        id: 'subscription-1',
        subscriptionStatus: SubscriptionStatus.WAITING_RECEIPT_UPLOAD,
        imageLicenseAgreementAccepted: false,
        amountPaid: 2500,
        paymentTier: 'student',
        selectedEvents: [],
        sportsTournamentParticipants: [],
      })
      .mockResolvedValueOnce(existingSubscription)
      .mockResolvedValueOnce({ id: 'subscription-1', subscriptionStatus: SubscriptionStatus.CONFIRMED })
      .mockResolvedValueOnce(updatedSubscription);
    tx.eventSubscription.findMany.mockImplementation((args: { where: { event?: { OR?: unknown[] } } }) => {
      const matchesThroughEventGroup =
        args.where.event?.OR?.some(
          (condition) => typeof condition === 'object' && condition !== null && 'eventGroup' in condition,
        ) ?? false;
      return Promise.resolve(matchesThroughEventGroup ? [{ eventId: selectedEvent.id }] : []);
    });
    harness.currentUserContext.requireCurrentPerson.mockResolvedValue({ id: 'person-1' });
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEvent);
    harness.prisma.event.findMany.mockResolvedValueOnce([selectedEvent]).mockResolvedValueOnce([]);
    harness.majorEventSubscriptions.resolveNextSubscriptionStatus.mockReturnValue(SubscriptionStatus.CONFIRMED);
    harness.prisma.$transaction.mockImplementation((operation: (transaction: unknown) => Promise<unknown>) =>
      operation(tx),
    );
    harness.mapper.mapPublicMajorEvent.mockReturnValue({ id: 'major-1', name: 'Major event' });
    harness.mapper.mapPublicEvent.mockImplementation((event: { id: string }) => ({ id: event.id }));

    await harness.resolver.upsertCurrentUserMajorEventSubscription(
      { majorEventId: 'major-1', selectedEventIds: ['event-1'] },
      { req: {} } as never,
    );

    expect(tx.eventSubscription.findMany).toHaveBeenCalledWith({
      where: {
        personId: 'person-1',
        deletedAt: null,
        event: {
          deletedAt: null,
          OR: [{ majorEventId: 'major-1' }, { eventGroup: { majorEventId: 'major-1', deletedAt: null } }],
        },
      },
      select: { eventId: true },
    });
    expect(tx.eventSubscription.createMany).not.toHaveBeenCalled();
  });

  it('audits image consent accepted after the major-event subscription window closes', async () => {
    const harness = createHarness();
    const majorEvent = majorEventRecord({
      requiresImageLicenseAgreement: true,
      subscriptionStartDate: new Date(publicFixtureDateFromNow(-3)),
      subscriptionEndDate: new Date(publicFixtureDateFromNow(-2)),
      endDate: new Date(publicFixtureDateFromNow(1)),
    });
    const acceptedSubscription = subscriptionRecord(majorEvent, {
      imageLicenseAgreementAccepted: true,
    });
    const tx = {
      majorEvent: {
        findFirst: jest.fn().mockResolvedValue(majorEvent),
      },
      majorEventSubscription: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({ id: 'subscription-1' })
          .mockResolvedValueOnce(acceptedSubscription),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    harness.currentUserContext.requireCurrentPerson.mockResolvedValue({ id: 'person-1' });
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.publicEvents.getMajorEventSubscriptionSelect.mockReturnValue('subscription-select');
    harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEvent);
    harness.prisma.$transaction.mockImplementation((operation: (transaction: unknown) => Promise<unknown>) =>
      operation(tx),
    );
    harness.majorEventSubscriptions.getMajorEventSubscriptionEvents.mockResolvedValue({
      selectedEvents: [],
      notSubscribedEvents: [],
    });
    harness.mapper.mapPublicMajorEvent.mockReturnValue({ id: 'major-1' });

    await expect(
      harness.resolver.upsertCurrentUserMajorEventSubscription(
        { majorEventId: 'major-1', selectedEventIds: [], imageLicenseAgreementAccepted: true },
        { req: {} } as never,
      ),
    ).resolves.toEqual(expect.objectContaining({ id: 'subscription-1', imageLicenseAgreementAccepted: true }));

    expect(harness.auditLog.record).toHaveBeenCalledWith(
      {
        entityType: AuditLogEntityType.MAJOR_EVENT_SUBSCRIPTION,
        entityId: 'subscription-1',
        entityLabel: 'person-1',
        operation: AuditLogOperation.UPDATE,
        actor: harness.user,
        before: {
          id: 'subscription-1',
          majorEventId: 'major-1',
          personId: 'person-1',
          imageLicenseAgreementAccepted: false,
        },
        after: {
          id: 'subscription-1',
          majorEventId: 'major-1',
          personId: 'person-1',
          imageLicenseAgreementAccepted: true,
        },
        scope: {
          permission: 'subscription#update',
          majorEventId: 'major-1',
        },
        summary: 'Aceite do termo de uso de imagem registrado pelo usuário.',
      },
      tx,
    );
  });

  it('audits image consent accepted on an already confirmed subscription', async () => {
    const harness = createHarness();
    const majorEvent = majorEventRecord({ requiresImageLicenseAgreement: true });
    const existingSubscription = {
      id: 'subscription-1',
      subscriptionStatus: SubscriptionStatus.CONFIRMED,
      imageLicenseAgreementAccepted: false,
      amountPaid: null,
      paymentTier: null,
      selectedEvents: [],
      sportsTournamentParticipants: [],
    };
    const acceptedSubscription = subscriptionRecord(majorEvent, {
      subscriptionStatus: SubscriptionStatus.CONFIRMED,
      imageLicenseAgreementAccepted: true,
    });
    const selectedEvent = eventRecord('event-1');
    const tx = {
      majorEvent: {
        findFirst: jest.fn().mockResolvedValue(majorEvent),
      },
      majorEventSubscription: {
        findFirst: jest.fn().mockResolvedValueOnce(existingSubscription).mockResolvedValueOnce(acceptedSubscription),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      event: {
        findMany: jest.fn().mockResolvedValue([selectedEvent]),
      },
    };
    harness.currentUserContext.requireCurrentPerson.mockResolvedValue({ id: 'person-1' });
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEvent);
    harness.prisma.event.findMany.mockResolvedValue([selectedEvent]);
    harness.prisma.$transaction.mockImplementation((operation: (transaction: unknown) => Promise<unknown>) =>
      operation(tx),
    );
    harness.majorEventSubscriptions.getMajorEventSubscriptionEvents.mockResolvedValue({
      selectedEvents: [],
      notSubscribedEvents: [],
    });
    harness.mapper.mapPublicMajorEvent.mockReturnValue({ id: 'major-1' });

    await expect(
      harness.resolver.upsertCurrentUserMajorEventSubscription(
        { majorEventId: 'major-1', selectedEventIds: ['event-1'], imageLicenseAgreementAccepted: true },
        { req: {} } as never,
      ),
    ).resolves.toEqual(expect.objectContaining({ id: 'subscription-1', imageLicenseAgreementAccepted: true }));

    expect(harness.auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: AuditLogEntityType.MAJOR_EVENT_SUBSCRIPTION,
        entityId: 'subscription-1',
        operation: AuditLogOperation.UPDATE,
        before: {
          id: 'subscription-1',
          majorEventId: 'major-1',
          personId: 'person-1',
          imageLicenseAgreementAccepted: false,
        },
        after: {
          id: 'subscription-1',
          majorEventId: 'major-1',
          personId: 'person-1',
          imageLicenseAgreementAccepted: true,
        },
      }),
      tx,
    );
  });

  it('returns the active winner when the major-subscription unique index rejects a concurrent create', async () => {
    const harness = createHarness();
    const majorEvent = majorEventRecord();
    const selectedEvent = eventRecord('event-1');
    const winner = {
      id: 'subscription-1',
      subscriptionStatus: SubscriptionStatus.WAITING_RECEIPT_UPLOAD,
      imageLicenseAgreementAccepted: false,
      amountPaid: null,
      paymentTier: null,
      selectedEvents: [],
      sportsTournamentParticipants: [],
    };
    const updatedSubscription = { ...subscriptionRecord(majorEvent), ...winner };
    const losingTx = createUpsertTransaction(majorEvent, selectedEvent, updatedSubscription);
    const winningTx = createUpsertTransaction(majorEvent, selectedEvent, updatedSubscription);
    winningTx.majorEventSubscription.findFirst.mockReset();
    winningTx.majorEventSubscription.findFirst
      .mockResolvedValueOnce(winner)
      .mockResolvedValueOnce(winner)
      .mockResolvedValueOnce(updatedSubscription)
      .mockResolvedValueOnce({ id: 'subscription-1', subscriptionStatus: SubscriptionStatus.WAITING_RECEIPT_UPLOAD })
      .mockResolvedValueOnce(updatedSubscription);
    losingTx.majorEventSubscription.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '7.9.1',
      }),
    );
    harness.currentUserContext.requireCurrentPerson.mockResolvedValue({ id: 'person-1' });
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEvent);
    harness.prisma.event.findMany.mockResolvedValueOnce([selectedEvent]).mockResolvedValueOnce([]);
    harness.prisma.$transaction
      .mockImplementationOnce((operation: (transaction: unknown) => Promise<unknown>) => operation(losingTx))
      .mockImplementationOnce((operation: (transaction: unknown) => Promise<unknown>) => operation(winningTx));
    harness.mapper.mapPublicMajorEvent.mockReturnValue({ id: 'major-1', name: 'Major event' });
    harness.mapper.mapPublicEvent.mockImplementation((event: { id: string }) => ({ id: event.id }));

    await expect(
      harness.resolver.upsertCurrentUserMajorEventSubscription(
        { majorEventId: 'major-1', selectedEventIds: ['event-1'] },
        { req: {} } as never,
      ),
    ).resolves.toEqual(expect.objectContaining({ id: 'subscription-1' }));
    expect(harness.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(winningTx.majorEventSubscription.create).not.toHaveBeenCalled();
  });

  it('maps missing major-event and image-license validation failures before transaction work', async () => {
    const harness = createHarness();
    harness.prisma.majorEvent.findFirst.mockResolvedValue(null);

    await expect(
      harness.resolver.upsertCurrentUserMajorEventSubscription(
        { majorEventId: 'missing-major', selectedEventIds: ['event-1'] },
        { req: {} } as never,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(harness.prisma.$transaction).not.toHaveBeenCalled();

    harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEventRecord({ requiresImageLicenseAgreement: true }));
    await expect(
      harness.resolver.upsertCurrentUserMajorEventSubscription(
        { majorEventId: 'major-1', selectedEventIds: ['event-1'] },
        { req: {} } as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rechecks publication and registration invariants inside the serializable transaction', async () => {
    const harness = createHarness();
    const majorEvent = majorEventRecord();
    const selectedEvent = eventRecord('event-1');
    const tx = createUpsertTransaction(majorEvent, selectedEvent, subscriptionRecord(majorEvent));
    tx.majorEvent.findFirst.mockResolvedValue(null);
    harness.currentUserContext.requireCurrentPerson.mockResolvedValue({ id: 'person-1' });
    harness.publicEvents.hasPaymentInfoTable.mockResolvedValue(false);
    harness.prisma.majorEvent.findFirst.mockResolvedValue(majorEvent);
    harness.prisma.event.findMany.mockResolvedValueOnce([selectedEvent]).mockResolvedValueOnce([]);
    harness.prisma.$transaction.mockImplementation((operation: (transaction: unknown) => Promise<unknown>) =>
      operation(tx),
    );

    await expect(
      harness.resolver.upsertCurrentUserMajorEventSubscription(
        { majorEventId: 'major-1', selectedEventIds: ['event-1'] },
        { req: {} } as never,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.majorEventSubscription.create).not.toHaveBeenCalled();
  });
});

function createHarness() {
  const user = { sub: 'user-1' };
  const currentUserContext = {
    getAuthenticatedUser: jest.fn().mockReturnValue(user),
    resolveCurrentUserContext: jest.fn().mockResolvedValue({ person: { id: 'person-1' } }),
    requireCurrentPerson: jest.fn().mockResolvedValue({ id: 'person-1' }),
  };
  const mapper = {
    mapPublicMajorEvent: jest.fn(),
    mapPublicEvent: jest.fn(),
  };
  const publicEvents = {
    hasPaymentInfoTable: jest.fn(),
    getMajorEventSelect: jest.fn().mockReturnValue('major-event-select'),
    getMajorEventSubscriptionSelect: jest.fn().mockReturnValue('subscription-select'),
    requirePublicMajorEvent: jest.fn(),
  };
  const majorEventSubscriptions = {
    getSelectedEventsByMajorEvent: jest.fn(),
    getCurrentUserMajorEventFeedItems: jest.fn(),
    getMajorEventSubscriptionEvents: jest.fn(),
    getSelectedEventsForMajorEventSubscription: jest.fn(),
    normalizeSelectedEventIds: jest.fn((ids: readonly string[]) => [...new Set(ids)]),
    ensureMajorEventSubscriptionWindowOpen: jest.fn(),
    ensureMajorEventEventLimits: jest.fn(),
    ensureMajorEventScheduleHasNoConflicts: jest.fn(),
    ensureEventGroupsAreFullySelected: jest.fn(),
    resolveRankedDesiredCounts: jest.fn(),
    allocateRankedEventIds: jest.fn(),
    resolveSelfServicePayment: jest.fn().mockReturnValue({ amountPaid: null, paymentTier: null }),
    resolveNextSubscriptionStatus: jest.fn().mockReturnValue(undefined),
    refreshEventSubscriptionCounters: jest.fn().mockResolvedValue(undefined),
  };
  const attendanceCategories = {
    refreshForMajorEventPerson: jest.fn().mockResolvedValue(undefined),
  };
  const frozenResources = {
    assertMajorEventMutable: jest.fn().mockResolvedValue(undefined),
  };
  const auditLog = {
    record: jest.fn().mockResolvedValue(undefined),
  };
  const eventForms = {
    archiveResponsesForSubscriptionScope: jest.fn().mockResolvedValue([]),
    submitSubscriptionFlowResponses: jest.fn().mockResolvedValue([]),
    emitResultsDeltas: jest.fn().mockResolvedValue(undefined),
  };
  const prisma = {
    majorEvent: { findFirst: jest.fn() },
    majorEventSubscription: { findMany: jest.fn(), findFirst: jest.fn() },
    event: { findMany: jest.fn() },
    $transaction: jest.fn(),
  };
  const resolver = new CurrentUserMajorEventSubscriptionsResolver(
    prisma as never,
    currentUserContext as never,
    mapper as never,
    publicEvents as never,
    majorEventSubscriptions as never,
    attendanceCategories as never,
    frozenResources as never,
    auditLog as never,
    eventForms as never,
  );

  return {
    resolver,
    user,
    prisma,
    currentUserContext,
    mapper,
    publicEvents,
    majorEventSubscriptions,
    attendanceCategories,
    frozenResources,
    auditLog,
    eventForms,
  };
}

function majorEventRecord(overrides: Record<string, unknown> = {}) {
  return createPublicMajorEventRecord({
    startDate: new Date(publicFixtureDateFromNow()),
    endDate: new Date(publicFixtureDateFromNow(1)),
    ...overrides,
  });
}

function eventRecord(id: string) {
  return createPublicEventRecord({
    id,
    startDate: new Date(publicFixtureDateFromNow(2)),
    endDate: new Date(publicFixtureDateFromNow(3)),
  });
}

function tierPrice(allowedEventIds: string[]) {
  return {
    id: 'price-1',
    type: 'TIERED',
    tiers: [
      {
        id: 'tier-student',
        name: 'Student',
        value: 3000,
        includesEventRegistration: true,
        includesSportsRegistration: false,
        restrictEventSelection: true,
        allowedEventIds,
        customizeSubscriptionLimits: false,
        maxCoursesPerAttendee: null,
        maxLecturesPerAttendee: null,
        maxUncategorizedPerAttendee: null,
      },
    ],
  };
}

function subscriptionRecord(majorEvent: ReturnType<typeof majorEventRecord>, overrides: Record<string, unknown> = {}) {
  return {
    id: 'subscription-1',
    majorEventId: 'major-1',
    personId: 'person-1',
    subscriptionStatus: SubscriptionStatus.WAITING_RECEIPT_UPLOAD,
    amountPaid: 2500,
    paymentDate: new Date(publicFixtureDateFromNow(-2)),
    paymentTier: 'student',
    imageLicenseAgreementAccepted: false,
    createdByMethod: 'SELF_SUBSCRIPTION',
    subscriptionFlow: 'REGULAR',
    desiredCourses: null,
    desiredLectures: null,
    desiredUncategorized: null,
    receiptRejectionReason: null,
    majorEvent,
    ...overrides,
  };
}

function createUpsertTransaction(
  majorEvent: ReturnType<typeof majorEventRecord>,
  selectedEvent: Omit<ReturnType<typeof eventRecord>, 'slots' | 'eventGroupId'> & {
    slots: number | null;
    eventGroupId: string | null;
  },
  updatedSubscription: Record<string, unknown>,
) {
  return {
    majorEvent: {
      findFirst: jest.fn().mockResolvedValue(majorEvent),
    },
    majorEventSubscription: {
      findFirst: jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'subscription-1', subscriptionStatus: SubscriptionStatus.CONFIRMED })
        .mockResolvedValueOnce(updatedSubscription),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    majorEventSubscriptionEventSelection: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    eventSubscription: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn().mockResolvedValue(0),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    event: {
      findMany: jest.fn().mockResolvedValueOnce([selectedEvent]).mockResolvedValueOnce([]),
    },
  };
}

describe('confirmed major-event schedule recovery', () => {
  function setup(ranked: boolean, maxCoursesPerAttendee = 2) {
    const harness = createHarness();
    const major = majorEventRecord({
      rankedSubscriptionEnabled: ranked,
      isPaymentRequired: true,
      publicationState: 'PUBLISHED',
      maxCoursesPerAttendee,
    });
    const subscription = {
      ...subscriptionRecord(major),
      subscriptionStatus: 'CONFIRMED',
      updatedAt: new Date(),
      sportsTournamentParticipants: [],
      selectedEvents: [{ id: 'old' }],
    };
    const old = {
      ...eventRecord('old'),
      type: 'MINICURSO',
      majorEvent: major,
      majorEventId: major.id,
      deletedAt: new Date(),
      subscriptions: [{ createdAt: new Date(Date.now() - 5000) }],
      attendances: [],
      publicationState: 'PUBLISHED',
      majorEventSelections: [{ subscription, createdAt: new Date(Date.now() - 5000) }],
    };
    const event = { ...eventRecord('new'), type: 'MINICURSO' };
    const completed = {
      ...old,
      id: 'completed',
      deletedAt: null,
      startDate: new Date(0),
      endDate: new Date(1000),
    };
    const tx = {
      ...createUpsertTransaction(major, event, subscription),
      auditLogEntry: { findMany: jest.fn().mockResolvedValue([]) },
    };
    harness.majorEventSubscriptions.getSelectedEventsForMajorEventSubscription.mockResolvedValue([completed, event]);
    const selectable = [event];
    tx.event.findMany
      .mockReset()
      .mockImplementation(({ select }: { select: Record<string, unknown> }) =>
        select['attendances'] ? [old, completed] : select['subscriptions'] ? [old] : selectable,
      );
    tx.majorEventSubscription.findFirst.mockReset().mockResolvedValue(subscription);
    tx.majorEventSubscriptionEventSelection.findMany.mockResolvedValue([{ eventId: 'old' }, { eventId: 'completed' }]);
    harness.prisma.majorEvent.findFirst.mockResolvedValue(major);
    harness.prisma.event.findMany.mockResolvedValue(selectable);
    harness.prisma.$transaction.mockImplementation((operation: (transaction: unknown) => Promise<unknown>) =>
      operation(tx),
    );
    harness.majorEventSubscriptions.resolveSelfServicePayment.mockReturnValue({
      amountPaid: 4500,
      paymentTier: 'student',
    });
    harness.majorEventSubscriptions.resolveRankedDesiredCounts.mockReturnValue({
      desiredCourses: 2,
      desiredLectures: 0,
      desiredUncategorized: 0,
    });
    const allocator = new CurrentUserMajorEventSubscriptionService(harness.prisma as never, harness.mapper as never);
    harness.majorEventSubscriptions.allocateRankedEventIds.mockImplementation(
      allocator.allocateRankedEventIds.bind(allocator),
    );
    Object.assign(harness.majorEventSubscriptions, {
      remainingRankedDesiredCounts: allocator.remainingRankedDesiredCounts.bind(allocator),
    });
    harness.majorEventSubscriptions.resolveNextSubscriptionStatus.mockReturnValue('WAITING_RECEIPT_UPLOAD');
    const input = { majorEventId: major.id, fromEventId: 'old', selectedEventIds: ['new'], paymentTier: 'student' };
    return { ...harness, input, tx, old, event, selectable };
  }

  it.each([false, true])(
    'previews with no writes, commits the reviewed seats and preserves payment (ranked %s)',
    async (ranked) => {
      const { resolver, tx, auditLog, input, user } = setup(ranked);
      const review = await resolver.reviewMajorSwitch(input, {});
      expect(review).toMatchObject({ ranked, leaving: [{ id: 'old' }], joining: [{ id: 'new' }] });
      expect(tx.majorEventSubscription.update).not.toHaveBeenCalled();
      expect(tx.eventSubscription.updateMany).not.toHaveBeenCalled();
      expect(auditLog.record).not.toHaveBeenCalled();
      const command = { ...input, reviewRevision: review.revision };
      if (ranked) {
        await expect(resolver.upsertCurrentUserMajorEventSubscription(command, {})).rejects.toThrow('Confirme');
        expect(tx.eventSubscription.updateMany).not.toHaveBeenCalled();
      }
      const result = await resolver.upsertCurrentUserMajorEventSubscription(
        { ...command, confirmRankedSwap: ranked },
        {},
      );
      expect(result.selectedEvents.map(({ id }) => id)).toEqual(['completed', 'new']);
      const data = tx.majorEventSubscription.update.mock.calls[0][0].data;
      for (const key of ['subscriptionStatus', 'paymentTier', 'amountPaid', 'paymentDate']) {
        expect(data).not.toHaveProperty(key);
      }
      expect(tx.eventSubscription.updateMany.mock.calls[0][0].where.eventId.in).toEqual(['old']);
      expect(tx.eventSubscription.createMany.mock.calls[0][0].data[0].eventId).toEqual('new');
      expect(auditLog.record).toHaveBeenCalledWith(
        expect.objectContaining({
          actor: user,
          scope: { majorEventId: 'major-1', permission: 'subscription#update' },
          metadata: { previousAllocation: ['old', 'completed'], allocation: ['new', 'completed'] },
        }),
        tx,
      );
    },
  );

  it('rejects a regular swap when the completed course uses the remaining quota', async () => {
    const { resolver, input, tx } = setup(false, 1);
    await expect(resolver.reviewMajorSwitch(input, {})).rejects.toThrow('limite');
    await expect(resolver.upsertCurrentUserMajorEventSubscription(input, {})).rejects.toThrow('limite');
    expect(tx.eventSubscription.updateMany).not.toHaveBeenCalled();
  });

  it('reduces the ranked quota before allocating new seats', async () => {
    const { resolver, input, event, selectable, majorEventSubscriptions } = setup(true);
    selectable.push({
      ...event,
      id: 'second',
      startDate: event.endDate,
      endDate: new Date(+event.endDate + 3600000),
    });
    const review = await resolver.reviewMajorSwitch({ ...input, selectedEventIds: ['new', 'second'] }, {});
    expect(review.joining.map(({ id }) => id)).toEqual(['new']);
    expect(majorEventSubscriptions.allocateRankedEventIds).toHaveBeenCalledWith(
      expect.any(Array),
      { desiredCourses: 1, desiredLectures: 0, desiredUncategorized: 0 },
      expect.any(Object),
    );
  });

  it('refuses a tier change, stale review and a replacement that lost capacity', async () => {
    const { resolver, tx, input, event, majorEventSubscriptions } = setup(false);
    const review = await resolver.reviewMajorSwitch(input, {});
    const command = { ...input, reviewRevision: review.revision };
    majorEventSubscriptions.resolveSelfServicePayment
      .mockReturnValueOnce({ paymentTier: 'other' })
      .mockReturnValueOnce({ paymentTier: 'other' });
    await expect(resolver.upsertCurrentUserMajorEventSubscription(command, {})).rejects.toThrow('mesma faixa');
    event.startDate = new Date(+event.startDate + 60000);
    await expect(resolver.upsertCurrentUserMajorEventSubscription(command, {})).rejects.toThrow('Revise');
    Object.assign(event, { slots: 1 });
    tx.eventSubscription.groupBy.mockResolvedValue([{ eventId: 'new', _count: { _all: 1 } }]);
    await expect(resolver.upsertCurrentUserMajorEventSubscription(command, {})).rejects.toThrow('sem vagas');
    expect(tx.eventSubscription.updateMany).not.toHaveBeenCalled();
  });
});

it('returns cancellation history only from the current registration and its own major event', async () => {
  const { prisma, resolver } = createHarness();
  const subscription = subscriptionRecord(majorEventRecord(), { canceledEventIds: ['old'] });
  prisma.majorEventSubscription.findFirst.mockResolvedValue(subscription);
  prisma.event.findMany.mockResolvedValue([{ id: 'old' }]);
  const schema = buildSchema(
    'type Query { subscription: Subscription } type Subscription { canceledEvents: [Activity] } type Activity { id: ID }',
  );
  const query = () =>
    graphql({
      schema,
      source: '{ subscription { canceledEvents { id } } }',
      rootValue: {
        subscription: (_args: unknown, _context: unknown, info: GraphQLResolveInfo) =>
          resolver.currentUserMajorEventSubscription('major-1', {}, info),
      },
    });
  expect((await query()).data?.subscription).toEqual({ canceledEvents: [{ id: 'old' }] });
  expect(prisma.event.findMany.mock.calls[0][0].where).toMatchObject({
    id: { in: ['old'] },
    canceledAt: { not: null },
    AND: [{ OR: expect.arrayContaining([{ majorEventId: 'major-1' }]) }],
  });
  prisma.majorEventSubscription.findFirst.mockResolvedValue({ ...subscription, canceledEventIds: [] });
  expect((await query()).data?.subscription).toEqual({ canceledEvents: null });
  expect(prisma.event.findMany).toHaveBeenCalledTimes(1);
});
