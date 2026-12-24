import { ConflictException } from '@nestjs/common';
import { alternatives } from './alternatives';
import { checkReview, registrationSchedule, requireChange, scheduleChanges, switchReview } from './changes';
const { jest } = import.meta;

const date = (hour: number) => new Date(Date.UTC(2031, 3, 4, hour));
const source = {
  id: 'source',
  name: 'Original',
  emoji: '📚',
  type: 'OTHER' as const,
  updatedAt: date(4),
  startDate: date(12),
  endDate: date(13),
  majorEventId: null,
  eventGroupId: null,
  isVirtual: false,
  locationDescription: null,
  locationName: 'Auditório',
  isPubliclyListed: true,
  publicationState: 'PUBLISHED',
  subscriptions: [{ createdAt: date(2) }],
  majorEventSelections: [],
};
const edits = [4, 3, 1].map((hour) => ({
  entityId: 'source',
  firstRecordedAt: date(hour),
  changedFields: ['startDate'],
  before: { startDate: date(hour + 6).toISOString() },
}));

describe('registration recovery', () => {
  it('reconstructs only changes after enrollment and ignores a move that was undone', async () => {
    const previous = registrationSchedule(source, date(2), edits);
    expect(previous.startDate).toEqual(date(9));
    const tx = {
      event: { findMany: jest.fn().mockResolvedValue([previous]) },
      auditLogEntry: { findMany: jest.fn().mockResolvedValue(edits) },
    };
    await expect(scheduleChanges(tx as never, 'me', date(5))).resolves.toEqual([]);
    await expect(requireChange(tx as never, 'me', source.id, null, date(5))).rejects.toThrow('não está disponível');
  });

  it('shows a cancellation to an automatic participant without a seat or selection', async () => {
    const cancellation = {
      ...source,
      canceledAt: date(4),
      deletedAt: date(4),
      subscriptions: [],
      cancellationParticipants: [{ reviewedRevision: null as string | null }],
    };
    const tx = { event: { findMany: jest.fn().mockResolvedValue([cancellation]) } };
    await expect(scheduleChanges(tx as never, 'me', date(5))).resolves.toMatchObject([
      { kind: 'CANCELED', reviewed: false, confirmed: false, event: { id: 'source' } },
    ]);
    expect(tx.event.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            { canceledAt: { not: null }, cancellationParticipants: { some: { personId: 'me' } } },
          ]),
        }),
      }),
    );
    const [notice] = await scheduleChanges(tx as never, 'me', date(5));
    cancellation.cancellationParticipants[0].reviewedRevision = notice.revision;
    cancellation.updatedAt = date(5);
    await expect(scheduleChanges(tx as never, 'me', date(6))).resolves.toMatchObject([
      { revision: notice.revision, reviewed: true },
    ]);

    cancellation.name = 'Novo nome';
    const [updated] = await scheduleChanges(tx as never, 'me', date(6));
    expect(updated).toMatchObject({ reviewed: false, event: { name: 'Novo nome' } });
    expect(updated.revision).not.toBe(notice.revision);
  });

  it('shows conflicts across calendar dates and keeps unpublished details private', async () => {
    const tx = {
      event: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            source,
            { ...source, id: 'hidden', publicationState: 'UNPUBLISHED', unpublishedAt: date(3), name: 'Private' },
            { ...source, id: 'gone', eventGroup: { deletedAt: date(4) } },
          ])
          .mockResolvedValueOnce([
            source,
            { ...source, id: 'overlap' },
            { ...source, id: 'adjacent', startDate: date(13), endDate: date(14) },
          ]),
      },
      auditLogEntry: { findMany: jest.fn().mockResolvedValue(edits) },
    };
    const changes = await scheduleChanges(tx as never, 'me', date(5));
    expect(changes[0]).toMatchObject({ kind: 'MOVED', previousStart: date(9), conflicts: [{ id: 'overlap' }] });
    expect(changes[1].event).toEqual({ id: 'hidden', name: 'Atividade indisponível' });
    expect(changes[2].kind).toBe('CANCELED');
  });

  it('excludes an entire group with a full child, a conflicting activity and a closed option', async () => {
    const candidate = { ...source, slots: 1, _count: { subscriptions: 0 }, eventGroupId: 'group' };
    const tx = {
      eventSubscription: {
        findFirstOrThrow: jest.fn().mockResolvedValue({ id: 'seat' }),
        findMany: jest.fn().mockResolvedValue([{ id: 'seat', event: { ...source, attendances: [] } }]),
      },
      event: {
        findFirstOrThrow: jest.fn().mockResolvedValue(source),
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              ...source,
              id: 'busy',
              startDate: date(14),
              endDate: date(16),
              subscriptions: [],
              lecturers: [],
              attendanceCollectors: [],
              sportsMatch: { id: 'match' },
            },
            {
              ...source,
              id: 'interest',
              subscriptions: [],
              lecturers: [],
              attendanceCollectors: [],
              sportsMatch: null,
            },
          ])
          .mockResolvedValueOnce([
            { ...candidate, id: 'free' },
            { ...candidate, id: 'full', _count: { subscriptions: 1 } },
            { ...candidate, eventGroupId: null, id: 'overlap', endDate: date(15) },
            { ...candidate, eventGroupId: null, id: 'closed', subscriptionStartDate: date(8) },
            { ...candidate, eventGroupId: null, id: 'fits', endDate: date(14) },
          ]),
      },
    };
    const result = await alternatives(
      tx as never,
      'me',
      {
        event: source,
        kind: 'MOVED',
        revision: 'v',
        reviewed: false,
        ranked: false,
        confirmed: true,
        conflicts: [],
      },
      date(5),
    );
    expect(result.map((events) => events.map((event) => event.id))).toEqual([['fits']]);
  });

  it('rejects stale review, different allocation or a missing replacement', () => {
    const review = switchReview([source], [{ ...source, id: 'new' }], true, 'version-1');
    expect(() => checkReview(review, review.revision)).not.toThrow();
    expect(() => checkReview(review, 'other')).toThrow(ConflictException);
    expect(() => switchReview([source], [], true, null)).toThrow('vaga');
  });
});

