import { standaloneReview } from '../recovery/alternatives';
import { activeParents } from '../recovery/changes';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AuditLogEntityType, AuditLogOperation } from '@prisma/client';
import { CurrentUserEventSubscriptionService } from './subscription.service';
import { PUBLIC_EVENT_WHERE } from '../../public-events/models';
import { requiredMajorEventImageLicenseAgreementWhere } from './image-license-agreement';
const { jest } = import.meta;

describe('CurrentUserEventSubscriptionService', () => {
  it('requires explicit image-license acceptance when a target enables it', () => {
    const service = new CurrentUserEventSubscriptionService({} as never, {} as never, {} as never, {} as never);

    expect(() => service.ensureImageLicenseAgreementAccepted(true, false, 'event event-1')).toThrow(
      BadRequestException,
    );
    expect(() => service.ensureImageLicenseAgreementAccepted(true, null, 'event event-1')).toThrow(BadRequestException);
    expect(() => service.ensureImageLicenseAgreementAccepted(true, true, 'event event-1')).not.toThrow();
    expect(() => service.ensureImageLicenseAgreementAccepted(false, false, 'event event-1')).not.toThrow();
  });

  it('orders pending image-license interruptions across major events, events, and groups', async () => {
    const prisma = {
      majorEventSubscription: {
        findMany: jest.fn().mockResolvedValue([
          {
            majorEventId: 'major-1',
            majorEvent: {
              startDate: new Date('2026-07-02T10:00:00.000Z'),
              rankedSubscriptionEnabled: true,
            },
          },
        ]),
      },
      eventSubscription: {
        findMany: jest.fn().mockResolvedValue([
          {
            eventId: 'event-1',
            event: { startDate: new Date('2026-07-01T10:00:00.000Z') },
          },
        ]),
      },
      eventGroupSubscription: {
        findMany: jest.fn().mockResolvedValue([
          {
            eventGroupId: 'group-1',
            eventGroup: {
              events: [{ id: 'event-2', startDate: new Date('2026-07-03T10:00:00.000Z') }],
            },
          },
        ]),
      },
    };
    const service = new CurrentUserEventSubscriptionService(prisma as never, {} as never, {} as never, {} as never);

    await expect(service.listRequiredImageLicenseAgreementInterruptions('person-1')).resolves.toEqual([
      {
        targetType: 'EVENT',
        eventId: 'event-1',
        majorEventId: null,
        rankedSubscriptionEnabled: null,
        displayOrder: 0,
      },
      {
        targetType: 'MAJOR_EVENT',
        eventId: null,
        majorEventId: 'major-1',
        rankedSubscriptionEnabled: true,
        displayOrder: 1,
      },
      {
        targetType: 'EVENT',
        eventId: 'event-2',
        majorEventId: null,
        rankedSubscriptionEnabled: null,
        displayOrder: 2,
      },
    ]);

    expect(prisma.majorEventSubscription.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: requiredMajorEventImageLicenseAgreementWhere('person-1', expect.any(Date)),
      }),
    );
  });

  it('records group subscriptions with their own audit entity type', async () => {
    const subscription = {
      id: 'group-subscription-1',
      eventGroupId: 'group-1',
      imageLicenseAgreementAccepted: false,
      createdAt: new Date('2026-06-21T12:00:00.000Z'),
      eventGroup: {},
    };
    const event = {
      id: 'event-1',
      eventGroupId: 'group-1',
      majorEventId: null,
      allowSubscription: true,
      subscriptionStartDate: null,
      subscriptionEndDate: null,
      startDate: new Date('2099-01-01T12:00:00.000Z'),
      slots: null,
    };
    const tx = {
      event: { findMany: jest.fn().mockResolvedValue([event]) },
      eventGroupSubscription: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(subscription),
      },
      eventSubscription: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([{ eventId: 'event-1', eventGroupSubscriptionId: null }])
          .mockResolvedValueOnce([{ event: { id: 'event-1' } }]),
        updateMany: jest.fn(),
        createMany: jest.fn(),
      },
    };
    const prisma = {
      $transaction: jest.fn((operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx)),
    };
    const mapper = {
      mapCurrentUserEventGroupSubscription: jest.fn().mockReturnValue({ id: subscription.id }),
    };
    const auditLog = {
      record: jest.fn(),
    };
    const service = new CurrentUserEventSubscriptionService(
      prisma as never,
      mapper as never,
      {} as never,
      { refresh: jest.fn() } as never,
      auditLog as never,
    );

    await service.subscribeCurrentUserEventGroup('person-1', 'group-1');

    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: AuditLogEntityType.EVENT_GROUP_SUBSCRIPTION,
        entityId: subscription.id,
        after: {
          id: subscription.id,
          eventGroupId: 'group-1',
          personId: 'person-1',
          imageLicenseAgreementAccepted: false,
          eventIds: ['event-1'],
        },
      }),
      tx,
    );
    expect(auditLog.record.mock.calls[0][0].after).not.toHaveProperty('eventGroup');
  });

  it('requires standalone event subscriptions to target publicly listed events', async () => {
    const tx = {
      event: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const prisma = {
      $transaction: jest.fn((operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx)),
    };
    const service = new CurrentUserEventSubscriptionService(prisma as never, {} as never, {} as never, {} as never);

    await expect(service.subscribeCurrentUserEvent('person-1', 'hidden-event')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    expect(tx.event.findFirst).toHaveBeenCalledWith({
      where: {
        AND: [PUBLIC_EVENT_WHERE, activeParents, { id: 'hidden-event' }],
      },
      select: expect.any(Object),
    });
  });

  it('blocks a direct subscription when the event group supplies the effective major-event parent', async () => {
    const tx = {
      event: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'event-1',
          majorEventId: null,
          eventGroupId: 'group-1',
          eventGroup: { majorEventId: 'major-1' },
        }),
      },
    };
    const prisma = {
      $transaction: jest.fn((operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx)),
    };
    const service = new CurrentUserEventSubscriptionService(prisma as never, {} as never, {} as never, {} as never);

    await expect(service.subscribeCurrentUserEvent('person-1', 'event-1')).rejects.toThrow(
      'belongs to major event major-1',
    );
  });

  it('allows an existing user to accept an image-license agreement after a standalone event has started', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-08-16T12:00:00.000Z'));

    try {
      const event = {
        id: 'event-1',
        eventGroupId: null,
        majorEventId: null,
        allowSubscription: true,
        subscriptionStartDate: null,
        subscriptionEndDate: null,
        startDate: new Date(Date.now() - 60_000),
        slots: null,
        requiresImageLicenseAgreement: true,
        eventGroup: null,
      };
      const existingSubscription = {
        id: 'subscription-1',
        imageLicenseAgreementAccepted: false,
      };
      const tx = {
        event: { findFirst: jest.fn().mockResolvedValue(event) },
        eventSubscription: {
          findFirst: jest.fn().mockResolvedValue(existingSubscription),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
      };
      const prisma = {
        $transaction: jest.fn((operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx)),
      };
      const mapper = { mapPublicEvent: jest.fn().mockReturnValue({ id: 'event-1' }) };
      const eventForms = {
        submitSubscriptionFlowResponses: jest.fn().mockResolvedValue([]),
        emitResultsDeltas: jest.fn(),
      };
      const auditLog = {
        record: jest.fn().mockResolvedValue(undefined),
      };
      const service = new CurrentUserEventSubscriptionService(
        prisma as never,
        mapper as never,
        {} as never,
        {} as never,
        auditLog as never,
        eventForms as never,
      );

      await expect(
        service.subscribeCurrentUserEvent('person-1', 'event-1', undefined, undefined, true),
      ).resolves.toEqual({ id: 'event-1' });

      expect(tx.eventSubscription.updateMany).toHaveBeenCalledWith({
        where: { id: 'subscription-1', imageLicenseAgreementAccepted: false },
        data: { imageLicenseAgreementAccepted: true },
      });
      expect(auditLog.record).toHaveBeenCalledWith(
        {
          entityType: AuditLogEntityType.EVENT_SUBSCRIPTION,
          entityId: 'subscription-1',
          entityLabel: 'person-1',
          operation: AuditLogOperation.UPDATE,
          actor: undefined,
          before: {
            id: 'subscription-1',
            eventId: 'event-1',
            personId: 'person-1',
            imageLicenseAgreementAccepted: false,
          },
          after: {
            id: 'subscription-1',
            eventId: 'event-1',
            personId: 'person-1',
            imageLicenseAgreementAccepted: true,
          },
          scope: { permission: 'subscription#update', eventId: 'event-1' },
          summary: 'Aceite do termo de uso de imagem registrado pelo usuário.',
        },
        tx,
      );
      expect(tx.eventSubscription.findFirst).toHaveBeenCalled();
      expect(eventForms.emitResultsDeltas).toHaveBeenCalledWith([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('requires standalone event unsubscriptions to target existing non-deleted events', async () => {
    const tx = {
      event: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const prisma = {
      $transaction: jest.fn((operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx)),
    };
    const service = new CurrentUserEventSubscriptionService(prisma as never, {} as never, {} as never, {} as never);

    await expect(service.unsubscribeCurrentUserEvent('person-1', 'hidden-event')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    expect(tx.event.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'hidden-event',
        deletedAt: null,
      },
      select: expect.any(Object),
    });
  });

  it('archives event form responses when a user unsubscribes from a standalone event', async () => {
    const event = {
      id: 'event-1',
      eventGroupId: null,
      majorEventId: null,
      allowSubscription: true,
      subscriptionStartDate: null,
      subscriptionEndDate: null,
      startDate: new Date('2099-01-01T12:00:00.000Z'),
      slots: null,
    };
    const subscription = {
      id: 'subscription-1',
      eventId: 'event-1',
      personId: 'person-1',
      eventGroupSubscriptionId: null,
      createdAt: new Date('2026-07-06T12:00:00.000Z'),
      createdById: null,
      createdByMethod: 'SELF_SUBSCRIPTION',
      deletedAt: null,
    };
    const tx = {
      event: {
        findFirst: jest.fn().mockResolvedValue(event),
      },
      eventSubscription: {
        findFirst: jest.fn().mockResolvedValue(subscription),
        update: jest.fn(),
      },
    };
    const prisma = {
      $transaction: jest.fn((operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx)),
    };
    const mapper = {
      mapPublicEvent: jest.fn().mockReturnValue({ id: 'event-1' }),
    };
    const counters = {
      refresh: jest.fn(),
    };
    const auditLog = {
      record: jest.fn(),
    };
    const eventForms = {
      submitSubscriptionFlowResponses: jest.fn(),
      archiveResponsesForSubscriptionScope: jest.fn().mockResolvedValue(['form-1']),
      emitResultsDeltas: jest.fn(),
    };
    const service = new CurrentUserEventSubscriptionService(
      prisma as never,
      mapper as never,
      {} as never,
      counters as never,
      auditLog as never,
      eventForms as never,
    );

    await expect(service.unsubscribeCurrentUserEvent('person-1', 'event-1')).resolves.toEqual({ id: 'event-1' });

    expect(eventForms.archiveResponsesForSubscriptionScope).toHaveBeenCalledWith(
      tx,
      'person-1',
      {
        majorEventId: null,
        selectedEventIds: new Set(['event-1']),
      },
      expect.any(Date),
    );
    expect(eventForms.emitResultsDeltas).toHaveBeenCalledWith(['form-1']);
  });

  it('loads subscribed group events through active events', async () => {
    const prisma = {
      eventSubscription: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    const service = new CurrentUserEventSubscriptionService(prisma as never, {} as never, {} as never, {} as never);

    await expect(service.getSubscribedEventsByEventGroupSubscription('person-1', ['subscription-1'])).resolves.toEqual(
      new Map(),
    );

    expect(prisma.eventSubscription.findMany).toHaveBeenCalledWith({
      where: {
        personId: 'person-1',
        deletedAt: null,
        eventGroupSubscriptionId: {
          in: ['subscription-1'],
        },
        event: {
          deletedAt: null,
        },
      },
      select: expect.any(Object),
      orderBy: {
        event: {
          startDate: 'asc',
        },
      },
    });
  });

  it('archives a group subscription when its last child event is removed', async () => {
    const event = {
      id: 'event-1',
      eventGroupId: 'group-1',
      majorEventId: null,
      allowSubscription: true,
      subscriptionStartDate: null,
      subscriptionEndDate: null,
      startDate: new Date('2099-01-01T12:00:00.000Z'),
      slots: null,
    };
    const subscription = {
      id: 'subscription-1',
      eventId: 'event-1',
      personId: 'person-1',
      eventGroupSubscriptionId: 'group-subscription-1',
      createdAt: new Date('2026-07-06T12:00:00.000Z'),
      createdById: null,
      createdByMethod: 'SELF_SUBSCRIPTION',
      deletedAt: null,
    };
    const groupSubscription = {
      id: 'group-subscription-1',
      eventGroupId: 'group-1',
      createdAt: new Date('2026-07-06T12:00:00.000Z'),
      imageLicenseAgreementAccepted: false,
      eventGroup: {},
    };
    const tx = {
      event: { findFirst: jest.fn().mockResolvedValue(event) },
      eventSubscription: {
        findFirst: jest.fn().mockResolvedValue(subscription),
        findMany: jest
          .fn()
          .mockResolvedValueOnce([{ eventId: 'event-1' }])
          .mockResolvedValueOnce([]),
        update: jest.fn(),
      },
      eventGroupSubscription: {
        findUnique: jest.fn().mockResolvedValue(groupSubscription),
        update: jest.fn(),
      },
    };
    const prisma = {
      $transaction: jest.fn((operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx)),
    };
    const auditLog = { record: jest.fn() };
    const eventForms = {
      archiveResponsesForSubscriptionScope: jest.fn().mockResolvedValue([]),
      emitResultsDeltas: jest.fn(),
    };
    const service = new CurrentUserEventSubscriptionService(
      prisma as never,
      { mapPublicEvent: jest.fn().mockReturnValue({ id: 'event-1' }) } as never,
      {} as never,
      { refresh: jest.fn() } as never,
      auditLog as never,
      eventForms as never,
    );

    await service.unsubscribeCurrentUserEvent('person-1', 'event-1');

    expect(tx.eventGroupSubscription.update).toHaveBeenCalledWith({
      where: { id: 'group-subscription-1' },
      data: { deletedAt: expect.any(Date) },
    });
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'group-subscription-1', operation: 'DELETE' }),
      tx,
    );
  });

  it('keeps grouped child subscriptions out of the standalone projection', async () => {
    const prisma = {
      eventSubscription: { findMany: jest.fn().mockResolvedValue([]) },
      eventGroupSubscription: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new CurrentUserEventSubscriptionService(prisma as never, {} as never, {} as never, {} as never);

    await expect(service.getCurrentUserSubscribedItems('person-1')).resolves.toEqual([]);
    expect(prisma.eventSubscription.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ eventGroupSubscriptionId: null }) }),
    );
  });

  it('subscribes to event groups using publicly visible child events while preserving active child subscriptions', async () => {
    const tx = {
      event: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      eventGroup: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      eventGroupSubscription: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      eventSubscription: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    const prisma = {
      $transaction: jest.fn((operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx)),
    };
    const service = new CurrentUserEventSubscriptionService(prisma as never, {} as never, {} as never, {} as never);

    await expect(service.subscribeCurrentUserEventGroup('person-1', 'group-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    expect(tx.event.findMany).toHaveBeenCalledWith({
      where: {
        AND: [PUBLIC_EVENT_WHERE, { eventGroupId: 'group-1' }],
      },
      select: expect.any(Object),
      orderBy: {
        startDate: 'asc',
      },
    });
    expect(tx.eventSubscription.findMany).toHaveBeenCalledWith({
      where: {
        personId: 'person-1',
        deletedAt: null,
        event: {
          deletedAt: null,
          eventGroupId: 'group-1',
          majorEventId: null,
        },
      },
      select: expect.any(Object),
    });
  });

  it('blocks a group subscription when its event records inherit the major-event parent from the group', async () => {
    const tx = {
      event: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'event-1',
            majorEventId: null,
            eventGroupId: 'group-1',
            eventGroup: { majorEventId: 'major-1' },
          },
        ]),
      },
      eventGroupSubscription: { findFirst: jest.fn(), create: jest.fn() },
      eventSubscription: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const prisma = {
      $transaction: jest.fn((operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx)),
    };
    const service = new CurrentUserEventSubscriptionService(prisma as never, {} as never, {} as never, {} as never);

    await expect(service.subscribeCurrentUserEventGroup('person-1', 'group-1')).rejects.toThrow(
      'belongs to major event major-1',
    );

    expect(tx.eventGroupSubscription.create).not.toHaveBeenCalled();
  });

  it('enforces subscription-flow forms for every event subscribed through an event group', async () => {
    const groupSubscription = {
      id: 'group-subscription-1',
      eventGroupId: 'group-1',
      createdAt: new Date('2026-07-06T12:00:00.000Z'),
      eventGroup: {},
    };
    const events = [
      {
        id: 'event-1',
        eventGroupId: 'group-1',
        majorEventId: null,
        allowSubscription: true,
        subscriptionStartDate: null,
        subscriptionEndDate: null,
        startDate: new Date('2099-01-01T12:00:00.000Z'),
        slots: null,
      },
      {
        id: 'event-2',
        eventGroupId: 'group-1',
        majorEventId: null,
        allowSubscription: true,
        subscriptionStartDate: null,
        subscriptionEndDate: null,
        startDate: new Date('2099-01-02T12:00:00.000Z'),
        slots: null,
      },
    ];
    const tx = {
      event: {
        findFirst: jest.fn().mockResolvedValue(events[0]),
        findMany: jest.fn().mockResolvedValue(events),
      },
      eventGroupSubscription: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(groupSubscription),
      },
      eventSubscription: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce(events.map((event) => ({ event }))),
        updateMany: jest.fn(),
        createMany: jest.fn(),
      },
    };
    const prisma = {
      $transaction: jest.fn((operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx)),
    };
    const mapper = {
      mapPublicEvent: jest.fn().mockReturnValue({ id: 'event-1' }),
    };
    const eventForms = {
      submitSubscriptionFlowResponses: jest.fn().mockResolvedValue([]),
      archiveResponsesForSubscriptionScope: jest.fn(),
      emitResultsDeltas: jest.fn(),
    };
    const service = new CurrentUserEventSubscriptionService(
      prisma as never,
      mapper as never,
      { refreshForEventPersons: jest.fn() } as never,
      { refresh: jest.fn() } as never,
      { record: jest.fn() } as never,
      eventForms as never,
    );

    await service.subscribeCurrentUserEvent('person-1', 'event-1', undefined, []);

    expect(eventForms.submitSubscriptionFlowResponses).toHaveBeenCalledWith(
      tx,
      'person-1',
      [],
      {
        majorEventId: null,
        selectedEventIds: new Set(['event-1', 'event-2']),
      },
      undefined,
    );
  });
});

