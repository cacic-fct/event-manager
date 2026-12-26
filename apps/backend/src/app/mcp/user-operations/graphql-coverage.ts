// Administrative root queries excluded from the public and personal MCP catalog.
export const USER_MCP_ADMINISTRATIVE_QUERIES = [
  'previewEventCancellation',
  'previewEventImpact',
  'previewGroupImpact',
  // UsageReportResolver
  'usageReport',
  'usageDashboards',
  // AuditLogResolver
  'auditLogEntries',
  'auditLogExplorer',
  // PermissionManagementResolver
  'permissionRoles',
  'permissionGroups',
  'permissionScopeTargets',
  // CalendarResolver
  'currentUserAdminCalendarFeedSettings',
  'superAdminCalendarFeedSettings',
  // CertificatesResolver
  'certificateIssuableEvents',
  'certificateIssuableEventGroups',
  'certificateIssuableMajorEvents',
  'certificateTemplates',
  'certificateFolders',
  'certificateFolder',
  'certificateConfigs',
  'certificateConfig',
  'certificates',
  'certificatePage',
  'downloadCertificate',
  'certificateManualRecipients',
  'certificateIssuanceRuns',
  // ContentReviewResolver
  'contentReviews',
  // DashboardInsightsResolver
  'workspaceDashboardInsights',
  // EventContextResolver
  'adminEventContextPage',
  // EventFormsResolver
  'eventForms',
  'eventForm',
  'eventFormResults',
  'eventFormDrafts',
  'eventFormPreviousSubscriberCount',
  // EventGroupsResolver
  'eventGroups',
  'eventGroup',
  // EventAttendanceCollectorsResolver
  'eventAttendanceCollectors',
  // AttendanceAnalyticsResolver
  'eventAttendanceAnalytics',
  'attendanceReviewEventSummaries',
  // EventAttendancesQueriesResolver
  'eventAttendances',
  'eventAttendanceCount',
  'eventAttendanceScannerFeed',
  'eventAttendanceOralRoster',
  'offlineEventAttendanceSubmissions',
  'majorEventUserAttendances',
  'majorEventUserAttendanceCount',
  'eventAttendance',
  // EventDraftsResolver
  'eventDrafts',
  // EventPreparationResolver
  'eventPreparation',
  // EventSubscriberInformationResolver
  'eventSubscriberInformation',
  // EventLecturersResolver
  'eventLecturers',
  'eventLecturer',
  // EventsResolver
  'events',
  'event',
  // EventSubscriptionsResolver
  'workspaceEventSubscriptions',
  'workspaceEventSubscriptionCount',
  'workspaceMajorEventSubscriptions',
  'workspaceMajorEventSubscriptionEvents',
  'workspaceMajorEventSubscriptionCount',
  'workspaceMajorEventSubscription',
  // EventInterestsResolver
  'eventInterests',
  'eventInterestCount',
  // MajorEventReceiptsResolver
  'adminReceiptPendingValidationCount',
  'adminReceiptValidationQueue',
  'adminReceiptOcrText',
  // MajorEventsResolver
  'majorEvents',
  'majorEvent',
  // LecturerProfilesResolver
  'lecturerProfile',
  // MergeCandidatesResolver
  'mergeCandidates',
  'mergeCandidateCount',
  'mergeCandidate',
  // PeopleResolver
  'people',
  'relatedPeople',
  'person',
  'personLinkedDataSummary',
  'personLinkedResources',
  // PlacePresetsResolver
  'placePresets',
  'placePreset',
  // PrizeDrawResolver
  'prizeDraws',
  'prizeDraw',
  'prizeDrawEligibleEntries',
  'prizeDrawWinnerContact',
  // PublicationResolver
  'publicationWorkspace',
  'publicationPreview',
  // SportsPlayerApplicationAdminReadResolver
  'adminSportsPlayerApplicationQueue',
  'adminSportsPlayerApplication',
  // SportsAdminReadResolver
  'adminSportsTournamentList',
  'adminSportsTournamentRead',
  'adminSportsCategoryRead',
  'adminSportsTeamRead',
  'adminSportsRegistrationRead',
  'adminSportsMatchReviewRead',
  'adminSportsMatchActionReviewQueue',
  // TicketsResolver
  'adminTicketConfigs',
  'adminTicketEligibilityWarnings',
  'adminEventTickets',
  'adminTicketHistory',
  // UsersResolver
  'user',
  'users',
] as const;
