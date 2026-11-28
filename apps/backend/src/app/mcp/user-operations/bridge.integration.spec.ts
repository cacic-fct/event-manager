import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo';
import { ForbiddenException, type INestApplication } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Args, Context, GraphQLModule, GraphQLSchemaHost, Query, Resolver } from '@nestjs/graphql';
import { Test } from '@nestjs/testing';
import { PublicEvent } from '../../public-events/models';
import { EventMaterials } from '../../events/event-preparation.models';
import { KeycloakScopeGuard } from '../../auth/guards/keycloak-scope.guard';
import { KeycloakAuthService } from '../../auth/keycloak-auth.service';
import { Public } from '../../auth/decorators/public.decorator';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import type { AuthenticatedRequest } from '../../auth/authenticated-request';
import { AuthorizationPolicyService } from '../../authorization/authorization-policy.service';
import { EventAudienceInterceptor } from '../../audiences/event-audience.interceptor';
import { EventAudienceService } from '../../audiences/event-audience.service';
import { ANONYMOUS_AUDIENCE, audienceContext } from '../../audiences/audience-context';
import { userMcpReadExecution } from '../shared/read-context';
import { adminMcpExecution } from '../admin-operations/execution-context';
import { UserMcpGraphqlBridge } from './graphql-bridge';
import { McpUserConfig } from './config';
const { jest } = import.meta;

const principal = { ...ANONYMOUS_AUDIENCE, userId: 'person-user', personIds: ['person'] };
const seen: { user?: AuthenticatedUser; audience?: unknown; read: boolean; admin: boolean }[] = [];
function record(request: AuthenticatedRequest) {
  seen.push({
    user: request.user,
    audience: audienceContext.getStore(),
    read: !!userMcpReadExecution.getStore(),
    admin: !!adminMcpExecution.getStore(),
  });
}

@Resolver()
class UserReadFixture {
  @Query(() => EventMaterials, { nullable: true })
  currentUserEventMaterials(@Args('eventId') eventId: string, @Context('req') request: AuthenticatedRequest) {
    record(request);
    if (request.user?.sub !== 'person-user' || eventId !== 'own-event')
      throw new ForbiddenException('Participação necessária.');
    return {
      links: [{ title: 'Material', url: 'https://example.test/material' }],
      updatedAt: null,
      nextReleaseAt: null,
    };
  }

  @Public()
  @Query(() => PublicEvent, { nullable: true })
  publicEvent(@Args('id') id: string, @Context('req') request: AuthenticatedRequest) {
    record(request);
    void id;
    return null;
  }
}

function actor(): AuthenticatedUser {
  return {
    sub: 'person-user',
    token: 'private-original-token',
    claims: { azp: 'reader', is_onboarded: true },
    realm_access: { roles: [] },
    roles: [],
    roleSet: new Set(),
    permissions: [],
    permissionSet: new Set(),
    scopes: [],
    scopeSet: new Set(),
    oidcScopes: ['mcp:user:read'],
    oidcScopeSet: new Set(['mcp:user:read']),
  };
}

describe('user MCP through real Nest GraphQL guards and audience interception', () => {
  let app: INestApplication;
  let bridge: UserMcpGraphqlBridge;
  const auth = { authenticateAccessToken: jest.fn(), authenticateSession: jest.fn(), assertClientRoles: jest.fn() };
  const policy = {
    assertPermissions: jest.fn(async () => undefined),
    assertAudienceForPermissions: jest.fn(async () => undefined),
    buildResourceContext: jest.fn(() => ({})),
  };
  const audiences = {
    principalForMcpUser: jest.fn(async () => principal),
    principalForUser: jest.fn(async () => ANONYMOUS_AUDIENCE),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [GraphQLModule.forRoot<ApolloDriverConfig>({ driver: ApolloDriver, autoSchemaFile: true })],
      providers: [
        UserReadFixture,
        UserMcpGraphqlBridge,
        { provide: McpUserConfig, useValue: { enabled: false, resourceUrl: 'https://example.test/api/mcp/user' } },
        { provide: KeycloakAuthService, useValue: auth },
        { provide: AuthorizationPolicyService, useValue: policy },
        { provide: EventAudienceService, useValue: audiences },
        { provide: APP_GUARD, useClass: KeycloakScopeGuard },
        { provide: APP_INTERCEPTOR, useClass: EventAudienceInterceptor },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
    bridge = app.get(UserMcpGraphqlBridge);
    expect(app.get(GraphQLSchemaHost).schema).toBeDefined();
  });
  afterAll(async () => app?.close());
  beforeEach(() => {
    seen.length = 0;
    jest.clearAllMocks();
  });

  it('keeps the owning handler, request-bound principal and personal audience without administrative authority', async () => {
    const user = actor();
    await expect(
      bridge.execute('currentUserEventMaterials', { eventId: 'own-event' }, {} as never, user),
    ).resolves.toMatchObject({ links: [{ title: 'Material' }] });
    expect(seen).toEqual([
      expect.objectContaining({
        user: expect.objectContaining({ sub: user.sub, token: '', authenticationTransport: 'mcp' }),
        audience: principal,
        read: true,
        admin: false,
      }),
    ]);
    expect(auth.authenticateAccessToken).not.toHaveBeenCalled();
    expect(auth.authenticateSession).not.toHaveBeenCalled();
    expect(user.token).toBe('private-original-token');
  });

  it('always resolves public tools with anonymous audience even when an OAuth user is supplied', async () => {
    await expect(bridge.execute('publicEvent', { id: 'public-event' }, {} as never, actor())).resolves.toBeNull();
    expect(seen).toEqual([
      expect.objectContaining({ user: undefined, audience: ANONYMOUS_AUDIENCE, read: true, admin: false }),
    ]);
    expect(audiences.principalForMcpUser).not.toHaveBeenCalled();
  });

  it('preserves ownership and rejects anonymous personal reads, arbitrary fields and extra arguments', async () => {
    await expect(
      bridge.execute('currentUserEventMaterials', { eventId: 'someone-else' }, {} as never, actor()),
    ).rejects.toThrow('Participação necessária.');
    await expect(bridge.execute('currentUserEventMaterials', { eventId: 'own-event' }, {} as never)).rejects.toThrow();
    await expect(bridge.execute('updateEvent', {}, {} as never, actor())).rejects.toThrow();
    await expect(
      bridge.execute('currentUserEventMaterials', { eventId: 'own-event', userId: 'other' }, {} as never, actor()),
    ).rejects.toThrow();
  });

  it('does not trust request.user without the exact internal request object', async () => {
    const request = { user: actor(), headers: {}, cookies: {} };
    const { trustedMcpPrincipal } = await import('../shared/read-context');
    await userMcpReadExecution.run({ request: {}, user: actor(), operation: 'test', phase: 'read' }, async () => {
      expect(trustedMcpPrincipal(request)).toBeUndefined();
    });
  });
});
