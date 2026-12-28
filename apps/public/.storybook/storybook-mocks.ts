import { fakerPT_BR as faker } from '@faker-js/faker';
import {
  createStoryPublicEvent,
  createStoryPublicEventGroup,
  createStoryPublicMajorEvent,
} from '@cacic-fct/event-manager-public-testing';
import type { PublicCertificateValidation, PublicEvent } from '@cacic-fct/event-manager-public-contracts';
import { http, HttpResponse } from 'msw';

faker.seed(20260516);

function storyNow(): Date {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  return date;
}

function isoDaysFromNow(days: number, hour = 14): string {
  const date = storyNow();
  date.setDate(date.getDate() + days);
  date.setHours(hour, 0, 0, 0);
  return date.toISOString();
}

function normalizeStoryLinkedin(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }

  const raw = value.trim();
  return /linkedin\.com\/in\/([a-z0-9-]+)/i.exec(raw)?.[1] ?? raw.replace(/^@/, '');
}

function publicMajorEvent(index = 0) {
  return createStoryPublicMajorEvent(index, {
    requiresPayment: index % 2 === 0,
    rankedSubscriptionEnabled: true,
    startDate: isoDaysFromNow(index * 3 - 1, 9),
    endDate: isoDaysFromNow(index * 3 + 2, 20),
    subscriptionStartDate: isoDaysFromNow(-20, 8),
    subscriptionEndDate: isoDaysFromNow(index + 2, 23),
  });
}

function publicEvent(index = 0) {
  return createStoryPublicEvent(index, {
    majorEvent: publicMajorEvent(0),
    eventGroup: createStoryPublicEventGroup(index % 2),
    autoSubscribe: index === 0,
    startDate: isoDaysFromNow(index, [14, 10, 18, 16][index % 4]),
    endDate: isoDaysFromNow(index, [16, 12, 20, 18][index % 4]),
    onlineAttendanceStartDate: isoDaysFromNow(index, [13, 9, 17, 15][index % 4]),
    onlineAttendanceEndDate: isoDaysFromNow(index, [17, 13, 21, 19][index % 4]),
    subscriptionStartDate: isoDaysFromNow(-10, 8),
    subscriptionEndDate: isoDaysFromNow(index, 23),
  });
}

const events = Array.from({ length: 10 }, (_, index) => publicEvent(index));
const majorEvents = Array.from({ length: 3 }, (_, index) => publicMajorEvent(index));

const currentUserAttendances = events.slice(0, 3).map((event, index) => ({
  eventId: event.id,
  attendedAt: isoDaysFromNow(index - 2, 16),
  createdAt: isoDaysFromNow(index - 2, 16),
  event: {
    id: event.id,
    majorEventId: event.majorEventId ?? null,
    eventGroupId: event.eventGroupId ?? null,
  },
}));

const currentUserCertificates = events.slice(0, 2).map((event, index) => ({
  id: `certificate-${index + 1}`,
  configId: `config-${index + 1}`,
  issuedAt: isoDaysFromNow(index - 1, 10),
  config: {
    id: `config-${index + 1}`,
    name: `Certificado ${event.name}`,
    scope: 'EVENT',
    certificateText: faker.lorem.sentence(),
    certificateTemplate: {
      id: 'template-1',
      name: 'Modelo CACiC',
    },
  },
  certificateTemplate: {
    id: 'template-1',
    name: 'Modelo CACiC',
  },
}));

const standaloneCertificates = [
  {
    id: 'standalone-certificate-1',
    configId: 'standalone-config-1',
    issuedAt: isoDaysFromNow(-2, 10),
    config: {
      id: 'standalone-config-1',
      name: 'Certificado avulso',
      scope: 'OTHER',
      certificateText: faker.lorem.sentence(),
      certificateTemplate: {
        id: 'template-1',
        name: 'Modelo CACiC',
      },
    },
    certificateTemplate: {
      id: 'template-1',
      name: 'Modelo CACiC',
    },
  },
];

const thirdPartyLicensesText = [
  `${faker.company.name()} UI Toolkit`,
  'MIT License',
  '',
  `Copyright (c) 2026 ${faker.company.name()}`,
  '',
  'Mock gerado pelo Storybook para validar a tela de licenças sem depender do arquivo compilado.',
].join('\n');

