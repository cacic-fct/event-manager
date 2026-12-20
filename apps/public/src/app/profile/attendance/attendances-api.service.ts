import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Service, inject } from '@angular/core';
import {
  PUBLIC_ATTENDANCE_EVENT_FIELDS,
  PUBLIC_EVENT_GROUP_DETAIL_FIELDS,
  PUBLIC_MAJOR_EVENT_PROFILE_FIELDS,
  type CertificateDownload,
  type CertificateParticipationSummary,
  type CertificateScope,
  type EventTargetType,
  type PublicEvent,
  type PublicEventGroup,
} from '@cacic-fct/event-manager-public-contracts';
import { compareIsoDateDesc } from '@cacic-fct/shared-utils';
import type {
  Certificate,
  CertificateCatalogPage,
  CertificateSelectionGroup,
  CertificateTarget,
  CurrentUserEventAttendance,
  CurrentUserEventGroupSubscription,
  CurrentUserEventSubscription,
  CurrentUserMajorEventFeedItem,
  CurrentUserMajorEventSubscription,
  EventDetails,
  EventGroupDetails,
  MajorEventDetails,
  StandaloneCertificateFolderItem,
  SubscribedItem,
  SubscriptionsFeed,
} from '@cacic-fct/shared-utils';
import { EMPTY, Observable, catchError, expand, forkJoin, from, map, mergeMap, of, reduce, timeout } from 'rxjs';
import { graphqlError } from '../../shared/rate-limit-error';

export type {
  Certificate,
  CertificateSelectionGroup,
  CertificateTarget,
  CurrentUserEventAttendance,
  CurrentUserMajorEventFeedItem,
  CurrentUserMajorEventSubscription,
  EventDetails,
  EventGroupDetails,
  MajorEventDetails,
  StandaloneCertificateFolderItem,
  SubscribedItem,
  SubscriptionsFeed,
} from '@cacic-fct/shared-utils';
export type { CertificateDownload, PublicEvent, PublicEventGroup } from '@cacic-fct/event-manager-public-contracts';

export type CertificateArchiveDownload = {
  blob: Blob;
  fileName: string;
  cooldownSeconds: number;
};

type GraphqlVariable = string | number | boolean | null | undefined | readonly string[] | object;
type GraphqlVariables = Record<string, GraphqlVariable>;

interface GraphqlResponse<TData> {
  data?: TData;
  errors?: Array<{ message: string }>;
}

interface CurrentUserSubscriptionFeedSingleEventItem {
  type: 'SINGLE_EVENT';
  subscriptionId?: string | null;
  eventId: string;
  date: string;
  event: PublicEvent;
  participation: CurrentUserEventParticipation;
}

interface CurrentUserSubscriptionFeedEventGroupItem {
  type: 'EVENT_GROUP';
  subscriptionId: string;
  eventGroupId: string;
  date: string;
  eventGroup: PublicEventGroup;
  participation: CurrentUserEventParticipation;
}

type CurrentUserSubscriptionFeedItem =
  | CurrentUserSubscriptionFeedSingleEventItem
  | CurrentUserSubscriptionFeedEventGroupItem;

interface CurrentUserSubscriptionFeedResponse {
  items: CurrentUserSubscriptionFeedItem[];
}

interface CurrentUserEventParticipation {
  isInterested?: boolean;
  isSubscribed: boolean;
  isLecturer: boolean;
  hasIssuedCertificate: boolean;
  isSportsManager?: boolean;
}

export interface OrganizerEventInfo {
  lecturerInformation?: string | null;
  event: PublicEvent;
  subscriberCount: number;
  attendanceCount: number;
  onlineAttendanceCode?: string | null;
  canDownloadSubscriberList: boolean;
}

export interface OrganizerInfo {
  targetType: EventTargetType;
  targetId: string;
  title: string;
  events: OrganizerEventInfo[];
}

export interface LecturerProfile {
  pendingReview?: boolean | null;
  selfEditingBlocked: boolean;
  id: string;
  personId: string;
  displayName: string;
  biography?: string | null;
  publishGoogleUserPicture: boolean;
  googleUserPicture?: string | null;
  email?: string | null;
  whatsapp?: string | null;
  linkedin?: string | null;
}

