import { EventCancellationResolver } from './events/event-cancellation.resolver';
import { ScheduleImpactResolver } from './events/schedule-impact.resolver';
import { ScheduleRecoveryResolver } from './current-user/recovery/resolver';
import { McpUserWriteController, McpUserWriteSessionGuard } from './mcp/user-operations/write.controller';
import { UserMcpWriteService } from './mcp/user-operations/write-service';
import { UserMcpWriteBridge } from './mcp/user-operations/write-bridge';
import { UserMcpRestWrites } from './mcp/user-operations/write-rest';
import { McpUserConnectionController } from './mcp/user-operations/connection.controller';
import { McpUserConnectionKeys } from './mcp/user-operations/connection-keys';
import { CurrentUserCertificateArchiveService } from './current-user/certificates/certificate-archive.service';
import { McpUserConfig } from './mcp/user-operations/config';
import { McpUserAuthGuard } from './mcp/user-operations/auth.guard';
import { UserMcpGraphqlBridge } from './mcp/user-operations/graphql-bridge';
import { UserMcpRestOperations } from './mcp/user-operations/rest-operations';
import { McpReadResults } from './mcp/shared/read-results';
import { McpReadUploads } from './mcp/shared/read-uploads';
import {
  McpUserToolServer,
  McpUserTransportController,
  McpUserMetadataController,
} from './mcp/user-operations/transport.controller';
import { CertificatePdfVerificationService } from './certificate/certificate-pdf-verification.service';
import { McpAdminFileArtifactService } from './mcp/admin-operations/artifact-files';
import { McpAdminArtifactTools } from './mcp/admin-operations/artifact-tools';
import { McpAdminArtifactController } from './mcp/admin-operations/artifact-controller';
import { AdminMcpGraphqlBridge } from './mcp/admin-operations/graphql-bridge';
import { AdminMcpCommandService } from './mcp/admin-operations/command-service';
import { AdminMcpRestOperations } from './mcp/admin-operations/rest-operations';
import { AdminMcpScopePolicy } from './mcp/admin-operations/scope-policy';
import { AdminMcpOperationTools } from './mcp/admin-operations/tools';
import { AdminMcpOperationsController } from './mcp/admin-operations/controller';
import { McpAdminWorkspaceReadService } from './mcp/mcp-admin-workspace-read.service';
import { EventPreparationResolver } from './events/event-preparation.resolver';
import { EventManualNotificationResolver } from './events/event-manual-notification.resolver';
import { EventManualNotificationProcessor } from './events/event-manual-notification.processor';
import { EVENT_MANUAL_NOTIFICATION_QUEUE } from './events/event-manual-notification';
import { EVENT_INFORMATION_QUEUE, EVENT_SCHEDULE_QUEUE } from './events/event-subscriber-information';
import { EventSubscriberInformationResolver } from './events/event-subscriber-information.resolver';
import { EventScheduleProcessor } from './events/event-schedule.processor';
import { EventInformationProcessor } from './events/event-information.processor';
import { TicketsResolver } from './tickets/tickets.resolver';
import { DataTransferController } from './data-transfer/data-transfer.controller';
import { DataTransferService } from './data-transfer/data-transfer.service';
import { DATA_TRANSFER_ADAPTERS } from './data-transfer/data-transfer.constants';
import { EventTreeTransferAdapter } from './data-transfer/event-tree-transfer.adapter';
import { SportsDataTransferAdapter } from './data-transfer/sports-data-transfer.adapter';
import { ConfigurationTransferAdapter } from './data-transfer/configuration-transfer.adapter';
import { EventTicketTransferAdapter } from './data-transfer/event-ticket-transfer.adapter';
import { TicketPurchaseTransferAdapter } from './data-transfer/ticket-purchase-transfer.adapter';
import { ParticipationTransferAdapter } from './data-transfer/participation-transfer-adapter';
import { PersonTransferMatcherService } from './data-transfer/person-transfer-matcher.service';
import { TransferKeyAllocations } from './data-transfer/transfer-key-allocations';
import { DataTransferJournalService } from './data-transfer/data-transfer-journal.service';
import { DataTransferRecoveryService } from './data-transfer/data-transfer-recovery.service';
import { CurrentUserTicketRealtimeController, AdminTicketRealtimeController } from './tickets/tickets.controller';
import { TicketIssuanceService } from './tickets/ticket-issuance.service';
import { TicketEligibilityService } from './tickets/ticket-eligibility.service';
import { TicketTransferService } from './tickets/ticket-transfer.service';
import { TicketRealtimeService } from './tickets/ticket-realtime.service';
import { TicketNotificationOutboxService } from './tickets/ticket-notification-outbox.service';
import { TicketTransferResolutionService } from './tickets/ticket-transfer-resolution.service';
import { TicketTransferRetentionService } from './tickets/ticket-transfer-retention.service';
import { Module } from '@nestjs/common';
import { TicketPurchaseCatalogService } from './ticket-purchases/ticket-purchase-catalog.service';
import { TicketPurchaseRetentionService } from './ticket-purchases/ticket-purchase-retention.service';
import { TicketPurchasesService } from './ticket-purchases/ticket-purchases.service';
import { TicketPurchasesResolver } from './ticket-purchases/ticket-purchases.resolver';
import { TicketPurchasesController } from './ticket-purchases/ticket-purchases.controller';
import { TicketSubscriptionSyncService } from './events/ticket-subscription-sync.service';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { EventAudienceService } from './audiences/event-audience.service';
import { EventAudienceInterceptor } from './audiences/event-audience.interceptor';
import {
  EventAudienceFieldsResolver,
  EventGroupAudienceFieldsResolver,
  MajorEventAudienceFieldsResolver,
} from './audiences/audience-fields.resolver';
import { AudienceInvitationService } from './audiences/audience-invitation.service';
import { CurrentUserParticipationEventsResolver } from './current-user/participation-events.resolver';
import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { GraphQLModule } from '@nestjs/graphql';
import type { Request, Response } from 'express';
import { AppController } from './app.controller';
import { HealthController } from './health/health.controller';
import { HealthService } from './health/health.service';
import { AccountMergeController } from './account-merge/account-merge.controller';
import { AccountMergeService } from './account-merge/account-merge.service';
import { AuditLogResolver } from './audit-log/audit-log.resolver';
import {
  AUDIT_LOG_RETENTION_QUEUE,
  AuditLogRetentionProcessor,
  AuditLogRetentionScheduler,
} from './audit-log/audit-log.retention-job';
import { AuditLogService } from './audit-log/audit-log.service';
import { AuthModule } from './auth/auth.module';
import { McpAdminConfig } from './mcp/mcp-admin.config';
import { McpAdminAccessService } from './mcp/mcp-admin-access.service';
import { McpAdminAuthGuard } from './mcp/mcp-admin-auth.guard';
import { McpAdminSessionGuard } from './mcp/mcp-admin-session.guard';
import { McpAdminOperationLogService } from './mcp/mcp-admin-operation-log.service';
import { McpAdminOperationInterceptor } from './mcp/mcp-admin-operation.interceptor';
import { McpAdminInvalidationService } from './mcp/mcp-admin-invalidation.service';
import { McpAdminRealtimeController } from './mcp/mcp-admin-realtime.controller';
import { McpAdminReadService } from './mcp/mcp-admin-read.service';
import { McpAdminProposalsService } from './mcp/mcp-admin-proposals.service';
import { McpAdminController } from './mcp/mcp-admin.controller';
import {
  McpAdminMetadataController,
  McpAdminToolServer,
  McpAdminTransportController,
} from './mcp/mcp-admin-transport.controller';
import { McpAdminAdvisoryLockService } from './mcp/mcp-admin-advisory-lock.service';
import { McpAdminMaintenanceService } from './mcp/mcp-admin-maintenance.service';
import {
  MCP_ADMIN_MAINTENANCE_QUEUE,
  McpAdminMaintenanceScheduler,
  McpAdminMaintenanceProcessor,
} from './mcp/mcp-admin-maintenance.jobs';
import { PermissionManagementResolver } from './authorization/permission-management.resolver';
import { PermissionManagementService } from './authorization/permission-management.service';
import { KeycloakScopeGuard } from './auth/guards/keycloak-scope.guard';
import { KeycloakAuthService } from './auth/keycloak-auth.service';
import { createIntrospectionAuthPlugin } from './auth/introspection-auth.plugin';
import { LgpdController } from './lgpd/lgpd.controller';
import { LgpdService } from './lgpd/lgpd.service';
import { LGPD_STORAGE_CLEANUP_QUEUE, LgpdStorageCleanupService } from './lgpd/lgpd-storage-cleanup.service';
import { LgpdStorageCleanupProcessor } from './lgpd/lgpd-storage-cleanup.processor';
import { FrozenResourceService } from './common/frozen-resource.service';
import { CalendarController } from './calendar/calendar.controller';
import { CalendarFeedMaintenanceProcessor } from './calendar/calendar-feed-maintenance.processor';
import { CalendarFeedMaintenanceScheduler } from './calendar/calendar-feed-maintenance.scheduler';
import { LegacyRepeatableJobsMigrationService } from './queues/legacy-repeatable-jobs-migration.service';
import { CalendarResolver } from './calendar/calendar.resolver';
import { CALENDAR_FEED_MAINTENANCE_QUEUE } from './calendar/calendar.models';
import { CalendarService } from './calendar/calendar.service';
import { CertificateConfigsService } from './certificate/certificate-configs.service';
import { CertificateCsvImportResolver } from './certificate/certificate-csv-import.resolver';
import { CertificateDownloadService } from './certificate/certificate-download.service';
import { CertificateTemplateRegistryService } from './certificate/certificate-template-registry.service';
import { CertificateEligibilityService } from './certificate/certificate-eligibility.service';
import { CertificateSportsEligibility } from './certificate/certificate-sports-eligibility';
import { CertificateManualRecipientsService } from './certificate/certificate-manual-recipients.service';
import { CertificateIssuanceJobsProcessor } from './certificate/certificate-issuance-jobs.processor';
import {
  CertificateIssuanceJobsService,
  CERTIFICATE_ISSUANCE_QUEUE,
} from './certificate/certificate-issuance-jobs.service';
import { CertificateIssuingService } from './certificate/certificate-issuing.service';
import { CertificateNotificationJobsProcessor } from './certificate/certificate-notification-jobs.processor';
import {
  CertificateNotificationJobsService,
  CERTIFICATE_NOTIFICATION_QUEUE,
} from './certificate/certificate-notification-jobs.service';
import {
  ONLINE_ATTENDANCE_NOTIFICATION_QUEUE,
  OnlineAttendanceNotificationJobsService,
} from './attendance/online-attendance-notification-jobs.service';
import { OnlineAttendanceNotificationJobsProcessor } from './attendance/online-attendance-notification-jobs.processor';
import { OnlineAttendanceNotificationScheduler } from './attendance/online-attendance-notification.scheduler';
import { CertificateTargetsService } from './certificate/certificate-targets.service';
import { CertificateValidationService } from './certificate/certificate-validation.service';
import { CertificatesResolver } from './certificate/certificates.resolver';
import { PublicCertificateValidationService } from './certificate/public-certificate-validation.service';
import { PublicCertificateVerificationResolver } from './certificate/public-certificate-verification.resolver';
import { PublicCertificateVerificationService } from './certificate/public-certificate-verification.service';
import { CertificatePdfValidationController } from './certificate/certificate-pdf-validation.controller';
import { CertificatePreviewCache } from './certificate/certificate-preview-cache';
import { CertificatePreviewController } from './certificate/certificate-preview.controller';
import { CertificatePreviewWorker } from './certificate/certificate-preview-worker';
import { CertificatePreviewService } from './certificate/certificate-preview.service';
import { PrismaModule } from './prisma/prisma.module';
import { EventAttendancesController } from './events/attendances.controller';
import { AttendanceAnalyticsController } from './events/attendance-analytics.controller';
import {
  AttendanceAnalyticsResolver,
  AttendanceAnalyticsService,
  EventAttendanceCsvImportResolver,
  EventAttendancesMutationsResolver,
  EventAttendancesQueriesResolver,
  MajorEventSubscriptionCsvImportResolver,
} from './events/attendances';
import { EventAttendanceCollectorsResolver } from './events/attendance-collectors.resolver';
import { AttendanceCategoryService } from './events/attendance-category.service';
import { EventSubscriptionSyncService } from './events/event-subscription-sync.service';
import { EventSubscriptionCountersService } from './events/subscription-counters.service';
import { EventSubscriptionsResolver } from './events/subscriptions.resolver';
import { EventInterestsResolver } from './interests/interest.resolver';
import { EventInterestsService } from './interests/interest.service';
import { SubscriptionBadgeExportController } from './events/subscription-badge-export.controller';
import { SubscriptionBadgeExportService } from './events/subscription-badge-export.service';
import { EventDraftsResolver } from './events/event-drafts.resolver';
import { EventDraftsService } from './events/event-drafts.service';
import { EventPostCommitEffectsService } from './events/event-post-commit-effects.service';
import { EventFormsController } from './event-forms/event-forms.controller';
import { EventFormEditorService } from './event-forms/event-form-editor.service';
import { EventFormImagesService } from './event-forms/event-form-images.service';
import { EventFormListingsService } from './event-forms/event-form-listings.service';
import { EventFormNotificationService } from './event-forms/event-form-notification.service';
import { EventFormPublicationWorkflowService } from './event-forms/event-form-publication-workflow.service';
import { EventFormResponsesService } from './event-forms/event-form-responses.service';
import { EventFormResultEventsService } from './event-forms/event-form-result-events.service';
import { EventFormResultsAccessService } from './event-forms/event-form-results-access.service';
import { RealtimeFingerprintService } from './realtime/realtime-fingerprint.service';
import { RealtimeInvalidationController } from './realtime/realtime-invalidation.controller';
import { RealtimeInvalidationService } from './realtime/realtime-invalidation.service';
import { SseReplayService } from './realtime/sse-replay.service';
import { SseConnectionInterceptor } from './realtime/sse-connection.interceptor';
import { EventFormsResolver } from './event-forms/event-forms.resolver';
import { EventFormsScheduler } from './event-forms/event-forms.scheduler';
import { EventFormsService } from './event-forms/event-forms.service';
import { CurrentUserCertificatesResolver } from './current-user/certificates/resolver';
import { CurrentUserCertificateSelectionResolver } from './current-user/certificates/certificate-selection.resolver';
import { CurrentUserCertificateParticipationResolver } from './current-user/certificates/certificate-participation.resolver';
import { CurrentUserCertificatesDownloadController } from './current-user/certificates/certificates-download.controller';
import { CurrentUserContextService } from './current-user/context.service';
import { CurrentUserEventMapperService } from './current-user/mapper.service';
import { AccountProfileUpdateController } from './current-user/profile-update.controller';
import { CurrentUserEventSubscriptionService } from './current-user/events/subscription.service';
import { CurrentUserEventAttendanceResolver } from './current-user/events/attendance.resolver';
import { CurrentUserAttendanceCollectionController } from './current-user/events/attendance-collection.controller';
import { CurrentUserAttendanceCollectionResolver } from './current-user/events/attendance-collection.resolver';
import {
  CurrentUserOnlineAttendanceRealtimeService,
  CurrentUserRealtimeEventsController,
} from './current-user/events/attendance-realtime.service';
import { CurrentUserEventSubscriptionsResolver } from './current-user/events/subscriptions.resolver';
import { CurrentUserMajorEventSubscriptionService } from './current-user/major-events/subscription.service';
import { CurrentUserMajorEventSubscriptionsResolver } from './current-user/major-events/subscriptions.resolver';
import { CurrentUserProfileResolver } from './current-user/profile/resolver';
import { CurrentUserPublicEventService } from './current-user/public-event.service';
import { CurrentUserSubscriptionFeedService } from './current-user/subscription-feed/service';
import { CurrentUserSubscriptionFeedResolver } from './current-user/subscription-feed/resolver';
import { CurrentUserDefaultRedirectService } from './current-user/default-redirect/current-user-default-redirect.service';
import { CurrentUserDefaultRedirectResolver } from './current-user/default-redirect/resolver';
import { CurrentUserMyDayResolver } from './current-user/my-day/resolver';
import { CurrentUserMyDayService } from './current-user/my-day/service';
import { DashboardInsightsResolver } from './dashboard/insights.resolver';
import { DASHBOARD_INSIGHTS_QUEUE, DashboardInsightsService } from './dashboard/insights.service';
import { PublicPlatformStatsResolver } from './public-platform-stats/public-platform-stats.resolver';
import {
  PUBLIC_PLATFORM_STATS_QUEUE,
  PublicPlatformStatsService,
} from './public-platform-stats/public-platform-stats.service';
import { EventGroupsResolver } from './event-groups/resolver';
import { EventLecturersResolver } from './events/lecturers.resolver';
import { EventsResolver } from './events/resolver';
import { MajorEventsResolver } from './major-events/resolver';
import { PublicEventsResolver, PublicMapEventLocationResolver } from './public-events/events.resolver';
import { PublicMajorEventsResolver } from './public-events/major-events.resolver';
import { PlacePresetsResolver } from './places/resolver';
import { MergeCandidateOperationsService } from './people/merge-candidates/operations.service';
import { MergeCandidatesResolver } from './people/merge-candidates/resolver';
import { PeopleResolver } from './people/resolver';
import { ContentReviewInvalidationService } from './content-review/content-review-invalidation.service';
import { ContentReviewRealtimeController } from './content-review/content-review-realtime.controller';
import { ContentReviewResolver } from './content-review/content-review.resolver';
import { ReviewerAccessService } from './content-review/reviewer-access.service';
import { ContentReviewNotifications } from './content-review/content-review-notifications.service';
import { LecturerProfilesResolver } from './people/lecturer-profiles.resolver';
import { UsersResolver } from './users/resolver';
import { TypesenseSearchService } from './search/typesense-search.service';
import { S3Service } from './s3/s3.service';
import { MajorEventReceiptsController } from './major-event-receipts/major-event-receipts.controller';
import { MajorEventReceiptsProcessor } from './major-event-receipts/major-event-receipts.processor';
import { MajorEventReceiptsResolver } from './major-event-receipts/major-event-receipts.resolver';
import { MajorEventReceiptsService } from './major-event-receipts/major-event-receipts.service';
import { ReceiptQueueMapper } from './major-event-receipts/mappers/receipt-queue.mapper';
import { ReceiptAnalysisService } from './major-event-receipts/receipt-analysis.service';
import { MAJOR_EVENT_RECEIPTS_QUEUE } from './major-event-receipts/receipt.types';
import { ReceiptAdminQueueService } from './major-event-receipts/services/receipt-admin-queue.service';
import { ReceiptSubscriptionSyncService } from './major-event-receipts/services/receipt-subscription-sync.service';
import { ReceiptUploadService } from './major-event-receipts/services/receipt-upload.service';
import { ReceiptValidationService } from './major-event-receipts/services/receipt-validation.service';
import { NovuWebPushService } from './notifications/novu-web-push.service';
import { NovuNotificationsService } from './notifications/novu-notifications.service';
import { NovuNotificationsController } from './notifications/novu-notifications.controller';
import { AccountManagerPrivacySyncService } from './privacy/account-manager-privacy-sync.service';
import { PrivacyController } from './privacy/privacy.controller';
import { TrackingController } from './privacy/tracking.controller';
import { AccountManagerTotpService } from './totp/account-manager-totp.service';
import { TotpController } from './totp/totp.controller';
import { PublicationProcessor } from './publishing/publishing.processor';
import { PublicationResolver } from './publishing/publishing.resolver';
import { PublicationScheduler } from './publishing/publishing.scheduler';
import { PUBLICATION_QUEUE } from './publishing/publishing.constants';
import { PublicationJobsService } from './publishing/publishing-jobs.service';
import { PublicationPreviewContentService } from './publishing/publishing-preview-content.service';
import { PublicationPreviewService } from './publishing/publishing-preview.service';
import { PublicationSearchSyncService } from './publishing/publishing-search-sync.service';
import { PublicationService } from './publishing/publishing.service';
import { PublicationStateWriterService } from './publishing/publishing-state-writer.service';
import { PublicationTargetService } from './publishing/publishing-target.service';
import { EventContextResolver } from './event-context/event-context.resolver';
import { EventContextService } from './event-context/event-context.service';
import { PublicationTransitionService } from './publishing/publishing-transition.service';
import { getRedisConnectionOptions } from './weather/redis-connection';
import { WeatherProcessor } from './weather/weather.processor';
import { WeatherResolver } from './weather/weather.resolver';
import { WeatherSchedulerService } from './weather/weather-scheduler.service';
import { WeatherService } from './weather/weather.service';
import { ApolloServerPluginLandingPageLocalDefault } from '@apollo/server/plugin/landingPage/default';
import { createGraphqlResourceLimitsPlugin } from './graphql-resource-limits.plugin';
import { AnalyticsModule } from './analytics/analytics.module';
import { VotingIntegrationController } from './voting-integration/controller';
import { VotingIntegrationService } from './voting-integration/service';
import { TurnstileService } from './turnstile/turnstile.service';
import { RateLimitGuard } from './rate-limit/rate-limit.guard';
import { RateLimitService } from './rate-limit/rate-limit.service';
import { validateBackendEnvironment } from './config/environment.validation';
import { realtimeRedisProvider, redisProvider } from './redis/redis.provider';
import { createNoopQueueProviders } from './queues/noop-queue.providers';
import { BackendFeatureFlagService } from './feature-flags/backend-feature-flags';
import { ServerVersionResolver } from './server-version/server-version.resolver';
import { EventSitemapResolver } from './public-events/event-sitemap.resolver';
import { EventSitemapService } from './public-events/event-sitemap.service';
import { AccountManagerGrpcClient } from './grpc/account-manager-grpc.client';
import { SportsPlayerApplicationService } from './sports/applications/sports-player-application.service';
import {
  SportsPlayerApplicationAdminReadResolver,
  SportsPlayerApplicationCurrentUserReadResolver,
} from './sports/applications/sports-player-application-read.resolver';
import { SportsPlayerApplicationReadService } from './sports/applications/sports-player-application-read.service';
import { SportsPlayerApplicationRealtimeController } from './sports/applications/sports-player-application-realtime.controller';
import { SportsPlayerApplicationRealtimeService } from './sports/applications/sports-player-application-realtime.service';
import { SportsBracketAdvancementService } from './sports/brackets/sports-bracket-advancement.service';
import { SportsBracketService } from './sports/brackets/sports-bracket.service';
import { SportsDuplicationService } from './sports/duplication/sports-duplication.service';
import { SportsTeamDuplicationService } from './sports/duplication/sports-team-duplication.service';
import {
  PublicSportsTeamLogoController,
  SportsTeamRepresentativeLogoController,
  SportsTeamLogoController,
} from './sports/logos/sports-team-logo.controller';
import { SportsTeamLogoService } from './sports/logos/sports-team-logo.service';
import { SportsMatchOperationService } from './sports/operations/sports-match-operation.service';
import { SportsMatchOverlayController } from './sports/overlays/sports-match-overlay.controller';
import { SportsMatchOverlayService } from './sports/overlays/sports-match-overlay.service';
import {
  SportsAdminReadResolver,
  SportsCurrentUserReadResolver,
  SportsPublicReadResolver,
} from './sports/read/sports-read.resolver';
import { SportsReadService } from './sports/read/sports-read.service';
import { SportsRealtimeController } from './sports/realtime/sports-realtime.controller';
import { SportsRealtimeService } from './sports/realtime/sports-realtime.service';
import { SportsMutationEventsService } from './sports/realtime/sports-mutation-events.service';
import { SportsBackingResourceLifecycleService } from './sports/sports-backing-resource-lifecycle.service';
import { SportsMatchRosterService } from './sports/rosters/sports-match-roster.service';
import { SportsAutoroutingResolver } from './sports/routing/sports-autorouting.resolver';
import { SportsAutoroutingService } from './sports/routing/sports-autorouting.service';
import { SportsStandingsService } from './sports/scoring/sports-standings.service';
import { SportsAccessService } from './sports/security/sports-access.service';
import { SportsIdentityProtectionService } from './sports/security/sports-identity-protection.service';
import { SportsAdminService } from './sports/sports-admin.service';
import {
  SportsDuplicationMutationsResolver,
  SportsLifecycleMutationsResolver,
  SportsMatchAdminMutationsResolver,
  SportsParticipantMutationsResolver,
  SportsReviewMutationsResolver,
  SportsTeamMutationsResolver,
  SportsTournamentMutationsResolver,
} from './sports/sports-mutations.resolver';
import { SportsPaymentService } from './sports/sports-payment.service';
import { SportsTeamChangeService } from './sports/teams/sports-team-change.service';
import { PrizeDrawResolver } from './prize-draw/prize-draw.resolver';
import { PrizeDrawService } from './prize-draw/prize-draw.service';
import { PrizeDrawEligibilityService } from './prize-draw/prize-draw-eligibility.service';
import { PrizeDrawRealtimeService } from './prize-draw/prize-draw-realtime.service';
import { PrizeDrawRealtimeController } from './prize-draw/prize-draw-realtime.controller';
import {
  PRIZE_DRAW_NOTIFICATION_QUEUE,
  PrizeDrawNotificationJobsService,
} from './prize-draw/prize-draw-notification-jobs.service';
import { PrizeDrawNotificationJobsProcessor } from './prize-draw/prize-draw-notification-jobs.processor';