function currentUserMajorEventSubscription(majorEventId = 'major-1') {
  const majorEvent = majorEvents.find((item) => item.id === majorEventId) ?? majorEvents[0];
  return {
    id: `subscription-${majorEvent.id}`,
    majorEventId: majorEvent.id,
    subscriptionStatus: 'RECEIPT_UNDER_REVIEW',
    amountPaid: 2500,
    paymentDate: null,
    paymentTier: 'STUDENT',
    majorEvent,
    selectedEvents: events.slice(0, 3),
    notSubscribedEvents: events.slice(3, 6),
  };
}

function publicEventById(variables: Record<string, unknown>) {
  return events.find((item) => item.id === variables['eventId']) ?? events[0];
}

function publicMajorEventById(variables: Record<string, unknown>) {
  return majorEvents.find((item) => item.id === variables['majorEventId']) ?? majorEvents[0];
}

function publicEventWeather(event: PublicEvent) {
  return {
    eventId: event.id,
    temperature: 24,
    weatherCode: 1,
    summary: 'Ensolarado',
    materialIcon: 'wb_sunny',
    forecastTime: event.startDate,
    fetchedAt: storyNow().toISOString(),
    attribution: 'Open-Meteo',
  };
}

function certificateDownload(fileName = 'certificado-cacic.pdf') {
  return {
    fileName,
    mimeType: 'application/pdf',
    contentBase64: 'JVBERi0xLjQKJcTl8uXrp/Og0MTGCg==',
  };
}

function publicCertificateValidation(variables: Record<string, unknown>): PublicCertificateValidation | null {
  const certificateId = String(variables['certificateId'] ?? 'certificate-demo');
  if (certificateId === 'certificate-disabled' || certificateId === 'certificate-missing') {
    return null;
  }

  if (certificateId === 'certificate-standalone') {
    return {
      id: certificateId,
      personName: 'Maria Storybook',
      maskedIdentityDocument: '•••.123.456-••',
      issuedAt: isoDaysFromNow(-3, 10),
      scope: 'OTHER',
      certificateName: 'Certificado avulso',
      issuedTo: 'OTHER',
      certificateTypeLabel: 'Atividade complementar',
      certificateText: 'Certificamos a participação em atividade complementar registrada pela organização.',
      shouldAutofillSecondPage: false,
      secondPageText: 'Atividade validada sem vínculo com uma programação pública.',
      targetName: 'Atividades complementares',
      targetEmoji: '🏅',
      totalCreditMinutes: 0,
      sections: [],
    };
  }

  if (certificateId === 'certificate-manual-major' || certificateId === 'certificate-with-preview') {
    return {
      id: certificateId,
      personName: 'Maria Organizadora',
      maskedIdentityDocument: null,
      issuedAt: isoDaysFromNow(-3, 10),
      scope: 'MAJOR_EVENT',
      certificateName: 'Certificado de organização',
      issuedTo: 'OTHER',
      certificateTypeLabel: 'Organização',
      certificateText: 'Certificamos a contribuição na organização do grande evento.',
      shouldAutofillSecondPage: false,
      secondPageText: 'Apoio à organização e ao atendimento dos participantes.',
      targetName: 'Semana de Computação',
      targetEmoji: '🎓',
      totalCreditMinutes: 0,
      sections: [],
    };
  }

  if (certificateId === 'certificate-lecturer') {
    const event = events[1];
    return {
      id: certificateId,
      personName: 'Ana Palestrante',
      maskedIdentityDocument: null,
      issuedAt: isoDaysFromNow(-2, 11),
      scope: 'EVENT',
      certificateName: 'Certificado de palestra',
      issuedTo: 'LECTURER',
      certificateTypeLabel: 'Palestrante',
      certificateText: 'Certificamos a contribuição como ministrante da atividade.',
      shouldAutofillSecondPage: true,
      secondPageText: null,
      targetName: event.name,
      targetEmoji: event.emoji,
      totalCreditMinutes: event.creditMinutes ?? 0,
      sections: [
        {
          title: 'Evento',
          type: event.type,
          creditMinutes: event.creditMinutes ?? 0,
          events: [
            {
              id: event.id,
              name: event.name,
              emoji: event.emoji,
              startDate: event.startDate,
              endDate: event.endDate,
              creditMinutes: event.creditMinutes,
            },
          ],
        },
      ],
    };
  }

  const event = events[0];
  return {
    id: certificateId,
    personName: faker.person.fullName(),
    maskedIdentityDocument: '•••.456.789-••',
    issuedAt: storyNow().toISOString(),
    scope: 'EVENT',
    certificateName: `Certificado ${event.name}`,
    issuedTo: 'ATTENDEE',
    certificateTypeLabel: 'Participação',
    certificateText: 'Certificamos a participação na atividade descrita abaixo.',
    shouldAutofillSecondPage: true,
    secondPageText: null,
    targetName: event.name,
    targetEmoji: event.emoji,
    totalCreditMinutes: event.creditMinutes ?? 0,
    sections: [
      {
        title: 'Evento',
        type: event.type,
        creditMinutes: event.creditMinutes ?? 0,
        events: [
          {
            id: event.id,
            name: event.name,
            emoji: event.emoji,
            startDate: event.startDate,
            endDate: event.endDate,
            creditMinutes: event.creditMinutes,
          },
        ],
      },
    ],
  };
}

