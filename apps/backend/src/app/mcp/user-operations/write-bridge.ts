import { BadRequestException, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { GraphQLSchemaHost } from '@nestjs/graphql';
import { AuditLogEntityType, AuditLogOperation, type Prisma } from '@prisma/client';
import { AuditLogService } from '../../audit-log/audit-log.service';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../../prisma/prisma.service';
import { EventAudienceService } from '../../audiences/event-audience.service';
import { audienceContext } from '../../audiences/audience-context';
import {
  executeMcpGraphqlOperation,
  parseMcpGraphqlArguments,
  prepareMcpGraphqlOperation,
  type PreparedMcpGraphqlOperation,
} from '../shared/graphql-operation';
import { mcpUserId } from '../shared/principal';
import { mcpGraphqlRequest } from '../shared/graphql-request';
import { userMcpReadExecution } from '../shared/read-context';
import { userMcpWriteExecution, userMcpDomainTransaction } from '../shared/write-context';
import { parseMcpOperationInput } from '../shared/schemas';
import { UserMcpGraphqlBridge } from './graphql-bridge';
import { UserMcpRestOperations } from './rest-operations';
import { UserMcpRestWrites } from './write-rest';
import { McpUserConfig } from './config';
import { USER_MCP_WRITE_OPERATIONS } from './write-catalog';
import { USER_MCP_REST_WRITES } from './write-rest-catalog';

export function userMcpArgumentPath(value: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (item, part) => (item !== null && typeof item === 'object' ? Reflect.get(item, part) : undefined),
      value,
    );
}

@Injectable()
export class UserMcpWriteBridge implements OnApplicationBootstrap {
  private loadedSchema?: GraphQLSchemaHost['schema'];
  private readonly prepared = new Map<string, PreparedMcpGraphqlOperation>();