const useInMemoryTestInfra = process.env.BACKEND_E2E_IN_MEMORY_INFRA === 'true';
const backendQueueNames = [
  MCP_ADMIN_MAINTENANCE_QUEUE,
  AUDIT_LOG_RETENTION_QUEUE,
  'weather',
  EVENT_INFORMATION_QUEUE,
  EVENT_SCHEDULE_QUEUE,
  EVENT_MANUAL_NOTIFICATION_QUEUE,
  DASHBOARD_INSIGHTS_QUEUE,
  PUBLIC_PLATFORM_STATS_QUEUE,
  MAJOR_EVENT_RECEIPTS_QUEUE,
  CALENDAR_FEED_MAINTENANCE_QUEUE,
  PUBLICATION_QUEUE,
  CERTIFICATE_NOTIFICATION_QUEUE,
  CERTIFICATE_ISSUANCE_QUEUE,
  ONLINE_ATTENDANCE_NOTIFICATION_QUEUE,
  LGPD_STORAGE_CLEANUP_QUEUE,
  PRIZE_DRAW_NOTIFICATION_QUEUE,
];
const queueImports = useInMemoryTestInfra
  ? []
  : [
      BullModule.forRoot({
        connection: getRedisConnectionOptions(),
        prefix: process.env.BACKEND_E2E_QUEUE_PREFIX,
      }),
      BullModule.registerQueue({ name: AUDIT_LOG_RETENTION_QUEUE }),
      BullModule.registerQueue({ name: MCP_ADMIN_MAINTENANCE_QUEUE }),
      BullModule.registerQueue({ name: EVENT_INFORMATION_QUEUE }, { name: EVENT_SCHEDULE_QUEUE }),
      BullModule.registerQueue({
        name: 'weather',
      }),
      BullModule.registerQueue({
        name: DASHBOARD_INSIGHTS_QUEUE,
      }),
      BullModule.registerQueue({ name: EVENT_MANUAL_NOTIFICATION_QUEUE }),
      BullModule.registerQueue({
        name: PUBLIC_PLATFORM_STATS_QUEUE,
      }),
      BullModule.registerQueue({
        name: MAJOR_EVENT_RECEIPTS_QUEUE,
      }),
      BullModule.registerQueue({
        name: CALENDAR_FEED_MAINTENANCE_QUEUE,
      }),
      BullModule.registerQueue({
        name: PUBLICATION_QUEUE,
      }),
      BullModule.registerQueue({ name: CERTIFICATE_ISSUANCE_QUEUE }),
      BullModule.registerQueue({
        name: CERTIFICATE_NOTIFICATION_QUEUE,
      }),
      BullModule.registerQueue({
        name: ONLINE_ATTENDANCE_NOTIFICATION_QUEUE,
      }),
      BullModule.registerQueue({
        name: LGPD_STORAGE_CLEANUP_QUEUE,
      }),
      BullModule.registerQueue({
        name: PRIZE_DRAW_NOTIFICATION_QUEUE,
      }),
    ];
