import {
  BadRequestException,
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import {
  EventFormResponseMode,
  EventFormTargetType,
  EventManagerPermissionArchiveReason,
  ExternalAccountMergeResult,
  AuditLogActorType,
  AuditLogEntityType,
  AuditLogOperation,
  type People,
  Prisma,
  SubscriptionStatus,
} from '@prisma/client';
import { differenceInDays, isValid, parseISO } from 'date-fns';
import type { DeferredInjection } from '../common/deferred-injection';
import { CertificateIssuingService } from '../certificate/certificate-issuing.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  intersectPermissionRelationValidity,
  normalizePermissionRelationValidity,
  permissionRelationValiditiesOverlapOrTouch,
  permissionRelationScopeKey,
  unionPermissionRelationValidity,
} from '../people/permission-relation-validity';
import { toAttendanceCreateData, toAttendanceSnapshot } from '../people/merge-candidates/operations/attendance';
import { moveEventCancellations } from '../people/merge-candidates/operations/cancellations';
import { moveEventInterests } from '../people/merge-candidates/operations/interests';
import { moveSportsPersonRelations } from '../people/merge-candidates/operations/sports-representatives';
import {
  moveAudienceInvitations,
  type AudienceInvitationSnapshot,
} from '../people/merge-candidates/operations/audience-invitations';
import type { TicketPersonRelationsSnapshot } from '../tickets/ticket-merge-relations';
import { moveTicketPersonRelations, reassignTicketUserRelations } from '../tickets/ticket-merge-relations';
import { ANONYMOUS_AUDIENCE, audienceContext } from '../audiences/audience-context';
import {
  type AttendanceSnapshot,
  type SportsOfficialAssignmentSnapshot,
  type SportsTeamRepresentativeSnapshot,
  type SportsTournamentParticipantSnapshot,
} from '../people/merge-candidates/operations/types';
import {
  AccountMergeAcknowledgementDto,
  AccountMergeNotificationDto,
  AccountMergeScoreRequestDto,
  AccountMergeScoreResponseDto,
} from './dto';

type NormalizedAccountMergeNotification = {
  eventId: string;
  type: 'account.merged';
  oldUserId: string;
  newUserId: string;
  occurredAt: Date;
  requestPayload: Prisma.InputJsonObject;
};

type PersonSnapshot = {
  name: string;
  email: string | null;
  secondaryEmails: string[];
  identityDocument: string | null;
  academicId: string | null;
  userId: string | null;
  externalRef: string | null;
  mergedIntoId: string | null;
  deletedAt: string | null;
};

type LectureSnapshot = {
  eventId: string;
  createdAt: string;
  createdById: string | null;
};

type MovedRelationsSnapshot = {
  sourceAttendances: AttendanceSnapshot[];
  sourceLectures: LectureSnapshot[];
  insertedAttendanceEventIds: string[];
  insertedLectureEventIds: string[];
  movedEventSubscriptionIds: string[];
  movedCancellationEventIds?: string[];
  movedEventInterestIds: string[];
  retiredEventInterestIds: string[];
  movedEventGroupSubscriptionIds: string[];
  movedMajorEventSubscriptionIds: string[];
  movedAudienceInvitationSnapshots: AudienceInvitationSnapshot[];
  movedEventFormResponseIds: string[];
  coalescedEventFormResponseIds: string[];
  movedRoleAssignmentIds: string[];
  archivedRoleAssignmentIds: string[];
  movedPermissionGroupMembershipIds: string[];
  archivedPermissionGroupMembershipIds: string[];
  movedSportsTeamRepresentativeIds: string[];
  revokedSportsTeamRepresentativeIds: string[];
  sportsTeamRepresentativeSnapshots: SportsTeamRepresentativeSnapshot[];
  movedSportsTournamentParticipantIds: string[];
  sportsTournamentParticipantSnapshots: SportsTournamentParticipantSnapshot[];
  movedSportsOfficialAssignmentIds: string[];
  sportsOfficialAssignmentSnapshots: SportsOfficialAssignmentSnapshot[];
  ticketRelations: TicketPersonRelationsSnapshot;
};

const MAX_ACCOUNT_MERGE_SCORE_CANDIDATES = 100;
const ACCOUNT_MERGE_SCORE_CONCURRENCY = 8;

