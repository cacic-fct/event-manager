import { BadRequestException, Injectable, type OnApplicationBootstrap, UnauthorizedException } from '@nestjs/common';
import { GraphQLSchemaHost } from '@nestjs/graphql';
import type { GraphQLSchema } from 'graphql';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import {
  executeMcpGraphqlOperation,
  parseMcpGraphqlArguments,
  prepareMcpGraphqlOperation,
  type PreparedMcpGraphqlOperation,
} from '../shared/graphql-operation';
import { mcpGraphqlRequest } from '../shared/graphql-request';
import { userMcpReadExecution } from '../shared/read-context';
import { USER_MCP_OPERATIONS, type UserMcpOperation } from './catalog';
import { McpUserConfig } from './config';

export interface PreparedUserMcpOperation {
  definition: UserMcpOperation;
  graphql: PreparedMcpGraphqlOperation;
}

@Injectable()
export class UserMcpGraphqlBridge implements OnApplicationBootstrap {
  private loadedSchema?: GraphQLSchema;
  private prepared = new Map<string, PreparedUserMcpOperation>();

  constructor(
    private readonly host: GraphQLSchemaHost,
    private readonly config: McpUserConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.enabled) this.catalog();
  }

  private refresh(): void {
    if (this.host.schema !== this.loadedSchema) {
      this.prepared.clear();
      this.loadedSchema = this.host.schema;
    }
  }

  catalog(): PreparedUserMcpOperation[] {
    return USER_MCP_OPERATIONS.map((definition) => this.operation(definition.field));
  }

  operation(field: string): PreparedUserMcpOperation {
    this.refresh();
    const definition = USER_MCP_OPERATIONS.find((item) => item.field === field);
    if (!definition) throw new BadRequestException('Operação MCP indisponível.');
    let operation = this.prepared.get(field);
    if (!operation) {
      operation = { definition, graphql: prepareMcpGraphqlOperation(this.host.schema, definition) };
      this.prepared.set(field, operation);
    }
    return operation;
  }

  async execute(
    field: string,
    input: unknown,
    source: Pick<Request, 'ip'>,
    user?: AuthenticatedUser,
  ): Promise<unknown> {
    const { definition, graphql } = this.operation(field);
    if (definition.access === 'USER' && !user?.sub) throw new UnauthorizedException('Autenticação OAuth necessária.');
    const values = parseMcpGraphqlArguments(this.host.schema, graphql, input);
    assertPagination(values);
    // Public tools always use the anonymous catalog, even when OAuth is present.
    const request = mcpGraphqlRequest(this.config.resourceUrl, definition.access === 'USER' ? user : undefined, source);
    if (definition.access === 'PUBLIC') request.headers['x-event-audience'] = 'public';
    const response = { setHeader: () => undefined, header: () => undefined, locals: {} };
    return userMcpReadExecution.run({ request, user: request.user, operation: field, phase: 'read' }, () =>
      executeMcpGraphqlOperation(
        this.host.schema,
        graphql,
        values,
        { req: request, request, res: response },
        32 * 1024 * 1024,
      ),
    );
  }
}

function assertPagination(values: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(values)) {
    if (value == null) continue;
    if (['skip', 'offset'].includes(key) && (typeof value !== 'number' || value < 0 || value > 10000)) {
      throw new BadRequestException('Deslocamento deve estar entre zero e dez mil.');
    }
    if (['take', 'limit', 'first', 'last'].includes(key) && (typeof value !== 'number' || value < 1 || value > 100)) {
      throw new BadRequestException('Solicite entre um e cem itens por página.');
    }
    if (typeof value === 'object' && !Array.isArray(value)) assertPagination(value as Record<string, unknown>);
  }
}
