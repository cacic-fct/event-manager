import type { EventInterest } from '../types/participation';
import type {
  CertificateDownload,
  DateTimeString,
  DefaultRedirectRoute,
  EventType,
  GraphqlVariables,
  PublicCertificatePreview,
  PublicCertificateValidation,
  PublicCertificateVerification,
  PublicEvent,
  PublicEventSubscriptionSummary,
  PublicEventWeather,
  PublicMajorEvent,
  PublicMajorEventSubscriptionPage,
  PublicMapEvent,
  CurrentUserMyDay,
  PublicPlatformStats,
} from '../types';
import {
  CERTIFICATE_DOWNLOAD_FIELDS,
  PUBLIC_CALENDAR_EVENT_FIELDS,
  PUBLIC_CERTIFICATE_VALIDATION_FIELDS,
  PUBLIC_EVENT_PAGE_FIELDS,
  PUBLIC_EVENT_SUBSCRIPTION_SUMMARY_FIELDS,
  PUBLIC_EVENT_WEATHER_FIELDS,
  PUBLIC_MAJOR_EVENT_CARD_FIELDS,
  PUBLIC_MAJOR_EVENT_INFO_FIELDS,
  PUBLIC_MAJOR_EVENT_SUBSCRIPTION_FIELDS,
  PUBLIC_MAP_EVENT_FIELDS,
  PUBLIC_SUBSCRIPTION_EVENT_FIELDS,
} from './fragments';

export interface CurrentUserDefaultRedirectQuery {
  currentUserDefaultRedirect: DefaultRedirectRoute;
}

export const CURRENT_USER_DEFAULT_REDIRECT_QUERY = `
  query CurrentUserDefaultRedirect {
    currentUserDefaultRedirect
  }
`;

export type PublicMajorEventsQueryVariables = GraphqlVariables & {
  query?: string | null;
  startDateFrom?: DateTimeString | null;
  startDateUntil?: DateTimeString | null;
  skip?: number | null;
  take?: number | null;
};

export interface PublicMajorEventsQuery {
  publicMajorEvents: PublicMajorEvent[];
}

export const PUBLIC_MAJOR_EVENTS_QUERY = `
  query PublicMajorEvents(
    $query: String
    $startDateFrom: DateTime
    $startDateUntil: DateTime
    $skip: Int
    $take: Int
  ) {
    publicMajorEvents(
      query: $query
      startDateFrom: $startDateFrom
      startDateUntil: $startDateUntil
      skip: $skip
      take: $take
    ) {
      ${PUBLIC_MAJOR_EVENT_CARD_FIELDS}
    }
  }
`;

export interface PublicMajorEventInfoQuery {
  publicMajorEvent: PublicMajorEvent;
}

export const PUBLIC_MAJOR_EVENT_INFO_QUERY = `
  query PublicMajorEventInfo($majorEventId: String!) {
    publicMajorEvent(id: $majorEventId) {
      ${PUBLIC_MAJOR_EVENT_INFO_FIELDS}
    }
  }
`;

export interface PublicMajorEventProgramQuery {
  publicEvents: PublicEvent[];
}

export const PUBLIC_MAJOR_EVENT_PROGRAM_QUERY = `
  query PublicMajorEventProgram($majorEventId: String!, $programAfter: PublicEventProgramCursorInput, $take: Int) {
    publicEvents(majorEventId: $majorEventId, programAfter: $programAfter, take: $take, oldestFirst: true) {
      ${PUBLIC_CALENDAR_EVENT_FIELDS}
    }
  }
`;

export type PublicCalendarEventsQueryVariables = GraphqlVariables & {
  query?: string | null;
  eventType?: EventType | null;
  startDateFrom?: DateTimeString | null;
  startDateUntil?: DateTimeString | null;
};

export interface PublicCalendarEventsQuery {
  publicCalendarEvents: PublicEvent[];
}

export const PUBLIC_CALENDAR_EVENTS_QUERY = `
  query PublicCalendarEvents(
    $query: String
    $eventType: EventType
    $startDateFrom: DateTime
    $startDateUntil: DateTime
  ) {
    publicCalendarEvents(
      query: $query
      eventType: $eventType
      startDateFrom: $startDateFrom
      startDateUntil: $startDateUntil
    ) {
      ${PUBLIC_CALENDAR_EVENT_FIELDS}
    }
  }
`;

