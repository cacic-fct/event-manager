import { McpUserWriteController, McpUserWriteSessionGuard } from './write.controller';
import { UserMcpWriteService } from './write-service';
import { UserMcpWriteBridge } from './write-bridge';
import { UserMcpRestWrites } from './write-rest';
import { McpReadUploads } from '../shared/read-uploads';
import { generateKeyPairSync, sign } from 'node:crypto';
import { type INestApplication, HttpException, RequestMethod, UnauthorizedException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import Redis from 'ioredis';
import { AUTH_SESSION_COOKIE_NAME } from '../../auth/auth.constants';
import { KeycloakScopeGuard } from '../../auth/guards/keycloak-scope.guard';
import { AuthorizationPolicyService } from '../../authorization/authorization-policy.service';
import { McpUserConnectionController } from './connection.controller';
import { McpUserConnectionKeys } from './connection-keys';
import { Test } from '@nestjs/testing';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { KeycloakAuthService } from '../../auth/keycloak-auth.service';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../../prisma/prisma.service';
import { RateLimitService } from '../../rate-limit/rate-limit.service';
import { mcpResourceHttpMiddleware } from '../shared/oauth-resource';
import { McpReadResults } from '../shared/read-results';
import { USER_MCP_OPERATIONS } from './catalog';
import { McpUserConfig, MCP_USER_PATH, MCP_USER_METADATA_PATH } from './config';
import { McpUserAuthGuard } from './auth.guard';
import { UserMcpGraphqlBridge } from './graphql-bridge';
import { UserMcpRestOperations } from './rest-operations';
import { McpUserMetadataController, McpUserToolServer, McpUserTransportController } from './transport.controller';
const { jest } = import.meta;

function actor(scope = 'mcp:user:read'): AuthenticatedUser {
  return {
    sub: 'reader',
    token: 'secret-token',
    claims: { azp: 'user-client', is_onboarded: true },
    realm_access: { roles: [] },
    roles: [],
    roleSet: new Set(),
    permissions: [],
    permissionSet: new Set(),
    scopes: [],
    scopeSet: new Set(),
    oidcScopes: [scope],
    oidcScopeSet: new Set([scope]),
  };
}

describe('user MCP HTTP through the official SDK transport', () => {
  let app: INestApplication;
  let origin: string;
  let issuerKey: (JsonWebKey & { kid: string }) | undefined;
  let keyRequests = 0;
  const config = {
    enabled: true,
    resourceUrl: 'http://127.0.0.1:1/api/mcp/user',
    metadataUrl: '',
    appOrigin: '',
    oauthClientId: 'user-client' as string | undefined,
    cimdClientIds: [] as string[],
    get oauthEnabled() {
      return Boolean(this.oauthClientId || this.cimdClientIds.length);
    },
    get allowedClients() {
      return this.oauthClientId ? [this.oauthClientId, ...this.cimdClientIds] : this.cimdClientIds;
    },
    allowedOrigins: new Set<string>(),
  };
  const auth = {
    authenticateMcpAccessToken: jest.fn(),
    authenticateAccessToken: jest.fn(),
    authenticateSession: jest.fn(),
    getSessionExpiration: jest.fn(),
    getIssuerUrl: () => 'https://identity.example.test/realms/cacic',
  };
  const prisma = { people: { findMany: jest.fn() } };
  const limits = { assertAllowed: jest.fn() };
  const selected = USER_MCP_OPERATIONS.filter((item) => ['me', 'serverVersion'].includes(item.field));
  const bridge = {
    catalog: () => selected.map((definition) => ({ definition, graphql: { schema: z.strictObject({}) } })),
    execute: jest.fn(),
  };
  const writes = {
    settings: jest.fn(async () => ({
      mode: 'DISABLED',
      version: 0,
      operationModes: {},
      responsibilityAcknowledgedAt: null,
    })),
    updateSettings: jest.fn(async (_user: unknown, input: unknown) => input),
    submit: jest.fn(async () => ({ state: 'PENDING', proposalId: '01999999-1111-7000-8000-111111111111' })),
    status: jest.fn(),
  };
  const writeBridge = {
    catalog: () => [
      {
        field: 'setCurrentUserInterest',
        title: 'Atualizar interesse',
        rateLimitReason: 'Altera apenas o interesse da própria pessoa.',
        policy: { maxAttempts: 10, windowMs: 60000 },
        schema: z.strictObject({ targetType: z.enum(['EVENT']), targetId: z.string(), interested: z.boolean() }),
      },
    ],
  };
  const rest = { execute: jest.fn() };
  const records = new Map<string, string>();
  const redis = {
    get: async (key: string) => records.get(key) ?? null,
    set: async (key: string, value: string) => {
      if (records.has(key)) return null;
      records.set(key, value);
      return 'OK';
    },
    del: async (key: string) => records.delete(key),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [
        McpUserTransportController,
        McpUserMetadataController,
        McpUserConnectionController,
        McpUserWriteController,
      ],
      providers: [
        McpUserAuthGuard,
        McpUserWriteSessionGuard,
        McpUserConnectionKeys,
        { provide: APP_GUARD, useClass: KeycloakScopeGuard },
        { provide: Redis, useValue: redis },
        {
          provide: AuthorizationPolicyService,
          useValue: { assertPermissions: jest.fn(), buildResourceContext: () => ({}) },
        },
        McpUserToolServer,
        { provide: UserMcpWriteService, useValue: writes },
        { provide: UserMcpWriteBridge, useValue: writeBridge },
        { provide: UserMcpRestWrites, useValue: {} },
        { provide: McpReadUploads, useValue: {} },
        { provide: McpUserConfig, useValue: config },
        { provide: KeycloakAuthService, useValue: auth },
        { provide: PrismaService, useValue: prisma },
        { provide: RateLimitService, useValue: limits },
        { provide: UserMcpGraphqlBridge, useValue: bridge },
        { provide: UserMcpRestOperations, useValue: rest },
        {
          provide: McpReadResults,
          useValue: { deliver: async (_owner: string, value: unknown) => value, chunk: jest.fn() },
        },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.use(mcpResourceHttpMiddleware(config, { resource: MCP_USER_PATH, metadata: MCP_USER_METADATA_PATH }));
    app.setGlobalPrefix('api', { exclude: [{ path: MCP_USER_METADATA_PATH, method: RequestMethod.GET }] });
    app.getHttpAdapter().get('/test-issuer/protocol/openid-connect/certs', (_request, response) => {
      keyRequests++;
      response.json({ keys: [issuerKey] });
    });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as AddressInfo;
    origin = `http://127.0.0.1:${address.port}`;
    config.resourceUrl = `${origin}${MCP_USER_PATH}`;
    config.metadataUrl = `${origin}${MCP_USER_METADATA_PATH}`;
    config.allowedOrigins = new Set([origin]);
    config.appOrigin = origin;
  });
  afterAll(async () => app?.close());
  beforeEach(() => {
    jest.clearAllMocks();
    config.enabled = true;
    config.oauthClientId = 'user-client';
    config.cimdClientIds = [];
    records.clear();
    auth.authenticateSession.mockResolvedValue({
      ...actor('openid'),
      roles: ['access', 'super-admin'],
      roleSet: new Set(['access', 'super-admin']),
    });
    auth.authenticateAccessToken.mockResolvedValue(actor('openid'));
    auth.getSessionExpiration.mockResolvedValue(Date.now() + 3600_000);
    limits.assertAllowed.mockResolvedValue(undefined);
    auth.authenticateMcpAccessToken.mockResolvedValue(actor());
    prisma.people.findMany.mockResolvedValue([{ deletedAt: null, lgpdDeletionRequestId: null }]);
    bridge.execute.mockImplementation(async (field: string) =>
      field === 'serverVersion' ? 'test-version' : { sub: 'reader' },
    );
  });

  async function post(body: unknown, headers: Record<string, string> = {}) {
    return fetch(config.resourceUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify(body),
    });
  }
  function call(name: string) {
    return { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } };
  }
  async function message(response: Response) {
    const text = await response.text();
    const data = text.split('\n').find((line) => line.startsWith('data: '));
    return JSON.parse(data ? data.slice(6) : text) as { result: { isError?: boolean; structuredContent?: unknown } };
  }

  it('advertises OAuth discovery and no manual client ID when registration is automatic', async () => {
    config.oauthClientId = undefined;
    config.cimdClientIds = ['https://assistant.example/client-metadata.json'];
    const setup = await fetch(`${config.resourceUrl}/setup`);
    expect(await setup.json()).toEqual({
      url: config.resourceUrl,
      oauth: { automatic: true, clientId: null, scope: 'mcp:user:read mcp:user:write' },
    });
    expect((await fetch(config.metadataUrl)).status).toBe(200);
    const response = await post(call('me'));
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toContain(config.metadataUrl);
  });

  it('lets a signed-in user connect and revoke a personal key without a separate OAuth client', async () => {
    config.oauthClientId = undefined;
    const setup = await fetch(`${config.resourceUrl}/setup`);
    expect(await setup.json()).toEqual({ url: config.resourceUrl, oauth: null });
    expect((await fetch(config.metadataUrl)).status).toBe(404);
    expect((await post(call('me'))).headers.get('WWW-Authenticate')).toBe('Bearer');

    const connection = `${config.resourceUrl}/connection`;
    const session = { Cookie: `${AUTH_SESSION_COOKIE_NAME}=browser-session`, Origin: origin };
    const foreignSession = { ...session, Cookie: `${AUTH_SESSION_COOKIE_NAME}=another-session` };
    expect((await fetch(connection, { method: 'POST', headers: { Origin: origin } })).status).toBe(401);
    expect(
      (await fetch(connection, { method: 'POST', headers: { ...session, Origin: 'https://untrusted.example' } }))
        .status,
    ).toBe(403);
    expect(
      (await fetch(connection, { method: 'POST', headers: { ...session, Authorization: 'Bearer web-token' } })).status,
    ).toBe(401);
    const created = await fetch(connection, { method: 'POST', headers: session });
    expect(created.status).toBe(201);
    expect(created.headers.get('Cache-Control')).toBe('no-store');
    const { key, expiresAt } = await created.json();
    expect(key).toMatch(/^cacic_mcp_/);
    expect(await (await fetch(connection, { headers: session })).json()).toEqual({ expiresAt });
    expect(await (await fetch(connection, { headers: foreignSession })).json()).toEqual({ expiresAt: null });
    expect((await fetch(connection, { method: 'POST', headers: session })).status).toBe(409);
    expect((await fetch(connection, { method: 'DELETE', headers: foreignSession })).status).toBe(204);

    const headers = { Authorization: `Bearer ${key}` };
    expect((await post(call('me'), headers)).status).toBe(200);
    expect(bridge.execute).toHaveBeenCalledWith(
      'me',
      {},
      expect.anything(),
      expect.objectContaining({ sub: 'reader', token: '', roles: ['access'], authenticationTransport: 'mcp' }),
    );
    expect(auth.authenticateMcpAccessToken).not.toHaveBeenCalled();

    auth.authenticateSession.mockRejectedValueOnce(new UnauthorizedException());
    expect((await post(call('me'), headers)).status).toBe(401);
    expect((await fetch(connection, { method: 'DELETE', headers: session })).status).toBe(204);
    expect((await post(call('me'), headers)).status).toBe(401);
  });

  it('allows anonymous public reads and returns protocol-valid structured scalar results', async () => {
    const response = await post(call('serverVersion'));
    expect(response.status).toBe(200);
    expect((await message(response)).result.structuredContent).toEqual({ result: 'test-version' });
    expect(auth.authenticateMcpAccessToken).not.toHaveBeenCalled();
    expect(limits.assertAllowed).toHaveBeenCalledWith(
      expect.objectContaining({ policy: expect.objectContaining({ name: 'mcp-user-serverVersion' }) }),
    );
  });

  it('challenges personal reads and ignores application cookies', async () => {
    const response = await post(call('me'), { Cookie: 'cacic_session=application-session' });
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toContain('mcp:user:read');
    expect(bridge.execute).not.toHaveBeenCalled();
  });

  it('authenticates a user without administrative access and strips bearer credentials', async () => {
    const response = await post(call('me'), { Authorization: 'Bearer valid-token' });
    expect(response.status).toBe(200);
    expect((await message(response)).result.structuredContent).toEqual({ sub: 'reader' });
    expect(auth.authenticateMcpAccessToken).toHaveBeenCalledWith('valid-token', {
      audience: config.resourceUrl,
      allowedClients: ['user-client'],
    });
    expect(bridge.execute).toHaveBeenCalledWith(
      'me',
      {},
      expect.anything(),
      expect.objectContaining({ sub: 'reader', token: '', authenticationTransport: 'mcp' }),
    );
  });

  it('requires an approved CIMD client and exact resource on a signed personal access token', async () => {
    const clientId = 'https://assistant.example/client-metadata.json';
    config.oauthClientId = undefined;
    config.cimdClientIds = [clientId];
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const kid = 'personal-resource-test';
    const issuer = `${origin}/test-issuer`;
    issuerKey = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };

    const previousIssuer = process.env.KEYCLOAK_REALM_URL;
    process.env.KEYCLOAK_REALM_URL = issuer;
    let verifier: KeycloakAuthService;
    try {
      verifier = new KeycloakAuthService({} as never, {} as never);
    } finally {
      if (previousIssuer === undefined) delete process.env.KEYCLOAK_REALM_URL;
      else process.env.KEYCLOAK_REALM_URL = previousIssuer;
    }

    const now = Math.floor(Date.now() / 1000);
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const tokenFor = (audience: string, authorizedParty = clientId) => {
      const header = encode({ alg: 'RS256', kid });
      const claims = encode({
        iss: issuer,
        aud: audience,
        azp: authorizedParty,
        sub: 'reader',
        sid: 'test-session',
        typ: 'Bearer',
        iat: now,
        exp: now + 300,
        scope: 'mcp:user:read mcp:user:write',
        is_onboarded: 'true',
      });
      const signed = `${header}.${claims}`;
      return `${signed}.${sign('RSA-SHA256', Buffer.from(signed), privateKey).toString('base64url')}`;
    };
    const authenticate = verifier.authenticateMcpAccessToken.bind(verifier);
    auth.authenticateMcpAccessToken
      .mockImplementationOnce(authenticate)
      .mockImplementationOnce(authenticate)
      .mockImplementationOnce(authenticate);

    const wrongResource = await post(call('me'), { Authorization: `Bearer ${tokenFor(origin + '/api/mcp/admin')}` });
    expect(wrongResource.status).toBe(401);
    const wrongClient = await post(call('me'), {
      Authorization: `Bearer ${tokenFor(config.resourceUrl, 'https://assistant.example/other-client.json')}`,
    });
    expect(wrongClient.status).toBe(401);
    expect(bridge.execute).not.toHaveBeenCalled();

    const validResource = await post(call('me'), { Authorization: `Bearer ${tokenFor(config.resourceUrl)}` });
    expect(validResource.status).toBe(200);
    expect((await message(validResource)).result.structuredContent).toEqual({ sub: 'reader' });
    expect(keyRequests).toBe(1);
  });

  it('denies admin-only scopes, invalid JWTs and missing, ambiguous or deleted identities', async () => {
    auth.authenticateMcpAccessToken.mockResolvedValueOnce(actor('mcp:admin:read'));
    expect((await post(call('me'), { Authorization: 'Bearer admin-token' })).status).toBe(403);
    auth.authenticateMcpAccessToken.mockRejectedValueOnce(new UnauthorizedException());
    expect((await post(call('serverVersion'), { Authorization: 'Bearer bad-token' })).status).toBe(401);
    for (const rows of [[], [{ deletedAt: new Date() }], [{ lgpdDeletionRequestId: 'pending' }], [{}, {}]]) {
      prisma.people.findMany.mockResolvedValueOnce(rows);
      expect((await post(call('me'), { Authorization: 'Bearer valid-token' })).status).toBe(403);
    }
    expect(bridge.execute).not.toHaveBeenCalled();
  });

  it('enforces the selected operation quota before domain execution and preserves Retry-After', async () => {
    limits.assertAllowed.mockImplementation(async ({ policy, response }) => {
      if (policy.name === 'mcp-user-me') {
        response.setHeader('Retry-After', '30');
        throw new HttpException('Limite excedido.', 429);
      }
    });
    const blocked = await post(call('me'), { Authorization: 'Bearer valid-token' });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBe('30');
    expect(bridge.execute).not.toHaveBeenCalled();
    expect((await post(call('serverVersion'))).status).toBe(200);
  });

  it('rejects batch envelopes, hostile origins, standing streams and a disabled surface', async () => {
    expect((await post([call('serverVersion')])).status).toBe(400);
    expect((await post(call('serverVersion'), { Origin: 'https://attacker.example.test' })).status).toBe(403);
    expect((await fetch(config.resourceUrl)).status).toBe(405);
    config.enabled = false;
    expect((await post(call('serverVersion'))).status).toBe(404);
    expect((await fetch(config.metadataUrl)).status).toBe(404);
  });

  it('requires a browser session, exact origin, JSON and the review header for consent changes', async () => {
    const endpoint = config.resourceUrl + '/settings';
    const body = JSON.stringify({
      mode: 'REVIEW',
      operationModes: {},
      responsibilityAcknowledged: false,
      expectedVersion: 0,
    });
    const session = {
      Cookie: `${AUTH_SESSION_COOKIE_NAME}=browser-session`,
      Origin: origin,
      'Content-Type': 'application/json',
      'x-mcp-review': '1',
    };
    for (const headers of [
      { ...session, Cookie: '' },
      { ...session, Authorization: 'Bearer valid-token' },
      { ...session, Origin: 'https://untrusted.example' },
      { ...session, 'x-mcp-review': '' },
      { ...session, 'Content-Type': 'text/plain' },
    ]) {
      const response = await fetch(endpoint, { method: 'PATCH', headers, body });
      expect([401, 403]).toContain(response.status);
    }
    expect(writes.updateSettings).not.toHaveBeenCalled();
    const saved = await fetch(endpoint, { method: 'PATCH', headers: session, body });
    expect(saved.status).toBe(200);
    expect(saved.headers.get('Cache-Control')).toBe('no-store');
    expect(writes.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ sub: 'reader' }), JSON.parse(body));
    const extraOwner = await fetch(endpoint, {
      method: 'PATCH',
      headers: session,
      body: JSON.stringify({ ...JSON.parse(body), userId: 'other' }),
    });
    expect(extraOwner.status).toBe(400);
  });

  it('blocks writes from anonymous, cookie-only and read-only clients before executing a tool', async () => {
    for (const headers of [
      {},
      { Cookie: `${AUTH_SESSION_COOKIE_NAME}=browser-session` },
      { Authorization: 'Bearer read-token' },
    ]) {
      const blocked = await post(call('setCurrentUserInterest'), headers);
      expect([401, 403]).toContain(blocked.status);
    }
    expect(writes.submit).not.toHaveBeenCalled();
    expect(limits.assertAllowed).not.toHaveBeenCalledWith(
      expect.objectContaining({ policy: expect.objectContaining({ name: 'mcp-user-setCurrentUserInterest' }) }),
    );
  });

  it('charges the write-specific quota and passes only the authenticated identity and validated arguments', async () => {
    const writer = actor();
    writer.oidcScopeSet.add('mcp:user:write');
    auth.authenticateMcpAccessToken.mockResolvedValue(writer);
    const args = { targetType: 'EVENT', targetId: 'own-event', interested: true };
    const key = '01999999-1111-7000-8000-111111111111';
    const envelope = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'setCurrentUserInterest',
        arguments: { arguments: args, idempotencyKey: key },
      },
    };
    const response = await post(envelope, { Authorization: 'Bearer write-token' });
    expect(response.status).toBe(200);
    expect((await message(response)).result.structuredContent).toMatchObject({ state: 'PENDING' });
    expect(writes.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        sub: writer.sub,
        token: '',
        claims: expect.objectContaining({ azp: writer.claims['azp'] }),
        oidcScopeSet: new Set(writer.oidcScopeSet),
      }),
      'setCurrentUserInterest',
      args,
      key,
    );
    expect(limits.assertAllowed).toHaveBeenCalledWith(
      expect.objectContaining({ policy: expect.objectContaining({ name: 'mcp-user-setCurrentUserInterest' }) }),
    );
  });

  it('publishes resource-specific OAuth metadata and the complete tool registration', async () => {
    const metadata = await fetch(config.metadataUrl);
    expect(await metadata.json()).toMatchObject({
      resource: config.resourceUrl,
      scopes_supported: ['mcp:user:read', 'mcp:user:write'],
    });
    const response = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const result = await message(response);
    expect(JSON.stringify(result)).toContain('validatePublicCertificatePdf');
    expect(JSON.stringify(result)).toContain('read_user_result');
    expect(JSON.stringify(result)).toContain('evaluateCurrentUserPermissions');
    expect(JSON.stringify(result)).not.toContain('propose_admin');
  });
});