it('acknowledges only the current revision and interrupts again for a later change', async () => {
  const registration = { id: 'seat', createdAt: date(2), reviewedScheduleRevision: null };
  const event = { ...source, subscriptions: [registration] };
  const tx = {
    event: { findMany: jest.fn().mockResolvedValue([event]) },
    auditLogEntry: { findMany: jest.fn().mockResolvedValue(edits) },
  };
  const [first] = await scheduleChanges(tx as never, 'me', date(5));
  expect(first.reviewed).toBe(false);
  Object.assign(registration, { reviewedScheduleRevision: first.revision });
  expect((await scheduleChanges(tx as never, 'me', date(5)))[0].reviewed).toBe(true);
  event.startDate = date(11);
  expect((await scheduleChanges(tx as never, 'me', date(5)))[0].reviewed).toBe(false);
});

it('shows the former session to a participant automatically moved by the organizer', async () => {
  const event = {
    ...source,
    id: 'replacement',
    name: 'Nova turma',
    subscriptions: [{ id: 'seat', createdAt: date(1), replacedAt: date(3), replacedEventId: source.id }],
  };
  const tx = {
    event: {
      findMany: jest.fn().mockResolvedValueOnce([event]).mockResolvedValueOnce([source]).mockResolvedValueOnce([]),
    },
    auditLogEntry: { findMany: jest.fn().mockResolvedValue([]) },
  };
  expect(await scheduleChanges(tx as never, 'me', date(5))).toMatchObject([
    {
      kind: 'REPLACED',
      reviewed: false,
      previousName: source.name,
      event: { name: 'Nova turma' },
    },
  ]);
});

it('replays every schedule edit after the acknowledged baseline and detects parent unpublication', async () => {
  const event = {
    ...source,
    locationName: 'Sala 3',
    subscriptions: [{ id: 'seat', createdAt: date(1), reviewedScheduleRevision: 'old', reviewedScheduleAt: date(3) }],
  };
  const hidden = {
    ...event,
    id: 'hidden-by-parent',
    majorEvent: { id: 'parent', publicationState: 'DRAFT', unpublishedAt: null },
  };
  const tx = {
    event: {
      findMany: jest
        .fn()
        .mockResolvedValueOnce([event, hidden])
        .mockResolvedValueOnce([{ ...event, id: 'overlap' }]),
    },
    auditLogEntry: {
      findMany: jest.fn().mockResolvedValue([
        {
          entityType: 'MAJOR_EVENT',
          entityId: 'parent',
          firstRecordedAt: date(5),
          changedFields: ['publicationState'],
          before: { publicationState: 'PUBLISHED' },
        },
        {
          entityId: event.id,
          firstRecordedAt: date(5),
          changedFields: ['locationName'],
          before: { locationName: 'Sala 2' },
        },
        {
          entityId: event.id,
          firstRecordedAt: date(4),
          changedFields: ['startDate'],
          before: { startDate: date(10).toISOString() },
        },
        {
          entityId: event.id,
          firstRecordedAt: date(2),
          changedFields: ['locationName'],
          before: { locationName: 'Sala 1' },
        },
      ]),
    },
  };
  expect(await scheduleChanges(tx as never, 'me', date(6))).toMatchObject([
    { kind: 'MOVED', previousStart: date(10), previousLocation: 'Sala 2', conflicts: [{ id: 'overlap' }] },
    { kind: 'UNAVAILABLE', event: { id: hidden.id, name: 'Atividade indisponível' } },
  ]);
});
