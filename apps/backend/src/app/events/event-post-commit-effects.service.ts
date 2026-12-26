import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { buildBullMqJobId } from '../queues/bullmq-job-id';
import { EVENT_SCHEDULE_QUEUE, type EventInformationJob } from './event-subscriber-information';
import { formatEventLocation } from '@cacic-fct/shared-utils';
import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { EventType, Prisma, PublicationState } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import { OnlineAttendanceNotificationJobsService } from '../attendance/online-attendance-notification-jobs.service';
import { ANONYMOUS_AUDIENCE, audienceContext } from '../audiences/audience-context';
import { PrismaService } from '../prisma/prisma.service';
import { EventSitemapService } from '../public-events/event-sitemap.service';
import { TypesenseSearchService } from '../search/typesense-search.service';
import {
  PUBLIC_CATALOG_REALTIME_CHANNEL,
  createPublicCatalogInvalidation,
} from '../realtime/public-catalog-invalidation';
import { RealtimeInvalidationService } from '../realtime/realtime-invalidation.service';

export interface EventPostCommitRecord {
  id: string;
  name: string;
  emoji: string;
  type: EventType;
  description: string | null;
  shortDescription: string | null;
  locationDescription: string | null;
  locationName?: string | null;
  isVirtual?: boolean;
  majorEventId: string | null;
  eventGroupId: string | null;
  shouldIssueCertificate: boolean;
  shouldCollectAttendance: boolean;
  isOnlineAttendanceAllowed: boolean;
  onlineAttendanceCode: string | null;
  onlineAttendanceStartDate: Date | null;
  onlineAttendanceEndDate: Date | null;
  isPubliclyListed: boolean;
  publicationState: PublicationState;
  startDate: Date;
  endDate: Date;
}

export interface EventGroupPostCommitRecord {
  id: string;
  name: string;
  emoji?: string;
  majorEventId?: string | null;
}

export interface PostCommitSyncOptions {
  throwOnSearchError?: boolean;
  throwOnRealtimeError?: boolean;
}

const EVENT_EFFECTS_SELECT = {
  id: true,
  name: true,
  emoji: true,
  type: true,
  description: true,
  shortDescription: true,
  locationDescription: true,
  locationName: true,
  isVirtual: true,
  majorEventId: true,
  eventGroupId: true,
  shouldIssueCertificate: true,
  shouldCollectAttendance: true,
  isOnlineAttendanceAllowed: true,
  onlineAttendanceCode: true,
  onlineAttendanceStartDate: true,
  onlineAttendanceEndDate: true,
  isPubliclyListed: true,
  publicationState: true,
  startDate: true,
  endDate: true,
  deletedAt: true,
} satisfies Prisma.EventSelect;

const EVENT_GROUP_EFFECTS_SELECT = {
  id: true,
  name: true,
  emoji: true,
  majorEventId: true,
  deletedAt: true,
} satisfies Prisma.EventGroupSelect;

