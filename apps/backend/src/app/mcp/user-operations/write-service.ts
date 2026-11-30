import { UserMcpRestWrites } from './write-rest';
import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { AuditLogEntityType, AuditLogOperation, type McpUserCommand, Prisma } from '@prisma/client';
import type {
  UserMcpCommandDecision,
  UserMcpCommandPreview,
  UserMcpCommandState,
  UserMcpProposalPage,
  UserMcpSettings,
  UserMcpSettingsUpdate,
} from '@cacic-fct/event-manager-mcp-contracts';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { PrismaService } from '../../prisma/prisma.service';
import { runSerializablePrismaTransaction } from '../../common/serializable-prisma-transaction';
import { McpAdminAdvisoryLockService } from '../mcp-admin-advisory-lock.service';
import { assertMcpAccountEligible, mcpUserId } from '../shared/principal';
import { assertMcpReviewToken, canonicalMcpValue, signMcpReview } from '../shared/review-token';
import { userMcpSnapshotTransaction } from '../shared/write-context';
import { McpUserConfig, MCP_USER_WRITE_SCOPE } from './config';
import { UserMcpWriteBridge } from './write-bridge';
import {
  protectUserMcpPayload,
  redactUserMcpSecrets,
  revealUserMcpPayload,
  userMcpReviewSnapshot,
} from './write-payload';

interface Payload {
  arguments: Record<string, unknown>;
  snapshotFingerprint: string;
}
const PENDING_TTL_MS = 8 * 60_000;
export function userMcpFingerprint(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalMcpValue(value)))
    .digest('hex');
}

export function effectiveUserMcpMode(settings: UserMcpSettings, operation: string) {
  return settings.mode === 'DISABLED' ? 'DISABLED' : (settings.operationModes[operation] ?? settings.mode);
}

