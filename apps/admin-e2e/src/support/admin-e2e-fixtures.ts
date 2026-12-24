import type { Page } from '@playwright/test';

type AdminE2EUser = Record<string, unknown>;
type AdminE2EDashboardInsights = Record<string, unknown>;
type AdminE2ENamedFixture = Record<string, unknown> & {
  id: string;
  name: string;
};
type AdminE2EEventFixture = AdminE2ENamedFixture & {
  eventGroupId: string | null;
  majorEventId: string | null;
  startDate: string;
  endDate: string;
  createdAt: string;
  majorEvent: AdminE2ENamedFixture | null;
  eventGroup: AdminE2ENamedFixture | null;
};
type AdminE2EEventFormFixture = AdminE2ENamedFixture & {
  links: Record<string, unknown>[];
  elementsJson: string;
};
type AdminE2EGraphqlState = {
  offlineEventAttendanceSubmission: Record<string, unknown> | null;
  permissionGrants: Record<string, unknown>[];
  permissionRoles: Record<string, unknown>[];
  permissionGroups: Record<string, unknown>[];
};
type AdminE2EDashboardInsightsSource = AdminE2EDashboardInsights | (() => AdminE2EDashboardInsights);

const relativeIsoDate = (daysFromNow: number, hours = 12, minutes = 0): string => {
  const date = new Date();
  date.setDate(date.getDate() + daysFromNow);
  date.setHours(hours, minutes, 0, 0);
  return date.toISOString();
};

export function adminSportsTournamentListFixture(overrides: Record<string, unknown> = {}) {
  return {
    tournament: {
      id: 'tournament-1',
      majorEventId: 'major-event-1',
      status: 'PUBLISHED',
      scoringMode: 'BY_CATEGORY',
      selfSubscriptionEnabled: true,
      selfSubscriptionAllowNoTeam: false,
      selfSubscriptionAllowNoCategory: false,
      allowPlayerMultipleTeams: false,
      revision: 3,
      finishedAt: null,
    },
    majorEvent: {
      id: 'major-event-1',
      name: 'Semana da Computação',
      emoji: '🏆',
      startDate: relativeIsoDate(1),
      endDate: relativeIsoDate(7, 22),
      isPaymentRequired: false,
    },
    categoryCount: 2,
    teamCount: 8,
    pendingApplicationCount: 2,
    pendingReviewCount: 1,
    ...overrides,
  };
}

export function adminSportsTournamentReadFixture(overrides: Record<string, unknown> = {}) {
  const summary = adminSportsTournamentListFixture();
  return {
    tournament: {
      ...summary.tournament,
      registrationStartDate: null,
      registrationEndDate: null,
      allowPlayerMultipleTeams: false,
      shouldIssueCertificate: true,
      majorEvent: {
        ...summary.majorEvent,
        subscriptionStartDate: null,
        subscriptionEndDate: null,
        requiresImageLicenseAgreement: false,
        majorEventPrices: [],
      },
    },
    categories: [],
    teams: [],
    scoreEntries: [],
    venues: [],
    officials: [],
    teamSummaries: [],
    ...overrides,
  };
}

export const adminE2EReadPermissions = [
  'event#read',
  'major-event#read',
  'event-form#read',
  'event-form#results',
  'event-form#export',
  'event-lecturer#read',
  'event-attendance-collector#read',
  'event-group#read',
  'event-attendance#read',
  'subscription#read',
  'certificate#read',
  'certificate-config#read',
  'place-preset#read',
  'permission-grant#read',
  'person#read',
];

export const adminE2ECriticalFlowPermissions = [
  ...adminE2EReadPermissions,
  'event#create',
  'event#update',
  'event-group#create',
  'event-group#update',
  'major-event#create',
  'major-event#update',
  'event-form#create',
  'event-form#update',
  'event-form#delete',
  'event-form#publish',
  'event-form#results',
  'event-form#export',
  'subscription#create',
  'subscription#update',
  'subscription#import',
  'event-attendance#collect',
  'event-attendance#import',
  'event-attendance#update',
  'event-attendance#delete',
  'permission-grant#create',
  'permission-grant#update',
  'permission-grant#delete',
  'person#update',
];

export async function preventSilentSso(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.sessionStorage.setItem('cacic-eventos:silent-sso-attempted', 'true');
    window.localStorage.setItem('cacic.cookieBanner.enabled', 'false');
  });
}