export interface LecturerProfileInput {
  displayName: string;
  biography?: string | null;
  publishGoogleUserPicture?: boolean;
  email?: string | null;
  whatsapp?: string | null;
  linkedin?: string | null;
}

const CERTIFICATE_FIELDS = `
  id
  configId
  issuedAt
  config {
    id
    name
    scope
    certificateText
    certificateTemplate {
      id
      name
    }
  }
  certificateTemplate {
    id
    name
  }
`;

const PARTICIPATION_SUPPLEMENT_TIMEOUT_MS = 5_000;

const LECTURER_PROFILE_FIELDS = `
  id
  personId
  displayName
  biography
  selfEditingBlocked
  publishGoogleUserPicture
  googleUserPicture
  email
  whatsapp
  linkedin
  pendingReview
`;

@Service()
export class AttendancesApiService {
  private readonly http = inject(HttpClient);

  getCertificateParticipation(scope: CertificateScope, targetId: string): Observable<CertificateParticipationSummary> {
    return this.query<{ currentUserCertificateParticipation: CertificateParticipationSummary }>(
      `query CurrentUserCertificateParticipation($scope: CertificateScope!, $targetId: String!) {
        currentUserCertificateParticipation(scope: $scope, targetId: $targetId) { status actionTargetId }
      }`,
      { scope, targetId },
    ).pipe(map((data) => data.currentUserCertificateParticipation));
  }

  getSubscriptionsFeed(): Observable<SubscriptionsFeed> {
    return this.query<{
      currentUserMajorEventFeed: CurrentUserMajorEventFeedItem[];
      currentUserSubscriptionFeed: CurrentUserSubscriptionFeedResponse;
      currentUserStandaloneCertificateFolders: StandaloneCertificateFolderItem[];
      currentUserEventAttendances: CurrentUserEventAttendance[];
    }>(
      `
        query CurrentUserSubscriptionsFeed {
          currentUserMajorEventFeed {
            id
            majorEventId
            subscriptionStatus
            majorEvent {
              id
              name
              emoji
              startDate
              endDate
              sportsTournament {
                id
              }
            }
            participation {
              isSubscribed
              isInterested
              isLecturer
              hasIssuedCertificate
              isSportsManager
            }
          }

          currentUserSubscriptionFeed {
            items {
              type
              subscriptionId
              date

              eventId
              event {
                id
                name
                startDate
                endDate
                emoji
                type
                majorEventId
                eventGroupId
                eventGroup {
                  id
                  name
                  emoji
                }
              }

              eventGroupId
              eventGroup {
                id
                name
                emoji
              }

              participation {
                isSubscribed
                isInterested
                isLecturer
                hasIssuedCertificate
              }
            }
          }

          currentUserEventAttendances {
            eventId
            attendedAt
            event {
              id
              majorEventId
              eventGroupId
            }
          }

          currentUserStandaloneCertificateFolders {
            id
            name
            emoji
            certificates {
              ${CERTIFICATE_FIELDS}
            }
          }
        }

    `,
    ).pipe(
      map((data) => ({
        majorEventItems: data.currentUserMajorEventFeed,
        eventItems: this.mapSubscriptionFeedItems(data.currentUserSubscriptionFeed.items ?? []),
        standaloneCertificateFolders: data.currentUserStandaloneCertificateFolders ?? [],
        attendances: data.currentUserEventAttendances,
      })),
    );
  }

  private mapSubscriptionFeedItems(items: CurrentUserSubscriptionFeedItem[]): SubscribedItem[] {
    return items.map((item) => {
      if (item.type === 'SINGLE_EVENT') {
        return {
          __typename: 'SubscribedSingleEventItem',
          id: item.eventId,
          type: 'single',
          startDate: item.date,
          event: item.event,
          participation: item.participation,
        };
      }

      return {
        __typename: 'SubscribedEventGroupItem',
        id: item.subscriptionId ?? item.eventGroupId,
        type: 'group',
        startDate: item.date,
        eventGroup: item.eventGroup,
        events: [],
        participation: item.participation,
      };
    });
  }

