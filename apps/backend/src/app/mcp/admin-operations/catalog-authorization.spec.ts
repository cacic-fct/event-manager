import { jest as jestEsm } from '@jest/globals';
import { Permission } from '@cacic-fct/shared-permissions';
import { ForbiddenException } from '@nestjs/common';
import { EventManagerPermissionScope } from '@prisma/client';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { ADMIN_MCP_OPERATIONS } from './catalog';

const { jest } = import.meta;

jestEsm.unstable_mockModule('../../authorization/effective-role-scopes', () => ({
  findActiveRolePermissionScopes: jest.fn(),
}));

const { findActiveRolePermissionScopes } = await import('../../authorization/effective-role-scopes');
const { AuthorizationPolicyService } = await import('../../authorization/authorization-policy.service');
const { operationContexts } = await import('./scope-policy');
const activeScopes = jest.mocked(findActiveRolePermissionScopes);

const permissions = [Permission.Subscription.Read, Permission.Event.Read, Permission.MajorEvent.Read];
const cases = ['workspaceEventSubscriptions', 'workspaceEventSubscriptionCount'].flatMap((field) =>
  [
    { relationship: 'standalone event', majorEventId: null, eventGroupId: null },
    { relationship: 'standalone event group', majorEventId: null, eventGroupId: 'group-1' },
    { relationship: 'major event', majorEventId: 'major-1', eventGroupId: 'group-1' },
  ].map((relationship) => ({ field, ...relationship })),
);

function grants(eventId: string) {
  return permissions.map((permission) => ({
    permission,
    scope: EventManagerPermissionScope.EVENT,
    eventId,
    eventGroupId: null,
    majorEventId: null,
  }));
}

function actor(): AuthenticatedUser {
  return {
    sub: 'catalog-reader',
    token: '',
    claims: {},
    realm_access: { roles: [] },
    roles: ['access'],
    roleSet: new Set(['access']),
    permissions: [],
    permissionSet: new Set(),
    scopes: [],
    scopeSet: new Set(),
    oidcScopes: [],
    oidcScopeSet: new Set(),
  };
}

describe('administrative catalog permission admission matches owning GraphQL policy', () => {
  beforeEach(() => activeScopes.mockReset());

  it.each(cases)('uses equivalent permission targets for $field on a $relationship', async (testCase) => {
    const operation = ADMIN_MCP_OPERATIONS.find((entry) => entry.field === testCase.field);
    if (!operation) throw new Error('Missing subscription operation');
    const prisma = {
      event: {
        findUnique: jest.fn(async () => ({
          majorEventId: testCase.majorEventId,
          eventGroupId: testCase.eventGroupId,
        })),
      },
    };
    const policy = new AuthorizationPolicyService(prisma as never);
    const args = { eventId: 'event-1', query: 'Ada', skip: 0, take: 20 };
    const graphqlContext = policy.buildResourceContext(args, permissions);
    const [mcpContext] = operationContexts(operation, args, policy);
    expect(graphqlContext).toEqual({ eventId: 'event-1' });
    expect(mcpContext).toEqual({ eventId: 'event-1', primaryResource: undefined });
    expect(operation.permissions).toEqual(permissions);

    // MajorEvent.Read is a permission requirement even for a standalone event;
    // its compatible event grant resolves through the same eventId on both paths.
    activeScopes.mockResolvedValue(grants('event-1'));
    for (const context of [graphqlContext, mcpContext]) {
      await expect(policy.assertPermissions(actor(), operation.permissions, context)).resolves.toBeUndefined();
    }

    for (const missing of permissions) {
      activeScopes.mockResolvedValue(grants('event-1').filter((grant) => grant.permission !== missing));
      for (const context of [graphqlContext, mcpContext]) {
        await expect(policy.assertPermissions(actor(), operation.permissions, context)).rejects.toThrow(missing);
      }
    }

    activeScopes.mockResolvedValue(grants('event-2'));
    for (const context of [graphqlContext, mcpContext]) {
      await expect(policy.assertPermissions(actor(), operation.permissions, context)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    }
  });
});
