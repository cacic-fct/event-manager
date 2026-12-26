import { activeParents, checkReview } from '../recovery/changes';
import { majorReview } from '../recovery/major-review';
import { ScheduleSwitchReview } from '../recovery/models';
import { TicketSubscriptionSyncService } from '../../events/ticket-subscription-sync.service';
import { IncludePastParticipation } from '../../audiences/past-participation.decorator';
import { BadRequestException, NotFoundException, Optional, UseGuards } from '@nestjs/common';
import { Args, Context, Info, Mutation, Query, Resolver } from '@nestjs/graphql';
import type { GraphQLResolveInfo } from 'graphql';
import {
  AuditLogEntityType,
  AuditLogOperation,
  MajorEventSubscriptionFlow,
  Prisma,
  SubscriptionStatus,
} from '@prisma/client';
import { Permission } from '@cacic-fct/shared-permissions';
import { PrismaService } from '../../prisma/prisma.service';
import { CurrentUserContextService } from '../context.service';
import { CurrentUserEventMapperService } from '../mapper.service';
import { type EventRecord, EVENT_SELECT, type GraphqlContext } from '../selects';
import { CurrentUserMajorEventSubscriptionService } from './subscription.service';
import { CurrentUserPublicEventService } from '../public-event.service';
import { AttendanceCategoryService } from '../../events/attendance-category.service';
import { FrozenResourceService } from '../../common/frozen-resource.service';
import { graphqlFieldRequested } from '../../common/graphql-field-requested';
import { runSerializablePrismaTransaction } from '../../common/serializable-prisma-transaction';
import { AuditLogService } from '../../audit-log/audit-log.service';
import {
  CurrentUserMajorEventFeedItem,
  CurrentUserMajorEventSubscription,
  UpsertCurrentUserMajorEventSubscriptionInput,
} from '../models';
import { RateLimit } from '../../rate-limit/rate-limit.decorator';
import { RateLimitGuard } from '../../rate-limit/rate-limit.guard';
import { RATE_LIMIT_POLICIES } from '../../rate-limit/rate-limit.policies';
import { PUBLIC_MAJOR_EVENT_WHERE, publicRegularSubscriptionEventWhere } from '../../public-events/models';
import { EventFormsService } from '../../event-forms/event-forms.service';
import { buildMajorEventSubscriptionAuditSnapshot } from '../../common/major-event-subscription-audit';
import { normalizeAttendancePriceTier } from '../../events/attendance-price-tier-policy';
import {
  ensureTierAllowsEventIds,
  getTierAutomaticEventIds,
  getTierEligibleEvents,
  resolvePriceTierEventPolicy,
  type PriceTierEventPolicy,
} from './tier-event-policy';

export function isConfirmedSportsOnlySubscription(subscription: {
  subscriptionStatus: SubscriptionStatus;
  selectedEvents: readonly { id: string }[];
  sportsTournamentParticipants: readonly { id: string }[];
}): boolean {
  return (
    subscription.subscriptionStatus === SubscriptionStatus.CONFIRMED &&
    subscription.selectedEvents.length === 0 &&
    subscription.sportsTournamentParticipants.length > 0
  );
}

export function majorEventIncludesEventRegistration(
  majorEvent: {
    isPaymentRequired: boolean;
    majorEventPrices: Array<{
      tiers: Array<{
        name: string;
        includesEventRegistration?: boolean;
        includesSportsRegistration?: boolean | null;
      }>;
    }>;
  },
  paymentTier: string | null,
): boolean {
  resolvePriceTierEventPolicy(majorEvent, paymentTier);
  if (!majorEvent.isPaymentRequired || !paymentTier) {
    return true;
  }

  const normalizedPaymentTier = normalizeAttendancePriceTier(paymentTier);
  const selectedTier = majorEvent.majorEventPrices
    .flatMap((price) => price.tiers)
    .find((tier) => normalizeAttendancePriceTier(tier.name) === normalizedPaymentTier);

  return selectedTier?.includesEventRegistration !== false;
}

function ensureEventRegistrationSelectionIsAllowed(
  includesEventRegistration: boolean,
  selectedEventIds: readonly string[],
): void {
  if (!includesEventRegistration && selectedEventIds.length > 0) {
    throw new BadRequestException('A modalidade selecionada não permite inscrição em eventos.');
  }

  if (includesEventRegistration && selectedEventIds.length === 0) {
    throw new BadRequestException('At least one event must be selected for the major-event subscription.');
  }
}

function ensureEventRegistrationCountsAreAllowed(
  includesEventRegistration: boolean,
  input: {
    desiredCourses?: number | null;
    desiredLectures?: number | null;
    desiredUncategorized?: number | null;
  },
): void {
  if (
    !includesEventRegistration &&
    [input.desiredCourses, input.desiredLectures, input.desiredUncategorized].some(
      (value) => value !== undefined && value !== null && value !== 0,
    )
  ) {
    throw new BadRequestException('A modalidade selecionada não permite definir quantidades de eventos.');
  }
}

function majorEventEventWhere(majorEventId: string): Prisma.EventWhereInput {
  return {
    OR: [{ majorEventId }, { eventGroup: { majorEventId, deletedAt: null } }],
  };
}

@Resolver()
export class CurrentUserMajorEventSubscriptionsResolver {
  constructor(
    private readonly prisma: PrismaService,
    private readonly currentUserContext: CurrentUserContextService,
    private readonly mapper: CurrentUserEventMapperService,
    private readonly publicEvents: CurrentUserPublicEventService,
    private readonly majorEventSubscriptions: CurrentUserMajorEventSubscriptionService,
    private readonly attendanceCategories: AttendanceCategoryService,
    private readonly frozenResources: FrozenResourceService,
    private readonly auditLog: AuditLogService,
    private readonly eventForms: EventFormsService,
    @Optional() private readonly ticketSubscriptions?: TicketSubscriptionSyncService,
  ) {}