  getMajorEventDetails(majorEventId: string): Observable<MajorEventDetails> {
    return forkJoin({
      details: this.query<{
        currentUserMajorEventSubscription: CurrentUserMajorEventSubscription | null;
        currentUserMajorEventEventSubscriptions: CurrentUserEventSubscription[];
        currentUserEventAttendances: CurrentUserEventAttendance[];
        publicEvents: PublicEvent[];
      }>(
        `
          query CurrentUserMajorEventDetails($majorEventId: String!) {
            currentUserMajorEventSubscription(majorEventId: $majorEventId) {
              canceledEvents { id name emoji startDate endDate }
              id
              majorEventId
              subscriptionStatus
              amountPaid
              paymentDate
              paymentTier
              majorEvent {
                ${PUBLIC_MAJOR_EVENT_PROFILE_FIELDS}
              }
            }
            currentUserMajorEventEventSubscriptions(majorEventId: $majorEventId) {
              eventId
              eventGroupSubscriptionId
              createdAt
              event {
                ${PUBLIC_ATTENDANCE_EVENT_FIELDS}
              }
            }
            currentUserEventAttendances(majorEventId: $majorEventId) {
              eventId
              attendedAt
            }
            publicEvents: currentUserParticipationEvents(majorEventId: $majorEventId) {
              ${PUBLIC_ATTENDANCE_EVENT_FIELDS}
            }
          }
        `,
        { majorEventId },
      ),
      feed: this.loadParticipationSupplement(this.getMajorEventFeedItem(majorEventId)),
      organizerInfo: this.getOrganizerInfo('major-event', majorEventId),
    }).pipe(
      map(({ details, feed, organizerInfo }) => {
        const publicEvents = details.publicEvents ?? [];
        const targetEventIds = new Set(publicEvents.map((event) => event.id));
        const attendances = details.currentUserEventAttendances.filter((attendance) =>
          targetEventIds.has(attendance.eventId),
        );
        const feedItem = feed.value;
        let majorEvent = feedItem?.majorEvent ?? null;
        if ('error' in feed && !details.currentUserMajorEventSubscription) {
          majorEvent =
            publicEvents.find((event) => event.majorEvent)?.majorEvent ??
            organizerInfo?.events.find(({ event }) => event.majorEvent)?.event.majorEvent ??
            null;
          if (!majorEvent || (attendances.length === 0 && !organizerInfo)) {
            throw feed.error;
          }
        }

        return {
          subscription: this.withDerivedNotSubscribedEvents(
            details.currentUserMajorEventSubscription,
            details.currentUserMajorEventEventSubscriptions ?? [],
            publicEvents,
          ),
          majorEvent,
          events: publicEvents,
          hasIssuedCertificate: feedItem?.participation.hasIssuedCertificate ?? false,
          isLecturer: Boolean(feedItem?.participation.isLecturer || organizerInfo),
          sportsRepresentativeTeams: feedItem?.sportsRepresentativeTeams ?? [],
          attendances,
        };
      }),
    );
  }

  getSubscriberInformationForEvents(eventIds: string[]) {
    return this.query<{ currentUserEventSubscriberInformationList: { eventId: string; content: string | null }[] }>(
      `query CurrentUserEventSubscriberInformationList($eventIds: [String!]!) {
        currentUserEventSubscriberInformationList(eventIds: $eventIds) { eventId content }
      }`,
      { eventIds },
    ).pipe(map((data) => data.currentUserEventSubscriberInformationList));
  }

  getSubscriberInformation(eventId: string) {
    return this.query<{ currentUserEventSubscriberInformation: { content: string | null } | null }>(
      `query CurrentUserEventSubscriberInformation($eventId: String!) {
        currentUserEventSubscriberInformation(eventId: $eventId) { content }
      }`,
      { eventId },
    ).pipe(map((data) => data.currentUserEventSubscriberInformation?.content ?? null));
  }

