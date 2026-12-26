import { recordScheduleNotification } from './event-subscriber-information';
import { assertEventLocation, normalizeEventLocation } from './event-location';
import { PUBLICATION_EVENT_SELECT } from '../publishing/publishing.selects';
import { normalizeTwitchChannel, normalizeYoutubeCode } from '@cacic-fct/shared-livestream';
import {
  DeletionResult,
  Event,
  EventCloneInput,
  EventCreateInput,
  EventUpdateInput,
} from '@cacic-fct/shared-data-types';
import { Permission } from '@cacic-fct/shared-permissions';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Args, Context, Int, Mutation, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import { addHours, subHours } from 'date-fns';
import {
  AuditLogEntityType,
  AuditLogOperation,
  AttendanceCreationMethod,
  CertificateScope,
  Prisma,
  PublicationState as PrismaPublicationState,
} from '@prisma/client';
import { AllowScopedCollectionPermissions } from '../auth/decorators/allow-scoped-collection-permissions.decorator';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import { type AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { AuditLogService } from '../audit-log/audit-log.service';
import { eventContentAuditSnapshot } from './event-content-audit';
import { normalizeEventCertificateSettings } from './event-certificate-settings';
import {
  type AccessibleEventGrantTargets,
  AuthorizationPolicyService,
} from '../authorization/authorization-policy.service';
import { resolvePagination } from '../common/pagination';
import { FrozenResourceService } from '../common/frozen-resource.service';
import { PrismaService } from '../prisma/prisma.service';
import { TypesenseSearchService } from '../search/typesense-search.service';
import { CurrentUserOnlineAttendanceRealtimeService } from '../current-user/events/attendance-realtime.service';
import { OnlineAttendanceNotificationJobsService } from '../attendance/online-attendance-notification-jobs.service';
import { AttendanceCategoryService } from './attendance-category.service';
import { resolvePublicationActorId } from '../publishing/publishing-auth';
import {
  omitPublicationAuditFields,
  pickPublicationAuditFields,
  PUBLICATION_LIFECYCLE_AUDIT_METADATA,
} from '../publishing/publishing-audit';
import { EventSitemapService } from '../public-events/event-sitemap.service';
import { SportsBackingResourceLifecycleService } from '../sports/sports-backing-resource-lifecycle.service';
import { SportsMutationEventsService } from '../sports/realtime/sports-mutation-events.service';
import { EventPostCommitEffectsService } from './event-post-commit-effects.service';
import { attendancePriceTierPolicyChanged, validateAttendancePriceTiers } from './attendance-price-tier-policy';
import { syncEventGroupMajorEvent } from './event-group-major-event';
import { AudienceInvitationService } from '../audiences/audience-invitation.service';
import {
  applyAudienceSettings,
  assertAudienceCloneAllowed,
  invitationAuditMetadata,
  withAudienceAudit,
  withoutAudienceInput,
  type AudienceChange,
} from '../audiences/audience-input';
import { audienceContext } from '../audiences/audience-context';
import { assertAudiencePublicationReady } from '../audiences/audience-publication';
import { TicketIssuanceService } from '../tickets/ticket-issuance.service';

type GraphqlContext = {
  req?: { user?: AuthenticatedUser };
  request?: { user?: AuthenticatedUser };
};

function normalizeEventLivestreamFields<T extends EventCreateInput | EventUpdateInput>(input: T): T {
  const youtubeCode = normalizeYoutubeCode(input.youtubeCode);
  const twitchChannel = normalizeTwitchChannel(input.twitchChannel);
  if (input.youtubeCode?.trim() && !youtubeCode) {
    throw new BadRequestException('Informe um código ou link válido do YouTube.');
  }
  if (input.twitchChannel?.trim() && !twitchChannel) {
    throw new BadRequestException('Informe um canal ou link válido da Twitch.');
  }
  return {
    ...input,
    ...(input.youtubeCode !== undefined ? { youtubeCode } : {}),
    ...(input.twitchChannel !== undefined ? { twitchChannel } : {}),
  };
}

const MAJOR_EVENT_SELECT = {
  id: true,
  name: true,
  emoji: true,
  startDate: true,
  endDate: true,
  description: true,
  subscriptionStartDate: true,
  subscriptionEndDate: true,
  requiresImageLicenseAgreement: true,
  maxCoursesPerAttendee: true,
  maxLecturesPerAttendee: true,
  buttonText: true,
  buttonLink: true,
  contactInfo: true,
  contactType: true,
  isPaymentRequired: true,
  shouldIssueCertificateForNonPayingAttendees: true,
  shouldIssueCertificateForNonSubscribedAttendees: true,
  attendanceEligibility: true,
  additionalPaymentInfo: true,
  deletedAt: true,
  createdAt: true,
  createdById: true,
  updatedAt: true,
  updatedById: true,
} satisfies Prisma.MajorEventSelect;

const EVENT_GROUP_SELECT = {
  id: true,
  majorEventId: true,
  interestEnabled: true,
  name: true,
  emoji: true,
  requiresImageLicenseAgreement: true,
  shouldIssueCertificate: true,
  shouldIssueCertificateForNonPayingAttendees: true,
  shouldIssueCertificateForNonSubscribedAttendees: true,
  attendanceEligibility: true,
  shouldIssueCertificateForEachEvent: true,
  shouldIssuePartialCertificate: true,
  deletedAt: true,
  createdAt: true,
  createdById: true,
  updatedAt: true,
  updatedById: true,
} satisfies Prisma.EventGroupSelect;

// Cancellation archives the public listing but retains the administrative editor.
const EDITABLE_EVENT = { OR: [{ deletedAt: null }, { canceledAt: { not: null } }] } satisfies Prisma.EventWhereInput;

const EVENT_BASE_SELECT = {
  canceledAt: true,
  audience: true,
  audienceCourseCodes: true,
  id: true,
  name: true,
  creditMinutes: true,
  startDate: true,
  endDate: true,
  type: true,
  emoji: true,
  description: true,
  shortDescription: true,
  latitude: true,
  longitude: true,
  locationDescription: true,
  locationName: true,
  locationInternalNotes: true,
  isVirtual: true,
  majorEventId: true,
  majorEvent: {
    select: MAJOR_EVENT_SELECT,
  },
  eventGroupId: true,
  eventGroup: {
    select: EVENT_GROUP_SELECT,
  },
  sportsMatch: { select: { id: true } },
  allowSubscription: true,
  interestEnabled: true,
  requiresImageLicenseAgreement: true,
  subscriptionStartDate: true,
  subscriptionEndDate: true,
  slots: true,
  autoSubscribe: true,
  shouldIssueCertificate: true,
  shouldIssueCertificateForNonPayingAttendees: true,
  shouldIssueCertificateForNonSubscribedAttendees: true,
  regularAttendancePriceTierIds: true,
  attendanceEligibility: true,
  shouldCollectAttendance: true,
  shouldAllowOralAttendance: true,
  isOnlineAttendanceAllowed: true,
  shouldProvideSubscriberListToLecturer: true,
  onlineAttendanceCode: true,
  onlineAttendanceStartDate: true,
  onlineAttendanceEndDate: true,
  isPubliclyListed: true,
  displayLecturerProfile: true,
  publicationState: true,
  scheduledPublishAt: true,
  publishedAt: true,
  unpublishedAt: true,
  youtubeCode: true,
  twitchChannel: true,
  buttonText: true,
  buttonLink: true,
  deletedAt: true,
  createdAt: true,
  createdById: true,
  updatedAt: true,
  updatedById: true,
} satisfies Prisma.EventSelect;

const EVENT_AUDIT_SELECT = {
  canceledAt: true,
  audience: true,
  audienceCourseCodes: true,
  audienceInvitations: { select: { personId: true } },
  id: true,
  name: true,
  creditMinutes: true,
  startDate: true,
  endDate: true,
  type: true,
  emoji: true,
  description: true,
  shortDescription: true,
  latitude: true,
  longitude: true,
  locationDescription: true,
  locationName: true,
  locationInternalNotes: true,
  isVirtual: true,
  majorEventId: true,
  eventGroupId: true,
  allowSubscription: true,
  interestEnabled: true,
  requiresImageLicenseAgreement: true,
  subscriptionStartDate: true,
  subscriptionEndDate: true,
  slots: true,
  autoSubscribe: true,
  shouldIssueCertificate: true,
  shouldIssueCertificateForNonPayingAttendees: true,
  shouldIssueCertificateForNonSubscribedAttendees: true,
  regularAttendancePriceTierIds: true,
  attendanceEligibility: true,
  shouldCollectAttendance: true,
  shouldAllowOralAttendance: true,
  isOnlineAttendanceAllowed: true,
  shouldProvideSubscriberListToLecturer: true,
  onlineAttendanceCode: true,
  onlineAttendanceStartDate: true,
  onlineAttendanceEndDate: true,
  isPubliclyListed: true,
  displayLecturerProfile: true,
  publicationState: true,
  scheduledPublishAt: true,
  publishedAt: true,
  unpublishedAt: true,
  youtubeCode: true,
  twitchChannel: true,
  buttonText: true,
  buttonLink: true,
  deletedAt: true,
  createdAt: true,
  createdById: true,
  updatedAt: true,
  updatedById: true,
} satisfies Prisma.EventSelect;

const EVENT_DETAIL_SELECT = {
  ...EVENT_BASE_SELECT,
  attendances: true,
  lecturers: true,
} satisfies Prisma.EventSelect;

const EVENT_CLONE_SOURCE_SELECT = {
  ...EVENT_AUDIT_SELECT,
  lecturers: {
    select: {
      personId: true,
    },
  },
  certificateConfigs: {
    where: {
      deletedAt: null,
    },
    select: {
      name: true,
      certificateTemplateId: true,
      certificateText: true,
      shouldAutofillSecondPage: true,
      secondPageText: true,
      isActive: true,
      issuedTo: true,
      certificateTypeLabel: true,
      certificateFields: true,
      attendeeEligibility: true,
    },
  },
} satisfies Prisma.EventSelect;

const EVENT_CLONE_ATTENDANCE_SELECT = {
  personId: true,
  attendedAt: true,
} satisfies Prisma.EventAttendanceSelect;

const DEFAULT_DRAFT_EVENT_NAME = 'Evento sem título';
const DEFAULT_EVENT_DURATION_HOURS = 1;

@Resolver(() => Event)
export class EventsResolver {
  constructor(
    private readonly prisma: PrismaService,
    private readonly typesenseSearch: TypesenseSearchService,
    private readonly attendanceRealtime: CurrentUserOnlineAttendanceRealtimeService,
    private readonly frozenResources: FrozenResourceService,
    private readonly authorizationPolicy: AuthorizationPolicyService,
    private readonly auditLog: AuditLogService = {
      record: async () => undefined,
    } as unknown as AuditLogService,
    private readonly attendanceCategories: AttendanceCategoryService = {
      refreshForEventPersons: async () => undefined,
      refreshForEvent: async () => undefined,
    } as unknown as AttendanceCategoryService,
    private readonly onlineAttendanceNotifications: OnlineAttendanceNotificationJobsService = {
      scheduleEvent: async () => undefined,
    } as unknown as OnlineAttendanceNotificationJobsService,
    private readonly sitemap: EventSitemapService = {
      refresh: async () => [],
    } as unknown as EventSitemapService,
    private readonly postCommitEffects: EventPostCommitEffectsService = new EventPostCommitEffectsService(
      prisma,
      typesenseSearch,
      sitemap,
      onlineAttendanceNotifications,
    ),
    private readonly sportsBackingLifecycle: SportsBackingResourceLifecycleService = {
      assertEventCreateAllowed: async () => undefined,
      assertEventUpdateAllowed: async () => undefined,
      assertEventDeleteAllowed: async () => undefined,
    } as unknown as SportsBackingResourceLifecycleService,
    private readonly sportsMutationEvents: SportsMutationEventsService = {
      publishForBackingEvent: async () => undefined,
    } as unknown as SportsMutationEventsService,
    private readonly audienceInvitations: AudienceInvitationService = new AudienceInvitationService(prisma),
    private readonly ticketIssuance: TicketIssuanceService = {
      alignActiveTicketExpirations: async () => 0,
      lockEventExpirationAlignment: async () => undefined,
    } as unknown as TicketIssuanceService,
  ) {}

  @ResolveField(() => Boolean)
  isSportsMatch(@Parent() event: { sportsMatch?: { id: string } | null }): boolean {
    return Boolean(event.sportsMatch);
  }

  @Query(() => [Event], { name: 'events' })
  @AllowScopedCollectionPermissions()
  @RequirePermissions(Permission.Event.Read)
  async events(
    @Context() context: GraphqlContext,
    @Args('query', { type: () => String, nullable: true }) query?: string,
    @Args('startDateFrom', { type: () => Date, nullable: true })
    startDateFrom?: Date,
    @Args('startDateUntil', { type: () => Date, nullable: true })
    startDateUntil?: Date,
    @Args('majorEventId', { type: () => String, nullable: true })
    majorEventId?: string,
    @Args('eventGroupId', { type: () => String, nullable: true })
    eventGroupId?: string,
    @Args('isInGroup', { type: () => Boolean, nullable: true })
    isInGroup?: boolean,
    @Args('isInMajorEvent', { type: () => Boolean, nullable: true })
    isInMajorEvent?: boolean,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
    @Args('includeCanceled', { type: () => Boolean, nullable: true }) includeCanceled?: boolean,
  ) {
    const pagination = resolvePagination(skip, take);
    const where: Prisma.EventWhereInput = includeCanceled
      ? { OR: [{ deletedAt: null }, { canceledAt: { not: null } }] }
      : { deletedAt: null };
    const accessibleTargets = await this.authorizationPolicy.accessibleEventTargets(
      this.getUser(context),
      Permission.Event.Read,
    );
    if (accessibleTargets && this.isEmptyAccessibleEventTargets(accessibleTargets)) {
      return [];
    }
    if (accessibleTargets) {
      where.AND = [this.buildAccessibleEventWhere(accessibleTargets)];
    }
    const normalizedQuery = query?.trim();

    if (startDateFrom || startDateUntil) {
      where.startDate = {};
      if (startDateFrom) {
        where.startDate.gte = startDateFrom;
      }
      if (startDateUntil) {
        where.startDate.lte = startDateUntil;
      }
    }

    if ((eventGroupId && isInGroup === false) || (majorEventId && isInMajorEvent === false)) {
      return [];
    }

    if (eventGroupId) {
      where.eventGroupId = eventGroupId;
    } else if (typeof isInGroup === 'boolean') {
      where.eventGroupId = isInGroup ? { not: null } : null;
    }

    if (majorEventId) {
      where.majorEventId = majorEventId;
    } else if (typeof isInMajorEvent === 'boolean') {
      where.majorEventId = isInMajorEvent ? { not: null } : null;
    }

    let prioritizedIds: string[] = [];
    if (normalizedQuery) {
      if (
        !includeCanceled &&
        this.typesenseSearch.isEnabled() &&
        !accessibleTargets &&
        this.canUseAudienceUnscopedSearch()
      ) {
        const searchResult = await this.typesenseSearch.searchEvents(
          normalizedQuery,
          pagination.skip + pagination.take,
        );
        if (searchResult.available) {
          prioritizedIds = searchResult.ids;
          if (prioritizedIds.length === 0) {
            return [];
          }
          where.id = { in: prioritizedIds };
        } else {
          where.name = { contains: normalizedQuery, mode: 'insensitive' };
        }
      } else {
        where.name = { contains: normalizedQuery, mode: 'insensitive' };
      }
    }

    const events = await this.prisma.event.findMany({
      where,
      select: EVENT_BASE_SELECT,
      orderBy: {
        startDate: 'desc',
      },
      skip: prioritizedIds.length > 0 ? 0 : pagination.skip,
      take: prioritizedIds.length > 0 ? prioritizedIds.length : pagination.take,
    });

    if (prioritizedIds.length === 0) {
      return events;
    }

    const rank = new Map(prioritizedIds.map((id, index) => [id, index]));
    return [...events]
      .sort(
        (left, right) =>
          (rank.get(left.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(right.id) ?? Number.MAX_SAFE_INTEGER),
      )
      .slice(pagination.skip, pagination.skip + pagination.take);
  }

  @Query(() => Event, { name: 'event' })
  @RequirePermissions(Permission.Event.Read)
  async event(@Args('id', { type: () => String }) id: string) {
    const event = await this.prisma.event.findFirst({
      where: {
        id,
        ...EDITABLE_EVENT,
      },
      select: EVENT_DETAIL_SELECT,
    });

    if (!event) {
      throw new NotFoundException(`Event ${id} was not found.`);
    }

    return event;
  }

  @Mutation(() => Event, { name: 'createEvent' })
  @RequirePermissions(Permission.Event.Create)
  async createEvent(
    @Args('input', { type: () => EventCreateInput }) input: EventCreateInput,
    @Context() context: GraphqlContext,
  ) {
    const user = this.getUser(context);
    await this.assertEventCreateRelationPermissions(input, user);
    await this.frozenResources.assertEventCreateTargetsMutable(input, user);
    const certificateInput = await this.normalizeEventCertificateInput(input);
    const normalizedInput = this.applyEventCreateDefaults(
      normalizeEventLocation(normalizeEventLivestreamFields(certificateInput)),
    );
    assertEventLocation(normalizedInput);
    const eventInput = withoutAudienceInput(normalizedInput);
    let audienceChange: AudienceChange | undefined;
    const lecturerPersonIds = eventInput.lecturerPersonIds;
    const attendanceCollectorPersonIds = eventInput.attendanceCollectorPersonIds;
    delete eventInput.lecturerPersonIds;
    delete eventInput.attendanceCollectorPersonIds;
    const actorId = context.req?.user?.sub ?? context.request?.user?.sub;
    const uniqueLecturerPersonIds = [...new Set(lecturerPersonIds ?? [])];
    const uniqueAttendanceCollectorPersonIds = [...new Set(attendanceCollectorPersonIds ?? [])];
    const event = await this.prisma.$transaction(async (tx) => {
      await this.sportsBackingLifecycle.assertEventCreateAllowed(tx, eventInput.eventGroupId);
      await validateAttendancePriceTiers(tx, eventInput);
      let createdEvent = await tx.event.create({
        data: {
          ...eventInput,
          lecturers:
            uniqueLecturerPersonIds.length > 0
              ? {
                  create: uniqueLecturerPersonIds.map((personId) => ({
                    person: {
                      connect: {
                        id: personId,
                      },
                    },
                    createdById: actorId,
                  })),
                }
              : undefined,
          attendanceCollectors:
            uniqueAttendanceCollectorPersonIds.length > 0
              ? {
                  create: uniqueAttendanceCollectorPersonIds.map((personId) => ({
                    person: {
                      connect: {
                        id: personId,
                      },
                    },
                    createdById: actorId,
                  })),
                }
              : undefined,
        },
        select: EVENT_DETAIL_SELECT,
      });
      audienceChange = await applyAudienceSettings(
        tx,
        this.audienceInvitations,
        { targetType: 'EVENT', targetId: createdEvent.id },
        input,
        undefined,
        actorId,
      );
      if (audienceChange) {
        createdEvent = await tx.event.findUniqueOrThrow({
          where: { id: createdEvent.id },
          select: EVENT_DETAIL_SELECT,
        });
      }
      await syncEventGroupMajorEvent(tx, [createdEvent.eventGroupId]);
      await this.auditLog.record(
        {
          entityType: AuditLogEntityType.EVENT,
          entityId: createdEvent.id,
          entityLabel: createdEvent.name,
          operation: AuditLogOperation.CREATE,
          actor: this.getUser(context),
          metadata: invitationAuditMetadata(audienceChange),
          after: eventContentAuditSnapshot(withAudienceAudit(createdEvent, audienceChange)),
          scope: {
            permission: Permission.Event.Create,
            eventId: createdEvent.id,
            majorEventId: createdEvent.majorEventId,
            eventGroupId: createdEvent.eventGroupId,
          },
          summary: 'Evento criado.',
        },
        tx,
      );
      return createdEvent;
    });
    await this.postCommitEffects.upsertEvent(event);
    if (audienceChange) {
      await this.audienceInvitations.notifyInvited(
        { type: 'EVENT', id: event.id, name: event.name },
        audienceChange.personIds,
      );
    }
    return event;
  }

  @Mutation(() => Event, { name: 'updateEvent' })
  @RequirePermissions(Permission.Event.Update)
  async updateEvent(
    @Args('id', { type: () => String }) id: string,
    @Args('input', { type: () => EventUpdateInput }) input: EventUpdateInput,
    @Context() context: GraphqlContext,
  ) {
    const user = this.getUser(context);
    await this.assertEventUpdateRelationPermissions(id, input, user);
    await this.frozenResources.assertEventUpdateMutable(id, input, user, true);
    const { publishAfterUpdate = false, ...eventInput } = withoutAudienceInput(input);
    let audienceChange: AudienceChange | undefined;
    let rescheduled = false;
    const certificateInput = await this.normalizeEventCertificateInput(eventInput, id);
    const normalizedInput = normalizeEventLocation(normalizeEventLivestreamFields(certificateInput));
    const event = await this.prisma.$transaction(async (tx) => {
      if (normalizedInput.endDate instanceof Date) {
        await this.ticketIssuance.lockEventExpirationAlignment(tx, id, 'UPDATE');
      } else {
        await tx.$executeRaw`
          SELECT "id" FROM "events"
          WHERE "id" = ${id} AND ("deletedAt" IS NULL OR "canceledAt" IS NOT NULL)
          FOR UPDATE
        `;
      }
      const previousEvent = await tx.event.findFirst({
        where: { id, ...EDITABLE_EVENT },
        select: EVENT_AUDIT_SELECT,
      });
      if (!previousEvent) {
        throw new NotFoundException(`Event ${id} was not found.`);
      }
      if (previousEvent.canceledAt && publishAfterUpdate) {
        throw new BadRequestException('Não é possível publicar um evento cancelado.');
      }
      assertEventLocation(normalizedInput, previousEvent);
      await this.sportsBackingLifecycle.assertEventUpdateAllowed(tx, id, {
        ...normalizedInput,
        publishAfterUpdate,
      });
      await validateAttendancePriceTiers(tx, normalizedInput, previousEvent);
      audienceChange = await applyAudienceSettings(
        tx,
        this.audienceInvitations,
        { targetType: 'EVENT', targetId: id },
        input,
        previousEvent,
        user?.sub,
      );
      const updatedCount = await tx.event.updateMany({
        where: { id, ...EDITABLE_EVENT },
        data: {
          ...normalizedInput,
          ...(previousEvent.canceledAt ? {} : this.buildPublicationUpdate(previousEvent, user, publishAfterUpdate)),
        },
      });
      if (updatedCount.count !== 1) {
        throw new NotFoundException(`Event ${id} was not found.`);
      }
      if (
        normalizedInput.endDate instanceof Date &&
        previousEvent.endDate instanceof Date &&
        normalizedInput.endDate.getTime() !== previousEvent.endDate.getTime()
      ) {
        await this.ticketIssuance.alignActiveTicketExpirations(tx, id, {
          scope: 'EVENT_END_ONLY',
          actorUserId: user?.sub ?? null,
          permission: Permission.Event.Update,
        });
      }
      const attendanceEligibilityChanged =
        normalizedInput.attendanceEligibility !== undefined &&
        normalizedInput.attendanceEligibility !== previousEvent.attendanceEligibility;
      const attendanceTargetChanged =
        (normalizedInput.eventGroupId !== undefined && normalizedInput.eventGroupId !== previousEvent.eventGroupId) ||
        (normalizedInput.majorEventId !== undefined && normalizedInput.majorEventId !== previousEvent.majorEventId);
      if (
        attendancePriceTierPolicyChanged(normalizedInput, previousEvent) ||
        attendanceEligibilityChanged ||
        attendanceTargetChanged ||
        audienceChange?.invitationsChanged
      ) {
        await this.attendanceCategories.refreshForEvent(id, tx);
      }
      const updated = await tx.event.findUniqueOrThrow({
        where: { id, ...EDITABLE_EVENT },
        select: EVENT_DETAIL_SELECT,
      });
      const updatedAudit = await tx.event.findUniqueOrThrow({
        where: { id, ...EDITABLE_EVENT },
        select: EVENT_AUDIT_SELECT,
      });
      rescheduled =
        !previousEvent.canceledAt &&
        previousEvent.publicationState === 'PUBLISHED' &&
        updated.publicationState === 'PUBLISHED' &&
        (+previousEvent.startDate !== +updated.startDate || +previousEvent.endDate !== +updated.endDate);
      if (publishAfterUpdate) {
        const publicationTarget = await tx.event.findUniqueOrThrow({ where: { id }, select: PUBLICATION_EVENT_SELECT });
        assertAudiencePublicationReady(publicationTarget);
      }
      await syncEventGroupMajorEvent(tx, [previousEvent.eventGroupId, updated.eventGroupId]);
      await this.auditLog.record(
        {
          entityType: AuditLogEntityType.EVENT,
          entityId: updated.id,
          entityLabel: updated.name,
          operation: AuditLogOperation.UPDATE,
          actor: this.getUser(context),
          before: eventContentAuditSnapshot(
            withAudienceAudit(omitPublicationAuditFields(previousEvent), audienceChange, true),
          ),
          metadata: invitationAuditMetadata(audienceChange),
          after: eventContentAuditSnapshot(withAudienceAudit(omitPublicationAuditFields(updatedAudit), audienceChange)),
          scope: {
            permission: Permission.Event.Update,
            eventId: updatedAudit.id,
            majorEventId: updatedAudit.majorEventId,
            eventGroupId: updatedAudit.eventGroupId,
          },
          // A participant may enroll between two schedule edits within the normal audit squash window.
          ...(+previousEvent.startDate !== +updatedAudit.startDate ||
          +previousEvent.endDate !== +updatedAudit.endDate ||
          previousEvent.locationName !== updatedAudit.locationName ||
          previousEvent.locationDescription !== updatedAudit.locationDescription ||
          previousEvent.isVirtual !== updatedAudit.isVirtual
            ? { squashWindowMs: 0 }
            : {}),
          summary: 'Evento atualizado.',
        },
        tx,
      );
      if (publishAfterUpdate || previousEvent.publicationState !== updatedAudit.publicationState) {
        await this.auditLog.record(
          {
            entityType: AuditLogEntityType.EVENT,
            entityId: updated.id,
            entityLabel: updated.name,
            operation: AuditLogOperation.UPDATE,
            actor: this.getUser(context),
            before: pickPublicationAuditFields(previousEvent),
            after: pickPublicationAuditFields(updatedAudit),
            scope: {
              permission: Permission.Event.Update,
              eventId: updatedAudit.id,
              majorEventId: updatedAudit.majorEventId,
              eventGroupId: updatedAudit.eventGroupId,
            },
            summary: publishAfterUpdate ? 'Conteúdo publicado.' : 'Evento retornado para rascunho.',
            metadata: PUBLICATION_LIFECYCLE_AUDIT_METADATA,
            squashWindowMs: 0,
            force: true,
          },
          tx,
        );
      }
      if (rescheduled) await recordScheduleNotification(tx, updated.id, updated.updatedAt, false);
      return updated;
    });
    if (event) {
      if (event.canceledAt) {
        await this.postCommitEffects.syncEvent(id);
        return event;
      }
      if (rescheduled) this.postCommitEffects.requestScheduleNoticeFlush();
      if (audienceChange) {
        await this.audienceInvitations.notifyInvited(
          { type: 'EVENT', id: event.id, name: event.name },
          audienceChange.personIds,
        );
      }
      if (!rescheduled) await this.postCommitEffects.upsertEvent(event);
      await this.sportsMutationEvents.publishForBackingEvent(event.id);
      if (this.didChangeOnlineAttendanceWindow(input) || audienceChange?.invitationsChanged) {
        await this.attendanceRealtime.notifyAllConnectedPeople();
      }
    }
    return event;
  }

  @Mutation(() => Event, { name: 'cloneEvent' })
  @RequirePermissions(Permission.Event.Read)
  async cloneEvent(
    @Args('id', { type: () => String }) id: string,
    @Args('input', { type: () => EventCloneInput, nullable: true }) input: EventCloneInput | null,
    @Context() context: GraphqlContext,
  ) {
    const parts = input?.parts;
    const shouldCopyAttendances = Boolean(parts?.attendances);
    const source = await this.prisma.event.findFirst({
      where: {
        id,
        deletedAt: null,
      },
      select: {
        ...EVENT_CLONE_SOURCE_SELECT,
        ...(shouldCopyAttendances
          ? {
              attendances: {
                where: { status: 'PRESENT' },
                select: EVENT_CLONE_ATTENDANCE_SELECT,
              },
            }
          : {}),
      },
    });

    if (!source) {
      throw new NotFoundException(`Event ${id} was not found.`);
    }
    assertAudienceCloneAllowed(source.audience);

    const shouldCopyLecturers = Boolean(parts?.lecturers);
    const shouldCopyCertificateConfig = Boolean(parts?.certificateConfig);
    if (shouldCopyLecturers) {
      await this.authorizationPolicy.assertPermissions(this.getUser(context), [Permission.EventLecturer.Read], {
        eventId: source.id,
      });
    }
    if (shouldCopyCertificateConfig) {
      await this.authorizationPolicy.assertPermissions(this.getUser(context), [Permission.CertificateConfig.Read], {
        eventId: source.id,
      });
    }
    if (shouldCopyAttendances) {
      await this.authorizationPolicy.assertPermissions(this.getUser(context), [Permission.EventAttendance.Read], {
        eventId: source.id,
      });
    }

    const cloneInput: EventCreateInput = {
      audience: source.audience,
      audienceCourseCodes: source.audienceCourseCodes,
      name: this.buildCloneName(input?.name, source.name),
      creditMinutes: source.creditMinutes ?? undefined,
      startDate: source.startDate,
      endDate: source.endDate,
      type: source.type,
      emoji: source.emoji,
      description: source.description ?? undefined,
      shortDescription: source.shortDescription ?? undefined,
      majorEventId: source.majorEventId ?? undefined,
      eventGroupId: source.eventGroupId ?? undefined,
      youtubeCode: source.youtubeCode ?? undefined,
      twitchChannel: source.twitchChannel ?? undefined,
      buttonText: source.buttonText ?? undefined,
      buttonLink: source.buttonLink ?? undefined,
      ...(parts?.place
        ? {
            latitude: source.latitude ?? undefined,
            longitude: source.longitude ?? undefined,
            locationDescription: source.locationDescription ?? undefined,
            locationName: source.locationName ?? undefined,
            locationInternalNotes: source.locationInternalNotes ?? undefined,
            isVirtual: source.isVirtual,
          }
        : {}),
      ...(parts?.subscriptionSettings
        ? {
            allowSubscription: source.allowSubscription,
            subscriptionStartDate: source.subscriptionStartDate ?? undefined,
            subscriptionEndDate: source.subscriptionEndDate ?? undefined,
            slots: source.slots ?? undefined,
            autoSubscribe: source.autoSubscribe,
            requiresImageLicenseAgreement: source.requiresImageLicenseAgreement,
          }
        : {}),
      ...(shouldCopyCertificateConfig
        ? {
            shouldIssueCertificate: source.shouldIssueCertificate,
            shouldIssueCertificateForNonPayingAttendees: source.shouldIssueCertificateForNonPayingAttendees,
            shouldIssueCertificateForNonSubscribedAttendees: source.shouldIssueCertificateForNonSubscribedAttendees,
          }
        : {}),
      ...(parts?.attendanceSettings
        ? {
            regularAttendancePriceTierIds: source.regularAttendancePriceTierIds,
            attendanceEligibility: source.attendanceEligibility,
            shouldCollectAttendance: source.shouldCollectAttendance,
            shouldAllowOralAttendance: source.shouldAllowOralAttendance,
            isOnlineAttendanceAllowed: source.isOnlineAttendanceAllowed,
            shouldProvideSubscriberListToLecturer: source.shouldProvideSubscriberListToLecturer,
            onlineAttendanceStartDate: source.onlineAttendanceStartDate ?? undefined,
            onlineAttendanceEndDate: source.onlineAttendanceEndDate ?? undefined,
          }
        : {}),
      ...(parts?.visibility
        ? {
            isPubliclyListed: source.isPubliclyListed,
            displayLecturerProfile: source.displayLecturerProfile,
          }
        : {}),
      lecturerPersonIds: shouldCopyLecturers ? source.lecturers.map((lecturer) => lecturer.personId) : undefined,
    };

    const cloneTargetContext = {
      majorEventId: cloneInput.majorEventId,
      eventGroupId: cloneInput.eventGroupId,
    };
    await this.assertEventCreateRelationPermissions(cloneInput, this.getUser(context));
    if (shouldCopyLecturers) {
      await this.authorizationPolicy.assertPermissions(
        this.getUser(context),
        [Permission.EventLecturer.Create],
        cloneTargetContext,
      );
    }
    if (shouldCopyCertificateConfig) {
      await this.authorizationPolicy.assertPermissions(
        this.getUser(context),
        [Permission.CertificateConfig.Create],
        cloneTargetContext,
      );
    }
    if (shouldCopyAttendances) {
      await this.authorizationPolicy.assertPermissions(
        this.getUser(context),
        [Permission.EventAttendance.Collect],
        cloneTargetContext,
      );
    }
    await this.frozenResources.assertEventCreateTargetsMutable(cloneInput, this.getUser(context));
    const normalizedInput = this.applyEventCreateDefaults(await this.normalizeEventCertificateInput(cloneInput));
    const eventInput = { ...normalizedInput };
    const lecturerPersonIds = eventInput.lecturerPersonIds;
    delete eventInput.lecturerPersonIds;
    delete eventInput.attendanceCollectorPersonIds;
    const actorId = context.req?.user?.sub ?? context.request?.user?.sub;
    const uniqueLecturerPersonIds = [...new Set(lecturerPersonIds ?? [])];
    const event = await this.prisma.$transaction(async (tx) => {
      await this.sportsBackingLifecycle.assertEventCreateAllowed(tx, source.eventGroupId);
      await validateAttendancePriceTiers(tx, eventInput);
      const createdEvent = await tx.event.create({
        data: {
          ...eventInput,
          onlineAttendanceCode: null,
          lecturers:
            uniqueLecturerPersonIds.length > 0
              ? {
                  create: uniqueLecturerPersonIds.map((personId) => ({
                    person: {
                      connect: {
                        id: personId,
                      },
                    },
                    createdById: actorId,
                  })),
                }
              : undefined,
        },
        select: EVENT_DETAIL_SELECT,
      });

      if (shouldCopyCertificateConfig) {
        await this.cloneCertificateConfigsForEvent(tx, source.certificateConfigs, createdEvent.id);
      }

      const copiedAttendanceCount = await this.cloneAttendancesForEvent(
        tx,
        source.attendances ?? [],
        createdEvent.id,
        actorId,
      );

      await syncEventGroupMajorEvent(tx, [createdEvent.eventGroupId]);
      await this.auditLog.record(
        {
          entityType: AuditLogEntityType.EVENT,
          entityId: createdEvent.id,
          entityLabel: createdEvent.name,
          operation: AuditLogOperation.CREATE,
          actor: this.getUser(context),
          after: eventContentAuditSnapshot(createdEvent),
          scope: {
            permission: Permission.Event.Create,
            eventId: createdEvent.id,
            majorEventId: createdEvent.majorEventId,
            eventGroupId: createdEvent.eventGroupId,
          },
          summary: this.buildCloneAuditSummary(source.name, shouldCopyAttendances ? copiedAttendanceCount : undefined),
          metadata: shouldCopyAttendances
            ? {
                copiedAttendances: {
                  sourceEventId: source.id,
                  count: copiedAttendanceCount,
                  creationMethod: AttendanceCreationMethod.EVENT_DUPLICATION,
                },
              }
            : undefined,
        },
        tx,
      );
      return createdEvent;
    });
    await this.postCommitEffects.upsertEvent(event);
    return event;
  }

  @Mutation(() => DeletionResult, { name: 'deleteEvent' })
  @RequirePermissions(Permission.Event.Delete)
  async deleteEvent(@Args('id', { type: () => String }) id: string, @Context() context: GraphqlContext) {
    await this.frozenResources.assertEventMutable(id, this.getUser(context), 'delete');
    const deletedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      const event = await tx.event.findFirst({ where: { id, deletedAt: null }, select: EVENT_DETAIL_SELECT });
      if (!event) {
        throw new NotFoundException(`Event ${id} was not found.`);
      }
      await this.sportsBackingLifecycle.assertEventDeleteAllowed(tx, id);
      const deleted = await tx.event.updateMany({ where: { id, deletedAt: null }, data: { deletedAt } });
      if (deleted.count !== 1) {
        throw new NotFoundException(`Event ${id} was not found.`);
      }
      await syncEventGroupMajorEvent(tx, [event.eventGroupId]);
      await this.auditLog.record(
        {
          entityType: AuditLogEntityType.EVENT,
          entityId: id,
          entityLabel: event.name,
          operation: AuditLogOperation.DELETE,
          actor: this.getUser(context),
          before: eventContentAuditSnapshot(event),
          after: eventContentAuditSnapshot({ ...event, deletedAt }),
          scope: {
            permission: Permission.Event.Delete,
            eventId: id,
            majorEventId: event.majorEventId,
            eventGroupId: event.eventGroupId,
          },
          summary: 'Evento excluído.',
          force: true,
        },
        tx,
      );
    });
    await this.postCommitEffects.deleteEvent(id);
    return {
      deleted: true,
      id,
    };
  }

  private async assertEventCreateRelationPermissions(
    input: Pick<EventCreateInput, 'majorEventId' | 'eventGroupId'>,
    user: AuthenticatedUser | undefined,
  ): Promise<void> {
    if (!input.majorEventId && !input.eventGroupId) {
      await this.authorizationPolicy.assertPermissions(user, [Permission.Event.Create], {});
      return;
    }

    await this.assertEventRelationPermissions(Permission.Event.Create, user, {
      majorEventId: input.majorEventId,
      eventGroupId: input.eventGroupId,
    });
  }

  private async assertEventUpdateRelationPermissions(
    id: string,
    input: Pick<EventUpdateInput, 'majorEventId' | 'eventGroupId'>,
    user: AuthenticatedUser | undefined,
  ): Promise<void> {
    if (input.majorEventId === undefined && input.eventGroupId === undefined) {
      return;
    }

    const currentEvent = await this.prisma.event.findFirst({
      where: {
        id,
        ...EDITABLE_EVENT,
      },
      select: {
        majorEventId: true,
        eventGroupId: true,
      },
    });

    if (!currentEvent) {
      throw new NotFoundException(`Event ${id} was not found.`);
    }

    await this.assertEventRelationPermissions(Permission.Event.Update, user, {
      majorEventId: this.changedTargetId(currentEvent.majorEventId, input.majorEventId),
      eventGroupId: this.changedTargetId(currentEvent.eventGroupId, input.eventGroupId),
    });
  }

  private async assertEventRelationPermissions(
    permission: Permission,
    user: AuthenticatedUser | undefined,
    target: Pick<EventCreateInput, 'majorEventId' | 'eventGroupId'>,
  ): Promise<void> {
    if (target.majorEventId) {
      await this.authorizationPolicy.assertPermissions(user, [permission], {
        majorEventId: target.majorEventId,
      });
    }

    if (target.eventGroupId) {
      await this.authorizationPolicy.assertPermissions(user, [permission], {
        eventGroupId: target.eventGroupId,
      });
    }
  }

  private changedTargetId(currentId: string | null, nextId: string | null | undefined): string | undefined {
    if (nextId === undefined || nextId === null || nextId === currentId) {
      return undefined;
    }

    return nextId;
  }

  private async normalizeEventCertificateInput<T extends EventCreateInput | EventUpdateInput>(
    input: T,
    eventId?: string,
  ): Promise<T> {
    const normalizedInput = normalizeEventCertificateSettings(input);

    const existingEvent =
      eventId && normalizedInput.eventGroupId === undefined
        ? await this.prisma.event.findFirst({
            where: {
              id: eventId,
              ...EDITABLE_EVENT,
            },
            select: {
              eventGroupId: true,
            },
          })
        : null;
    const eventGroupId =
      normalizedInput.eventGroupId === undefined ? existingEvent?.eventGroupId : normalizedInput.eventGroupId;

    if (!eventGroupId) {
      return normalizedInput;
    }

    const eventGroup = await this.prisma.eventGroup.findFirst({
      where: {
        id: eventGroupId,
        deletedAt: null,
      },
      select: {
        shouldIssueCertificate: true,
        shouldIssueCertificateForNonPayingAttendees: true,
        shouldIssueCertificateForNonSubscribedAttendees: true,
      },
    });

    return normalizeEventCertificateSettings(normalizedInput, eventGroup ?? { shouldIssueCertificate: false });
  }

  private buildPublicationUpdate(
    event: { publicationState: PrismaPublicationState },
    user: AuthenticatedUser | undefined,
    publishAfterUpdate: boolean,
  ): Prisma.EventUpdateManyMutationInput {
    if (publishAfterUpdate) {
      return {
        publicationState: PrismaPublicationState.PUBLISHED,
        scheduledPublishAt: null,
        publishedAt: new Date(),
        unpublishedAt: null,
        publicationScheduledBy: null,
        publicationUpdatedBy: resolvePublicationActorId(user),
      };
    }

    if (
      event.publicationState !== PrismaPublicationState.PUBLISHED &&
      event.publicationState !== PrismaPublicationState.SCHEDULED
    ) {
      return {};
    }

    return {
      publicationState: PrismaPublicationState.DRAFT,
      scheduledPublishAt: null,
      publicationUpdatedBy: resolvePublicationActorId(user),
    };
  }

  private applyEventCreateDefaults(
    input: EventCreateInput,
  ): EventCreateInput & { name: string; startDate: Date; endDate: Date; emoji: string } {
    const startDate = input.startDate ?? this.defaultEventStartDate(input.endDate);
    const endDate = input.endDate ?? addHours(startDate, DEFAULT_EVENT_DURATION_HOURS);

    return {
      ...input,
      name: input.name?.trim() || DEFAULT_DRAFT_EVENT_NAME,
      startDate,
      endDate,
      emoji: input.emoji?.trim() || '❔',
      type: input.type ?? 'OTHER',
    };
  }

  private defaultEventStartDate(endDate: Date | undefined): Date {
    if (endDate) {
      return subHours(endDate, DEFAULT_EVENT_DURATION_HOURS);
    }

    return new Date();
  }

  private didChangeOnlineAttendanceWindow(input: EventUpdateInput): boolean {
    return (
      input.shouldCollectAttendance !== undefined ||
      input.isOnlineAttendanceAllowed !== undefined ||
      input.onlineAttendanceCode !== undefined ||
      input.onlineAttendanceStartDate !== undefined ||
      input.onlineAttendanceEndDate !== undefined ||
      input.attendanceEligibility !== undefined ||
      input.eventGroupId !== undefined ||
      input.majorEventId !== undefined
    );
  }

  private async cloneCertificateConfigsForEvent(
    tx: Prisma.TransactionClient,
    configs: Array<{
      name: string;
      certificateTemplateId: string;
      certificateText: string | null;
      shouldAutofillSecondPage: boolean;
      secondPageText: string | null;
      isActive: boolean;
      issuedTo: Prisma.CertificateConfigCreateInput['issuedTo'];
      certificateTypeLabel: string | null;
      certificateFields: Prisma.JsonValue;
      attendeeEligibility: Prisma.CertificateConfigCreateInput['attendeeEligibility'];
    }>,
    eventId: string,
  ): Promise<void> {
    for (const config of configs) {
      await tx.certificateConfig.create({
        data: {
          name: config.name,
          scope: CertificateScope.EVENT,
          eventId,
          certificateTemplateId: config.certificateTemplateId,
          certificateText: config.certificateText,
          shouldAutofillSecondPage: config.shouldAutofillSecondPage,
          secondPageText: config.secondPageText,
          isActive: config.isActive,
          issuedTo: config.issuedTo,
          certificateTypeLabel: config.certificateTypeLabel,
          attendeeEligibility: config.attendeeEligibility,
          certificateFields:
            config.certificateFields === null ? Prisma.DbNull : (config.certificateFields as Prisma.InputJsonValue),
        },
      });
    }
  }

  private async cloneAttendancesForEvent(
    tx: Prisma.TransactionClient,
    attendances: Array<{ personId: string; attendedAt: Date }>,
    eventId: string,
    actorId: string | undefined,
  ): Promise<number> {
    if (attendances.length === 0) {
      return 0;
    }

    const personIds = attendances.map((attendance) => attendance.personId);
    const result = await tx.eventAttendance.createMany({
      data: attendances.map((attendance) => ({
        personId: attendance.personId,
        eventId,
        attendedAt: attendance.attendedAt,
        createdById: actorId,
        committedById: actorId,
        createdByMethod: AttendanceCreationMethod.EVENT_DUPLICATION,
      })),
    });
    await this.attendanceCategories.refreshForEventPersons([eventId], personIds, tx, true);
    return result.count;
  }

  private buildCloneName(inputName: string | null | undefined, sourceName: string): string {
    const name = inputName?.trim();
    return name || `${sourceName} (cópia)`;
  }

  private buildCloneAuditSummary(sourceName: string, copiedAttendanceCount: number | undefined): string {
    if (copiedAttendanceCount === undefined) {
      return `Evento criado como cópia de ${sourceName}.`;
    }

    const attendanceLabel =
      copiedAttendanceCount === 1 ? 'registro de presença copiado' : 'registros de presença copiados';
    return `Evento criado como cópia de ${sourceName}, com ${copiedAttendanceCount} ${attendanceLabel}.`;
  }

  private getUser(context: GraphqlContext): AuthenticatedUser | undefined {
    return context.req?.user ?? context.request?.user;
  }

  private buildAccessibleEventWhere(targets: AccessibleEventGrantTargets): Prisma.EventWhereInput {
    const OR: Prisma.EventWhereInput[] = [];

    if (targets.eventIds.size > 0) {
      OR.push({
        id: {
          in: [...targets.eventIds],
        },
      });
    }

    if (targets.majorEventIds.size > 0) {
      OR.push({
        majorEventId: {
          in: [...targets.majorEventIds],
        },
      });
    }

    if (targets.eventGroupIds.size > 0) {
      OR.push({
        eventGroupId: {
          in: [...targets.eventGroupIds],
        },
      });
    }

    return { OR };
  }

  private isEmptyAccessibleEventTargets(targets: AccessibleEventGrantTargets): boolean {
    return targets.eventIds.size === 0 && targets.majorEventIds.size === 0 && targets.eventGroupIds.size === 0;
  }

  private canUseAudienceUnscopedSearch(): boolean {
    const principal = audienceContext.getStore();
    return principal === undefined || principal.bypass;
  }
}
