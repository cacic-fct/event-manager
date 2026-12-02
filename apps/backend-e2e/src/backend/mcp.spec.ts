import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import axios from 'axios';
import { z } from 'zod';

const userPath = '/api/mcp/user';
const adminPath = '/api/mcp/admin';
const webClient = 'cacic-event-manager';
const userClient = 'personal-mcp-e2e';
const adminClient = 'admin-mcp-e2e';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const kid = 'mcp-e2e';
const actorId = randomUUID();
const personId = randomUUID();
const eventId = randomUUID();
const outsideEventId = randomUUID();
const email = `mcp-${actorId}@example.test`;
const originalEnv = process.env;
let webAccessToken: string | undefined;

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
}

// Use a local OIDC issuer with the full app, a migrated PostgreSQL database,
// and the same in-memory Redis/queue option as the default E2E runner.
const identityProvider = createServer(async (request, response) => {
  if (request.url === '/protocol/openid-connect/certs') {
    json(response, 200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' }] });
    return;
  }
  if (request.method === 'POST') {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    const form = new URLSearchParams(body);
    if (
      request.url === '/protocol/openid-connect/token' &&
      form.get('grant_type') === 'password' &&
      form.get('username') === email
    ) {
      webAccessToken = token(webClient, webClient, 'openid');
      json(response, 200, { access_token: webAccessToken, expires_in: 300 });
      return;
    }
    if (request.url === '/protocol/openid-connect/token/introspect') {
      json(response, 200, { active: form.get('token') === webAccessToken });
      return;
    }
  }
  json(response, 404, { error: 'unknown_test_issuer_request' });
});
identityProvider.listen(0, '127.0.0.1');
await once(identityProvider, 'listening');
const issuer = `http://127.0.0.1:${(identityProvider.address() as AddressInfo).port}`;

process.env = {
  ...originalEnv,
  KEYCLOAK_REALM_URL: issuer,
  KEYCLOAK_CLIENT_ID: webClient,
  KEYCLOAK_PASSWORD_LOGIN_ENABLED: 'true',
  MCP_USER_ENABLED: 'true',
  MCP_USER_RESOURCE_URL: 'http://127.0.0.1:3000' + userPath,
  MCP_USER_ALLOWED_CLIENTS: userClient,
  MCP_USER_CIMD_CLIENT_IDS: '',
  MCP_ADMIN_ENABLED: 'true',
  MCP_ADMIN_RESOURCE_URL: 'http://127.0.0.1:3000' + adminPath,
  MCP_ADMIN_PROPOSALS_ENABLED: 'true',
  MCP_ADMIN_ALLOWED_CLIENTS: adminClient,
};

function token(audience: string, client: string, scope: string, roles = ['access', 'super-admin']) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'RS256', kid });
  const claims = encode({
    iss: issuer,
    aud: audience,
    azp: client,
    sub: actorId,
    email,
    name: 'Pessoa MCP E2E',
    sid: actorId,
    typ: 'Bearer',
    iat: now,
    exp: now + 300,
    scope,
    is_onboarded: true,
    resource_access: { [webClient]: { roles } },
  });
  const signed = `${header}.${claims}`;
  return `${signed}.${sign('RSA-SHA256', Buffer.from(signed), privateKey).toString('base64url')}`;
}

const rpcResult = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.literal(1),
  result: z.object({ isError: z.boolean().optional(), structuredContent: z.unknown().optional() }).passthrough(),
});