  getEventDetails(eventId: string): Observable<EventDetails> {
    return forkJoin({
      details: this.query<{
        currentUserEventSubscription: CurrentUserEventSubscription | null;
        currentUserEventAttendance: (CurrentUserEventAttendance & { event?: PublicEvent | null }) | null;
      }>(
        `
          query CurrentUserEventDetails($eventId: String!) {
            currentUserEventSubscription(eventId: $eventId) {
              eventId
              eventGroupSubscriptionId
              createdAt
              event {
                ${PUBLIC_ATTENDANCE_EVENT_FIELDS}
              }
            }
            currentUserEventAttendance(eventId: $eventId) {
              eventId
              attendedAt
              event {
                ${PUBLIC_ATTENDANCE_EVENT_FIELDS}
              }
            }
          }
        `,
        { eventId },
      ),
      certificates: this.loadParticipationSupplement(this.getCurrentUserCertificates('EVENT', eventId)),
      organizerInfo: this.getOrganizerInfo('event', eventId),
      publicEvent: this.getPublicEvent(eventId).pipe(
        timeout({ first: PARTICIPATION_SUPPLEMENT_TIMEOUT_MS }),
        catchError(() => of(null)),
      ),
    }).pipe(
      map(({ details, certificates, organizerInfo, publicEvent }) => {
        const subscription = this.isStandaloneEvent(details.currentUserEventSubscription?.event)
          ? details.currentUserEventSubscription
          : null;
        const organizerEvent = organizerInfo?.events[0]?.event ?? null;
        const fallbackEvent = this.resolveStandaloneEvent(
          publicEvent ?? details.currentUserEventAttendance?.event ?? null,
          organizerEvent,
        );
        const detailEvent = subscription?.event ?? fallbackEvent;
        const attendance = detailEvent ? details.currentUserEventAttendance : null;
        const isLecturer = Boolean(organizerInfo && detailEvent);
        if ('error' in certificates && !subscription && !attendance && !isLecturer) {
          throw certificates.error;
        }

        return {
          subscription,
          event: subscription ? null : fallbackEvent,
          hasIssuedCertificate: Boolean(certificates.value?.length),
          isLecturer,
          attendance,
        };
      }),
    );
  }

  getEventGroupDetails(eventGroupId: string): Observable<EventGroupDetails> {
    return forkJoin({
      details: this.query<{
        currentUserEventGroupSubscription: CurrentUserEventGroupSubscription | null;
        currentUserEventAttendances: CurrentUserEventAttendance[];
        publicEvents: PublicEvent[];
      }>(
        `
          query CurrentUserEventGroupDetails($eventGroupId: String!) {
            currentUserEventGroupSubscription(eventGroupId: $eventGroupId) {
              id
              eventGroupId
              createdAt
              eventGroup {
                ${PUBLIC_EVENT_GROUP_DETAIL_FIELDS}
              }
              events {
                ${PUBLIC_ATTENDANCE_EVENT_FIELDS}
              }
            }
            currentUserEventAttendances(eventGroupId: $eventGroupId) {
              eventId
              attendedAt
            }
            publicEvents: currentUserParticipationEvents(eventGroupId: $eventGroupId) {
              ${PUBLIC_ATTENDANCE_EVENT_FIELDS}
            }
          }
        `,
        { eventGroupId },
      ),
      certificates: this.loadParticipationSupplement(this.getCurrentUserCertificates('EVENT_GROUP', eventGroupId)),
      organizerInfo: this.getOrganizerInfo('event-group', eventGroupId),
    }).pipe(
      map(({ details, certificates, organizerInfo }) => {
        const subscribedEvents = details.currentUserEventGroupSubscription?.events ?? [];
        const subscription =
          details.currentUserEventGroupSubscription && this.isStandaloneEventGroup(subscribedEvents)
            ? details.currentUserEventGroupSubscription
            : null;
        const organizerEvents = organizerInfo?.events.map((item) => item.event) ?? [];
        const fallbackEvents = this.resolveStandaloneEvents(details.publicEvents ?? [], organizerEvents);
        const targetEvents = subscription?.events ?? fallbackEvents;
        const targetEventIds = new Set(targetEvents.map((event) => event.id));
        const eventGroup = subscription ? null : (fallbackEvents[0]?.eventGroup ?? null);
        const attendances = details.currentUserEventAttendances.filter((attendance) =>
          targetEventIds.has(attendance.eventId),
        );
        const isLecturer = Boolean(organizerInfo && (subscription || fallbackEvents.length > 0));
        if ('error' in certificates && !subscription && !(eventGroup && (attendances.length > 0 || isLecturer))) {
          throw certificates.error;
        }

        return {
          subscription,
          eventGroup,
          events: subscription ? [] : fallbackEvents,
          hasIssuedCertificate: Boolean(certificates.value?.length),
          isLecturer,
          attendances,
        };
      }),
    );
  }

