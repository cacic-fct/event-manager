import { ForbiddenException } from '@nestjs/common';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { CurrentUserContextService } from '../../current-user/context.service';
import { adminMcpExecution } from '../admin-operations/execution-context';
import { adminMcpReadOnlyExtension } from '../admin-operations/read-only-prisma';
import { runMcpReadContext, trustedMcpPrincipal, userMcpReadExecution } from './read-context';
const { jest } = import.meta;

describe('shared MCP user read boundary', () => {
  const user = { sub: 'reader', claims: { is_onboarded: true } } as AuthenticatedUser;

  it('propagates read-only transaction flags without creating administrative authority', async () => {
    const request = {};
    await userMcpReadExecution.run({ request, user, operation: 'me', phase: 'read' }, async () => {
      expect(trustedMcpPrincipal(request)).toBe(user);
      expect(trustedMcpPrincipal({})).toBeUndefined();
      await runMcpReadContext({ inTransaction: true, readOnlyDatabase: true }, async () => {
        expect(userMcpReadExecution.getStore()?.readOnlyDatabase).toBe(true);
        expect(adminMcpExecution.getStore()).toBeUndefined();
      });
      expect(userMcpReadExecution.getStore()?.inTransaction).toBeUndefined();
    });
    expect(trustedMcpPrincipal(request)).toBeUndefined();
  });

  it('rejects a model write before invoking Prisma and leaves ordinary requests unaffected', async () => {
    type Hook = (input: { operation: string; args: unknown; query: () => Promise<unknown> }) => Promise<unknown>;
    const extension = adminMcpReadOnlyExtension({
      $extends: (configuration: unknown) => configuration,
    } as never) as unknown as { query: { $allOperations: Hook } };
    const query = jest.fn(async () => 'written');
    await expect(
      userMcpReadExecution.run({ request: {}, user, operation: 'me', phase: 'read' }, () =>
        extension.query.$allOperations({ operation: 'upsert', args: {}, query }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(query).not.toHaveBeenCalled();
    await expect(extension.query.$allOperations({ operation: 'upsert', args: {}, query })).resolves.toBe('written');
  });

  it('resolves an existing person without identity sync, writes or ticket reconciliation', async () => {
    const prisma = {
      user: { findUnique: jest.fn(async () => ({ id: 'reader' })), create: jest.fn() },
      people: { findMany: jest.fn(async () => [{ id: 'own-person' }]), create: jest.fn() },
      $transaction: jest.fn(),
    };
    const sync = { syncAuthenticatedUser: jest.fn(), getInferredProfile: jest.fn() };
    const merge = { resolveFinalUserId: jest.fn(async (id: string) => id) };
    const context = new CurrentUserContextService(prisma as never, {} as never, merge as never, sync as never);
    await expect(
      userMcpReadExecution.run({ request: {}, user, operation: 'me', phase: 'read' }, () =>
        context.resolveCurrentUserContext(user),
      ),
    ).resolves.toEqual({ user: { id: 'reader' }, person: { id: 'own-person' } });
    expect(sync.syncAuthenticatedUser).not.toHaveBeenCalled();
    expect(sync.getInferredProfile).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.people.create).not.toHaveBeenCalled();
  });
});
