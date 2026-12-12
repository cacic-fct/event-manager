import {
  DeletionResult,
  MajorEventCloneInput,
  MajorEventPriceInput,
  MajorEvent,
  MajorEventCreateInput,
  MajorEventUpdateInput,
  PaymentInfoInput,
} from '@cacic-fct/shared-data-types';
import { Permission } from '@cacic-fct/shared-permissions';
import { BadRequestException, Inject, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Args, Context, Info, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { type GraphQLResolveInfo } from 'graphql';
import { addDays, subDays } from 'date-fns';
import {
  AuditLogEntityType,
  AuditLogOperation,
  CertificateScope,
  Prisma,
  PublicationState as PrismaPublicationState,
} from '@prisma/client';
import { AllowScopedCollectionPermissions } from '../auth/decorators/allow-scoped-collection-permissions.decorator';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import { type AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { AuditLogService } from '../audit-log/audit-log.service';
import { eventContentAuditSnapshot } from '../events/event-content-audit';
import { AuthorizationPolicyService } from '../authorization/authorization-policy.service';
import { FrozenResourceService } from '../common/frozen-resource.service';
import { resolvePagination } from '../common/pagination';
import { graphqlFieldRequested } from '../common/graphql-field-requested';
import { PrismaService } from '../prisma/prisma.service';
import { TypesenseSearchService } from '../search/typesense-search.service';
import { resolvePublicationActorId } from '../publishing/publishing-auth';
import {
  omitPublicationAuditFields,
  pickPublicationAuditFields,
  PUBLICATION_LIFECYCLE_AUDIT_METADATA,
} from '../publishing/publishing-audit';
import { EventSitemapService } from '../public-events/event-sitemap.service';
import { normalizeAttendancePriceTier } from '../events/attendance-price-tier-policy';
import {
  PUBLIC_CATALOG_REALTIME_CHANNEL,
  createPublicCatalogInvalidation,
} from '../realtime/public-catalog-invalidation';
import { RealtimeInvalidationService } from '../realtime/realtime-invalidation.service';
import { SportsBackingResourceLifecycleService } from '../sports/sports-backing-resource-lifecycle.service';
import { AttendanceCategoryService } from '../events/attendance-category.service';
import { CurrentUserOnlineAttendanceRealtimeService } from '../current-user/events/attendance-realtime.service';
import { AudienceInvitationService } from '../audiences/audience-invitation.service';
import {
  AUDIENCE_AUDIT_SELECT,
  applyAudienceSettings,
  assertAudienceCloneAllowed,
  invitationAuditMetadata,
  withAudienceAudit,
  withoutAudienceInput,
  type AudienceChange,
} from '../audiences/audience-input';
import { ANONYMOUS_AUDIENCE, audienceContext } from '../audiences/audience-context';
import { AUDIENCE_PUBLICATION_SELECT, assertAudiencePublicationReady } from '../audiences/audience-publication';

const PAYMENT_INFO_SELECT = {
  id: true,
  bankName: true,
  agency: true,
  account: true,
  holder: true,
  document: true,
  pixKey: true,
  pixCity: true,
  majorEventId: true,
} satisfies Prisma.PaymentInfoSelect;

const MAJOR_EVENT_PRICE_SELECT = {
  id: true,
  type: true,
  tiers: {
    select: {
      id: true,
      name: true,
      value: true,
      includesEventRegistration: true,
      includesSportsRegistration: true,
      restrictEventSelection: true,
      allowedEventIds: true,
      customizeSubscriptionLimits: true,
      maxCoursesPerAttendee: true,
      maxLecturesPerAttendee: true,
      maxUncategorizedPerAttendee: true,
    },
    orderBy: {
      value: 'asc',
    },
  },
} satisfies Prisma.MajorEventPriceSelect;

const MAJOR_EVENT_SELECT = {
  ...AUDIENCE_AUDIT_SELECT,
  id: true,
  name: true,
  emoji: true,
  startDate: true,
  endDate: true,
  description: true,
  subscriptionStartDate: true,
  subscriptionEndDate: true,
  requiresImageLicenseAgreement: true,
  interestEnabled: true,
  maxCoursesPerAttendee: true,
  maxLecturesPerAttendee: true,
  maxUncategorizedPerAttendee: true,
  rankedSubscriptionEnabled: true,
  buttonText: true,
  buttonLink: true,
  contactInfo: true,
  contactType: true,
  isPaymentRequired: true,
  shouldIssueCertificateForNonPayingAttendees: true,
  shouldIssueCertificateForNonSubscribedAttendees: true,
  attendanceEligibility: true,
  additionalPaymentInfo: true,
  sportsTournament: {
    where: { deletedAt: null },
    select: { id: true },
  },
  majorEventPrices: {
    select: MAJOR_EVENT_PRICE_SELECT,
  },
  publicationState: true,
  scheduledPublishAt: true,
  publishedAt: true,
  unpublishedAt: true,
  deletedAt: true,
  createdAt: true,
  createdById: true,
  updatedAt: true,
  updatedById: true,
} satisfies Prisma.MajorEventSelect;

const MAJOR_EVENT_WITH_PAYMENT_INFO_SELECT = {
  ...MAJOR_EVENT_SELECT,
  paymentInfo: {
    select: PAYMENT_INFO_SELECT,
  },
} satisfies Prisma.MajorEventSelect;

type PaymentInfoCloneRecord = Prisma.PaymentInfoGetPayload<{ select: typeof PAYMENT_INFO_SELECT }>;

const DEFAULT_DRAFT_MAJOR_EVENT_NAME = 'Grande evento sem título';
const DEFAULT_MAJOR_EVENT_DURATION_DAYS = 1;

const MAJOR_EVENT_CERTIFICATE_CONFIG_CLONE_SELECT = {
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
} satisfies Prisma.CertificateConfigFindManyArgs;

type GraphqlContext = {
  req?: { user?: AuthenticatedUser };
  request?: { user?: AuthenticatedUser };
};

@Resolver(() => MajorEvent)
export class MajorEventsResolver {
  private readonly logger = new Logger(MajorEventsResolver.name);
  private paymentInfoTableExistsPromise?: Promise<boolean>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly typesenseSearch: TypesenseSearchService,
    private readonly frozenResources: FrozenResourceService,
    private readonly authorizationPolicy: AuthorizationPolicyService,
    private readonly auditLog: AuditLogService = {
      record: async () => undefined,
    } as unknown as AuditLogService,
    private readonly sitemap: EventSitemapService = {
      refresh: async () => [],
    } as unknown as EventSitemapService,
    private readonly sportsBackingLifecycle: SportsBackingResourceLifecycleService = {
      assertMajorEventUpdateAllowed: async () => undefined,
      assertMajorEventDeleteAllowed: async () => undefined,
    } as unknown as SportsBackingResourceLifecycleService,
    @Inject(RealtimeInvalidationService)
    @Optional()
    private readonly realtime: Pick<RealtimeInvalidationService, 'publish' | 'scope'> = {
      scope: (channel) => channel,
      publish: async () => ({}),
    },
    private readonly attendanceCategories: AttendanceCategoryService = {
      refreshForEvent: async () => undefined,
    } as unknown as AttendanceCategoryService,
    private readonly attendanceRealtime: CurrentUserOnlineAttendanceRealtimeService = {
      notifyAllConnectedPeople: async () => undefined,
    } as unknown as CurrentUserOnlineAttendanceRealtimeService,
    private readonly audienceInvitations: AudienceInvitationService = new AudienceInvitationService(prisma),
  ) {}

  @Query(() => [MajorEvent], { name: 'majorEvents' })
  @AllowScopedCollectionPermissions()
  @RequirePermissions(Permission.MajorEvent.Read)
  async majorEvents(
    @Context() context: GraphqlContext,
    @Args('query', { type: () => String, nullable: true }) query?: string,
    @Args('startDateFrom', { type: () => Date, nullable: true })
    startDateFrom?: Date,
    @Args('startDateUntil', { type: () => Date, nullable: true })
    startDateUntil?: Date,
    @Args('endDateFrom', { type: () => Date, nullable: true })
    endDateFrom?: Date,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
    @Info() info?: GraphQLResolveInfo,
  ) {
    const pagination = resolvePagination(skip, take);
    const where: Prisma.MajorEventWhereInput = {
      deletedAt: null,
    };
    const accessibleMajorEventIds = await this.authorizationPolicy.accessibleMajorEventIds(
      this.getUser(context),
      Permission.MajorEvent.Read,
    );
    if (accessibleMajorEventIds && accessibleMajorEventIds.size === 0) {
      return [];
    }
    if (accessibleMajorEventIds) {
      where.id = {
        in: [...accessibleMajorEventIds],
      };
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
    if (endDateFrom) {
      where.endDate = {
        gte: endDateFrom,
      };
    }

    let prioritizedIds: string[] = [];
    if (normalizedQuery) {
      if (this.typesenseSearch.isEnabled() && this.canUseAudienceUnscopedSearch()) {
        const searchResult = await this.typesenseSearch.searchMajorEvents(
          normalizedQuery,
          pagination.skip + pagination.take,
        );
        if (searchResult.available) {
          prioritizedIds = searchResult.ids;
        } else {
          where.name = { contains: normalizedQuery, mode: 'insensitive' };
        }
        if (searchResult.available && accessibleMajorEventIds) {
          prioritizedIds = prioritizedIds.filter((id) => accessibleMajorEventIds.has(id));
        }
        if (searchResult.available && prioritizedIds.length === 0) {
          return [];
        }
        if (searchResult.available) {
          where.id = { in: prioritizedIds };
        }
      } else {
        where.name = { contains: normalizedQuery, mode: 'insensitive' };
      }
    }

    const paymentInfoTableExists = await this.hasPaymentInfoTable();
    const majorEvents = await this.prisma.majorEvent.findMany({
      where,
      select: {
        ...this.getMajorEventSelect(paymentInfoTableExists),
        description: graphqlFieldRequested(info, ['description']),
        additionalPaymentInfo: graphqlFieldRequested(info, ['additionalPaymentInfo']),
        paymentInfo:
          paymentInfoTableExists && graphqlFieldRequested(info, ['paymentInfo'])
            ? MAJOR_EVENT_WITH_PAYMENT_INFO_SELECT.paymentInfo
            : false,
      } satisfies Prisma.MajorEventSelect,
      orderBy: {
        startDate: 'desc',
      },
      skip: prioritizedIds.length > 0 ? 0 : pagination.skip,
      take: prioritizedIds.length > 0 ? prioritizedIds.length : pagination.take,
    });

    if (prioritizedIds.length === 0) {
      return majorEvents;
    }

    const rank = new Map(prioritizedIds.map((id, index) => [id, index]));
    return [...majorEvents]
      .sort(
        (left, right) =>
          (rank.get(left.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(right.id) ?? Number.MAX_SAFE_INTEGER),
      )
      .slice(pagination.skip, pagination.skip + pagination.take);
  }

  @Query(() => MajorEvent, { name: 'majorEvent' })
  @RequirePermissions(Permission.MajorEvent.Read)
  async majorEvent(@Args('id', { type: () => String }) id: string) {
    const paymentInfoTableExists = await this.hasPaymentInfoTable();
    const majorEvent = await this.prisma.majorEvent.findFirst({
      where: {
        id,
        deletedAt: null,
      },
      select: this.getMajorEventSelect(paymentInfoTableExists),
    });

    if (!majorEvent) {
      throw new NotFoundException(`Major event ${id} was not found.`);
    }

    return majorEvent;
  }

  @Mutation(() => MajorEvent, { name: 'createMajorEvent' })
  @RequirePermissions(Permission.MajorEvent.Create)
  async createMajorEvent(
    @Args('input', { type: () => MajorEventCreateInput })
    input: MajorEventCreateInput,
    @Context() context: GraphqlContext,
  ) {
    const paymentInfoTableExists = await this.hasPaymentInfoTable();
    const data = this.buildMajorEventCreateData(withoutAudienceInput(input), paymentInfoTableExists);
    let audienceChange: AudienceChange | undefined;

    const majorEvent = await this.prisma.$transaction(async (tx) => {
      let created = await tx.majorEvent.create({
        data,
        select: this.getMajorEventSelect(paymentInfoTableExists),
      });
      audienceChange = await applyAudienceSettings(
        tx,
        this.audienceInvitations,
        { targetType: 'MAJOR_EVENT', targetId: created.id },
        input,
        undefined,
        this.getUser(context)?.sub,
      );
      if (audienceChange) {
        created = await tx.majorEvent.findUniqueOrThrow({
          where: { id: created.id },
          select: this.getMajorEventSelect(paymentInfoTableExists),
        });
      }
      await this.auditLog.record(
        {
          entityType: AuditLogEntityType.MAJOR_EVENT,
          entityId: created.id,
          entityLabel: created.name,
          operation: AuditLogOperation.CREATE,
          actor: this.getUser(context),
          metadata: invitationAuditMetadata(audienceChange),
          after: eventContentAuditSnapshot(withAudienceAudit(created, audienceChange)),
          scope: { permission: Permission.MajorEvent.Create, majorEventId: created.id },
          summary: 'Grande evento criado.',
        },
        tx,
      );
      return created;
    });
    if (audienceChange) {
      await this.audienceInvitations.notifyInvited(
        { type: 'MAJOR_EVENT', id: majorEvent.id, name: majorEvent.name },
        audienceChange.personIds,
      );
    }
    await this.runPostCommitEffects(async () => {
      await this.sitemap.refresh();
      await this.typesenseSearch.upsertMajorEvent({
        id: majorEvent.id,
        name: majorEvent.name,
        description: majorEvent.description,
        startDate: majorEvent.startDate,
        endDate: majorEvent.endDate,
        publicationState: majorEvent.publicationState,
      });
    });
    return majorEvent;
  }

  @Mutation(() => MajorEvent, { name: 'updateMajorEvent' })
  @RequirePermissions(Permission.MajorEvent.Update)
  async updateMajorEvent(
    @Args('id', { type: () => String }) id: string,
    @Args('input', { type: () => MajorEventUpdateInput })
    input: MajorEventUpdateInput,
    @Context() context: GraphqlContext,
  ) {
    await this.frozenResources.assertMajorEventMutable(id, this.getUser(context), 'edit');
    const paymentInfoTableExists = await this.hasPaymentInfoTable();
    const { publishAfterUpdate = false, ...majorEventInput } = withoutAudienceInput(input);
    let audienceChange: AudienceChange | undefined;
    const updatedMajorEvent = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT "id" FROM "major_events"
        WHERE "id" = ${id} AND "deletedAt" IS NULL
        FOR UPDATE
      `;
      const majorEvent = await tx.majorEvent.findFirst({
        where: {
          id,
          deletedAt: null,
        },
        select: this.getMajorEventSelect(paymentInfoTableExists),
      });

      if (!majorEvent) {
        throw new NotFoundException(`Major event ${id} was not found.`);
      }

      audienceChange = await applyAudienceSettings(
        tx,
        this.audienceInvitations,
        { targetType: 'MAJOR_EVENT', targetId: id },
        input,
        majorEvent,
        this.getUser(context)?.sub,
      );

      const hasExistingPaymentInfo =
        paymentInfoTableExists && 'paymentInfo' in majorEvent && majorEvent.paymentInfo != null;
      const data = {
        ...this.buildMajorEventUpdateData(
          majorEventInput,
          majorEvent.isPaymentRequired,
          hasExistingPaymentInfo,
          paymentInfoTableExists,
        ),
        ...this.buildPublicationUpdate(majorEvent, this.getUser(context), publishAfterUpdate),
      };
      await this.sportsBackingLifecycle.assertMajorEventUpdateAllowed(tx, id, input);
      const persisted = await tx.majorEvent.update({
        where: {
          id,
          deletedAt: null,
        },
        data,
        select: {
          id: true,
        },
      });
      const effectiveId = persisted.id;

      if (majorEventInput.price !== undefined) {
        await this.syncMajorEventPrice(tx, effectiveId, majorEventInput.price);
      }

      if (
        (majorEventInput.attendanceEligibility !== undefined &&
          majorEventInput.attendanceEligibility !== majorEvent.attendanceEligibility) ||
        audienceChange?.invitationsChanged
      ) {
        // Reassess every descendant, including children outside the editor's audience.
        await audienceContext.run({ ...(audienceContext.getStore() ?? ANONYMOUS_AUDIENCE), bypass: true }, async () => {
          const events = await tx.event.findMany({
            where: { majorEventId: effectiveId, deletedAt: null },
            select: { id: true },
          });
          for (const event of events) {
            await this.attendanceCategories.refreshForEvent(event.id, tx);
          }
        });
      }

      const updated = await tx.majorEvent.findUniqueOrThrow({
        where: {
          id: effectiveId,
        },
        select: this.getMajorEventSelect(paymentInfoTableExists),
      });
      if (publishAfterUpdate) {
        const publicationTarget = await tx.majorEvent.findUniqueOrThrow({
          where: { id },
          select: AUDIENCE_PUBLICATION_SELECT,
        });
        assertAudiencePublicationReady(publicationTarget);
      }
      await this.auditLog.record(
        {
          entityType: AuditLogEntityType.MAJOR_EVENT,
          entityId: updated.id,
          entityLabel: updated.name,
          operation: AuditLogOperation.UPDATE,
          actor: this.getUser(context),
          before: eventContentAuditSnapshot(
            withAudienceAudit(omitPublicationAuditFields(majorEvent), audienceChange, true),
          ),
          metadata: invitationAuditMetadata(audienceChange),
          after: eventContentAuditSnapshot(withAudienceAudit(omitPublicationAuditFields(updated), audienceChange)),
          scope: { permission: Permission.MajorEvent.Update, majorEventId: updated.id },
          summary: 'Grande evento atualizado.',
        },
        tx,
      );
      if (publishAfterUpdate) {
        await this.auditLog.record(
          {
            entityType: AuditLogEntityType.MAJOR_EVENT,
            entityId: updated.id,
            entityLabel: updated.name,
            operation: AuditLogOperation.UPDATE,
            actor: this.getUser(context),
            before: pickPublicationAuditFields(majorEvent),
            after: pickPublicationAuditFields(updated),
            scope: { permission: Permission.MajorEvent.Update, majorEventId: updated.id },
            summary: 'Conteúdo publicado.',
            metadata: PUBLICATION_LIFECYCLE_AUDIT_METADATA,
            squashWindowMs: 0,
            force: true,
          },
          tx,
        );
      }
      return updated;
    });
    if (audienceChange) {
      await this.audienceInvitations.notifyInvited(
        { type: 'MAJOR_EVENT', id: updatedMajorEvent.id, name: updatedMajorEvent.name },
        audienceChange.personIds,
      );
    }
    await this.runPostCommitEffects(async () => {
      await this.sitemap.refresh();
      await this.typesenseSearch.upsertMajorEvent({
        id: updatedMajorEvent.id,
        name: updatedMajorEvent.name,
        description: updatedMajorEvent.description,
        startDate: updatedMajorEvent.startDate,
        endDate: updatedMajorEvent.endDate,
        publicationState: updatedMajorEvent.publicationState,
      });
    });
    if (majorEventInput.attendanceEligibility !== undefined || audienceChange?.invitationsChanged) {
      await this.attendanceRealtime.notifyAllConnectedPeople();
    }
    return updatedMajorEvent;
  }

  @Mutation(() => MajorEvent, { name: 'cloneMajorEvent' })
  @RequirePermissions(Permission.MajorEvent.Read)
  async cloneMajorEvent(
    @Args('id', { type: () => String }) id: string,
    @Args('input', { type: () => MajorEventCloneInput, nullable: true }) input: MajorEventCloneInput | null,
    @Context() context: GraphqlContext,
  ) {
    const paymentInfoTableExists = await this.hasPaymentInfoTable();
    const source = await this.prisma.majorEvent.findFirst({
      where: {
        id,
        deletedAt: null,
      },
      select: this.getMajorEventCloneSourceSelect(paymentInfoTableExists),
    });

    if (!source) {
      throw new NotFoundException(`Major event ${id} was not found.`);
    }
    assertAudienceCloneAllowed(source.audience);

    await this.authorizationPolicy.assertPermissions(this.getUser(context), [Permission.MajorEvent.Create]);
    const parts = input?.parts;
    const shouldCopyCertificateConfig = Boolean(parts?.certificateConfig);
    if (shouldCopyCertificateConfig) {
      await this.authorizationPolicy.assertPermissions(this.getUser(context), [Permission.CertificateConfig.Read], {
        majorEventId: source.id,
      });
      await this.authorizationPolicy.assertPermissions(this.getUser(context), [Permission.CertificateConfig.Create]);
    }

    const sourcePrice = source.majorEventPrices[0];
    const sourcePaymentInfo =
      paymentInfoTableExists && 'paymentInfo' in source ? (source.paymentInfo as PaymentInfoCloneRecord | null) : null;
    const cloneInput: MajorEventCreateInput = {
      audience: source.audience,
      audienceCourseCodes: source.audienceCourseCodes,
      name: this.buildCloneName(input?.name, source.name),
      emoji: source.emoji,
      startDate: source.startDate,
      endDate: source.endDate,
      description: source.description ?? undefined,
      buttonText: source.buttonText ?? undefined,
      buttonLink: source.buttonLink ?? undefined,
      contactInfo: source.contactInfo ?? undefined,
      contactType: source.contactType ?? undefined,
      ...(parts?.subscriptionSettings
        ? {
            attendanceEligibility: source.attendanceEligibility,
            subscriptionStartDate: source.subscriptionStartDate ?? undefined,
            subscriptionEndDate: source.subscriptionEndDate ?? undefined,
            maxCoursesPerAttendee: source.maxCoursesPerAttendee ?? undefined,
            maxLecturesPerAttendee: source.maxLecturesPerAttendee ?? undefined,
            maxUncategorizedPerAttendee: source.maxUncategorizedPerAttendee ?? undefined,
            rankedSubscriptionEnabled: source.rankedSubscriptionEnabled,
            requiresImageLicenseAgreement: source.requiresImageLicenseAgreement,
          }
        : {}),
      ...(shouldCopyCertificateConfig
        ? {
            shouldIssueCertificateForNonPayingAttendees: source.shouldIssueCertificateForNonPayingAttendees,
            shouldIssueCertificateForNonSubscribedAttendees: source.shouldIssueCertificateForNonSubscribedAttendees,
          }
        : {}),
      ...(parts?.paymentSettings
        ? {
            isPaymentRequired: source.isPaymentRequired,
            additionalPaymentInfo: source.additionalPaymentInfo ?? undefined,
            paymentInfo: sourcePaymentInfo
              ? {
                  bankName: sourcePaymentInfo.bankName,
                  agency: sourcePaymentInfo.agency,
                  account: sourcePaymentInfo.account,
                  holder: sourcePaymentInfo.holder,
                  document: sourcePaymentInfo.document,
                  pixKey: sourcePaymentInfo.pixKey ?? undefined,
                  pixCity: sourcePaymentInfo.pixCity ?? undefined,
                }
              : undefined,
            price: sourcePrice
              ? {
                  type: sourcePrice.type,
                  tiers: sourcePrice.tiers.map((tier) => ({
                    name: tier.name,
                    value: tier.value,
                    includesEventRegistration: tier.includesEventRegistration,
                    includesSportsRegistration: false,
                    restrictEventSelection: tier.restrictEventSelection,
                    ...(tier.restrictEventSelection !== undefined ? { allowedEventIds: [] } : {}),
                    customizeSubscriptionLimits: tier.customizeSubscriptionLimits,
                    maxCoursesPerAttendee: tier.maxCoursesPerAttendee,
                    maxLecturesPerAttendee: tier.maxLecturesPerAttendee,
                    maxUncategorizedPerAttendee: tier.maxUncategorizedPerAttendee,
                  })),
                }
              : undefined,
          }
        : {}),
    };
    const data = this.buildMajorEventCreateData(cloneInput, paymentInfoTableExists);

    const majorEvent = await this.prisma.$transaction(async (tx) => {
      const created = await tx.majorEvent.create({
        data,
        select: this.getMajorEventSelect(paymentInfoTableExists),
      });
      if (shouldCopyCertificateConfig) {
        await this.cloneCertificateConfigsForMajorEvent(tx, source.certificateConfigs, created.id);
      }
      await this.auditLog.record(
        {
          entityType: AuditLogEntityType.MAJOR_EVENT,
          entityId: created.id,
          entityLabel: created.name,
          operation: AuditLogOperation.CREATE,
          actor: this.getUser(context),
          after: eventContentAuditSnapshot(created),
          scope: { permission: Permission.MajorEvent.Create, majorEventId: created.id },
          summary: `Grande evento criado como cópia de ${source.name}.`,
        },
        tx,
      );
      return created;
    });
    await this.runPostCommitEffects(async () => {
      await this.sitemap.refresh();
      await this.typesenseSearch.upsertMajorEvent({
        id: majorEvent.id,
        name: majorEvent.name,
        description: majorEvent.description,
        startDate: majorEvent.startDate,
        endDate: majorEvent.endDate,
        publicationState: majorEvent.publicationState,
      });
    });
    return majorEvent;
  }

  @Mutation(() => DeletionResult, { name: 'deleteMajorEvent' })
  @RequirePermissions(Permission.MajorEvent.Delete)
  async deleteMajorEvent(@Args('id', { type: () => String }) id: string, @Context() context: GraphqlContext) {
    await this.frozenResources.assertMajorEventMutable(id, this.getUser(context), 'delete');
    const paymentInfoTableExists = await this.hasPaymentInfoTable();
    const deletedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      const majorEvent = await tx.majorEvent.findFirst({
        where: { id, deletedAt: null },
        select: this.getMajorEventSelect(paymentInfoTableExists),
      });
      if (!majorEvent) {
        throw new NotFoundException(`Major event ${id} was not found.`);
      }
      await this.sportsBackingLifecycle.assertMajorEventDeleteAllowed(tx, id);
      await tx.majorEvent.update({ where: { id, deletedAt: null }, data: { deletedAt } });
      await this.auditLog.record(
        {
          entityType: AuditLogEntityType.MAJOR_EVENT,
          entityId: id,
          entityLabel: majorEvent.name,
          operation: AuditLogOperation.DELETE,
          actor: this.getUser(context),
          before: eventContentAuditSnapshot(majorEvent),
          after: eventContentAuditSnapshot({ ...majorEvent, deletedAt }),
          scope: { permission: Permission.MajorEvent.Delete, majorEventId: id },
          summary: 'Grande evento excluído.',
          force: true,
        },
        tx,
      );
    });
    await this.runPostCommitEffects(async () => {
      await this.sitemap.refresh();
      await this.typesenseSearch.deleteMajorEvent(id);
    });
    return {
      deleted: true,
      id,
    };
  }

  private async publishInvalidations(): Promise<void> {
    const payload = {
      type: 'CATALOG_INVALIDATED',
      domain: 'major-event',
      occurredAt: new Date().toISOString(),
    };
    await Promise.all([
      this.realtime.publish(this.realtime.scope('admin-workspace'), payload),
      this.realtime.publish(this.realtime.scope(PUBLIC_CATALOG_REALTIME_CHANNEL), createPublicCatalogInvalidation()),
    ]);
  }

  private async runPostCommitEffects(effects: () => Promise<void>): Promise<void> {
    let effectsError: unknown;
    try {
      await effects();
    } catch (error: unknown) {
      effectsError = error;
    }

    try {
      await this.publishInvalidations();
    } catch (error: unknown) {
      this.logger.warn(
        'Major-event realtime invalidation failed after the mutation committed.',
        error instanceof Error ? error.stack : String(error),
      );
    }

    if (effectsError !== undefined) {
      throw effectsError;
    }
  }

  private buildMajorEventCreateData(
    input: MajorEventCreateInput,
    paymentInfoTableExists: boolean,
  ): Prisma.MajorEventCreateInput {
    const startDate = input.startDate ?? this.defaultMajorEventStartDate(input.endDate);
    const endDate = input.endDate ?? addDays(startDate, DEFAULT_MAJOR_EVENT_DURATION_DAYS);
    const data: Prisma.MajorEventCreateInput = {
      audience: input.audience,
      audienceCourseCodes: input.audienceCourseCodes,
      name: input.name?.trim() || DEFAULT_DRAFT_MAJOR_EVENT_NAME,
      emoji: input.emoji?.trim() || '📌',
      startDate,
      endDate,
    };

    if (input.id !== undefined) {
      data.id = input.id;
    }
    if (input.description !== undefined) {
      data.description = input.description;
    }
    if (input.subscriptionStartDate !== undefined) {
      data.subscriptionStartDate = input.subscriptionStartDate;
    }
    if (input.subscriptionEndDate !== undefined) {
      data.subscriptionEndDate = input.subscriptionEndDate;
    }
    if (input.requiresImageLicenseAgreement !== undefined) {
      data.requiresImageLicenseAgreement = input.requiresImageLicenseAgreement;
    }
    if (input.interestEnabled !== undefined) {
      data.interestEnabled = input.interestEnabled;
    }
    if (input.attendanceEligibility !== undefined && input.attendanceEligibility !== null) {
      data.attendanceEligibility = input.attendanceEligibility;
    }
    if (input.maxCoursesPerAttendee !== undefined) {
      data.maxCoursesPerAttendee = input.maxCoursesPerAttendee;
    }
    if (input.maxLecturesPerAttendee !== undefined) {
      data.maxLecturesPerAttendee = input.maxLecturesPerAttendee;
    }
    if (input.maxUncategorizedPerAttendee !== undefined) {
      data.maxUncategorizedPerAttendee = input.maxUncategorizedPerAttendee;
    }
    if (input.rankedSubscriptionEnabled !== undefined) {
      data.rankedSubscriptionEnabled = input.rankedSubscriptionEnabled;
    }
    if (input.buttonText !== undefined) {
      data.buttonText = input.buttonText;
    }
    if (input.buttonLink !== undefined) {
      data.buttonLink = input.buttonLink;
    }
    if (input.contactInfo !== undefined) {
      data.contactInfo = input.contactInfo;
    }
    if (input.contactType !== undefined) {
      data.contactType = input.contactType;
    }
    if (input.isPaymentRequired !== undefined) {
      data.isPaymentRequired = input.isPaymentRequired;
    }
    if (input.shouldIssueCertificateForNonPayingAttendees !== undefined) {
      data.shouldIssueCertificateForNonPayingAttendees = input.isPaymentRequired
        ? false
        : input.shouldIssueCertificateForNonPayingAttendees;
    }
    if (input.shouldIssueCertificateForNonSubscribedAttendees !== undefined) {
      data.shouldIssueCertificateForNonSubscribedAttendees = input.shouldIssueCertificateForNonSubscribedAttendees;
    }
    if (input.additionalPaymentInfo !== undefined) {
      data.additionalPaymentInfo = input.additionalPaymentInfo;
    }

    if (paymentInfoTableExists) {
      const paymentInfo = this.buildPaymentInfoPayload(input.paymentInfo);
      if (paymentInfo) {
        data.paymentInfo = {
          create: paymentInfo,
        };
      }
    } else {
      const paymentInfo = this.buildPaymentInfoPayload(input.paymentInfo);
      if (paymentInfo) {
        throw new BadRequestException('Payment info is unavailable because payment_info table is missing.');
      }
    }

    const price = this.buildPricePayload(input.price);
    if (price) {
      data.majorEventPrices = {
        create: price,
      };
    }

    return data;
  }

  private defaultMajorEventStartDate(endDate: Date | undefined): Date {
    if (endDate) {
      return subDays(endDate, DEFAULT_MAJOR_EVENT_DURATION_DAYS);
    }

    return new Date();
  }

  private buildMajorEventUpdateData(
    input: MajorEventUpdateInput,
    currentIsPaymentRequired: boolean,
    hasExistingPaymentInfo: boolean,
    paymentInfoTableExists: boolean,
  ): Prisma.MajorEventUpdateInput {
    const data: Prisma.MajorEventUpdateInput = {};
    const effectiveIsPaymentRequired = input.isPaymentRequired ?? currentIsPaymentRequired;

    if (input.id !== undefined) {
      data.id = input.id;
    }
    if (input.name !== undefined) {
      data.name = input.name;
    }
    if (input.emoji !== undefined) {
      data.emoji = input.emoji.trim() || '📌';
    }
    if (input.startDate !== undefined) {
      data.startDate = input.startDate;
    }
    if (input.endDate !== undefined) {
      data.endDate = input.endDate;
    }
    if (input.description !== undefined) {
      data.description = input.description;
    }
    if (input.subscriptionStartDate !== undefined) {
      data.subscriptionStartDate = input.subscriptionStartDate;
    }
    if (input.subscriptionEndDate !== undefined) {
      data.subscriptionEndDate = input.subscriptionEndDate;
    }
    if (input.requiresImageLicenseAgreement !== undefined) {
      data.requiresImageLicenseAgreement = input.requiresImageLicenseAgreement;
    }
    if (input.interestEnabled !== undefined) {
      data.interestEnabled = input.interestEnabled;
    }
    if (input.attendanceEligibility !== undefined && input.attendanceEligibility !== null) {
      data.attendanceEligibility = input.attendanceEligibility;
    }
    if (input.maxCoursesPerAttendee !== undefined) {
      data.maxCoursesPerAttendee = input.maxCoursesPerAttendee;
    }
    if (input.maxLecturesPerAttendee !== undefined) {
      data.maxLecturesPerAttendee = input.maxLecturesPerAttendee;
    }
    if (input.maxUncategorizedPerAttendee !== undefined) {
      data.maxUncategorizedPerAttendee = input.maxUncategorizedPerAttendee;
    }
    if (input.rankedSubscriptionEnabled !== undefined) {
      data.rankedSubscriptionEnabled = input.rankedSubscriptionEnabled;
    }
    if (input.buttonText !== undefined) {
      data.buttonText = input.buttonText;
    }
    if (input.buttonLink !== undefined) {
      data.buttonLink = input.buttonLink;
    }
    if (input.contactInfo !== undefined) {
      data.contactInfo = input.contactInfo;
    }
    if (input.contactType !== undefined) {
      data.contactType = input.contactType;
    }
    if (input.isPaymentRequired !== undefined) {
      data.isPaymentRequired = input.isPaymentRequired;
    }
    if (effectiveIsPaymentRequired) {
      data.shouldIssueCertificateForNonPayingAttendees = false;
    } else if (input.shouldIssueCertificateForNonPayingAttendees !== undefined) {
      data.shouldIssueCertificateForNonPayingAttendees = input.shouldIssueCertificateForNonPayingAttendees;
    }
    if (input.shouldIssueCertificateForNonSubscribedAttendees !== undefined) {
      data.shouldIssueCertificateForNonSubscribedAttendees = input.shouldIssueCertificateForNonSubscribedAttendees;
    }
    if (input.additionalPaymentInfo !== undefined) {
      data.additionalPaymentInfo = input.additionalPaymentInfo;
    }

    if (paymentInfoTableExists) {
      if (input.paymentInfo !== undefined) {
        if (input.paymentInfo === null) {
          if (hasExistingPaymentInfo) {
            data.paymentInfo = { delete: true };
          }
        } else {
          const paymentInfo = this.buildPaymentInfoPayload(input.paymentInfo);
          if (paymentInfo) {
            data.paymentInfo = {
              upsert: {
                create: paymentInfo,
                update: paymentInfo,
              },
            };
          } else if (hasExistingPaymentInfo) {
            data.paymentInfo = { delete: true };
          }
        }
      }
    } else if (input.paymentInfo !== undefined) {
      const paymentInfo = this.buildPaymentInfoPayload(input.paymentInfo);
      if (paymentInfo) {
        throw new BadRequestException('Payment info is unavailable because payment_info table is missing.');
      }
      if (input.paymentInfo === null && hasExistingPaymentInfo) {
        data.paymentInfo = { delete: true };
      }
    }

    return data;
  }

  private buildPublicationUpdate(
    majorEvent: { publicationState: PrismaPublicationState },
    user: AuthenticatedUser | undefined,
    publishAfterUpdate: boolean,
  ): Prisma.MajorEventUpdateInput {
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
      majorEvent.publicationState !== PrismaPublicationState.PUBLISHED &&
      majorEvent.publicationState !== PrismaPublicationState.SCHEDULED
    ) {
      return {};
    }

    return {
      publicationState: PrismaPublicationState.DRAFT,
      scheduledPublishAt: null,
      publicationUpdatedBy: resolvePublicationActorId(user),
    };
  }

  private getMajorEventSelect(paymentInfoTableExists: boolean) {
    if (paymentInfoTableExists) {
      return MAJOR_EVENT_WITH_PAYMENT_INFO_SELECT;
    }

    return MAJOR_EVENT_SELECT;
  }

  private getMajorEventCloneSourceSelect(paymentInfoTableExists: boolean) {
    return {
      ...this.getMajorEventSelect(paymentInfoTableExists),
      certificateConfigs: MAJOR_EVENT_CERTIFICATE_CONFIG_CLONE_SELECT,
    } satisfies Prisma.MajorEventSelect;
  }

  private async hasPaymentInfoTable(): Promise<boolean> {
    if (!this.paymentInfoTableExistsPromise) {
      this.paymentInfoTableExistsPromise = this.prisma.$queryRaw<Array<{ exists: boolean }>>`
          SELECT EXISTS (
            SELECT 1
            FROM information_schema.tables
            WHERE table_schema = 'public'
              AND table_name = 'payment_info'
          ) AS "exists"
        `.then((result) => Boolean(result[0]?.exists));
    }

    return this.paymentInfoTableExistsPromise;
  }

  private buildPaymentInfoPayload(
    paymentInfo: PaymentInfoInput | null | undefined,
  ): Prisma.PaymentInfoCreateWithoutMajorEventInput | undefined {
    if (!paymentInfo) {
      return undefined;
    }

    const normalized: Prisma.PaymentInfoCreateWithoutMajorEventInput = {
      bankName: paymentInfo.bankName.trim(),
      agency: paymentInfo.agency.trim(),
      account: paymentInfo.account.trim(),
      holder: paymentInfo.holder.trim(),
      document: paymentInfo.document.trim(),
      pixKey: paymentInfo.pixKey?.trim() || null,
      pixCity: paymentInfo.pixCity?.trim() || null,
    };

    const bankValues = [normalized.bankName, normalized.agency, normalized.account, normalized.holder];
    const hasAnyBankValue = bankValues.some((value) => value.length > 0);
    const hasAllBankValues = bankValues.every((value) => value.length > 0);
    const hasDocument = normalized.document.length > 0;
    const hasPixValue = Boolean(normalized.pixKey);

    if (!hasAnyBankValue && !hasDocument && !hasPixValue) {
      return undefined;
    }

    if (hasAnyBankValue && !hasAllBankValues) {
      throw new BadRequestException('Bank payment info requires bankName, agency, account, and holder.');
    }

    if (hasAllBankValues && !hasDocument) {
      throw new BadRequestException('Bank payment info requires document.');
    }

    return normalized;
  }

  private buildPricePayload(
    input: MajorEventPriceInput | null | undefined,
  ): Prisma.MajorEventPriceCreateWithoutMajorEventInput | undefined {
    if (!input) {
      return undefined;
    }

    const tiers = this.buildPriceTierPayloads(input);

    if (input.tiers.some((tier) => (tier.allowedEventIds?.length ?? 0) > 0)) {
      throw new BadRequestException(
        'Salve o grande evento e sua programação antes de escolher os eventos por faixa de preço.',
      );
    }

    if (tiers.some((tier) => tier.includesSportsRegistration)) {
      throw new BadRequestException(
        'Sports registration can only be included after a tournament is linked to the major event.',
      );
    }

    if (tiers.length === 0) {
      return undefined;
    }

    if (tiers.some((tier) => !Number.isFinite(tier.value) || tier.value < 0)) {
      throw new BadRequestException('Price tier values must be valid non-negative amounts in cents.');
    }

    if (input.type === 'SINGLE' && tiers.length !== 1) {
      throw new BadRequestException('Single price requires exactly one tier.');
    }

    return {
      type: input.type,
      tiers: {
        create: tiers,
      },
    };
  }

  private async syncMajorEventPrice(
    tx: Prisma.TransactionClient,
    majorEventId: string,
    input: MajorEventPriceInput | null,
  ): Promise<void> {
    if (input === null) {
      await this.deleteMajorEventPrice(tx, majorEventId);
      return;
    }

    const tiers = this.buildPriceTierPayloads(input);

    if (tiers.some((tier) => tier.includesSportsRegistration)) {
      const tournament = await tx.sportsTournament.findFirst({
        where: { majorEventId, deletedAt: null },
        select: { id: true },
      });
      if (!tournament) {
        throw new BadRequestException(
          'Sports registration can only be included when the major event has a linked tournament.',
        );
      }
    }

    if (tiers.length === 0) {
      await this.deleteMajorEventPrice(tx, majorEventId);
      return;
    }

    if (tiers.some((tier) => !Number.isFinite(tier.value) || tier.value < 0)) {
      throw new BadRequestException('Price tier values must be valid non-negative amounts in cents.');
    }

    if (input.type === 'SINGLE' && tiers.length !== 1) {
      throw new BadRequestException('Single price requires exactly one tier.');
    }

    const price = await tx.majorEventPrice.upsert({
      where: {
        majorEventId,
      },
      create: {
        majorEventId,
        type: input.type,
      },
      update: {
        type: input.type,
      },
      select: { id: true },
    });

    const requestedIds = input.tiers.flatMap((tier) => (tier.id ? [tier.id] : []));
    if (new Set(requestedIds).size !== requestedIds.length) {
      throw new BadRequestException('Price tier identifiers must be unique.');
    }
    const existingRequestedTiers =
      requestedIds.length > 0
        ? await tx.priceTier.findMany({
            where: { id: { in: requestedIds }, priceId: price.id },
            select: { id: true, name: true, restrictEventSelection: true, allowedEventIds: true },
          })
        : [];
    if (existingRequestedTiers.length !== requestedIds.length) {
      throw new BadRequestException('A price tier does not belong to this major event.');
    }

    await this.validateTierEventSelection(tx, majorEventId, {
      ...input,
      tiers: input.tiers.map((tier) => {
        const existing = existingRequestedTiers.find((entry) => entry.id === tier.id);
        return {
          ...tier,
          restrictEventSelection: tier.restrictEventSelection ?? existing?.restrictEventSelection ?? false,
          allowedEventIds: tier.allowedEventIds ?? existing?.allowedEventIds ?? [],
        };
      }),
    });

    const requestedTierNames = new Map(
      input.tiers.flatMap((tier, index) => (tier.id ? [[tier.id, tiers[index].name] as const] : [])),
    );
    const renamedTiers = existingRequestedTiers.flatMap((existingTier) => {
      const nextName = requestedTierNames.get(existingTier.id);
      if (nextName === undefined || existingTier.name === nextName) {
        return [];
      }

      return [{ previousName: existingTier.name, nextName }];
    });
    await this.syncMajorEventSubscriptionPaymentTiers(tx, majorEventId, renamedTiers);
    await this.syncMajorEventCertificatePaymentTiers(tx, majorEventId, renamedTiers);

    const tiersToDeleteWhere = {
      priceId: price.id,
      ...(requestedIds.length > 0 ? { id: { notIn: requestedIds } } : {}),
    } satisfies Prisma.PriceTierWhereInput;
    await this.assertPriceTiersAreNotAttachedToForms(tx, tiersToDeleteWhere);
    await tx.priceTier.deleteMany({ where: tiersToDeleteWhere });
    for (const [index, tier] of tiers.entries()) {
      const tierId = input.tiers[index]?.id;
      if (tierId) {
        await tx.priceTier.update({ where: { id: tierId }, data: tier });
      } else {
        await tx.priceTier.create({ data: { ...tier, priceId: price.id } });
      }
    }
  }

  private async deleteMajorEventPrice(tx: Prisma.TransactionClient, majorEventId: string): Promise<void> {
    await this.assertPriceTiersAreNotAttachedToForms(tx, {
      price: { majorEventId },
    });
    await tx.priceTier.deleteMany({
      where: {
        price: {
          majorEventId,
        },
      },
    });
    await tx.majorEventPrice.deleteMany({
      where: {
        majorEventId,
      },
    });
  }

  private async assertPriceTiersAreNotAttachedToForms(
    tx: Prisma.TransactionClient,
    where: Prisma.PriceTierWhereInput,
  ): Promise<void> {
    const tiers = await tx.priceTier.findMany({ where, select: { id: true } });
    if (tiers.length > 0) {
      const tierIds = tiers.map((tier) => tier.id);
      const ticketConfig = await tx.ticketConfig.findFirst({
        where: {
          OR: [
            { includedPriceTierIds: { hasSome: tierIds } },
            { recipientAllowedPriceTierIds: { hasSome: tierIds } },
            { purchaseVisiblePriceTierIds: { hasSome: tierIds } },
            { priceOptions: { some: { priceTierId: { in: tierIds } } } },
          ],
        },
        select: { id: true },
      });
      if (ticketConfig) {
        throw new BadRequestException('Remova as faixas de preço das configurações de bilhetes antes de excluí-las.');
      }
      const restrictedEvent = await tx.event.findFirst({
        where: { regularAttendancePriceTierIds: { hasSome: tiers.map((tier) => tier.id) } },
        select: { id: true },
      });
      if (restrictedEvent) {
        throw new BadRequestException(
          'Remova as faixas de preço das regras de presença dos eventos antes de excluí-las.',
        );
      }
    }
    const attachedTierCount = await tx.eventFormLinkPriceTier.count({
      where: { priceTier: where },
    });
    if (attachedTierCount > 0) {
      throw new BadRequestException(
        'Detach forms from the affected price tiers before removing those tiers or the major-event price.',
      );
    }
  }

  private async syncMajorEventSubscriptionPaymentTiers(
    tx: Prisma.TransactionClient,
    majorEventId: string,
    renamedTiers: ReadonlyArray<{ previousName: string; nextName: string }>,
  ): Promise<void> {
    if (renamedTiers.length === 0) {
      return;
    }

    const nextNameByNormalizedPreviousName = new Map(
      renamedTiers.map(({ previousName, nextName }) => [normalizeAttendancePriceTier(previousName), nextName]),
    );
    const subscriptions = await tx.majorEventSubscription.findMany({
      where: {
        majorEventId,
        paymentTier: { not: null },
      },
      select: {
        id: true,
        paymentTier: true,
      },
    });
    const subscriptionIdsByNextName = new Map<string, string[]>();

    for (const subscription of subscriptions) {
      if (!subscription.paymentTier) {
        continue;
      }

      const nextName = nextNameByNormalizedPreviousName.get(normalizeAttendancePriceTier(subscription.paymentTier));
      if (!nextName || subscription.paymentTier === nextName) {
        continue;
      }

      const subscriptionIds = subscriptionIdsByNextName.get(nextName) ?? [];
      subscriptionIds.push(subscription.id);
      subscriptionIdsByNextName.set(nextName, subscriptionIds);
    }

    for (const [nextName, subscriptionIds] of subscriptionIdsByNextName) {
      await tx.majorEventSubscription.updateMany({
        where: { id: { in: subscriptionIds } },
        data: { paymentTier: nextName },
      });
    }
  }

  private async syncMajorEventCertificatePaymentTiers(
    tx: Prisma.TransactionClient,
    majorEventId: string,
    renamedTiers: ReadonlyArray<{ previousName: string; nextName: string }>,
  ): Promise<void> {
    if (renamedTiers.length === 0) {
      return;
    }

    const nextNameByNormalizedPreviousName = new Map(
      renamedTiers.map(({ previousName, nextName }) => [normalizeAttendancePriceTier(previousName), nextName]),
    );
    const configs = await tx.certificateConfig.findMany({
      where: {
        OR: [{ majorEventId }, { event: { majorEventId } }, { eventGroup: { majorEventId } }],
      },
      select: {
        id: true,
        paymentTiers: true,
      },
    });

    for (const config of configs) {
      const paymentTiers = config.paymentTiers.map(
        (paymentTier) => nextNameByNormalizedPreviousName.get(normalizeAttendancePriceTier(paymentTier)) ?? paymentTier,
      );
      if (paymentTiers.every((paymentTier, index) => paymentTier === config.paymentTiers[index])) {
        continue;
      }

      await tx.certificateConfig.update({
        where: { id: config.id },
        data: { paymentTiers },
      });
    }
  }

  private async validateTierEventSelection(
    tx: Prisma.TransactionClient,
    majorEventId: string,
    input: MajorEventPriceInput,
  ): Promise<void> {
    const eventIds = [
      ...new Set(
        input.tiers
          .filter((tier) => tier.restrictEventSelection)
          .flatMap((tier) => tier.allowedEventIds ?? [])
          .map((id) => id.trim()),
      ),
    ];
    if (eventIds.length === 0) {
      return;
    }
    const events = await tx.event.findMany({
      where: {
        deletedAt: null,
        sportsMatch: { is: null },
        OR: [{ majorEventId }, { eventGroup: { majorEventId, deletedAt: null } }],
      },
      select: { id: true, eventGroupId: true },
    });
    const eventIdSet = new Set(events.map((event) => event.id));
    if (eventIds.some((id) => !eventIdSet.has(id))) {
      throw new BadRequestException(
        'Os eventos disponíveis por faixa de preço devem pertencer à programação deste grande evento.',
      );
    }
    for (const tier of input.tiers) {
      if (!tier.restrictEventSelection) {
        continue;
      }
      const allowedIds = new Set((tier.allowedEventIds ?? []).map((id) => id.trim()));
      const selectedGroups = new Set(
        events.filter((event) => allowedIds.has(event.id) && event.eventGroupId).map((event) => event.eventGroupId),
      );
      const hasIncompleteGroup = events.some(
        (event) => event.eventGroupId && selectedGroups.has(event.eventGroupId) && !allowedIds.has(event.id),
      );
      if (hasIncompleteGroup) {
        throw new BadRequestException('Selecione todos os eventos de cada grupo nas regras da faixa de preço.');
      }
    }
  }

  private buildPriceTierPayloads(input: MajorEventPriceInput): Prisma.PriceTierCreateWithoutPriceInput[] {
    for (const tier of input.tiers) {
      const limits = [tier.maxCoursesPerAttendee, tier.maxLecturesPerAttendee, tier.maxUncategorizedPerAttendee];
      for (const limit of limits) {
        if (limit != null && (!Number.isInteger(limit) || limit < 0 || limit > 2147483647)) {
          throw new BadRequestException('Os limites por faixa de preço devem ser números inteiros não negativos.');
        }
      }
      if (tier.allowedEventIds?.some((id) => !id.trim())) {
        throw new BadRequestException('Os identificadores dos eventos disponíveis não podem estar vazios.');
      }
    }
    const tiers = input.tiers.map((tier) => ({
      name: tier.name?.trim() ?? '',
      value: Math.round(tier.value),
      includesEventRegistration: tier.includesEventRegistration !== false,
      ...(tier.restrictEventSelection != null ? { restrictEventSelection: tier.restrictEventSelection } : {}),
      ...(tier.allowedEventIds != null
        ? { allowedEventIds: [...new Set(tier.allowedEventIds.map((id) => id.trim()))] }
        : {}),
      ...(tier.customizeSubscriptionLimits != null
        ? { customizeSubscriptionLimits: tier.customizeSubscriptionLimits }
        : {}),
      ...(tier.maxCoursesPerAttendee !== undefined ? { maxCoursesPerAttendee: tier.maxCoursesPerAttendee } : {}),
      ...(tier.maxLecturesPerAttendee !== undefined ? { maxLecturesPerAttendee: tier.maxLecturesPerAttendee } : {}),
      ...(tier.maxUncategorizedPerAttendee !== undefined
        ? { maxUncategorizedPerAttendee: tier.maxUncategorizedPerAttendee }
        : {}),
      ...(tier.includesSportsRegistration != null
        ? { includesSportsRegistration: tier.includesSportsRegistration }
        : {}),
    }));

    if (tiers.some((tier) => tier.name.length === 0)) {
      throw new BadRequestException('Price tier names are required.');
    }

    const names = tiers.map((tier) => normalizeAttendancePriceTier(tier.name));
    if (new Set(names).size !== names.length) {
      throw new BadRequestException('Os nomes das faixas de preço devem ser únicos.');
    }

    return tiers;
  }

  private getUser(context: GraphqlContext): AuthenticatedUser | undefined {
    return context.req?.user ?? context.request?.user;
  }

  private canUseAudienceUnscopedSearch(): boolean {
    const principal = audienceContext.getStore();
    return principal === undefined || principal.bypass;
  }

  private async cloneCertificateConfigsForMajorEvent(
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
    majorEventId: string,
  ): Promise<void> {
    for (const config of configs) {
      await tx.certificateConfig.create({
        data: {
          name: config.name,
          scope: CertificateScope.MAJOR_EVENT,
          majorEventId,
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

  private buildCloneName(inputName: string | null | undefined, sourceName: string): string {
    const name = inputName?.trim();
    return name || `${sourceName} (cópia)`;
  }
}
