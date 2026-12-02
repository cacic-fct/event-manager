import { McpUserConnectionKeys } from '../user-operations/connection-keys';
import type { McpUserConfig } from '../user-operations/config';
import type { KeycloakAuthService } from '../../auth/keycloak-auth.service';
import Redis from 'ioredis';
import { createHash } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { RateLimitService } from '../../rate-limit/rate-limit.service';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { mcpOperationRatePolicy } from './operation-rate-policy';
import { McpReadResults } from './read-results';
import { McpReadUploads } from './read-uploads';

const url = process.env['MCP_REDIS_TEST_URL'];
if (!url || process.env['MCP_REDIS_ISOLATED'] !== '1' || !/^redis:\/\/127\.0\.0\.1:\d+$/.test(url)) {
  throw new Error('Use tools/run-mcp-read-delivery-tests.mjs with its owned disposable Redis.');
}

describe('MCP response delivery and individual quotas with real Redis', () => {
  const redis = new Redis(url, { lazyConnect: true });
  const results = new McpReadResults(redis);
  const uploads = new McpReadUploads(redis);
  const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  beforeAll(async () => {
    await redis.connect();
  });
  beforeEach(async () => {
    await redis.flushdb();
  });
  afterAll(async () => {
    await redis.quit();
  });

  it('stores only a connection key digest, allows one per session, and caps expiration at session lifetime', async () => {
    const config = { resourceUrl: 'https://events.example.test/api/mcp/user' } as McpUserConfig;
    const sessionExpiresAt = Date.now() + 30_000;
    const auth = { getSessionExpiration: async () => sessionExpiresAt } as unknown as KeycloakAuthService;
    const connections = new McpUserConnectionKeys(redis, config, auth);
    const outcomes = await Promise.allSettled([connections.create('same-session'), connections.create('same-session')]);
    const issued = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    expect(issued).toHaveLength(1);
    const { key, expiresAt } = issued[0].value;
    const [stored] = await redis.keys('cacic:mcp:user-connection:*');
    expect(await redis.get(stored)).not.toContain(key);
    expect(await redis.ttl(stored)).toBeLessThanOrEqual(30);
    expect(expiresAt).toBeLessThanOrEqual(sessionExpiresAt);
    await connections.revoke('another-session');
    expect(await connections.status('same-session')).toEqual({ expiresAt });
    await connections.revoke('same-session');
    expect(await connections.status('same-session')).toEqual({ expiresAt: null });
  });

  it('delivers exact UTF-8 response bytes in bounded chunks and verifies the complete hash', async () => {
    const value = { text: 'Participação e certificados 📅 '.repeat(10000) };
    const reference = (await results.deliver('user-a:client-a', value)) as {
      resultId: string;
      sizeBytes: number;
      sha256: string;
    };
    const chunks: Buffer[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const chunk = await results.chunk('user-a:client-a', reference.resultId, offset);
      const bytes = Buffer.from(chunk.base64, 'base64');
      expect(bytes.length).toBeLessThanOrEqual(48 * 1024);
      chunks.push(bytes);
      offset = chunk.nextOffset;
    }
    const bytes = Buffer.concat(chunks);
    expect(bytes.length).toBe(reference.sizeBytes);
    expect(sha256(bytes)).toBe(reference.sha256);
    expect(JSON.parse(bytes.toString())).toEqual(value);
    await expect(results.chunk('user-b:client-a', reference.resultId, 0)).rejects.toThrow();
    await expect(results.chunk('user-a:client-b', reference.resultId, 0)).rejects.toThrow();
  });

  it('expires response snapshots and keeps at most two large responses per identity', async () => {
    const value = { text: 'x'.repeat(100000) };
    const first = (await results.deliver('owner', value)) as { resultId: string };
    const second = (await results.deliver('owner', value)) as { resultId: string };
    const third = (await results.deliver('owner', value)) as { resultId: string };
    await expect(results.chunk('owner', first.resultId, 0)).rejects.toThrow();
    await expect(results.chunk('owner', second.resultId, 0)).resolves.toBeDefined();
    await expect(results.chunk('owner', third.resultId, 0)).resolves.toBeDefined();
    const key = (await redis.keys('*')).find((item) => item.endsWith(third.resultId));
    expect(key).toBeDefined();
    await redis.expire(key as string, 0);
    await expect(results.chunk('owner', third.resultId, 0)).rejects.toThrow();
  });

  it('atomically rejects competing appends, binds uploads to identity, verifies SHA-256 and consumes the file', async () => {
    const pdf = Buffer.from('%PDF-1.7\nexample');
    const ref = await uploads.begin('owner', pdf.length, sha256(pdf));
    const writes = await Promise.allSettled([
      uploads.append('owner', ref.uploadId, 0, pdf.toString('base64')),
      uploads.append('owner', ref.uploadId, 0, pdf.toString('base64')),
    ]);
    expect(writes.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    await expect(uploads.consume('other-owner', ref.uploadId)).rejects.toThrow();
    const reads = await Promise.allSettled([
      uploads.consume('owner', ref.uploadId),
      uploads.consume('owner', ref.uploadId),
    ]);
    expect(reads).toEqual(
      expect.arrayContaining([
        { status: 'fulfilled', value: pdf },
        { status: 'rejected', reason: expect.objectContaining({ status: 404 }) },
      ]),
    );
    await expect(uploads.consume('owner', ref.uploadId)).rejects.toThrow();
  });

  it('lets human review inspect exactly the immutable write bytes without consuming them', async () => {
    const owner = JSON.stringify(['user-write', 'resource', 'user', 'client']);
    const otherClient = JSON.stringify(['user-write', 'resource', 'user', 'other-client']);
    const bytes = Buffer.from('synthetic immutable uploaded image');
    const ref = await uploads.begin(owner, bytes.length, sha256(bytes));
    await uploads.append(owner, ref.uploadId, 0, bytes.toString('base64'));
    await expect(uploads.read(otherClient, ref.uploadId)).rejects.toThrow();
    expect(await uploads.read(owner, ref.uploadId)).toEqual(bytes);
    expect(await uploads.read(owner, ref.uploadId)).toEqual(bytes);
    await expect(
      uploads.append(owner, ref.uploadId, bytes.length, Buffer.from('changed').toString('base64')),
    ).rejects.toThrow();
    expect(await uploads.read(owner, ref.uploadId)).toEqual(bytes);
  });

  it('rejects incomplete files, mismatched hashes, invalid base64 and oversized appends', async () => {
    const pdf = Buffer.from('%PDF-1.7\nexample');
    const ref = await uploads.begin('owner', pdf.length, '0'.repeat(64));
    await expect(uploads.consume('owner', ref.uploadId)).rejects.toThrow();
    await expect(uploads.append('owner', ref.uploadId, 0, 'invalid')).rejects.toThrow();
    await expect(
      uploads.append('owner', ref.uploadId, 0, Buffer.alloc(49 * 1024).toString('base64')),
    ).rejects.toThrow();
    await uploads.append('owner', ref.uploadId, 0, pdf.toString('base64'));
    await expect(uploads.consume('owner', ref.uploadId)).rejects.toThrow('SHA-256');
    await expect(uploads.consume('owner', ref.uploadId)).rejects.toThrow('SHA-256');
  });

  it('keeps small responses inline without allocating Redis state and rejects excessive results', async () => {
    // JSON object syntax adds eleven bytes; the accented characters each need two UTF-8 bytes.
    const inline = { text: `${'á'.repeat((96 * 1024 - 12) / 2)}x` };
    expect(Buffer.byteLength(JSON.stringify(inline))).toBe(96 * 1024);
    expect(await results.deliver('owner', inline)).toBe(inline);
    expect(await redis.dbsize()).toBe(0);
    await expect(results.deliver('owner', { text: 'x'.repeat(32 * 1024 * 1024) })).rejects.toThrow(
      'Resultado excessivo',
    );
    expect(await redis.dbsize()).toBe(0);
    await expect(results.deliver('owner', { text: `${inline.text}x` })).resolves.toMatchObject({
      resultId: expect.any(String),
      sizeBytes: 96 * 1024 + 1,
      nextTool: 'read_user_result',
    });
  });

  it('does not extend response lifetime while reading and rejects offsets outside the stored response', async () => {
    const reference = (await results.deliver('owner', { text: 'x'.repeat(100000) })) as { resultId: string };
    const key = (await redis.keys('*')).find((item) => item.endsWith(reference.resultId));
    expect(key).toBeDefined();
    await redis.expire(key as string, 30);
    const chunk = await results.chunk('owner', reference.resultId, 0);
    expect(await redis.ttl(key as string)).toBeLessThanOrEqual(30);
    await expect(results.chunk('owner', reference.resultId, chunk.sizeBytes)).rejects.toThrow();
    const last = await results.chunk('owner', reference.resultId, chunk.sizeBytes - 1);
    expect(Buffer.from(last.base64, 'base64')).toEqual(Buffer.from('}'));
    expect(last.nextOffset).toBeNull();
  });

  it('keeps upload metadata and bytes on the original lifetime and preserves bytes after a canceled read', async () => {
    const bytes = Buffer.from('%PDF-1.7\nexample');
    const reference = await uploads.begin('owner', bytes.length, sha256(bytes));
    const key = (await redis.keys('*')).find((item) => item.endsWith(reference.uploadId));
    expect(key).toBeDefined();
    await redis.expire(key as string, 30);
    await uploads.append('owner', reference.uploadId, 0, bytes.toString('base64'));
    expect(await redis.ttl(key as string)).toBeLessThanOrEqual(30);
    expect(await redis.ttl(`${key}:bytes`)).toBeLessThanOrEqual(30);
    const controller = new AbortController();
    const failure = new Error('response closed');
    controller.abort(failure);
    await expect(uploads.consume('owner', reference.uploadId, controller.signal)).rejects.toBe(failure);
    await expect(uploads.consume('owner', reference.uploadId)).resolves.toEqual(bytes);
  });

  it('enforces separate operation quotas across clients with atomic account-wide consumption', async () => {
    const limits = new RateLimitService(redis, { get: () => 'production' } as unknown as ConfigService);
    const authenticatedUser = { sub: 'reader' } as AuthenticatedUser;
    const one = mcpOperationRatePolicy('user', 'one', 2, 60);
    const two = mcpOperationRatePolicy('user', 'two', 1, 60);
    const attempts = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        limits.consume({ policy: one, authenticatedUser, resourceParts: [`client-${index}`] }),
      ),
    );
    expect(attempts.filter((item) => item.allowed)).toHaveLength(2);
    expect(attempts.find((item) => !item.allowed)?.retryAfterSeconds).toBeGreaterThan(0);
    await expect(limits.consume({ policy: two, authenticatedUser })).resolves.toMatchObject({ allowed: true });
    await expect(limits.consume({ policy: two, authenticatedUser })).resolves.toMatchObject({ allowed: false });
  });
});
