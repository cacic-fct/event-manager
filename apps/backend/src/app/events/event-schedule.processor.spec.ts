import { jest } from '@jest/globals';
import { EventScheduleProcessor } from './event-schedule.processor';

describe('schedule notification delivery', () => {
  const data = { eventId: 'event', revision: new Date().toISOString() };
  let prisma: {
    auditLogEntry: { findMany: jest.Mock };
    event: { findMany: jest.Mock; findFirst: jest.Mock };
    people: { findMany: jest.Mock };
  };
  let notifications: { mapPersonToRecipient: jest.Mock; notifyScheduleChange: jest.Mock };
  let schedule: EventScheduleProcessor;
  const outbox = { findUnique: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() };
  const effects = { syncEvents: jest.fn(async () => undefined) };
  const forms = { emitResultsDeltas: jest.fn(async () => undefined) };
  beforeEach(() => {
    prisma = {
      auditLogEntry: {
        findMany: jest.fn().mockResolvedValue([
          {
            entityId: 'event',
            firstRecordedAt: new Date('2030-01-02'),
            before: { startDate: '2099-01-01T12:00:00Z' },
            changedFields: ['startDate'],
          },
        ]),
      },
      event: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'event',
              name: 'Evento',
              publicationState: 'PUBLISHED',
              isPubliclyListed: true,
              startDate: new Date('2099-01-01T13:00:00Z'),
              endDate: new Date('2099-01-01T15:00:00Z'),
              subscriptions: [{ id: 'seat', createdAt: new Date('2030-01-01') }],
              majorEventSelections: [],
            },
          ])
          .mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue({
          id: 'event',
          name: 'Evento',
        }),
      },
      people: { findMany: jest.fn().mockResolvedValue([{ id: 'person', userId: 'user', name: 'Participante' }]) },
    };
    notifications = {
      mapPersonToRecipient: jest.fn().mockReturnValue({ subscriberId: 'user' }),
      notifyScheduleChange: jest.fn().mockResolvedValue(true),
    };
    const audiences = {
      principalForStoredUser: async () => ({
        personIds: ['person'],
        isUnesp: false,
        verifiedCourseCode: null,
        bypass: false,
      }),
    } as never;
    jest.clearAllMocks();
    outbox.findUnique.mockResolvedValue({ projectionEventIds: [], formIds: [], recipientSnapshot: false });
    Object.assign(prisma, { eventScheduleDeliveryOutbox: outbox });
    schedule = new EventScheduleProcessor(
      prisma as never,
      notifications as never,
      audiences,
      effects as never,
      forms as never,
    );
  });

  it('skips a duplicate queue job when the delivery was already cleared', async () => {
    outbox.findUnique.mockResolvedValue(null);
    await schedule.process({ data: { ...data, change: 'CANCELED' } } as never);
    expect(prisma.people.findMany).not.toHaveBeenCalled();
    expect(outbox.deleteMany).not.toHaveBeenCalled();
  });

  it('notifies transferred participants about the canceled source without exposing it to excluded audiences', async () => {
    prisma.people.findMany.mockResolvedValue([
      { id: 'p', userId: 'a' },
      { id: 'q', userId: 'b' },
    ]);
    prisma.event.findFirst.mockResolvedValueOnce(null);
    outbox.findUnique.mockResolvedValue({ projectionEventIds: [], formIds: [], recipientSnapshot: true });
    await schedule.process({ data: { ...data, change: 'CANCELED' } } as never);
    expect(notifications.notifyScheduleChange).toHaveBeenCalledTimes(1);
    expect(notifications.notifyScheduleChange).toHaveBeenCalledWith(
      expect.objectContaining({ canceled: true, eventId: 'event' }),
    );
    expect(prisma.people.findMany.mock.calls[0][0].where.eventCancellations).toEqual({ some: { eventId: 'event' } });
    expect(outbox.deleteMany).toHaveBeenCalledTimes(1);
  });

  it('requires published major events for both direct and group links on cancellation notices', async () => {
    const parent = { deletedAt: null, publicationState: 'PUBLISHED' };
    await schedule.process({ data: { ...data, change: 'CANCELED' } } as never);
    expect(prisma.event.findFirst).toHaveBeenCalledWith({
      where: {
        id: data.eventId,
        AND: [
          expect.anything(),
          {
            canceledAt: new Date(data.revision),
            publicationState: 'PUBLISHED',
            isPubliclyListed: true,
            AND: [
              { OR: [{ majorEventId: null }, { majorEvent: parent }] },
              {
                OR: [
                  { eventGroupId: null },
                  { eventGroup: { deletedAt: null, OR: [{ majorEventId: null }, { majorEvent: parent }] } },
                ],
              },
            ],
          },
        ],
      },
      select: { name: true },
    });
  });

  it('signals a failed schedule delivery to the queue for retry', async () => {
    notifications.notifyScheduleChange.mockResolvedValue(false);
    await expect(schedule.process({ data: { ...data, change: 'RESCHEDULED' } } as never)).rejects.toThrow('entrega');
    expect(outbox.deleteMany).not.toHaveBeenCalled();
  });

  it('delivers cancellation notices during a projection failure and retries only unfinished work', async () => {
    const pending = {
      projectionEventIds: ['event', 'replacement'],
      formIds: ['form'],
      recipientSnapshot: true,
      notificationCompleted: false,
    };
    outbox.findUnique.mockResolvedValueOnce(pending).mockResolvedValueOnce({
      ...pending,
      formIds: [],
      notificationCompleted: true,
    });
    effects.syncEvents.mockRejectedValueOnce(new Error('Search unavailable'));
    const job = { data: { ...data, change: 'CANCELED' } } as never;
    await expect(schedule.process(job)).rejects.toThrow('Search unavailable');
    expect(notifications.notifyScheduleChange).toHaveBeenCalledTimes(1);
    expect(outbox.updateMany).toHaveBeenCalledWith({ where: expect.anything(), data: { notificationCompleted: true } });
    expect(outbox.updateMany).toHaveBeenCalledWith({ where: expect.anything(), data: { formIds: [] } });
    expect(outbox.updateMany).toHaveBeenCalledTimes(2);
    expect(outbox.deleteMany).not.toHaveBeenCalled();
    await schedule.process(job);
    expect(effects.syncEvents).toHaveBeenLastCalledWith(['event', 'replacement'], {
      throwOnSearchError: true,
      throwOnRealtimeError: true,
    });
    expect(forms.emitResultsDeltas).toHaveBeenCalledWith(['form'], { throwOnError: true });
    expect(forms.emitResultsDeltas).toHaveBeenCalledTimes(1);
    expect(notifications.notifyScheduleChange).toHaveBeenCalledTimes(1);
    expect(outbox.updateMany).toHaveBeenLastCalledWith({ where: expect.anything(), data: { projectionEventIds: [] } });
    expect(outbox.deleteMany).toHaveBeenCalledTimes(1);
  });

  it('skips a rescheduling notice when the original schedule was restored', async () => {
    prisma.auditLogEntry.findMany.mockResolvedValue([]);
    await schedule.process({ data: { ...data, change: 'RESCHEDULED' } } as never);
    expect(notifications.notifyScheduleChange).not.toHaveBeenCalled();
  });
});