describe('MCP operations through the complete backend HTTP app', () => {
  let origin: string;
  let db: PrismaClient;
  let cookie: string;

  beforeAll(async () => {
    origin = z.url().parse(axios.defaults.baseURL);
    process.env.MCP_USER_RESOURCE_URL = origin + userPath;
    process.env.MCP_ADMIN_RESOURCE_URL = origin + adminPath;
    process.env.PUBLIC_APP_ORIGIN = origin;
    process.env.MCP_ADMIN_APP_ORIGIN = origin;

    const database = new URL(z.url().parse(process.env.DATABASE_URL));
    if (!['localhost', '127.0.0.1'].includes(database.hostname) || database.pathname !== '/fct_app_test') {
      throw new Error('MCP E2E fixtures require the loopback fct_app_test database.');
    }
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: database.href }) });
    await db.user.create({ data: { id: actorId, email, name: 'Pessoa MCP E2E' } });
    await db.people.create({ data: { id: personId, userId: actorId, email, name: 'Pessoa MCP E2E' } });
    const startDate = new Date(Date.now() + 24 * 60 * 60_000);
    const endDate = new Date(startDate.getTime() + 60 * 60_000);
    await db.event.createMany({
      data: [
        {
          id: eventId,
          name: 'Evento MCP E2E',
          description: 'Descrição original',
          startDate,
          endDate,
          interestEnabled: true,
          publicationState: 'PUBLISHED',
        },
        { id: outsideEventId, name: 'Evento fora da delegação', startDate, endDate },
      ],
    });
    const login = await fetch(origin + '/api/auth/password-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'test-issuer-password' }),
    });
    expect(login.status).toBe(201);
    cookie = z.string().parse(login.headers.get('set-cookie')?.split(';', 1)[0]);
  });

  afterAll(async () => {
    try {
      if (db) {
        await db.mcpUserSettings.deleteMany({ where: { userId: actorId } });
        await db.mcpAdminDelegation.deleteMany({ where: { userId: actorId } });
        await db.mcpAdminOperationDelegation.deleteMany({ where: { userId: actorId } });
        await db.mcpAdminOperationLog.deleteMany({ where: { userId: actorId } });
        await db.auditLogEntry.deleteMany({ where: { actorId } });
        await db.eventInterest.deleteMany({ where: { personId } });
        await db.event.deleteMany({ where: { id: { in: [eventId, outsideEventId] } } });
        await db.people.deleteMany({ where: { id: personId } });
        await db.user.deleteMany({ where: { id: actorId } });
      }
    } finally {
      await db?.$disconnect();
      process.env = originalEnv;
      identityProvider.close();
    }
  });

  function rpc(path: string, method: string, params?: unknown, bearer?: string) {
    return fetch(origin + path, {
      method: 'POST',
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  }

  function call(path: string, name: string, args: object, bearer?: string) {
    return rpc(path, 'tools/call', { name, arguments: args }, bearer);
  }

  async function message(response: Response) {
    expect(response.status).toBe(200);
    const body = await response.text();
    const data = body.split('\n').find((line) => line.startsWith('data: '));
    return rpcResult.parse(JSON.parse(data ? data.slice(6) : body)).result;
  }

  function browser(path: string, method = 'GET', body?: unknown, bearer?: string) {
    return fetch(origin + path, {
      method,
      headers: {
        Cookie: cookie,
        Origin: origin,
        'X-MCP-Review': '1',
        'Content-Type': 'application/json',
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  it('serves distinct metadata, keeps anonymous public tools available, and rejects cross-resource tokens', async () => {
    for (const [path, scopes] of [
      [userPath, ['mcp:user:read', 'mcp:user:write']],
      [adminPath, ['mcp:admin:read', 'mcp:admin:proposals:create']],
    ] as const) {
      const metadata = await fetch(origin + '/.well-known/oauth-protected-resource' + path);
      expect(metadata.status).toBe(200);
      expect(await metadata.json()).toMatchObject({
        resource: origin + path,
        authorization_servers: [issuer],
        scopes_supported: scopes,
      });
    }
    const version = await message(await call(userPath, 'serverVersion', {}));
    expect(version.structuredContent).toEqual({ result: expect.stringMatching(/\S/) });
    expect((await call(userPath, 'me', {})).status).toBe(401);
    const personal = token(origin + userPath, userClient, 'mcp:user:read', ['access']);
    const admin = token(origin + adminPath, adminClient, 'mcp:admin:read');
    expect((await rpc(adminPath, 'tools/list', undefined, personal)).status).toBe(401);
    expect((await rpc(userPath, 'tools/list', undefined, admin)).status).toBe(401);
    const wrongAudience = token(origin + adminPath, userClient, 'mcp:user:read', ['access']);
    const wrongClient = token(origin + userPath, adminClient, 'mcp:user:read', ['access']);
    expect((await call(userPath, 'me', {}, wrongAudience)).status).toBe(401);
    expect((await call(userPath, 'me', {}, wrongClient)).status).toBe(401);
    expect((await message(await call(userPath, 'me', {}, personal))).structuredContent).toMatchObject({ sub: actorId });
    expect((await message(await call(adminPath, 'list_delegations', {}, admin))).structuredContent).toEqual({
      delegations: [],
    });
  });

  it('issues a browser-bound connection key that respects write consent and stops working after revocation', async () => {
    const path = userPath + '/connection';
    const issued = await browser(path, 'POST');
    expect(issued.status).toBe(201);
    const { key } = z.object({ key: z.string().startsWith('cacic_mcp_') }).parse(await issued.json());
    expect((await message(await call(userPath, 'me', {}, key))).structuredContent).toMatchObject({ sub: actorId });
    const input = {
      arguments: { targetType: 'EVENT', targetId: eventId, interested: true },
      idempotencyKey: randomUUID(),
    };
    const write = await message(await call(userPath, 'setCurrentUserInterest', input, key));
    expect(write.isError).toBe(true);
    expect(write.content).toEqual([{ type: 'text', text: 'Escrita por assistentes está desativada.' }]);
    expect((await browser(path, 'DELETE')).status).toBe(204);
    expect((await call(userPath, 'me', {}, key)).status).toBe(401);
  });

  it('applies a reviewed personal write once and keeps approval out of the MCP bearer channel', async () => {
    const personal = token(origin + userPath, userClient, 'mcp:user:read mcp:user:write', ['access']);
    const readOnly = token(origin + userPath, userClient, 'mcp:user:read', ['access']);
    const target = { targetType: 'EVENT', targetId: eventId };
    const write = { arguments: { ...target, interested: true }, idempotencyKey: randomUUID() };
    const submit = (bearer: string) => call(userPath, 'setCurrentUserInterest', write, bearer);
    expect((await submit(readOnly)).status).toBe(403);
    expect((await message(await submit(personal))).isError).toBe(true);

    const settings = await browser(userPath + '/settings', 'PATCH', {
      mode: 'REVIEW',
      expectedVersion: 0,
      operationModes: {},
      responsibilityAcknowledged: false,
    });
    expect(settings.status).toBe(200);
    const proposed = z
      .object({ proposalId: z.uuid(), state: z.literal('PENDING') })
      .parse((await message(await submit(personal))).structuredContent);
    expect((await message(await submit(personal))).structuredContent).toMatchObject(proposed);
    expect(await db.eventInterest.count({ where: { eventId } })).toBe(0);

    const list = await browser(userPath + '/proposals');
    expect(list.status).toBe(200);
    const itemSchema = z.object({ id: z.uuid(), fingerprint: z.string(), canApprove: z.boolean() });
    const { items } = z.object({ items: z.array(itemSchema) }).parse(await list.json());
    const item = itemSchema.parse(items.find(({ id }) => id === proposed.proposalId));
    expect(item.canApprove).toBe(true);
    const expectedFingerprint = item.fingerprint;
    const proposal = userPath + '/proposals/' + proposed.proposalId;
    const review = await browser(proposal + '/review', 'POST', { expectedFingerprint });
    expect(review.status).toBe(201);
    const decision = { decision: 'APPROVE', expectedFingerprint, review: await review.json() };
    expect((await browser(proposal + '/decision', 'POST', decision, personal)).status).toBe(401);
    expect(await db.eventInterest.count({ where: { eventId } })).toBe(0);
    const approved = await browser(proposal + '/decision', 'POST', decision);
    expect(approved.status).toBe(201);
    expect(await approved.json()).toEqual({ success: true, state: 'APPLIED' });
    expect((await browser(proposal + '/decision', 'POST', decision)).status).toBe(409);
    expect((await message(await submit(personal))).structuredContent).toMatchObject({
      proposalId: proposed.proposalId,
      state: 'APPLIED',
    });

    const interests = await db.eventInterest.findMany({ where: { eventId } });
    expect(interests).toEqual([expect.objectContaining({ personId, deletedAt: null })]);
    const [interest] = interests;
    const result = await message(await call(userPath, 'currentUserInterest', target, readOnly));
    expect(result.structuredContent).toMatchObject({ id: interest.id, eventId, personId });
    const audit = await db.auditLogEntry.findMany({
      where: { entityId: interest.id, actorId },
      select: { metadata: true },
    });
    expect(audit).toEqual([{ metadata: expect.objectContaining({ source: 'mcp' }) }]);
  });

  it('enforces event delegation, OAuth capability, human rejection, and immediate revocation', async () => {
    const adminRoutes = '/api/admin/mcp';
    const admin = token(origin + adminPath, adminClient, 'mcp:admin:read mcp:admin:proposals:create');
    const readOnly = token(origin + adminPath, adminClient, 'mcp:admin:read');
    const withoutBusinessPermission = token(origin + adminPath, adminClient, 'mcp:admin:read', ['access']);
    const delegation = await browser(adminRoutes + '/delegations', 'POST', {
      clientId: adminClient,
      eventIds: [eventId],
      capabilities: ['EVENT_READ', 'DESCRIPTION_PROPOSE'],
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      maxProposals: 2,
    });
    expect(delegation.status).toBe(201);
    const { id: delegationId } = z.object({ id: z.uuid() }).parse(await delegation.json());
    const allowed = { delegationId, eventId };
    const event = z
      .object({ id: z.literal(eventId), description: z.literal('Descrição original'), updatedAt: z.iso.datetime() })
      .parse((await message(await call(adminPath, 'get_event', allowed, readOnly))).structuredContent);
    const outOfScope = await message(
      await call(adminPath, 'get_event', { delegationId, eventId: outsideEventId }, readOnly),
    );
    expect(outOfScope.isError).toBe(true);
    const lostPermissions = await message(await call(adminPath, 'get_event', allowed, withoutBusinessPermission));
    expect(lostPermissions.isError).toBe(true);

    const input = {
      ...allowed,
      description: 'Descrição proposta',
      expectedUpdatedAt: event.updatedAt,
      idempotencyKey: randomUUID(),
    };
    const propose = (bearer: string) => call(adminPath, 'propose_event_description_change', input, bearer);
    expect((await propose(readOnly)).status).toBe(403);
    const proposed = z
      .object({ proposalId: z.uuid(), state: z.literal('PENDING') })
      .parse((await message(await propose(admin))).structuredContent);
    expect((await message(await propose(admin))).structuredContent).toMatchObject(proposed);
    const persisted = await db.event.findUnique({ where: { id: eventId }, select: { description: true } });
    expect(persisted).toEqual({ description: 'Descrição original' });

    const decisionPath = adminRoutes + '/proposals/' + proposed.proposalId + '/decision';
    const decision = await browser(decisionPath, 'POST', {
      decision: 'REJECT',
      expectedUpdatedAt: event.updatedAt,
    });
    expect(decision.status).toBe(201);
    const reference = { delegationId, proposalId: proposed.proposalId };
    const status = await message(await call(adminPath, 'get_proposal_status', reference, admin));
    expect(status.structuredContent).toMatchObject({ state: 'REJECTED' });
    expect((await browser(adminRoutes + '/delegations/' + delegationId + '/revoke', 'POST', {})).status).toBe(201);
    expect((await message(await call(adminPath, 'get_event', allowed, readOnly))).isError).toBe(true);
  });

  it('requires explicit data consent and current permissions for a dynamically registered administrative query', async () => {
    const path = '/api/admin/mcp/operations/delegations';
    const tool = 'admin_workspaceEventSubscriptionCount';
    const readOnly = token(origin + adminPath, adminClient, 'mcp:admin:read');
    const downgraded = token(origin + adminPath, adminClient, 'mcp:admin:read', ['access']);
    const listTools = async () => {
      const response = await message(await rpc(adminPath, 'tools/list', undefined, readOnly));
      return z
        .array(z.object({ name: z.string() }))
        .parse(response.tools)
        .map(({ name }) => name);
    };
    expect(await listTools()).not.toContain(tool);

    const input = {
      clientId: adminClient,
      operations: ['workspaceEventSubscriptionCount'],
      scope: { mode: 'RESOURCE', kind: 'EVENT', id: eventId },
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      maxProposals: 1,
    };
    expect((await browser(path, 'POST', { ...input, personalData: false })).status).toBe(400);
    const created = await browser(path, 'POST', { ...input, personalData: true });
    expect(created.status).toBe(201);
    const { id: delegationId } = z.object({ id: z.uuid() }).parse(await created.json());
    const args = { delegationId, arguments: { eventId } };
    expect(await listTools()).toContain(tool);
    expect((await message(await call(adminPath, tool, args, readOnly))).structuredContent).toEqual({ result: 0 });
    expect((await message(await call(adminPath, tool, args, downgraded))).isError).toBe(true);
    const outsideScope = { delegationId, arguments: { eventId: outsideEventId } };
    expect((await message(await call(adminPath, tool, outsideScope, readOnly))).isError).toBe(true);

    expect((await browser(path + '/' + delegationId + '/revoke', 'POST', {})).status).toBe(201);
    expect(await listTools()).not.toContain(tool);
  });

  it('enforces different OAuth capabilities when staging files for transfer previews and proposals', async () => {
    const operations = ['previewDataTransfer', 'applyDataTransfer'];
    const created = await browser('/api/admin/mcp/operations/delegations', 'POST', {
      clientId: adminClient,
      operations,
      scope: { mode: 'ALL_AUTHORIZED' },
      personalData: true,
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      maxProposals: 1,
    });
    expect(created.status).toBe(201);
    const { id: delegationId } = z.object({ id: z.uuid() }).parse(await created.json());
    const readOnly = token(origin + adminPath, adminClient, 'mcp:admin:read');
    const proposeOnly = token(origin + adminPath, adminClient, 'mcp:admin:proposals:create');
    const bytes = Buffer.from('{}');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const input = {
      delegationId,
      operation: 'applyDataTransfer',
      purpose: 'data-transfer-document',
      target: {},
      fileName: 'transfer.json',
      contentType: 'application/json',
      expectedSizeBytes: bytes.length,
      expectedSha256: sha256,
    };
    const preview = await call(adminPath, 'begin_admin_file', { ...input, operation: 'previewDataTransfer' }, readOnly);
    expect((await message(preview)).structuredContent).toMatchObject({ sha256 });

    const staged = await message(await call(adminPath, 'begin_admin_file', input, proposeOnly));
    expect((await call(adminPath, 'begin_admin_file', input, readOnly)).status).toBe(403);
    const { artifactId } = z.object({ artifactId: z.uuid() }).parse(staged.structuredContent);
    const owner = { delegationId, operation: input.operation, artifactId };
    const chunk = { ...owner, offset: 0, base64: bytes.toString('base64') };
    expect((await call(adminPath, 'append_admin_file', chunk, readOnly)).status).toBe(403);
    expect((await message(await call(adminPath, 'append_admin_file', chunk, proposeOnly))).isError).toBeUndefined();
    expect((await call(adminPath, 'finalize_admin_file', owner, readOnly)).status).toBe(403);
    const finalized = await message(await call(adminPath, 'finalize_admin_file', owner, proposeOnly));
    expect(finalized.structuredContent).toMatchObject({ artifactId, sha256, sizeBytes: bytes.length });
    expect((await call(adminPath, 'read_admin_file_chunk', { ...owner, offset: 0 }, proposeOnly)).status).toBe(403);
    expect(await db.mcpAdminCommand.count({ where: { delegationId } })).toBe(0);
  });
});