export async function mockAdminApi(
  page: Page,
  options: {
    user: AdminE2EUser | null;
    dashboardInsights?: AdminE2EDashboardInsightsSource;
    permissions?: string[];
    onLoginRedirect?: (url: URL) => void;
    onPasswordLogin?: (body: Record<string, unknown>) => void;
  },
): Promise<void> {
  let currentUser = options.user;
  const permissions = options.permissions ?? adminE2EReadPermissions;
  const graphqlState: AdminE2EGraphqlState = {
    offlineEventAttendanceSubmission: createAdminE2EOfflineEventAttendanceSubmission(),
    permissionGrants: [createAdminE2EPermissionGrant()],
    permissionRoles: [createAdminE2EPermissionRole()],
    permissionGroups: [],
  };

  await page.route('https://unleash.cacic.com.br/api/frontend/**', (route) =>
    route.fulfill({
      status: 304,
      body: '',
    }),
  );

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());

    if (url.pathname === '/api/auth/me') {
      await route.fulfill({
        status: currentUser ? 200 : 403,
        contentType: 'application/json',
        body: JSON.stringify(currentUser ?? { message: 'User is not authenticated.' }),
      });
      return;
    }

    if (url.pathname === '/api/auth/login/redirect') {
      options.onLoginRedirect?.(url);
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><title>Auth redirect captured</title>',
      });
      return;
    }

    if (url.pathname === '/api/auth/password-login') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      options.onPasswordLogin?.(body);
      currentUser = authenticatedAdminUserFixture({
        email: typeof body['email'] === 'string' ? body['email'] : 'aluno@unesp.br',
      });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: currentUser,
          expiresAt: Date.now() + 300_000,
          sessionExpiresAt: Date.now() + 600_000,
        }),
      });
      return;
    }

    if (url.pathname === '/api/auth/permissions/evaluate') {
      await route.fulfill({
        status: currentUser ? 200 : 401,
        contentType: 'application/json',
        body: JSON.stringify({ permissions: currentUser ? permissions : [] }),
      });
      return;
    }

    if (url.pathname === '/api/graphql') {
      const requestBody = route.request().postDataJSON() as unknown;
      const query = graphqlQuery(requestBody);

      if (query.includes('offlineEventAttendanceSubmissions')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            data: {
              offlineEventAttendanceSubmissions: graphqlState.offlineEventAttendanceSubmission
                ? [graphqlState.offlineEventAttendanceSubmission]
                : [],
            },
          }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: graphqlData(requestBody, options.dashboardInsights, graphqlState),
        }),
      });
      return;
    }

    await route.fulfill({
      status: 204,
      body: '',
    });
  });
}

export function authenticatedAdminUserFixture(overrides: Partial<AdminE2EUser> = {}): AdminE2EUser {
  return {
    realm_access: {
      roles: [],
    },
    sub: 'admin-1',
    preferredUsername: 'admin',
    email: 'admin@example.edu',
    roles: [],
    permissions: adminE2EReadPermissions,
    scopes: ['openid'],
    claims: {
      exp: Math.floor(Date.now() / 1000) + 3600,
      is_onboarded: true,
      name: 'Admin Teste',
      email: 'admin@example.edu',
      picture: null,
    },
    ...overrides,
  };
}

export function createAdminE2EDashboardInsights(
  overrides: Partial<AdminE2EDashboardInsights> = {},
): AdminE2EDashboardInsights {
  const now = new Date();
  const startsAt = new Date(now);
  startsAt.setHours(10, 0, 0, 0);
  const endsAt = new Date(now);
  endsAt.setHours(12, 0, 0, 0);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(14, 0, 0, 0);

  return {
    generatedAt: now.toISOString(),
    summary: {
      eventsCount: 2,
      eventGroupsCount: 1,
      majorEventsCount: 1,
    },
    suggestions: [
      {
        action: 'CREATE_EVENT',
        label: 'Novo evento',
        targetId: null,
      },
      {
        action: 'CREATE_EVENT_GROUP',
        label: 'Novo grupo de eventos',
        targetId: null,
      },
      {
        action: 'CREATE_MAJOR_EVENT',
        label: 'Novo grande evento',
        targetId: null,
      },
    ],
    calendarEvents: [
      {
        id: 'event-1',
        name: 'Credenciamento',
        emoji: '📋',
        type: 'OTHER',
        startDate: startsAt.toISOString(),
        endDate: endsAt.toISOString(),
        locationDescription: 'Auditório principal',
        majorEventName: 'Semana da Computação',
        eventGroupName: null,
        attendancesCount: 7,
        subscriptionsCount: 25,
        allowSubscription: true,
        subscriptionStartDate: null,
        subscriptionEndDate: null,
        slots: 40,
        shouldCollectAttendance: true,
        canCollectAttendanceNow: true,
      },
      {
        id: 'event-2',
        name: 'Palestra de encerramento',
        emoji: '🎤',
        type: 'PALESTRA',
        startDate: tomorrow.toISOString(),
        endDate: tomorrow.toISOString(),
        locationDescription: 'Sala 2',
        majorEventName: 'Semana da Computação',
        eventGroupName: null,
        attendancesCount: 0,
        subscriptionsCount: 42,
        allowSubscription: true,
        subscriptionStartDate: null,
        subscriptionEndDate: null,
        slots: 50,
        shouldCollectAttendance: true,
        canCollectAttendanceNow: false,
      },
    ],
    weatherAlerts: [],
    pendingCertificates: [
      {
        targetType: 'EVENT',
        targetId: 'event-1',
        title: 'Credenciamento',
        subtitle: 'Certificado de participante',
        finishedAt: endsAt.toISOString(),
      },
    ],
    pendingProfileReviewsCount: 0,
    pendingMaterialReviewsCount: 0,
    pendingReceiptValidationsCount: 3,
    pendingReceiptMajorEvents: [
      {
        majorEventId: 'major-event-1',
        name: 'Semana da Computação',
        emoji: '🎪',
        startDate: startsAt.toISOString(),
        endDate: tomorrow.toISOString(),
        pendingCount: 3,
      },
    ],
    pendingOfflineAttendancesCount: 2,
    pendingOfflineAttendanceEvents: [
      {
        eventId: 'event-1',
        name: 'Credenciamento',
        emoji: '📋',
        startDate: startsAt.toISOString(),
        endDate: endsAt.toISOString(),
        pendingCount: 2,
      },
    ],
    sportsTournaments: [],
    sportsMatches: [],
    inconsistencies: [
      {
        type: 'EVENT_WITHOUT_PLACE',
        action: 'OPEN_EVENT',
        targetId: 'event-1',
        severity: 'CRITICAL',
        title: 'Evento sem local',
        description: 'Defina um local antes de divulgar a atividade.',
        eventId: 'event-1',
        relatedEventId: null,
        personId: null,
      },
    ],
    duplicatePeopleCount: 4,
    ...overrides,
  };
}