  @Query(() => [CurrentUserMajorEventSubscription], {
    name: 'currentUserMajorEventSubscriptions',
  })
  async currentUserMajorEventSubscriptions(
    @Context() context: GraphqlContext,
  ): Promise<CurrentUserMajorEventSubscription[]> {
    const authenticatedUser = this.currentUserContext.getAuthenticatedUser(context);
    const { person } = await this.currentUserContext.resolveCurrentUserContext(authenticatedUser);
    if (!person) {
      return [];
    }

    const paymentInfoTableExists = await this.publicEvents.hasPaymentInfoTable();
    const subscriptions = await this.prisma.majorEventSubscription.findMany({
      where: {
        personId: person.id,
        deletedAt: null,
        majorEvent: {
          deletedAt: null,
        },
      },
      select: this.publicEvents.getMajorEventSubscriptionSelect(paymentInfoTableExists),
      orderBy: {
        createdAt: 'desc',
      },
    });

    if (subscriptions.length === 0) {
      return [];
    }

    const majorEventIds = subscriptions.map((subscription) => subscription.majorEventId);
    const selectedEventsByMajorEventId = await this.majorEventSubscriptions.getSelectedEventsByMajorEvent(
      person.id,
      majorEventIds,
    );

    return subscriptions.map((subscription) => ({
      id: subscription.id,
      majorEventId: subscription.majorEventId,
      majorEvent: this.mapper.mapPublicMajorEvent(subscription.majorEvent),
      subscriptionStatus: subscription.subscriptionStatus,
      amountPaid: subscription.amountPaid ?? undefined,
      paymentDate: subscription.paymentDate ?? undefined,
      paymentTier: subscription.paymentTier ?? undefined,
      imageLicenseAgreementAccepted: subscription.imageLicenseAgreementAccepted,
      selectedEvents: selectedEventsByMajorEventId.get(subscription.majorEventId) ?? [],
      notSubscribedEvents: [],
    }));
  }

  @Query(() => [CurrentUserMajorEventFeedItem], {
    name: 'currentUserMajorEventFeed',
    description:
      'Get current-user major events where the person is subscribed, a lecturer, has an issued major-event certificate, attended an event, or has a sports management role.',
  })
  @IncludePastParticipation()
  async currentUserMajorEventFeed(
    @Context() context: GraphqlContext,
    @Info() info?: GraphQLResolveInfo,
    @Args('majorEventId', { type: () => String, nullable: true }) majorEventId?: string,
  ): Promise<CurrentUserMajorEventFeedItem[]> {
    const authenticatedUser = this.currentUserContext.getAuthenticatedUser(context);
    const { person } = await this.currentUserContext.resolveCurrentUserContext(authenticatedUser, false, {
      requestContext: context,
    });
    if (!person) {
      return [];
    }

    const paymentInfoTableExists =
      graphqlFieldRequested(info, ['majorEvent', 'paymentInfo']) && (await this.publicEvents.hasPaymentInfoTable());

    return this.majorEventSubscriptions.getCurrentUserMajorEventFeedItems(person.id, paymentInfoTableExists, {
      includeSelectedEvents: graphqlFieldRequested(info, ['selectedEvents']),
      ...(majorEventId != null ? { majorEventId } : {}),
    });
  }

  @Query(() => CurrentUserMajorEventSubscription, {
    name: 'currentUserMajorEventSubscription',
    nullable: true,
  })
  @IncludePastParticipation()
  async currentUserMajorEventSubscription(
    @Args('majorEventId', { type: () => String }) majorEventId: string,
    @Context() context: GraphqlContext,
    @Info() info?: GraphQLResolveInfo,
  ): Promise<CurrentUserMajorEventSubscription | null> {
    const authenticatedUser = this.currentUserContext.getAuthenticatedUser(context);
    const { person } = await this.currentUserContext.resolveCurrentUserContext(authenticatedUser, false, {
      requestContext: context,
    });
    if (!person) {
      return null;
    }

    const paymentInfoTableExists =
      graphqlFieldRequested(info, ['majorEvent', 'paymentInfo']) && (await this.publicEvents.hasPaymentInfoTable());
    const subscription = await this.prisma.majorEventSubscription.findFirst({
      where: {
        majorEventId,
        personId: person.id,
        deletedAt: null,
      },
      select: this.publicEvents.getMajorEventSubscriptionSelect(paymentInfoTableExists),
    });

    if (!subscription) {
      await this.publicEvents.requirePublicMajorEvent(majorEventId);
      return null;
    }

    const canceledEvents =
      subscription.canceledEventIds?.length && graphqlFieldRequested(info, ['canceledEvents'])
        ? await this.prisma.event.findMany({
            where: {
              id: { in: subscription.canceledEventIds },
              canceledAt: { not: null },
              AND: [majorEventEventWhere(majorEventId)],
            },
            select: { id: true, name: true, emoji: true, startDate: true, endDate: true },
            orderBy: { startDate: 'asc' },
          })
        : [];
    const includeEvents =
      graphqlFieldRequested(info, ['selectedEvents']) || graphqlFieldRequested(info, ['notSubscribedEvents']);
    const { selectedEvents, notSubscribedEvents } = includeEvents
      ? await this.majorEventSubscriptions.getMajorEventSubscriptionEvents(person.id, majorEventId)
      : { selectedEvents: [], notSubscribedEvents: [] };

    return {
      id: subscription.id,
      majorEventId: subscription.majorEventId,
      majorEvent: this.mapper.mapPublicMajorEvent(subscription.majorEvent),
      subscriptionStatus: subscription.subscriptionStatus,
      amountPaid: subscription.amountPaid ?? undefined,
      paymentDate: subscription.paymentDate ?? undefined,
      paymentTier: subscription.paymentTier ?? undefined,
      imageLicenseAgreementAccepted: subscription.imageLicenseAgreementAccepted,
      ...(canceledEvents.length ? { canceledEvents } : {}),
      selectedEvents,
      notSubscribedEvents,
    };
  }

  @Mutation(() => CurrentUserMajorEventSubscription, {
    name: 'upsertCurrentUserMajorEventSubscription',
  })
  @UseGuards(RateLimitGuard)
  @RateLimit(RATE_LIMIT_POLICIES.majorEventSubscription, [{ source: 'args', path: 'input.majorEventId' }])
  async upsertCurrentUserMajorEventSubscription(
    @Args('input', { type: () => UpsertCurrentUserMajorEventSubscriptionInput })
    input: UpsertCurrentUserMajorEventSubscriptionInput,
    @Context() context: GraphqlContext,
  ): Promise<CurrentUserMajorEventSubscription> {
    const result = await this.processRegistration(input, context, false);
    if ('revision' in result) throw new BadRequestException('Revise a troca.');
    return result;
  }

  @Query(() => ScheduleSwitchReview)
  @UseGuards(RateLimitGuard)
  @RateLimit(RATE_LIMIT_POLICIES.currentUserMyDay)
  async reviewMajorSwitch(
    @Args('input', { type: () => UpsertCurrentUserMajorEventSubscriptionInput })
    input: UpsertCurrentUserMajorEventSubscriptionInput,
    @Context() context: GraphqlContext,
  ): Promise<ScheduleSwitchReview> {
    const result = await this.processRegistration(input, context, true);
    if (!('revision' in result)) throw new BadRequestException('Troca indisponível.');
    return result;
  }

