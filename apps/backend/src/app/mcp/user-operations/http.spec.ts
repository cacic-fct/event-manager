import { type INestApplication, HttpException, RequestMethod, UnauthorizedException } from '@nestjs/common';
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
  const config = {
    enabled: true,
    resourceUrl: 'http://127.0.0.1:1/api/mcp/user',
    metadataUrl: '',
    allowedClients: ['user-client'],
    allowedOrigins: new Set<string>(),
  };
  const auth = {
    authenticateMcpAccessToken: jest.fn(),
    getIssuerUrl: () => 'https://identity.example.test/realms/cacic',
  };
  const prisma = { people: { findMany: jest.fn() } };
  const limits = { assertAllowed: jest.fn() };
  const selected = USER_MCP_OPERATIONS.filter((item) => ['me', 'serverVersion'].includes(item.field));
  const bridge = {
    catalog: () => selected.map((definition) => ({ definition, graphql: { schema: z.strictObject({}) } })),
    execute: jest.fn(),
  };
  const rest = { execute: jest.fn() };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [McpUserTransportController, McpUserMetadataController],
      providers: [
        McpUserAuthGuard,
        McpUserToolServer,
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
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as AddressInfo;
    origin = `http://127.0.0.1:${address.port}`;
    config.resourceUrl = `${origin}${MCP_USER_PATH}`;
    config.metadataUrl = `${origin}${MCP_USER_METADATA_PATH}`;
    config.allowedOrigins = new Set([origin]);
  });
  afterAll(async () => app?.close());
  beforeEach(() => {
    jest.clearAllMocks();
    config.enabled = true;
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

  it('publishes resource-specific OAuth metadata and the complete tool registration', async () => {
    const metadata = await fetch(config.metadataUrl);
    expect(await metadata.json()).toMatchObject({ resource: config.resourceUrl, scopes_supported: ['mcp:user:read'] });
    const response = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const result = await message(response);
    expect(JSON.stringify(result)).toContain('validatePublicCertificatePdf');
    expect(JSON.stringify(result)).toContain('read_user_result');
    expect(JSON.stringify(result)).not.toContain('propose_admin');
  });
});
