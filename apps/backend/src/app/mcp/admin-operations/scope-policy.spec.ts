import { ForbiddenException } from '@nestjs/common';
import { Permission } from '@cacic-fct/shared-permissions';
import { ADMIN_MCP_OPERATIONS, type AdminMcpOperation } from './catalog';
import { AdminMcpScopePolicy, argumentValues, operationContexts } from './scope-policy';
const { jest } = import.meta;

function fixture(events: string[] = ['event-a'], groups: string[] = ['group-a'], majors: string[] = ['major-a']) {
  const policy = {
    buildResourceContext: jest.fn(() => ({ primaryResource: 'sports-match' })),
    resolveOperationTargets: jest.fn(async (permissions: unknown, context: { sportsMatchId?: string }) => {
      void permissions;
      void context;
      return {
        eventIds: new Set(events),
        eventGroupIds: new Set(groups),
        majorEventIds: new Set(majors),
        folderIds: new Set<string>(),
      };
    }),
  };
  const prisma = {
    event: {
      findFirst: jest.fn(async () => ({ eventGroupId: 'group-a', majorEventId: 'major-a' })),
      count: jest.fn(async () => events.length),
    },
    eventGroup: {
      findFirst: jest.fn(async () => ({ majorEventId: 'major-a' })),
      count: jest.fn(async () => groups.length),
    },
    majorEvent: { findFirst: jest.fn(async () => ({ id: 'major-a' })) },
  };
  return { policy, prisma, service: new AdminMcpScopePolicy(policy as never, prisma as never) };
}

function targetArguments(operation: AdminMcpOperation): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  if (operation.target === 'GLOBAL' || operation.target.mode !== 'ARGUMENTS') return args;
  for (const path of operation.target.paths) {
    let owner = args;
    const segments = path.argument.split('.');
    for (const [index, segment] of segments.entries()) {
      const array = segment.endsWith('[]');
      const key = array ? segment.slice(0, -2) : segment;
      if (index === segments.length - 1) {
        owner[key] = array ? ['outside-target'] : 'outside-target';
        break;
      }
      owner[key] ??= array ? [{}] : {};
      const next = array ? (owner[key] as Record<string, unknown>[])[0] : owner[key];
      if (typeof next !== 'object' || next === null || Array.isArray(next)) throw new Error('Invalid target fixture');
      owner = next as Record<string, unknown>;
    }
  }
  return args;
}

