import { GraphQLSchemaBuilderModule, GraphQLSchemaFactory } from '@nestjs/graphql';
import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { graphql } from 'graphql';
import { Permission } from '@cacic-fct/shared-permissions';
import { EventsResolver } from './resolver';
const { jest } = import.meta;

describe('EventsResolver', () => {
  it('rejects creating a physical location with a description but no name', async () => {
    const prisma = { $transaction: jest.fn() };
    const resolver = new EventsResolver(
      prisma as never,
      {} as never,
      {} as never,
      { assertEventCreateTargetsMutable: jest.fn() } as never,
      { assertPermissions: jest.fn() } as never,
    );

    await expect(resolver.createEvent({ locationDescription: 'Bloco 5' } as never, {} as never)).rejects.toThrow(
      'Informe o nome do local',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a partial update that removes the name while leaving a saved description', async () => {
    const tx = {
      $executeRaw: jest.fn(),
      event: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'event-1', locationName: 'Auditório', locationDescription: 'Bloco 5' }),
        updateMany: jest.fn(),
      },
    };
    const resolver = new EventsResolver(
      { event: tx.event, $transaction: jest.fn((operation) => operation(tx)) } as never,
      {} as never,
      {} as never,
      { assertEventUpdateMutable: jest.fn() } as never,
      {} as never,
    );

    await expect(resolver.updateEvent('event-1', { locationName: null } as never, {} as never)).rejects.toThrow(
      'Informe o nome do local',
    );
    expect(tx.event.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ['youtubeCode', 'https://example.com/video'],
    ['twitchChannel', 'https://twitch.tv/videos/123'],
  ] as const)('rejects invalid %s input instead of clearing the event field', async (field, value) => {
    const prisma = { $transaction: jest.fn() };
    const resolver = new EventsResolver(
      prisma as never,
      {} as never,
      {} as never,
      { assertEventCreateTargetsMutable: jest.fn() } as never,
      { assertPermissions: jest.fn().mockResolvedValue(undefined) } as never,
    );

    await expect(resolver.createEvent({ [field]: value } as never, {} as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refreshes attendance classifications and realtime after an invitation-only edit', async () => {
    const event = {
      id: 'event-1',
      name: 'Evento',
      audience: 'PUBLIC',
      audienceCourseCodes: [],
      eventGroupId: null,
      majorEventId: null,
      attendanceEligibility: 'INVITED_ONLY',
      deletedAt: null,
    };
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      event: {
        findFirst: jest.fn().mockResolvedValue(event),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue(event),
      },
    };
    const prisma = {
      event: { findFirst: jest.fn().mockResolvedValue(event) },
      $transaction: jest.fn((operation) => operation(tx)),
    };
    const attendance = { refreshForEvent: jest.fn() };
    const realtime = { notifyAllConnectedPeople: jest.fn() };
    const invitations = {
      notifyInvited: jest.fn(),
      replaceInvitations: jest.fn().mockResolvedValue({
        invitations: [{ personId: 'new-person' }],
        addedPersonIds: ['new-person'],
        removedPersonIds: [],
      }),
    };
    const resolver = new EventsResolver(
      prisma as never,
      { upsertEvent: jest.fn() } as never,
      realtime as never,
      { assertEventUpdateMutable: jest.fn() } as never,
      {} as never,
      { record: jest.fn() } as never,
      attendance as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      invitations as never,
    );
    await resolver.updateEvent('event-1', { invitationPersonIds: ['new-person'] } as never, {} as never);
    expect(attendance.refreshForEvent).toHaveBeenCalledWith('event-1', tx);
    expect(realtime.notifyAllConnectedPeople).toHaveBeenCalledTimes(1);
  });

  it('serves the admin grouped-event fields through the generated GraphQL schema', async () => {
    const module = await Test.createTestingModule({ imports: [GraphQLSchemaBuilderModule] }).compile();
    try {
      const schema = await module.get(GraphQLSchemaFactory).create([EventsResolver]);
      const group = { id: 'group-1', majorEventId: 'major-1', interestEnabled: true, attendanceEligibility: 'ANYONE' };
      const prisma = {
        event: {
          findFirst: jest.fn(async ({ select }: { select: { eventGroup: { select: Record<string, boolean> } } }) => ({
            id: 'event-1',
            eventGroup: Object.fromEntries(Object.entries(group).filter(([key]) => select.eventGroup.select[key])),
          })),
        },
      };
      const resolver = new EventsResolver(prisma as never, {} as never, {} as never, {} as never, {} as never);
      const eventField = schema.getQueryType()?.getFields()['event'];
      if (!eventField) {
        throw new Error('Event query is missing');
      }
      eventField.resolve = () => resolver.event('event-1');

      const result = await graphql({
        schema,
        source: '{ event(id: "event-1") { id eventGroup { id majorEventId interestEnabled attendanceEligibility } } }',
      });
      expect(result.errors).toBeUndefined();
      expect(result.data).toEqual({ event: { id: 'event-1', eventGroup: group } });
    } finally {
      await module.close();
    }
  });

  it('records event creation inside the event transaction', async () => {
    const event = {
      id: 'event-1',
      name: 'Evento de teste',
      emoji: 'calendar',
      type: 'OTHER',
      description: null,
      shortDescription: null,
      locationDescription: null,
      majorEventId: null,
      eventGroupId: null,
      startDate: new Date('2026-06-22T12:00:00.000Z'),
      endDate: new Date('2026-06-22T13:00:00.000Z'),
    };
    const tx = {
      event: {
        create: jest.fn().mockResolvedValue(event),
      },
      eventGroup: {
        updateMany: jest.fn(),
      },
    };
    const prisma = {
      $transaction: jest.fn((operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx)),
    };
    const typesenseSearch = {
      upsertEvent: jest.fn(),
    };
    const frozenResources = {
      assertEventCreateTargetsMutable: jest.fn(),
    };
    const auditLog = {
      record: jest.fn().mockRejectedValue(new Error('audit unavailable')),
    };
    const authorizationPolicy = {
      assertPermissions: jest.fn().mockResolvedValue(undefined),
    };
    const resolver = new EventsResolver(
      prisma as never,
      typesenseSearch as never,
      {} as never,
      frozenResources as never,
      authorizationPolicy as never,
      auditLog as never,
    );

    await expect(
      resolver.createEvent(
        {
          name: event.name,
          emoji: event.emoji,
          startDate: event.startDate,
          endDate: event.endDate,
          youtubeCode: 'https://youtu.be/video-123',
          twitchChannel: 'https://www.twitch.tv/My_Channel',
        },
        { req: { user: { sub: 'user-1' } } } as never,
      ),
    ).rejects.toThrow('audit unavailable');

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.event.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ youtubeCode: 'video-123', twitchChannel: 'my_channel' }),
      }),
    );
    expect(auditLog.record).toHaveBeenCalledWith(expect.objectContaining({ entityId: event.id }), tx);
    expect(typesenseSearch.upsertEvent).not.toHaveBeenCalled();
  });

  it('uses SQL search when event access is scoped before pagination', async () => {
    const prisma = {
      event: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    const typesenseSearch = {
      isEnabled: jest.fn().mockReturnValue(true),
      searchEvents: jest.fn(),
    };
    const authorizationPolicy = {
      accessibleEventTargets: jest.fn().mockResolvedValue({
        eventIds: new Set(['event-1']),
        majorEventIds: new Set<string>(),
        eventGroupIds: new Set<string>(),
      }),
    };
    const resolver = new EventsResolver(
      prisma as never,
      typesenseSearch as never,
      {} as never,
      {} as never,
      authorizationPolicy as never,
    );

    await expect(
      resolver.events(
        { req: { user: { sub: 'user-1' } } } as never,
        'aula',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        0,
        10,
      ),
    ).resolves.toEqual([]);

    expect(authorizationPolicy.accessibleEventTargets).toHaveBeenCalledWith({ sub: 'user-1' }, Permission.Event.Read);
    expect(typesenseSearch.searchEvents).not.toHaveBeenCalled();
    expect(prisma.event.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: [
            {
              OR: [
                {
                  id: {
                    in: ['event-1'],
                  },
                },
              ],
            },
          ],
          name: {
            contains: 'aula',
            mode: 'insensitive',
          },
        }),
        take: 10,
      }),
    );
  });

  it('keeps explicit group and major-event filters when applying membership flags', async () => {
    const prisma = { event: { findMany: jest.fn().mockResolvedValue([]) } };
    const authorizationPolicy = { accessibleEventTargets: jest.fn().mockResolvedValue(null) };
    const resolver = new EventsResolver(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      authorizationPolicy as never,
    );
    const context = { req: { user: { sub: 'user-1' } } } as never;

    await resolver.events(context, undefined, undefined, undefined, 'major-1', 'group-1', true, true);
    expect(prisma.event.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { deletedAt: null, eventGroupId: 'group-1', majorEventId: 'major-1' } }),
    );

    prisma.event.findMany.mockClear();
    await expect(
      resolver.events(context, undefined, undefined, undefined, 'major-1', 'group-1', false, true),
    ).resolves.toEqual([]);
    await expect(
      resolver.events(context, undefined, undefined, undefined, 'major-1', 'group-1', true, false),
    ).resolves.toEqual([]);
    expect(prisma.event.findMany).not.toHaveBeenCalled();
  });

  it('uses Typesense rank for unscoped event searches before applying pagination', async () => {
    const prisma = {
      event: {
        findMany: jest.fn().mockResolvedValue([{ id: 'event-b' }, { id: 'event-a' }]),
      },
    };
    const typesenseSearch = {
      isEnabled: jest.fn().mockReturnValue(true),
      searchEvents: jest.fn().mockResolvedValue({
        available: true,
        ids: ['event-a', 'event-b'],
      }),
    };
    const authorizationPolicy = {
      accessibleEventTargets: jest.fn().mockResolvedValue(null),
    };
    const resolver = new EventsResolver(
      prisma as never,
      typesenseSearch as never,
      {} as never,
      {} as never,
      authorizationPolicy as never,
    );

    await expect(
      resolver.events(
        { req: { user: { sub: 'user-1' } } } as never,
        ' aula ',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        1,
        1,
      ),
    ).resolves.toEqual([{ id: 'event-b' }]);

    expect(typesenseSearch.searchEvents).toHaveBeenCalledWith('aula', 2);
    expect(prisma.event.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          deletedAt: null,
          id: {
            in: ['event-a', 'event-b'],
          },
        },
        skip: 0,
        take: 2,
      }),
    );
  });

  it('uses scalar event snapshots for update audit records', async () => {
    const previousEndDate = new Date();
    const updatedEndDate = new Date(previousEndDate.getTime() + 60 * 60 * 1_000);
    const eventStartDate = new Date();
    const previousAudit = {
      id: 'event-1',
      name: 'Evento antigo',
      endDate: previousEndDate,
      majorEventId: 'major-old',
      eventGroupId: null,
      publicationState: 'PUBLISHED',
    };
    const updatedDetail = {
      id: 'event-1',
      name: 'Evento novo',
      emoji: 'calendar',
      type: 'OTHER',
      description: null,
      shortDescription: null,
      locationDescription: null,
      majorEventId: 'major-new',
      majorEvent: {
        id: 'major-new',
        name: 'Grande evento',
      },
      eventGroupId: null,
      eventGroup: null,
      startDate: eventStartDate,
      endDate: updatedEndDate,
    };
    const updatedAudit = {
      id: 'event-1',
      name: 'Evento novo',
      endDate: updatedDetail.endDate,
      majorEventId: 'major-new',
      eventGroupId: null,
      publicationState: 'PUBLISHED',
      scheduledPublishAt: null,
      publishedAt: new Date(),
    };
    const tx = {
      event: {
        findFirst: jest.fn().mockResolvedValue(previousAudit),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValueOnce(updatedDetail).mockResolvedValue(updatedAudit),
      },
      eventGroup: {
        updateMany: jest.fn(),
      },
    };
    const prisma = {
      event: {
        findFirst: jest.fn().mockResolvedValue({ eventGroupId: null }),
      },
      $transaction: jest.fn((operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx)),
    };
    const typesenseSearch = {
      upsertEvent: jest.fn(),
    };
    const frozenResources = {
      assertEventUpdateMutable: jest.fn(),
    };
    const authorizationPolicy = {
      assertPermissions: jest.fn(),
    };
    const auditLog = {
      record: jest.fn(),
    };
    const attendanceCategories = {
      refreshForEvent: jest.fn().mockResolvedValue(undefined),
    };
    const attendanceRealtime = {
      notifyAllConnectedPeople: jest.fn().mockResolvedValue(undefined),
    };
    const sportsMutationEvents = {
      publishForBackingEvent: jest.fn(),
    };
    const ticketIssuance = {
      alignActiveTicketExpirations: jest.fn().mockResolvedValue(1),
      lockEventExpirationAlignment: jest.fn().mockResolvedValue(undefined),
    };
    const resolver = new EventsResolver(
      prisma as never,
      typesenseSearch as never,
      attendanceRealtime as never,
      frozenResources as never,
      authorizationPolicy as never,
      auditLog as never,
      attendanceCategories as never,
      undefined,
      undefined,
      undefined,
      undefined,
      sportsMutationEvents as never,
      undefined,
      ticketIssuance as never,
    );

    await expect(
      resolver.updateEvent(
        'event-1',
        {
          name: 'Evento novo',
          endDate: updatedDetail.endDate,
          majorEventId: 'major-new',
          eventGroupId: null,
          shouldAllowOralAttendance: false,
          publishAfterUpdate: true,
        } as never,
        { req: { user: { sub: 'user-1' } } } as never,
      ),
    ).resolves.toBe(updatedDetail);

    expect(tx.event.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: 'Evento novo',
          shouldAllowOralAttendance: false,
          publicationState: 'PUBLISHED',
          scheduledPublishAt: null,
          publishedAt: expect.any(Date),
          publicationUpdatedBy: 'user-1',
        }),
      }),
    );
    expect(authorizationPolicy.assertPermissions).toHaveBeenCalledWith({ sub: 'user-1' }, [Permission.Event.Update], {
      majorEventId: 'major-new',
    });
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: expect.objectContaining({
          majorEventId: 'major-new',
          eventGroupId: null,
        }),
      }),
      tx,
    );
    expect(auditLog.record.mock.calls[0][0].before).not.toHaveProperty('publicationState');
    expect(auditLog.record.mock.calls[0][0].after).not.toHaveProperty('publicationState');
    expect(auditLog.record.mock.calls[0][0].after).not.toHaveProperty('scheduledPublishAt');
    expect(auditLog.record.mock.calls[0][0].after).not.toHaveProperty('publishedAt');
    expect(auditLog.record.mock.calls[0][0].after).not.toHaveProperty('majorEvent');
    expect(auditLog.record.mock.calls[0][0].after).not.toHaveProperty('eventGroup');
    expect(ticketIssuance.lockEventExpirationAlignment).toHaveBeenCalledWith(tx, 'event-1', 'UPDATE');
    expect(ticketIssuance.lockEventExpirationAlignment.mock.invocationCallOrder[0]).toBeLessThan(
      tx.event.updateMany.mock.invocationCallOrder[0],
    );
    expect(ticketIssuance.alignActiveTicketExpirations).toHaveBeenCalledWith(tx, 'event-1', {
      scope: 'EVENT_END_ONLY',
      actorUserId: 'user-1',
      permission: Permission.Event.Update,
    });
    expect(sportsMutationEvents.publishForBackingEvent).toHaveBeenCalledWith('event-1');
    expect(attendanceCategories.refreshForEvent).toHaveBeenCalledWith('event-1', tx);
    expect(attendanceRealtime.notifyAllConnectedPeople).toHaveBeenCalledTimes(1);
  });

  it.each([
    [false, true],
    [true, true],
    [false, false],
    [true, false],
  ])(
    'audits publication separately with content changes %s and publishing %s',
    async (contentChanged, publishAfterUpdate) => {
      const eventStartDate = new Date();
      const eventEndDate = new Date(eventStartDate.getTime() + 60 * 60 * 1_000);
      const previousAudit = {
        id: 'event-1',
        name: 'Evento antigo',
        majorEventId: 'major-new',
        eventGroupId: null,
        publicationState: publishAfterUpdate ? 'DRAFT' : 'PUBLISHED',
        publishedAt: null,
      };
      const updatedDetail = {
        id: 'event-1',
        name: contentChanged ? 'Evento novo' : 'Evento antigo',
        emoji: 'calendar',
        type: 'OTHER',
        description: null,
        shortDescription: null,
        locationDescription: null,
        majorEventId: 'major-new',
        majorEvent: {
          id: 'major-new',
          name: 'Grande evento',
        },
        eventGroupId: null,
        eventGroup: null,
        startDate: eventStartDate,
        endDate: eventEndDate,
      };
      const updatedAudit = {
        id: 'event-1',
        name: contentChanged ? 'Evento novo' : 'Evento antigo',
        majorEventId: 'major-new',
        eventGroupId: null,
        publicationState: publishAfterUpdate ? 'PUBLISHED' : 'DRAFT',
        scheduledPublishAt: null,
        publishedAt: new Date(),
        publicationUpdatedBy: 'user-1',
      };
      const tx = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        event: {
          findFirst: jest.fn().mockResolvedValue(previousAudit),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findUniqueOrThrow: jest
            .fn()
            .mockResolvedValueOnce(updatedDetail)
            .mockResolvedValueOnce(updatedAudit)
            .mockResolvedValueOnce(updatedDetail),
        },
        eventGroup: {
          updateMany: jest.fn(),
        },
      };
      const prisma = {
        event: {
          findFirst: jest.fn().mockResolvedValue({
            eventGroupId: null,
            majorEventId: null,
            publicationState: 'PUBLISHED',
            publishedAt: new Date('2026-06-20T12:00:00.000Z'),
          }),
        },
        $transaction: jest.fn((operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx)),
      };
      const typesenseSearch = {
        upsertEvent: jest.fn(),
      };
      const frozenResources = {
        assertEventUpdateMutable: jest.fn(),
      };
      const authorizationPolicy = {
        assertPermissions: jest.fn(),
      };
      const auditLog = {
        record: jest.fn(),
      };
      const attendanceCategories = {
        refreshForEvent: jest.fn().mockResolvedValue(undefined),
      };
      const attendanceRealtime = {
        notifyAllConnectedPeople: jest.fn().mockResolvedValue(undefined),
      };
      const sportsMutationEvents = {
        publishForBackingEvent: jest.fn(),
      };
      const resolver = new EventsResolver(
        prisma as never,
        typesenseSearch as never,
        attendanceRealtime as never,
        frozenResources as never,
        authorizationPolicy as never,
        auditLog as never,
        attendanceCategories as never,
        undefined,
        undefined,
        undefined,
        undefined,
        sportsMutationEvents as never,
      );

      await expect(
        resolver.updateEvent(
          'event-1',
          {
            name: contentChanged ? 'Evento novo' : 'Evento antigo',
            majorEventId: 'major-new',
            eventGroupId: null,
            shouldAllowOralAttendance: false,
            publishAfterUpdate,
          } as never,
          { req: { user: { sub: 'user-1' } } } as never,
        ),
      ).resolves.toBe(updatedDetail);

      expect(tx.event.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: contentChanged ? 'Evento novo' : 'Evento antigo',
            shouldAllowOralAttendance: false,
            publicationState: publishAfterUpdate ? 'PUBLISHED' : 'DRAFT',
            scheduledPublishAt: null,
            ...(publishAfterUpdate ? { publishedAt: expect.any(Date) } : {}),
            publicationUpdatedBy: 'user-1',
          }),
        }),
      );
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.event.findFirst.mock.invocationCallOrder[0]);
      expect(tx.$executeRaw.mock.calls[0]?.[0].join('${value}')).toContain('FROM "events"');
      expect(tx.$executeRaw.mock.calls[0]?.[0].join('${value}')).toContain('"deletedAt" IS NULL');
      expect(tx.$executeRaw.mock.calls[0]?.[0].join('${value}')).toContain('FOR UPDATE');
      expect(tx.$executeRaw.mock.calls[0]?.[1]).toBe('event-1');
      expect(authorizationPolicy.assertPermissions).toHaveBeenCalledWith({ sub: 'user-1' }, [Permission.Event.Update], {
        majorEventId: 'major-new',
      });
      expect(auditLog.record).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: expect.objectContaining({
            majorEventId: 'major-new',
            eventGroupId: null,
          }),
        }),
        tx,
      );
      expect(auditLog.record).toHaveBeenCalledTimes(2);
      expect(auditLog.record.mock.calls.every(([, transaction]) => transaction === tx)).toBe(true);
      expect(auditLog.record.mock.calls[0][0].before).not.toHaveProperty('publicationState');
      expect(auditLog.record.mock.calls[0][0].after).not.toHaveProperty('publicationState');
      expect(auditLog.record.mock.calls[0][0].after).not.toHaveProperty('scheduledPublishAt');
      expect(auditLog.record.mock.calls[0][0].after).not.toHaveProperty('publishedAt');
      expect(auditLog.record.mock.calls[0][0].after).not.toHaveProperty('majorEvent');
      expect(auditLog.record.mock.calls[0][0].after).not.toHaveProperty('eventGroup');
      expect(auditLog.record).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          before: { publicationState: publishAfterUpdate ? 'DRAFT' : 'PUBLISHED', publishedAt: null },
          after: {
            publicationState: publishAfterUpdate ? 'PUBLISHED' : 'DRAFT',
            scheduledPublishAt: null,
            publishedAt: expect.any(Date),
            publicationUpdatedBy: 'user-1',
          },
          actor: { sub: 'user-1' },
          summary: publishAfterUpdate ? 'Conteúdo publicado.' : 'Evento retornado para rascunho.',
          metadata: { category: 'publication-lifecycle' },
          squashWindowMs: 0,
          force: true,
        }),
        tx,
      );
      expect(sportsMutationEvents.publishForBackingEvent).toHaveBeenCalledWith('event-1');
      expect(attendanceCategories.refreshForEvent).not.toHaveBeenCalled();
      expect(attendanceRealtime.notifyAllConnectedPeople).toHaveBeenCalledTimes(1);
    },
  );

  it('uses the locked event snapshot when a content update does not request publication', async () => {
    const stalePublishedAt = new Date('2026-06-20T12:00:00.000Z');
    const currentEvent = {
      id: 'event-1',
      name: 'Evento antigo',
      majorEventId: null,
      eventGroupId: null,
      publicationState: 'DRAFT',
      publishedAt: null,
    };
    const updatedDetail = {
      id: 'event-1',
      name: 'Evento atualizado',
      emoji: 'calendar',
      type: 'OTHER',
      description: null,
      shortDescription: null,
      locationDescription: null,
      majorEventId: null,
      majorEvent: null,
      eventGroupId: null,
      eventGroup: null,
      startDate: new Date('2026-06-22T12:00:00.000Z'),
      endDate: new Date('2026-06-22T13:00:00.000Z'),
    };
    const updatedAudit = { ...currentEvent, name: updatedDetail.name };
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      event: {
        findFirst: jest.fn().mockResolvedValue(currentEvent),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValueOnce(updatedDetail).mockResolvedValue(updatedAudit),
      },
      eventGroup: { updateMany: jest.fn() },
    };
    const prisma = {
      event: {
        findFirst: jest.fn().mockResolvedValue({
          majorEventId: null,
          eventGroupId: null,
          publicationState: 'PUBLISHED',
          publishedAt: stalePublishedAt,
        }),
      },
      $transaction: jest.fn((operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx)),
    };
    const auditLog = { record: jest.fn() };
    const resolver = new EventsResolver(
      prisma as never,
      { upsertEvent: jest.fn() } as never,
      { notifyAllConnectedPeople: jest.fn() } as never,
      { assertEventUpdateMutable: jest.fn() } as never,
      { assertPermissions: jest.fn() } as never,
      auditLog as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { publishForBackingEvent: jest.fn() } as never,
    );

    await expect(
      resolver.updateEvent(
        'event-1',
        { name: updatedDetail.name, majorEventId: null, eventGroupId: null, publishAfterUpdate: false } as never,
        { req: { user: { sub: 'user-1' } } } as never,
      ),
    ).resolves.toBe(updatedDetail);

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.event.findFirst.mock.invocationCallOrder[0]);
    expect(tx.$executeRaw.mock.calls[0]?.[0].join('${value}')).toContain('FROM "events"');
    expect(tx.$executeRaw.mock.calls[0]?.[0].join('${value}')).toContain('FOR UPDATE');
    expect(tx.$executeRaw.mock.calls[0]?.[1]).toBe('event-1');
    expect(tx.event.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.event.updateMany.mock.calls[0]?.[0].data).not.toHaveProperty('publicationState');
    expect(tx.event.updateMany.mock.calls[0]?.[0].data).not.toHaveProperty('publishedAt');
    expect(auditLog.record).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        before: { id: 'event-1', name: 'Evento antigo', majorEventId: null, eventGroupId: null },
        after: { id: 'event-1', name: 'Evento atualizado', majorEventId: null, eventGroupId: null },
      }),
      tx,
    );
  });

  it('clones selected reusable event settings without copying the online attendance code', async () => {
    const source = {
      id: 'event-source',
      name: 'Oficina de Git',
      creditMinutes: 120,
      startDate: new Date('2026-07-01T12:00:00.000Z'),
      endDate: new Date('2026-07-01T14:00:00.000Z'),
      type: 'MINICURSO',
      emoji: '🧪',
      description: 'Descrição',
      shortDescription: 'Resumo',
      latitude: -22.1,
      longitude: -51.4,
      locationDescription: 'Laboratório 1',
      majorEventId: 'major-1',
      eventGroupId: 'group-1',
      allowSubscription: true,
      subscriptionStartDate: new Date('2026-06-01T12:00:00.000Z'),
      subscriptionEndDate: new Date('2026-06-30T12:00:00.000Z'),
      slots: 40,
      autoSubscribe: true,
      shouldIssueCertificate: true,
      shouldIssueCertificateForNonPayingAttendees: true,
      shouldIssueCertificateForNonSubscribedAttendees: false,
      shouldCollectAttendance: true,
      isOnlineAttendanceAllowed: true,
      shouldProvideSubscriberListToLecturer: true,
      onlineAttendanceCode: 'ABCD',
      onlineAttendanceStartDate: new Date('2026-07-01T12:00:00.000Z'),
      onlineAttendanceEndDate: new Date('2026-07-01T14:00:00.000Z'),
      isPubliclyListed: false,
      displayLecturerProfile: false,
      youtubeCode: 'video',
      buttonText: 'Abrir',
      buttonLink: 'https://example.com',
      deletedAt: null,
      createdAt: new Date('2026-06-01T12:00:00.000Z'),
      createdById: 'creator',
      updatedAt: new Date('2026-06-01T12:00:00.000Z'),
      updatedById: 'creator',
      lecturers: [{ personId: 'person-1' }],
      attendances: [
        {
          personId: 'person-2',
          attendedAt: new Date('2026-07-01T12:30:00.000Z'),
        },
      ],
      certificateConfigs: [
        {
          name: 'Participante',
          certificateTemplateId: 'template-1',
          certificateText: 'Texto',
          shouldAutofillSecondPage: true,
          secondPageText: 'Verso',
          isActive: true,
          issuedTo: 'ATTENDEE',
          certificateFields: { workload: '2h' },
          attendeeEligibility: 'REGISTERED_ONLY',
        },
      ],
    };
    const created = {
      ...source,
      id: 'event-clone',
      name: 'Oficina de Git 2027',
      onlineAttendanceCode: null,
      lecturers: [],
      attendances: [],
    };
    const tx = {
      event: {
        create: jest.fn().mockResolvedValue(created),
        findFirst: jest.fn().mockResolvedValue({ majorEventId: 'major-1' }),
        findMany: jest.fn().mockResolvedValue([{ majorEventId: 'major-1' }]),
        updateMany: jest.fn(),
      },
      eventGroup: {
        findMany: jest.fn().mockResolvedValue([{ id: 'group-1', majorEventId: 'major-1' }]),
        updateMany: jest.fn(),
      },
      certificateConfig: {
        create: jest.fn(),
      },
      eventAttendance: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const prisma = {
      event: {
        findFirst: jest.fn().mockResolvedValue(source),
      },
      eventGroup: {
        findFirst: jest.fn().mockResolvedValue({
          shouldIssueCertificate: true,
          shouldIssueCertificateForNonPayingAttendees: true,
          shouldIssueCertificateForNonSubscribedAttendees: true,
        }),
      },
      $transaction: jest.fn((operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx)),
    };
    const typesenseSearch = {
      upsertEvent: jest.fn(),
    };
    const frozenResources = {
      assertEventCreateTargetsMutable: jest.fn(),
    };
    const authorizationPolicy = {
      assertPermissions: jest.fn(),
    };
    const auditLog = {
      record: jest.fn(),
    };
    const attendanceCategories = {
      refreshForEventPersons: jest.fn(),
    };
    const resolver = new EventsResolver(
      prisma as never,
      typesenseSearch as never,
      {} as never,
      frozenResources as never,
      authorizationPolicy as never,
      auditLog as never,
      attendanceCategories as never,
    );

    await expect(
      resolver.cloneEvent(
        'event-source',
        {
          name: 'Oficina de Git 2027',
          parts: {
            lecturers: true,
            certificateConfig: true,
            subscriptionSettings: true,
            attendanceSettings: true,
            attendances: true,
            place: true,
            visibility: true,
          },
        },
        { req: { user: { sub: 'admin-1' } } } as never,
      ),
    ).resolves.toBe(created);

    expect(tx.event.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: 'Oficina de Git 2027',
          allowSubscription: true,
          shouldCollectAttendance: true,
          onlineAttendanceCode: null,
          onlineAttendanceStartDate: source.onlineAttendanceStartDate,
          onlineAttendanceEndDate: source.onlineAttendanceEndDate,
          isPubliclyListed: false,
          displayLecturerProfile: false,
          lecturers: {
            create: [
              {
                person: {
                  connect: {
                    id: 'person-1',
                  },
                },
                createdById: 'admin-1',
              },
            ],
          },
        }),
      }),
    );
    expect(tx.certificateConfig.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: 'Participante',
        scope: 'EVENT',
        eventId: 'event-clone',
        certificateTemplateId: 'template-1',
        attendeeEligibility: 'REGISTERED_ONLY',
      }),
    });
    expect(tx.eventAttendance.createMany).toHaveBeenCalledWith({
      data: [
        {
          personId: 'person-2',
          eventId: 'event-clone',
          attendedAt: new Date('2026-07-01T12:30:00.000Z'),
          createdById: 'admin-1',
          committedById: 'admin-1',
          createdByMethod: 'EVENT_DUPLICATION',
        },
      ],
    });
    expect(attendanceCategories.refreshForEventPersons).toHaveBeenCalledWith(['event-clone'], ['person-2'], tx, true);
    expect(prisma.event.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          attendances: {
            where: { status: 'PRESENT' },
            select: {
              personId: true,
              attendedAt: true,
            },
          },
        }),
      }),
    );
    expect(authorizationPolicy.assertPermissions).toHaveBeenCalledWith(
      { sub: 'admin-1' },
      [Permission.EventLecturer.Read],
      {
        eventId: 'event-source',
      },
    );
    expect(authorizationPolicy.assertPermissions).toHaveBeenCalledWith(
      { sub: 'admin-1' },
      [Permission.CertificateConfig.Read],
      {
        eventId: 'event-source',
      },
    );
    expect(authorizationPolicy.assertPermissions).toHaveBeenCalledWith({ sub: 'admin-1' }, [Permission.Event.Create], {
      majorEventId: 'major-1',
    });
    expect(authorizationPolicy.assertPermissions).toHaveBeenCalledWith({ sub: 'admin-1' }, [Permission.Event.Create], {
      eventGroupId: 'group-1',
    });
    expect(authorizationPolicy.assertPermissions).toHaveBeenCalledWith(
      { sub: 'admin-1' },
      [Permission.EventLecturer.Create],
      {
        majorEventId: 'major-1',
        eventGroupId: 'group-1',
      },
    );
    expect(authorizationPolicy.assertPermissions).toHaveBeenCalledWith(
      { sub: 'admin-1' },
      [Permission.CertificateConfig.Create],
      {
        majorEventId: 'major-1',
        eventGroupId: 'group-1',
      },
    );
    expect(authorizationPolicy.assertPermissions).toHaveBeenCalledWith(
      { sub: 'admin-1' },
      [Permission.EventAttendance.Read],
      {
        eventId: 'event-source',
      },
    );
    expect(authorizationPolicy.assertPermissions).toHaveBeenCalledWith(
      { sub: 'admin-1' },
      [Permission.EventAttendance.Collect],
      {
        majorEventId: 'major-1',
        eventGroupId: 'group-1',
      },
    );
    expect(authorizationPolicy.assertPermissions).toHaveBeenCalledTimes(8);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        entityId: 'event-clone',
        summary: 'Evento criado como cópia de Oficina de Git, com 1 registro de presença copiado.',
        metadata: {
          copiedAttendances: {
            sourceEventId: 'event-source',
            count: 1,
            creationMethod: 'EVENT_DUPLICATION',
          },
        },
      }),
      tx,
    );
  });

  it('requires global create permission when cloning a standalone event', async () => {
    const prisma = {
      event: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'event-source',
          name: 'Evento independente',
          majorEventId: null,
          eventGroupId: null,
          lecturers: [],
        }),
      },
      $transaction: jest.fn(),
    };
    const authorizationPolicy = {
      assertPermissions: jest.fn().mockRejectedValue(new Error('Missing Event.Create permission')),
    };
    const frozenResources = {
      assertEventCreateTargetsMutable: jest.fn(),
    };
    const resolver = new EventsResolver(
      prisma as never,
      {} as never,
      {} as never,
      frozenResources as never,
      authorizationPolicy as never,
    );
    const user = { sub: 'event-reader' };

    await expect(resolver.cloneEvent('event-source', null, { req: { user } } as never)).rejects.toThrow(
      'Missing Event.Create permission',
    );

    expect(authorizationPolicy.assertPermissions).toHaveBeenCalledWith(user, [Permission.Event.Create], {});
    expect(frozenResources.assertEventCreateTargetsMutable).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