export function createAdminE2EMajorEvent(overrides: Record<string, unknown> = {}): AdminE2ENamedFixture {
  return {
    id: 'major-event-1',
    name: 'Semana da Computação',
    emoji: '🎪',
    interestEnabled: true,
    attendanceEligibility: 'APPROVED_REGISTRATIONS_ONLY',
    startDate: relativeIsoDate(-2, 12),
    endDate: relativeIsoDate(2, 21),
    description: 'Grande evento de tecnologia.',
    subscriptionStartDate: null,
    subscriptionEndDate: null,
    requiresImageLicenseAgreement: true,
    maxCoursesPerAttendee: null,
    maxLecturesPerAttendee: null,
    maxUncategorizedPerAttendee: null,
    rankedSubscriptionEnabled: false,
    buttonText: null,
    buttonLink: null,
    contactInfo: null,
    contactType: null,
    isPaymentRequired: true,
    shouldIssueCertificateForNonPayingAttendees: false,
    shouldIssueCertificateForNonSubscribedAttendees: false,
    additionalPaymentInfo: null,
    paymentInfo: null,
    majorEventPrices: [
      {
        id: 'price-1',
        type: 'SINGLE',
        tiers: [{ id: 'price-tier-1', name: 'Aluno', value: 4000 }],
      },
    ],
    publicationState: 'PUBLISHED',
    scheduledPublishAt: null,
    publishedAt: relativeIsoDate(-7, 12),
    unpublishedAt: null,
    deletedAt: null,
    createdAt: relativeIsoDate(-14, 12),
    createdById: 'admin-1',
    updatedAt: relativeIsoDate(-1, 12),
    updatedById: 'admin-1',
    ...overrides,
  };
}

export function createAdminE2EEventGroup(overrides: Record<string, unknown> = {}): AdminE2ENamedFixture {
  return {
    id: 'event-group-1',
    name: 'Trilha de Minicursos',
    emoji: '🎓',
    interestEnabled: true,
    attendanceEligibility: null,
    requiresImageLicenseAgreement: false,
    shouldIssueCertificate: true,
    shouldIssueCertificateForNonPayingAttendees: false,
    shouldIssueCertificateForNonSubscribedAttendees: false,
    shouldIssueCertificateForEachEvent: true,
    shouldIssuePartialCertificate: true,
    deletedAt: null,
    createdAt: '2026-05-01T12:00:00.000Z',
    createdById: 'admin-1',
    updatedAt: '2026-05-01T12:00:00.000Z',
    updatedById: 'admin-1',
    ...overrides,
  };
}

export function createAdminE2EEvent(overrides: Record<string, unknown> = {}): AdminE2EEventFixture {
  const majorEvent = createAdminE2EMajorEvent();
  const eventGroup = createAdminE2EEventGroup();

  return {
    id: 'event-1',
    name: 'Oficina de Angular',
    creditMinutes: 120,
    startDate: relativeIsoDate(-1, 17),
    endDate: relativeIsoDate(-1, 19),
    emoji: '💻',
    type: 'MINICURSO',
    description: 'Atividade prática.',
    shortDescription: 'Angular no painel admin.',
    latitude: -22.1211,
    longitude: -51.4086,
    locationDescription: 'Laboratório 1',
    majorEventId: majorEvent.id,
    majorEvent,
    eventGroupId: eventGroup.id,
    eventGroup,
    allowSubscription: true,
    interestEnabled: true,
    attendanceEligibility: null,
    requiresImageLicenseAgreement: false,
    subscriptionStartDate: null,
    subscriptionEndDate: null,
    slots: 30,
    autoSubscribe: false,
    shouldIssueCertificate: true,
    shouldIssueCertificateForNonPayingAttendees: false,
    shouldIssueCertificateForNonSubscribedAttendees: false,
    shouldCollectAttendance: true,
    isOnlineAttendanceAllowed: true,
    shouldProvideSubscriberListToLecturer: false,
    onlineAttendanceCode: 'A8C2',
    onlineAttendanceStartDate: null,
    onlineAttendanceEndDate: null,
    isPubliclyListed: true,
    publicationState: 'PUBLISHED',
    scheduledPublishAt: null,
    publishedAt: relativeIsoDate(-7, 12),
    unpublishedAt: null,
    youtubeCode: null,
    buttonText: null,
    buttonLink: null,
    deletedAt: null,
    createdAt: relativeIsoDate(-14, 12),
    createdById: 'admin-1',
    updatedAt: relativeIsoDate(-1, 12),
    updatedById: 'admin-1',
    ...overrides,
  };
}