  getOrganizerInfo(targetType: EventTargetType, targetId: string): Observable<OrganizerInfo | null> {
    return this.getOrganizerInfoStrict(targetType, targetId).pipe(
      timeout({ first: PARTICIPATION_SUPPLEMENT_TIMEOUT_MS }),
      catchError(() => of(null)),
    );
  }

  getOrganizerInfoStrict(targetType: EventTargetType, targetId: string): Observable<OrganizerInfo | null> {
    return this.query<{ currentUserOrganizerInfo: OrganizerInfo | null }>(
      `
        query CurrentUserOrganizerInfo($targetType: String!, $targetId: String!) {
          currentUserOrganizerInfo(targetType: $targetType, targetId: $targetId) {
            targetType
            targetId
            title
            events {
              lecturerInformation
              subscriberCount
              attendanceCount
              onlineAttendanceCode
              canDownloadSubscriberList
              event {
                ${PUBLIC_ATTENDANCE_EVENT_FIELDS}
              }
            }
          }
        }
      `,
      { targetType, targetId },
    ).pipe(map((data) => data.currentUserOrganizerInfo));
  }

  getCurrentUserLecturerProfile(): Observable<LecturerProfile | null> {
    return this.query<{ currentUserLecturerProfile: LecturerProfile | null }>(
      `
        query CurrentUserLecturerProfile {
          currentUserLecturerProfile {
            ${LECTURER_PROFILE_FIELDS}
          }
        }
      `,
    ).pipe(map((data) => data.currentUserLecturerProfile));
  }

  upsertCurrentUserLecturerProfile(input: LecturerProfileInput): Observable<LecturerProfile> {
    return this.query<{ upsertCurrentUserLecturerProfile: LecturerProfile }>(
      `
        mutation UpsertCurrentUserLecturerProfile($input: LecturerProfileUpsertInput!) {
          upsertCurrentUserLecturerProfile(input: $input) {
            ${LECTURER_PROFILE_FIELDS}
          }
        }
      `,
      { input },
    ).pipe(map((data) => data.upsertCurrentUserLecturerProfile));
  }

  downloadEventSubscriberList(eventId: string): Observable<CertificateDownload> {
    return this.query<{ downloadCurrentUserEventSubscriberList: CertificateDownload }>(
      `
        query DownloadCurrentUserEventSubscriberList($eventId: String!) {
          downloadCurrentUserEventSubscriberList(eventId: $eventId) {
            fileName
            mimeType
            contentBase64
          }
        }
      `,
      { eventId },
    ).pipe(map((data) => data.downloadCurrentUserEventSubscriberList));
  }

  getCurrentUserCertificatesForTargets(targets: CertificateTarget[]): Observable<Certificate[]> {
    if (targets.length === 0) {
      return of([]);
    }

    const uniqueTargets = [
      ...new Map(targets.map((target) => [`${target.scope}:${target.targetId}`, target])).values(),
    ];
    return from(uniqueTargets).pipe(
      mergeMap((target) => this.getCurrentUserCertificates(target.scope, target.targetId), 4),
      reduce((certificates, group) => [...certificates, ...group], [] as Certificate[]),
      map((certificates) => this.deduplicateCertificates(certificates)),
    );
  }

  downloadCurrentUserCertificate(certificateId: string): Observable<CertificateDownload> {
    return this.query<{ downloadCurrentUserCertificate: CertificateDownload }>(
      `
        query DownloadCurrentUserCertificate($certificateId: String!) {
          downloadCurrentUserCertificate(certificateId: $certificateId) {
            fileName
            mimeType
            contentBase64
          }
        }
      `,
      { certificateId },
    ).pipe(map((data) => data.downloadCurrentUserCertificate));
  }

  getCertificateArchiveCooldown(): Observable<{ cooldownSeconds: number }> {
    return this.query<{ currentUserCertificateArchiveStatus: { cooldownSeconds: number } }>(
      `
      query CurrentUserCertificateArchiveStatus {
        currentUserCertificateArchiveStatus { cooldownSeconds }
      }
    `,
    ).pipe(map((data) => data.currentUserCertificateArchiveStatus));
  }

