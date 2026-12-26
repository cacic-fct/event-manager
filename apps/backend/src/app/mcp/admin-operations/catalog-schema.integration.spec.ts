import { EventCancellationResolver } from '../../events/event-cancellation.resolver';
import { ScheduleImpactResolver } from '../../events/schedule-impact.resolver';
import { GraphQLSchemaBuilderModule, GraphQLSchemaFactory, GraphQLSchemaHost } from '@nestjs/graphql';
import { Test, type TestingModule } from '@nestjs/testing';
import { coerceInputValue, parse, validate, type GraphQLSchema } from 'graphql';
import { NotFoundException } from '@nestjs/common';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { adminMcpExecution, trustedAdminMcpPrincipal } from './execution-context';
import { AdminMcpGraphqlBridge } from './graphql-bridge';
import { AdminMcpRestOperations, REST_ADMIN_OPERATION_FIELDS } from './rest-operations';
import { McpAdminConfig } from '../mcp-admin.config';
import { graphqlTestInput } from '../testing/graphql-input';
import { ADMIN_MCP_OPERATIONS } from './catalog';
import { UsageReportResolver } from '../../analytics/usage-report.resolver';
import { ContentReviewResolver } from '../../content-review/content-review.resolver';
import { EventContextResolver } from '../../event-context/event-context.resolver';
import { UsersResolver } from '../../users/resolver';
import { DashboardInsightsResolver } from '../../dashboard/insights.resolver';
import { PublicationResolver } from '../../publishing/publishing.resolver';
import { TicketPurchasesResolver } from '../../ticket-purchases/ticket-purchases.resolver';
import { CertificatesResolver } from '../../certificate/certificates.resolver';
import { CertificateCsvImportResolver } from '../../certificate/certificate-csv-import.resolver';
import { PlacePresetsResolver } from '../../places/resolver';
import { AuditLogResolver } from '../../audit-log/audit-log.resolver';
import { TicketsResolver } from '../../tickets/tickets.resolver';
import { EventFormsResolver } from '../../event-forms/event-forms.resolver';
import { SportsTournamentMutationsResolver } from '../../sports/sports-tournament-mutations.resolver';
import { EventInterestsResolver } from '../../interests/interest.resolver';
import { MajorEventsResolver } from '../../major-events/resolver';
import { SportsLifecycleMutationsResolver } from '../../sports/sports-lifecycle-mutations.resolver';
import { PrizeDrawResolver } from '../../prize-draw/prize-draw.resolver';
import { SportsParticipantMutationsResolver } from '../../sports/sports-participant-mutations.resolver';
import { SportsTeamMutationsResolver } from '../../sports/sports-team-mutations.resolver';
import { SportsAdminReadResolver } from '../../sports/read/sports-read.resolver';
import { PeopleResolver } from '../../people/resolver';
import { MajorEventReceiptsResolver } from '../../major-event-receipts/major-event-receipts.resolver';
import { SportsDuplicationMutationsResolver } from '../../sports/sports-duplication-mutations.resolver';
import { LecturerProfilesResolver } from '../../people/lecturer-profiles.resolver';
import { MergeCandidatesResolver } from '../../people/merge-candidates/resolver';
import { PermissionManagementResolver } from '../../authorization/permission-management.resolver';
import { SportsMatchAdminMutationsResolver } from '../../sports/sports-match-admin-mutations.resolver';
import { SportsReviewMutationsResolver } from '../../sports/sports-review-mutations.resolver';
import { SportsPlayerApplicationAdminReadResolver } from '../../sports/applications/sports-player-application-read.resolver';
import { EventGroupsResolver } from '../../event-groups/resolver';
import { EventSubscriberInformationResolver } from '../../events/event-subscriber-information.resolver';
import { EventsResolver } from '../../events/resolver';
import { EventAttendanceCollectorsResolver } from '../../events/attendance-collectors.resolver';
import { EventLecturersResolver } from '../../events/lecturers.resolver';
import { EventSubscriptionsResolver } from '../../events/subscriptions.resolver';
import { EventDraftsResolver } from '../../events/event-drafts.resolver';
import { EventPreparationResolver } from '../../events/event-preparation.resolver';
import { AttendanceAnalyticsResolver } from '../../events/attendances/attendance-analytics.resolver';
import { EventAttendancesMutationsResolver } from '../../events/attendances/event-attendances.mutations.resolver';
import { EventAttendanceCsvImportResolver } from '../../events/attendances/event-attendances.csv-import.resolver';
import { EventAttendancesQueriesResolver } from '../../events/attendances/event-attendances.queries.resolver';
import { MajorEventSubscriptionCsvImportResolver } from '../../events/attendances/major-event-subscription-csv-import.resolver';
import { EventManualNotificationResolver } from '../../events/event-manual-notification.resolver';
import { DataTransferService } from '../../data-transfer/data-transfer.service';