export function createAdminE2EPerson(overrides: Record<string, unknown> = {}): AdminE2ENamedFixture {
  return {
    id: 'person-1',
    name: 'Ada Lovelace',
    email: 'ada@example.edu',
    secondaryEmails: [],
    phone: null,
    identityDocument: '12345678900',
    academicId: 'RA123',
    userId: null,
    user: null,
    mergedIntoId: null,
    externalRef: null,
    deletedAt: null,
    createdAt: '2026-05-01T12:00:00.000Z',
    createdById: 'admin-1',
    updatedAt: '2026-05-01T12:00:00.000Z',
    updatedById: 'admin-1',
    lecturerProfile: null,
    ...overrides,
  };
}

export function createAdminE2ELinkedPerson(overrides: Record<string, unknown> = {}): AdminE2ENamedFixture {
  return createAdminE2EPerson({
    userId: 'user-1',
    user: {
      id: 'user-1',
      name: 'Ada Lovelace',
      email: 'ada@example.edu',
      role: 'access',
    },
    ...overrides,
  });
}

export function createAdminE2EPermissionGrant(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'grant-1',
    userId: 'user-1',
    personId: 'person-1',
    permission: 'event#read',
    scope: 'GLOBAL',
    eventId: null,
    majorEventId: null,
    eventGroupId: null,
    targetLabel: null,
    validFrom: null,
    validUntil: null,
    createdAt: '2026-05-20T12:00:00.000Z',
    createdById: 'admin-1',
    updatedAt: '2026-05-20T12:00:00.000Z',
    updatedById: 'admin-1',
    ...overrides,
  };
}

export function createAdminE2EPermissionRole(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'role-1',
    systemKey: null,
    name: 'Operação de credenciamento',
    description: 'Gerencia inscrições e presenças no evento.',
    emoji: '🎟️',
    isSystem: false,
    isExternal: false,
    assignable: true,
    version: 1,
    permissions: ['event#read'],
    inheritedPermissions: [],
    parentRoleIds: [],
    directPeopleCount: 1,
    groupPeopleCount: 0,
    archivedAt: null,
    updatedAt: relativeIsoDate(-90, 12),
    assignments: [
      {
        id: 'assignment-1',
        personId: 'person-1',
        groupId: null,
        subjectName: 'Ada Lovelace',
        subjectHasLinkedUser: true,
        validFrom: null,
        validUntil: null,
        unlimited: true,
        archivedAt: null,
        scopes: [
          {
            id: 'scope-1',
            scope: 'MAJOR_EVENT',
            eventId: null,
            majorEventId: 'major-event-1',
            eventGroupId: null,
            targetLabel: 'Semana da Computação',
            validFrom: null,
            validUntil: null,
            unlimited: true,
            archivedAt: null,
          },
        ],
      },
    ],
    ...overrides,
  };
}

export function createAdminE2EEventSubscription(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const event = createAdminE2EEvent();
  const person = createAdminE2EPerson();

  return {
    id: 'event-subscription-1',
    eventId: event.id,
    event,
    personId: person.id,
    person,
    eventGroupSubscriptionId: null,
    majorEventSubscriptionId: null,
    createdAt: '2026-05-21T12:00:00.000Z',
    createdById: 'admin-1',
    createdByMethod: 'ADMIN_DASHBOARD',
    isLecturerSubscription: false,
    ...overrides,
  };
}

export function createAdminE2EMajorEventSubscription(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const majorEvent = createAdminE2EMajorEvent();
  const event = createAdminE2EEvent();
  const person = createAdminE2EPerson();

  return {
    id: 'major-event-subscription-1',
    majorEventId: majorEvent.id,
    majorEvent,
    personId: person.id,
    person,
    subscriptionStatus: 'CONFIRMED',
    amountPaid: 4000,
    paymentDate: relativeIsoDate(-2, 12),
    paymentTier: 'Aluno',
    createdAt: '2026-05-20T12:00:00.000Z',
    createdById: 'admin-1',
    createdByMethod: 'ADMIN_DASHBOARD',
    imageLicenseAgreementAccepted: false,
    events: [
      {
        eventId: event.id,
        eventName: event.name,
        eventStartDate: event.startDate,
        subscribed: true,
        isLecturerSubscription: false,
      },
    ],
    ...overrides,
  };
}

export function createAdminE2EEventAttendance(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const event = createAdminE2EEvent();
  const person = createAdminE2EPerson();
  const attendedAt = relativeIsoDate(-1, 17, 30);

  return {
    eventId: event.id,
    event,
    personId: person.id,
    person,
    category: 'REGULAR',
    status: 'PRESENT',
    attendedAt,
    createdAt: attendedAt,
    createdById: 'admin-1',
    committedById: 'admin-1',
    createdByMethod: 'MANUAL_INPUT',
    collectedByFullName: 'Admin Teste',
    committedByFullName: 'Admin Teste',
    collectedLatitude: null,
    collectedLongitude: null,
    collectedAccuracyMeters: null,
    ...overrides,
  };
}