function graphqlData(query: string, variables: Record<string, unknown>) {
  if (query.includes('publicCalendarEvents')) {
    return { publicCalendarEvents: publicCalendarEvents(variables) };
  }

  if (query.includes('CurrentUserPendingOnlineAttendanceEvents')) {
    return {
      currentUserPendingOnlineAttendanceEvents: events.slice(0, 3).map((event) => ({
        eventId: event.id,
        event,
      })),
    };
  }

  if (query.includes('ConfirmCurrentUserOnlineAttendance')) {
    return {
      confirmCurrentUserOnlineAttendance: {
        eventId: String(variables['eventId'] ?? events[0].id),
        attendedAt: storyNow().toISOString(),
        createdAt: storyNow().toISOString(),
      },
    };
  }

  if (query.includes('publicEvent(')) {
    const event = publicEventById(variables);
    return {
      publicEvent: event,
      publicEventSubscriptionSummary: { eventId: event.id, hasAvailableSlots: true },
      publicEventWeather: publicEventWeather(event),
      publicEvents: events.filter((item) => item.eventGroupId === (variables['eventGroupId'] ?? event.eventGroupId)),
      currentUserEventSubscription: {
        eventId: event.id,
        eventGroupSubscriptionId: null,
        createdAt: isoDaysFromNow(-1, 9),
        event,
      },
      currentUserEventAttendance: currentUserAttendances.find((attendance) => attendance.eventId === event.id) ?? null,
    };
  }

  if (query.includes('publicMajorEvents')) {
    return { publicMajorEvents: majorEvents };
  }

  if (query.includes('PublicMajorEventSubscriptionPage')) {
    const majorEvent = publicMajorEventById(variables);
    return {
      publicMajorEventSubscriptionPage: {
        majorEvent,
        events,
        subscriptionSummaries: events.map((event) => ({
          eventId: event.id,
          hasAvailableSlots: true,
          availableSlots: event.slotsAvailable,
          projectedQueuePosition: (event.queueCount ?? 0) + 1,
        })),
      },
    };
  }

  if (query.includes('PublicMajorEvent(') || query.includes('publicMajorEvent(')) {
    return { publicMajorEvent: publicMajorEventById(variables) };
  }

  if (query.includes('CurrentUserMajorEventSubscriptions')) {
    return {
      currentUserMajorEventSubscriptions: majorEvents.map((majorEvent) =>
        currentUserMajorEventSubscription(majorEvent.id),
      ),
    };
  }

  if (query.includes('CurrentUserMajorEventSubscription')) {
    return {
      currentUserMajorEventSubscription: currentUserMajorEventSubscription(
        String(variables['majorEventId'] ?? 'major-1'),
      ),
    };
  }

  if (query.includes('UpsertCurrentUserMajorEventSubscription')) {
    return {
      upsertCurrentUserMajorEventSubscription: currentUserMajorEventSubscription(
        String(variables['majorEventId'] ?? 'major-1'),
      ),
    };
  }

  if (query.includes('CurrentUserSubscriptionsFeed')) {
    const standaloneSubscribedEvent = {
      ...events[0],
      id: 'feed-standalone-subscribed',
      name: 'Oficina inscrita',
      majorEventId: null,
      majorEvent: null,
      eventGroupId: null,
      eventGroup: null,
    };
    const standaloneAttendedEvent = {
      ...events[1],
      id: 'feed-standalone-attended',
      name: 'Oficina presente sem inscrição',
      majorEventId: null,
      majorEvent: null,
      eventGroupId: null,
      eventGroup: null,
    };
    const groupAttendedEvent = {
      ...events[2],
      id: 'feed-group-attended-event',
      name: 'Aula prática do grupo',
      majorEventId: null,
      majorEvent: null,
      eventGroupId: 'feed-group-attended',
      eventGroup: {
        id: 'feed-group-attended',
        name: 'Grupo presente sem inscrição',
        emoji: '🧪',
        shouldIssueCertificate: true,
        shouldIssueCertificateForEachEvent: false,
        shouldIssuePartialCertificate: true,
      },
    };
    const majorAttendedEvent = {
      ...events[3],
      id: 'feed-major-attended-event',
      name: 'Atividade do grande evento',
      majorEventId: 'feed-major-attended',
      majorEvent: majorEvents[2],
      eventGroupId: null,
      eventGroup: null,
    };

    return {
      currentUserMajorEventFeed: [
        {
          id: `feed-${majorEvents[0].id}`,
          majorEventId: majorEvents[0].id,
          subscriptionStatus: 'CONFIRMED',
          amountPaid: 2500,
          paymentDate: isoDaysFromNow(-7, 11),
          paymentTier: 'STUDENT',
          majorEvent: majorEvents[0],
          participation: {
            isSubscribed: true,
            isLecturer: false,
            hasIssuedCertificate: true,
          },
        },
        {
          id: 'feed-major-attended',
          majorEventId: 'feed-major-attended',
          majorEvent: {
            ...majorEvents[2],
            id: 'feed-major-attended',
            name: 'Grande evento com presença',
          },
          participation: {
            isSubscribed: false,
            isLecturer: false,
            hasIssuedCertificate: false,
          },
        },
      ],
      currentUserSubscriptionFeed: {
        items: [
          {
            type: 'SINGLE_EVENT',
            subscriptionId: `subscription-${standaloneSubscribedEvent.id}`,
            eventId: standaloneSubscribedEvent.id,
            date: standaloneSubscribedEvent.startDate,
            createdAt: isoDaysFromNow(-5, 9),
            event: standaloneSubscribedEvent,
            participation: {
              isSubscribed: true,
              isLecturer: false,
              hasIssuedCertificate: true,
            },
          },
          {
            type: 'SINGLE_EVENT',
            eventId: standaloneAttendedEvent.id,
            date: standaloneAttendedEvent.startDate,
            createdAt: standaloneAttendedEvent.startDate,
            event: standaloneAttendedEvent,
            participation: {
              isSubscribed: false,
              isLecturer: false,
              hasIssuedCertificate: false,
            },
          },
          {
            type: 'EVENT_GROUP',
            eventGroupId: groupAttendedEvent.eventGroupId,
            eventGroup: groupAttendedEvent.eventGroup,
            date: groupAttendedEvent.startDate,
            createdAt: groupAttendedEvent.startDate,
            participation: {
              isSubscribed: false,
              isLecturer: false,
              hasIssuedCertificate: false,
            },
          },
          {
            type: 'SINGLE_EVENT',
            subscriptionId: `subscription-${events[4].id}`,
            eventId: events[4].id,
            date: events[4].startDate,
            createdAt: isoDaysFromNow(-4, 9),
            event: {
              ...events[4],
              name: 'Atividade como palestrante',
              majorEventId: null,
              majorEvent: null,
              eventGroupId: null,
              eventGroup: null,
            },
            participation: {
              isSubscribed: true,
              isLecturer: true,
              hasIssuedCertificate: false,
            },
          },
        ],
      },
      currentUserStandaloneCertificateFolders: [
        {
          id: 'standalone-folder-1',
          name: 'Atividades complementares',
          emoji: '🏅',
          certificates: standaloneCertificates,
        },
      ],
      currentUserEventAttendances: [
        ...currentUserAttendances,
        {
          eventId: standaloneAttendedEvent.id,
          attendedAt: isoDaysFromNow(-2, 16),
          createdAt: isoDaysFromNow(-2, 16),
          event: {
            id: standaloneAttendedEvent.id,
            majorEventId: null,
            eventGroupId: null,
          },
        },
        {
          eventId: groupAttendedEvent.id,
          attendedAt: isoDaysFromNow(-1, 16),
          createdAt: isoDaysFromNow(-1, 16),
          event: {
            id: groupAttendedEvent.id,
            majorEventId: null,
            eventGroupId: groupAttendedEvent.eventGroupId,
          },
        },
        {
          eventId: majorAttendedEvent.id,
          attendedAt: isoDaysFromNow(-1, 18),
          createdAt: isoDaysFromNow(-1, 18),
          event: {
            id: majorAttendedEvent.id,
            majorEventId: 'feed-major-attended',
            eventGroupId: null,
          },
        },
      ],
    };
  }

  if (query.includes('CurrentUserMajorEventDetails') || query.includes('CurrentUserMajorEventFeedItem')) {
    return {
      currentUserMajorEventSubscription: currentUserMajorEventSubscription(
        String(variables['majorEventId'] ?? 'major-1'),
      ),
      currentUserEventAttendances: currentUserAttendances,
      currentUserMajorEventFeed: [
        {
          id: 'feed-major-1',
          majorEventId: 'major-1',
          subscriptionStatus: 'CONFIRMED',
          amountPaid: 2500,
          paymentDate: isoDaysFromNow(-7, 11),
          paymentTier: 'STUDENT',
          majorEvent: majorEvents[0],
          participation: {
            isSubscribed: true,
            isLecturer: false,
            hasIssuedCertificate: true,
          },
        },
      ],
    };
  }

  if (query.includes('CurrentUserEventDetails')) {
    const event = publicEventById(variables);
    return {
      currentUserEventSubscription: {
        eventId: event.id,
        eventGroupSubscriptionId: null,
        createdAt: isoDaysFromNow(-3, 10),
        event,
      },
      currentUserEventAttendance: currentUserAttendances.find((attendance) => attendance.eventId === event.id) ?? null,
      publicEvent: event,
      currentUserCertificates: currentUserCertificates,
    };
  }

  if (query.includes('CurrentUserEventGroupDetails')) {
    const groupEvents = events.filter((event) => event.eventGroupId === (variables['eventGroupId'] ?? 'group-1'));
    return {
      currentUserEventGroupSubscription: {
        id: 'group-subscription-1',
        eventGroupId: String(variables['eventGroupId'] ?? 'group-1'),
        createdAt: isoDaysFromNow(-4, 10),
        eventGroup: groupEvents[0]?.eventGroup ?? events[0].eventGroup,
        events: groupEvents,
      },
      currentUserEventAttendances: currentUserAttendances,
      publicEvents: groupEvents,
      currentUserCertificates,
    };
  }

  if (query.includes('CurrentUserCertificates')) {
    return { currentUserCertificates };
  }

  if (query.includes('UpsertCurrentUserLecturerProfile')) {
    const input = (variables['input'] ?? {}) as Record<string, unknown>;
    return {
      upsertCurrentUserLecturerProfile: {
        id: 'lecturer-profile-current',
        personId: 'person-current',
        displayName: String(input['displayName'] ?? 'Storybook User'),
        biography: String(input['biography'] ?? ''),
        publishGoogleUserPicture: Boolean(input['publishGoogleUserPicture']),
        googleUserPicture: input['publishGoogleUserPicture']
          ? 'https://lh3.googleusercontent.com/a/storybook-user'
          : null,
        email: input['email'] ?? null,
        whatsapp: input['whatsapp'] ?? null,
        linkedin: normalizeStoryLinkedin(input['linkedin']),
      },
    };
  }

  if (query.includes('CurrentUserLecturerProfile')) {
    return {
      currentUserLecturerProfile: {
        id: 'lecturer-profile-current',
        personId: 'person-current',
        displayName: 'Storybook User',
        biography:
          'Ministrante com experiência em desenvolvimento web, comunidade acadêmica e organização de atividades práticas.',
        publishGoogleUserPicture: true,
        googleUserPicture: 'https://lh3.googleusercontent.com/a/storybook-user',
        email: 'storybook@example.com',
        whatsapp: '+5518999999999',
        linkedin: 'storybook-user',
      },
    };
  }

  if (query.includes('DownloadCurrentUserCertificate')) {
    return { downloadCurrentUserCertificate: certificateDownload() };
  }

  if (query.includes('DownloadPublicCertificate')) {
    return { downloadPublicCertificate: certificateDownload('certificado-validado.pdf') };
  }

  if (query.includes('publicCertificateVerification')) {
    const revoked = variables['certificateId'] === 'certificate-revoked';
    return {
      publicCertificateVerification: {
        certificate: revoked ? null : publicCertificateValidation(variables),
        revokedAt: revoked ? isoDaysFromNow(-1, 10) : null,
        previewToken:
          variables['certificateId'] === 'certificate-preview-unavailable' ||
          variables['certificateId'] === 'certificate-with-preview'
            ? 'storybook-preview-token'
            : null,
      },
    };
  }

  if (query.includes('requestPublicCertificatePreview')) {
    return {
      requestPublicCertificatePreview:
        variables['certificateId'] === 'certificate-with-preview'
          ? { imagePath: '/api/certificates/validate/certificate-with-preview/preview' }
          : null,
    };
  }

  if (query.includes('publicCertificateValidation')) {
    return {
      publicCertificateValidation: publicCertificateValidation(variables),
    };
  }

  return {};
}

