import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { McpUserCommand } from '@prisma/client';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { UserMcpWriteService, effectiveUserMcpMode, userMcpFingerprint } from './write-service';
import { McpUserConfig } from './config';
import {
  protectUserMcpPayload,
  redactUserMcpSecrets,
  revealUserMcpPayload,
  userMcpReviewSnapshot,
} from './write-payload';
const { jest } = import.meta;

function actor(id = 'owner', client = 'assistant'): AuthenticatedUser {
  return {
    sub: id,
    token: '',
    claims: { azp: client, is_onboarded: true },
    realm_access: { roles: [] },
    roles: [],
    roleSet: new Set(),
    permissions: [],
    permissionSet: new Set(),
    scopes: [],
    scopeSet: new Set(),
    oidcScopes: ['mcp:user:read', 'mcp:user:write'],
    oidcScopeSet: new Set(['mcp:user:read', 'mcp:user:write']),
  };
}
function harness() {
  let settings: Record<string, unknown> | null = null;
  const rows: McpUserCommand[] = [];
  const journal: unknown[] = [];
  let current = { value: 'before' };
  let failure = false;
  let auditedWrites = 0;
  const db = {
    people: { findMany: jest.fn(async () => [{ deletedAt: null, lgpdDeletionRequestId: null }]) },
    mcpUserSettings: {
      findUnique: jest.fn(async () => settings),
      upsert: jest.fn(
        async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
          settings = { ...(settings ? update : create) };
          return settings;
        },
      ),
    },
    mcpUserCommand: {
      create: jest.fn(async ({ data }: { data: Omit<McpUserCommand, 'id' | 'state' | 'createdAt' | 'decidedAt'> }) => {
        const row = { ...data, id: randomUUID(), state: 'PENDING', createdAt: new Date(), decidedAt: null };
        rows.push(row);
        return row;
      }),
      count: jest.fn(async () => rows.filter((row) => row.state === 'PENDING').length),
      findUnique: jest.fn(
        async ({ where }: { where: { userId_resource_clientId_idempotencyKey: Partial<McpUserCommand> } }) =>
          rows.find((row) =>
            Object.entries(where.userId_resource_clientId_idempotencyKey).every(([k, v]) => Reflect.get(row, k) === v),
          ),
      ),
      findFirst: jest.fn(async ({ where }: { where: Partial<McpUserCommand> }) =>
        rows.find((row) => Object.entries(where).every(([k, v]) => Reflect.get(row, k) === v)),
      ),
      findMany: jest.fn(async () => rows),
      updateMany: jest.fn(
        async ({ where, data }: { where: Partial<McpUserCommand>; data: Partial<McpUserCommand> }) => {
          let count = 0;
          for (const row of rows) {
            if (
              Object.entries(where).every(([k, v]) =>
                k === 'expiresAt' ? row.expiresAt > new Date() : Reflect.get(row, k) === v,
              )
            ) {
              Object.assign(row, data);
              count++;
            }
          }
          return { count };
        },
      ),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
    $transaction: async <T>(work: (tx: unknown) => Promise<T>) => work(db),
  };
  const bridge = {
    catalog: () => [{ field: 'update', title: 'Atualizar', rateLimitReason: 'Alterar o próprio valor.' }],
    definition: (field: string) => {
      if (field !== 'update') throw new BadRequestException();
      return { title: 'Atualizar' };
    },
    arguments: (field: string, input: unknown) => {
      bridge.definition(field);
      return input;
    },
    snapshot: jest.fn(
      async (_field?: string, _args?: unknown, _user?: unknown, _verifyFile?: boolean): Promise<unknown> => current,
    ),
    execute: jest.fn(
      async (
        _field: string,
        input: { value: string },
        _user: unknown,
        context: { beforeTransaction: (tx: unknown) => Promise<void> },
      ) => {
        await context.beforeTransaction(db);
        if (failure) throw new Error('Ambiguous failure');
        current = input;
        auditedWrites++;
        return current;
      },
    ),
  };
  const lock = { runForCommand: jest.fn(async (_id: string, work: () => Promise<unknown>) => work()) };
  const audit = {
    record: jest.fn(async (record: unknown) => {
      journal.push(record);
    }),
  };
  const files = { file: jest.fn() };
  const config = { resourceUrl: 'https://example.test/api/mcp/user' } as McpUserConfig;
  const service = new UserMcpWriteService(
    db as never,
    bridge as never,
    config,
    audit as never,
    lock as never,
    files as never,
  );
  const grant = (
    mode: 'REVIEW' | 'AUTHORIZED' | 'DISABLED' = 'REVIEW',
    operationModes: Record<string, 'REVIEW' | 'AUTHORIZED'> = {},
    responsibilityAcknowledged = true,
  ) =>
    service.updateSettings(actor(), {
      mode,
      operationModes,
      expectedVersion: Number(settings?.['version'] ?? 0),
      responsibilityAcknowledged,
    });
  return {
    service,
    db,
    bridge,
    rows,
    lock,
    journal,
    grant,
    files,
    get writes() {
      return auditedWrites;
    },
    setCurrent: (value: string) => {
      current = { value };
    },
    fail: () => {
      failure = true;
    },
  };
}