export function createAdminE2EOfflineEventAttendanceSubmission(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const event = createAdminE2EEvent();
  const collectedAt = relativeIsoDate(-1, 17, 20);
  const submittedAt = relativeIsoDate(-1, 18);

  return {
    id: 'offline-attendance-1',
    clientId: 'offline-client-1',
    eventId: event.id,
    event,
    personId: null,
    person: null,
    status: 'PENDING',
    createdByMethod: 'MANUAL_INPUT',
    scannerCode: null,
    manualValue: 'ada@exmaple.com',
    collectedAt,
    authorUserId: 'collector-user',
    authorName: 'Coletora Offline',
    authorEmail: 'coletora@example.edu',
    submittedById: 'admin-1',
    submittedByFullName: 'Admin Teste',
    submittedAt,
    stagedReason: 'Coleta enviada para revisão administrativa.',
    resolutionError: 'Nenhuma pessoa encontrada para o dado informado.',
    resolutionIssue: 'PERSON_NOT_FOUND',
    collectedLatitude: -22.1211,
    collectedLongitude: -51.4086,
    collectedAccuracyMeters: 12,
    committedAt: null,
    committedById: null,
    committedByFullName: null,
    rejectedAt: null,
    rejectedById: null,
    rejectedByFullName: null,
    rejectionReason: null,
    ...overrides,
  };
}

export function createAdminE2EEventForm(overrides: Partial<AdminE2EEventFormFixture> = {}): AdminE2EEventFormFixture {
  const event = createAdminE2EEvent();

  return {
    id: 'form-1',
    name: 'Pesquisa de camiseta',
    description: 'Coleta o tamanho da camiseta dos inscritos.',
    ownerEventId: event.id,
    ownerMajorEventId: null,
    owner: {
      type: 'EVENT',
      id: event.id,
      name: event.name,
      emoji: event['emoji'],
    },
    elementsJson: JSON.stringify([
      {
        id: 'shirt-size',
        type: 'singleChoice',
        title: 'Tamanho da camiseta',
        description: 'Escolha o tamanho preferido.',
        required: true,
        options: [
          { id: 'p', label: 'P' },
          { id: 'm', label: 'M' },
          { id: 'g', label: 'G' },
        ],
      },
    ]),
    sigilo: 'PARTIALLY_SECRET',
    responseMode: 'ONE_PER_TARGET',
    resultsPublic: false,
    resultsLive: false,
    publicationState: 'PUBLISHED',
    scheduledPublishAt: null,
    publishedAt: '2026-05-20T12:00:00.000Z',
    unpublishedAt: null,
    links: [
      {
        id: 'form-link-1',
        formId: 'form-1',
        targetType: 'EVENT',
        eventId: event.id,
        majorEventId: null,
        target: {
          type: 'EVENT',
          id: event.id,
          name: event.name,
          emoji: event['emoji'],
        },
        audiences: ['SUBSCRIBERS', 'ATTENDEES'],
        insertInSubscriptionFlow: true,
        requiredInSubscriptionFlow: true,
        displayOrder: 0,
        availableFrom: null,
        availableUntil: null,
        notifyOnPublish: false,
        allowLecturerManualPublish: false,
        lastNotifiedAt: null,
        responseCount: 2,
        createdAt: '2026-05-20T12:00:00.000Z',
        updatedAt: '2026-05-20T12:00:00.000Z',
      },
    ],
    responseCount: 2,
    deletedAt: null,
    createdAt: '2026-05-20T12:00:00.000Z',
    createdById: 'admin-1',
    updatedAt: '2026-05-20T12:00:00.000Z',
    updatedById: 'admin-1',
    ...overrides,
  };
}

export function createAdminE2EEventInterest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const event = createAdminE2EEvent();
  const person = createAdminE2EPerson();

  return {
    id: 'interest-1',
    personId: person.id,
    person,
    targetType: 'EVENT',
    targetId: event.id,
    eventId: event.id,
    eventGroupId: null,
    majorEventId: null,
    isSubscribed: false,
    createdAt: relativeIsoDate(-1),
    updatedAt: relativeIsoDate(-1),
    createdById: person.id,
    ...overrides,
  };
}

export function createAdminE2EMajorEventUserAttendance(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const event = createAdminE2EEvent();
  const person = createAdminE2EPerson();
  const attendedAt = relativeIsoDate(-1, 17, 30);

  return {
    majorEventId: 'major-event-1',
    subscriptionId: 'major-event-subscription-1',
    personId: person.id,
    person,
    subscriptionStatus: 'CONFIRMED',
    amountPaid: 4000,
    paymentDate: relativeIsoDate(-2, 12),
    paymentTier: 'Aluno',
    attendances: [
      {
        eventId: event.id,
        eventName: event.name,
        eventStartDate: event.startDate,
        attended: true,
        attendedAt,
        category: 'REGULAR',
      },
    ],
    ...overrides,
  };
}

