import { HttpClient } from '@angular/common/http';
import { Service, inject } from '@angular/core';
import {
  PUBLIC_EVENT_PAGE_FIELDS,
  PUBLIC_EVENT_SUBSCRIPTION_SUMMARY_FIELDS,
  PUBLIC_EVENT_WEATHER_FIELDS,
  type GraphqlResponse,
  type GraphqlVariables,
  type PublicEvent,
  type PublicEventSubscriptionSummary,
  type PublicEventWeather,
  type RequiredImageLicenseAgreementInterruption,
  type SubmitPublicEventFormResponseInput,
} from '@cacic-fct/event-manager-public-contracts';
import type { CurrentUserEventAttendance, CurrentUserEventSubscription } from '@cacic-fct/shared-utils';
import { getAttendanceByEventId } from '@cacic-fct/shared-utils';
import { Observable, map } from 'rxjs';
import type { ParticipationEventStatus } from '../../shared/participation-status-icons';
import { graphqlError, NotFoundGraphqlError } from '../../shared/rate-limit-error';

export type { PublicEventSubscriptionSummary, PublicEventWeather } from '@cacic-fct/event-manager-public-contracts';

export interface EventPageData {
  event: PublicEvent;
  subscriptionSummary: PublicEventSubscriptionSummary;
  weather: PublicEventWeather | null;
  currentUserSubscription: CurrentUserEventSubscription | null;
  currentUserAttendance: CurrentUserEventAttendance | null;
  preview?: {
    previewAt: string;
    expiresAt: string;
  } | null;
}

@Service()
export class EventApiService {
  private readonly http = inject(HttpClient);

  getEventPageData(eventId: string, includeCurrentUser: boolean): Observable<EventPageData> {
    return this.query<{
      publicEvent: PublicEvent;
      publicEventSubscriptionSummary: PublicEventSubscriptionSummary;
      publicEventWeather: PublicEventWeather | null;
      currentUserEventSubscription?: CurrentUserEventSubscription | null;
      currentUserEventAttendance?: CurrentUserEventAttendance | null;
    }>(
      `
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
          ${
            includeCurrentUser
              ? `
          currentUserEventSubscription(eventId: $eventId) {
            eventId
            eventGroupSubscriptionId
            createdAt
            imageLicenseAgreementAccepted
            event {
              id
            }
          }
          currentUserEventAttendance(eventId: $eventId) {
            eventId
            attendedAt
          }
          `
              : ''
          }
        }
      `,
      { eventId },
    ).pipe(
      map((data) => ({
        event: data.publicEvent,
        subscriptionSummary: data.publicEventSubscriptionSummary,
        weather: data.publicEventWeather,
        currentUserSubscription: data.currentUserEventSubscription ?? null,
        currentUserAttendance: data.currentUserEventAttendance ?? null,
      })),
    );
  }

  getPreviewEventPageData(previewToken: string): Observable<EventPageData> {
    return this.query<{
      publicationPreview: {
        previewAt: string;
        expiresAt: string;
        event: PublicEvent | null;
      };
    }>(
      `
        query PublicationPreviewEvent($previewToken: String!) {
          publicationPreview(previewToken: $previewToken) {
            previewAt
            expiresAt
            event {
              ${PUBLIC_EVENT_PAGE_FIELDS}
            }
          }
        }
      `,
      { previewToken },
    ).pipe(
      map((data) => {
        const event = data.publicationPreview.event;
        if (!event) {
          throw new NotFoundGraphqlError('Pré-visualização sem evento.');
        }

        return {
          event,
          subscriptionSummary: {
            eventId: event.id,
            hasAvailableSlots: true,
            availableSlots: null,
            projectedQueuePosition: 1,
          },
          weather: null,
          currentUserSubscription: null,
          currentUserAttendance: null,
          preview: {
            previewAt: data.publicationPreview.previewAt,
            expiresAt: data.publicationPreview.expiresAt,
          },
        };
      }),
    );
  }

  listPublicEventGroupEvents(
    eventGroupId: string,
    programAfter?: Pick<PublicEvent, 'id' | 'startDate'>,
  ): Observable<PublicEvent[]> {
    return this.query<{ publicEvents: PublicEvent[] }>(
      `
        query PublicEventGroupEvents($eventGroupId: String!, $programAfter: PublicEventProgramCursorInput) {
          publicEvents(eventGroupId: $eventGroupId, programAfter: $programAfter, take: 100, oldestFirst: true) {
            ${PUBLIC_EVENT_PAGE_FIELDS}
          }
        }
      `,
      { eventGroupId, programAfter },
    ).pipe(map((data) => data.publicEvents));
  }

