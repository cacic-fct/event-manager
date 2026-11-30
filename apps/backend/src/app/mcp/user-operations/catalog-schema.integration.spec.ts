import { isNonNullType } from 'graphql';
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
import { Test } from '@nestjs/testing';
import { prepareMcpGraphqlOperation } from '../shared/graphql-operation';
import { USER_MCP_OPERATIONS } from './catalog';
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

describe('user MCP catalog against the actual Nest schema', () => {
  it('validates every operation and projection without silent omissions', async () => {
    const module = await Test.createTestingModule({ imports: [GraphQLSchemaBuilderModule] }).compile();
    try {
      const schema = await module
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
      const config = { resourceUrl: 'https://example.test/api/mcp/user' } as McpUserConfig;
      const bridge = new UserMcpGraphqlBridge({ schema } as GraphQLSchemaHost, config);
      const writeBridge = new UserMcpWriteBridge(
        { schema } as GraphQLSchemaHost,
        config,
        bridge,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );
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
        expect(registration).toHaveBeenCalledTimes(101 + writeBridge.catalog().length + 3);
      } finally {
        registration.mockRestore();
      }
    } finally {
      await module.close();
    }
  });
});