it('edits a canceled activity without republishing or reindexing it as active', async () => {
  const event = {
    id: 'canceled',
    name: 'Oficina',
    canceledAt: new Date(),
    deletedAt: new Date(),
    audience: 'PUBLIC',
    audienceCourseCodes: [],
    eventGroupId: null,
    majorEventId: null,
    publicationState: 'PUBLISHED',
  };
  const tx = {
    $executeRaw: jest.fn(),
    event: {
      findFirst: jest.fn().mockResolvedValue(event),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ ...event, name: 'Atualizada' }),
    },
  };
  const effects = { syncEvent: jest.fn(), upsertEvent: jest.fn() };
  const resolver = new EventsResolver(
    { event: tx.event, $transaction: jest.fn((fn) => fn(tx)) } as never,
    {} as never,
    {} as never,
    { assertEventUpdateMutable: jest.fn() } as never,
    {} as never,
    undefined,
    undefined,
    undefined,
    undefined,
    effects as never,
  );
  await expect(resolver.event(event.id)).resolves.toMatchObject({ canceledAt: event.canceledAt });
  await resolver.updateEvent(event.id, { name: 'Atualizada' }, {});
  const { where, data } = tx.event.updateMany.mock.calls[0][0];
  expect(where.OR).toEqual([{ deletedAt: null }, { canceledAt: { not: null } }]);
  expect(data).not.toHaveProperty('publicationState');
  expect(data).not.toHaveProperty('deletedAt');
  expect(data).not.toHaveProperty('canceledAt');
  expect(effects.syncEvent).toHaveBeenCalledWith(event.id);
  expect(effects.upsertEvent).not.toHaveBeenCalled();
  await expect(resolver.updateEvent(event.id, { publishAfterUpdate: true }, {})).rejects.toThrow('cancelado');
});