  getMajorEventGroupParticipation(majorEventId: string, eventGroupId: string, events: PublicEvent[]) {
    return this.query<{
      currentUserMajorEventEventSubscriptions: Pick<CurrentUserEventSubscription, 'eventId'>[];
      currentUserEventAttendances: CurrentUserEventAttendance[];
    }>(
      `
        query CurrentUserMajorEventGroupParticipation($majorEventId: String!, $eventGroupId: String!) {
          currentUserMajorEventEventSubscriptions(majorEventId: $majorEventId) {
            eventId
          }
          currentUserEventAttendances(eventGroupId: $eventGroupId) {
            eventId
            attendedAt
          }
        }
      `,
      { majorEventId, eventGroupId },
    ).pipe(
      map((data) => {
        const subscribedIds = new Set(data.currentUserMajorEventEventSubscriptions.map(({ eventId }) => eventId));
        const attendanceByEvent = getAttendanceByEventId(data.currentUserEventAttendances);
        const statuses: Record<string, ParticipationEventStatus> = {};
        for (const { id } of events) {
          const isSubscribed = subscribedIds.has(id);
          const attendanceAt = attendanceByEvent.get(id)?.attendedAt;
          if (isSubscribed || attendanceAt) statuses[id] = { isSubscribed, attendanceAt };
        }
        return statuses;
      }),
    );
  }

  listRequiredImageLicenseAgreementInterruptions(): Observable<RequiredImageLicenseAgreementInterruption[]> {
    return this.query<{
      currentUserRequiredImageLicenseAgreementInterruptions: RequiredImageLicenseAgreementInterruption[];
    }>(
      `
        query CurrentUserRequiredImageLicenseAgreementInterruptions {
          currentUserRequiredImageLicenseAgreementInterruptions {
            targetType
            eventId
            majorEventId
            rankedSubscriptionEnabled
            displayOrder
          }
        }
      `,
    ).pipe(map((data) => data.currentUserRequiredImageLicenseAgreementInterruptions));
  }

  subscribeToEvent(
    eventId: string,
    formResponses?: SubmitPublicEventFormResponseInput[],
    imageLicenseAgreementAccepted?: boolean,
    recovery?: { fromEventId: string; reviewRevision: string },
  ): Observable<PublicEvent> {
    return this.query<{ subscribeCurrentUserStandaloneEvent: PublicEvent }>(
      `
        mutation SubscribeCurrentUserStandaloneEvent(
          $eventId: String!
          $formResponses: [SubmitEventFormResponseInput!]
          $fromEventId: String
          $reviewRevision: String
          $imageLicenseAgreementAccepted: Boolean
        ) {
          subscribeCurrentUserStandaloneEvent(
            eventId: $eventId,
            formResponses: $formResponses,
            fromEventId: $fromEventId
            reviewRevision: $reviewRevision
            imageLicenseAgreementAccepted: $imageLicenseAgreementAccepted
          ) {
            id
          }
        }
      `,
      {
        eventId,
        formResponses,
        ...recovery,
        ...(imageLicenseAgreementAccepted === undefined ? {} : { imageLicenseAgreementAccepted }),
      },
    ).pipe(map((data) => data.subscribeCurrentUserStandaloneEvent));
  }

  unsubscribeFromEvent(eventId: string): Observable<PublicEvent> {
    return this.query<{ unsubscribeCurrentUserStandaloneEvent: PublicEvent }>(
      `
        mutation UnsubscribeCurrentUserStandaloneEvent($eventId: String!) {
          unsubscribeCurrentUserStandaloneEvent(eventId: $eventId) {
            id
          }
        }
      `,
      { eventId },
    ).pipe(map((data) => data.unsubscribeCurrentUserStandaloneEvent));
  }

  confirmAttendance(eventId: string, code: string): Observable<CurrentUserEventAttendance> {
    return this.query<{
      confirmCurrentUserOnlineAttendance: CurrentUserEventAttendance;
    }>(
      `
        mutation ConfirmCurrentUserOnlineAttendance($eventId: String!, $code: String!) {
          confirmCurrentUserOnlineAttendance(input: { eventId: $eventId, code: $code }) {
            eventId
            attendedAt
          }
        }
      `,
      { eventId, code },
    ).pipe(map((data) => data.confirmCurrentUserOnlineAttendance));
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
}