describe('personal MCP consent and command safety', () => {
  it('defaults to disabled and cannot be activated by an MCP proposal', async () => {
    const h = harness();
    expect(await h.service.settings(actor())).toMatchObject({ mode: 'DISABLED', operationModes: {}, version: 0 });
    await expect(h.service.submit(actor(), 'update', { value: 'after' }, randomUUID())).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(h.bridge.execute).not.toHaveBeenCalled();
  });
  it('requires an explicit disclaimer for global or individual automatic authorization', async () => {
    const h = harness();
    await expect(h.grant('AUTHORIZED', {}, false)).rejects.toThrow('responsabilidade');
    await expect(h.grant('REVIEW', { update: 'AUTHORIZED' }, false)).rejects.toThrow('responsabilidade');
    await expect(h.grant('REVIEW', {}, false)).resolves.toMatchObject({
      mode: 'REVIEW',
      responsibilityAcknowledgedAt: null,
    });
    expect(h.journal).toHaveLength(1);
  });
  it('rejects stale setting versions and unknown operation exceptions', async () => {
    const h = harness();
    await h.grant();
    await expect(
      h.service.updateSettings(actor(), {
        mode: 'AUTHORIZED',
        operationModes: {},
        responsibilityAcknowledged: true,
        expectedVersion: 0,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(h.grant('REVIEW', { admin: 'AUTHORIZED' })).rejects.toThrow();
  });
  it('keeps DISABLED as an absolute ceiling and clears all exceptions on save', async () => {
    const h = harness();
    await h.grant('REVIEW', { update: 'AUTHORIZED' });
    expect(await h.grant('DISABLED', { update: 'AUTHORIZED' }, false)).toMatchObject({
      mode: 'DISABLED',
      operationModes: {},
    });
    expect(
      effectiveUserMcpMode(
        { mode: 'DISABLED', version: 1, operationModes: { update: 'AUTHORIZED' }, responsibilityAcknowledgedAt: null },
        'update',
      ),
    ).toBe('DISABLED');
  });
  it.each(['REVIEW', 'AUTHORIZED'] as const)('uses per-operation exceptions over %s', async (mode) => {
    const h = harness();
    const override = mode === 'REVIEW' ? 'AUTHORIZED' : 'REVIEW';
    await h.grant(mode, { update: override });
    const result = await h.service.submit(actor(), 'update', { value: 'after' }, randomUUID());
    expect(result.state).toBe(override === 'REVIEW' ? 'PENDING' : 'APPLIED');
    expect(h.writes).toBe(override === 'REVIEW' ? 0 : 1);
  });
  it('requires a write scope even when fully authorized in browser settings', async () => {
    const h = harness();
    await h.grant('AUTHORIZED');
    const user = actor();
    user.oidcScopeSet.delete('mcp:user:write');
    await expect(h.service.submit(user, 'update', { value: 'after' }, randomUUID())).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(h.writes).toBe(0);
  });
  it('queues writes without executing, binds preview and applies once after review', async () => {
    const h = harness();
    await h.grant();
    const pending = await h.service.submit(actor(), 'update', { value: 'after' }, randomUUID());
    expect(h.writes).toBe(0);
    const row = h.rows[0];
    const review = await h.service.review(actor(), row.id, row.fingerprint);
    const input = { decision: 'APPROVE' as const, expectedFingerprint: row.fingerprint, review };
    expect(await h.service.decide(actor(), pending.proposalId, input)).toMatchObject({ state: 'APPLIED' });
    await expect(h.service.decide(actor(), row.id, input)).rejects.toThrow();
    expect(h.writes).toBe(1);
  });
  it('cannot approve without a valid human preview or replay another proposal token', async () => {
    const h = harness();
    await h.grant();
    await h.service.submit(actor(), 'update', { value: 'after' }, randomUUID());
    await h.service.submit(actor(), 'update', { value: 'other' }, randomUUID());
    const [first, second] = h.rows;
    await expect(
      h.service.decide(actor(), first.id, { decision: 'APPROVE', expectedFingerprint: first.fingerprint }),
    ).rejects.toThrow();
    const review = await h.service.review(actor(), first.id, first.fingerprint);
    await expect(
      h.service.decide(actor(), second.id, {
        decision: 'APPROVE',
        expectedFingerprint: second.fingerprint,
        review: { ...review, proposalId: second.id, expectedFingerprint: second.fingerprint },
      }),
    ).rejects.toThrow();
    expect(h.writes).toBe(0);
  });
  it('rejects changed target state at review and at decision', async () => {
    const h = harness();
    await h.grant();
    await h.service.submit(actor(), 'update', { value: 'after' }, randomUUID());
    const row = h.rows[0];
    const review = await h.service.review(actor(), row.id, row.fingerprint);
    h.setCurrent('human change');
    await expect(h.service.review(actor(), row.id, row.fingerprint)).rejects.toThrow('mudaram');
    await expect(
      h.service.decide(actor(), row.id, { decision: 'APPROVE', expectedFingerprint: row.fingerprint, review }),
    ).rejects.toThrow('mudaram');
    expect(h.writes).toBe(0);
  });
  it('invalidates pending commands when consent changes, including individual overrides', async () => {
    const h = harness();
    await h.grant();
    await h.service.submit(actor(), 'update', { value: 'after' }, randomUUID());
    const row = h.rows[0];
    const review = await h.service.review(actor(), row.id, row.fingerprint);
    await h.grant('REVIEW', { update: 'AUTHORIZED' });
    await expect(
      h.service.decide(actor(), row.id, { decision: 'APPROVE', expectedFingerprint: row.fingerprint, review }),
    ).rejects.toThrow();
    expect(h.writes).toBe(0);
    expect(row.state).toBe('REJECTED');
  });
  it('prevents cross-owner access and cross-client MCP status reads', async () => {
    const h = harness();
    await h.grant();
    const result = await h.service.submit(actor(), 'update', { value: 'after' }, randomUUID());
    await expect(h.service.status(actor('other'), result.proposalId)).rejects.toThrow();
    await expect(h.service.status(actor('owner', 'other-client'), result.proposalId)).rejects.toThrow();
    await expect(h.service.review(actor('other'), result.proposalId, h.rows[0].fingerprint)).rejects.toThrow();
  });
  it('reuses idempotency without execution and rejects a changed payload', async () => {
    const h = harness();
    await h.grant('AUTHORIZED');
    const key = randomUUID();
    const original = await h.service.submit(actor(), 'update', { value: 'after' }, key);
    expect(await h.service.submit(actor(), 'update', { value: 'after' }, key)).toMatchObject({
      proposalId: original.proposalId,
      state: 'APPLIED',
    });
    await expect(h.service.submit(actor(), 'update', { value: 'different' }, key)).rejects.toThrow();
    expect(h.writes).toBe(1);
  });
  it('records ambiguous outcomes and never retries them', async () => {
    const h = harness();
    await h.grant('AUTHORIZED');
    h.fail();
    const key = randomUUID();
    const result = await h.service.submit(actor(), 'update', { value: 'after' }, key);
    expect(result.state).toBe('UNCERTAIN');
    expect(await h.service.submit(actor(), 'update', { value: 'after' }, key)).toMatchObject({ state: 'UNCERTAIN' });
    expect(h.bridge.execute).toHaveBeenCalledTimes(1);
  });
  it('does not approve expired requests or a deleted/ambiguous account', async () => {
    const h = harness();
    await h.grant();
    await h.service.submit(actor(), 'update', { value: 'after' }, randomUUID());
    const row = h.rows[0];
    row.expiresAt = new Date(Date.now() - 1000);
    await expect(h.service.review(actor(), row.id, row.fingerprint)).rejects.toThrow();
    h.db.people.findMany.mockResolvedValue([]);
    await expect(h.service.submit(actor(), 'update', { value: 'other' }, randomUUID())).rejects.toThrow();
  });
  it('keeps arguments encrypted and strips scanner credentials from human review output', async () => {
    const h = harness();
    await h.grant();
    await h.service.submit(
      actor(),
      'update',
      { value: 'after', input: { code: 'sensitive-scanner-code' } },
      randomUUID(),
    );
    expect(h.rows[0].payload).not.toContain('sensitive-scanner-code');
    expect(JSON.stringify(await h.service.list(actor(), 0))).not.toContain('sensitive-scanner-code');
  });
  it('withholds saved proposal data after its current resource access is revoked', async () => {
    const h = harness();
    await h.grant();
    await h.service.submit(actor(), 'update', { value: 'private-old-input' }, randomUUID());
    h.bridge.snapshot.mockRejectedValueOnce(new ForbiddenException('Assignment revoked'));
    const page = await h.service.list(actor(), 0);
    expect(page.items[0]).toMatchObject({ canApprove: false, arguments: {}, currentValues: null });
    expect(JSON.stringify(page)).not.toContain('private-old-input');
  });
  it('handles unreadable old ciphertext without breaking the queue or granting execution', async () => {
    const h = harness();
    await h.grant();
    await h.service.submit(actor(), 'update', { value: 'private-old-input' }, randomUUID());
    h.rows[0].payload = 'invalid-ciphertext';
    expect((await h.service.list(actor(), 0)).items[0]).toMatchObject({
      canApprove: false,
      arguments: {},
      currentValues: null,
    });
  });

  it('treats a contended execution lock as conflict without starting a write', async () => {
    const h = harness();
    await h.grant('AUTHORIZED');
    h.lock.runForCommand.mockResolvedValueOnce(undefined);
    await expect(h.service.submit(actor(), 'update', { value: 'after' }, randomUUID())).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(h.writes).toBe(0);
  });
});

it('authenticates encrypted payload ownership and hides credentials recursively', () => {
  const ciphertext = protectUserMcpPayload('owner', { value: 'private' });
  expect(revealUserMcpPayload('owner', ciphertext)).toEqual({ value: 'private' });
  expect(() => revealUserMcpPayload('other-owner', ciphertext)).toThrow();
  expect(redactUserMcpSecrets({ input: [{ collectorCredential: 'secret', personId: 'person' }] })).toEqual({
    input: [{ collectorCredential: '[dado protegido]', personId: 'person' }],
  });
});

it('bounds persisted review comparisons without changing the complete snapshot fingerprint', () => {
  const current = Array.from({ length: 2000 }, (_, index) => ({ id: String(index), description: 'a'.repeat(1000) }));
  const compact = userMcpReviewSnapshot(current);
  const changed = current.map((item, index) => (index === 1999 ? { ...item, description: 'hidden change' } : item));
  expect(userMcpReviewSnapshot(changed)).toEqual(compact);
  expect(userMcpFingerprint(changed)).not.toBe(userMcpFingerprint(current));
  expect(Buffer.byteLength(JSON.stringify(compact))).toBeLessThan(256_000);
  expect(JSON.stringify(compact)).toContain('Comparação resumida');
});

it('rejects a previously reviewed proposal when only an omitted snapshot item changes', async () => {
  const h = harness();
  await h.grant();
  const current = Array.from({ length: 2000 }, (_, index) => ({ id: String(index), description: 'a'.repeat(1000) }));
  h.bridge.snapshot.mockResolvedValue(current as never);
  await h.service.submit(actor(), 'update', { value: 'after' }, randomUUID());
  const row = h.rows[0];
  const review = await h.service.review(actor(), row.id, row.fingerprint);
  const changed = current.map((item, index) => (index === 1999 ? { ...item, description: 'changed' } : item));
  expect(userMcpReviewSnapshot(changed)).toEqual(userMcpReviewSnapshot(current));
  h.bridge.snapshot.mockResolvedValue(changed as never);
  await expect(
    h.service.decide(actor(), row.id, { decision: 'APPROVE', expectedFingerprint: row.fingerprint, review }),
  ).rejects.toThrow('mudaram');
  expect(h.writes).toBe(0);
});

it('resumes an automatic command after a transient pre-execution failure, once', async () => {
  const h = harness();
  await h.grant('AUTHORIZED');
  h.bridge.snapshot.mockResolvedValueOnce({ value: 'before' }).mockRejectedValueOnce(new Error('read unavailable'));
  const key = randomUUID();
  await expect(h.service.submit(actor(), 'update', { value: 'after' }, key)).rejects.toThrow('read unavailable');
  expect(h.rows[0].state).toBe('PENDING');
  expect(h.writes).toBe(0);
  await expect(h.service.submit(actor(), 'update', { value: 'after' }, key)).resolves.toMatchObject({
    state: 'APPLIED',
  });
  await h.service.submit(actor(), 'update', { value: 'after' }, key);
  expect(h.writes).toBe(1);
});

it('audits the removed automatic exceptions and consent version', async () => {
  const h = harness();
  await h.grant('REVIEW', { update: 'AUTHORIZED' });
  await h.grant('DISABLED');
  expect(h.journal[1]).toMatchObject({
    before: { mode: 'REVIEW', operationModes: { update: 'AUTHORIZED' }, version: 1 },
    after: { mode: 'DISABLED', operationModes: {}, version: 2 },
  });
});

it('does not offer approval or a preview for an unavailable uploaded file', async () => {
  const h = harness();
  await h.grant();
  await h.service.submit(actor(), 'update', { file: { uploadId: randomUUID() } }, randomUUID());
  h.bridge.snapshot.mockImplementation(async (_field, _args, _user, verifyFile = true) => {
    if (verifyFile) throw new Error('upload expired');
    return { value: 'before' };
  });
  const row = h.rows[0];
  expect((await h.service.list(actor(), 0)).items[0].canApprove).toBe(false);
  await expect(h.service.review(actor(), row.id, row.fingerprint)).rejects.toThrow('upload expired');
  await expect(h.service.file(actor(), row.id)).rejects.toThrow('upload expired');
});

it('continues recovery when a selected command finishes before lock acquisition', async () => {
  const h = harness();
  await h.grant();
  await h.service.submit(actor(), 'update', { value: 'after' }, randomUUID());
  await h.service.submit(actor(), 'update', { value: 'other' }, randomUUID());
  h.rows.forEach((row) => {
    row.state = 'APPLYING';
  });
  h.lock.runForCommand.mockImplementationOnce(async (_id, work) => {
    h.rows[0].state = 'APPLIED';
    return work();
  });
  await h.service.maintain();
  expect(h.rows.map((row) => row.state)).toEqual(['APPLIED', 'UNCERTAIN']);
  expect(h.db.mcpUserCommand.deleteMany).toHaveBeenCalled();
});