  getCurrentUserCertificateCatalog(): Observable<CertificateSelectionGroup[]> {
    const loadPage = (cursor?: string) =>
      this.query<{ currentUserCertificateCatalog: CertificateCatalogPage }>(
        `
        query CurrentUserCertificateCatalog($cursor: String) {
          currentUserCertificateCatalog(cursor: $cursor) {
            items {
              targetType
              targetId
              certificate { ${CERTIFICATE_FIELDS} }
            }
            nextCursor
          }
        }
      `,
        { cursor },
      ).pipe(map((data) => data.currentUserCertificateCatalog));

    return loadPage().pipe(
      expand((page) => (page.nextCursor ? loadPage(page.nextCursor) : EMPTY), 1),
      reduce((groups, page) => {
        for (const item of page.items) {
          const key = `${item.targetType}:${item.targetId}`;
          const group = groups.get(key) ?? { targetType: item.targetType, targetId: item.targetId, certificates: [] };
          group.certificates.push(item.certificate);
          groups.set(key, group);
        }
        return groups;
      }, new Map<string, CertificateSelectionGroup>()),
      map((groups) => [...groups.values()]),
    );
  }

  downloadCurrentUserCertificatesArchive(certificateIds: readonly string[]): Observable<CertificateArchiveDownload> {
    return this.http
      .post(
        '/api/current-user/certificates/archive.zip',
        { certificateIds },
        { observe: 'response', responseType: 'blob' },
      )
      .pipe(
        map((response) => ({
          blob: this.requireDownloadBody(response.body),
          fileName: this.readDownloadFileName(response.headers.get('content-disposition')),
          cooldownSeconds: this.readArchiveCooldownSeconds(response.headers),
        })),
      );
  }

  private getCurrentUserCertificates(scope: CertificateScope, targetId: string): Observable<Certificate[]> {
    const pageSize = 100;
    const loadPage = (afterId?: string): Observable<Certificate[]> =>
      this.query<{ currentUserCertificates: Certificate[] }>(
        `
        query CurrentUserCertificates($scope: CertificateScope!, $targetId: String!, $take: Int!, $afterId: String) {
          currentUserCertificates(scope: $scope, targetId: $targetId, take: $take, afterId: $afterId) {
            ${CERTIFICATE_FIELDS}
          }
        }
      `,
        { scope, targetId, take: pageSize, afterId },
      ).pipe(map((data) => data.currentUserCertificates));

    return loadPage().pipe(
      expand((page) => (page.length === pageSize ? loadPage(page[page.length - 1].id) : EMPTY), 1),
      reduce((certificates, page) => [...certificates, ...page], [] as Certificate[]),
    );
  }