  private async processRegistration(
    input: UpsertCurrentUserMajorEventSubscriptionInput,
    context: GraphqlContext,
    preview: boolean,
  ): Promise<CurrentUserMajorEventSubscription | ScheduleSwitchReview> {
    const fromEventId = input.fromEventId;
    const recovering = fromEventId != null;
    if (!recovering && (preview || input.reviewRevision != null || input.confirmRankedSwap)) {
      throw new BadRequestException('Informe a atividade alterada.');
    }
    const authenticatedUser = this.currentUserContext.getAuthenticatedUser(context);
    await this.frozenResources.assertMajorEventMutable(input.majorEventId, authenticatedUser, 'edit');
    const person = await this.currentUserContext.requireCurrentPerson(context);
    const now = new Date();

    const paymentInfoTableExists = await this.publicEvents.hasPaymentInfoTable();
    let majorEvent = await this.prisma.majorEvent.findFirst({
      where: {
        ...PUBLIC_MAJOR_EVENT_WHERE,
        id: input.majorEventId,
      },
      select: this.publicEvents.getMajorEventSelect(paymentInfoTableExists),
    });

    if (!majorEvent) {
      throw new NotFoundException(`Major event ${input.majorEventId} was not found.`);
    }

    if (majorEvent.requiresImageLicenseAgreement && input.imageLicenseAgreementAccepted !== true) {
      throw new BadRequestException(
        `Subscription for major event ${input.majorEventId} requires acceptance of the CACiC image-license agreement.`,
      );
    }

    const isSubscriptionWindowClosed =
      (majorEvent.subscriptionStartDate != null && now < majorEvent.subscriptionStartDate) ||
      (majorEvent.subscriptionEndDate != null && now > majorEvent.subscriptionEndDate);
    const shouldAttemptConsentOnlyUpdate =
      majorEvent.requiresImageLicenseAgreement &&
      input.imageLicenseAgreementAccepted === true &&
      isSubscriptionWindowClosed &&
      majorEvent.endDate > now;
    if (!recovering && shouldAttemptConsentOnlyUpdate) {
      const acceptedSubscription = await this.runSerializableSubscriptionTransaction(async (tx) => {
        const transactionNow = new Date();
        const transactionMajorEvent = await tx.majorEvent.findFirst({
          where: {
            ...PUBLIC_MAJOR_EVENT_WHERE,
            id: input.majorEventId,
          },
          select: this.publicEvents.getMajorEventSelect(paymentInfoTableExists),
        });
        if (!transactionMajorEvent) {
          throw new NotFoundException(`Major event ${input.majorEventId} was not found.`);
        }

        const transactionWindowClosed =
          (transactionMajorEvent.subscriptionStartDate != null &&
            transactionNow < transactionMajorEvent.subscriptionStartDate) ||
          (transactionMajorEvent.subscriptionEndDate != null &&
            transactionNow > transactionMajorEvent.subscriptionEndDate);
        if (
          !transactionMajorEvent.requiresImageLicenseAgreement ||
          transactionMajorEvent.endDate <= transactionNow ||
          !transactionWindowClosed
        ) {
          return null;
        }

        const existingSubscription = await tx.majorEventSubscription.findFirst({
          where: {
            majorEventId: input.majorEventId,
            personId: person.id,
            deletedAt: null,
            subscriptionStatus: { not: SubscriptionStatus.CANCELED },
            imageLicenseAgreementAccepted: false,
          },
          select: { id: true },
        });
        if (!existingSubscription) {
          return null;
        }

        const acceptedResult = await tx.majorEventSubscription.updateMany({
          where: {
            id: existingSubscription.id,
            imageLicenseAgreementAccepted: false,
          },
          data: { imageLicenseAgreementAccepted: true },
        });
        const acceptedSubscription = await tx.majorEventSubscription.findFirst({
          where: { id: existingSubscription.id, deletedAt: null },
          select: this.publicEvents.getMajorEventSubscriptionSelect(paymentInfoTableExists),
        });
        if (!acceptedSubscription) {
          return null;
        }
        if (acceptedResult.count > 0) {
          await this.auditLog.record(
            {
              entityType: AuditLogEntityType.MAJOR_EVENT_SUBSCRIPTION,
              entityId: acceptedSubscription.id,
              entityLabel: person.id,
              operation: AuditLogOperation.UPDATE,
              actor: authenticatedUser,
              before: {
                id: existingSubscription.id,
                majorEventId: input.majorEventId,
                personId: person.id,
                imageLicenseAgreementAccepted: false,
              },
              after: {
                id: acceptedSubscription.id,
                majorEventId: acceptedSubscription.majorEventId,
                personId: person.id,
                imageLicenseAgreementAccepted: true,
              },
              scope: {
                permission: Permission.Subscription.Update,
                majorEventId: input.majorEventId,
              },
              summary: 'Aceite do termo de uso de imagem registrado pelo usuário.',
            },
            tx,
          );
        }
        return acceptedSubscription;
      });

      if (acceptedSubscription) {
        const { selectedEvents, notSubscribedEvents } =
          await this.majorEventSubscriptions.getMajorEventSubscriptionEvents(person.id, input.majorEventId);
        return {
          id: acceptedSubscription.id,
          majorEventId: acceptedSubscription.majorEventId,
          majorEvent: this.mapper.mapPublicMajorEvent(acceptedSubscription.majorEvent),
          subscriptionStatus: acceptedSubscription.subscriptionStatus,
          amountPaid: acceptedSubscription.amountPaid ?? undefined,
          paymentDate: acceptedSubscription.paymentDate ?? undefined,
          paymentTier: acceptedSubscription.paymentTier ?? undefined,
          imageLicenseAgreementAccepted: acceptedSubscription.imageLicenseAgreementAccepted,
          selectedEvents,
          notSubscribedEvents,
        };
      }
    }
    this.majorEventSubscriptions.ensureMajorEventSubscriptionWindowOpen(majorEvent);

    let selfServicePayment = this.majorEventSubscriptions.resolveSelfServicePayment(majorEvent, input.paymentTier);
    let tierEventPolicy = resolvePriceTierEventPolicy(majorEvent, selfServicePayment.paymentTier);
    const includesEventRegistration = majorEventIncludesEventRegistration(majorEvent, selfServicePayment.paymentTier);
    let selectedEventIds = this.majorEventSubscriptions.normalizeSelectedEventIds(input.selectedEventIds);
    ensureEventRegistrationSelectionIsAllowed(includesEventRegistration, selectedEventIds);
    ensureEventRegistrationCountsAreAllowed(includesEventRegistration, input);

    let isRankedSubscription = majorEvent.rankedSubscriptionEnabled;
    let selectedEventsById = new Map<string, EventRecord>();
    let selectedEventIdSet = new Set<string>();

    let desiredCounts: ReturnType<CurrentUserMajorEventSubscriptionService['resolveRankedDesiredCounts']> | null = null;
    if (includesEventRegistration) {
      const availableSubscriptionEvents = await this.prisma.event.findMany({
        where: {
          AND: [activeParents, publicRegularSubscriptionEventWhere(now), majorEventEventWhere(input.majorEventId)],
        },
        select: EVENT_SELECT,
        orderBy: {
          startDate: 'asc',
        },
      });
      const tierPolicyEvents = tierEventPolicy.restrictEventSelection
        ? await this.prisma.event.findMany({
            where: {
              deletedAt: null,
              AND: [majorEventEventWhere(input.majorEventId)],
            },
            select: {
              id: true,
              eventGroupId: true,
            },
          })
        : availableSubscriptionEvents;

      const explicitSelectedEventIds = selectedEventIds;
      ensureTierAllowsEventIds(tierEventPolicy, explicitSelectedEventIds, tierPolicyEvents);
      const requiredAutoSubscribeEventIds = getTierAutomaticEventIds(
        tierEventPolicy,
        availableSubscriptionEvents,
        tierPolicyEvents,
      );
      const allSubscriptionEvents = getTierEligibleEvents(
        tierEventPolicy,
        availableSubscriptionEvents,
        tierPolicyEvents,
      );
      const allSubscriptionEventsById = new Map(allSubscriptionEvents.map((event) => [event.id, event]));
      selectedEventIds = this.majorEventSubscriptions.normalizeSelectedEventIds([
        ...requiredAutoSubscribeEventIds,
        ...explicitSelectedEventIds,
      ]);
      ensureTierAllowsEventIds(tierEventPolicy, selectedEventIds, availableSubscriptionEvents);
      const selectedEvents = selectedEventIds
        .map((eventId) => allSubscriptionEventsById.get(eventId))
        .filter((event): event is EventRecord => Boolean(event));

      selectedEventsById = new Map(selectedEvents.map((event) => [event.id, event]));
      const missingSelectedEventIds = selectedEventIds.filter((eventId) => !selectedEventsById.has(eventId));
      if (missingSelectedEventIds.length > 0) {
        throw new BadRequestException(
          `Some selected events are invalid for major event ${input.majorEventId}: ${missingSelectedEventIds.join(', ')}.`,
        );
      }
      selectedEventIdSet = new Set(selectedEventIds);

      if (isRankedSubscription) {
        desiredCounts = this.majorEventSubscriptions.resolveRankedDesiredCounts(
          majorEvent,
          allSubscriptionEvents,
          input,
          tierEventPolicy,
        );
      } else {
        this.majorEventSubscriptions.ensureMajorEventEventLimits(majorEvent, selectedEvents, tierEventPolicy);
        this.majorEventSubscriptions.ensureMajorEventScheduleHasNoConflicts(selectedEvents);
      }

      const allGroupedEvents = tierEventPolicy.restrictEventSelection
        ? tierPolicyEvents.filter((event) => event.eventGroupId != null)
        : await this.prisma.event.findMany({
            where: {
              AND: [
                activeParents,
                publicRegularSubscriptionEventWhere(now),
                {
                  eventGroupId: { not: null },
                  ...majorEventEventWhere(input.majorEventId),
                },
              ],
            },
            select: {
              id: true,
              eventGroupId: true,
            },
          });
      this.majorEventSubscriptions.ensureEventGroupsAreFullySelected(selectedEventIdSet, allGroupedEvents);

      const missingAutoSubscribeEventIds = requiredAutoSubscribeEventIds.filter(
        (eventId) => !selectedEventIdSet.has(eventId),
      );
      if (missingAutoSubscribeEventIds.length > 0) {
        throw new BadRequestException(
          `Auto-subscribe events must be selected: ${missingAutoSubscribeEventIds.join(', ')}.`,
        );
      }
    }

    const upsertResult = await this.runSerializableSubscriptionTransaction(async (tx) => {
      const transactionNow = new Date();
      // Repeat every rule that drives the write inside the serializable
      // transaction. The preflight read is only for fast feedback; it must
      // not be the authority when an administrator changes publication,
      // dates, prices, or selectable events concurrently.
      const transactionMajorEvent = await tx.majorEvent.findFirst({
        where: {
          ...PUBLIC_MAJOR_EVENT_WHERE,
          id: input.majorEventId,
        },
        select: this.publicEvents.getMajorEventSelect(paymentInfoTableExists),
      });
      if (!transactionMajorEvent) {
        throw new NotFoundException(`Major event ${input.majorEventId} was not found.`);
      }
      if (transactionMajorEvent.requiresImageLicenseAgreement && input.imageLicenseAgreementAccepted !== true) {
        throw new BadRequestException(
          `Subscription for major event ${input.majorEventId} requires acceptance of the CACiC image-license agreement.`,
        );
      }

      this.majorEventSubscriptions.ensureMajorEventSubscriptionWindowOpen(transactionMajorEvent);

      const transactionSelfServicePayment = this.majorEventSubscriptions.resolveSelfServicePayment(
        transactionMajorEvent,
        input.paymentTier,
      );
      const transactionTierEventPolicy = resolvePriceTierEventPolicy(
        transactionMajorEvent,
        transactionSelfServicePayment.paymentTier,
      );
      const transactionIncludesEventRegistration = majorEventIncludesEventRegistration(
        transactionMajorEvent,
        transactionSelfServicePayment.paymentTier,
      );
      const transactionExplicitSelectedEventIds = this.majorEventSubscriptions.normalizeSelectedEventIds(
        input.selectedEventIds,
      );
      ensureEventRegistrationSelectionIsAllowed(
        transactionIncludesEventRegistration,
        transactionExplicitSelectedEventIds,
      );
      ensureEventRegistrationCountsAreAllowed(transactionIncludesEventRegistration, input);

      const transactionAvailableSubscriptionEvents: EventRecord[] = transactionIncludesEventRegistration
        ? await tx.event.findMany({
            where: {
              AND: [
                activeParents,
                publicRegularSubscriptionEventWhere(transactionNow),
                majorEventEventWhere(input.majorEventId),
              ],
            },
            select: EVENT_SELECT,
            orderBy: {
              startDate: 'asc',
            },
          })
        : [];
      const transactionTierPolicyEvents =
        transactionIncludesEventRegistration && transactionTierEventPolicy.restrictEventSelection
          ? await tx.event.findMany({
              where: {
                deletedAt: null,
                AND: [majorEventEventWhere(input.majorEventId)],
              },
              select: {
                id: true,
                eventGroupId: true,
              },
            })
          : transactionAvailableSubscriptionEvents;
      if (transactionIncludesEventRegistration) {
        ensureTierAllowsEventIds(
          transactionTierEventPolicy,
          transactionExplicitSelectedEventIds,
          transactionTierPolicyEvents,
        );
      }
      const transactionRequiredAutoSubscribeEventIds = transactionIncludesEventRegistration
        ? getTierAutomaticEventIds(
            transactionTierEventPolicy,
            transactionAvailableSubscriptionEvents,
            transactionTierPolicyEvents,
          )
        : [];
      const transactionAllSubscriptionEvents = transactionIncludesEventRegistration
        ? getTierEligibleEvents(
            transactionTierEventPolicy,
            transactionAvailableSubscriptionEvents,
            transactionTierPolicyEvents,
          )
        : [];
      const transactionEventsById = new Map(transactionAllSubscriptionEvents.map((event) => [event.id, event]));
      const transactionSelectedEventIds = transactionIncludesEventRegistration
        ? this.majorEventSubscriptions.normalizeSelectedEventIds([
            ...transactionRequiredAutoSubscribeEventIds,
            ...transactionExplicitSelectedEventIds,
          ])
        : [];
      if (transactionIncludesEventRegistration) {
        ensureTierAllowsEventIds(transactionTierEventPolicy, transactionSelectedEventIds, transactionTierPolicyEvents);
      }
      const transactionSelectedEvents = transactionSelectedEventIds
        .map((eventId) => transactionEventsById.get(eventId))
        .filter((event): event is EventRecord => Boolean(event));
      const transactionSelectedEventsById = new Map(transactionSelectedEvents.map((event) => [event.id, event]));
      const transactionSelectedEventIdSet = new Set(transactionSelectedEventIds);
      let transactionDesiredCounts: ReturnType<
        CurrentUserMajorEventSubscriptionService['resolveRankedDesiredCounts']
      > | null = null;

      if (transactionIncludesEventRegistration) {
        const transactionMissingSelectedEventIds = transactionSelectedEventIds.filter(
          (eventId) => !transactionSelectedEventsById.has(eventId),
        );
        if (transactionMissingSelectedEventIds.length > 0) {
          throw new BadRequestException(
            `Some selected events are invalid for major event ${input.majorEventId}: ${transactionMissingSelectedEventIds.join(', ')}.`,
          );
        }

        transactionDesiredCounts = transactionMajorEvent.rankedSubscriptionEnabled
          ? this.majorEventSubscriptions.resolveRankedDesiredCounts(
              transactionMajorEvent,
              transactionAllSubscriptionEvents,
              input,
              transactionTierEventPolicy,
            )
          : null;
        if (transactionMajorEvent.rankedSubscriptionEnabled && transactionDesiredCounts) {
          // resolveRankedDesiredCounts performs the ranked count validation;
          // keeping this call inside the transaction protects it from stale
          // price/category configuration.
        } else {
          this.majorEventSubscriptions.ensureMajorEventEventLimits(
            transactionMajorEvent,
            transactionSelectedEvents,
            transactionTierEventPolicy,
          );
          this.majorEventSubscriptions.ensureMajorEventScheduleHasNoConflicts(transactionSelectedEvents);
        }

        const transactionAllGroupedEvents = transactionTierEventPolicy.restrictEventSelection
          ? transactionTierPolicyEvents.filter((event) => event.eventGroupId != null)
          : await tx.event.findMany({
              where: {
                AND: [
                  activeParents,
                  publicRegularSubscriptionEventWhere(transactionNow),
                  {
                    eventGroupId: { not: null },
                    ...majorEventEventWhere(input.majorEventId),
                  },
                ],
              },
              select: {
                id: true,
                eventGroupId: true,
              },
            });
        this.majorEventSubscriptions.ensureEventGroupsAreFullySelected(
          transactionSelectedEventIdSet,
          transactionAllGroupedEvents,
        );
        const transactionMissingAutoSubscribeEventIds = transactionRequiredAutoSubscribeEventIds.filter(
          (eventId) => !transactionSelectedEventIdSet.has(eventId),
        );
        if (transactionMissingAutoSubscribeEventIds.length > 0) {
          throw new BadRequestException(
            `Auto-subscribe events must be selected: ${transactionMissingAutoSubscribeEventIds.join(', ')}.`,
          );
        }
      }

      majorEvent = transactionMajorEvent;
      isRankedSubscription = transactionMajorEvent.rankedSubscriptionEnabled;
      tierEventPolicy = transactionTierEventPolicy;
      selectedEventIds = transactionSelectedEventIds;
      selectedEventsById = transactionSelectedEventsById;
      selectedEventIdSet = transactionSelectedEventIdSet;
      desiredCounts = transactionDesiredCounts;
      selfServicePayment = transactionSelfServicePayment;

      const submittedFormIds: string[] = [];
      const existingSubscription = await tx.majorEventSubscription.findFirst({
        where: {
          majorEventId: input.majorEventId,
          personId: person.id,
          deletedAt: null,
        },
        select: {
          id: true,
          subscriptionStatus: true,
          updatedAt: true,
          imageLicenseAgreementAccepted: true,
          amountPaid: true,
          paymentTier: true,
          selectedEvents: {
            where: { deletedAt: null },
            select: { id: true },
            take: 1,
          },
          sportsTournamentParticipants: {
            where: { deletedAt: null },
            select: { id: true },
            take: 1,
          },
        },
      });

      let recovered: Awaited<ReturnType<typeof majorReview>> | undefined;
      let reviewedAllocation: string[] | undefined;
      if (recovering) {
        if (
          existingSubscription?.subscriptionStatus !== SubscriptionStatus.CONFIRMED ||
          existingSubscription.paymentTier !== selfServicePayment.paymentTier
        ) {
          throw new BadRequestException('A troca exige uma inscrição confirmada na mesma faixa.');
        }
        recovered = await majorReview(
          tx,
          person.id,
          input.majorEventId,
          fromEventId,
          transactionNow,
          isRankedSubscription,
          async (preserved) => {
            if (!isRankedSubscription || !desiredCounts) return selectedEventIds;
            const preservedIds = new Set(preserved.map((event) => event.id));
            return this.resolveRankedConfirmationEventIds(
              tx,
              person.id,
              selectedEventIds.filter((id) => !preservedIds.has(id)),
              selectedEventsById,
              this.majorEventSubscriptions.remainingRankedDesiredCounts(desiredCounts, tierEventPolicy, preserved),
              tierEventPolicy,
              new Set(transactionRequiredAutoSubscribeEventIds),
            );
          },
          transactionSelectedEvents,
          new Set(transactionEventsById.keys()),
          existingSubscription,
          tierEventPolicy,
        );
        if (preview) return { review: recovered.review };
        checkReview(recovered.review, input.reviewRevision);
        reviewedAllocation = recovered.allocation;
        if (isRankedSubscription && input.confirmRankedSwap !== true) {
          throw new BadRequestException('Confirme a troca das vagas distribuídas por preferência.');
        }
      }

      if (
        !recovering &&
        existingSubscription?.sportsTournamentParticipants.length &&
        existingSubscription.paymentTier &&
        (existingSubscription.paymentTier !== selfServicePayment.paymentTier ||
          existingSubscription.amountPaid !== selfServicePayment.amountPaid)
      ) {
        throw new BadRequestException(
          'A faixa de pagamento já foi definida na inscrição do torneio. Use a mesma faixa para as atividades.',
        );
      }

      if (
        existingSubscription?.subscriptionStatus === SubscriptionStatus.CONFIRMED &&
        !recovering &&
        !isConfirmedSportsOnlySubscription(existingSubscription)
      ) {
        if (majorEvent.requiresImageLicenseAgreement && input.imageLicenseAgreementAccepted === true) {
          const acceptedResult = await tx.majorEventSubscription.updateMany({
            where: {
              id: existingSubscription.id,
              imageLicenseAgreementAccepted: false,
            },
            data: { imageLicenseAgreementAccepted: true },
          });
          const acceptedSubscription = await tx.majorEventSubscription.findFirst({
            where: { id: existingSubscription.id, deletedAt: null },
            select: this.publicEvents.getMajorEventSubscriptionSelect(paymentInfoTableExists),
          });
          if (!acceptedSubscription) {
            throw new NotFoundException(`Subscription for major event ${input.majorEventId} was not found.`);
          }
          if (acceptedResult.count > 0) {
            await this.auditLog.record(
              {
                entityType: AuditLogEntityType.MAJOR_EVENT_SUBSCRIPTION,
                entityId: acceptedSubscription.id,
                entityLabel: person.id,
                operation: AuditLogOperation.UPDATE,
                actor: authenticatedUser,
                before: {
                  id: existingSubscription.id,
                  majorEventId: input.majorEventId,
                  personId: person.id,
                  imageLicenseAgreementAccepted: false,
                },
                after: {
                  id: acceptedSubscription.id,
                  majorEventId: acceptedSubscription.majorEventId,
                  personId: person.id,
                  imageLicenseAgreementAccepted: true,
                },
                scope: {
                  permission: Permission.Subscription.Update,
                  majorEventId: input.majorEventId,
                },
                summary: 'Aceite do termo de uso de imagem registrado pelo usuário.',
              },
              tx,
            );
          }
          return {
            subscription: acceptedSubscription,
            consentOnly: true,
            createdSubscription: false,
            submittedFormIds,
          };
        }
        throw new BadRequestException(
          `Subscription for major event ${input.majorEventId} is already confirmed and cannot be changed.`,
        );
      }

      const previousSubscription = existingSubscription
        ? await tx.majorEventSubscription.findFirst({
            where: {
              id: existingSubscription.id,
              deletedAt: null,
            },
            select: this.publicEvents.getMajorEventSubscriptionSelect(paymentInfoTableExists),
          })
        : null;
      const previousSelectedEventIds = existingSubscription
        ? (
            await tx.majorEventSubscriptionEventSelection.findMany({
              where: {
                subscriptionId: existingSubscription.id,
                deletedAt: null,
              },
              select: {
                eventId: true,
                preferenceOrder: true,
              },
              orderBy: [{ preferenceOrder: 'asc' }, { eventId: 'asc' }],
            })
          ).map((selection) => selection.eventId)
        : [];
      const previousAuditSnapshot = previousSubscription
        ? buildMajorEventSubscriptionAuditSnapshot(previousSubscription, previousSelectedEventIds)
        : null;

      const nextStatus = this.majorEventSubscriptions.resolveNextSubscriptionStatus(
        majorEvent.isPaymentRequired,
        selfServicePayment.amountPaid,
        existingSubscription?.subscriptionStatus,
      );

      if (existingSubscription) {
        const updateData: Prisma.MajorEventSubscriptionUpdateInput = {};
        if (!recovering) {
          updateData.amountPaid = selfServicePayment.amountPaid;
          updateData.paymentTier = selfServicePayment.paymentTier;
        }
        updateData.subscriptionFlow = isRankedSubscription
          ? MajorEventSubscriptionFlow.RANKED_VOTING
          : MajorEventSubscriptionFlow.REGULAR;
        updateData.desiredCourses = desiredCounts?.desiredCourses ?? null;
        updateData.desiredLectures = desiredCounts?.desiredLectures ?? null;
        updateData.desiredUncategorized = desiredCounts?.desiredUncategorized ?? null;
        if (!recovering && nextStatus) {
          updateData.subscriptionStatus = nextStatus;
        }
        if (majorEvent.requiresImageLicenseAgreement && input.imageLicenseAgreementAccepted === true) {
          updateData.imageLicenseAgreementAccepted = true;
        }

        if (Object.keys(updateData).length > 0) {
          await tx.majorEventSubscription.update({
            where: {
              id: existingSubscription.id,
            },
            data: updateData,
          });
        }
      } else {
        await tx.majorEventSubscription.create({
          data: {
            majorEventId: input.majorEventId,
            personId: person.id,
            amountPaid: selfServicePayment.amountPaid ?? undefined,
            paymentTier: selfServicePayment.paymentTier ?? undefined,
            createdByMethod: 'SELF_SUBSCRIPTION',
            subscriptionFlow: isRankedSubscription
              ? MajorEventSubscriptionFlow.RANKED_VOTING
              : MajorEventSubscriptionFlow.REGULAR,
            desiredCourses: desiredCounts?.desiredCourses,
            desiredLectures: desiredCounts?.desiredLectures,
            desiredUncategorized: desiredCounts?.desiredUncategorized,
            subscriptionStatus:
              nextStatus ??
              (majorEvent.isPaymentRequired && selfServicePayment.amountPaid !== 0
                ? SubscriptionStatus.WAITING_RECEIPT_UPLOAD
                : SubscriptionStatus.CONFIRMED),
            imageLicenseAgreementAccepted:
              majorEvent.requiresImageLicenseAgreement && input.imageLicenseAgreementAccepted === true,
          },
        });
      }

      const activeMajorEventSubscription = await tx.majorEventSubscription.findFirst({
        where: {
          majorEventId: input.majorEventId,
          personId: person.id,
          deletedAt: null,
        },
        select: {
          id: true,
          subscriptionStatus: true,
        },
      });

      if (!activeMajorEventSubscription) {
        throw new NotFoundException(`Subscription for major event ${input.majorEventId} was not found after upsert.`);
      }

      const activeSelections = await tx.majorEventSubscriptionEventSelection.findMany({
        where: {
          subscriptionId: activeMajorEventSubscription.id,
          deletedAt: null,
        },
        select: {
          eventId: true,
          preferenceOrder: true,
        },
      });
      const activeSelectionIdSet = new Set(activeSelections.map((selection) => selection.eventId));
      const preferenceOrders = isRankedSubscription
        ? this.getPreferenceOrders(selectedEventIds, selectedEventsById)
        : new Map<string, number>();
      const preservedSelectionIds = new Set(recovered?.preservedIds);
      const selectionEventIdsToArchive = [...activeSelectionIdSet].filter(
        (eventId) => !selectedEventIdSet.has(eventId) && !preservedSelectionIds.has(eventId),
      );
      if (selectionEventIdsToArchive.length > 0) {
        await tx.majorEventSubscriptionEventSelection.updateMany({
          where: {
            subscriptionId: activeMajorEventSubscription.id,
            eventId: {
              in: selectionEventIdsToArchive,
            },
            deletedAt: null,
          },
          data: {
            deletedAt: transactionNow,
          },
        });
      }

      const selectionEventIdsToCreate = selectedEventIds.filter((eventId) => !activeSelectionIdSet.has(eventId));
      if (selectionEventIdsToCreate.length > 0) {
        await tx.majorEventSubscriptionEventSelection.createMany({
          data: selectionEventIdsToCreate.map((eventId) => ({
            subscriptionId: activeMajorEventSubscription.id,
            eventId,
            preferenceOrder: preferenceOrders.get(eventId) ?? null,
          })),
        });
      }
      if (isRankedSubscription) {
        const updatesByOrder = new Map<number, string[]>();
        for (const selection of activeSelections) {
          const order = preferenceOrders.get(selection.eventId);
          if (order === undefined || order === selection.preferenceOrder) continue;
          const eventIds = updatesByOrder.get(order) ?? [];
          eventIds.push(selection.eventId);
          updatesByOrder.set(order, eventIds);
        }
        await Promise.all(
          [...updatesByOrder].map(([preferenceOrder, eventIds]) =>
            tx.majorEventSubscriptionEventSelection.updateMany({
              where: {
                subscriptionId: activeMajorEventSubscription.id,
                eventId: { in: eventIds },
                deletedAt: null,
              },
              data: { preferenceOrder },
            }),
          ),
        );
      }

      const activeEventSubscriptions = await tx.eventSubscription.findMany({
        where: {
          personId: person.id,
          deletedAt: null,
          event: {
            deletedAt: null,
            ...majorEventEventWhere(input.majorEventId),
          },
        },
        select: {
          eventId: true,
        },
      });

      // Separately assigned seats are not part of the participant's reviewed selection.
      const allActive = new Set(activeEventSubscriptions.map((item) => item.eventId));
      const activeEventIdSet = recovered ? new Set(recovered.previousIds) : allActive;
      const confirmationEventIds =
        reviewedAllocation ??
        (isRankedSubscription && desiredCounts
          ? await this.resolveRankedConfirmationEventIds(
              tx,
              person.id,
              selectedEventIds,
              selectedEventsById,
              desiredCounts,
              tierEventPolicy,
            )
          : selectedEventIds);
      const confirmationEventIdSet = new Set(confirmationEventIds);
      const eventIdsToArchive = [...activeEventIdSet].filter(
        (eventId) =>
          activeMajorEventSubscription.subscriptionStatus !== SubscriptionStatus.CONFIRMED ||
          !confirmationEventIdSet.has(eventId),
      );

      if (eventIdsToArchive.length > 0) {
        await tx.eventSubscription.updateMany({
          where: {
            personId: person.id,
            eventId: {
              in: eventIdsToArchive,
            },
            deletedAt: null,
          },
          data: {
            deletedAt: now,
          },
        });
        submittedFormIds.push(
          ...(await this.eventForms.archiveResponsesForSubscriptionScope(
            tx,
            person.id,
            {
              majorEventId: null,
              selectedEventIds: new Set(eventIdsToArchive),
            },
            now,
          )),
        );
      }

      const eventIdsToCreate =
        activeMajorEventSubscription.subscriptionStatus === SubscriptionStatus.CONFIRMED
          ? confirmationEventIds.filter((eventId) => !activeEventIdSet.has(eventId) && !allActive.has(eventId))
          : [];
      const limitedEvents = eventIdsToCreate
        .map((eventId) => selectedEventsById.get(eventId))
        .filter((event): event is EventRecord & { slots: number } => event?.slots != null);
      const activeCounts = limitedEvents.length
        ? await tx.eventSubscription.groupBy({
            by: ['eventId'],
            where: { eventId: { in: limitedEvents.map((event) => event.id) }, deletedAt: null },
            _count: { _all: true },
          })
        : [];
      const activeCountByEventId = new Map(activeCounts.map((item) => [item.eventId, item._count._all]));
      for (const event of limitedEvents) {
        if ((activeCountByEventId.get(event.id) ?? 0) >= event.slots) {
          throw new BadRequestException(`Event ${event.id} has no available slots for subscription.`);
        }
      }

      if (eventIdsToCreate.length > 0) {
        await tx.eventSubscription.createMany({
          data: eventIdsToCreate.map((eventId) => ({
            eventId,
            personId: person.id,
            createdByMethod: 'SELF_SUBSCRIPTION',
          })),
        });
      }

      await this.ticketSubscriptions?.forMajorEvent(tx, input.majorEventId, person.id);
      await this.attendanceCategories.refreshForMajorEventPerson(input.majorEventId, person.id, tx);
      await this.majorEventSubscriptions.refreshEventSubscriptionCounters(tx, [
        ...activeEventIdSet,
        ...selectedEventIds,
        ...confirmationEventIds,
      ]);
      submittedFormIds.push(
        ...(await this.eventForms.submitSubscriptionFlowResponses(
          tx,
          person.id,
          input.formResponses,
          {
            majorEventId: input.majorEventId,
            selectedEventIds: selectedEventIdSet,
            selectedPriceTierId:
              transactionMajorEvent.majorEventPrices
                .flatMap((price) => price.tiers)
                .find((tier) => tier.name === selfServicePayment.paymentTier)?.id ?? null,
          },
          authenticatedUser,
        )),
      );

      const updatedSubscription = await tx.majorEventSubscription.findFirst({
        where: {
          majorEventId: input.majorEventId,
          personId: person.id,
          deletedAt: null,
        },
        select: this.publicEvents.getMajorEventSubscriptionSelect(paymentInfoTableExists),
      });

      if (!updatedSubscription) {
        throw new NotFoundException(`Subscription for major event ${input.majorEventId} was not found after upsert.`);
      }

      if (!existingSubscription) {
        await this.auditLog.record(
          {
            entityType: AuditLogEntityType.MAJOR_EVENT_SUBSCRIPTION,
            entityId: updatedSubscription.id,
            entityLabel: person.id,
            operation: AuditLogOperation.USER_CREATE,
            actor: authenticatedUser,
            after: buildMajorEventSubscriptionAuditSnapshot(updatedSubscription, selectedEventIds),
            scope: {
              permission: Permission.Subscription.Create,
              majorEventId: updatedSubscription.majorEventId,
            },
            summary: 'Inscrição em grande evento criada pelo usuário.',
          },
          tx,
        );
      } else if (previousAuditSnapshot) {
        await this.auditLog.record(
          {
            entityType: AuditLogEntityType.MAJOR_EVENT_SUBSCRIPTION,
            entityId: updatedSubscription.id,
            entityLabel: person.id,
            operation: AuditLogOperation.UPDATE,
            actor: authenticatedUser,
            before: previousAuditSnapshot,
            after: buildMajorEventSubscriptionAuditSnapshot(updatedSubscription, [
              ...new Set([...selectedEventIds, ...preservedSelectionIds]),
            ]),
            scope: {
              permission: Permission.Subscription.Update,
              majorEventId: updatedSubscription.majorEventId,
            },
            summary: recovering
              ? 'Troca de atividades confirmada pelo participante.'
              : 'Inscrição em grande evento atualizada pelo usuário.',
            ...(recovered
              ? {
                  squashWindowMs: 0,
                  force: true,
                  metadata: {
                    previousAllocation: recovered.previousIds,
                    allocation: confirmationEventIds,
                  },
                }
              : {}),
          },
          tx,
        );
      }

      return {
        subscription: updatedSubscription,
        createdSubscription: !existingSubscription,
        submittedFormIds,
      };
    });
    if (upsertResult.review) return upsertResult.review;
    await this.eventForms.emitResultsDeltas(upsertResult.submittedFormIds);
    const subscription = upsertResult.subscription;

    const persistedEvents =
      'consentOnly' in upsertResult
        ? await this.majorEventSubscriptions.getMajorEventSubscriptionEvents(person.id, input.majorEventId)
        : null;
    const orderedEvents =
      persistedEvents?.selectedEvents ??
      (recovering
        ? await this.majorEventSubscriptions.getSelectedEventsForMajorEventSubscription(person.id, input.majorEventId)
        : selectedEventIds.map((eventId) =>
            this.mapper.mapPublicEvent(selectedEventsById.get(eventId) as EventRecord),
          ));

    return {
      id: subscription.id,
      majorEventId: subscription.majorEventId,
      majorEvent: this.mapper.mapPublicMajorEvent(subscription.majorEvent),
      subscriptionStatus: subscription.subscriptionStatus,
      amountPaid: subscription.amountPaid ?? undefined,
      paymentDate: subscription.paymentDate ?? undefined,
      paymentTier: subscription.paymentTier ?? undefined,
      imageLicenseAgreementAccepted: subscription.imageLicenseAgreementAccepted,
      selectedEvents: orderedEvents,
      notSubscribedEvents: persistedEvents?.notSubscribedEvents ?? [],
    };
  }

