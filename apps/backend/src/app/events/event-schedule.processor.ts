import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NovuNotificationsService } from '../notifications/novu-notifications.service';
import { audienceContext, eventAudienceWhere } from '../audiences/audience-context';
import { EventAudienceService } from '../audiences/event-audience.service';
import { activeParents, scheduleChanges } from '../current-user/recovery/changes';
import { PUBLIC_EVENT_WHERE } from '../public-events/models';
import { EventFormResultEventsService } from '../event-forms/event-form-result-events.service';
import { EventPostCommitEffectsService } from './event-post-commit-effects.service';
import { EVENT_SCHEDULE_QUEUE, type EventInformationJob } from './event-subscriber-information';

@Processor(EVENT_SCHEDULE_QUEUE)
export class EventScheduleProcessor extends WorkerHost {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NovuNotificationsService,
    private readonly audiences: EventAudienceService,
    private readonly effects: EventPostCommitEffectsService,
    private readonly forms: EventFormResultEventsService,
  ) {
    super();
  }

  async process(job: Job<EventInformationJob>): Promise<void> {
    const { eventId, revision, change } = job.data;
    const key = { eventId, revision: new Date(revision), canceled: change === 'CANCELED' };
    const where = { eventId_revision_canceled: key };
    const pending = await this.prisma.eventScheduleDeliveryOutbox.findUnique({ where });
    if (!pending) return;

    const tasks: Promise<unknown>[] = [];
    if (pending.projectionEventIds.length) {
      tasks.push(
        this.effects
          .syncEvents(pending.projectionEventIds, { throwOnSearchError: true, throwOnRealtimeError: true })
          .then(() =>
            this.prisma.eventScheduleDeliveryOutbox.updateMany({ where: key, data: { projectionEventIds: [] } }),
          ),
      );
    }
    if (pending.formIds.length) {
      tasks.push(
        this.forms
          .emitResultsDeltas(pending.formIds, { throwOnError: true })
          .then(() => this.prisma.eventScheduleDeliveryOutbox.updateMany({ where: key, data: { formIds: [] } })),
      );
    }
    if (!pending.notificationCompleted) {
      tasks.push(
        this.notifyScheduleChange(job.data, pending.recipientSnapshot).then(() =>
          this.prisma.eventScheduleDeliveryOutbox.updateMany({ where: key, data: { notificationCompleted: true } }),
        ),
      );
    }

    const results = await Promise.allSettled(tasks);
    const failures = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, 'Falha no processamento das alterações de programação.');
    await this.prisma.eventScheduleDeliveryOutbox.deleteMany({ where: key });
  }

  async notifyScheduleChange({ eventId, revision, change }: EventInformationJob, hasSnapshot = false) {
    const at = new Date(revision);
    const canceled = change === 'CANCELED';
    const registration = {
      deletedAt: null,
      createdAt: { lte: at },
      OR: [{ eventId }, ...(canceled ? [{ replacedEventId: eventId, replacedAt: at }] : [])],
    };
    const recipients: Prisma.PeopleWhereInput = hasSnapshot
      ? { eventCancellations: { some: { eventId } } }
      : {
          OR: [
            { eventSubscriptions: { some: registration } },
            {
              majorEventSubscriptions: {
                some: {
                  deletedAt: null,
                  subscriptionStatus: { not: 'CANCELED' },
                  OR: [
                    { selectedEvents: { some: registration } },
                    ...(canceled ? [{ canceledEventIds: { has: eventId } }] : []),
                  ],
                },
              },
            },
          ],
        };
    let cursor: string | undefined;
    let failed = false;
    do {
      const people = await this.prisma.people.findMany({
        where: {
          deletedAt: null,
          mergedIntoId: null,
          userId: { not: null },
          ...recipients,
        },
        select: { id: true, name: true, userId: true, email: true },
        orderBy: { id: 'asc' },
        take: 100,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      for (const person of people) {
        if (!person.userId) continue;
        try {
          const principal = await this.audiences.principalForStoredUser(person.userId);
          const event = await this.prisma.event.findFirst({
            where: {
              id: eventId,
              AND: [
                eventAudienceWhere(principal),
                canceled
                  ? { canceledAt: at, publicationState: 'PUBLISHED', isPubliclyListed: true, ...activeParents }
                  : PUBLIC_EVENT_WHERE,
              ],
            },
            select: { name: true },
          });
          if (!event) continue;
          if (!canceled) {
            const changes = await audienceContext.run(principal, () =>
              scheduleChanges(this.prisma, person.id, new Date(), person.userId ?? undefined, eventId),
            );
            if (!changes.some((item) => !item.reviewed && item.kind === 'MOVED')) continue;
          }
          const sent = await this.notifications.notifyScheduleChange({
            eventId,
            eventName: event.name,
            revision,
            canceled,
            recipient: this.notifications.mapPersonToRecipient(person),
          });
          if (!sent) failed = true;
        } catch {
          failed = true;
        }
      }
      cursor = people.length === 100 ? people[people.length - 1].id : undefined;
    } while (cursor);
    if (failed) throw new Error('Falha na entrega do aviso de programação.');
  }
}
