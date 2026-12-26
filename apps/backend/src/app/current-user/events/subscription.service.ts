import { activeParents, checkReview, requireChange } from '../recovery/changes';
import { standaloneReview } from '../recovery/alternatives';
import { TicketSubscriptionSyncService } from '../../events/ticket-subscription-sync.service';
import { BadRequestException, Optional, Injectable, NotFoundException } from '@nestjs/common';
import { AuditLogEntityType, AuditLogOperation, EventFormTargetType, SubscriptionCreationMethod } from '@prisma/client';
import { RequiredImageLicenseAgreementInterruption, SubmitEventFormResponseInput } from '@cacic-fct/shared-data-types';
import { Permission } from '@cacic-fct/shared-permissions';
import { compareAsc } from 'date-fns';
import { type AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { runSerializablePrismaTransaction } from '../../common/serializable-prisma-transaction';
import { PrismaService } from '../../prisma/prisma.service';
import { CurrentUserEventMapperService } from '../mapper.service';
import {
  CURRENT_USER_EVENT_GROUP_SUBSCRIPTION_SELECT,
  EVENT_SELECT,
  type EventGroupSubscriptionRecord,
  type EventRecord,
  type PublicEventGroupRecord,
  type TransactionClient,
} from '../selects';
import { CurrentUserEventGroupSubscription } from '../models';
import { PUBLIC_EVENT_SELECT, PUBLIC_EVENT_WHERE, PublicEvent } from '../../public-events/models';
import { AttendanceCategoryService } from '../../events/attendance-category.service';
import { EventSubscriptionCountersService } from '../../events/subscription-counters.service';
import { EventFormsService } from '../../event-forms/event-forms.service';
import { requiredMajorEventImageLicenseAgreementWhere } from './image-license-agreement';

export type CurrentUserSubscribedItem =
  | {
      type: 'single';
      id: string;
      event: PublicEvent;
      startDate: Date;
    }
  | {
      type: 'group';
      id: string;
      eventGroup: PublicEventGroupRecord;
      events: PublicEvent[];
      startDate: Date;
    };

type EventGroupSubscriptionAuditSnapshot = {
  id: string;
  eventGroupId: string;
  personId: string;
  imageLicenseAgreementAccepted: boolean;
  eventIds: string[];
};

type EventSubscriptionWriteOptions = {
  createdById?: string;
  createdByMethod?: SubscriptionCreationMethod;
  bypassSubscriptionPolicy?: boolean;
  recovery?: { fromEventId: string; revision: string };
};

@Injectable()
export class CurrentUserEventSubscriptionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mapper: CurrentUserEventMapperService,
    private readonly attendanceCategories: AttendanceCategoryService,
    private readonly counters: EventSubscriptionCountersService = new EventSubscriptionCountersService(),
    private readonly auditLog: AuditLogService = {
      record: async () => undefined,
    } as unknown as AuditLogService,
    private readonly eventForms: EventFormsService = {
      submitSubscriptionFlowResponses: async () => [],
      archiveResponsesForSubscriptionScope: async () => [],
      emitResultsDeltas: async () => undefined,
    } as unknown as EventFormsService,
    @Optional() private readonly ticketSubscriptions?: TicketSubscriptionSyncService,
  ) {}

  getEventSubscriptionError(
    event: Pick<
      EventRecord,
      'id' | 'allowSubscription' | 'subscriptionStartDate' | 'subscriptionEndDate' | 'startDate'
    >,
    now = new Date(),
    options: EventSubscriptionWriteOptions = {},
  ): string | null {
    if (options.bypassSubscriptionPolicy) {
      return null;
    }
    if (!event.allowSubscription) {
      return `Event ${event.id} does not allow subscriptions.`;
    }

    if (event.subscriptionStartDate && now < event.subscriptionStartDate) {
      return `Subscriptions for event ${event.id} are not open yet.`;
    }

    if (event.subscriptionEndDate && now > event.subscriptionEndDate) {
      return `Subscriptions for event ${event.id} are already closed.`;
    }

    if (event.startDate <= now) {
      return `Event ${event.id} has already started and cannot receive new subscriptions.`;
    }

    return null;
  }

  ensureEventSubscriptionWindowOpen(
    event: Pick<
      EventRecord,
      'id' | 'allowSubscription' | 'subscriptionStartDate' | 'subscriptionEndDate' | 'startDate'
    >,
    now = new Date(),
    options: EventSubscriptionWriteOptions = {},
  ): void {
    const error = this.getEventSubscriptionError(event, now, options);
    if (error) {
      throw new BadRequestException(error);
    }
  }

  ensureImageLicenseAgreementAccepted(
    required: boolean,
    accepted: boolean | null | undefined,
    targetLabel: string,
  ): void {
    if (required && accepted !== true) {
      throw new BadRequestException(
        `Subscription to ${targetLabel} requires acceptance of the CACiC image-license agreement.`,
      );
    }
  }

  async listRequiredImageLicenseAgreementInterruptions(
    personId: string,
  ): Promise<RequiredImageLicenseAgreementInterruption[]> {
    const now = new Date();
    const [majorEventSubscriptions, eventSubscriptions, eventGroupSubscriptions] = await Promise.all([
      this.prisma.majorEventSubscription.findMany({
        where: requiredMajorEventImageLicenseAgreementWhere(personId, now),
        select: {
          majorEventId: true,
          majorEvent: {
            select: {
              startDate: true,
              rankedSubscriptionEnabled: true,
            },
          },
        },
      }),
      this.prisma.eventSubscription.findMany({
        where: {
          personId,
          deletedAt: null,
          imageLicenseAgreementAccepted: false,
          eventGroupSubscriptionId: null,
          event: {
            AND: [
              PUBLIC_EVENT_WHERE,
              {
                majorEventId: null,
                eventGroupId: null,
                requiresImageLicenseAgreement: true,
                endDate: { gt: now },
              },
            ],
          },
        },
        select: {
          eventId: true,
          event: {
            select: {
              startDate: true,
            },
          },
        },
      }),
      this.prisma.eventGroupSubscription.findMany({
        where: {
          personId,
          deletedAt: null,
          imageLicenseAgreementAccepted: false,
          eventGroup: {
            deletedAt: null,
            requiresImageLicenseAgreement: true,
            events: {
              some: {
                AND: [PUBLIC_EVENT_WHERE, { majorEventId: null, endDate: { gt: now } }],
              },
            },
          },
        },
        select: {
          eventGroupId: true,
          eventGroup: {
            select: {
              events: {
                where: {
                  AND: [PUBLIC_EVENT_WHERE, { majorEventId: null, endDate: { gt: now } }],
                },
                select: {
                  id: true,
                  startDate: true,
                },
                orderBy: { startDate: 'asc' },
                take: 1,
              },
            },
          },
        },
      }),
    ]);

    const candidates = [
      ...majorEventSubscriptions.map((subscription) => ({
        targetType: EventFormTargetType.MAJOR_EVENT,
        majorEventId: subscription.majorEventId,
        eventId: null,
        rankedSubscriptionEnabled: subscription.majorEvent.rankedSubscriptionEnabled,
        startDate: subscription.majorEvent.startDate,
      })),
      ...eventSubscriptions.map((subscription) => ({
        targetType: EventFormTargetType.EVENT,
        majorEventId: null,
        eventId: subscription.eventId,
        rankedSubscriptionEnabled: null,
        startDate: subscription.event.startDate,
      })),
      ...eventGroupSubscriptions.flatMap((subscription) => {
        const event = subscription.eventGroup.events[0];
        return event
          ? [
              {
                targetType: EventFormTargetType.EVENT,
                majorEventId: null,
                eventId: event.id,
                rankedSubscriptionEnabled: null,
                startDate: event.startDate,
              },
            ]
          : [];
      }),
    ].sort((left, right) => left.startDate.getTime() - right.startDate.getTime());

    return candidates.map((candidate, displayOrder) => ({
      targetType: candidate.targetType,
      majorEventId: candidate.majorEventId,
      eventId: candidate.eventId,
      rankedSubscriptionEnabled: candidate.rankedSubscriptionEnabled,
      displayOrder,
    }));
  }

  async subscribeCurrentUserEvent(
    personId: string,
    eventId: string,
    actor?: AuthenticatedUser,
    formResponses?: readonly SubmitEventFormResponseInput[] | null,
    imageLicenseAgreementAccepted?: boolean | null,
    options: EventSubscriptionWriteOptions = {},
  ): Promise<PublicEvent> {
    const result = await this.runSerializableSubscriptionTransaction(async (tx) => {
      const recovery = options.recovery;
      const now = new Date();
      const change = recovery && (await requireChange(tx, personId, recovery.fromEventId, null, now));
      const review = change && (await standaloneReview(tx, personId, change, eventId, now));
      if (review) checkReview(review, recovery?.revision);

      const result = await this.subscribeTx(
        tx,
        personId,
        eventId,
        actor,
        formResponses,
        imageLicenseAgreementAccepted,
        options,
      );
      if (review) {
        const seats = await tx.eventSubscription.count({
          where: { personId, deletedAt: null, eventId: { in: review.joining.map((event) => event.id) } },
        });
        if (seats !== review.joining.length) throw new BadRequestException('Faltam vagas para concluir a troca.');
        for (const original of review.leaving) {
          const archived = await this.unsubscribeTx(tx, personId, original.id, actor, true);
          result.submittedFormIds.push(...archived.archivedFormIds);
        }
      }
      return result;
    });

    await this.eventForms.emitResultsDeltas(result.submittedFormIds);
    return this.mapper.mapPublicEvent(result.event);
  }

  private async subscribeTx(
    tx: TransactionClient,
    personId: string,
    eventId: string,
    actor: AuthenticatedUser | undefined,
    formResponses: readonly SubmitEventFormResponseInput[] | null | undefined,
    imageLicenseAgreementAccepted: boolean | null | undefined,
    options: EventSubscriptionWriteOptions,
  ) {
    const submittedFormIds: string[] = [];
    const targetEvent = await tx.event.findFirst({
      where: {
        AND: [PUBLIC_EVENT_WHERE, activeParents, { id: eventId }],
      },
      select: EVENT_SELECT,
    });

    if (!targetEvent) {
      throw new NotFoundException(`Event ${eventId} was not found.`);
    }

    const effectiveParentMajorEventId = targetEvent.majorEventId ?? targetEvent.eventGroup?.majorEventId ?? null;
    if (effectiveParentMajorEventId) {
      throw new BadRequestException(
        `Event ${eventId} belongs to major event ${effectiveParentMajorEventId}. Direct event subscription for major-event content is still pending.`,
      );
    }

    const now = new Date();
    let existingSubscription: { id: string; imageLicenseAgreementAccepted: boolean } | null = null;
    if (!targetEvent.eventGroupId) {
      existingSubscription = await tx.eventSubscription.findFirst({
        where: {
          eventId: targetEvent.id,
          personId,
          deletedAt: null,
        },
        select: {
          id: true,
          imageLicenseAgreementAccepted: true,
        },
      });
      const isAgreementUpdate =
        existingSubscription != null &&
        imageLicenseAgreementAccepted === true &&
        Boolean(targetEvent.requiresImageLicenseAgreement || targetEvent.eventGroup?.requiresImageLicenseAgreement);
      if (!isAgreementUpdate) {
        this.ensureEventSubscriptionWindowOpen(targetEvent, now, options);
      }
    }
    this.ensureImageLicenseAgreementAccepted(
      Boolean(
        targetEvent.eventGroupId
          ? targetEvent.eventGroup?.requiresImageLicenseAgreement
          : targetEvent.requiresImageLicenseAgreement,
      ),
      imageLicenseAgreementAccepted,
      `event ${eventId}`,
    );

    if (targetEvent.eventGroupId) {
      const groupSubscription = await this.subscribeCurrentUserEventGroupTx(
        tx,
        personId,
        targetEvent.eventGroupId,
        now,
        imageLicenseAgreementAccepted,
        options,
      );
      await this.recordEventGroupSubscriptionChange(
        groupSubscription,
        personId,
        actor,
        tx,
        options.createdByMethod ?? SubscriptionCreationMethod.SELF_SUBSCRIPTION,
      );
      submittedFormIds.push(
        ...(await this.eventForms.submitSubscriptionFlowResponses(
          tx,
          personId,
          formResponses,
          {
            majorEventId: null,
            selectedEventIds: new Set(groupSubscription.events.map((event) => event.id)),
          },
          actor,
        )),
      );
      return {
        event: targetEvent,
        createdSubscription: null,
        createdGroupSubscription: groupSubscription.createdGroupSubscription ? groupSubscription.subscription : null,
        submittedFormIds,
      };
    }

    if (!existingSubscription) {
      await this.ensureAvailableSlots(tx, targetEvent);
      const createdSubscription = await tx.eventSubscription.create({
        data: {
          eventId: targetEvent.id,
          personId,
          imageLicenseAgreementAccepted: imageLicenseAgreementAccepted === true,
          createdById: options.createdById ?? actor?.sub,
          createdByMethod: options.createdByMethod ?? SubscriptionCreationMethod.SELF_SUBSCRIPTION,
        },
        select: {
          id: true,
          eventId: true,
          personId: true,
          createdAt: true,
          createdById: true,
          createdByMethod: true,
          imageLicenseAgreementAccepted: true,
        },
      });
      await this.ticketSubscriptions?.forEvent(tx, targetEvent.id, personId);
      await this.attendanceCategories.refreshForAttendance(personId, targetEvent.id, tx);
      await this.refreshEventSubscriptionCounters(tx, [targetEvent.id]);
      const createdByMethod = options.createdByMethod ?? SubscriptionCreationMethod.SELF_SUBSCRIPTION;
      await this.auditLog.record(
        {
          entityType: AuditLogEntityType.EVENT_SUBSCRIPTION,
          entityId: createdSubscription.id,
          entityLabel: personId,
          operation:
            createdByMethod === SubscriptionCreationMethod.ADMIN_DASHBOARD
              ? AuditLogOperation.CREATE
              : AuditLogOperation.USER_CREATE,
          actor,
          after: {
            id: createdSubscription.id,
            eventId: createdSubscription.eventId,
            personId: createdSubscription.personId,
            createdByMethod: createdSubscription.createdByMethod,
            imageLicenseAgreementAccepted: createdSubscription.imageLicenseAgreementAccepted,
          },
          scope: { permission: Permission.Subscription.Create, eventId: createdSubscription.eventId },
          summary:
            createdByMethod === SubscriptionCreationMethod.ADMIN_DASHBOARD
              ? 'Inscrição em evento criada pelo painel administrativo a partir de um interesse.'
              : 'Inscrição em evento criada pelo usuário.',
        },
        tx,
      );
      submittedFormIds.push(
        ...(await this.eventForms.submitSubscriptionFlowResponses(
          tx,
          personId,
          formResponses,
          {
            majorEventId: null,
            selectedEventIds: new Set([targetEvent.id]),
          },
          actor,
        )),
      );
      return { event: targetEvent, createdSubscription, createdGroupSubscription: null, submittedFormIds };
    }

    if (imageLicenseAgreementAccepted === true && !existingSubscription.imageLicenseAgreementAccepted) {
      const acceptedResult = await tx.eventSubscription.updateMany({
        where: {
          id: existingSubscription.id,
          imageLicenseAgreementAccepted: false,
        },
        data: { imageLicenseAgreementAccepted: true },
      });
      if (acceptedResult.count > 0) {
        await this.auditLog.record(
          {
            entityType: AuditLogEntityType.EVENT_SUBSCRIPTION,
            entityId: existingSubscription.id,
            entityLabel: personId,
            operation: AuditLogOperation.UPDATE,
            actor,
            before: {
              id: existingSubscription.id,
              eventId: targetEvent.id,
              personId,
              imageLicenseAgreementAccepted: false,
            },
            after: {
              id: existingSubscription.id,
              eventId: targetEvent.id,
              personId,
              imageLicenseAgreementAccepted: true,
            },
            scope: { permission: Permission.Subscription.Update, eventId: targetEvent.id },
            summary: 'Aceite do termo de uso de imagem registrado pelo usuário.',
          },
          tx,
        );
      }
    }

    submittedFormIds.push(
      ...(await this.eventForms.submitSubscriptionFlowResponses(
        tx,
        personId,
        formResponses,
        {
          majorEventId: null,
          selectedEventIds: new Set([targetEvent.id]),
        },
        actor,
      )),
    );
    return { event: targetEvent, createdSubscription: null, createdGroupSubscription: null, submittedFormIds };
  }

  async unsubscribeCurrentUserEvent(
    personId: string,
    eventId: string,
    actor?: AuthenticatedUser,
  ): Promise<PublicEvent> {
    const result = await this.runSerializableSubscriptionTransaction((tx) =>
      this.unsubscribeTx(tx, personId, eventId, actor),
    );

    await this.eventForms.emitResultsDeltas(result.archivedFormIds);
    return this.mapper.mapPublicEvent(result.event);
  }

  private async unsubscribeTx(
    tx: TransactionClient,
    personId: string,
    eventId: string,
    actor?: AuthenticatedUser,
    recovering = false,
  ) {
    const targetEvent = await tx.event.findFirst({
      where: {
        id: eventId,
        ...(recovering ? {} : { deletedAt: null }),
      },
      select: EVENT_SELECT,
    });

    if (!targetEvent) {
      throw new NotFoundException(`Event ${eventId} was not found.`);
    }

    const now = new Date();
    if (targetEvent.startDate <= now) {
      throw new BadRequestException(`Event ${eventId} has already started and cannot be unsubscribed.`);
    }

    const existingSubscription = await tx.eventSubscription.findFirst({
      where: {
        eventId: targetEvent.id,
        personId,
        deletedAt: null,
      },
      select: {
        id: true,
        eventId: true,
        personId: true,
        eventGroupSubscriptionId: true,
        createdAt: true,
        createdById: true,
        createdByMethod: true,
        imageLicenseAgreementAccepted: true,
        deletedAt: true,
      },
    });

    if (!existingSubscription) {
      throw new BadRequestException(`Current user is not subscribed to event ${eventId}.`);
    }

    const groupSubscription = existingSubscription.eventGroupSubscriptionId
      ? await tx.eventGroupSubscription.findUnique({
          where: {
            id: existingSubscription.eventGroupSubscriptionId,
          },
          select: CURRENT_USER_EVENT_GROUP_SUBSCRIPTION_SELECT,
        })
      : null;
    const previousGroupEventIds = groupSubscription
      ? await this.getEventGroupSubscriptionEventIds(tx, personId, groupSubscription.id, recovering)
      : [];
    await tx.eventSubscription.update({
      where: {
        id: existingSubscription.id,
      },
      data: {
        deletedAt: now,
      },
    });
    await this.ticketSubscriptions?.forEvent(tx, targetEvent.id, personId);
    const archivedFormIds = await this.eventForms.archiveResponsesForSubscriptionScope(
      tx,
      personId,
      {
        majorEventId: null,
        selectedEventIds: new Set([targetEvent.id]),
      },
      now,
    );
    await this.refreshEventSubscriptionCounters(tx, [targetEvent.id]);
    if (groupSubscription) {
      const currentGroupEventIds = await this.getEventGroupSubscriptionEventIds(
        tx,
        personId,
        groupSubscription.id,
        recovering,
      );
      const groupWasArchived = currentGroupEventIds.length === 0;
      if (groupWasArchived) {
        await tx.eventGroupSubscription.update({
          where: { id: groupSubscription.id },
          data: { deletedAt: now },
        });
      }
      await this.auditLog.record(
        {
          entityType: AuditLogEntityType.EVENT_GROUP_SUBSCRIPTION,
          entityId: groupSubscription.id,
          entityLabel: personId,
          operation: groupWasArchived ? AuditLogOperation.DELETE : AuditLogOperation.UPDATE,
          actor,
          before: this.buildEventGroupSubscriptionAuditSnapshot(groupSubscription, personId, previousGroupEventIds),
          after: {
            ...this.buildEventGroupSubscriptionAuditSnapshot(groupSubscription, personId, currentGroupEventIds),
            ...(groupWasArchived ? { deleted: true } : {}),
          },
          scope: {
            permission: groupWasArchived ? Permission.Subscription.Delete : Permission.Subscription.Update,
            eventGroupId: groupSubscription.eventGroupId,
          },
          summary: groupWasArchived
            ? 'Inscrição em grupo de eventos arquivada após cancelar o último evento.'
            : 'Inscrição em grupo de eventos atualizada pelo usuário.',
          ...(groupWasArchived ? { force: true } : {}),
        },
        tx,
      );
    } else {
      await this.auditLog.record(
        {
          entityType: AuditLogEntityType.EVENT_SUBSCRIPTION,
          entityId: existingSubscription.id,
          entityLabel: personId,
          operation: AuditLogOperation.DELETE,
          actor,
          before: {
            id: existingSubscription.id,
            eventId: existingSubscription.eventId,
            personId: existingSubscription.personId,
            eventGroupSubscriptionId: existingSubscription.eventGroupSubscriptionId,
            imageLicenseAgreementAccepted: existingSubscription.imageLicenseAgreementAccepted,
            createdByMethod: existingSubscription.createdByMethod,
            deleted: false,
          },
          after: {
            id: existingSubscription.id,
            eventId: existingSubscription.eventId,
            personId: existingSubscription.personId,
            eventGroupSubscriptionId: existingSubscription.eventGroupSubscriptionId,
            imageLicenseAgreementAccepted: existingSubscription.imageLicenseAgreementAccepted,
            createdByMethod: existingSubscription.createdByMethod,
            deleted: true,
          },
          scope: { permission: Permission.Subscription.Delete, eventId: existingSubscription.eventId },
          summary: 'Inscrição em evento cancelada pelo usuário.',
          force: true,
        },
        tx,
      );
    }

    return { event: targetEvent, archivedFormIds };
  }

  async subscribeCurrentUserEventGroup(
    personId: string,
    eventGroupId: string,
    actor?: AuthenticatedUser,
    imageLicenseAgreementAccepted?: boolean | null,
    options: EventSubscriptionWriteOptions = {},
  ): Promise<CurrentUserEventGroupSubscription> {
    const subscription = await this.runSerializableSubscriptionTransaction(async (tx) => {
      const result = await this.subscribeCurrentUserEventGroupTx(
        tx,
        personId,
        eventGroupId,
        new Date(),
        imageLicenseAgreementAccepted,
        options,
      );
      await this.recordEventGroupSubscriptionChange(
        result,
        personId,
        actor,
        tx,
        options.createdByMethod ?? SubscriptionCreationMethod.SELF_SUBSCRIPTION,
      );
      return result;
    });

    return this.mapper.mapCurrentUserEventGroupSubscription(subscription.subscription, subscription.events);
  }

  async getSubscribedEventsByEventGroupSubscription(
    personId: string,
    eventGroupSubscriptionIds: string[],
  ): Promise<Map<string, PublicEvent[]>> {
    if (eventGroupSubscriptionIds.length === 0) {
      return new Map();
    }

    const eventSubscriptions = await this.prisma.eventSubscription.findMany({
      where: {
        personId,
        deletedAt: null,
        eventGroupSubscriptionId: {
          in: eventGroupSubscriptionIds,
        },
        event: {
          deletedAt: null,
        },
      },
      select: {
        eventGroupSubscriptionId: true,
        event: {
          select: PUBLIC_EVENT_SELECT,
        },
      },
      orderBy: {
        event: {
          startDate: 'asc',
        },
      },
    });

    return this.groupEventsBySubscriptionId(eventSubscriptions);
  }

  async getCurrentUserSubscribedItems(personId: string): Promise<CurrentUserSubscribedItem[]> {
    const [standaloneSubscriptions, groupSubscriptions] = await Promise.all([
      this.prisma.eventSubscription.findMany({
        where: {
          personId,
          deletedAt: null,
          eventGroupSubscriptionId: null,
          event: {
            deletedAt: null,
            majorEventId: null,
          },
        },
        select: {
          eventId: true,
          event: {
            select: PUBLIC_EVENT_SELECT,
          },
        },
      }),
      this.prisma.eventGroupSubscription.findMany({
        where: {
          personId,
          deletedAt: null,
          eventGroup: {
            deletedAt: null,
          },
          eventSubscriptions: {
            some: {
              deletedAt: null,
              event: { deletedAt: null },
            },
          },
        },
        select: CURRENT_USER_EVENT_GROUP_SUBSCRIPTION_SELECT,
      }),
    ]);

    const eventsBySubscriptionId = await this.getSubscribedEventsByEventGroupSubscription(
      personId,
      groupSubscriptions.map((subscription) => subscription.id),
    );

    const items: CurrentUserSubscribedItem[] = [];

    for (const subscription of standaloneSubscriptions) {
      items.push({
        type: 'single',
        id: subscription.eventId,
        event: subscription.event,
        startDate: subscription.event.startDate,
      });
    }

    for (const subscription of groupSubscriptions) {
      const events = eventsBySubscriptionId.get(subscription.id) ?? [];
      if (events.length === 0) {
        continue;
      }
      const startDate = this.mapper.getEarliestEventStartDate(events);

      items.push({
        type: 'group',
        id: subscription.id,
        eventGroup: subscription.eventGroup,
        events,
        startDate,
      });
    }

    return items.sort((a, b) => compareAsc(a.startDate, b.startDate));
  }

  private async subscribeCurrentUserEventGroupTx(
    tx: TransactionClient,
    personId: string,
    eventGroupId: string,
    now = new Date(),
    imageLicenseAgreementAccepted?: boolean | null,
    options: EventSubscriptionWriteOptions = {},
  ): Promise<{
    subscription: EventGroupSubscriptionRecord;
    events: PublicEvent[];
    createdGroupSubscription: boolean;
    previousAuditSnapshot: EventGroupSubscriptionAuditSnapshot | null;
    currentAuditSnapshot: EventGroupSubscriptionAuditSnapshot;
  }> {
    const [groupEvents, existingSubscription, activeChildSubscriptions] = await Promise.all([
      tx.event.findMany({
        where: {
          AND: [PUBLIC_EVENT_WHERE, { eventGroupId }],
        },
        select: EVENT_SELECT,
        orderBy: {
          startDate: 'asc',
        },
      }),
      tx.eventGroupSubscription.findFirst({
        where: {
          eventGroupId,
          personId,
          deletedAt: null,
        },
        select: CURRENT_USER_EVENT_GROUP_SUBSCRIPTION_SELECT,
      }),
      tx.eventSubscription.findMany({
        where: {
          personId,
          deletedAt: null,
          event: {
            deletedAt: null,
            eventGroupId,
            majorEventId: null,
          },
        },
        select: {
          eventId: true,
          eventGroupSubscriptionId: true,
        },
      }),
    ]);

    if (groupEvents.length === 0) {
      const eventGroup = await tx.eventGroup.findFirst({
        where: {
          id: eventGroupId,
          deletedAt: null,
        },
        select: {
          id: true,
        },
      });
      if (!eventGroup) {
        throw new NotFoundException(`Event group ${eventGroupId} was not found.`);
      }

      throw new BadRequestException(`Event group ${eventGroupId} has no active events available for subscription.`);
    }

    const effectiveParentMajorEventId =
      groupEvents.find((event) => event.eventGroup?.majorEventId)?.eventGroup?.majorEventId ??
      groupEvents.find((event) => event.majorEventId != null)?.majorEventId;
    if (effectiveParentMajorEventId) {
      throw new BadRequestException(
        `Event group ${eventGroupId} belongs to major event ${effectiveParentMajorEventId}. Major-event integration for group subscriptions is still pending.`,
      );
    }

    this.ensureImageLicenseAgreementAccepted(
      Boolean(groupEvents[0]?.eventGroup?.requiresImageLicenseAgreement),
      imageLicenseAgreementAccepted,
      `event group ${eventGroupId}`,
    );

    const eligibleEvents = groupEvents.filter((event) => this.getEventSubscriptionError(event, now, options) === null);
    const hasExistingSubscriptionState = existingSubscription != null || activeChildSubscriptions.length > 0;

    if (!hasExistingSubscriptionState && eligibleEvents.length === 0) {
      throw new BadRequestException(
        `Event group ${eventGroupId} has no events currently available for self-subscription.`,
      );
    }

    const createdGroupSubscription = existingSubscription == null;
    const previousEventIds = existingSubscription
      ? activeChildSubscriptions
          .filter((childSubscription) => childSubscription.eventGroupSubscriptionId === existingSubscription.id)
          .map((childSubscription) => childSubscription.eventId)
      : [];
    let subscription =
      existingSubscription ??
      (await tx.eventGroupSubscription.create({
        data: {
          eventGroupId,
          personId,
          imageLicenseAgreementAccepted: imageLicenseAgreementAccepted === true,
          createdById: options.createdById,
          createdByMethod: options.createdByMethod ?? SubscriptionCreationMethod.SELF_SUBSCRIPTION,
        },
        select: CURRENT_USER_EVENT_GROUP_SUBSCRIPTION_SELECT,
      }));

    if (imageLicenseAgreementAccepted === true && !subscription.imageLicenseAgreementAccepted) {
      subscription = await tx.eventGroupSubscription.update({
        where: { id: subscription.id },
        data: { imageLicenseAgreementAccepted: true },
        select: CURRENT_USER_EVENT_GROUP_SUBSCRIPTION_SELECT,
      });
    }

    const childEventIds = activeChildSubscriptions.map((childSubscription) => childSubscription.eventId);
    if (childEventIds.length > 0) {
      await tx.eventSubscription.updateMany({
        where: {
          personId,
          eventId: {
            in: childEventIds,
          },
          deletedAt: null,
        },
        data: {
          eventGroupSubscriptionId: subscription.id,
        },
      });
    }

    const activeEventIdSet = new Set(activeChildSubscriptions.map((childSubscription) => childSubscription.eventId));
    const missingEligibleEvents = eligibleEvents.filter((event) => !activeEventIdSet.has(event.id));

    const eventsToCreate: EventRecord[] = [];
    for (const event of missingEligibleEvents) {
      try {
        await this.ensureAvailableSlots(tx, event);
        eventsToCreate.push(event);
      } catch (error) {
        if (!hasExistingSubscriptionState) {
          throw error;
        }
      }
    }

    if (eventsToCreate.length > 0) {
      await tx.eventSubscription.createMany({
        data: eventsToCreate.map((event) => ({
          eventId: event.id,
          personId,
          eventGroupSubscriptionId: subscription.id,
          createdById: options.createdById,
          createdByMethod: options.createdByMethod ?? SubscriptionCreationMethod.SELF_SUBSCRIPTION,
        })),
      });
      await this.attendanceCategories.refreshForEventPersons(
        eventsToCreate.map((event) => event.id),
        [personId],
        tx,
      );
    }
    await this.ticketSubscriptions?.forEvents(
      tx,
      [...childEventIds, ...eventsToCreate.map((event) => event.id)],
      personId,
    );
    await this.refreshEventSubscriptionCounters(tx, [...childEventIds, ...eventsToCreate.map((event) => event.id)]);

    const events = await tx.eventSubscription.findMany({
      where: {
        personId,
        deletedAt: null,
        eventGroupSubscriptionId: subscription.id,
        event: {
          deletedAt: null,
        },
      },
      select: {
        event: {
          select: PUBLIC_EVENT_SELECT,
        },
      },
      orderBy: {
        event: {
          startDate: 'asc',
        },
      },
    });

    return {
      subscription,
      events: events.map((eventSubscription) => eventSubscription.event),
      createdGroupSubscription,
      previousAuditSnapshot: existingSubscription
        ? this.buildEventGroupSubscriptionAuditSnapshot(existingSubscription, personId, previousEventIds)
        : null,
      currentAuditSnapshot: this.buildEventGroupSubscriptionAuditSnapshot(
        subscription,
        personId,
        events.map((eventSubscription) => eventSubscription.event.id),
      ),
    };
  }

  private async recordEventGroupSubscriptionChange(
    result: {
      subscription: EventGroupSubscriptionRecord;
      createdGroupSubscription: boolean;
      previousAuditSnapshot: EventGroupSubscriptionAuditSnapshot | null;
      currentAuditSnapshot: EventGroupSubscriptionAuditSnapshot;
    },
    personId: string,
    actor: AuthenticatedUser | undefined,
    tx: TransactionClient,
    createdByMethod: SubscriptionCreationMethod,
  ): Promise<void> {
    await this.auditLog.record(
      {
        entityType: AuditLogEntityType.EVENT_GROUP_SUBSCRIPTION,
        entityId: result.subscription.id,
        entityLabel: personId,
        operation:
          result.createdGroupSubscription && createdByMethod === SubscriptionCreationMethod.ADMIN_DASHBOARD
            ? AuditLogOperation.CREATE
            : result.createdGroupSubscription
              ? AuditLogOperation.USER_CREATE
              : AuditLogOperation.UPDATE,
        actor,
        before: result.previousAuditSnapshot ?? undefined,
        after: result.currentAuditSnapshot,
        scope: {
          permission: result.createdGroupSubscription ? Permission.Subscription.Create : Permission.Subscription.Update,
          eventGroupId: result.subscription.eventGroupId,
        },
        summary: result.createdGroupSubscription
          ? createdByMethod === SubscriptionCreationMethod.ADMIN_DASHBOARD
            ? 'Inscrição em grupo de eventos criada pelo painel administrativo a partir de um interesse.'
            : 'Inscrição em grupo de eventos criada pelo usuário.'
          : 'Inscrição em grupo de eventos atualizada pelo usuário.',
      },
      tx,
    );
  }

  private async getEventGroupSubscriptionEventIds(
    tx: TransactionClient,
    personId: string,
    eventGroupSubscriptionId: string,
    includeCanceled = false,
  ): Promise<string[]> {
    const subscriptions = await tx.eventSubscription.findMany({
      where: {
        personId,
        deletedAt: null,
        eventGroupSubscriptionId,
        ...(includeCanceled ? {} : { event: { deletedAt: null } }),
      },
      select: {
        eventId: true,
      },
      orderBy: {
        event: {
          startDate: 'asc',
        },
      },
    });

    return subscriptions.map((subscription) => subscription.eventId);
  }

  private buildEventGroupSubscriptionAuditSnapshot(
    subscription: EventGroupSubscriptionRecord,
    personId: string,
    eventIds: string[],
  ): EventGroupSubscriptionAuditSnapshot {
    return {
      id: subscription.id,
      eventGroupId: subscription.eventGroupId,
      personId,
      imageLicenseAgreementAccepted: subscription.imageLicenseAgreementAccepted,
      eventIds: [...eventIds].sort(),
    };
  }

  private async ensureAvailableSlots(tx: TransactionClient, event: Pick<EventRecord, 'id' | 'slots'>): Promise<void> {
    if (event.slots == null) {
      return;
    }

    const activeSubscriptionsCount = await tx.eventSubscription.count({
      where: {
        eventId: event.id,
        deletedAt: null,
      },
    });

    if (activeSubscriptionsCount >= event.slots) {
      throw new BadRequestException(`Event ${event.id} has no available slots for subscription.`);
    }
  }

  private async refreshEventSubscriptionCounters(tx: TransactionClient, eventIds: string[]): Promise<void> {
    await this.counters.refresh(tx, eventIds);
  }

  private groupEventsBySubscriptionId(
    eventSubscriptions: Array<{
      eventGroupSubscriptionId: string | null;
      event: PublicEvent;
    }>,
  ): Map<string, PublicEvent[]> {
    const eventsBySubscriptionId = new Map<string, PublicEvent[]>();
    for (const subscription of eventSubscriptions) {
      if (!subscription.eventGroupSubscriptionId) {
        continue;
      }

      const events = eventsBySubscriptionId.get(subscription.eventGroupSubscriptionId) ?? [];
      events.push(subscription.event);
      eventsBySubscriptionId.set(subscription.eventGroupSubscriptionId, events);
    }

    return eventsBySubscriptionId;
  }

  private async runSerializableSubscriptionTransaction<T>(
    operation: (tx: TransactionClient) => Promise<T>,
  ): Promise<T> {
    return runSerializablePrismaTransaction(this.prisma, operation);
  }
}