  private getPreferenceOrders(
    selectedEventIds: string[],
    selectedEventsById: Map<string, EventRecord>,
  ): Map<string, number> {
    const orders = new Map<string, number>();
    const groupOrders = new Map<string, number>();
    for (const [index, eventId] of selectedEventIds.entries()) {
      const groupId = selectedEventsById.get(eventId)?.eventGroupId;
      const order = groupId ? (groupOrders.get(groupId) ?? index) : index;
      if (groupId) groupOrders.set(groupId, order);
      orders.set(eventId, order);
    }
    return orders;
  }

  private async resolveRankedConfirmationEventIds(
    tx: Prisma.TransactionClient,
    personId: string,
    selectedEventIds: string[],
    selectedEventsById: Map<string, EventRecord>,
    desiredCounts: ReturnType<CurrentUserMajorEventSubscriptionService['resolveRankedDesiredCounts']>,
    tierPolicy?: PriceTierEventPolicy,
    automaticEventIds?: ReadonlySet<string>,
  ): Promise<string[]> {
    const activeCounts = selectedEventIds.length
      ? await tx.eventSubscription.groupBy({
          by: ['eventId'],
          where: {
            eventId: { in: selectedEventIds },
            deletedAt: null,
            personId: {
              not: personId,
            },
          },
          _count: { _all: true },
        })
      : [];
    const activeCountByEventId = new Map(activeCounts.map((item) => [item.eventId, item._count._all]));
    const rankedEvents = selectedEventIds
      .map((eventId) => selectedEventsById.get(eventId))
      .filter((event): event is EventRecord => Boolean(event))
      .map((event) => ({
        id: event.id,
        type: event.type,
        eventGroupId: event.eventGroupId,
        startDate: event.startDate,
        endDate: event.endDate,
        slots: event.slots,
        slotsAvailable:
          event.slots == null ? null : Math.max(event.slots - (activeCountByEventId.get(event.id) ?? 0), 0),
        autoSubscribe: automaticEventIds?.has(event.id) ?? event.autoSubscribe,
      }));

    const allocatedEventIds = this.majorEventSubscriptions.allocateRankedEventIds(
      rankedEvents,
      desiredCounts,
      tierPolicy,
    );
    const allocatedEventIdSet = new Set(allocatedEventIds);
    return selectedEventIds.filter((eventId) => allocatedEventIdSet.has(eventId));
  }

  private async runSerializableSubscriptionTransaction<T>(
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await runSerializablePrismaTransaction(this.prisma, operation);
      } catch (error: unknown) {
        if (!isPrismaUniqueConstraintError(error) || attempt >= 1) {
          throw error;
        }
      }
    }
  }
}

function isPrismaUniqueConstraintError(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