@Injectable()
export class AccountMergeService {
  private readonly logger = new Logger(AccountMergeService.name);
  private readonly establishedAccountAgeDays = 180;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(forwardRef(() => CertificateIssuingService))
    private readonly certificateIssuingService: DeferredInjection<CertificateIssuingService>,
    @Inject(forwardRef(() => AuditLogService))
    private readonly auditLog: DeferredInjection<AuditLogService> = {
      record: async () => undefined,
    } as unknown as AuditLogService,
  ) {}

  async scoreAccountMergeCandidates(body: AccountMergeScoreRequestDto): Promise<AccountMergeScoreResponseDto> {
    const userIds = this.normalizeUserIds(body.userIds);
    const scores: Record<string, number> = {};

    let nextIndex = 0;
    const workerCount = Math.min(ACCOUNT_MERGE_SCORE_CONCURRENCY, userIds.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (nextIndex < userIds.length) {
          const userId = userIds[nextIndex++];
          scores[userId] = await this.scoreUserId(userId);
        }
      }),
    );

    return { scores };
  }

  async acknowledgeAccountMerge(
    body: AccountMergeNotificationDto,
    actorId: string | null,
  ): Promise<AccountMergeAcknowledgementDto> {
    const input = this.normalizeNotification(body);

    try {
      await this.runAsSystem(() =>
        this.prisma.$transaction(async (tx) => {
          const existing = await tx.externalAccountMergeOperation.findUnique({
            where: { eventId: input.eventId },
          });

          if (existing?.status === 'APPLIED') {
            this.ensureSameEvent(existing, input);
            return;
          }

          await this.ensureAccountMapping(tx, input.oldUserId, input.newUserId);
          const applied = await this.applyLocalMerge(tx, input, actorId);
          await reassignTicketUserRelations(tx, input.oldUserId, input.newUserId);

          if (existing) {
            await tx.externalAccountMergeOperation.update({
              where: { eventId: input.eventId },
              data: {
                status: 'APPLIED',
                result: applied.result,
                peopleMergeOperationId: applied.peopleMergeOperationId,
                errorMessage: null,
                requestPayload: input.requestPayload,
                attemptCount: { increment: 1 },
                updatedById: actorId ?? undefined,
              },
            });
          } else {
            await tx.externalAccountMergeOperation.create({
              data: {
                eventId: input.eventId,
                type: input.type,
                oldUserId: input.oldUserId,
                newUserId: input.newUserId,
                occurredAt: input.occurredAt,
                status: 'APPLIED',
                result: applied.result,
                peopleMergeOperationId: applied.peopleMergeOperationId,
                requestPayload: input.requestPayload,
                createdById: actorId ?? undefined,
                updatedById: actorId ?? undefined,
              },
            });
          }

          await this.auditLog.record(
            {
              entityType: AuditLogEntityType.SYSTEM,
              entityId: input.eventId,
              entityLabel: 'Unificação de contas',
              operation: AuditLogOperation.MERGE,
              actor: this.accountMergeAuditActor(actorId),
              summary: 'Unificação de contas aplicada no gerenciador de eventos.',
              scope: { permission: 'account-merge:write' },
              metadata: {
                eventId: input.eventId,
                oldUserId: input.oldUserId,
                newUserId: input.newUserId,
                sourcePersonId: applied.sourcePersonId ?? null,
                targetPersonId: applied.targetPersonId ?? null,
                result: applied.result,
                peopleMergeOperationId: applied.peopleMergeOperationId ?? null,
              },
              force: true,
            },
            tx,
          );
        }),
      );

      return this.toAcknowledgement(input);
    } catch (error) {
      const alreadyApplied = await this.prisma.externalAccountMergeOperation.findUnique({
        where: { eventId: input.eventId },
        select: { status: true },
      });
      if (alreadyApplied?.status !== 'APPLIED') {
        await this.recordFailure(input, actorId, error);
      }
      this.logger.error(
        `Failed to process account merge event=${input.eventId}, oldUser=${input.oldUserId}, newUser=${input.newUserId}.`,
        error instanceof Error ? error.stack : String(error),
      );
      if (error instanceof ConflictException || error instanceof BadRequestException) {
        throw error;
      }
      throw new InternalServerErrorException('Account merge notification was registered but could not be applied.');
    }
  }

  async resolveFinalUserId(userId?: string | null): Promise<string | null> {
    const initialUserId = userId?.trim();
    if (!initialUserId) {
      return null;
    }

    const seenUserIds = new Set<string>();
    let currentUserId = initialUserId;

    while (!seenUserIds.has(currentUserId)) {
      seenUserIds.add(currentUserId);
      const merge = await this.prisma.accountUserMerge.findUnique({
        where: { oldUserId: currentUserId },
      });

      if (!merge) {
        return currentUserId;
      }

      currentUserId = merge.newUserId;
    }

    this.logger.error(`Detected account merge cycle while resolving user ${initialUserId}.`);
    throw new InternalServerErrorException(`Account merge mapping cycle detected for user ${initialUserId}.`);
  }

  private async scoreUserId(userId: string): Promise<number> {
    const [user, people] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: {
          role: true,
          createdAt: true,
        },
      }),
      this.prisma.people.findMany({
        where: {
          deletedAt: null,
          OR: [{ userId }, { externalRef: this.toKeycloakExternalRef(userId) }],
        },
        select: {
          id: true,
          name: true,
          email: true,
          secondaryEmails: true,
          phone: true,
          identityDocument: true,
          academicId: true,
          createdAt: true,
          _count: {
            select: {
              attendances: true,
              eventSubscriptions: true,
              eventGroupSubscriptions: true,
              majorEventSubscriptions: true,
              lectures: true,
              certificates: {
                where: {
                  deletedAt: null,
                },
              },
            },
          },
        },
      }),
    ]);

    if (!user && people.length === 0) {
      return 0;
    }

    const personScore = people.reduce((total, person) => total + this.scorePerson(person), 0);
    const confirmedMajorEventSubscriptions = await this.prisma.majorEventSubscription.count({
      where: {
        personId: { in: people.map((person) => person.id) },
        deletedAt: null,
        subscriptionStatus: 'CONFIRMED',
      },
    });

    return personScore + this.scoreCapped(confirmedMajorEventSubscriptions, 15, 60) + this.scoreUserAccount(user);
  }

  private scorePerson(person: {
    name: string;
    email: string | null;
    secondaryEmails: string[];
    phone: string | null;
    identityDocument: string | null;
    academicId: string | null;
    createdAt: Date;
    _count: {
      attendances: number;
      eventSubscriptions: number;
      eventGroupSubscriptions: number;
      majorEventSubscriptions: number;
      lectures: number;
      certificates: number;
    };
  }): number {
    return (
      25 +
      (person.name.trim() ? 15 : 0) +
      (person.email?.trim() ? 10 : 0) +
      (person.phone?.trim() ? 10 : 0) +
      (person.identityDocument?.trim() ? 10 : 0) +
      (person.academicId?.trim() ? 8 : 0) +
      person.secondaryEmails.length * 2 +
      this.scoreCapped(person._count.attendances, 10, 80) +
      this.scoreCapped(person._count.certificates, 20, 100) +
      this.scoreCapped(person._count.eventSubscriptions, 5, 40) +
      this.scoreCapped(person._count.eventGroupSubscriptions, 8, 40) +
      this.scoreCapped(person._count.majorEventSubscriptions, 8, 40) +
      this.scoreCapped(person._count.lectures, 15, 45) +
      this.scoreEstablishedDate(person.createdAt)
    );
  }

  private scoreUserAccount(user: { role: string; createdAt: Date } | null): number {
    if (!user) {
      return 0;
    }

    return (user.role !== 'USER' ? 10 : 0) + this.scoreEstablishedDate(user.createdAt);
  }

  private scoreCapped(count: number, pointsPerItem: number, max: number): number {
    return Math.min(count * pointsPerItem, max);
  }

  private scoreEstablishedDate(createdAt: Date): number {
    return differenceInDays(new Date(), createdAt) >= this.establishedAccountAgeDays ? 3 : 0;
  }

  private async applyLocalMerge(
    tx: Prisma.TransactionClient,
    input: NormalizedAccountMergeNotification,
    actorId: string | null,
  ): Promise<{
    result: ExternalAccountMergeResult;
    peopleMergeOperationId?: string;
    sourcePersonId?: string;
    targetPersonId?: string;
  }> {
    const [sourcePerson, targetPerson, newUser] = await Promise.all([
      this.findSingleActivePersonForUser(tx, input.oldUserId),
      this.findSingleActivePersonForUser(tx, input.newUserId),
      tx.user.findUnique({ where: { id: input.newUserId } }),
    ]);

    if (!sourcePerson) {
      return {
        result: targetPerson ? 'ALREADY_APPLIED' : 'NO_LOCAL_PERSON',
        targetPersonId: targetPerson?.id,
      };
    }

    const finalPersonData = await this.buildFinalPersonUserData(tx, input.newUserId, newUser ? input.newUserId : null);

    if (!targetPerson || targetPerson.id === sourcePerson.id) {
      await tx.people.update({
        where: { id: sourcePerson.id },
        data: {
          ...finalPersonData,
          updatedById: actorId ?? undefined,
        },
      });

      return {
        result: 'PERSON_REASSIGNED',
        sourcePersonId: sourcePerson.id,
      };
    }

    const targetSnapshot = this.toPersonSnapshot(targetPerson);
    const sourceSnapshot = this.toPersonSnapshot(sourcePerson);
    const movedRelations = await this.moveRelations(tx, targetPerson.id, sourcePerson.id, actorId);
    const targetData = this.buildTargetMergeData(targetPerson, sourcePerson, finalPersonData);

    await tx.people.update({
      where: { id: sourcePerson.id },
      data: {
        mergedIntoId: targetPerson.id,
        deletedAt: new Date(),
        updatedById: actorId ?? undefined,
      },
    });

    await tx.people.update({
      where: { id: targetPerson.id },
      data: {
        ...targetData,
        updatedById: actorId ?? undefined,
      },
    });

    const peopleMergeOperation = await tx.peopleMergeOperation.create({
      data: {
        targetPersonId: targetPerson.id,
        sourcePersonId: sourcePerson.id,
        migratedFields: ['USER_ID', 'EXTERNAL_REF'],
        targetSnapshot,
        sourceSnapshot,
        movedRelations,
        createdById: actorId ?? undefined,
      },
    });

    return {
      result: 'PEOPLE_MERGED',
      peopleMergeOperationId: peopleMergeOperation.id,
      sourcePersonId: sourcePerson.id,
      targetPersonId: targetPerson.id,
    };
  }

  private async ensureAccountMapping(
    tx: Prisma.TransactionClient,
    oldUserId: string,
    newUserId: string,
  ): Promise<void> {
    const existing = await tx.accountUserMerge.findUnique({
      where: { oldUserId },
    });

    if (existing && existing.newUserId !== newUserId) {
      throw new ConflictException(`User ${oldUserId} is already merged into ${existing.newUserId}.`);
    }

    if (!existing) {
      await tx.accountUserMerge.create({
        data: {
          oldUserId,
          newUserId,
        },
      });
    }
  }

  private async findSingleActivePersonForUser(tx: Prisma.TransactionClient, userId: string): Promise<People | null> {
    const people = await tx.people.findMany({
      where: {
        deletedAt: null,
        mergedIntoId: null,
        OR: [{ userId }, { externalRef: this.toKeycloakExternalRef(userId) }],
      },
      take: 2,
    });

    if (people.length > 1) {
      throw new ConflictException(`Multiple active people records are linked to user ${userId}.`);
    }

    return people[0] ?? null;
  }

  private async buildFinalPersonUserData(
    tx: Prisma.TransactionClient,
    finalUserId: string,
    linkedUserId: string | null,
  ): Promise<Prisma.PeopleUncheckedUpdateInput> {
    const externalRef = this.toKeycloakExternalRef(finalUserId);
    const existingExternalRef = await tx.people.findUnique({
      where: { externalRef },
      select: { id: true },
    });

    return {
      userId: linkedUserId,
      ...(existingExternalRef ? {} : { externalRef }),
    };
  }

  private buildTargetMergeData(
    targetPerson: People,
    sourcePerson: People,
    finalPersonData: Prisma.PeopleUncheckedUpdateInput,
  ): Prisma.PeopleUncheckedUpdateInput {
    return {
      ...finalPersonData,
      secondaryEmails: this.mergeSecondaryEmails(targetPerson, sourcePerson),
      phone: targetPerson.phone ?? sourcePerson.phone,
      identityDocument: targetPerson.identityDocument ?? sourcePerson.identityDocument,
      academicId: targetPerson.academicId ?? sourcePerson.academicId,
    };
  }

  private runAsSystem<T>(operation: () => Promise<T>): Promise<T> {
    return audienceContext.run({ ...ANONYMOUS_AUDIENCE, bypass: true }, operation);
  }

  private async moveRelations(
    tx: Prisma.TransactionClient,
    targetPersonId: string,
    sourcePersonId: string,
    revokedRepresentativeById: string | null = null,
  ): Promise<MovedRelationsSnapshot> {
    const ticketRelations = await moveTicketPersonRelations(
      tx,
      targetPersonId,
      sourcePersonId,
      revokedRepresentativeById,
    );
    const sportsRelations = await moveSportsPersonRelations(
      tx,
      targetPersonId,
      sourcePersonId,
      revokedRepresentativeById,
    );
    const sourceAttendances = await tx.eventAttendance.findMany({
      where: { personId: sourcePersonId },
    });
    const insertedAttendanceRows = await this.copyMissingAttendances(tx, targetPersonId, sourceAttendances);
    await tx.eventAttendance.deleteMany({ where: { personId: sourcePersonId } });

    const sourceLectures = await tx.eventLecturer.findMany({
      where: { personId: sourcePersonId },
    });
    const insertedLectureRows = await this.copyMissingLectures(tx, targetPersonId, sourceLectures);
    await tx.eventLecturer.deleteMany({ where: { personId: sourcePersonId } });

    const movedEventGroupSubscriptionIds = await this.coalesceEventGroupSubscriptions(
      tx,
      targetPersonId,
      sourcePersonId,
    );
    const movedEventSubscriptionIds = await this.coalesceEventSubscriptions(tx, targetPersonId, sourcePersonId);
    const movedMajorEventSubscriptionIds = await this.coalesceMajorEventSubscriptions(
      tx,
      targetPersonId,
      sourcePersonId,
    );
    const movedCancellationEventIds = await moveEventCancellations(tx, sourcePersonId, targetPersonId);
    const interests = await moveEventInterests(tx, sourcePersonId, targetPersonId);
    const movedAudienceInvitationSnapshots = await moveAudienceInvitations(tx, sourcePersonId, targetPersonId);
    const movedEventFormResponses = await this.moveEventFormResponses(tx, targetPersonId, sourcePersonId);
    const permissionRelations = await this.movePermissionRelations(tx, targetPersonId, sourcePersonId);

    return {
      sourceAttendances: sourceAttendances.map(toAttendanceSnapshot),
      sourceLectures: sourceLectures.map((lecture) => ({
        eventId: lecture.eventId,
        createdAt: lecture.createdAt.toISOString(),
        createdById: lecture.createdById,
      })),
      insertedAttendanceEventIds: insertedAttendanceRows.map((attendance) => attendance.eventId),
      insertedLectureEventIds: insertedLectureRows.map((lecture) => lecture.eventId),
      movedEventSubscriptionIds,
      ...(movedCancellationEventIds.length ? { movedCancellationEventIds } : {}),
      movedEventInterestIds: interests.movedIds,
      retiredEventInterestIds: interests.retiredIds,
      movedEventGroupSubscriptionIds,
      movedMajorEventSubscriptionIds,
      movedAudienceInvitationSnapshots,
      movedEventFormResponseIds: movedEventFormResponses.movedIds,
      coalescedEventFormResponseIds: movedEventFormResponses.coalescedIds,
      ...permissionRelations,
      ...sportsRelations,
      ticketRelations,
    };
  }

  private async movePermissionRelations(
    tx: Prisma.TransactionClient,
    targetPersonId: string,
    sourcePersonId: string,
  ): Promise<
    Pick<
      MovedRelationsSnapshot,
      | 'movedRoleAssignmentIds'
      | 'archivedRoleAssignmentIds'
      | 'movedPermissionGroupMembershipIds'
      | 'archivedPermissionGroupMembershipIds'
    >
  > {
    const movedRoleAssignmentIds: string[] = [];
    const archivedRoleAssignmentIds: string[] = [];
    const assignments = await tx.eventManagerRoleAssignment.findMany({
      where: { personId: sourcePersonId, archivedAt: null },
      select: {
        id: true,
        roleId: true,
        validFrom: true,
        validUntil: true,
        unlimited: true,
        scopes: {
          where: { archivedAt: null },
          select: {
            id: true,
            scope: true,
            eventId: true,
            majorEventId: true,
            eventGroupId: true,
            validFrom: true,
            validUntil: true,
            unlimited: true,
          },
        },
      },
    });
    const conflictsByRoleId = new Map<string, typeof assignments>();
    for (const conflict of await tx.eventManagerRoleAssignment.findMany({
      where: {
        personId: targetPersonId,
        roleId: { in: assignments.map((assignment) => assignment.roleId) },
        archivedAt: null,
      },
      select: {
        id: true,
        roleId: true,
        validFrom: true,
        validUntil: true,
        unlimited: true,
        scopes: {
          where: { archivedAt: null },
          select: {
            id: true,
            scope: true,
            eventId: true,
            majorEventId: true,
            eventGroupId: true,
            validFrom: true,
            validUntil: true,
            unlimited: true,
          },
        },
      },
    })) {
      const roleConflicts = conflictsByRoleId.get(conflict.roleId) ?? [];
      roleConflicts.push(conflict);
      conflictsByRoleId.set(conflict.roleId, roleConflicts);
    }
    for (const assignment of assignments) {
      const sourceValidity = normalizePermissionRelationValidity(assignment);
      const conflict = conflictsByRoleId
        .get(assignment.roleId)
        ?.find((candidate) =>
          permissionRelationValiditiesOverlapOrTouch(sourceValidity, normalizePermissionRelationValidity(candidate)),
        );
      if (conflict) {
        const targetValidity = normalizePermissionRelationValidity(conflict);
        const archivedAt = new Date();
        const targetScopes = new Map<
          string,
          Array<{ id: string; validity: ReturnType<typeof normalizePermissionRelationValidity> }>
        >();

        for (const scope of conflict.scopes ?? []) {
          const effectiveValidity = intersectPermissionRelationValidity(
            normalizePermissionRelationValidity(scope),
            targetValidity,
          );
          if (!effectiveValidity) {
            await tx.eventManagerRoleAssignmentScope.update({
              where: { id: scope.id },
              data: { archivedAt, archivedReason: EventManagerPermissionArchiveReason.PERSON_MERGED },
            });
            continue;
          }
          await tx.eventManagerRoleAssignmentScope.update({ where: { id: scope.id }, data: effectiveValidity });
          const scopeKey = permissionRelationScopeKey(scope);
          targetScopes.set(scopeKey, [
            ...(targetScopes.get(scopeKey) ?? []),
            { id: scope.id, validity: effectiveValidity },
          ]);
        }

        for (const scope of assignment.scopes ?? []) {
          const effectiveValidity = intersectPermissionRelationValidity(
            normalizePermissionRelationValidity(scope),
            sourceValidity,
          );
          if (!effectiveValidity) {
            await tx.eventManagerRoleAssignmentScope.update({
              where: { id: scope.id },
              data: { archivedAt, archivedReason: EventManagerPermissionArchiveReason.PERSON_MERGED },
            });
            continue;
          }

          const scopeKey = permissionRelationScopeKey(scope);
          const existingScope = targetScopes
            .get(scopeKey)
            ?.find((candidate) => permissionRelationValiditiesOverlapOrTouch(candidate.validity, effectiveValidity));
          if (existingScope) {
            await tx.eventManagerRoleAssignmentScope.update({
              where: { id: existingScope.id },
              data: unionPermissionRelationValidity(existingScope.validity, effectiveValidity),
            });
            await tx.eventManagerRoleAssignmentScope.update({
              where: { id: scope.id },
              data: { archivedAt, archivedReason: EventManagerPermissionArchiveReason.PERSON_MERGED },
            });
            continue;
          }

          await tx.eventManagerRoleAssignmentScope.update({
            where: { id: scope.id },
            data: { assignmentId: conflict.id, ...effectiveValidity },
          });
          targetScopes.set(scopeKey, [
            ...(targetScopes.get(scopeKey) ?? []),
            { id: scope.id, validity: effectiveValidity },
          ]);
        }

        const mergedValidity = unionPermissionRelationValidity(sourceValidity, targetValidity);
        await tx.eventManagerRoleAssignment.update({
          where: { id: conflict.id },
          data: {
            ...mergedValidity,
          },
        });
        await tx.eventManagerRoleAssignment.update({
          where: { id: assignment.id },
          data: { archivedAt, archivedReason: EventManagerPermissionArchiveReason.PERSON_MERGED },
        });
        archivedRoleAssignmentIds.push(assignment.id);
      } else {
        await tx.eventManagerRoleAssignment.update({
          where: { id: assignment.id },
          data: { personId: targetPersonId },
        });
        movedRoleAssignmentIds.push(assignment.id);
      }
    }

    const movedPermissionGroupMembershipIds: string[] = [];
    const archivedPermissionGroupMembershipIds: string[] = [];
    const memberships = await tx.eventManagerPermissionGroupMember.findMany({
      where: { personId: sourcePersonId, archivedAt: null },
      select: { id: true, groupId: true, validFrom: true, validUntil: true, unlimited: true },
    });
    const conflictsByGroupId = new Map<string, typeof memberships>();
    for (const conflict of await tx.eventManagerPermissionGroupMember.findMany({
      where: {
        personId: targetPersonId,
        groupId: { in: memberships.map((membership) => membership.groupId) },
        archivedAt: null,
      },
      select: { id: true, groupId: true, validFrom: true, validUntil: true, unlimited: true },
    })) {
      const groupConflicts = conflictsByGroupId.get(conflict.groupId) ?? [];
      groupConflicts.push(conflict);
      conflictsByGroupId.set(conflict.groupId, groupConflicts);
    }
    for (const membership of memberships) {
      const membershipValidity = normalizePermissionRelationValidity(membership);
      const conflict = conflictsByGroupId
        .get(membership.groupId)
        ?.find((candidate) =>
          permissionRelationValiditiesOverlapOrTouch(
            membershipValidity,
            normalizePermissionRelationValidity(candidate),
          ),
        );
      if (conflict) {
        const mergedValidity = unionPermissionRelationValidity(
          membershipValidity,
          normalizePermissionRelationValidity(conflict),
        );
        await tx.eventManagerPermissionGroupMember.update({
          where: { id: conflict.id },
          data: mergedValidity,
        });
        const archivedAt = new Date();
        await tx.eventManagerPermissionGroupMember.update({
          where: { id: membership.id },
          data: { archivedAt, archivedReason: EventManagerPermissionArchiveReason.PERSON_MERGED },
        });
        archivedPermissionGroupMembershipIds.push(membership.id);
      } else {
        await tx.eventManagerPermissionGroupMember.update({
          where: { id: membership.id },
          data: { personId: targetPersonId },
        });
        movedPermissionGroupMembershipIds.push(membership.id);
      }
    }
    return {
      movedRoleAssignmentIds,
      archivedRoleAssignmentIds,
      movedPermissionGroupMembershipIds,
      archivedPermissionGroupMembershipIds,
    };
  }

  private async moveEventFormResponses(
    tx: Prisma.TransactionClient,
    targetPersonId: string,
    sourcePersonId: string,
  ): Promise<{ movedIds: string[]; coalescedIds: string[] }> {
    const sourceResponses = await tx.eventFormResponse.findMany({
      where: { personId: sourcePersonId },
      select: {
        id: true,
        formId: true,
        targetType: true,
        eventId: true,
        majorEventId: true,
        form: {
          select: {
            responseMode: true,
          },
        },
      },
    });
    const movedIds: string[] = [];
    const coalescedIds: string[] = [];

    for (const response of sourceResponses) {
      const conflictWhere = this.eventFormResponseConflictWhere(response, targetPersonId);
      const conflict = conflictWhere
        ? await tx.eventFormResponse.findFirst({
            where: conflictWhere,
            select: { id: true },
          })
        : null;

      if (conflict) {
        const result = await tx.eventFormResponse.deleteMany({
          where: { id: response.id, personId: sourcePersonId },
        });
        if (result.count === 1) {
          coalescedIds.push(response.id);
        }
        continue;
      }

      const result = await tx.eventFormResponse.updateMany({
        where: { id: response.id, personId: sourcePersonId },
        data: { personId: targetPersonId },
      });
      if (result.count === 1) {
        movedIds.push(response.id);
      }
    }

    return { movedIds, coalescedIds };
  }

  private eventFormResponseConflictWhere(
    response: {
      formId: string;
      targetType: EventFormTargetType;
      eventId: string | null;
      majorEventId: string | null;
      form: { responseMode: EventFormResponseMode };
    },
    targetPersonId: string,
  ): Prisma.EventFormResponseWhereInput | null {
    if (response.form.responseMode === EventFormResponseMode.MULTIPLE_PER_TARGET) {
      return null;
    }

    if (response.form.responseMode === EventFormResponseMode.SINGLE_PER_FORM) {
      return {
        formId: response.formId,
        personId: targetPersonId,
      };
    }

    return {
      formId: response.formId,
      personId: targetPersonId,
      targetType: response.targetType,
      eventId: response.eventId,
      majorEventId: response.majorEventId,
    };
  }

  private async copyMissingAttendances(
    tx: Prisma.TransactionClient,
    targetPersonId: string,
    sourceAttendances: Awaited<ReturnType<Prisma.TransactionClient['eventAttendance']['findMany']>>,
  ) {
    const sourceEventIds = sourceAttendances.map((attendance) => attendance.eventId);
    const existing = sourceEventIds.length
      ? await tx.eventAttendance.findMany({
          where: {
            personId: targetPersonId,
            eventId: { in: sourceEventIds },
          },
          select: { eventId: true },
        })
      : [];
    const existingEventIds = new Set(existing.map((item) => item.eventId));
    // When both identities attended the same event, the target row remains
    // authoritative. The complete source row is retained in the merge
    // snapshot, so a supported manual undo can restore it to the source.
    const inserted = sourceAttendances.filter((attendance) => !existingEventIds.has(attendance.eventId));

    if (inserted.length > 0) {
      await tx.eventAttendance.createMany({
        data: inserted.map((attendance) => toAttendanceCreateData(targetPersonId, toAttendanceSnapshot(attendance))),
        skipDuplicates: true,
      });
    }

    return inserted;
  }

  private async copyMissingLectures(
    tx: Prisma.TransactionClient,
    targetPersonId: string,
    sourceLectures: Awaited<ReturnType<Prisma.TransactionClient['eventLecturer']['findMany']>>,
  ) {
    const sourceEventIds = sourceLectures.map((lecture) => lecture.eventId);
    const existing = sourceEventIds.length
      ? await tx.eventLecturer.findMany({
          where: {
            personId: targetPersonId,
            eventId: { in: sourceEventIds },
          },
          select: { eventId: true },
        })
      : [];
    const existingEventIds = new Set(existing.map((item) => item.eventId));
    const inserted = sourceLectures.filter((lecture) => !existingEventIds.has(lecture.eventId));

    if (inserted.length > 0) {
      await tx.eventLecturer.createMany({
        data: inserted.map((lecture) => ({
          personId: targetPersonId,
          eventId: lecture.eventId,
          createdAt: lecture.createdAt,
          createdById: lecture.createdById,
        })),
        skipDuplicates: true,
      });
    }

    return inserted;
  }

  private async coalesceEventGroupSubscriptions(
    tx: Prisma.TransactionClient,
    targetPersonId: string,
    sourcePersonId: string,
  ): Promise<string[]> {
    const source = await tx.eventGroupSubscription.findMany({ where: { personId: sourcePersonId } });
    const target = await tx.eventGroupSubscription.findMany({ where: { personId: targetPersonId } });
    const activeTargetByGroup = new Map(
      target.filter((row) => row.deletedAt === null).map((row) => [row.eventGroupId, row] as const),
    );
    const moved: string[] = [];
    for (const row of source) {
      const conflict = row.deletedAt === null ? activeTargetByGroup.get(row.eventGroupId) : undefined;
      if (conflict) {
        await tx.eventGroupSubscription.update({
          where: { id: conflict.id },
          data: {
            imageLicenseAgreementAccepted: conflict.imageLicenseAgreementAccepted || row.imageLicenseAgreementAccepted,
          },
        });
        await tx.eventSubscription.updateMany({
          where: { eventGroupSubscriptionId: row.id },
          data: { eventGroupSubscriptionId: conflict.id },
        });
        await tx.eventGroupSubscription.update({ where: { id: row.id }, data: { deletedAt: new Date() } });
      } else {
        await tx.eventGroupSubscription.update({ where: { id: row.id }, data: { personId: targetPersonId } });
        moved.push(row.id);
      }
    }
    return moved;
  }

  private async coalesceEventSubscriptions(
    tx: Prisma.TransactionClient,
    targetPersonId: string,
    sourcePersonId: string,
  ): Promise<string[]> {
    const source = await tx.eventSubscription.findMany({ where: { personId: sourcePersonId } });
    const target = await tx.eventSubscription.findMany({ where: { personId: targetPersonId } });
    const activeTargetByEvent = new Map(
      target.filter((row) => row.deletedAt === null).map((row) => [row.eventId, row] as const),
    );
    const moved: string[] = [];
    for (const row of source) {
      const conflict = row.deletedAt === null ? activeTargetByEvent.get(row.eventId) : undefined;
      if (conflict) {
        await tx.eventSubscription.update({
          where: { id: conflict.id },
          data: {
            imageLicenseAgreementAccepted: conflict.imageLicenseAgreementAccepted || row.imageLicenseAgreementAccepted,
          },
        });
        await tx.eventSubscription.update({ where: { id: row.id }, data: { deletedAt: new Date() } });
      } else {
        await tx.eventSubscription.update({ where: { id: row.id }, data: { personId: targetPersonId } });
        moved.push(row.id);
      }
    }
    return moved;
  }

  private async coalesceMajorEventSubscriptions(
    tx: Prisma.TransactionClient,
    targetPersonId: string,
    sourcePersonId: string,
  ): Promise<string[]> {
    const source = await tx.majorEventSubscription.findMany({ where: { personId: sourcePersonId } });
    const target = await tx.majorEventSubscription.findMany({ where: { personId: targetPersonId } });
    const activeTargetByMajorEvent = new Map(
      target.filter((row) => row.deletedAt === null).map((row) => [row.majorEventId, row] as const),
    );
    const moved: string[] = [];
    for (const row of source) {
      const conflict = row.deletedAt === null ? activeTargetByMajorEvent.get(row.majorEventId) : undefined;
      if (conflict) {
        const financialResolution = this.resolveMajorEventSubscriptionFinancialState(conflict, row);
        await tx.majorEventSubscription.update({
          where: { id: conflict.id },
          data: {
            ...financialResolution,
            desiredCourses: conflict.desiredCourses ?? row.desiredCourses,
            desiredLectures: conflict.desiredLectures ?? row.desiredLectures,
            desiredUncategorized: conflict.desiredUncategorized ?? row.desiredUncategorized,
            imageLicenseAgreementAccepted: conflict.imageLicenseAgreementAccepted || row.imageLicenseAgreementAccepted,
          },
        });
        await this.mergeMajorEventSubscriptionChildren(tx, conflict.id, row.id, targetPersonId);
        await tx.majorEventSubscription.update({ where: { id: row.id }, data: { deletedAt: new Date() } });
      } else {
        await tx.majorEventSubscription.update({ where: { id: row.id }, data: { personId: targetPersonId } });
        moved.push(row.id);
      }
    }
    return moved;
  }

  private async mergeMajorEventSubscriptionChildren(
    tx: Prisma.TransactionClient,
    targetSubscriptionId: string,
    sourceSubscriptionId: string,
    targetPersonId: string,
  ): Promise<void> {
    const [sourceSelections, targetSelections] = await Promise.all([
      tx.majorEventSubscriptionEventSelection.findMany({
        where: { subscriptionId: sourceSubscriptionId },
      }),
      tx.majorEventSubscriptionEventSelection.findMany({
        where: { subscriptionId: targetSubscriptionId, deletedAt: null },
        select: { eventId: true },
      }),
    ]);
    const activeTargetEventIds = new Set(targetSelections.map((selection) => selection.eventId));
    const archivedAt = new Date();
    for (const selection of sourceSelections) {
      if (selection.deletedAt === null && activeTargetEventIds.has(selection.eventId)) {
        await tx.majorEventSubscriptionEventSelection.update({
          where: { id: selection.id },
          data: { deletedAt: archivedAt },
        });
        continue;
      }
      await tx.majorEventSubscriptionEventSelection.update({
        where: { id: selection.id },
        data: { subscriptionId: targetSubscriptionId },
      });
    }

    await Promise.all([
      tx.majorEventReceipt.updateMany({
        where: { subscriptionId: sourceSubscriptionId },
        data: { subscriptionId: targetSubscriptionId, personId: targetPersonId },
      }),
      tx.majorEventReceiptValidationAction.updateMany({
        where: { subscriptionId: sourceSubscriptionId },
        data: { subscriptionId: targetSubscriptionId },
      }),
      tx.sportsTournamentParticipant.updateMany({
        where: { majorEventSubscriptionId: sourceSubscriptionId },
        data: { majorEventSubscriptionId: targetSubscriptionId },
      }),
    ]);
  }

  private mergeSubscriptionStatus(left: SubscriptionStatus, right: SubscriptionStatus): SubscriptionStatus {
    return this.subscriptionStatusRank(left) >= this.subscriptionStatusRank(right) ? left : right;
  }

  private resolveMajorEventSubscriptionFinancialState(
    target: {
      amountPaid: number | null;
      paymentDate: Date | null;
      paymentTier: string | null;
      subscriptionStatus: SubscriptionStatus;
      receiptRejectionReason?: string | null;
      receiptValidatedAt?: Date | null;
      receiptValidatedBy?: string | null;
    },
    source: {
      amountPaid: number | null;
      paymentDate: Date | null;
      paymentTier: string | null;
      subscriptionStatus: SubscriptionStatus;
      receiptRejectionReason?: string | null;
      receiptValidatedAt?: Date | null;
      receiptValidatedBy?: string | null;
    },
  ) {
    const sameFinancialTuple = this.sameFinancialTuple(target, source);
    const bothConfirmed =
      target.subscriptionStatus === SubscriptionStatus.CONFIRMED &&
      source.subscriptionStatus === SubscriptionStatus.CONFIRMED;
    const sameStatus = target.subscriptionStatus === source.subscriptionStatus;
    if (!sameFinancialTuple && (bothConfirmed || sameStatus)) {
      throw new ConflictException(
        'Cannot merge major-event subscriptions with conflicting payment tuples at the same status.',
      );
    }

    // A status winner owns the entire payment tuple. This prevents a
    // confirmed status from being paired with the other row's expected price.
    const winner =
      this.subscriptionStatusRank(source.subscriptionStatus) > this.subscriptionStatusRank(target.subscriptionStatus)
        ? source
        : target;

    return {
      amountPaid: winner.amountPaid,
      paymentDate: winner.paymentDate,
      paymentTier: winner.paymentTier,
      subscriptionStatus: this.mergeSubscriptionStatus(target.subscriptionStatus, source.subscriptionStatus),
      receiptRejectionReason: winner.receiptRejectionReason ?? null,
      receiptValidatedAt: winner.receiptValidatedAt ?? source.receiptValidatedAt ?? null,
      receiptValidatedBy: winner.receiptValidatedBy ?? source.receiptValidatedBy ?? null,
    };
  }

  private sameFinancialTuple(
    left: { amountPaid: number | null; paymentDate: Date | null; paymentTier: string | null },
    right: { amountPaid: number | null; paymentDate: Date | null; paymentTier: string | null },
  ): boolean {
    return (
      left.amountPaid === right.amountPaid &&
      left.paymentTier === right.paymentTier &&
      left.paymentDate?.getTime() === right.paymentDate?.getTime()
    );
  }

  private subscriptionStatusRank(status: SubscriptionStatus): number {
    const rank: Record<SubscriptionStatus, number> = {
      WAITING_RECEIPT_UPLOAD: 1,
      RECEIPT_UNDER_REVIEW: 2,
      REJECTED_INVALID_RECEIPT: 0,
      REJECTED_NO_SLOTS: 0,
      REJECTED_SCHEDULE_CONFLICT: 0,
      REJECTED_GENERIC: 0,
      CONFIRMED: 3,
      CANCELED: 0,
    };
    return rank[status];
  }

  private async recordFailure(
    input: NormalizedAccountMergeNotification,
    actorId: string | null,
    error: unknown,
  ): Promise<void> {
    const errorMessage = error instanceof Error ? error.message : 'Unknown account merge error.';

    const existing = await this.prisma.externalAccountMergeOperation.findUnique({
      where: { eventId: input.eventId },
      select: { status: true },
    });
    if (existing?.status === 'APPLIED') {
      return;
    }

    await this.prisma.externalAccountMergeOperation.upsert({
      where: { eventId: input.eventId },
      create: {
        eventId: input.eventId,
        type: input.type,
        oldUserId: input.oldUserId,
        newUserId: input.newUserId,
        occurredAt: input.occurredAt,
        status: 'FAILED',
        requestPayload: input.requestPayload,
        errorMessage,
        createdById: actorId ?? undefined,
        updatedById: actorId ?? undefined,
      },
      update: {
        status: 'FAILED',
        requestPayload: input.requestPayload,
        errorMessage,
        attemptCount: { increment: 1 },
        updatedById: actorId ?? undefined,
      },
    });
  }

  private accountMergeAuditActor(actorId: string | null) {
    return {
      id: actorId,
      name: actorId ?? 'Serviço de unificação de contas',
      type: AuditLogActorType.SERVICE,
    };
  }

  private ensureSameEvent(
    existing: {
      type: string;
      oldUserId: string;
      newUserId: string;
    },
    input: NormalizedAccountMergeNotification,
  ): void {
    if (
      existing.type !== input.type ||
      existing.oldUserId !== input.oldUserId ||
      existing.newUserId !== input.newUserId
    ) {
      throw new ConflictException(`Event ${input.eventId} was already registered with different account merge data.`);
    }
  }

  private normalizeNotification(body: AccountMergeNotificationDto): NormalizedAccountMergeNotification {
    const eventId = this.readRequiredString(body.eventId, 'eventId');
    const type = this.readRequiredString(body.type, 'type');
    if (type !== 'account.merged') {
      throw new BadRequestException('type must be account.merged.');
    }

    const oldUserId = this.readRequiredString(body.oldUserId, 'oldUserId');
    const newUserId = this.readRequiredString(body.newUserId, 'newUserId');
    if (oldUserId === newUserId) {
      throw new BadRequestException('oldUserId and newUserId must be distinct.');
    }

    const occurredAtValue = this.readRequiredString(body.occurredAt, 'occurredAt');
    const occurredAt = parseISO(occurredAtValue);
    if (!isValid(occurredAt)) {
      throw new BadRequestException('occurredAt must be a valid ISO date.');
    }

    return {
      eventId,
      type,
      oldUserId,
      newUserId,
      occurredAt,
      requestPayload: {
        eventId,
        type,
        oldUserId,
        newUserId,
        occurredAt: occurredAtValue,
      },
    };
  }

  private toAcknowledgement(input: NormalizedAccountMergeNotification): AccountMergeAcknowledgementDto {
    return {
      eventId: input.eventId,
      type: input.type,
      oldUserId: input.oldUserId,
      newUserId: input.newUserId,
      status: 'success',
    };
  }

  private toPersonSnapshot(person: People): PersonSnapshot {
    return {
      name: person.name,
      email: person.email,
      secondaryEmails: person.secondaryEmails,
      identityDocument: person.identityDocument,
      academicId: person.academicId,
      userId: person.userId,
      externalRef: person.externalRef,
      mergedIntoId: person.mergedIntoId,
      deletedAt: person.deletedAt ? person.deletedAt.toISOString() : null,
    };
  }

  private mergeSecondaryEmails(targetPerson: People, sourcePerson: People) {
    const emails = new Set(
      targetPerson.secondaryEmails
        .map((email) => this.normalizeEmail(email))
        .filter((email): email is string => email !== null),
    );
    const nextSecondaryEmails = [...targetPerson.secondaryEmails];

    for (const email of [targetPerson.email, sourcePerson.email]) {
      const normalizedEmail = this.normalizeEmail(email);
      if (!email || !normalizedEmail || emails.has(normalizedEmail)) {
        continue;
      }

      if (this.normalizeEmail(targetPerson.email) === normalizedEmail) {
        continue;
      }

      nextSecondaryEmails.push(email);
      emails.add(normalizedEmail);
    }

    return nextSecondaryEmails;
  }

  private normalizeEmail(email?: string | null): string | null {
    const normalized = email?.trim().toLowerCase();
    return normalized || null;
  }

  private toKeycloakExternalRef(userId: string): string {
    return `kc:${userId}`;
  }

  private readRequiredString(value: unknown, fieldName: string): string {
    if (typeof value !== 'string' || !value.trim()) {
      throw new BadRequestException(`${fieldName} must be a non-empty string.`);
    }

    return value.trim();
  }

  private normalizeUserIds(rawUserIds: unknown): string[] {
    if (!Array.isArray(rawUserIds)) {
      throw new BadRequestException('userIds must be an array.');
    }
    if (rawUserIds.length > MAX_ACCOUNT_MERGE_SCORE_CANDIDATES) {
      throw new BadRequestException(
        `Envie no máximo ${MAX_ACCOUNT_MERGE_SCORE_CANDIDATES} candidatos para pontuação de contas.`,
      );
    }

    const userIds = new Set<string>();
    for (const rawUserId of rawUserIds) {
      if (typeof rawUserId !== 'string' || !rawUserId.trim()) {
        throw new BadRequestException('userIds must contain only non-empty strings.');
      }

      userIds.add(rawUserId.trim());
    }

    return [...userIds];
  }
}