describe('standalone schedule switch', () => {
  function setup() {
    const date = (hours: number) => new Date(Date.now() + hours * 3600000);
    const original = {
      id: 'old',
      name: 'Turma A',
      startDate: date(5),
      endDate: date(6),
      deletedAt: date(-1),
      majorEventId: null,
      eventGroupId: null,
      publicationState: 'PUBLISHED',
      isPubliclyListed: true,
      attendances: [],
      subscriptions: [{ createdAt: date(-3) }],
      majorEventSelections: [],
    };
    const enrollment = { id: 'existing', eventId: 'old', personId: 'me', eventGroupSubscriptionId: null };
    const candidate = {
      ...original,
      id: 'new',
      name: 'Turma B',
      allowSubscription: true,
      slots: 1,
      _count: { subscriptions: 0 },
      subscriptions: [],
      deletedAt: null,
    };
    const tx = {
      event: {
        findFirstOrThrow: jest.fn().mockResolvedValue(original),
        findFirst: jest.fn().mockImplementation(({ where }) => (where.id === 'old' ? original : candidate)),
        findMany: jest.fn().mockImplementation(({ select }) => {
          if (select.majorEventSelections) return [original];
          return select._count ? [candidate] : [];
        }),
      },
      auditLogEntry: { findMany: jest.fn().mockResolvedValue([]) },
      eventSubscription: {
        findFirstOrThrow: jest.fn().mockResolvedValue(enrollment),
        findFirst: jest.fn().mockImplementation(({ where }) => (where.eventId === 'old' ? enrollment : null)),
        findMany: jest.fn().mockResolvedValue([{ ...enrollment, event: original }]),
        count: jest.fn().mockImplementation(({ where }) => (where.personId ? 1 : 0)),
        create: jest.fn().mockResolvedValue({ id: 'new-sub', personId: 'me', eventId: 'new' }),
        update: jest.fn(),
      },
    };
    const audit = { record: jest.fn() };
    const forms = {
      submitSubscriptionFlowResponses: jest.fn().mockResolvedValue(['new-form']),
      archiveResponsesForSubscriptionScope: jest.fn().mockResolvedValue(['old-form']),
      emitResultsDeltas: jest.fn(),
    };
    const prisma = { $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) => fn(tx)) };
    const service = new CurrentUserEventSubscriptionService(
      prisma as never,
      { mapPublicEvent: (event: unknown) => event } as never,
      { refreshForAttendance: jest.fn() } as never,
      { refresh: jest.fn() } as never,
      audit as never,
      forms as never,
      { forEvent: jest.fn() } as never,
    );
    const submit = (revision: string) =>
      service.subscribeCurrentUserEvent('me', 'new', { sub: 'actor' } as never, [], false, {
        recovery: { fromEventId: 'old', revision },
      });
    const review = () =>
      standaloneReview(
        tx as never,
        'me',
        {
          event: original,
          revision: 'v',
          reviewed: false,
          confirmed: true,
          ranked: false,
          kind: 'CANCELED',
          conflicts: [],
        },
        'new',
        new Date(),
      );
    return { tx, prisma, audit, forms, submit, review, candidate };
  }

  it('uses one serializable transaction for both audited writes even when the original event was deleted', async () => {
    const { tx, prisma, audit, forms, submit, review } = setup();
    await expect(submit((await review()).revision)).resolves.toMatchObject({ id: 'new' });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
    expect(tx.eventSubscription.create.mock.invocationCallOrder[0]).toBeLessThan(
      tx.eventSubscription.update.mock.invocationCallOrder[0],
    );
    expect(audit.record).toHaveBeenCalledTimes(2);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { sub: 'actor' },
        entityId: 'existing',
        operation: AuditLogOperation.DELETE,
      }),
      tx,
    );
    expect(forms.emitResultsDeltas).toHaveBeenCalledWith(['new-form', 'old-form']);
  });

  it('does not release the old seat if the destination fills or required forms fail', async () => {
    const { tx, forms, submit, review, candidate } = setup();
    const { revision } = await review();
    candidate._count.subscriptions = 1;
    await expect(submit(revision)).rejects.toThrow('disponível');
    expect(tx.eventSubscription.create).not.toHaveBeenCalled();
    candidate._count.subscriptions = 0;
    forms.submitSubscriptionFlowResponses.mockRejectedValue(new Error('Formulário obrigatório'));
    await expect(submit(revision)).rejects.toThrow('obrigatório');
    expect(tx.eventSubscription.update).not.toHaveBeenCalled();
    expect(forms.emitResultsDeltas).not.toHaveBeenCalled();
  });
});
