import { ForbiddenException } from '@nestjs/common';
import { Permission } from '@cacic-fct/shared-permissions';
import { type ImpactEvent, ruleChanges, scenarios } from './schedule-impact';
import { ScheduleImpactResolver } from './schedule-impact.resolver';
const { jest } = import.meta;

function event(id: string, hour: number, ...participants: string[]): ImpactEvent {
  return {
    id,
    name: id,
    startDate: new Date(Date.UTC(2030, 1, 2, hour)),
    endDate: new Date(Date.UTC(2030, 1, 2, hour + 1)),
    eventGroupId: null,
    isVirtual: false,
    locationName: 'Sala 1',
    lecturers: [{ personId: 'speaker' }],
    majorEventSelections: [],
    subscriptions: participants.map((personId) => ({ personId })),
  };
}

describe('schedule impact', () => {
  it('counts unique people across simultaneous events, distinguishes changed pairs and excludes adjacent slots', () => {
    const before = event('target', 12, 'one', 'two', 'three');
    const proposed = event('target', 13, 'one', 'two', 'three');
    const others = [
      event('old', 12, 'one', 'three'),
      { ...event('first', 13, 'one', 'two'), locationName: '  SALA   1 ' },
      { ...event('second', 13, 'two'), isVirtual: true },
      event('later', 14, 'three'),
    ];
    const results = scenarios([before], [proposed], others);
    expect(results[0]).toMatchObject({
      conflicts: 2,
      newConflicts: 2,
      resolved: 1,
      rooms: ['first'],
      speakers: ['first', 'second'],
    });
    expect(results[1]).toMatchObject({ conflicts: 2, newConflicts: 0, resolved: 0 });
    expect(results[4]).toMatchObject({ conflicts: 1, newConflicts: 1 });
    expect(proposed.startDate.getUTCHours()).toBe(13);
  });

  it('allows shared group time while still flagging room and lecturer collisions', () => {
    const group = ['a', 'b'].map((id) => ({ ...event(id, 9, 'one'), eventGroupId: 'g' }));
    expect(scenarios(group, group, [])[0]).toMatchObject({
      conflicts: 0,
      rooms: ['a e b'],
      speakers: ['a e b'],
    });
    expect(scenarios([], [], [])).toEqual([]);
  });

  it('describes changed certificate and attendance settings while omitting unchanged fields', () => {
    expect(
      ruleChanges(
        { shouldIssuePartialCertificate: true, shouldCollectAttendance: false, slots: 10 },
        { shouldIssuePartialCertificate: false, shouldCollectAttendance: true, slots: 10 },
      ),
    ).toEqual(['Coleta de presença mudou de não para sim.', 'Certificado parcial mudou de sim para não.']);
  });

  it('denies mismatched group targets before fetching registrations', async () => {
    const policy = { assertPermissions: jest.fn().mockRejectedValue(new ForbiddenException()) };
    const db = { event: { findMany: jest.fn() } };
    const resolver = new ScheduleImpactResolver(db as never, policy as never);
    await expect(resolver.previewGroupImpact('outside', { id: 'allowed' }, {})).rejects.toThrow(ForbiddenException);
    expect(policy.assertPermissions).toHaveBeenCalledWith(
      undefined,
      [Permission.EventGroup.Update, Permission.Subscription.Read],
      { eventGroupId: 'outside' },
    );
    expect(db.event.findMany).not.toHaveBeenCalled();
  });

  it('requires permission on a proposed group before loading its certificate settings', async () => {
    const policy = {
      assertPermissions: jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ForbiddenException()),
      accessibleEventTargets: jest.fn().mockResolvedValue(null),
    };
    const target = event('a', 10);
    const db = {
      event: {
        findFirst: jest.fn().mockResolvedValue({ ...target, eventGroup: null }),
        findMany: jest.fn().mockResolvedValue([target]),
      },
      eventGroup: { findFirst: jest.fn() },
    };
    const resolver = new ScheduleImpactResolver(db as never, policy as never);
    await expect(resolver.previewEventImpact('a', { eventGroupId: 'outside' }, {})).rejects.toThrow(ForbiddenException);
    expect(policy.assertPermissions).toHaveBeenLastCalledWith(undefined, [Permission.Event.Update], {
      eventGroupId: 'outside',
    });
    expect(db.eventGroup.findFirst).not.toHaveBeenCalled();
  });

  it('filters scopes before comparing, separates pending selections and suppresses restricted speakers', async () => {
    const scope = { eventIds: new Set(['a', 'b']), eventGroupIds: new Set(), majorEventIds: new Set() };
    const policy = {
      assertPermissions: jest.fn(),
      accessibleEventTargets: jest.fn().mockResolvedValue(scope),
    };
    const target = {
      ...event('a', 10, 'one', 'two'),
      majorEventSelections: [{ subscription: { personId: 'one' } }, { subscription: { personId: 'waiting' } }],
    };
    const db = {
      event: {
        findFirst: jest.fn().mockResolvedValue({ ...target, eventGroup: null, slots: 3 }),
        findMany: jest
          .fn()
          .mockResolvedValueOnce([target])
          .mockResolvedValueOnce([event('b', 10, 'one')])
          .mockResolvedValueOnce([{ id: 'a' }]),
      },
    };
    const result = await new ScheduleImpactResolver(db as never, policy as never).previewEventImpact(
      'a',
      { slots: 1 },
      {},
    );
    expect(result).toMatchObject({ participants: 2, pending: 1, scoped: true });
    expect(result.warnings).toContain('Inscrições acima do novo limite de vagas: 1.');
    expect(result.scenarios[0]).toMatchObject({ rooms: ['b'], speakers: [], conflicts: 1 });
    expect(db.event.findMany.mock.calls[1][0].where.AND[1].OR[0]).toEqual({ id: { in: ['a', 'b'] } });
  });
});