describe('administrative MCP local delegation scope', () => {
  it.each(ADMIN_MCP_OPERATIONS)(
    'denies $field when its target falls outside the delegated event',
    async (operation) => {
      const { service, policy, prisma } = fixture(['event-b']);
      await expect(
        service.operation({ mode: 'RESOURCE', kind: 'EVENT', id: 'event-a' }, operation, targetArguments(operation)),
      ).rejects.toBeInstanceOf(ForbiddenException);
      if (operation.target !== 'GLOBAL' && operation.target.mode === 'ARGUMENTS') {
        expect(policy.resolveOperationTargets).toHaveBeenCalledWith(operation.permissions, {
          primaryResource: 'sports-match',
          [operation.target.paths[0].context]: 'outside-target',
        });
      } else {
        // Collection/service/global operations require ALL_AUTHORIZED and may
        // never infer global authority from a single-resource delegation.
        expect(policy.resolveOperationTargets).not.toHaveBeenCalled();
      }
      expect(prisma.event.findFirst).not.toHaveBeenCalled();
    },
  );

  it('extracts every nested bulk target rather than taking the first item', () => {
    const args = { input: { actions: [{ matchId: 'match-a' }, { matchId: 'match-b' }, { matchId: 12 }] } };
    expect(argumentValues(args, 'input.actions[].matchId')).toEqual(['match-a', 'match-b']);
    expect(argumentValues(args, 'input.missing[].id')).toEqual([]);
    const operation = ADMIN_MCP_OPERATIONS.find((entry) => entry.field === 'commitAdminSportsMatchActions');
    if (!operation) throw new Error('Missing sports operation');
    const { policy } = fixture();
    expect(operationContexts(operation, args, policy as never)).toEqual([
      { primaryResource: 'sports-match', sportsMatchId: 'match-a' },
      { primaryResource: 'sports-match', sportsMatchId: 'match-b' },
    ]);
  });

  it('rejects global/service/collection operations or missing IDs for resource-only delegation', async () => {
    const { service } = fixture();
    for (const field of ['people', 'majorEvents', 'setSportsParticipantTeam', 'event']) {
      const operation = ADMIN_MCP_OPERATIONS.find((entry) => entry.field === field);
      if (!operation) throw new Error('Missing operation');
      await expect(
        service.operation({ mode: 'RESOURCE', kind: 'EVENT', id: 'event-a' }, operation, {}),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it('uses the source certificate target when clone input is absent and checks both explicit targets', async () => {
    const { service, policy } = fixture();
    const operation = ADMIN_MCP_OPERATIONS.find((entry) => entry.field === 'cloneCertificateConfig');
    if (!operation) throw new Error('Missing clone operation');
    const scope = { mode: 'RESOURCE', kind: 'EVENT', id: 'event-a' } as const;
    await expect(service.operation(scope, operation, { id: 'config-a', input: null })).resolves.toBeUndefined();
    expect(policy.resolveOperationTargets).toHaveBeenCalledWith(
      operation.permissions,
      expect.objectContaining({ certificateConfigId: 'config-a' }),
    );
    policy.resolveOperationTargets.mockClear();
    await service.operation(scope, operation, { id: 'config-a', input: { eventId: 'event-a' } });
    expect(policy.resolveOperationTargets).toHaveBeenCalledTimes(2);
  });

  it('checks all bulk contexts and denies an out-of-scope later target', async () => {
    const { service, policy } = fixture();
    const operation = ADMIN_MCP_OPERATIONS.find((entry) => entry.field === 'commitAdminSportsMatchActions');
    if (!operation) throw new Error('Missing sports operation');
    policy.resolveOperationTargets.mockImplementation(
      async (_permissions: unknown, context: { sportsMatchId?: string }) => ({
        eventIds: new Set([context.sportsMatchId === 'match-a' ? 'event-a' : 'event-b']),
        eventGroupIds: new Set(['group-a']),
        majorEventIds: new Set(['major-a']),
        folderIds: new Set<string>(),
      }),
    );
    await expect(
      service.operation({ mode: 'RESOURCE', kind: 'EVENT', id: 'event-a' }, operation, {
        input: { actions: [{ matchId: 'match-a' }, { matchId: 'match-b' }] },
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(policy.resolveOperationTargets).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['EVENT', ['event-b'], ['group-a'], ['major-a']],
    ['EVENT', ['event-a'], ['other-group'], ['major-a']],
    ['EVENT', ['event-a'], ['group-a'], ['other-major']],
    ['EVENT_GROUP', [], [], ['major-a']],
    ['EVENT_GROUP', ['event-a'], ['other-group'], ['major-a']],
    ['MAJOR_EVENT', ['event-a'], ['group-a'], ['other-major']],
  ] as const)('rejects relationship escape from %s', async (kind, events, groups, majors) => {
    const { service } = fixture([...events], [...groups], [...majors]);
    const id = kind === 'EVENT' ? 'event-a' : kind === 'EVENT_GROUP' ? 'group-a' : 'major-a';
    await expect(service.assert({ mode: 'RESOURCE', kind, id }, [Permission.Event.Read], {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('uses actual persisted hierarchy membership for groups and major events', async () => {
    const { service, prisma } = fixture();
    await expect(
      service.assert({ mode: 'RESOURCE', kind: 'EVENT_GROUP', id: 'group-a' }, [Permission.Event.Read], {}),
    ).resolves.toBeUndefined();
    prisma.event.count.mockResolvedValue(0);
    await expect(
      service.assert({ mode: 'RESOURCE', kind: 'EVENT_GROUP', id: 'group-a' }, [Permission.Event.Read], {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.assert({ mode: 'RESOURCE', kind: 'MAJOR_EVENT', id: 'major-a' }, [Permission.Event.Read], {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('treats ALL_AUTHORIZED as local scope admission without minting domain permissions', async () => {
    const { service, policy } = fixture([], [], []);
    await expect(service.assert({ mode: 'ALL_AUTHORIZED' }, [Permission.Event.Update], {})).resolves.toBeUndefined();
    expect(policy.resolveOperationTargets).not.toHaveBeenCalled();
    await expect(
      service.assert({ mode: 'RESOURCE', kind: 'EVENT', id: 'event-a' }, [Permission.Event.Read], {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
