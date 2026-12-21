import { ScheduleRecoveryResolver } from '../../current-user/recovery/resolver';
import { BadRequestException } from '@nestjs/common';
import { coerceInputValue, isNonNullType, type GraphQLField, type GraphQLSchema } from 'graphql';
import { USER_MCP_REST_WRITES } from './write-rest-catalog';
import { SportsParticipantMutationsResolver } from '../../sports/sports-participant-mutations.resolver';
import { USER_MCP_WRITE_OPERATIONS } from './write-catalog';
import { UserMcpWriteBridge } from './write-bridge';
import { McpServer } from '@modelcontextprotocol/server';
import { GraphQLSchemaHost } from '@nestjs/graphql';
import { McpUserToolServer } from './transport.controller';
import { UserMcpGraphqlBridge } from './graphql-bridge';
import { McpUserConfig } from './config';
import { GraphQLSchemaBuilderModule, GraphQLSchemaFactory } from '@nestjs/graphql';
import { Test, type TestingModule } from '@nestjs/testing';
import type { AuthenticatedRequest } from '../../auth/authenticated-request';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { ANONYMOUS_AUDIENCE } from '../../audiences/audience-context';
import { adminMcpExecution } from '../admin-operations/execution-context';
import { prepareMcpGraphqlOperation } from '../shared/graphql-operation';
import { trustedMcpPrincipal, userMcpReadExecution } from '../shared/read-context';
import { userMcpWriteExecution } from '../shared/write-context';
import { graphqlTestInput } from '../testing/graphql-input';
import { USER_MCP_OPERATIONS } from './catalog';
import { USER_MCP_REST_OPERATIONS } from './rest-catalog';
import { AuthResolver } from '../../auth/auth.resolver';
import { CalendarResolver } from '../../calendar/calendar.resolver';
import { CertificatesResolver } from '../../certificate/certificates.resolver';
import { PublicCertificateVerificationResolver } from '../../certificate/public-certificate-verification.resolver';
import { CurrentUserCertificateParticipationResolver } from '../../current-user/certificates/certificate-participation.resolver';
import { CurrentUserCertificateSelectionResolver } from '../../current-user/certificates/certificate-selection.resolver';
import { CurrentUserCertificatesResolver } from '../../current-user/certificates/resolver';
import { CurrentUserDefaultRedirectResolver } from '../../current-user/default-redirect/resolver';
import { CurrentUserAttendanceCollectionResolver } from '../../current-user/events/attendance-collection.resolver';
import { CurrentUserEventAttendanceResolver } from '../../current-user/events/attendance.resolver';
import { CurrentUserEventSubscriptionsResolver } from '../../current-user/events/subscriptions.resolver';
import { CurrentUserMajorEventSubscriptionsResolver } from '../../current-user/major-events/subscriptions.resolver';
import { CurrentUserMyDayResolver } from '../../current-user/my-day/resolver';
import { CurrentUserParticipationEventsResolver } from '../../current-user/participation-events.resolver';
import { CurrentUserProfileResolver } from '../../current-user/profile/resolver';
import { CurrentUserSubscriptionFeedResolver } from '../../current-user/subscription-feed/resolver';
import { EventFormsResolver } from '../../event-forms/event-forms.resolver';
import { EventPreparationResolver } from '../../events/event-preparation.resolver';
import { EventSubscriberInformationResolver } from '../../events/event-subscriber-information.resolver';
import { EventInterestsResolver } from '../../interests/interest.resolver';
import { MajorEventReceiptsResolver } from '../../major-event-receipts/major-event-receipts.resolver';
import { LecturerProfilesResolver } from '../../people/lecturer-profiles.resolver';
import { PrizeDrawResolver } from '../../prize-draw/prize-draw.resolver';
import { EventSitemapResolver } from '../../public-events/event-sitemap.resolver';
import { PublicEventsResolver } from '../../public-events/events.resolver';
import { PublicMajorEventsResolver } from '../../public-events/major-events.resolver';
import { PublicPlatformStatsResolver } from '../../public-platform-stats/public-platform-stats.resolver';
import { ServerVersionResolver } from '../../server-version/server-version.resolver';
import { SportsPlayerApplicationCurrentUserReadResolver } from '../../sports/applications/sports-player-application-read.resolver';
import { SportsPublicReadResolver } from '../../sports/read/sports-read.resolver';
import { SportsCurrentUserReadResolver } from '../../sports/read/sports-read.resolver';
import { SportsAutoroutingResolver } from '../../sports/routing/sports-autorouting.resolver';
import { TicketPurchasesResolver } from '../../ticket-purchases/ticket-purchases.resolver';
import { TicketsResolver } from '../../tickets/tickets.resolver';
import { WeatherResolver } from '../../weather/weather.resolver';

const { jest } = import.meta;

