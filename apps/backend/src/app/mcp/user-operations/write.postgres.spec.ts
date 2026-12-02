import { ConflictException, ForbiddenException } from '@nestjs/common';
import { AuditLogEntityType, AuditLogOperation, type Prisma } from '@prisma/client';
import { Client } from 'pg';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { PrismaService } from '../../prisma/prisma.service';
import { setTimeout as delay } from 'node:timers/promises';
import { McpAdminAdvisoryLockService, lockPersonalMcpUsers } from '../mcp-admin-advisory-lock.service';
import { userMcpSnapshotTransaction, userMcpWriteExecution } from '../shared/write-context';
import { UserMcpWriteBridge } from './write-bridge';
import { adminMcpExecution } from '../admin-operations/execution-context';
import { McpUserConfig } from './config';
import { UserMcpWriteService } from './write-service';

const DATABASE = 'fct_personal_mcp_test';
const USER = 'synthetic-personal-mcp-user';
const OTHER_USER = 'synthetic-personal-mcp-user-two';
const CLIENT = 'synthetic-personal-assistant';
const OTHER_CLIENT = 'synthetic-personal-assistant-two';
const user: AuthenticatedUser = {
  sub: USER,
  token: '',
  claims: { azp: CLIENT, is_onboarded: true },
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
const otherUser: AuthenticatedUser = { ...user, sub: OTHER_USER };
const otherClient: AuthenticatedUser = { ...user, claims: { ...user.claims, azp: OTHER_CLIENT } };

function deferred() {
  let resolveGate: () => void = () => undefined;
  const promise = new Promise<void>((complete) => {
    resolveGate = complete;
  });
  return { promise, release: resolveGate };
}

describe('personal MCP commands on disposable PostgreSQL', () => {
  let admin: Client;
  let sql: Client;
  let prisma: PrismaService;
  let audit: AuditLogService;
  let service: UserMcpWriteService;
  let originalUrl: string | undefined;
  let created = false;
  let eventId: string;
  let mode: 'NORMAL' | 'UNAUDITED' | 'AUDIT_FAIL' | 'POST_COMMIT_FAIL';
  let started: ReturnType<typeof deferred> | undefined;
  let gate: ReturnType<typeof deferred> | undefined;
  let executions: number;
  let domainError: unknown;
  const config = { resourceUrl: 'https://example.test/api/mcp/user' } as McpUserConfig;

  const snapshot = () => prisma.event.findUniqueOrThrow({ where: { id: eventId }, select: { description: true } });
  const grant = (mode: 'REVIEW' | 'AUTHORIZED' | 'DISABLED' = 'REVIEW', actor: AuthenticatedUser = user) =>
    service.settings(actor).then((settings) =>
      service.updateSettings(actor, {
        mode,
        operationModes: {},
        expectedVersion: settings.version,
        responsibilityAcknowledged: true,
      }),
    );
  const stage = (key = randomUUID(), actor: AuthenticatedUser = user) =>
    service.submit(actor, 'update', { description: 'Assistant proposal' }, key);
  const preview = async (id: string) => {
    const row = await prisma.mcpUserCommand.findUniqueOrThrow({ where: { id } });
    return service.review(user, id, row.fingerprint);
  };
  const decide = async (id: string) => {
    const review = await preview(id);
    return service.decide(user, id, { decision: 'APPROVE', expectedFingerprint: review.expectedFingerprint, review });
  };

  beforeAll(async () => {
    const cluster = process.env.MCP_POSTGRES_TEST_DATABASE_URL;
    if (process.env.MCP_POSTGRES_ISOLATED_CLUSTER !== '1' || !cluster || process.env.DATABASE_URL !== cluster)
      throw new Error('Use the disposable MCP PostgreSQL runner.');
    const url = new URL(cluster);
    if (
      url.hostname !== '127.0.0.1' ||
      url.pathname !== '/fct_mcp_test' ||
      url.username !== 'fct_mcp_admin' ||
      url.password
    )
      throw new Error('Unexpected test cluster.');
    originalUrl = process.env.DATABASE_URL;
    admin = new Client({ connectionString: cluster });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${DATABASE}`);
    created = true;
    url.pathname = '/' + DATABASE;
    process.env.DATABASE_URL = url.href;
    sql = new Client({ connectionString: url.href });
    await sql.connect();
    await sql.query(`
      CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT);
      CREATE TABLE people (id TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "deletedAt" TIMESTAMP(3), "lgpdDeletionRequestId" TEXT);
      CREATE TABLE events (id TEXT PRIMARY KEY, description TEXT, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
    `);
    for (const name of ['20260621170000_audit_log_entries', '20261129120000_personal_mcp_writes']) {
      await sql.query(
        await readFile(resolve(import.meta.dirname, '../../../../prisma/migrations', name, 'migration.sql'), 'utf8'),
      );
    }
    await sql.query('INSERT INTO users (id, name) VALUES ($1, $2)', [USER, 'Synthetic Personal MCP User']);
    await sql.query('INSERT INTO people (id, "userId") VALUES ($1, $2)', [randomUUID(), USER]);
    await sql.query('INSERT INTO users (id, name) VALUES ($1, $2)', [OTHER_USER, 'Synthetic Personal MCP User Two']);
    await sql.query('INSERT INTO people (id, "userId") VALUES ($1, $2)', [randomUUID(), OTHER_USER]);
    prisma = new PrismaService();
    await prisma.$connect();
    audit = new AuditLogService(
      prisma,
      {} as never,
      {} as never,
      { upsertAuditLogEntry: async () => undefined } as never,
      {} as never,
    );
    const bridge = {
      catalog: () => [{ field: 'update', title: 'Atualizar', rateLimitReason: 'Operação sintética de integração.' }],
      definition: () => ({ title: 'Atualizar' }),
      arguments: (_field: string, input: unknown) => input,
      snapshot,
      execute: async (
        _field: string,
        args: { description: string },
        actor: AuthenticatedUser,
        context: {
          id: string;
          version: number;
          mode: string;
          beforeTransaction: (tx: Prisma.TransactionClient) => Promise<void>;
        },
      ) => {
        executions++;
        expect(adminMcpExecution.getStore()).toBeUndefined();
        started?.release();
        await gate?.promise;
        const result = await userMcpWriteExecution
          .run(
            {
              request: {},
              user: actor,
              operation: 'update',
              phase: 'apply',
              proposalId: context.id,
              delegationId: `personal:${context.version}`,
              clientId: CLIENT,
              reviewMetadata: { surface: 'personal', approvalMode: context.mode },
              beforeTransaction: context.beforeTransaction,
            },
            () =>
              prisma.$transaction(async (tx) => {
                const before = await tx.event.findUniqueOrThrow({
                  where: { id: eventId },
                  select: { description: true },
                });
                const after = await tx.event.update({
                  where: { id: eventId },
                  data: args,
                  select: { description: true },
                });
                if (mode !== 'UNAUDITED') {
                  await audit.record(
                    {
                      entityType: AuditLogEntityType.EVENT,
                      entityId: eventId,
                      operation: AuditLogOperation.UPDATE,
                      actor,
                      before,
                      after,
                      squashWindowMs: 0,
                    },
                    tx,
                  );
                }
                if (mode === 'AUDIT_FAIL') throw new Error('Synthetic audit rollback');
                return after;
              }),
          )
          .catch((error: unknown) => {
            domainError = error;
            throw error;
          });
        if (mode === 'POST_COMMIT_FAIL') throw new Error('Synthetic lost response after commit');
        return result;
      },
    };
    service = new UserMcpWriteService(
      prisma,
      bridge as never,
      config,
      audit,
      new McpAdminAdvisoryLockService(),
      {} as never,
    );
  });

  afterAll(async () => {
    gate?.release();
    // Rolled-back audit synchronization has a bounded delayed retry window.
    await new Promise((complete) => setTimeout(complete, 4500));
    await prisma?.$disconnect();
    await sql?.end();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
    if (created) await admin.query(`DROP DATABASE ${DATABASE} WITH (FORCE)`);
    await admin?.end();
  });

  beforeEach(async () => {
    mode = 'NORMAL';
    domainError = undefined;
    executions = 0;
    gate = undefined;
    started = undefined;
    await prisma.mcpUserSettings.deleteMany({ where: { userId: { in: [USER, OTHER_USER] } } });
    eventId = randomUUID();
    await sql.query('INSERT INTO events (id, description) VALUES ($1, $2)', [eventId, 'Original value']);
  });

  it('persists browser consent and one audited reviewed write with personal attribution', async () => {
    await grant();
    const pending = await stage();
    expect((await snapshot()).description).toBe('Original value');
    const result = await decide(pending.proposalId);
    if (result.state !== 'APPLIED' && domainError) throw domainError;
    expect(result).toMatchObject({ state: 'APPLIED' });
    expect((await snapshot()).description).toBe('Assistant proposal');
    const entry = await prisma.auditLogEntry.findFirstOrThrow({ where: { entityId: eventId } });
    expect(entry.actorId).toBe(USER);
    expect(entry.metadata).toMatchObject({
      source: 'mcp',
      surface: 'personal',
      clientId: CLIENT,
      proposalId: pending.proposalId,
      approvalMode: 'REVIEW',
    });
    expect(executions).toBe(1);
  });

  it.each(['UNAUDITED', 'AUDIT_FAIL'] as const)('rolls back both domain state and audit on %s', async (failure) => {
    await grant('AUTHORIZED');
    mode = failure;
    expect(await stage()).toMatchObject({ state: 'UNCERTAIN' });
    expect((await snapshot()).description).toBe('Original value');
    expect(String(domainError)).toContain(failure === 'UNAUDITED' ? 'auditoria' : 'Synthetic audit rollback');
    expect(await prisma.auditLogEntry.count({ where: { entityId: eventId } })).toBe(0);
  });

  it('preserves committed state after an ambiguous response without replaying its idempotency key', async () => {
    await grant('AUTHORIZED');
    mode = 'POST_COMMIT_FAIL';
    const key = randomUUID();
    const first = await stage(key);
    expect(first.state).toBe('UNCERTAIN');
    expect(await stage(key)).toMatchObject({ proposalId: first.proposalId, state: 'UNCERTAIN' });
    expect((await snapshot()).description).toBe('Assistant proposal');
    expect(executions).toBe(1);
    expect(await prisma.auditLogEntry.count({ where: { entityId: eventId } })).toBe(1);
  });

  it('isolates consent, proposal access, and idempotency by owner and OAuth client', async () => {
    await grant();
    const key = randomUUID();
    const first = await stage(key);

    expect(await service.settings(otherUser)).toMatchObject({ mode: 'DISABLED', version: 0 });
    await expect(service.status(otherUser, first.proposalId)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.review(otherUser, first.proposalId, '0'.repeat(64))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(stage(key, otherUser)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.status(otherClient, first.proposalId)).rejects.toBeInstanceOf(ForbiddenException);

    await grant('REVIEW', otherUser);
    const secondOwner = await stage(key, otherUser);
    const secondClient = await stage(key, otherClient);
    expect(new Set([first.proposalId, secondOwner.proposalId, secondClient.proposalId]).size).toBe(3);
    await expect(stage(key)).resolves.toMatchObject({ proposalId: first.proposalId, state: 'PENDING' });
    await expect(stage(key, otherUser)).resolves.toMatchObject({
      proposalId: secondOwner.proposalId,
      state: 'PENDING',
    });
    await expect(stage(key, otherClient)).resolves.toMatchObject({
      proposalId: secondClient.proposalId,
      state: 'PENDING',
    });

    const persisted = await Promise.all(
      [first.proposalId, secondOwner.proposalId, secondClient.proposalId].map((id) =>
        prisma.mcpUserCommand.findUniqueOrThrow({ where: { id } }),
      ),
    );
    const idempotencyScopes = persisted.map(({ userId, resource, clientId, idempotencyKey }) => [
      userId,
      resource,
      clientId,
      idempotencyKey,
    ]);
    expect(idempotencyScopes).toEqual([
      [USER, config.resourceUrl, CLIENT, key],
      [OTHER_USER, config.resourceUrl, CLIENT, key],
      [USER, config.resourceUrl, OTHER_CLIENT, key],
    ]);
  });

  it('serializes genuinely overlapping approvals and refuses consent changes during a running write', async () => {
    await grant();
    const pending = await stage();
    const review = await preview(pending.proposalId);
    gate = deferred();
    started = deferred();
    const input = { decision: 'APPROVE' as const, expectedFingerprint: review.expectedFingerprint, review };
    const first = service.decide(user, pending.proposalId, input);
    try {
      await Promise.race([
        started.promise,
        first.then(() => {
          throw new Error('Approval completed before execution started.');
        }),
      ]);
      await expect(service.decide(user, pending.proposalId, input)).rejects.toBeInstanceOf(ConflictException);
      await expect(grant('DISABLED')).rejects.toBeInstanceOf(ConflictException);
      await prisma.mcpUserCommand.update({
        where: { id: pending.proposalId },
        data: { decidedAt: new Date(Date.now() - 120_000) },
      });
      await service.maintain();
      expect((await prisma.mcpUserCommand.findUniqueOrThrow({ where: { id: pending.proposalId } })).state).toBe(
        'APPLYING',
      );
    } finally {
      gate.release();
    }
    expect(await first).toMatchObject({ state: 'APPLIED' });
    expect(executions).toBe(1);
  });

  it('rechecks reviewed values inside the owning transaction after an overlapping human change', async () => {
    await grant();
    const pending = await stage();
    const review = await preview(pending.proposalId);
    gate = deferred();
    started = deferred();
    const executing = service.decide(user, pending.proposalId, {
      decision: 'APPROVE',
      expectedFingerprint: review.expectedFingerprint,
      review,
    });
    try {
      await Promise.race([
        started.promise,
        executing.then(() => {
          throw new Error('Approval completed before execution started.');
        }),
      ]);
      await sql.query('UPDATE events SET description = $1 WHERE id = $2', ['Human change', eventId]);
    } finally {
      gate.release();
    }
    expect(await executing).toMatchObject({ state: 'UNCERTAIN' });
    expect((await snapshot()).description).toBe('Human change');
    expect(await prisma.auditLogEntry.count({ where: { entityId: eventId } })).toBe(0);
  });

  it('holds LGPD revocation until an active personal execution releases its lock', async () => {
    await grant();
    const entered = deferred();
    const release = deferred();
    const lock = new McpAdminAdvisoryLockService();
    const running = lock.runForCommand(`personal-user:${USER}`, async () => {
      entered.release();
      await release.promise;
      return true;
    });
    await Promise.race([
      entered.promise,
      running.then(() => {
        throw new Error('Lock not acquired');
      }),
    ]);
    let revoked = false;
    const connected = deferred();
    let deletionPid: number | undefined;
    const deletion = prisma.$transaction(async (tx) => {
      const [session] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      deletionPid = session.pid;
      connected.release();
      await lockPersonalMcpUsers(tx, [USER]);
      await tx.mcpUserSettings.deleteMany({ where: { userId: USER } });
      revoked = true;
    });
    try {
      await Promise.race([
        connected.promise,
        deletion.then(() => {
          throw new Error('Revocation finished before opening its transaction.');
        }),
      ]);
      const deadline = Date.now() + 3000;
      let waiting = false;
      while (Date.now() < deadline && !revoked) {
        const result = await sql.query<{ waiting: boolean }>(
          `SELECT EXISTS (
            SELECT 1 FROM pg_locks waiting
            JOIN pg_locks held ON held.locktype = waiting.locktype
              AND held.database = waiting.database AND held.classid = waiting.classid
              AND held.objid = waiting.objid AND held.objsubid = waiting.objsubid
            WHERE waiting.pid = $1 AND waiting.locktype = 'advisory' AND NOT waiting.granted
              AND held.granted AND held.pid = ANY(pg_blocking_pids(waiting.pid))
              AND held.classid = (hashtextextended($2, 0) >> 32)::oid
              AND held.objid = (hashtextextended($2, 0) & 4294967295)::oid
          ) AS waiting`,
          [deletionPid, `mcp-admin-command:personal-user:${USER}`],
        );
        waiting = result.rows[0].waiting;
        if (waiting) break;
        await delay(10);
      }
      expect(waiting).toBe(true);
      expect(revoked).toBe(false);
      expect((await service.settings(user)).mode).toBe('REVIEW');
    } finally {
      release.release();
      await running;
      await deletion;
    }
    expect(revoked).toBe(true);
    expect((await service.settings(user)).mode).toBe('DISABLED');
  });

  it.each(['acceptCurrentUserCookieBanner', 'registerCurrentUserPushSubscription'])(
    'revalidates %s through a real snapshot transaction before external dispatch',
    async (field) => {
      let checked = false;
      const bridge = new UserMcpWriteBridge(
        {} as never,
        config,
        {} as never,
        {} as never,
        {
          execute: async (_field: string, _args: unknown, _user: unknown, beforeDispatch: () => Promise<void>) => {
            await beforeDispatch();
            expect(checked).toBe(true);
            expect(userMcpWriteExecution.getStore()?.inTransaction).not.toBe(true);
            expect(userMcpSnapshotTransaction.getStore()).toBeUndefined();
            return { success: true };
          },
        } as never,
        prisma,
        { principalForMcpUser: async () => ({ bypass: true }) } as never,
        audit,
      );
      const result = await bridge.execute(field, {}, user, {
        id: randomUUID(),
        version: 1,
        mode: 'REVIEW',
        beforeTransaction: async (tx) => {
          expect(tx).not.toBe(prisma);
          await userMcpSnapshotTransaction.run(tx, async () => {
            expect((await snapshot()).description).toBe('Original value');
          });
          checked = true;
        },
      });
      expect(result).toEqual({ success: true });
    },
  );

  it('uses cascading erasure for encrypted payloads and never restores consent', async () => {
    await grant();
    await stage();
    expect(await prisma.mcpUserCommand.count({ where: { userId: USER } })).toBe(1);
    await prisma.mcpUserSettings.deleteMany({ where: { userId: USER } });
    expect(await prisma.mcpUserCommand.count({ where: { userId: USER } })).toBe(0);
    expect(await service.settings(user)).toMatchObject({ mode: 'DISABLED' });
  });

  it('recovers abandoned APPLYING commands as uncertain without executing them', async () => {
    await grant();
    const pending = await stage();
    await prisma.mcpUserCommand.update({
      where: { id: pending.proposalId },
      data: { state: 'APPLYING', decidedAt: new Date(Date.now() - 120000) },
    });
    await service.maintain();
    expect((await prisma.mcpUserCommand.findUniqueOrThrow({ where: { id: pending.proposalId } })).state).toBe(
      'UNCERTAIN',
    );
    expect(executions).toBe(0);
  });
});