function graphqlData(
  body: unknown,
  dashboardInsights: AdminE2EDashboardInsightsSource | undefined,
  state: AdminE2EGraphqlState,
): Record<string, unknown> {
  const query = graphqlQuery(body);
  const variables = isRecord(body) && isRecord(body['variables']) ? body['variables'] : {};
  const event = createAdminE2EEvent({ id: 'event-1' });
  const majorEvent = createAdminE2EMajorEvent({ id: 'major-event-1' });
  const eventGroup = createAdminE2EEventGroup({ id: 'event-group-1' });
  const linkedPerson = createAdminE2ELinkedPerson();

  if (query.includes('query WorkspaceDashboardInsights')) {
    return {
      workspaceDashboardInsights:
        typeof dashboardInsights === 'function'
          ? dashboardInsights()
          : (dashboardInsights ?? createAdminE2EDashboardInsights()),
    };
  }

  if (query.includes('query ListEventsSummary')) {
    return {
      events: [
        {
          id: event.id,
          eventGroupId: event.eventGroupId,
          startDate: event.startDate,
          endDate: event.endDate,
          createdAt: event.createdAt,
          name: event.name,
          majorEvent: { id: majorEvent.id, name: majorEvent.name },
        },
      ],
    };
  }

  if (query.includes('query ListEvents(')) {
    return { events: [event] };
  }

  if (query.includes('query GetEvent(')) {
    return { event };
  }

  if (query.includes('query EventPreparation(')) {
    return { eventPreparation: { lecturerInformation: null, collectorInformation: null, updatedAt: null } };
  }

  if (query.includes('query EventMaterials(')) {
    return { editableEventMaterials: { links: [], updatedAt: null, editingFrozen: false, editingBlocked: false } };
  }

  if (query.includes('query EventSubscriberInformation(')) {
    return { eventSubscriberInformation: { content: null } };
  }

  if (query.includes('query ListEventDrafts')) {
    const createdAt = relativeIsoDate(-1, 12);
    const updatedAt = relativeIsoDate(0, 12, 30);
    const expiresAt = relativeIsoDate(30, 12, 30);

    return {
      eventDrafts: [
        {
          id: 'event-draft-1',
          sourceEventId: event.id,
          name: 'Ajustes de publicação',
          payloadJson: JSON.stringify({ name: 'Oficina de Angular atualizada' }),
          createdById: 'admin-1',
          createdByName: 'Admin Teste',
          createdByEmail: 'admin@example.edu',
          updatedById: 'admin-1',
          updatedByName: 'Admin Teste',
          updatedByEmail: 'admin@example.edu',
          createdAt,
          updatedAt,
          expiresAt,
        },
      ],
    };
  }

  if (query.includes('query ListEventLecturers')) {
    return { eventLecturers: [] };
  }

  if (query.includes('query ListEventAttendanceCollectors')) {
    return { eventAttendanceCollectors: [] };
  }

  if (query.includes('query ListPeopleSummaries')) {
    return { people: [linkedPerson] };
  }

  if (query.includes('query GetPerson')) {
    return { person: linkedPerson };
  }

  if (query.includes('query PermissionRoles')) {
    return { permissionRoles: state.permissionRoles };
  }

  if (query.includes('query PermissionGroups')) {
    return { permissionGroups: state.permissionGroups };
  }

  if (query.includes('query PermissionScopeTargets')) {
    return {
      permissionScopeTargets: permissionManagementTargets(String(variables['scope'] ?? ''), {
        event,
        eventGroup,
        majorEvent,
      }),
    };
  }

  if (query.includes('query PermissionPerson')) {
    return { person: linkedPerson };
  }

  if (query.includes('query PermissionPeople')) {
    return { people: [linkedPerson] };
  }

  if (query.includes('query EventManagerPermissionGrants')) {
    return {
      eventManagerPermissionGrants: state.permissionGrants.filter((grant) => grant['userId'] === variables['userId']),
    };
  }

  if (query.includes('query EventManagerPermissionGrantTargets')) {
    return {
      eventManagerPermissionGrantTargets: permissionGrantTargets(String(variables['scope'] ?? ''), {
        event,
        eventGroup,
        majorEvent,
      }),
    };
  }

  if (query.includes('mutation CreateEventManagerPermissionGrant')) {
    const input = isRecord(variables['input']) ? variables['input'] : {};
    const grant = createAdminE2EPermissionGrant({
      ...input,
      id: `grant-${state.permissionGrants.length + 1}`,
      targetLabel: permissionGrantTargetLabel(input, { event, eventGroup, majorEvent }),
      createdAt: '2026-05-21T12:00:00.000Z',
      updatedAt: '2026-05-21T12:00:00.000Z',
    });
    state.permissionGrants.push(grant);
    return { createEventManagerPermissionGrant: grant };
  }

  if (query.includes('mutation UpdateEventManagerPermissionGrant')) {
    const id = typeof variables['id'] === 'string' ? variables['id'] : 'grant-1';
    const input = isRecord(variables['input']) ? variables['input'] : {};
    const grant = createAdminE2EPermissionGrant({
      ...(state.permissionGrants.find((item) => item['id'] === id) ?? {}),
      ...input,
      id,
      targetLabel: permissionGrantTargetLabel(input, { event, eventGroup, majorEvent }),
      updatedAt: '2026-05-21T12:30:00.000Z',
    });
    state.permissionGrants = state.permissionGrants.map((item) => (item['id'] === id ? grant : item));
    return { updateEventManagerPermissionGrant: grant };
  }

  if (query.includes('mutation DeleteEventManagerPermissionGrant')) {
    const id = typeof variables['id'] === 'string' ? variables['id'] : 'grant-1';
    state.permissionGrants = state.permissionGrants.filter((grant) => grant['id'] !== id);
    return { deleteEventManagerPermissionGrant: { deleted: true, id } };
  }

  if (query.includes('query ListMajorEvents')) {
    return { majorEvents: [majorEvent] };
  }

  if (query.includes('query GetMajorEvent')) {
    return { majorEvent };
  }

  if (query.includes('query ListEventGroups')) {
    return { eventGroups: [eventGroup] };
  }

  if (query.includes('query GetEventGroup')) {
    return { eventGroup };
  }

  if (query.includes('query WorkspaceEventSubscriptionCount')) {
    return { workspaceEventSubscriptionCount: 1 };
  }
  if (query.includes('query WorkspaceMajorEventSubscriptionCount')) {
    return { workspaceMajorEventSubscriptionCount: 1 };
  }
  if (query.includes('query WorkspaceMajorEventSubscription(')) {
    return {
      workspaceMajorEventSubscription: createAdminE2EMajorEventSubscription({
        id: String(variables['subscriptionId'] ?? 'major-event-subscription-1'),
        majorEventId: String(variables['majorEventId'] ?? 'major-event-1'),
      }),
    };
  }
  if (query.includes('query EventInterestCount')) {
    return { eventInterestCount: 1 };
  }
  if (query.includes('query MajorEventUserAttendanceCount')) {
    return { majorEventUserAttendanceCount: 1 };
  }

  if (query.includes('query WorkspaceEventSubscriptions')) {
    return { workspaceEventSubscriptions: [createAdminE2EEventSubscription()] };
  }

  if (query.includes('query AdminEventInterests')) {
    const targetType = variables['targetType'];
    const targetId = variables['targetId'];
    const interest =
      (targetType === 'EVENT' || targetType === 'EVENT_GROUP' || targetType === 'MAJOR_EVENT') &&
      typeof targetId === 'string'
        ? createAdminE2EEventInterest({
            targetType,
            targetId,
            eventId: targetType === 'EVENT' ? targetId : null,
            eventGroupId: targetType === 'EVENT_GROUP' ? targetId : null,
            majorEventId: targetType === 'MAJOR_EVENT' ? targetId : null,
          })
        : createAdminE2EEventInterest();
    return { eventInterests: [interest] };
  }

  if (query.includes('mutation ConvertEventInterestToSubscription')) {
    return {
      convertEventInterestToSubscription: {
        interest: createAdminE2EEventInterest({ isSubscribed: true }),
        personId: 'person-1',
        subscriptionId: 'event-subscription-1',
        eventSubscriptionId: 'event-subscription-1',
        eventGroupSubscriptionId: null,
        majorEventSubscriptionId: null,
        subscriptionStatus: 'CONFIRMED',
      },
    };
  }

  if (query.includes('query EventForms')) {
    return { eventForms: [createAdminE2EEventForm()] };
  }

  if (query.includes('query EventFormResults')) {
    const form = createAdminE2EEventForm();
    return {
      eventFormResults: {
        responseCount: 2,
        anonymous: false,
        answersReleased: true,
        summaryJson: JSON.stringify({
          questions: [
            {
              elementId: 'shirt-size',
              title: 'Tamanho da camiseta',
              type: 'singleChoice',
              answeredCount: 2,
              buckets: [
                { label: 'P', value: 0 },
                { label: 'M', value: 1 },
                { label: 'G', value: 1 },
              ],
              textAnswers: [],
            },
          ],
        }),
        form,
        responses: [
          {
            id: 'form-response-1',
            formId: form.id,
            linkId: 'form-link-1',
            targetType: 'EVENT',
            eventId: event.id,
            majorEventId: null,
            personId: 'person-1',
            respondentName: 'Ada Lovelace',
            respondentEmail: 'ada@example.edu',
            answersJson: JSON.stringify([{ elementId: 'shirt-size', value: 'm' }]),
            source: 'SUBSCRIPTION_FLOW',
            submittedAt: '2026-05-21T12:00:00.000Z',
            updatedAt: '2026-05-21T12:00:00.000Z',
          },
          {
            id: 'form-response-2',
            formId: form.id,
            linkId: 'form-link-1',
            targetType: 'EVENT',
            eventId: event.id,
            majorEventId: null,
            personId: 'person-2',
            respondentName: 'Grace Hopper',
            respondentEmail: 'grace@example.edu',
            answersJson: JSON.stringify([{ elementId: 'shirt-size', value: 'g' }]),
            source: 'SUBSCRIPTION_FLOW',
            submittedAt: '2026-05-21T12:05:00.000Z',
            updatedAt: '2026-05-21T12:05:00.000Z',
          },
        ],
      },
    };
  }

  if (query.includes('query EventForm(')) {
    return { eventForm: createAdminE2EEventForm() };
  }

  if (query.includes('query WorkspaceMajorEventSubscriptions')) {
    return { workspaceMajorEventSubscriptions: [createAdminE2EMajorEventSubscription()] };
  }

  if (query.includes('query ListEventAttendances')) {
    return { eventAttendances: [createAdminE2EEventAttendance()] };
  }

  if (query.includes('query EventAttendanceScannerFeed')) {
    return { eventAttendanceScannerFeed: [] };
  }

  if (query.includes('query EventAttendanceCount')) {
    return { eventAttendanceCount: 1 };
  }

  if (query.includes('offlineEventAttendanceSubmissions')) {
    return {
      offlineEventAttendanceSubmissions: state.offlineEventAttendanceSubmission
        ? [state.offlineEventAttendanceSubmission]
        : [],
    };
  }

  if (query.includes('updateOfflineEventAttendanceSubmission(')) {
    const input = isRecord(variables['input']) ? variables['input'] : {};
    const personId = typeof input['personId'] === 'string' ? input['personId'] : 'person-1';
    const person = createAdminE2EPerson({ id: personId });
    const updatedSubmission = createAdminE2EOfflineEventAttendanceSubmission({
      personId,
      person,
      manualValue: 'ada@example.edu',
      resolutionError: null,
      resolutionIssue: null,
    });
    state.offlineEventAttendanceSubmission = null;
    return {
      updateOfflineEventAttendanceSubmission: updatedSubmission,
    };
  }

  if (query.includes('query ListMajorEventUserAttendances')) {
    return { majorEventUserAttendances: [createAdminE2EMajorEventUserAttendance()] };
  }

  if (query.includes('query ListPlacePresets')) {
    return { placePresets: [] };
  }

  if (query.includes('query ListCertificate')) {
    return {
      certificateIssuableEvents: [],
      certificateIssuableEventGroups: [],
      certificateIssuableMajorEvents: [],
      certificateTemplates: [],
      certificateConfigs: [],
      certificates: [],
    };
  }

  if (query.includes('query AdminReceiptValidationQueue')) {
    return {
      adminReceiptValidationQueue: {
        majorEventId: typeof variables['majorEventId'] === 'string' ? variables['majorEventId'] : null,
        pendingCount: 0,
        items: [],
      },
    };
  }

  return {};
}