const actor: AuthenticatedUser = {
  sub: 'personal-catalog-actor',
  token: 'original-bearer',
  claims: { azp: 'personal-catalog-client' },
  realm_access: { roles: [] },
  roles: ['access'],
  roleSet: new Set(['access']),
  permissions: [],
  permissionSet: new Set(),
  scopes: [],
  scopeSet: new Set(),
  oidcScopes: ['mcp:user:read', 'mcp:user:write'],
  oidcScopeSet: new Set(['mcp:user:read', 'mcp:user:write']),
};

function transportInputs(field: GraphQLField<unknown, unknown>) {
  return Object.fromEntries(field.args.map(({ name, type }) => [name, graphqlTestInput(type)]));
}

function coercedInputs(field: GraphQLField<unknown, unknown>, values: Record<string, unknown>) {
  return Object.fromEntries(field.args.map(({ name, type }) => [name, coerceInputValue(values[name], type)]));
}

describe('user MCP catalog against the actual Nest schema', () => {
  let module: TestingModule;
  let schema: GraphQLSchema;
  let bridge: UserMcpGraphqlBridge;
  let writeBridge: UserMcpWriteBridge;
  const config = { resourceUrl: 'https://example.test/api/mcp/user' } as McpUserConfig;

  beforeAll(async () => {
    module = await Test.createTestingModule({ imports: [GraphQLSchemaBuilderModule] }).compile();
    schema = await module
      .get(GraphQLSchemaFactory)
      .create([
        AuthResolver,
        CalendarResolver,
        CertificatesResolver,
        PublicCertificateVerificationResolver,
        CurrentUserCertificateParticipationResolver,
        CurrentUserCertificateSelectionResolver,
        CurrentUserCertificatesResolver,
        CurrentUserDefaultRedirectResolver,
        CurrentUserAttendanceCollectionResolver,
        CurrentUserEventAttendanceResolver,
        CurrentUserEventSubscriptionsResolver,
        CurrentUserMajorEventSubscriptionsResolver,
        CurrentUserMyDayResolver,
        ScheduleRecoveryResolver,
        CurrentUserParticipationEventsResolver,
        CurrentUserProfileResolver,
        CurrentUserSubscriptionFeedResolver,
        EventFormsResolver,
        EventPreparationResolver,
        EventSubscriberInformationResolver,
        EventInterestsResolver,
        MajorEventReceiptsResolver,
        LecturerProfilesResolver,
        PrizeDrawResolver,
        EventSitemapResolver,
        PublicEventsResolver,
        PublicMajorEventsResolver,
        PublicPlatformStatsResolver,
        ServerVersionResolver,
        SportsPlayerApplicationCurrentUserReadResolver,
        SportsPublicReadResolver,
        SportsCurrentUserReadResolver,
        SportsAutoroutingResolver,
        SportsParticipantMutationsResolver,
        TicketPurchasesResolver,
        TicketsResolver,
        WeatherResolver,
      ]);
    const host = { schema } as GraphQLSchemaHost;
    const calendarSettings = { findUnique: async () => null };
    const prisma = {
      userCalendarFeedSettings: calendarSettings,
      $transaction: async (work: (tx: object) => Promise<unknown>) =>
        work({ userCalendarFeedSettings: calendarSettings }),
    };
    const audiences = { principalForMcpUser: async () => ANONYMOUS_AUDIENCE };
    bridge = new UserMcpGraphqlBridge(host, config);
    writeBridge = new UserMcpWriteBridge(
      host,
      config,
      bridge,
      {} as never,
      {} as never,
      prisma as never,
      audiences as never,
      {} as never,
    );
  });

  afterAll(async () => module?.close());

  it('validates and registers every operation and projection without silent omissions', async () => {
    const errors: string[] = [];
    for (const operation of [...USER_MCP_OPERATIONS, ...USER_MCP_WRITE_OPERATIONS]) {
      try {
        prepareMcpGraphqlOperation(schema, operation);
      } catch (error) {
        errors.push(operation.field + ': ' + String(error));
      }
    }
    for (const operation of [...USER_MCP_WRITE_OPERATIONS, ...USER_MCP_REST_WRITES]) {
      if (operation.current.field === 'currentUserPrivacySettings') continue;
      const query = schema.getQueryType()?.getFields()[operation.current.field];
      expect(query).toBeDefined();
      const mappings = operation.current.arguments;
      for (const argument of query?.args ?? []) {
        if (isNonNullType(argument.type) && argument.defaultValue === undefined) {
          expect({
            operation: operation.field,
            argument: argument.name,
            mapped: Object.hasOwn(mappings, argument.name),
          }).toEqual({ operation: operation.field, argument: argument.name, mapped: true });
        }
      }
    }
    expect(errors).toEqual([]);
    const tools = new McpUserToolServer(
      bridge,
      {} as never,
      {} as never,
      config,
      {} as never,
      writeBridge,
      {} as never,
      {} as never,
    );
    const registration = jest.spyOn(McpServer.prototype, 'registerTool');
    try {
      const server = await tools.create({ ip: '127.0.0.1' } as never, async () => ({ content: [] }));
      expect(server).toBeDefined();
      const expectedTools = [
        ...USER_MCP_OPERATIONS.map(({ field }) => field),
        ...USER_MCP_REST_OPERATIONS.map(({ field }) => field),
        ...USER_MCP_WRITE_OPERATIONS.map(({ field }) => field),
        ...USER_MCP_REST_WRITES.map(({ field }) => field),
        'read_user_result',
        'user_write_status',
        'begin_user_write_file',
        'append_user_write_file',
      ];
      expect(registration.mock.calls.map(([name]) => name).sort()).toEqual(expectedTools.sort());
    } finally {
      registration.mockRestore();
    }
  });

  it.each(USER_MCP_OPERATIONS)('dispatches $field with its fixed arguments and $access identity', async (operation) => {
    const root = operation.kind === 'query' ? schema.getQueryType() : schema.getMutationType();
    const field = root?.getFields()[operation.field];
    if (!field) throw new Error(`Missing schema field ${operation.field}`);
    const values = transportInputs(field);
    const original = field.resolve;
    const resolve = jest.fn((_source, args, context: { req: AuthenticatedRequest; request: AuthenticatedRequest }) => {
      expect(args).toEqual(coercedInputs(field, values));
      expect(context.req).toBe(context.request);
      expect(userMcpReadExecution.getStore()).toMatchObject({
        phase: 'read',
        operation: operation.field,
        request: context.req,
      });
      expect(adminMcpExecution.getStore()).toBeUndefined();
      expect(userMcpWriteExecution.getStore()).toBeUndefined();
      if (operation.access === 'PUBLIC') {
        expect(context.req.user).toBeUndefined();
        expect(context.req.headers['x-event-audience']).toBe('public');
      } else {
        expect(context.req.user).toMatchObject({ sub: actor.sub, token: '' });
        expect(trustedMcpPrincipal(context.req)).toBe(context.req.user);
        expect(trustedMcpPrincipal({ ...context.req })).toBeUndefined();
      }
      throw new BadRequestException(`Dispatched ${operation.field}`);
    });
    field.resolve = resolve;
    try {
      const source = { ip: '127.0.0.1' };
      if (operation.access === 'USER') {
        await expect(bridge.execute(operation.field, values, source)).rejects.toMatchObject({ status: 401 });
      }
      await expect(
        bridge.execute(operation.field, { ...values, userIdFromClient: 'other' }, source, actor),
      ).rejects.toThrow();
      expect(resolve).not.toHaveBeenCalled();
      await expect(bridge.execute(operation.field, values, source, actor)).rejects.toThrow(
        `Dispatched ${operation.field}`,
      );
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(userMcpReadExecution.getStore()).toBeUndefined();
    } finally {
      field.resolve = original;
    }
  });

  it.each(USER_MCP_WRITE_OPERATIONS)('dispatches $field only in the personal apply context', async (operation) => {
    const field = schema.getMutationType()?.getFields()[operation.field];
    if (!field) throw new Error(`Missing schema field ${operation.field}`);
    const values = transportInputs(field);
    const original = field.resolve;
    const resolve = jest.fn((_source, args, context: { req: AuthenticatedRequest; request: AuthenticatedRequest }) => {
      expect(args).toEqual(coercedInputs(field, values));
      expect(context.req).toBe(context.request);
      expect(context.req.user).toMatchObject({ sub: actor.sub, token: '' });
      expect(trustedMcpPrincipal(context.req)).toBe(context.req.user);
      expect(trustedMcpPrincipal({ ...context.req })).toBeUndefined();
      expect(adminMcpExecution.getStore()).toBeUndefined();
      expect(userMcpReadExecution.getStore()).toBeUndefined();
      expect(userMcpWriteExecution.getStore()).toMatchObject({
        phase: 'apply',
        operation: operation.field,
        proposalId: 'personal-catalog-proposal',
        request: context.req,
      });
      throw new BadRequestException(`Dispatched ${operation.field}`);
    });
    field.resolve = resolve;
    try {
      expect(() => writeBridge.arguments(operation.field, { ...values, userIdFromClient: 'other' })).toThrow();
      expect(resolve).not.toHaveBeenCalled();
      await expect(
        writeBridge.execute(operation.field, writeBridge.arguments(operation.field, values), actor, {
          id: 'personal-catalog-proposal',
          version: 1,
          mode: 'REVIEW',
          beforeTransaction: async () => undefined,
        }),
      ).rejects.toThrow(`Dispatched ${operation.field}`);
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(userMcpWriteExecution.getStore()).toBeUndefined();
      expect(actor.token).toBe('original-bearer');
    } finally {
      field.resolve = original;
    }
  });
});