  constructor(
    private readonly host: GraphQLSchemaHost,
    private readonly config: McpUserConfig,
    private readonly reads: UserMcpGraphqlBridge,
    private readonly restReads: UserMcpRestOperations,
    private readonly restWrites: UserMcpRestWrites,
    private readonly prisma: PrismaService,
    private readonly audiences: EventAudienceService,
    private readonly audit: AuditLogService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.enabled) this.catalog();
  }

  private graphql(definition: (typeof USER_MCP_WRITE_OPERATIONS)[number]): PreparedMcpGraphqlOperation {
    if (this.host.schema !== this.loadedSchema) {
      this.prepared.clear();
      this.loadedSchema = this.host.schema;
    }
    let operation = this.prepared.get(definition.field);
    if (!operation) {
      operation = prepareMcpGraphqlOperation(this.host.schema, definition);
      this.prepared.set(definition.field, operation);
    }
    return operation;
  }

  catalog() {
    return [
      ...USER_MCP_WRITE_OPERATIONS.map((definition) => ({ ...definition, schema: this.graphql(definition).schema })),
      ...USER_MCP_REST_WRITES,
    ];
  }

  definition(field: string) {
    const definition = [...USER_MCP_WRITE_OPERATIONS, ...USER_MCP_REST_WRITES].find((item) => item.field === field);
    if (!definition) throw new BadRequestException('Operação pessoal de escrita indisponível.');
    return definition;
  }

  arguments(field: string, input: unknown): Record<string, unknown> {
    const definition = this.definition(field);
    if ('kind' in definition) {
      return parseMcpGraphqlArguments(this.host.schema, this.graphql(definition), input);
    }
    return parseMcpOperationInput(input, definition.schema, 64000);
  }

  async snapshot(
    field: string,
    args: Record<string, unknown>,
    user: AuthenticatedUser,
    verifyFile = true,
  ): Promise<unknown> {
    const definition = this.definition(field);
    if (verifyFile && 'file' in args) await this.restWrites.file(user, args['file']);
    if (field === 'forfeitSportsMatch') {
      const value: unknown = userMcpArgumentPath(args, 'input.actions.0.payloadJson');
      let payload: unknown;
      try {
        payload = JSON.parse(String(value)) as unknown;
      } catch {
        throw new BadRequestException('Desistência inválida.');
      }
      const registrationId = userMcpArgumentPath(payload, 'loserRegistrationId');
      if (typeof registrationId !== 'string') throw new BadRequestException('Informe a equipe que está desistindo.');
      return this.reads.execute(
        'currentUserSportsLineup',
        {
          matchId: userMcpArgumentPath(args, 'input.actions.0.matchId'),
          registrationId,
        },
        {} as Request,
        user,
      );
    }
    if (field === 'updateCurrentUserSportsAthleteProfile') {
      const request = mcpGraphqlRequest(this.config.resourceUrl, user);
      return userMcpReadExecution.run({ request, user, operation: field, phase: 'read' }, async () => {
        const current = await this.prisma.sportsRegistrationMember.findFirst({
          where: {
            id: String(userMcpArgumentPath(args, 'input.registrationMemberId')),
            deletedAt: null,
            teamMember: { person: { userId: user.sub, deletedAt: null } },
          },
          select: { id: true, updatedAt: true, gameNickname: true, gameAccountName: true, gameAccountUrl: true },
        });
        if (!current) throw new BadRequestException('Perfil esportivo indisponível para esta conta.');
        return current;
      });
    }
    let input: Record<string, unknown> = args;
    if (field === 'uploadCurrentUserTicketPurchaseReceipt') {
      const event = await this.prisma.event.findFirst({
        where: { id: String(args['eventId']), deletedAt: null },
        select: { majorEventId: true },
      });
      if (!event?.majorEventId) throw new BadRequestException('Evento de compra indisponível.');
      input = { ...args, event };
    }
    const values = Object.fromEntries(
      Object.entries(definition.current.arguments)
        .map(([name, path]) => [name, userMcpArgumentPath(input, path)])
        .filter(([, value]) => value !== undefined),
    );
    if (definition.current.field === 'currentUserPrivacySettings') {
      const current = await this.restReads.execute(
        definition.current.field,
        values,
        {} as Request,
        this.restWrites.owner(user),
        user,
      );
      const settings = userMcpArgumentPath(current, 'settings');
      if (!settings || typeof settings !== 'object')
        throw new BadRequestException('Preferências de privacidade indisponíveis.');
      // Accounts without persisted preferences receive a fresh fallback timestamp
      // on every read. Compare their actual preferences, not that delivery timestamp.
      return { settings };
    }
    if (field === 'registerCurrentUserPushSubscription') {
      return this.restWrites.pushSnapshot(user, String(args['endpoint']));
    }
    const current = await this.reads.execute(definition.current.field, values, {} as Request, user);
    return definition.current.field === 'currentUserSportsMatchOperations'
      ? withoutAttendanceSyncKeys(current)
      : current;
  }

  async execute(
    field: string,
    args: Record<string, unknown>,
    user: AuthenticatedUser,
    context: {
      id: string;
      version: number;
      mode: 'REVIEW' | 'AUTHORIZED';
      beforeTransaction: (tx: Prisma.TransactionClient) => Promise<void>;
    },
  ): Promise<unknown> {
    const definition = this.definition(field);
    const request = mcpGraphqlRequest(this.config.resourceUrl, user);
    const principal = await this.audiences.principalForMcpUser(user);
    return audienceContext.run(principal, () =>
      userMcpWriteExecution.run(
        {
          request,
          user: request.user,
          operation: field,
          phase: 'apply',
          proposalId: context.id,
          delegationId: `personal:${context.version}`,
          clientId: String(user.claims['azp']),
          approvedByName: user.preferredUsername ?? user.sub,
          reviewMetadata: { surface: 'personal', approvalMode: context.mode },
          beforeTransaction: context.beforeTransaction,
        },
        () => {
          if (!('kind' in definition)) {
            return this.restWrites.execute(field, args, user, async () => {
              // Prisma runs beforeTransaction with the real transaction client.
              // Await its commit before dispatching the external request.
              await this.prisma.$transaction(async () => undefined);
            });
          }
          const graphql = this.graphql(definition);
          const response = { setHeader: () => undefined, header: () => undefined, locals: {} };
          const execute = () =>
            executeMcpGraphqlOperation(this.host.schema, graphql, args, { req: request, request, res: response });
          if (!['setCurrentUserCalendarFeedEnabled', 'rotateCurrentUserCalendarFeedKey'].includes(field))
            return execute();
          // Calendar feed methods predate the domain audit workflow and use direct
          // writes/array transactions. Keep their key derivation and validation,
          // while making this new MCP entry point one audited domain transaction.
          return this.prisma.$transaction((tx) =>
            userMcpDomainTransaction.run(tx, async () => {
              const before = await this.prisma.userCalendarFeedSettings.findUnique({
                where: { userId: mcpUserId(user) },
                select: { enabled: true, rotatedAt: true },
              });
              const result = await execute();
              const after = await this.prisma.userCalendarFeedSettings.findUnique({
                where: { userId: mcpUserId(user) },
                select: { enabled: true, rotatedAt: true },
              });
              await this.audit.record(
                {
                  entityType: AuditLogEntityType.SYSTEM,
                  entityId: mcpUserId(user),
                  entityLabel: 'Calendário pessoal',
                  operation: AuditLogOperation.UPDATE,
                  actor: user,
                  before: before ?? {},
                  after: after ?? {},
                  force: true,
                  summary: 'Preferências do calendário pessoal alteradas pelo MCP.',
                },
                tx,
              );
              return result;
            }),
          );
        },
      ),
    );
  }
}

function withoutAttendanceSyncKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutAttendanceSyncKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([name]) => name !== 'attendanceSyncKey')
      .map(([name, item]) => [name, withoutAttendanceSyncKeys(item)]),
  );
}
