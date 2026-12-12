import { notificationAudit } from '../../notifications/notification-audit';
import {
  ensureWorkspaceTierSubscriptionPolicy,
  loadWorkspaceTierSubscriptionPolicy,
} from '../../events/tier-subscription-policy';
import { getTierAutomaticEventIds, type PriceTierEventPolicy } from '../../current-user/major-events/tier-event-policy';
import { TicketSubscriptionSyncService } from '../../events/ticket-subscription-sync.service';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  AuditLogEntityType,
  AuditLogOperation,
  MajorEventSubscriptionFlow,
  Prisma,
  ReceiptValidationActionType,
  SubscriptionStatus,
} from '@prisma/client';
import { Permission } from '@cacic-fct/shared-permissions';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { type AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { CurrentUserMajorEventSubscriptionService } from '../../current-user/major-events/subscription.service';
import { runSerializablePrismaTransaction } from '../../common/serializable-prisma-transaction';
import { DashboardInsightsService } from '../../dashboard/insights.service';
import { AttendanceCategoryService } from '../../events/attendance-category.service';
import { PrismaService } from '../../prisma/prisma.service';
import {
  type AdminReceiptQueueItem,
  type AdminReceiptValidationResult,
  type ReceiptRejectionCode,
} from '../receipt.types';
import {
  countReceiptEventsByCategory,
  getActorId,
  getScheduleConflictEventIds,
  normalizeRejectionReason,
  normalizeRequestedEventIds,
  rejectionStatus,
} from '../utils/receipt-validation.utils';
import { ReceiptAdminQueueService } from './receipt-admin-queue.service';
import { ReceiptSubscriptionSyncService } from './receipt-subscription-sync.service';
import { SportsPlayerApplicationRealtimeService } from '../../sports/applications/sports-player-application-realtime.service';

type ActionableReceiptSubscription = Prisma.MajorEventSubscriptionGetPayload<{
  include: {
    selectedEvents: {
      select: {
        eventId: true;
        preferenceOrder: true;
        event: {
          select: {
            id: true;
            type: true;
            eventGroupId: true;
            startDate: true;
            endDate: true;
            slots: true;
            autoSubscribe: true;
          };
        };
      };
    };
    receipts: {
      select: {
        id: true;
      };
    };
  };
}>;

@Injectable()
export class ReceiptValidationService {
  private readonly logger = new Logger(ReceiptValidationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly attendanceCategories: AttendanceCategoryService,
    private readonly majorEventSubscriptions: CurrentUserMajorEventSubscriptionService,
    private readonly dashboardInsights: DashboardInsightsService,
    private readonly queue: ReceiptAdminQueueService,
    private readonly sync: ReceiptSubscriptionSyncService,
    private readonly auditLog: AuditLogService = { record: async () => undefined } as unknown as AuditLogService,
    @Optional()
    @Inject(SportsPlayerApplicationRealtimeService)
    private readonly sportsApplicationRealtime: Pick<
      SportsPlayerApplicationRealtimeService,
      'publishPaymentChanged'
    > = {
      publishPaymentChanged: async () => undefined,
    },
    @Optional() private readonly ticketSubscriptions?: TicketSubscriptionSyncService,
  ) {}

  async approveReceipt(
    subscriptionId: string,
    receiptId: string,
    selectedEventIds: string[] | undefined,
    authenticatedUser: AuthenticatedUser,
  ): Promise<AdminReceiptValidationResult> {
    const actorId = getActorId(authenticatedUser);
    const result = await this.runSerializableSubscriptionTransaction(async (tx) => {
      const subscription = await this.findActionableSubscription(tx, subscriptionId, receiptId);
      const tierPolicy = await loadWorkspaceTierSubscriptionPolicy(tx, subscription.majorEventId);
      const policy = tierPolicy.resolvePolicy(subscription.paymentTier);
      const eventIdsToConfirm = await this.resolveAdminSelectedEventIds(tx, subscription, selectedEventIds, policy);
      tierPolicy.validate(subscription.paymentTier, eventIdsToConfirm);
      const now = new Date();

      const action = await tx.majorEventReceiptValidationAction.create({
        data: {
          subscriptionId,
          receiptId,
          action: ReceiptValidationActionType.APPROVE,
          previousStatus: subscription.subscriptionStatus,
          nextStatus: SubscriptionStatus.CONFIRMED,
          previousRejectionReason: subscription.receiptRejectionReason,
          createdById: actorId,
        },
      });

      await tx.majorEventSubscription.update({
        where: {
          id: subscriptionId,
        },
        data: {
          subscriptionStatus: SubscriptionStatus.CONFIRMED,
          receiptRejectionReason: null,
          receiptValidatedAt: now,
          receiptValidatedBy: actorId,
        },
      });

      await this.sync.syncConfirmedEventSubscriptions(
        tx,
        subscription.majorEventId,
        subscription.personId,
        eventIdsToConfirm,
        SubscriptionStatus.CONFIRMED,
        actorId,
      );
      await this.sync.refreshSportsParticipantPayment(tx, subscriptionId);
      await this.ticketSubscriptions?.forMajorEvent(tx, subscription.majorEventId, subscription.personId);
      await this.attendanceCategories.refreshForMajorEventPerson(subscription.majorEventId, subscription.personId, tx);
      await this.sync.refreshEventSubscriptionCounters(tx, [
        ...subscription.selectedEvents.map((selection) => selection.eventId),
        ...eventIdsToConfirm,
      ]);
      await this.auditLog.record(
        {
          entityType: AuditLogEntityType.RECEIPT_VALIDATION,
          entityId: action.id,
          entityLabel: 'Comprovante de pagamento',
          operation: AuditLogOperation.APPROVE,
          actor: authenticatedUser,
          metadata: notificationAudit('majorEventSubscriptionStatusChanged', 'SUBSCRIBER'),
          before: {
            subscriptionStatus: subscription.subscriptionStatus,
            receiptRejectionReason: subscription.receiptRejectionReason,
          },
          after: {
            subscriptionStatus: SubscriptionStatus.CONFIRMED,
            receiptRejectionReason: null,
            selectedEventIds: eventIdsToConfirm,
          },
          summary: 'Comprovante de pagamento aprovado.',
          scope: { permission: Permission.Receipt.Approve, majorEventId: subscription.majorEventId },
        },
        tx,
      );

      return action;
    });
    await this.sportsApplicationRealtime.publishPaymentChanged(subscriptionId, 'PAYMENT_APPROVED');

    const item = await this.queue.getSubscriptionQueueItem(subscriptionId);
    if (!item) {
      throw new NotFoundException(`Subscription ${subscriptionId} was not found after receipt approval ${result.id}.`);
    }
    await this.queue.notifySubscriptionChanged(SubscriptionStatus.RECEIPT_UNDER_REVIEW, subscriptionId);
    await this.invalidateDashboardInsights();
    return {
      actionId: result.id,
      item,
    };
  }

  async rejectReceipt(
    subscriptionId: string,
    receiptId: string | undefined,
    rejectionCode: ReceiptRejectionCode,
    reason: string | undefined,
    authenticatedUser: AuthenticatedUser,
  ): Promise<AdminReceiptValidationResult> {
    const actorId = getActorId(authenticatedUser);
    const nextStatus = rejectionStatus(rejectionCode);
    const normalizedReason = normalizeRejectionReason(reason);

    if (nextStatus === SubscriptionStatus.REJECTED_INVALID_RECEIPT && !normalizedReason) {
      throw new BadRequestException('A rejection reason is required for invalid receipts.');
    }

    const action = await this.runSerializableSubscriptionTransaction(async (tx) => {
      const subscription = await this.findActionableSubscription(tx, subscriptionId, receiptId);
      const now = new Date();

      const createdAction = await tx.majorEventReceiptValidationAction.create({
        data: {
          subscriptionId,
          receiptId: receiptId ?? null,
          action: ReceiptValidationActionType.REJECT,
          previousStatus: subscription.subscriptionStatus,
          nextStatus,
          previousRejectionReason: subscription.receiptRejectionReason,
          nextRejectionReason: normalizedReason,
          createdById: actorId,
        },
      });

      await tx.majorEventSubscription.update({
        where: {
          id: subscriptionId,
        },
        data: {
          subscriptionStatus: nextStatus,
          receiptRejectionReason: normalizedReason,
          receiptValidatedAt: now,
          receiptValidatedBy: actorId,
        },
      });

      await this.sync.refreshSportsParticipantPayment(tx, subscriptionId);
      await this.ticketSubscriptions?.forMajorEvent(tx, subscription.majorEventId, subscription.personId);
      await this.attendanceCategories.refreshForMajorEventPerson(subscription.majorEventId, subscription.personId, tx);
      await this.auditLog.record(
        {
          entityType: AuditLogEntityType.RECEIPT_VALIDATION,
          entityId: createdAction.id,
          entityLabel: 'Comprovante de pagamento',
          operation: AuditLogOperation.REJECT,
          actor: authenticatedUser,
          metadata: notificationAudit('majorEventSubscriptionStatusChanged', 'SUBSCRIBER'),
          before: {
            subscriptionStatus: subscription.subscriptionStatus,
            receiptRejectionReason: subscription.receiptRejectionReason,
          },
          after: { subscriptionStatus: nextStatus, receiptRejectionReason: normalizedReason },
          summary: 'Comprovante de pagamento rejeitado.',
          scope: { permission: Permission.Receipt.Reject, majorEventId: subscription.majorEventId },
        },
        tx,
      );
      return createdAction;
    });
    await this.sportsApplicationRealtime.publishPaymentChanged(subscriptionId, 'PAYMENT_REJECTED');

    const item = await this.queue.getSubscriptionQueueItem(subscriptionId);
    if (!item) {
      throw new NotFoundException(`Subscription ${subscriptionId} was not found after receipt rejection.`);
    }
    await this.queue.notifySubscriptionChanged(SubscriptionStatus.RECEIPT_UNDER_REVIEW, subscriptionId);
    await this.invalidateDashboardInsights();
    return {
      actionId: action.id,
      item,
    };
  }

  async undoValidationAction(actionId: string, authenticatedUser: AuthenticatedUser): Promise<AdminReceiptQueueItem> {
    const actorId = getActorId(authenticatedUser);

    const action = await this.runSerializableSubscriptionTransaction(async (tx) => {
      const existingAction = await tx.majorEventReceiptValidationAction.findUnique({
        where: {
          id: actionId,
        },
        include: {
          subscription: {
            include: {
              selectedEvents: {
                where: {
                  deletedAt: null,
                },
                select: {
                  eventId: true,
                },
              },
              receipts: {
                orderBy: {
                  uploadedAt: 'desc',
                },
                take: 1,
                select: {
                  id: true,
                },
              },
            },
          },
        },
      });

      if (!existingAction || existingAction.undoneAt) {
        throw new NotFoundException(`Validation action ${actionId} was not found.`);
      }

      const latestReceipt = existingAction.subscription.receipts[0];
      if (
        existingAction.subscription.subscriptionStatus !== existingAction.nextStatus ||
        (existingAction.receiptId ? latestReceipt?.id !== existingAction.receiptId : false)
      ) {
        throw new ConflictException('This validation action can no longer be undone because the subscription changed.');
      }

      const selectedEventIds = existingAction.subscription.selectedEvents.map((selection) => selection.eventId);
      if (existingAction.previousStatus === SubscriptionStatus.CONFIRMED) {
        await ensureWorkspaceTierSubscriptionPolicy(
          tx,
          existingAction.subscription.majorEventId,
          existingAction.subscription.paymentTier,
          selectedEventIds,
        );
      }
      const now = new Date();

      await tx.majorEventSubscription.update({
        where: {
          id: existingAction.subscriptionId,
        },
        data: {
          subscriptionStatus: existingAction.previousStatus,
          receiptRejectionReason: existingAction.previousRejectionReason,
          receiptValidatedAt: null,
          receiptValidatedBy: null,
        },
      });

      await tx.majorEventReceiptValidationAction.update({
        where: {
          id: actionId,
        },
        data: {
          undoneAt: now,
          undoneById: actorId,
        },
      });

      await this.sync.syncConfirmedEventSubscriptions(
        tx,
        existingAction.subscription.majorEventId,
        existingAction.subscription.personId,
        selectedEventIds,
        existingAction.previousStatus,
        actorId,
      );
      await this.sync.refreshSportsParticipantPayment(tx, existingAction.subscriptionId);
      await this.ticketSubscriptions?.forMajorEvent(
        tx,
        existingAction.subscription.majorEventId,
        existingAction.subscription.personId,
      );
      await this.attendanceCategories.refreshForMajorEventPerson(
        existingAction.subscription.majorEventId,
        existingAction.subscription.personId,
        tx,
      );
      await this.sync.refreshEventSubscriptionCounters(tx, selectedEventIds);
      await this.auditLog.record(
        {
          entityType: AuditLogEntityType.RECEIPT_VALIDATION,
          entityId: existingAction.id,
          entityLabel: 'Comprovante de pagamento',
          operation: AuditLogOperation.UNDO,
          actor: authenticatedUser,
          metadata: notificationAudit('majorEventSubscriptionStatusChanged', 'SUBSCRIBER'),
          before: {
            subscriptionStatus: existingAction.nextStatus,
            receiptRejectionReason: existingAction.nextRejectionReason,
          },
          after: {
            subscriptionStatus: existingAction.previousStatus,
            receiptRejectionReason: existingAction.previousRejectionReason,
          },
          summary: 'Validação de comprovante desfeita.',
          scope: { permission: Permission.Receipt.Undo, majorEventId: existingAction.subscription.majorEventId },
        },
        tx,
      );

      return existingAction;
    });
    await this.sportsApplicationRealtime.publishPaymentChanged(action.subscriptionId, 'PAYMENT_REVIEW_UNDONE');

    const item = await this.queue.getSubscriptionQueueItem(action.subscriptionId);
    if (!item) {
      throw new NotFoundException(`Subscription ${action.subscriptionId} was not found after undo.`);
    }
    await this.queue.notifySubscriptionChanged(action.nextStatus, action.subscriptionId);
    await this.invalidateDashboardInsights();
    return item;
  }

  private async resolveAdminSelectedEventIds(
    tx: Prisma.TransactionClient,
    subscription: ActionableReceiptSubscription,
    requestedEventIds: string[] | undefined,
    tierPolicy?: PriceTierEventPolicy,
  ): Promise<string[]> {
    const storedEventIds = subscription.selectedEvents.map((selection) => selection.eventId);
    if (subscription.subscriptionFlow !== MajorEventSubscriptionFlow.RANKED_VOTING) {
      return requestedEventIds?.length ? normalizeRequestedEventIds(requestedEventIds, storedEventIds) : storedEventIds;
    }

    const rankedEvents = await this.buildRankedEventsWithAvailability(tx, subscription);
    const desiredCounts = {
      desiredCourses: subscription.desiredCourses ?? 0,
      desiredLectures: subscription.desiredLectures ?? 0,
      desiredUncategorized: subscription.desiredUncategorized ?? 0,
    };
    const recommendedEventIds = tierPolicy
      ? this.majorEventSubscriptions.allocateRankedEventIds(rankedEvents, desiredCounts, tierPolicy)
      : this.majorEventSubscriptions.allocateRankedEventIds(rankedEvents, desiredCounts);
    if (!requestedEventIds?.length) {
      return recommendedEventIds;
    }

    const normalizedRequestedEventIds = normalizeRequestedEventIds(requestedEventIds, storedEventIds);
    const requestedEventIdSet = new Set(normalizedRequestedEventIds);
    const autoEventIds = tierPolicy
      ? new Set(getTierAutomaticEventIds(tierPolicy, rankedEvents))
      : new Set(
          subscription.selectedEvents
            .filter((selection) => selection.event.autoSubscribe)
            .map((selection) => selection.eventId),
        );
    for (const autoEventId of autoEventIds) {
      if (!requestedEventIdSet.has(autoEventId)) {
        throw new BadRequestException(`Automatic event ${autoEventId} must be confirmed.`);
      }
    }

    const eventsById = new Map(rankedEvents.map((event) => [event.id, event]));
    const requestedEvents = normalizedRequestedEventIds
      .map((eventId) => eventsById.get(eventId))
      .filter((event): event is (typeof rankedEvents)[number] => Boolean(event));
    if (
      !requestedEvents.every((event) => event.slots == null || event.slotsAvailable == null || event.slotsAvailable > 0)
    ) {
      throw new BadRequestException('Cannot approve ranked selections with events that have no available slots.');
    }
    if (getScheduleConflictEventIds(requestedEvents).size > 0) {
      throw new BadRequestException('Cannot approve ranked selections with schedule conflicts.');
    }

    const requestedCounts = countReceiptEventsByCategory(requestedEvents);
    const recommendedCounts = countReceiptEventsByCategory(
      recommendedEventIds
        .map((eventId) => eventsById.get(eventId))
        .filter((event): event is (typeof rankedEvents)[number] => Boolean(event)),
    );
    if (
      requestedCounts.course !== recommendedCounts.course ||
      requestedCounts.lecture !== recommendedCounts.lecture ||
      requestedCounts.uncategorized !== recommendedCounts.uncategorized
    ) {
      throw new BadRequestException(
        'Selected ranked events must match the number of currently allocatable requested events.',
      );
    }

    return normalizedRequestedEventIds;
  }

  private async runSerializableSubscriptionTransaction<T>(
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return runSerializablePrismaTransaction(this.prisma, operation);
  }

  private async buildRankedEventsWithAvailability(
    tx: Prisma.TransactionClient,
    subscription: ActionableReceiptSubscription,
  ) {
    const activeCounts = await Promise.all(
      subscription.selectedEvents.map(async (selection) => ({
        eventId: selection.eventId,
        count: await tx.eventSubscription.count({
          where: {
            eventId: selection.eventId,
            deletedAt: null,
            personId: {
              not: subscription.personId,
            },
          },
        }),
      })),
    );
    const activeCountByEventId = new Map(activeCounts.map((item) => [item.eventId, item.count]));
    return subscription.selectedEvents.map((selection) => ({
      id: selection.event.id,
      type: selection.event.type,
      eventGroupId: selection.event.eventGroupId,
      startDate: selection.event.startDate,
      endDate: selection.event.endDate,
      slots: selection.event.slots,
      slotsAvailable:
        selection.event.slots == null
          ? null
          : Math.max(selection.event.slots - (activeCountByEventId.get(selection.eventId) ?? 0), 0),
      autoSubscribe: selection.event.autoSubscribe,
    }));
  }

  private async findActionableSubscription(
    tx: Prisma.TransactionClient,
    subscriptionId: string,
    receiptId: string | undefined,
  ): Promise<ActionableReceiptSubscription> {
    const subscription = await tx.majorEventSubscription.findUnique({
      where: {
        id: subscriptionId,
      },
      include: {
        selectedEvents: {
          where: {
            deletedAt: null,
          },
          select: {
            eventId: true,
            preferenceOrder: true,
            event: {
              select: {
                id: true,
                type: true,
                eventGroupId: true,
                startDate: true,
                endDate: true,
                slots: true,
                autoSubscribe: true,
              },
            },
          },
          orderBy: [
            {
              preferenceOrder: 'asc',
            },
            {
              event: {
                startDate: 'asc',
              },
            },
          ],
        },
        receipts: {
          orderBy: {
            uploadedAt: 'desc',
          },
          take: 1,
          select: {
            id: true,
          },
        },
      },
    });

    if (!subscription || subscription.deletedAt) {
      throw new NotFoundException(`Subscription ${subscriptionId} was not found.`);
    }

    if (subscription.subscriptionStatus !== SubscriptionStatus.RECEIPT_UNDER_REVIEW) {
      throw new ConflictException('This receipt has already been validated.');
    }

    if (receiptId && subscription.receipts[0]?.id !== receiptId) {
      throw new ConflictException('A newer receipt has been uploaded for this subscription.');
    }

    return subscription;
  }

  private async invalidateDashboardInsights(): Promise<void> {
    try {
      await this.dashboardInsights.invalidateCachedInsights();
    } catch (error: unknown) {
      this.logger.warn(
        `Dashboard cache invalidation failed after receipt validation commit: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
