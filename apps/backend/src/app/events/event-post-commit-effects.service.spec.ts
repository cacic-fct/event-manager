import { Logger } from '@nestjs/common';
import { ANONYMOUS_AUDIENCE, audienceContext } from '../audiences/audience-context';
import { EventPostCommitEffectsService, EventPostCommitRecord } from './event-post-commit-effects.service';
const { jest } = import.meta;

const eventRecord = (overrides: Partial<EventPostCommitRecord> = {}): EventPostCommitRecord => ({
  id: 'event-1',
  name: 'Final de futsal',
  emoji: '⚽',
  type: 'OTHER',
  description: null,
  shortDescription: null,
  locationDescription: 'Ginásio',
  majorEventId: 'major-1',
  eventGroupId: 'group-1',
  shouldIssueCertificate: false,
  shouldCollectAttendance: true,
  isOnlineAttendanceAllowed: false,
  onlineAttendanceCode: null,
  onlineAttendanceStartDate: null,
  onlineAttendanceEndDate: null,
  isPubliclyListed: true,
  publicationState: 'PUBLISHED',
  startDate: new Date('2026-08-12T12:00:00.000Z'),
  endDate: new Date('2026-08-12T13:00:00.000Z'),
  ...overrides,
});

describe('EventPostCommitEffectsService', () => {
  it('keeps the outbox row across queue failures and successful dispatch', async () => {
    jest.useFakeTimers();
    const revision = new Date('2030-04-01T12:00:00Z');
    const item = { eventId: 'event', revision, canceled: false, nextDispatchAt: revision };
    const outbox = {
      findMany: jest.fn().mockResolvedValue([item]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn(),
    };
    const queue = { add: jest.fn().mockRejectedValueOnce(new Error('Redis unavailable')) };
    const service = new EventPostCommitEffectsService(
      { eventScheduleDeliveryOutbox: outbox, $executeRaw: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      queue as never,
    );
    try {
      service.onModuleInit();
      await jest.advanceTimersByTimeAsync(0);
      expect(queue.add).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(60_000);
      expect(queue.add.mock.calls[1]).toEqual(queue.add.mock.calls[0]);
      expect(outbox.updateMany).toHaveBeenCalledWith({
        where: item,
        data: { nextDispatchAt: expect.any(Date) },
      });
      expect(outbox.deleteMany).not.toHaveBeenCalled();
    } finally {
      service.onModuleDestroy();
      jest.useRealTimers();
    }
  });

  it('runs the shared event sitemap, search, and notification effects', async () => {
    const typesense = { upsertEvent: jest.fn(), deleteEvent: jest.fn() };
    const sitemap = { refresh: jest.fn().mockResolvedValue([]) };
    const notifications = { scheduleEvent: jest.fn() };
    const realtime = {
      scope: jest.fn((channel: string) => `scope:${channel}`),
      publish: jest.fn().mockResolvedValue({}),
    };
    const service = new EventPostCommitEffectsService(
      {} as never,
      typesense as never,
      sitemap as never,
      notifications as never,
      realtime as never,
    );
    const event = eventRecord();

    await service.upsertEvent(event);

    expect(sitemap.refresh).toHaveBeenCalledTimes(1);
    expect(typesense.upsertEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        id: event.id,
        name: event.name,
        majorEventId: event.majorEventId,
        eventGroupId: event.eventGroupId,
        publicationState: event.publicationState,
      }),
    );
    expect(notifications.scheduleEvent).toHaveBeenCalledWith(event);
    expect(realtime.publish).toHaveBeenCalledWith(
      'scope:admin-workspace',
      expect.objectContaining({ type: 'CATALOG_INVALIDATED', domain: 'event' }),
    );
    expect(realtime.publish).toHaveBeenCalledWith(
      'scope:public-catalog-v2',
      expect.objectContaining({ type: 'PUBLIC_CATALOG_INVALIDATED', revision: expect.any(String) }),
    );
    expect(realtime.publish.mock.calls[1]?.[1]).not.toHaveProperty('domain');
  });

  it('refreshes text projections and both catalog and workspace streams without scheduling notifications', async () => {
    const event = { ...eventRecord({ description: 'Descrição revisada' }), deletedAt: null };
    const prisma = { event: { findUnique: jest.fn().mockResolvedValue(event) } };
    const typesense = { upsertEvent: jest.fn().mockResolvedValue(undefined) };
    const sitemap = { refresh: jest.fn().mockResolvedValue([]) };
    const notifications = { scheduleEvent: jest.fn() };
    const realtime = {
      scope: (channel: string) => channel,
      publish: jest.fn().mockResolvedValue({}),
    };
    const service = new EventPostCommitEffectsService(
      prisma as never,
      typesense as never,
      sitemap as never,
      notifications as never,
      realtime as never,
    );

    await service.syncEventContent(event.id);

    expect(typesense.upsertEvent).toHaveBeenCalledWith(
      expect.objectContaining({ description: event.description }),
      true,
    );
    expect(sitemap.refresh).toHaveBeenCalledTimes(1);
    expect(notifications.scheduleEvent).not.toHaveBeenCalled();
    expect(realtime.publish).toHaveBeenCalledWith(
      'admin-workspace',
      expect.objectContaining({ type: 'CATALOG_INVALIDATED' }),
    );
    expect(realtime.publish).toHaveBeenCalledWith(
      'public-catalog-v2',
      expect.objectContaining({ type: 'PUBLIC_CATALOG_INVALIDATED' }),
    );
    expect(JSON.stringify(realtime.publish.mock.calls)).not.toContain(event.description);
  });

  it('still publishes an invalidation when a committed event side effect fails', async () => {
    const failure = new Error('Typesense indisponível.');
    const realtime = {
      scope: jest.fn((channel: string) => channel),
      publish: jest.fn().mockResolvedValue({}),
    };
    const service = new EventPostCommitEffectsService(
      {} as never,
      { upsertEvent: jest.fn().mockRejectedValue(failure) } as never,
      { refresh: jest.fn().mockResolvedValue([]) } as never,
      { scheduleEvent: jest.fn() } as never,
      realtime as never,
    );

    await expect(service.upsertEvent(eventRecord())).rejects.toBe(failure);

    expect(realtime.publish).toHaveBeenCalledTimes(2);
  });

  it('keeps post-commit event effects successful when realtime invalidation fails', async () => {
    const realtime = {
      scope: jest.fn((channel: string) => channel),
      publish: jest.fn().mockRejectedValue(new Error('Realtime unavailable')),
    };
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = new EventPostCommitEffectsService(
      {} as never,
      { upsertEvent: jest.fn() } as never,
      { refresh: jest.fn().mockResolvedValue([]) } as never,
      { scheduleEvent: jest.fn() } as never,
      realtime as never,
    );

    try {
      await expect(service.upsertEvent(eventRecord())).resolves.toBeUndefined();
      expect(realtime.publish).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Catalog realtime invalidation failed after event post-commit effects'),
        expect.any(String),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('preserves a post-commit search error when invalidation also fails', async () => {
    const searchFailure = new Error('Typesense unavailable');
    const realtime = {
      scope: jest.fn((channel: string) => channel),
      publish: jest.fn().mockRejectedValue(new Error('Realtime unavailable')),
    };
    const service = new EventPostCommitEffectsService(
      {} as never,
      { upsertEvent: jest.fn().mockRejectedValue(searchFailure) } as never,
      { refresh: jest.fn().mockResolvedValue([]) } as never,
      { scheduleEvent: jest.fn() } as never,
      realtime as never,
    );

    await expect(service.upsertEvent(eventRecord())).rejects.toBe(searchFailure);
  });

  it('reconciles active and deleted backing events after a committed sports mutation', async () => {
    const active = { ...eventRecord(), deletedAt: null };
    const deleted = { ...eventRecord({ id: 'event-2' }), deletedAt: new Date('2026-08-12T14:00:00.000Z') };
    const prisma = {
      event: {
        findMany: jest.fn().mockResolvedValue([active, deleted]),
      },
    };
    const typesense = { upsertEvent: jest.fn(), deleteEvent: jest.fn() };
    const sitemap = { refresh: jest.fn().mockResolvedValue([]) };
    const notifications = { scheduleEvent: jest.fn() };
    const realtime = {
      scope: jest.fn((channel: string) => channel),
      publish: jest.fn().mockResolvedValue({}),
    };
    const service = new EventPostCommitEffectsService(
      prisma as never,
      typesense as never,
      sitemap as never,
      notifications as never,
      realtime as never,
    );

    await service.syncEvents(['event-1', 'event-2', 'missing-event', 'event-1']);

    expect(prisma.event.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['event-1', 'event-2', 'missing-event'] } } }),
    );
    expect(sitemap.refresh).toHaveBeenCalledTimes(1);
    expect(typesense.upsertEvent).toHaveBeenCalledWith(expect.objectContaining({ id: 'event-1' }));
    expect(typesense.deleteEvent).toHaveBeenCalledWith('event-2');
    expect(typesense.deleteEvent).toHaveBeenCalledWith('missing-event');
    expect(notifications.scheduleEvent).toHaveBeenCalledTimes(1);
    expect(realtime.publish).toHaveBeenCalledTimes(2);
    expect(realtime.publish).toHaveBeenCalledWith(
      'admin-workspace',
      expect.objectContaining({ type: 'CATALOG_INVALIDATED', domain: 'event' }),
    );
  });

  it('does not inherit a request audience when rebuilding shared catalog effects', async () => {
    let observedPrincipal: unknown;
    const prisma = {
      event: {
        findMany: jest.fn(async () => {
          observedPrincipal = audienceContext.getStore();
          return [];
        }),
      },
    };
    const service = new EventPostCommitEffectsService(
      prisma as never,
      { deleteEvent: jest.fn() } as never,
      { refresh: jest.fn().mockResolvedValue([]) } as never,
      { scheduleEvent: jest.fn() } as never,
    );

    await audienceContext.run(
      { ...ANONYMOUS_AUDIENCE, userId: 'request-user', isUnesp: true, verifiedCourseCode: '12' },
      () => service.syncEvents(['event-1']),
    );

    expect(observedPrincipal).toEqual({ ...ANONYMOUS_AUDIENCE, bypass: true });
  });

  it('reconciles active and deleted event groups for sports categories', async () => {
    const prisma = {
      eventGroup: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'group-1', name: 'Futsal', emoji: '⚽', majorEventId: 'major-1', deletedAt: null },
          {
            id: 'group-2',
            name: 'Vôlei',
            emoji: '🏐',
            majorEventId: null,
            deletedAt: new Date('2026-08-12T14:00:00.000Z'),
          },
        ]),
      },
    };
    const typesense = { upsertEventGroup: jest.fn(), deleteEventGroup: jest.fn() };
    const service = new EventPostCommitEffectsService(
      prisma as never,
      typesense as never,
      { refresh: jest.fn() } as never,
      { scheduleEvent: jest.fn() } as never,
    );

    await service.syncEventGroups(['group-1', 'group-2', 'missing-group']);

    expect(typesense.upsertEventGroup).toHaveBeenCalledWith({
      id: 'group-1',
      name: 'Futsal',
      emoji: '⚽',
      majorEventId: 'major-1',
    });
    expect(typesense.deleteEventGroup).toHaveBeenCalledWith('group-2');
    expect(typesense.deleteEventGroup).toHaveBeenCalledWith('missing-group');
  });

  it('invalidates the catalog for event deletion and event-group reconciliation', async () => {
    const realtime = {
      scope: jest.fn((channel: string) => `scope:${channel}`),
      publish: jest.fn().mockResolvedValue({}),
    };
    const prisma = {
      eventGroup: {
        findMany: jest.fn().mockResolvedValue([{ id: 'group-1', name: 'Futsal', deletedAt: null }]),
      },
    };
    const typesense = {
      deleteEvent: jest.fn(),
      upsertEventGroup: jest.fn(),
    };
    const service = new EventPostCommitEffectsService(
      prisma as never,
      typesense as never,
      { refresh: jest.fn().mockResolvedValue([]) } as never,
      { scheduleEvent: jest.fn() } as never,
      realtime as never,
    );

    await service.deleteEvent('event-deleted');
    await service.syncEventGroups(['group-1']);

    expect(typesense.deleteEvent).toHaveBeenCalledWith('event-deleted');
    expect(realtime.publish).toHaveBeenCalledTimes(4);
    expect(realtime.publish).toHaveBeenCalledWith(
      'scope:admin-workspace',
      expect.objectContaining({ type: 'CATALOG_INVALIDATED', domain: 'event' }),
    );
    expect(realtime.publish).toHaveBeenCalledWith(
      'scope:admin-workspace',
      expect.objectContaining({ type: 'CATALOG_INVALIDATED', domain: 'event-group' }),
    );
  });

  it('propagates strict event search failures requested by recovery', async () => {
    const failure = new Error('Typesense unavailable');
    const event = { ...eventRecord(), deletedAt: null };
    const prisma = { event: { findMany: jest.fn().mockResolvedValue([event]) } };
    const typesense = {
      isEnabled: () => true,
      upsertEvent: jest.fn().mockRejectedValue(failure),
      deleteEvent: jest.fn(),
    };
    const sitemap = { refresh: jest.fn().mockResolvedValue([]) };
    const notifications = { scheduleEvent: jest.fn() };
    const realtime = { scope: jest.fn((channel: string) => channel), publish: jest.fn().mockResolvedValue({}) };
    const service = new EventPostCommitEffectsService(
      prisma as never,
      typesense as never,
      sitemap as never,
      notifications as never,
      realtime as never,
    );

    await expect(service.syncEvents(['event-1'], { throwOnSearchError: true })).rejects.toBe(failure);

    expect(typesense.upsertEvent).toHaveBeenCalledWith(expect.objectContaining({ id: 'event-1' }), true);
  });

  it('propagates strict event-group search failures requested by recovery', async () => {
    const failure = new Error('Typesense group index unavailable');
    const prisma = {
      eventGroup: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'group-1', name: 'Grupo', emoji: '📁', majorEventId: null, deletedAt: null }]),
      },
    };
    const typesense = { upsertEventGroup: jest.fn().mockRejectedValue(failure), deleteEventGroup: jest.fn() };
    const realtime = { scope: jest.fn((channel: string) => channel), publish: jest.fn().mockResolvedValue({}) };
    const service = new EventPostCommitEffectsService(
      prisma as never,
      typesense as never,
      { refresh: jest.fn() } as never,
      { scheduleEvent: jest.fn() } as never,
      realtime as never,
    );

    await expect(service.syncEventGroups(['group-1'], { throwOnSearchError: true })).rejects.toBe(failure);

    expect(typesense.upsertEventGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 'group-1' }), true);
  });

  it('propagates catalog invalidation failures for schedule projection retries', async () => {
    const failure = new Error('Redis unavailable');
    const event = { ...eventRecord(), deletedAt: null };
    const realtime = { scope: jest.fn((channel: string) => channel), publish: jest.fn().mockRejectedValue(failure) };
    const typesense = { isEnabled: () => false, upsertEvent: jest.fn() };
    const service = new EventPostCommitEffectsService(
      { event: { findMany: jest.fn().mockResolvedValue([event]) } } as never,
      typesense as never,
      { refresh: jest.fn() } as never,
      { scheduleEvent: jest.fn() } as never,
      realtime as never,
    );

    await expect(
      service.syncEvents(['event-1'], { throwOnSearchError: true, throwOnRealtimeError: true }),
    ).rejects.toBe(failure);
    expect(typesense.upsertEvent).toHaveBeenCalledWith(expect.objectContaining({ id: 'event-1' }));
    expect(realtime.publish).toHaveBeenCalledWith('admin-workspace', expect.any(Object), { throwOnError: true });
  });

  it('invalidates both catalogs even when schedule sitemap refresh fails', async () => {
    const failure = new Error('Sitemap unavailable');
    const realtime = { scope: jest.fn((channel: string) => channel), publish: jest.fn().mockResolvedValue({}) };
    const service = new EventPostCommitEffectsService(
      {} as never,
      { isEnabled: () => false } as never,
      { refresh: jest.fn().mockRejectedValue(failure) } as never,
      {} as never,
      realtime as never,
    );

    await expect(
      service.syncEvents(['event-1'], { throwOnSearchError: true, throwOnRealtimeError: true }),
    ).rejects.toBe(failure);
    expect(realtime.publish).toHaveBeenCalledWith('admin-workspace', expect.any(Object), { throwOnError: true });
    expect(realtime.publish).toHaveBeenCalledWith('public-catalog-v2', expect.any(Object), { throwOnError: true });
  });

  it('retries schedule projections with current state when a concurrent deletion overtakes an index write', async () => {
    const active = { ...eventRecord(), deletedAt: null };
    const deleted = { ...active, deletedAt: new Date('2026-08-12T14:00:00.000Z') };
    let current = active as typeof active | typeof deleted;
    const typesense = {
      isEnabled: () => true,
      upsertEvent: jest.fn(async () => {
        current = deleted;
      }),
      deleteEvent: jest.fn(),
    };
    const service = new EventPostCommitEffectsService(
      { event: { findMany: jest.fn(async () => [current]) } } as never,
      typesense as never,
      { refresh: jest.fn() } as never,
      { scheduleEvent: jest.fn() } as never,
    );
    const options = { throwOnSearchError: true, throwOnRealtimeError: true };

    await expect(service.syncEvents(['event-1'], options)).rejects.toThrow('As atividades mudaram');
    await expect(service.syncEvents(['event-1'], options)).resolves.toBeUndefined();
    expect(typesense.upsertEvent).toHaveBeenCalledTimes(1);
    expect(typesense.deleteEvent).toHaveBeenCalledWith('event-1', true);
  });

  it('refreshes sitemap and both catalogs even when recovery has no row IDs', async () => {
    const sitemap = { refresh: jest.fn().mockResolvedValue([]) };
    const realtime = {
      scope: jest.fn((channel: string) => `scope:${channel}`),
      publish: jest.fn().mockResolvedValue({}),
    };
    const service = new EventPostCommitEffectsService(
      {} as never,
      {} as never,
      sitemap as never,
      {} as never,
      realtime as never,
    );

    await service.refreshCatalogsAndSitemap();

    expect(sitemap.refresh).toHaveBeenCalledTimes(1);
    expect(realtime.publish).toHaveBeenNthCalledWith(
      1,
      'scope:admin-workspace',
      expect.objectContaining({ type: 'CATALOG_INVALIDATED', domain: 'event' }),
    );
    expect(realtime.publish).toHaveBeenNthCalledWith(
      2,
      'scope:public-catalog-v2',
      expect.objectContaining({ type: 'PUBLIC_CATALOG_INVALIDATED' }),
    );
  });

  it('does not publish when an empty event reconciliation has no committed target', async () => {
    const realtime = {
      scope: jest.fn(),
      publish: jest.fn(),
    };
    const service = new EventPostCommitEffectsService(
      { event: { findMany: jest.fn() } } as never,
      {} as never,
      {} as never,
      {} as never,
      realtime as never,
    );

    await service.syncEvents([]);
    await service.syncEventGroups(['', '']);

    expect(realtime.publish).not.toHaveBeenCalled();
  });
});