@Injectable()
export class EventPostCommitEffectsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EventPostCommitEffectsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly typesenseSearch: TypesenseSearchService,
    private readonly sitemap: EventSitemapService,
    private readonly onlineAttendanceNotifications: OnlineAttendanceNotificationJobsService,
    @Inject(RealtimeInvalidationService)
    @Optional()
    private readonly realtime: Pick<RealtimeInvalidationService, 'publish' | 'scope'> = {
      scope: (channel) => channel,
      publish: async () => ({}),
    },
    @Optional() @InjectQueue(EVENT_SCHEDULE_QUEUE) private readonly queue?: Queue<EventInformationJob>,
  ) {}

  private schedulePoll?: NodeJS.Timeout;
  private drainingScheduleNotices = false;

  onModuleInit() {
    if (!this.queue) return;
    this.schedulePoll = setInterval(() => void this.flushScheduleNotices(), 30_000);
    this.schedulePoll.unref();
    this.requestScheduleNoticeFlush();
  }

  requestScheduleNoticeFlush() {
    if (this.schedulePoll) void this.flushScheduleNotices();
  }

  onModuleDestroy() {
    clearInterval(this.schedulePoll);
    this.schedulePoll = undefined;
  }

  private async flushScheduleNotices() {
    if (this.drainingScheduleNotices) return;
    this.drainingScheduleNotices = true;
    try {
      // Older replicas may still commit to the previous outbox during a rolling deployment.
      await this.prisma.$executeRaw`
        WITH batch AS (
          SELECT "eventId", "revision", "canceled"
          FROM "EventScheduleNotificationOutbox"
          ORDER BY "revision", "eventId", "canceled"
          LIMIT 50 FOR UPDATE SKIP LOCKED
        ), moved AS (
          DELETE FROM "EventScheduleNotificationOutbox" AS old USING batch
          WHERE (old."eventId", old."revision", old."canceled") =
                (batch."eventId", batch."revision", batch."canceled")
          RETURNING old."eventId", old."revision", old."canceled"
        )
        INSERT INTO "EventScheduleDeliveryOutbox" ("eventId", "revision", "canceled")
        SELECT "eventId", "revision", "canceled" FROM moved ON CONFLICT DO NOTHING
      `;
      const pending = await this.prisma.eventScheduleDeliveryOutbox.findMany({
        where: { nextDispatchAt: { lte: new Date() } },
        orderBy: [{ nextDispatchAt: 'asc' }, { revision: 'asc' }, { eventId: 'asc' }, { canceled: 'asc' }],
        take: 50,
      });
      for (const item of pending) {
        if (!this.schedulePoll) break;
        await this.dispatchScheduleNotice(item);
      }
    } catch {
      this.logger.warn('Não foi possível consultar os avisos de programação pendentes.');
    } finally {
      this.drainingScheduleNotices = false;
    }
  }

  private async dispatchScheduleNotice(item: {
    eventId: string;
    revision: Date;
    canceled: boolean;
    nextDispatchAt: Date;
  }) {
    const { eventId, revision, canceled, nextDispatchAt } = item;
    try {
      const claim = await this.prisma.eventScheduleDeliveryOutbox.updateMany({
        where: { eventId, revision, canceled, nextDispatchAt },
        data: { nextDispatchAt: new Date(Date.now() + 60_000) },
      });
      if (!claim.count) return;
      const change = canceled ? 'CANCELED' : 'RESCHEDULED';
      const version = revision.toISOString();
      await this.queue?.add(
        'schedule-change',
        { eventId, revision: version, change },
        {
          jobId: buildBullMqJobId('schedule-change', eventId, version, change),
          attempts: 5,
          backoff: { type: 'exponential', delay: 30000 },
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    } catch {
      this.logger.warn('O aviso de programação permanece pendente para uma nova tentativa.');
    }
  }

  async upsertEvent(event: EventPostCommitRecord): Promise<void> {
    try {
      await this.runAsSystem(async () => {
        await this.sitemap.refresh();
        await this.upsertEventSearchDocument(event);
        await this.onlineAttendanceNotifications.scheduleEvent(event);
      });
    } finally {
      await this.publishInvalidationsBestEffort('event');
    }
  }

  async deleteEvent(eventId: string): Promise<void> {
    try {
      await this.runAsSystem(async () => {
        await this.sitemap.refresh();
        await this.typesenseSearch.deleteEvent(eventId);
      });
    } finally {
      await this.publishInvalidationsBestEffort('event');
    }
  }

  async syncEvent(eventId: string): Promise<void> {
    await this.syncEvents([eventId]);
  }

  /** Text-only changes refresh public projections without scheduling notifications. */
  async syncEventContent(eventId: string): Promise<void> {
    await this.runAsSystem(async () => {
      const event = await this.prisma.event.findUnique({ where: { id: eventId }, select: EVENT_EFFECTS_SELECT });
      if (!event || event.deletedAt) await this.typesenseSearch.deleteEvent(eventId, true);
      else await this.upsertEventSearchDocument(event, true);
      await this.sitemap.refresh();
    });
    await this.publishInvalidations('event');
  }

  async syncEvents(eventIds: readonly string[], options: PostCommitSyncOptions = {}): Promise<void> {
    const uniqueIds = [...new Set(eventIds.filter(Boolean))];
    if (uniqueIds.length === 0) {
      return;
    }

    const projections = this.runAsSystem(() => this.syncEventProjections(uniqueIds, options));
    if (options.throwOnRealtimeError) {
      const results = await Promise.allSettled([projections, this.publishInvalidations('event', true)]);
      const failures = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, 'Falha na atualização do catálogo de atividades.');
      return;
    }

    try {
      await projections;
    } finally {
      await this.publishInvalidationsBestEffort('event');
    }
  }

  private async syncEventProjections(eventIds: string[], options: PostCommitSyncOptions): Promise<void> {
    const throwOnSearchError = options.throwOnSearchError && this.typesenseSearch.isEnabled();
    const fetchEvents = async () => {
      const events = await this.prisma.event.findMany({
        where: { id: { in: eventIds } },
        select: EVENT_EFFECTS_SELECT,
      });
      return new Map(events.map((event) => [event.id, event]));
    };

    await this.sitemap.refresh();
    const events = await fetchEvents();
    const results = await Promise.allSettled(
      eventIds.map(async (eventId) => {
        const event = events.get(eventId);
        if (!event || event.deletedAt) {
          if (throwOnSearchError) await this.typesenseSearch.deleteEvent(eventId, true);
          else await this.typesenseSearch.deleteEvent(eventId);
          return;
        }
        await this.upsertEventSearchDocument(event, throwOnSearchError);
        await this.onlineAttendanceNotifications.scheduleEvent(event);
      }),
    );
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;

    // A concurrent edit or deletion can finish projecting while this worker writes an older snapshot.
    // Keep the durable work pending so the next attempt projects the current state.
    if (options.throwOnSearchError && !isDeepStrictEqual(events, await fetchEvents())) {
      throw new Error('As atividades mudaram durante a atualização das projeções de programação.');
    }
  }

  async upsertEventGroup(eventGroup: EventGroupPostCommitRecord): Promise<void> {
    try {
      await this.runAsSystem(async () => {
        await this.sitemap.refresh();
        await this.typesenseSearch.upsertEventGroup(eventGroup);
      });
    } finally {
      await this.publishInvalidationsBestEffort('event-group');
    }
  }

  async deleteEventGroup(eventGroupId: string): Promise<void> {
    try {
      await this.runAsSystem(async () => {
        await this.sitemap.refresh();
        await this.typesenseSearch.deleteEventGroup(eventGroupId);
      });
    } finally {
      await this.publishInvalidationsBestEffort('event-group');
    }
  }

  async syncEventGroup(eventGroupId: string): Promise<void> {
    await this.syncEventGroups([eventGroupId]);
  }

  async syncEventGroups(eventGroupIds: readonly string[], options: PostCommitSyncOptions = {}): Promise<void> {
    const uniqueIds = [...new Set(eventGroupIds.filter(Boolean))];
    if (uniqueIds.length === 0) {
      return;
    }

    try {
      await this.runAsSystem(async () => {
        const eventGroups = await this.prisma.eventGroup.findMany({
          where: { id: { in: uniqueIds } },
          select: EVENT_GROUP_EFFECTS_SELECT,
        });
        const eventGroupsById = new Map(eventGroups.map((eventGroup) => [eventGroup.id, eventGroup]));

        await Promise.all(
          uniqueIds.map((eventGroupId) => {
            const eventGroup = eventGroupsById.get(eventGroupId);
            if (!eventGroup || eventGroup.deletedAt) {
              return options.throwOnSearchError
                ? this.typesenseSearch.deleteEventGroup(eventGroupId, true)
                : this.typesenseSearch.deleteEventGroup(eventGroupId);
            }
            const document = {
              id: eventGroup.id,
              name: eventGroup.name,
              emoji: eventGroup.emoji,
              majorEventId: eventGroup.majorEventId,
            };
            return options.throwOnSearchError
              ? this.typesenseSearch.upsertEventGroup(document, true)
              : this.typesenseSearch.upsertEventGroup(document);
          }),
        );
      });
    } finally {
      await this.publishInvalidationsBestEffort('event-group');
    }
  }

  private async publishInvalidations(domain: 'event' | 'event-group', throwOnError = false): Promise<void> {
    const payload = {
      type: 'CATALOG_INVALIDATED',
      domain,
      occurredAt: new Date().toISOString(),
    };
    const options: [] | [{ throwOnError: boolean }] = throwOnError ? [{ throwOnError }] : [];
    await Promise.all([
      this.realtime.publish(this.realtime.scope('admin-workspace'), payload, ...options),
      this.realtime.publish(
        this.realtime.scope(PUBLIC_CATALOG_REALTIME_CHANNEL),
        createPublicCatalogInvalidation(),
        ...options,
      ),
    ]);
  }

  private async publishInvalidationsBestEffort(domain: 'event' | 'event-group'): Promise<void> {
    try {
      await this.publishInvalidations(domain);
    } catch (error: unknown) {
      this.logger.warn(
        `Catalog realtime invalidation failed after ${domain} post-commit effects: ${
          error instanceof Error ? error.message : String(error)
        }`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  /** Runs even for configuration-only batches that have no event or group IDs. */
  async refreshCatalogsAndSitemap(): Promise<void> {
    await this.runAsSystem(async () => {
      await this.sitemap.refresh();
    });
    await this.publishInvalidations('event');
  }

  private upsertEventSearchDocument(event: EventPostCommitRecord, throwOnError = false): Promise<void> {
    const document = {
      id: event.id,
      name: event.name,
      emoji: event.emoji,
      type: event.type,
      description: event.description,
      shortDescription: event.shortDescription,
      locationDescription: formatEventLocation(event),
      majorEventId: event.majorEventId,
      eventGroupId: event.eventGroupId,
      shouldIssueCertificate: event.shouldIssueCertificate,
      isPubliclyListed: event.isPubliclyListed,
      publicationState: event.publicationState,
      startDate: event.startDate,
      endDate: event.endDate,
    };
    return throwOnError ? this.typesenseSearch.upsertEvent(document, true) : this.typesenseSearch.upsertEvent(document);
  }

  private runAsSystem<T>(operation: () => Promise<T>): Promise<T> {
    return audienceContext.run({ ...ANONYMOUS_AUDIENCE, bypass: true }, operation);
  }
}