@Injectable()
export class UserMcpWriteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bridge: UserMcpWriteBridge,
    private readonly config: McpUserConfig,
    private readonly audit: AuditLogService,
    private readonly lock: McpAdminAdvisoryLockService,
    private readonly files: UserMcpRestWrites,
  ) {}

  operations() {
    return {
      items: this.bridge
        .catalog()
        .map((item) => ({ operation: item.field, title: item.title, description: item.rateLimitReason })),
    };
  }

  async settings(
    user: AuthenticatedUser,
    db: Pick<Prisma.TransactionClient, 'mcpUserSettings'> = this.prisma,
  ): Promise<UserMcpSettings> {
    const row = await db.mcpUserSettings.findUnique({ where: { userId: mcpUserId(user) } });
    return row
      ? {
          mode: row.mode as UserMcpSettings['mode'],
          version: row.version,
          operationModes: row.operationModes as UserMcpSettings['operationModes'],
          responsibilityAcknowledgedAt: row.responsibilityAcknowledgedAt?.toISOString() ?? null,
        }
      : { mode: 'DISABLED', operationModes: {}, version: 0, responsibilityAcknowledgedAt: null };
  }

  async updateSettings(user: AuthenticatedUser, input: UserMcpSettingsUpdate): Promise<UserMcpSettings> {
    for (const operation of Object.keys(input.operationModes)) this.bridge.definition(operation);
    const automatic =
      input.mode !== 'DISABLED' &&
      (input.mode === 'AUTHORIZED' || Object.values(input.operationModes).includes('AUTHORIZED'));
    if (automatic && !input.responsibilityAcknowledged)
      throw new BadRequestException('Confirme sua responsabilidade pelas operações automáticas.');
    return this.exclusive(user, () =>
      runSerializablePrismaTransaction(this.prisma, async (tx) => {
        await assertMcpAccountEligible(user, tx);
        const previous = await this.settings(user, tx);
        if (previous.version !== input.expectedVersion)
          throw new ConflictException('As preferências mudaram. Atualize a página.');
        const data = {
          mode: input.mode,
          operationModes: input.mode === 'DISABLED' ? {} : input.operationModes,
          responsibilityAcknowledgedAt: automatic ? new Date() : null,
          version: previous.version + 1,
        };
        await tx.mcpUserSettings.upsert({
          where: { userId: mcpUserId(user) },
          create: { userId: mcpUserId(user), ...data },
          update: data,
        });
        // An old proposal can never inherit a newer, wider consent or an old exception.
        await tx.mcpUserCommand.updateMany({
          where: { userId: mcpUserId(user), state: 'PENDING' },
          data: { state: 'REJECTED', decidedAt: new Date() },
        });
        await this.record(
          tx,
          user,
          mcpUserId(user),
          'Preferências do MCP pessoal atualizadas.',
          { mode: input.mode, operationModes: data.operationModes, responsibilityAcknowledged: automatic },
          { mode: previous.mode, operationModes: previous.operationModes, version: previous.version },
          { mode: data.mode, operationModes: data.operationModes, version: data.version },
        );
        return this.settings(user, tx);
      }),
    );
  }

  async submit(user: AuthenticatedUser, operation: string, input: unknown, idempotencyKey: string) {
    if (!user.oidcScopeSet.has(MCP_USER_WRITE_SCOPE))
      throw new ForbiddenException('Reconecte o assistente com o escopo pessoal de escrita.');
    const args = this.bridge.arguments(operation, input);
    return this.exclusive(user, async () => {
      await assertMcpAccountEligible(user, this.prisma);
      const settings = await this.settings(user);
      const mode = effectiveUserMcpMode(settings, operation);
      if (mode === 'DISABLED') throw new ForbiddenException('Escrita por assistentes está desativada.');
      const clientId = this.client(user);
      const existing = await this.prisma.mcpUserCommand.findUnique({
        where: {
          userId_resource_clientId_idempotencyKey: {
            userId: mcpUserId(user),
            resource: this.config.resourceUrl,
            clientId,
            idempotencyKey,
          },
        },
      });
      if (existing) {
        const payload = this.payload(existing);
        if (existing.operation !== operation || !isDeepStrictEqual(payload.arguments, args))
          throw new ConflictException('Identificador já usado para outro pedido.');
        if (existing.state === 'PENDING' && mode === 'AUTHORIZED') {
          return this.apply(user, existing, 'AUTHORIZED');
        }
        return { proposalId: existing.id, state: existing.state };
      }
      if (
        (await this.prisma.mcpUserCommand.count({
          where: { userId: mcpUserId(user), state: 'PENDING', expiresAt: { gt: new Date() } },
        })) >= 50
      ) {
        throw new BadRequestException('Revise os pedidos pendentes antes de criar outros.');
      }
      const currentValues = await this.bridge.snapshot(operation, args, user);
      const payload: Payload = { arguments: args, snapshotFingerprint: userMcpFingerprint(currentValues) };
      const command = await runSerializablePrismaTransaction(this.prisma, async (tx) => {
        const active = await this.settings(user, tx);
        if (active.version !== settings.version || effectiveUserMcpMode(active, operation) !== mode)
          throw new ConflictException('A autorização mudou.');
        const row = await tx.mcpUserCommand.create({
          data: {
            userId: mcpUserId(user),
            resource: this.config.resourceUrl,
            clientId,
            consentVersion: settings.version,
            operation,
            payload: protectUserMcpPayload(this.owner(mcpUserId(user)), payload),
            fingerprint: userMcpFingerprint({ arguments: args, snapshotFingerprint: payload.snapshotFingerprint }),
            idempotencyKey,
            expiresAt: new Date(Date.now() + PENDING_TTL_MS),
          },
        });
        await this.record(tx, user, row.id, 'Operação pessoal MCP proposta.', {
          operation,
          clientId,
          approvalMode: mode,
        });
        return row;
      });
      if (mode === 'REVIEW')
        return {
          proposalId: command.id,
          state: 'PENDING',
          reviewUrl: new URL('/app/preferences/mcp', this.config.appOrigin || this.config.resourceUrl).href,
        };
      return this.apply(user, command, 'AUTHORIZED');
    });
  }

  async file(user: AuthenticatedUser, id: string) {
    const row = await this.owned(user, id);
    await this.assertPending(user, row, row.fingerprint);
    await this.assertCurrent(user, row);
    const payload = this.payload(row);
    return this.files.file({ ...user, claims: { ...user.claims, azp: row.clientId } }, payload.arguments['file']);
  }

  async status(user: AuthenticatedUser, id: string) {
    const row = await this.owned(user, id);
    if (row.clientId !== this.client(user)) throw new ForbiddenException();
    return { proposalId: row.id, operation: row.operation, state: row.state, expiresAt: row.expiresAt.toISOString() };
  }

  async list(user: AuthenticatedUser, page: number): Promise<UserMcpProposalPage> {
    const settings = await this.settings(user);
    const rows = await this.prisma.mcpUserCommand.findMany({
      where: { userId: mcpUserId(user), resource: this.config.resourceUrl },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: page * 20,
      take: 21,
    });
    const items: UserMcpProposalPage['items'] = [];
    for (const row of rows.slice(0, 20)) {
      let args: Record<string, unknown> = {};
      let currentValues: unknown = null;
      let unavailableReason =
        row.state !== 'PENDING'
          ? 'Este pedido já foi decidido.'
          : row.expiresAt.getTime() <= Date.now()
            ? 'Este pedido expirou.'
            : settings.version !== row.consentVersion || effectiveUserMcpMode(settings, row.operation) === 'DISABLED'
              ? 'A autorização mudou.'
              : undefined;
      try {
        const payload = this.payload(row);
        // Revalidate access before revealing saved third-party data. A former
        // collector or representative cannot use old proposals as a data cache.
        const current = await this.bridge.snapshot(
          row.operation,
          payload.arguments,
          { ...user, claims: { ...user.claims, azp: row.clientId } },
          row.state === 'PENDING',
        );
        currentValues = redactUserMcpSecrets(userMcpReviewSnapshot(current));
        if (
          userMcpFingerprint({ arguments: payload.arguments, snapshotFingerprint: userMcpFingerprint(current) }) ===
          row.fingerprint
        ) {
          args = redactUserMcpSecrets(payload.arguments) as Record<string, unknown>;
        } else {
          unavailableReason = 'Os dados mudaram. Peça uma nova proposta ao assistente.';
        }
      } catch {
        unavailableReason = 'Os dados deste pedido não estão mais disponíveis para revisão.';
      }
      items.push({
        id: row.id,
        operation: row.operation,
        title: this.bridge.definition(row.operation).title,
        clientId: row.clientId,
        state: row.state as UserMcpCommandState,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        fingerprint: row.fingerprint,
        arguments: args,
        currentValues,
        canApprove: !unavailableReason,
        ...(unavailableReason ? { unavailableReason } : {}),
      });
    }
    return { hasMore: rows.length > 20, items };
  }

  async review(user: AuthenticatedUser, id: string, expectedFingerprint: string): Promise<UserMcpCommandPreview> {
    const row = await this.owned(user, id);
    await this.assertPending(user, row, expectedFingerprint);
    await this.assertCurrent(user, row);
    const preview = { proposalId: id, operation: row.operation, expectedFingerprint: row.fingerprint };
    return {
      ...preview,
      token: signMcpReview('personal-command', [user.sub, row.resource, row.consentVersion, preview], row.expiresAt),
    };
  }

  async decide(user: AuthenticatedUser, id: string, input: UserMcpCommandDecision) {
    return this.exclusive(user, async () => {
      const row = await this.owned(user, id);
      if (row.state !== 'PENDING' || row.fingerprint !== input.expectedFingerprint)
        throw new ConflictException('Pedido já decidido ou revisão alterada.');
      if (input.decision === 'REJECT') {
        await runSerializablePrismaTransaction(this.prisma, async (tx) => {
          const result = await tx.mcpUserCommand.updateMany({
            where: { id, state: 'PENDING' },
            data: { state: 'REJECTED', decidedAt: new Date() },
          });
          if (result.count !== 1) throw new ConflictException('Pedido já decidido.');
          await this.record(tx, user, id, 'Operação pessoal MCP recusada.', { operation: row.operation });
        });
        return { success: true, state: 'REJECTED' };
      }
      const review = input.review;
      if (
        !review ||
        review.proposalId !== id ||
        review.operation !== row.operation ||
        review.expectedFingerprint !== row.fingerprint
      )
        throw new ConflictException('Confira a prévia final.');
      const { token, ...preview } = review;
      assertMcpReviewToken('personal-command', [user.sub, row.resource, row.consentVersion, preview], token);
      await this.assertPending(user, row, input.expectedFingerprint);
      await this.assertCurrent(user, row);
      const result = await this.apply(user, row, 'REVIEW');
      return { success: true, state: result.state };
    });
  }

  private async apply(user: AuthenticatedUser, row: McpUserCommand, mode: 'REVIEW' | 'AUTHORIZED') {
    const payload = this.payload(row);
    await this.assertPending(user, row, row.fingerprint);
    await this.assertCurrent(user, row);
    await runSerializablePrismaTransaction(this.prisma, async (tx) => {
      const claimed = await tx.mcpUserCommand.updateMany({
        where: { id: row.id, state: 'PENDING', expiresAt: { gt: new Date() } },
        data: { state: 'APPLYING', decidedAt: new Date() },
      });
      if (claimed.count !== 1) throw new ConflictException('Pedido já decidido ou expirado.');
      await this.record(tx, user, row.id, 'Execução pessoal MCP autorizada.', {
        operation: row.operation,
        clientId: row.clientId,
        approvalMode: mode,
      });
    });
    let state: 'APPLIED' | 'UNCERTAIN' = 'APPLIED';
    let result: unknown;
    try {
      result = await this.bridge.execute(
        row.operation,
        payload.arguments,
        { ...user, claims: { ...user.claims, azp: row.clientId } },
        {
          id: row.id,
          version: row.consentVersion,
          mode,
          beforeTransaction: async (tx) => {
            await assertMcpAccountEligible(user, tx);
            const settings = await this.settings(user, tx);
            if (settings.version !== row.consentVersion || effectiveUserMcpMode(settings, row.operation) === 'DISABLED')
              throw new ForbiddenException('Autorização revogada.');
            // Each domain transaction rechecks the reviewed snapshot; its normal
            // optimistic revisions and serializable conflict detection still apply.
            await userMcpSnapshotTransaction.run(tx, () => this.assertCurrent(user, row));
          },
        },
      );
    } catch {
      // A domain transaction or post-commit effect may have completed. Never replay.
      state = 'UNCERTAIN';
    }
    try {
      await this.finish(user, row, state);
    } catch {
      state = 'UNCERTAIN';
    }
    return { proposalId: row.id, state, ...(state === 'APPLIED' ? { result } : {}) };
  }

  private async finish(
    user: AuthenticatedUser | undefined,
    row: Pick<McpUserCommand, 'id' | 'operation'>,
    state: 'APPLIED' | 'UNCERTAIN',
  ) {
    await runSerializablePrismaTransaction(this.prisma, async (tx) => {
      const changed = await tx.mcpUserCommand.updateMany({ where: { id: row.id, state: 'APPLYING' }, data: { state } });
      if (changed.count !== 1) throw new ConflictException('Estado da execução mudou.');
      await this.record(
        tx,
        user,
        row.id,
        state === 'APPLIED'
          ? 'Operação pessoal MCP concluída.'
          : 'Resultado pessoal MCP incerto. Confira o histórico antes de uma nova ação.',
        { operation: row.operation, state },
      );
    });
  }

  async maintain(): Promise<void> {
    const interrupted = await this.prisma.mcpUserCommand.findMany({
      where: { state: 'APPLYING', decidedAt: { lt: new Date(Date.now() - 60_000) } },
      take: 50,
    });
    for (const row of interrupted) {
      await this.lock.runForCommand(`personal-user:${row.userId}`, async () => {
        const current = await this.prisma.mcpUserCommand.findFirst({ where: { id: row.id, state: 'APPLYING' } });
        if (current) await this.finish(undefined, current, 'UNCERTAIN');
      });
    }
    const expired = await this.prisma.mcpUserCommand.findMany({
      where: { expiresAt: { lt: new Date(Date.now() - 90 * 86400_000) }, state: { not: 'APPLYING' } },
      select: { id: true },
      take: 100,
    });
    await this.prisma.mcpUserCommand.deleteMany({ where: { id: { in: expired.map((row) => row.id) } } });
  }

  private async assertPending(user: AuthenticatedUser, row: McpUserCommand, fingerprint: string) {
    await assertMcpAccountEligible(user, this.prisma);
    const settings = await this.settings(user);
    if (row.state !== 'PENDING' || row.expiresAt.getTime() <= Date.now() || row.fingerprint !== fingerprint)
      throw new ConflictException('Pedido decidido, alterado ou expirado.');
    if (settings.version !== row.consentVersion || effectiveUserMcpMode(settings, row.operation) === 'DISABLED')
      throw new ForbiddenException('Autorização revogada.');
  }
  private async assertCurrent(user: AuthenticatedUser, row: McpUserCommand) {
    const payload = this.payload(row);
    if (
      userMcpFingerprint({
        arguments: payload.arguments,
        snapshotFingerprint: userMcpFingerprint(
          await this.bridge.snapshot(row.operation, payload.arguments, {
            ...user,
            claims: { ...user.claims, azp: row.clientId },
          }),
        ),
      }) !== row.fingerprint
    )
      throw new ConflictException('Os dados mudaram. Peça uma nova proposta ao assistente.');
  }
  private owner(userId: string) {
    return JSON.stringify([userId, this.config.resourceUrl]);
  }
  private payload(row: McpUserCommand) {
    return revealUserMcpPayload<Payload>(this.owner(row.userId), row.payload);
  }
  private client(user: AuthenticatedUser) {
    const clientId = user.claims['azp'];
    if (typeof clientId !== 'string' || !clientId.length || clientId.length > 200)
      throw new ForbiddenException('Cliente MCP inválido.');
    return clientId;
  }
  private async owned(user: AuthenticatedUser, id: string) {
    const row = await this.prisma.mcpUserCommand.findFirst({
      where: { id, userId: mcpUserId(user), resource: this.config.resourceUrl },
    });
    if (!row) throw new ForbiddenException('Pedido indisponível.');
    return row;
  }
  private async exclusive<T>(user: AuthenticatedUser, work: () => Promise<T>): Promise<T> {
    const result = await this.lock.runForCommand(`personal-user:${mcpUserId(user)}`, work);
    if (result === undefined) throw new ConflictException('Há outra alteração em andamento. Aguarde e atualize.');
    return result;
  }
  private record(
    tx: Prisma.TransactionClient,
    user: AuthenticatedUser | undefined,
    id: string,
    summary: string,
    metadata: Record<string, unknown>,
    before: Record<string, unknown> = {},
    after: Record<string, unknown> = {},
  ) {
    return this.audit.record(
      {
        entityType: AuditLogEntityType.SYSTEM,
        entityId: id,
        entityLabel: 'MCP pessoal',
        operation: AuditLogOperation.UPDATE,
        actor: user,
        before,
        after,
        force: true,
        squashWindowMs: 0,
        summary,
        metadata: { ...metadata, source: 'mcp', surface: 'personal', queueOnly: true, proposalId: id },
      },
      tx,
    );
  }
}