  private readDownloadFileName(contentDisposition: string | null): string {
    const encodedMatch = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(contentDisposition ?? '');
    const fileName = encodedMatch
      ? decodeURIComponent(encodedMatch[1])
      : /filename="?([^";]+)"?/i.exec(contentDisposition ?? '')?.[1];
    return fileName?.replace(/[\\/]/g, '') || 'certificados.zip';
  }

  private requireDownloadBody(body: Blob | null): Blob {
    if (!body) {
      throw new Error('O arquivo de certificados não foi retornado pelo servidor.');
    }

    return body;
  }

  private readArchiveCooldownSeconds(headers: HttpHeaders): number {
    if (headers.get('x-ratelimit-disabled') === 'true') {
      return 0;
    }
    const cooldownUntil = this.readNonNegativeIntegerHeader(headers, 'x-ratelimit-cooldown-until');
    if (cooldownUntil > 0) {
      return Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
    }
    const cooldownSeconds = this.readNonNegativeIntegerHeader(headers, 'x-ratelimit-cooldown-seconds');
    if (cooldownSeconds > 0) {
      return cooldownSeconds;
    }

    if (headers.has('x-ratelimit-cooldown-seconds')) {
      return 0;
    }
    return this.readNonNegativeIntegerHeader(headers, 'ratelimit-remaining') === 0
      ? this.readNonNegativeIntegerHeader(headers, 'ratelimit-reset')
      : 0;
  }

  private readNonNegativeIntegerHeader(headers: HttpHeaders, name: string): number {
    const value = headers.get(name)?.trim();
    if (!value || !/^\d+$/.test(value)) {
      return 0;
    }

    return Number(value);
  }

  private getPublicEvent(eventId: string): Observable<PublicEvent | null> {
    return this.query<{ publicEvent: PublicEvent }>(
      `
        query PublicEventForAttendanceDetails($eventId: String!) {
          publicEvent(id: $eventId) {
            ${PUBLIC_ATTENDANCE_EVENT_FIELDS}
          }
        }
      `,
      { eventId },
    ).pipe(map((data) => data.publicEvent));
  }

  private getMajorEventFeedItem(majorEventId: string): Observable<CurrentUserMajorEventFeedItem | null> {
    return this.query<{
      currentUserMajorEventFeed: CurrentUserMajorEventFeedItem[];
    }>(
      `
        query CurrentUserMajorEventFeedItem($majorEventId: String!) {
          currentUserMajorEventFeed(majorEventId: $majorEventId) {
            id
            majorEventId
            subscriptionStatus
            amountPaid
            paymentDate
            paymentTier
            sportsRepresentativeTeams {
              id
              name
            }
            majorEvent {
              ${PUBLIC_MAJOR_EVENT_PROFILE_FIELDS}
            }
            participation {
              isSubscribed
              isInterested
              isLecturer
              hasIssuedCertificate
              isSportsManager
            }
          }
        }
      `,
      { majorEventId },
    ).pipe(map((data) => data.currentUserMajorEventFeed.find((item) => item.majorEventId === majorEventId) ?? null));
  }

  private withDerivedNotSubscribedEvents(
    subscription: CurrentUserMajorEventSubscription | null,
    eventSubscriptions: CurrentUserEventSubscription[],
    publicEvents: PublicEvent[],
  ): CurrentUserMajorEventSubscription | null {
    if (!subscription) {
      return null;
    }

    const selectedEvents = eventSubscriptions.map((eventSubscription) => eventSubscription.event);
    const selectedEventIds = new Set(selectedEvents.map((event) => event.id));
    const notSubscribedEvents = publicEvents.filter((event) => !selectedEventIds.has(event.id));

    return {
      ...subscription,
      selectedEvents,
      notSubscribedEvents,
    };
  }

  private isStandaloneEvent(event: PublicEvent | null | undefined): event is PublicEvent {
    return Boolean(event && !event.majorEventId && !event.eventGroupId);
  }

  private isStandaloneEventGroup(events: PublicEvent[]): boolean {
    return events.length > 0 && events.every((event) => !event.majorEventId);
  }

  private resolveStandaloneEvent(
    publicEvent: PublicEvent | null | undefined,
    organizerEvent: PublicEvent | null | undefined,
  ): PublicEvent | null {
    if (this.isStandaloneEvent(publicEvent)) {
      return publicEvent;
    }

    if (this.isStandaloneEvent(organizerEvent)) {
      return organizerEvent;
    }

    return null;
  }

  private resolveStandaloneEvents(publicEvents: PublicEvent[], organizerEvents: PublicEvent[]): PublicEvent[] {
    if (this.isStandaloneEventGroup(organizerEvents)) {
      return organizerEvents;
    }

    if (this.isStandaloneEventGroup(publicEvents)) {
      return publicEvents;
    }

    return [];
  }

  private query<TData>(query: string, variables?: GraphqlVariables): Observable<TData> {
    return this.http.post<GraphqlResponse<TData>>('/api/graphql', { query, variables }).pipe(
      map((response) => {
        if (response.errors?.length) {
          throw graphqlError(response.errors);
        }

        if (!response.data) {
          throw new Error('Resposta GraphQL sem dados.');
        }

        return response.data;
      }),
    );
  }

  // A failed supplement only blocks the detail when it could contain the sole evidence of participation.
  private loadParticipationSupplement<T>(request: Observable<T>) {
    return request.pipe(
      timeout({ first: PARTICIPATION_SUPPLEMENT_TIMEOUT_MS }),
      map((value) => ({ value })),
      catchError((error: unknown) => of({ value: null, error })),
    );
  }

  private deduplicateCertificates(certificates: Certificate[]): Certificate[] {
    const certificatesById = new Map<string, Certificate>();
    for (const certificate of certificates) {
      certificatesById.set(certificate.id, certificate);
    }

    return [...certificatesById.values()].sort((left, right) => compareIsoDateDesc(left.issuedAt, right.issuedAt));
  }
}