const queueProviders = useInMemoryTestInfra ? createNoopQueueProviders(backendQueueNames) : [];
const queueProcessorProviders = useInMemoryTestInfra
  ? []
  : [
      McpAdminMaintenanceProcessor,
      AuditLogRetentionProcessor,
      CalendarFeedMaintenanceProcessor,
      PublicationProcessor,
      MajorEventReceiptsProcessor,
      WeatherProcessor,
      CertificateNotificationJobsProcessor,
      CertificateIssuanceJobsProcessor,
      OnlineAttendanceNotificationJobsProcessor,
      EventInformationProcessor,
      EventScheduleProcessor,
      EventManualNotificationProcessor,
      LgpdStorageCleanupProcessor,
      PrizeDrawNotificationJobsProcessor,
    ];
const schedulerProviders = useInMemoryTestInfra
  ? []
  : [
      McpAdminMaintenanceScheduler,
      AuditLogRetentionScheduler,
      CalendarFeedMaintenanceScheduler,
      PublicationScheduler,
      EventFormsScheduler,
      WeatherSchedulerService,
      OnlineAttendanceNotificationScheduler,
    ];

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateBackendEnvironment,
    }),
    PrismaModule,
    AuthModule,
    ...queueImports,
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: ApolloDriver,
      imports: [AuthModule],
      inject: [KeycloakAuthService],
      useFactory: (keycloakAuthService: KeycloakAuthService) => ({
        autoSchemaFile: true,
        fieldResolverEnhancers: ['interceptors'],
        sortSchema: true,
        path: '/graphql',
        useGlobalPrefix: true,
        playground: false,
        allowBatchedHttpRequests: false,
        introspection: true,
        plugins: [
          createGraphqlResourceLimitsPlugin(),
          ApolloServerPluginLandingPageLocalDefault({
            embed: {
              endpointIsEditable: false,
              runTelemetry: false,
              initialState: {
                pollForSchemaUpdates: true,
              },
            },
            includeCookies: true,
          }),
          createIntrospectionAuthPlugin({
            keycloakAuthService,
            production: process.env.NODE_ENV === 'production',
          }),
        ],
        context: ({ req, res }: { req: Request; res: Response }) => ({ req, res }),
      }),
    }),
    AnalyticsModule,
  ],
  controllers: [
    McpUserTransportController,
    McpUserMetadataController,
    McpUserConnectionController,
    McpUserWriteController,
    McpAdminController,
    AdminMcpOperationsController,
    McpAdminArtifactController,
    McpAdminTransportController,
    McpAdminMetadataController,
    McpAdminRealtimeController,
    CertificatePreviewController,
    CertificatePdfValidationController,
    AppController,
    HealthController,
    AccountMergeController,
    LgpdController,
    CurrentUserRealtimeEventsController,
    CurrentUserAttendanceCollectionController,
    CalendarController,
    AccountProfileUpdateController,
    EventAttendancesController,
    AttendanceAnalyticsController,
    SubscriptionBadgeExportController,
    EventFormsController,
    MajorEventReceiptsController,
    TicketPurchasesController,
    CurrentUserTicketRealtimeController,
    AdminTicketRealtimeController,
    NovuNotificationsController,
    PrivacyController,
    TrackingController,
    TotpController,
    VotingIntegrationController,
    CurrentUserCertificatesDownloadController,
    SportsRealtimeController,
    SportsPlayerApplicationRealtimeController,
    SportsTeamLogoController,
    PublicSportsTeamLogoController,
    SportsTeamRepresentativeLogoController,
    SportsMatchOverlayController,
    PrizeDrawRealtimeController,
    RealtimeInvalidationController,
    ContentReviewRealtimeController,
    DataTransferController,
  ],
  providers: [
    EventTreeTransferAdapter,
    SportsDataTransferAdapter,
    ConfigurationTransferAdapter,
    PersonTransferMatcherService,
    ParticipationTransferAdapter,
    TicketPurchaseTransferAdapter,
    EventTicketTransferAdapter,
    TransferKeyAllocations,
    DataTransferJournalService,
    DataTransferRecoveryService,
    {
      provide: DATA_TRANSFER_ADAPTERS,
      useFactory: (
        eventTree: EventTreeTransferAdapter,
        sports: SportsDataTransferAdapter,
        participation: ParticipationTransferAdapter,
        configuration: ConfigurationTransferAdapter,
        purchases: TicketPurchaseTransferAdapter,
        tickets: EventTicketTransferAdapter,
      ) => [eventTree, sports, participation, configuration, purchases, tickets],
      inject: [
        EventTreeTransferAdapter,
        SportsDataTransferAdapter,
        ParticipationTransferAdapter,
        ConfigurationTransferAdapter,
        TicketPurchaseTransferAdapter,
        EventTicketTransferAdapter,
      ],
    },
    DataTransferService,
    TicketsResolver,
    TicketIssuanceService,
    TicketEligibilityService,
    TicketTransferService,
    TicketRealtimeService,
    TicketNotificationOutboxService,
    TicketTransferResolutionService,
    TicketTransferRetentionService,
    TicketPurchaseCatalogService,
    TicketPurchasesService,
    TicketPurchaseRetentionService,
    TicketPurchasesResolver,
    TicketSubscriptionSyncService,
    HealthService,
    NovuNotificationsService,
    NovuWebPushService,
    BackendFeatureFlagService,
    EventAudienceService,
    CurrentUserParticipationEventsResolver,
    AudienceInvitationService,
    EventAudienceFieldsResolver,
    EventGroupAudienceFieldsResolver,
    MajorEventAudienceFieldsResolver,
    OnlineAttendanceNotificationJobsService,
    AccountMergeService,
    LgpdService,
    LgpdStorageCleanupService,
    MajorEventsResolver,
    PublicMajorEventsResolver,
    EventGroupsResolver,
    PlacePresetsResolver,
    EventsResolver,
    EventSubscriberInformationResolver,
    EventPreparationResolver,
    EventManualNotificationResolver,
    EventDraftsResolver,
    EventDraftsService,
    EventPostCommitEffectsService,
    PublicEventsResolver,
    PublicMapEventLocationResolver,
    EventSitemapResolver,
    EventSitemapService,
    ServerVersionResolver,
    PublicPlatformStatsResolver,
    UsersResolver,
    PeopleResolver,
    LecturerProfilesResolver,
    ContentReviewResolver,
    ContentReviewInvalidationService,
    ReviewerAccessService,
    ContentReviewNotifications,
    PermissionManagementResolver,
    PermissionManagementService,
    AuditLogResolver,
    AuditLogService,
    CalendarResolver,
    CalendarService,
    PublicationResolver,
    PublicationService,
    EventContextResolver,
    EventContextService,
    PublicationTransitionService,
    PublicationPreviewService,
    PublicationJobsService,
    PublicationSearchSyncService,
    PublicationStateWriterService,
    PublicationTargetService,
    PublicationPreviewContentService,
    CurrentUserContextService,
    CurrentUserEventMapperService,
    CurrentUserPublicEventService,
    CurrentUserEventSubscriptionService,
    CurrentUserMajorEventSubscriptionService,
    CurrentUserSubscriptionFeedService,
    CurrentUserDefaultRedirectService,
    CurrentUserMyDayService,
    CurrentUserCertificatesResolver,
    CurrentUserCertificateSelectionResolver,
    CurrentUserCertificateParticipationResolver,
    CurrentUserProfileResolver,
    CurrentUserMajorEventSubscriptionsResolver,
    CurrentUserEventSubscriptionsResolver,
    CurrentUserEventAttendanceResolver,
    CurrentUserAttendanceCollectionResolver,
    CurrentUserOnlineAttendanceRealtimeService,
    CurrentUserSubscriptionFeedResolver,
    CurrentUserDefaultRedirectResolver,
    CurrentUserMyDayResolver,
    ScheduleRecoveryResolver,
    ScheduleImpactResolver,
    EventCancellationResolver,
    SportsTournamentMutationsResolver,
    SportsTeamMutationsResolver,
    SportsMatchAdminMutationsResolver,
    SportsLifecycleMutationsResolver,
    SportsReviewMutationsResolver,
    SportsDuplicationMutationsResolver,
    SportsParticipantMutationsResolver,
    SportsPlayerApplicationAdminReadResolver,
    SportsPlayerApplicationCurrentUserReadResolver,
    SportsAdminReadResolver,
    SportsPublicReadResolver,
    SportsCurrentUserReadResolver,
    SportsAutoroutingResolver,
    SportsAdminService,
    SportsAccessService,
    SportsIdentityProtectionService,
    SportsPaymentService,
    SportsPlayerApplicationService,
    SportsPlayerApplicationReadService,
    SportsPlayerApplicationRealtimeService,
    SportsTeamChangeService,
    SportsMatchRosterService,
    SportsBracketAdvancementService,
    SportsBracketService,
    SportsStandingsService,
    SportsMatchOperationService,
    SportsRealtimeService,
    SportsMutationEventsService,
    SportsBackingResourceLifecycleService,
    SportsAutoroutingService,
    SportsDuplicationService,
    SportsTeamDuplicationService,
    SportsReadService,
    SportsTeamLogoService,
    SportsMatchOverlayService,
    PrizeDrawResolver,
    PrizeDrawService,
    PrizeDrawEligibilityService,
    PrizeDrawRealtimeService,
    PrizeDrawNotificationJobsService,
    DashboardInsightsResolver,
    DashboardInsightsService,
    PublicPlatformStatsService,
    AttendanceCategoryService,
    AttendanceAnalyticsService,
    AttendanceAnalyticsResolver,
    EventSubscriptionSyncService,
    EventSubscriptionCountersService,
    EventAttendanceCollectorsResolver,
    EventAttendanceCsvImportResolver,
    EventAttendancesMutationsResolver,
    EventAttendancesQueriesResolver,
    MajorEventSubscriptionCsvImportResolver,
    EventSubscriptionsResolver,
    EventInterestsResolver,
    EventInterestsService,
    SubscriptionBadgeExportService,
    EventFormsResolver,
    EventFormEditorService,
    EventFormImagesService,
    EventFormListingsService,
    EventFormsService,
    EventFormNotificationService,
    EventFormPublicationWorkflowService,
    EventFormResponsesService,
    EventFormResultEventsService,
    RealtimeFingerprintService,
    RealtimeInvalidationService,
    SseReplayService,
    EventFormResultsAccessService,
    EventLecturersResolver,
    MergeCandidatesResolver,
    MergeCandidateOperationsService,
    TypesenseSearchService,
    S3Service,
    MajorEventReceiptsResolver,
    MajorEventReceiptsService,
    ReceiptAdminQueueService,
    ReceiptQueueMapper,
    ReceiptSubscriptionSyncService,
    ReceiptUploadService,
    ReceiptValidationService,
    ReceiptAnalysisService,
    AccountManagerPrivacySyncService,
    AccountManagerTotpService,
    AccountManagerGrpcClient,
    CertificatesResolver,
    WeatherResolver,
    CertificateTargetsService,
    CertificateValidationService,
    CertificateConfigsService,
    CertificateCsvImportResolver,
    CertificateDownloadService,
    CertificateTemplateRegistryService,
    CertificateEligibilityService,
    CertificateSportsEligibility,
    CertificateIssuingService,
    CertificateIssuanceJobsService,
    CertificateManualRecipientsService,
    CertificateNotificationJobsService,
    LegacyRepeatableJobsMigrationService,
    PublicCertificateValidationService,
    PublicCertificateVerificationResolver,
    PublicCertificateVerificationService,
    CertificatePreviewCache,
    CertificatePreviewService,
    CertificatePreviewWorker,
    WeatherService,
    FrozenResourceService,
    VotingIntegrationService,
    TurnstileService,
    McpUserConfig,
    McpUserAuthGuard,
    UserMcpGraphqlBridge,
    UserMcpRestOperations,
    McpUserConnectionKeys,
    McpUserToolServer,
    McpUserWriteSessionGuard,
    UserMcpWriteService,
    UserMcpWriteBridge,
    UserMcpRestWrites,
    McpReadResults,
    McpReadUploads,
    CertificatePdfVerificationService,
    CurrentUserCertificateArchiveService,
    McpAdminConfig,
    AdminMcpGraphqlBridge,
    AdminMcpRestOperations,
    AdminMcpCommandService,
    AdminMcpScopePolicy,
    AdminMcpOperationTools,
    McpAdminFileArtifactService,
    McpAdminArtifactTools,
    McpAdminAccessService,
    McpAdminAuthGuard,
    McpAdminSessionGuard,
    McpAdminOperationLogService,
    McpAdminOperationInterceptor,
    McpAdminInvalidationService,
    McpAdminReadService,
    McpAdminWorkspaceReadService,
    McpAdminProposalsService,
    McpAdminToolServer,
    McpAdminMaintenanceService,
    McpAdminAdvisoryLockService,
    RateLimitGuard,
    RateLimitService,
    redisProvider,
    realtimeRedisProvider,
    ...queueProviders,
    ...queueProcessorProviders,
    ...schedulerProviders,
    {
      provide: APP_GUARD,
      useClass: KeycloakScopeGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: EventAudienceInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: SseConnectionInterceptor,
    },
  ],
})
export class AppModule {}