export interface PublicMapEventsQuery {
  publicMapEvents: PublicMapEvent[];
}

export const PUBLIC_MAP_EVENTS_QUERY = `
  query PublicMapEvents {
    publicMapEvents {
      ${PUBLIC_MAP_EVENT_FIELDS}
    }
  }
`;

export interface CurrentUserMapEventIdsQuery {
  currentUserMapEventIds: string[];
}

export const CURRENT_USER_MAP_EVENT_IDS_QUERY = `
  query CurrentUserMapEventIds {
    currentUserMapEventIds
  }
`;

export interface CurrentUserMyDayQueryVariables {
  date: string;
}

export interface CurrentUserMyDayQuery {
  currentUserMyDay: CurrentUserMyDay;
}

export const CURRENT_USER_MY_DAY_QUERY = `
  query CurrentUserMyDay($date: String!) {
    currentUserMyDay(date: $date) {
      generatedAt
      selectedDate
      minimumDate
      hasContent
      changes {
        kind revision reviewed previousName replacementId previousStart previousEnd previousLocation majorEventId ranked confirmed restriction
        event { id name emoji startDate endDate locationName }
        conflicts { id name emoji startDate endDate locationName }
      }
      currentEvent {
        ...CurrentUserMyDayEventFields
      }
      nextEvent {
        ...CurrentUserMyDayEventFields
      }
      laterEvents {
        ...CurrentUserMyDayEventFields
      }
      attention {
        id
        kind
        title
        description
        materialIcon
        route
        priority
        offlineCapable
      }
      weather {
        id
        kind
        title
        advice
        materialIcon
        eventId
        eventName
        forecastTime
        temperature
        uvIndex
        route
      }
    }
  }

  fragment CurrentUserMyDayEventFields on CurrentUserMyDayEvent {
    id
    name
    emoji
    startDate
    endDate
    locationDescription
    roles {
      kind
      label
    }
    attendanceAction {
      kind
      label
      materialIcon
      route
      offlineCapable
    }
    sportsActions {
      kind
      label
      materialIcon
      route
      offlineCapable
    }
    infoAction {
      kind
      label
      materialIcon
      route
      offlineCapable
    }
    mapAction {
      kind
      label
      materialIcon
      route
      offlineCapable
    }
  }
`;

export interface PublicEventQueryVariables {
  eventId: string;
}

export interface PublicEventQuery {
  publicEvent: PublicEvent;
}

export const PUBLIC_EVENT_QUERY = `
  query PublicEvent($eventId: String!) {
    publicEvent(id: $eventId) {
      ${PUBLIC_EVENT_PAGE_FIELDS}
    }
  }
`;

export interface PublicEventSubscriptionSummaryQueryVariables {
  eventId: string;
}

export interface PublicEventSubscriptionSummaryQuery {
  publicEventSubscriptionSummary: PublicEventSubscriptionSummary;
}

export const PUBLIC_EVENT_SUBSCRIPTION_SUMMARY_QUERY = `
  query PublicEventSubscriptionSummary($eventId: String!) {
    publicEventSubscriptionSummary(eventId: $eventId) {
      ${PUBLIC_EVENT_SUBSCRIPTION_SUMMARY_FIELDS}
    }
  }
`;

export interface PublicEventWeatherQueryVariables {
  eventId: string;
}

export interface PublicEventWeatherQuery {
  publicEventWeather: PublicEventWeather | null;
}

export const PUBLIC_EVENT_WEATHER_QUERY = `
  query PublicEventWeather($eventId: String!) {
    publicEventWeather(eventId: $eventId) {
      ${PUBLIC_EVENT_WEATHER_FIELDS}
    }
  }
`;

export interface PublicEventPageQueryVariables {
  eventId: string;
}

export interface PublicEventPageQuery {
  publicEvent: PublicEvent;
  publicEventSubscriptionSummary: PublicEventSubscriptionSummary;
  publicEventWeather: PublicEventWeather | null;
}