function permissionGrantTargets(
  scope: string,
  records: {
    event: Record<string, unknown>;
    eventGroup: Record<string, unknown>;
    majorEvent: Record<string, unknown>;
  },
): Record<string, unknown>[] {
  if (scope === 'EVENT') {
    return [
      {
        id: records.event['id'],
        label: records.event['name'],
        description: records.event['locationDescription'],
        emoji: records.event['emoji'],
        startDate: records.event['startDate'],
        endDate: records.event['endDate'],
      },
    ];
  }

  if (scope === 'MAJOR_EVENT') {
    return [
      {
        id: records.majorEvent['id'],
        label: records.majorEvent['name'],
        description: records.majorEvent['description'],
        emoji: records.majorEvent['emoji'],
        startDate: records.majorEvent['startDate'],
        endDate: records.majorEvent['endDate'],
      },
    ];
  }

  if (scope === 'EVENT_GROUP') {
    return [
      {
        id: records.eventGroup['id'],
        label: records.eventGroup['name'],
        description: null,
        emoji: records.eventGroup['emoji'],
        startDate: null,
        endDate: null,
      },
    ];
  }

  return [];
}

function permissionManagementTargets(
  scope: string,
  records: {
    event: Record<string, unknown>;
    eventGroup: Record<string, unknown>;
    majorEvent: Record<string, unknown>;
  },
): Record<string, unknown>[] {
  if (scope === 'EVENT') {
    return [
      {
        id: records.event['id'],
        label: records.event['name'],
        description: records.event['locationDescription'],
        emoji: records.event['emoji'],
        parentId: records.event['eventGroupId'] ?? records.event['majorEventId'],
      },
    ];
  }

  if (scope === 'MAJOR_EVENT') {
    return [
      {
        id: records.majorEvent['id'],
        label: records.majorEvent['name'],
        description: records.majorEvent['description'],
        emoji: records.majorEvent['emoji'],
        parentId: null,
      },
    ];
  }

  if (scope === 'EVENT_GROUP') {
    return [
      {
        id: records.eventGroup['id'],
        label: records.eventGroup['name'],
        description: null,
        emoji: records.eventGroup['emoji'],
        parentId: records.eventGroup['majorEventId'] ?? records.majorEvent['id'],
      },
    ];
  }

  return [];
}

function permissionGrantTargetLabel(
  input: Record<string, unknown>,
  records: {
    event: Record<string, unknown>;
    eventGroup: Record<string, unknown>;
    majorEvent: Record<string, unknown>;
  },
): string | null {
  if (input['scope'] === 'EVENT' && input['eventId'] === records.event['id']) {
    return String(records.event['name']);
  }

  if (input['scope'] === 'MAJOR_EVENT' && input['majorEventId'] === records.majorEvent['id']) {
    return String(records.majorEvent['name']);
  }

  if (input['scope'] === 'EVENT_GROUP' && input['eventGroupId'] === records.eventGroup['id']) {
    return String(records.eventGroup['name']);
  }

  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function graphqlQuery(body: unknown): string {
  return isRecord(body) && typeof body['query'] === 'string' ? body['query'] : '';
}