it.each([true, false])('persists schedule delivery only when publishAfterUpdate is %s', async (publishAfterUpdate) => {
  const event = {
    id: 'event',
    name: 'Oficina',
    publicationState: 'PUBLISHED',
    startDate: new Date('2099-05-01T12:00Z'),
    endDate: new Date('2099-05-01T14:00Z'),
  };
  const updated = { ...event, startDate: new Date('2099-05-01T13:00Z'), updatedAt: new Date() };
  const outbox = { create: jest.fn() };
  const updateMany = jest.fn().mockResolvedValue({ count: 1 });
  const tx = {
    $executeRaw: jest.fn(),
    event: {
      findFirst: jest.fn().mockResolvedValue(event),
      updateMany,
      findUniqueOrThrow: jest.fn(() => ({ ...updated, ...updateMany.mock.calls[0][0].data })),
    },
    eventScheduleDeliveryOutbox: outbox,
  };
  const effects = { requestScheduleNoticeFlush: jest.fn(), upsertEvent: jest.fn() };
  const resolver = new EventsResolver(
    { event: tx.event, $transaction: jest.fn((fn) => fn(tx)) } as never,
    {} as never,
    {} as never,
    { assertEventUpdateMutable: jest.fn() } as never,
    {} as never,
    undefined,
    undefined,
    undefined,
    undefined,
    effects as never,
  );

  await expect(
    resolver.updateEvent(event.id, { startDate: updated.startDate, publishAfterUpdate }, {}),
  ).resolves.toMatchObject({
    startDate: updated.startDate,
    publicationState: publishAfterUpdate ? 'PUBLISHED' : 'DRAFT',
  });
  if (publishAfterUpdate) {
    expect(outbox.create).toHaveBeenCalledWith({
      data: { eventId: event.id, revision: updated.updatedAt, canceled: false, projectionEventIds: [event.id] },
    });
    expect(effects.requestScheduleNoticeFlush).toHaveBeenCalledTimes(1);
    expect(effects.upsertEvent).not.toHaveBeenCalled();
  } else {
    expect(outbox.create).not.toHaveBeenCalled();
    expect(effects.requestScheduleNoticeFlush).not.toHaveBeenCalled();
  }
});
