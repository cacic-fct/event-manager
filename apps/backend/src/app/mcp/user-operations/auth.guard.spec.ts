import type { ExecutionContext } from '@nestjs/common';
import type { Response } from 'express';
import type { AuthenticatedRequest } from '../../auth/authenticated-request';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import type { KeycloakAuthService } from '../../auth/keycloak-auth.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { RateLimitService } from '../../rate-limit/rate-limit.service';
import { McpUserAuthGuard, MCP_USER_RESULT_POLICY } from './auth.guard';
import { USER_MCP_OPERATIONS } from './catalog';
import type { McpUserConfig } from './config';
import type { McpUserConnectionKeys } from './connection-keys';
import { USER_MCP_REST_OPERATIONS } from './rest-catalog';
import { USER_MCP_WRITE_OPERATIONS } from './write-catalog';
import { USER_MCP_REST_WRITES, USER_MCP_WRITE_FILE_POLICIES } from './write-rest-catalog';

const { jest } = import.meta;
const reads = [...USER_MCP_OPERATIONS, ...USER_MCP_REST_OPERATIONS];
const writes = [
  ...USER_MCP_WRITE_OPERATIONS,
  ...USER_MCP_REST_WRITES,
  { field: 'begin_user_write_file', policy: USER_MCP_WRITE_FILE_POLICIES.begin_user_write_file },
  { field: 'append_user_write_file', policy: USER_MCP_WRITE_FILE_POLICIES.append_user_write_file },
];
const personalReads = [
  ...reads.filter(({ access }) => access === 'USER'),
  { field: 'user_write_status', policy: USER_MCP_WRITE_FILE_POLICIES.user_write_status },
];
const publicReads = [
  ...reads.filter(({ access }) => access === 'PUBLIC'),
  { field: 'read_user_result', policy: MCP_USER_RESULT_POLICY },
];

describe('personal MCP authorization and quota for each registered operation', () => {
  const config = {
    enabled: true,
    oauthEnabled: true,
    resourceUrl: 'https://events.example.test/api/mcp/user',
    metadataUrl: 'https://events.example.test/.well-known/oauth-protected-resource/api/mcp/user',
    allowedOrigins: new Set(['https://events.example.test']),
    allowedClients: ['assistant'],
  };
  const account = { findMany: jest.fn(async () => [{ deletedAt: null, lgpdDeletionRequestId: null }]) };
  const limits = { assertAllowed: jest.fn(async () => undefined) };
  const auth = { authenticateMcpAccessToken: jest.fn<Promise<AuthenticatedUser>, []>() };
  const guard = new McpUserAuthGuard(
    config as McpUserConfig,
    auth as unknown as KeycloakAuthService,
    { people: account } as unknown as PrismaService,
    limits as unknown as RateLimitService,
    {} as McpUserConnectionKeys,
  );

  function actor(scopes: string[]): AuthenticatedUser {
    return {
      sub: 'person-owning-this-session',
      token: 'private-credential',
      claims: { azp: 'assistant', is_onboarded: true },
      realm_access: { roles: [] },
      roles: [],
      roleSet: new Set(),
      permissions: [],
      permissionSet: new Set(),
      scopes: [],
      scopeSet: new Set(),
      oidcScopes: scopes,
      oidcScopeSet: new Set(scopes),
    };
  }

  function request(field: string, scopes?: string[]) {
    const httpRequest = {
      method: 'POST',
      headers: {
        host: 'events.example.test',
        cookie: 'cacic_eventos_session=browser-session',
        ...(scopes ? { authorization: 'Bearer signed-token' } : {}),
      },
      user: actor(['mcp:user:read', 'mcp:user:write']),
      body: { jsonrpc: '2.0', method: 'tools/call', params: { name: field } },
    } as AuthenticatedRequest;
    const response = { setHeader: jest.fn(), removeHeader: jest.fn() } as unknown as Response;
    if (scopes) auth.authenticateMcpAccessToken.mockResolvedValue(actor(scopes));
    const context = {
      switchToHttp: () => ({ getRequest: () => httpRequest, getResponse: () => response }),
    } as ExecutionContext;
    return { activate: () => guard.canActivate(context), httpRequest, response };
  }

  beforeEach(() => jest.clearAllMocks());

  it.each(publicReads)('allows anonymous $field and charges its operation quota', async ({ field, policy }) => {
    const anonymous = request(field);
    await expect(anonymous.activate()).resolves.toBe(true);
    expect(anonymous.httpRequest.user).toBeUndefined();
    expect(auth.authenticateMcpAccessToken).not.toHaveBeenCalled();
    expect(account.findMany).not.toHaveBeenCalled();
    expect(limits.assertAllowed).toHaveBeenLastCalledWith(expect.objectContaining({ policy, resourceParts: [] }));
  });

  it.each(personalReads)(
    'requires personal read access for $field and charges its quota',
    async ({ field, policy }) => {
      const anonymous = request(field);
      await expect(anonymous.activate()).rejects.toMatchObject({ status: 401 });
      expect(anonymous.httpRequest.user).toBeUndefined();
      expect(limits.assertAllowed).toHaveBeenCalledTimes(1);
      const wrongScope = request(field, ['mcp:admin:read', 'mcp:user:write']);
      await expect(wrongScope.activate()).rejects.toMatchObject({ status: 403 });
      expect(limits.assertAllowed).toHaveBeenCalledTimes(2);

      const reader = request(field, ['mcp:user:read']);
      await expect(reader.activate()).resolves.toBe(true);
      expect(reader.httpRequest.user).toMatchObject({ token: '', authenticationTransport: 'mcp' });
      expect(limits.assertAllowed).toHaveBeenLastCalledWith(
        expect.objectContaining({ policy, resourceParts: ['assistant'], request: reader.httpRequest }),
      );
    },
  );

  it.each(writes)('requires both personal scopes for $field and charges its quota', async ({ field, policy }) => {
    await expect(request(field).activate()).rejects.toMatchObject({ status: 401 });
    const reader = request(field, ['mcp:user:read', 'mcp:admin:proposals:create']);
    await expect(reader.activate()).rejects.toMatchObject({ status: 403 });
    expect(reader.response.setHeader).toHaveBeenLastCalledWith(
      'WWW-Authenticate',
      expect.stringContaining('scope="mcp:user:read mcp:user:write"'),
    );
    await expect(request(field, ['mcp:user:write']).activate()).rejects.toMatchObject({ status: 403 });
    expect(limits.assertAllowed).toHaveBeenCalledTimes(3);

    const writer = request(field, ['mcp:user:read', 'mcp:user:write']);
    await expect(writer.activate()).resolves.toBe(true);
    expect(limits.assertAllowed).toHaveBeenLastCalledWith(
      expect.objectContaining({ policy, resourceParts: ['assistant'], request: writer.httpRequest }),
    );
  });
});