export const PUBLIC_EVENT_PAGE_QUERY = `
  query PublicEventPage($eventId: String!) {
    publicEvent(id: $eventId) {
      ${PUBLIC_EVENT_PAGE_FIELDS}
    }
    publicEventSubscriptionSummary(eventId: $eventId) {
      ${PUBLIC_EVENT_SUBSCRIPTION_SUMMARY_FIELDS}
    }
    publicEventWeather(eventId: $eventId) {
      ${PUBLIC_EVENT_WEATHER_FIELDS}
    }
  }
`;

export interface PublicMajorEventSubscriptionPageQueryVariables {
  majorEventId: string;
  includeInterests?: boolean;
}

export interface PublicMajorEventSubscriptionPageQuery {
  publicMajorEventSubscriptionPage: PublicMajorEventSubscriptionPage;
  currentUserInterests?: EventInterest[];
}

export const PUBLIC_MAJOR_EVENT_SUBSCRIPTION_PAGE_QUERY = `
  query PublicMajorEventSubscriptionPage($majorEventId: String!, $includeInterests: Boolean! = false) {
    currentUserInterests(majorEventId: $majorEventId) @include(if: $includeInterests) {
      id personId eventId eventGroupId majorEventId createdAt
    }
    publicMajorEventSubscriptionPage(majorEventId: $majorEventId) {
      majorEvent {
        ${PUBLIC_MAJOR_EVENT_SUBSCRIPTION_FIELDS}
      }
      events {
        ${PUBLIC_SUBSCRIPTION_EVENT_FIELDS}
      }
      subscriptionSummaries {
        ${PUBLIC_EVENT_SUBSCRIPTION_SUMMARY_FIELDS}
      }
    }
  }
`;

export interface PublicCertificateValidationQueryVariables {
  certificateId: string;
  turnstileToken?: string | null;
}

export interface PublicCertificateValidationQuery {
  publicCertificateValidation: PublicCertificateValidation | null;
}

export const PUBLIC_CERTIFICATE_VALIDATION_QUERY = `
  query PublicCertificateValidation($certificateId: String!, $turnstileToken: String) {
    publicCertificateValidation(certificateId: $certificateId, turnstileToken: $turnstileToken) {
      ${PUBLIC_CERTIFICATE_VALIDATION_FIELDS}
    }
  }
`;

export type PublicCertificateVerificationQueryVariables = PublicCertificateValidationQueryVariables;

export interface PublicCertificateVerificationQuery {
  publicCertificateVerification: PublicCertificateVerification;
}

export const PUBLIC_CERTIFICATE_VERIFICATION_QUERY = `
  query PublicCertificateVerification($certificateId: String!, $turnstileToken: String) {
    publicCertificateVerification(certificateId: $certificateId, turnstileToken: $turnstileToken) {
      revokedAt
      previewToken
      certificate {
        ${PUBLIC_CERTIFICATE_VALIDATION_FIELDS}
      }
    }
  }
`;

export interface RequestPublicCertificatePreviewMutationVariables {
  certificateId: string;
  previewToken: string;
}

export interface RequestPublicCertificatePreviewMutation {
  requestPublicCertificatePreview: PublicCertificatePreview | null;
}

export const REQUEST_PUBLIC_CERTIFICATE_PREVIEW_MUTATION = `
  mutation RequestPublicCertificatePreview($certificateId: String!, $previewToken: String!) {
    requestPublicCertificatePreview(certificateId: $certificateId, previewToken: $previewToken) {
      imagePath
    }
  }
`;

export interface DownloadPublicCertificateQueryVariables {
  certificateId: string;
}

export interface DownloadPublicCertificateQuery {
  downloadPublicCertificate: CertificateDownload;
}

export const DOWNLOAD_PUBLIC_CERTIFICATE_QUERY = `
  query DownloadPublicCertificate($certificateId: String!) {
    downloadPublicCertificate(certificateId: $certificateId) {
      ${CERTIFICATE_DOWNLOAD_FIELDS}
    }
  }
`;

export interface PublicPlatformStatsQuery {
  publicPlatformStats: PublicPlatformStats;
}

export const PUBLIC_PLATFORM_STATS_QUERY = `
  query PublicPlatformStats {
    publicPlatformStats {
      peopleCount
      eventsCount
      majorEventsCount
      certificatesCount
    }
  }
`;

export interface ServerVersionQuery {
  serverVersion: string;
}

export const SERVER_VERSION_QUERY = `
  query ServerVersion {
    serverVersion
  }
`;