function publicCalendarEvents(variables: Record<string, unknown>): PublicEvent[] {
  const query = String(variables['query'] ?? '')
    .trim()
    .toLocaleLowerCase('pt-BR');
  const eventType = variables['eventType'];
  const startDateFrom = parseOptionalDate(variables['startDateFrom']);
  const startDateUntil = parseOptionalDate(variables['startDateUntil']);

  return events.filter((event) => {
    const startDate = Date.parse(event.startDate);
    const matchesStart = startDateFrom === null || startDate >= startDateFrom;
    const matchesEnd = startDateUntil === null || startDate <= startDateUntil;
    const matchesType = typeof eventType !== 'string' || event.type === eventType;
    const matchesQuery =
      !query ||
      event.name.toLocaleLowerCase('pt-BR').includes(query) ||
      (event.shortDescription ?? '').toLocaleLowerCase('pt-BR').includes(query) ||
      (event.majorEvent?.name ?? '').toLocaleLowerCase('pt-BR').includes(query) ||
      (event.eventGroup?.name ?? '').toLocaleLowerCase('pt-BR').includes(query);

    return matchesStart && matchesEnd && matchesType && matchesQuery;
  });
}

function parseOptionalDate(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }

  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

export const publicHandlers = [
  http.post('/api/graphql', async ({ request }) => {
    const body = (await request.json()) as { query?: string; variables?: Record<string, unknown> };
    if (
      body.query?.includes('publicCertificateVerification') &&
      body.variables?.['certificateId'] === 'turnstile-unavailable'
    ) {
      return HttpResponse.json({ errors: [{ message: 'Turnstile verification is temporarily unavailable.' }] });
    }
    return HttpResponse.json({ data: graphqlData(body.query ?? '', body.variables ?? {}) });
  }),
  http.get('/api/certificates/validate/certificate-with-preview/preview', async () => {
    const response = await fetch('/storybook-fixtures/certificate-preview.avif');
    return HttpResponse.arrayBuffer(await response.arrayBuffer(), {
      headers: { 'Content-Type': 'image/avif' },
    });
  }),
  http.get('/ngsw/state', () =>
    HttpResponse.text(`NGSW Debug Info:
Driver state: NORMAL
Latest manifest hash: storybook
Last update check: ${storyNow().toISOString()}`),
  ),
  http.get('/app/ngsw/state', () =>
    HttpResponse.text(`NGSW Debug Info:
Driver state: NORMAL
Latest manifest hash: storybook
Last update check: ${storyNow().toISOString()}`),
  ),
  http.get('/app/3rdpartylicenses.txt', () => HttpResponse.text(thirdPartyLicensesText)),
  http.get('/api/major-event-receipts/major-events/:majorEventId/current', () =>
    HttpResponse.json({
      id: 'receipt-1',
      majorEventId: 'major-1',
      status: 'PENDING',
      originalFileName: 'comprovante.png',
      mimeType: 'image/png',
      sizeBytes: 358400,
      uploadedAt: storyNow().toISOString(),
      reviewedAt: null,
      rejectionReason: null,
    }),
  ),
  http.post('/api/major-event-receipts/major-events/:majorEventId', () =>
    HttpResponse.json({
      id: 'receipt-uploaded',
      majorEventId: 'major-1',
      status: 'PENDING',
      originalFileName: 'novo-comprovante.png',
      mimeType: 'image/png',
      sizeBytes: 420000,
      uploadedAt: storyNow().toISOString(),
      reviewedAt: null,
      rejectionReason: null,
    }),
  ),
  http.get('/api/current-user/events/realtime', () => new HttpResponse(null, { status: 204 })),
  http.all('/api/*', () => HttpResponse.json({ ok: true })),
];