const { jest } = import.meta;

function actor(): AuthenticatedUser {
  return {
    sub: 'admin-catalog-actor',
    token: 'private-original-token',
    claims: {},
    realm_access: { roles: [] },
    roles: ['access'],
    roleSet: new Set(['access']),
    permissions: [],
    permissionSet: new Set(),
    scopes: [],
    scopeSet: new Set(),
    oidcScopes: [],
    oidcScopeSet: new Set(),
  };
}

describe('administrative MCP catalog against the actual Nest schema', () => {
  let module: TestingModule;
  let schema: GraphQLSchema;
  let bridge: AdminMcpGraphqlBridge;
  beforeAll(async () => {
    module = await Test.createTestingModule({ imports: [GraphQLSchemaBuilderModule] }).compile();
    schema = await module
      .get(GraphQLSchemaFactory)
      .create([
        UsageReportResolver,
        ContentReviewResolver,
        EventContextResolver,
        UsersResolver,
        DashboardInsightsResolver,
        PublicationResolver,
        TicketPurchasesResolver,
        CertificatesResolver,
        CertificateCsvImportResolver,
        PlacePresetsResolver,
        AuditLogResolver,
        TicketsResolver,
        EventFormsResolver,
        SportsTournamentMutationsResolver,
        EventInterestsResolver,
        MajorEventsResolver,
        SportsLifecycleMutationsResolver,
        PrizeDrawResolver,
        SportsParticipantMutationsResolver,
        SportsTeamMutationsResolver,
        SportsAdminReadResolver,
        PeopleResolver,
        MajorEventReceiptsResolver,
        SportsDuplicationMutationsResolver,
        LecturerProfilesResolver,
        MergeCandidatesResolver,
        PermissionManagementResolver,
        SportsMatchAdminMutationsResolver,
        SportsReviewMutationsResolver,
        SportsPlayerApplicationAdminReadResolver,
        EventGroupsResolver,
        EventSubscriberInformationResolver,
        EventManualNotificationResolver,
        EventsResolver,
        ScheduleImpactResolver,
        EventCancellationResolver,
        EventAttendanceCollectorsResolver,
        EventLecturersResolver,
        EventSubscriptionsResolver,
        EventDraftsResolver,
        EventPreparationResolver,
        AttendanceAnalyticsResolver,
        EventAttendancesMutationsResolver,
        EventAttendanceCsvImportResolver,
        EventAttendancesQueriesResolver,
        MajorEventSubscriptionCsvImportResolver,
      ]);
    const restOperations = new AdminMcpRestOperations({} as DataTransferService);
    bridge = new AdminMcpGraphqlBridge(
      { schema } as GraphQLSchemaHost,
      { resourceUrl: 'https://events.example.test/api/mcp/admin' } as McpAdminConfig,
      restOperations,
    );
  });
  afterAll(async () => {
    await module?.close();
  });

  it('validates every candidate field and exact projection', () => {
    const coverage = bridge.coverage();
    const failures: string[] = [];
    expect(new Set(REST_ADMIN_OPERATION_FIELDS)).toEqual(
      new Set(ADMIN_MCP_OPERATIONS.filter((operation) => operation.transport === 'REST').map((entry) => entry.field)),
    );
    for (const operation of ADMIN_MCP_OPERATIONS) {
      if (operation.transport === 'REST') continue;
      const root = operation.kind === 'query' ? schema.getQueryType() : schema.getMutationType();
      const field = root?.getFields()[operation.field];
      if (!field) {
        failures.push(operation.field + ': missing actual schema field');
        continue;
      }
      const variables = field.args.map((argument) => '$' + argument.name + ': ' + String(argument.type));
      const args = field.args.map((argument) => argument.name + ': $' + argument.name);
      const declarations = variables.length ? '(' + variables.join(', ') + ')' : '';
      const invocation = args.length ? '(' + args.join(', ') + ')' : '';
      const projection = operation.selection ? '{ ' + operation.selection + ' }' : '';
      const document = parse(
        operation.kind + ' CatalogProbe' + declarations + '{ ' + operation.field + invocation + projection + ' }',
      );
      for (const error of validate(schema, document)) failures.push(operation.field + ': ' + error.message);
    }
    expect(failures).toEqual([]);
    expect(coverage).toEqual({
      candidates: ADMIN_MCP_OPERATIONS.length,
      available: ADMIN_MCP_OPERATIONS.length,
      unavailable: [],
    });
  });

  it.each(ADMIN_MCP_OPERATIONS.filter((operation) => operation.transport !== 'REST'))(
    'dispatches $kind $field with its actual schema and isolated principal',
    async (operation) => {
      const root = operation.kind === 'query' ? schema.getQueryType() : schema.getMutationType();
      const field = root?.getFields()[operation.field];
      if (!field) throw new Error(`Missing schema field ${operation.field}`);
      const values = Object.fromEntries(field.args.map((argument) => [argument.name, graphqlTestInput(argument.type)]));
      const originalResolver = field.resolve;
      const originalActor = actor();
      const execution = {
        phase: operation.kind === 'query' ? ('read' as const) : ('apply' as const),
        delegationId: 'catalog-delegation',
        clientId: 'catalog-client',
        operation: operation.field,
        ...(operation.kind === 'mutation' ? { proposalId: 'catalog-proposal' } : {}),
      };
      const resolve = jest.fn((_source, args, context, info) => {
        expect(info.fieldName).toBe(operation.field);
        expect(args).toEqual(
          Object.fromEntries(
            field.args.map((argument) => [argument.name, coerceInputValue(values[argument.name], argument.type)]),
          ),
        );
        expect(context.req).toBe(context.request);
        expect(context.req.user).toEqual(
          expect.objectContaining({ sub: originalActor.sub, token: '', authenticationTransport: 'mcp' }),
        );
        expect(context.req.user).not.toBe(originalActor);
        expect(trustedAdminMcpPrincipal(context.req)).toBe(context.req.user);
        expect(trustedAdminMcpPrincipal({ ...context.req })).toBeUndefined();
        expect(adminMcpExecution.getStore()).toEqual(
          expect.objectContaining({ ...execution, request: context.req, user: context.req.user }),
        );
        throw new NotFoundException(`Dispatched ${operation.field}`);
      });
      field.resolve = resolve;
      try {
        expect(() => bridge.arguments(operation.field, { ...values, unexpectedArgument: true })).toThrow();
        await expect(
          bridge.execute(operation.field, values, originalActor, {
            ...execution,
            phase: execution.phase === 'read' ? 'apply' : 'read',
          }),
        ).rejects.toThrow('Fase incompatível');
        expect(resolve).not.toHaveBeenCalled();
        await expect(bridge.execute(operation.field, values, originalActor, execution)).rejects.toThrow(
          `Dispatched ${operation.field}`,
        );
        expect(resolve).toHaveBeenCalledTimes(1);
        expect(originalActor.token).toBe('private-original-token');
        expect(adminMcpExecution.getStore()).toBeUndefined();
      } finally {
        field.resolve = originalResolver;
      }
    },
  );
});
