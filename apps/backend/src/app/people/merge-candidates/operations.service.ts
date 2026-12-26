import { MergeCandidateMergeInput } from '@cacic-fct/shared-data-types';
import { ConflictException, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  AuditLogActorType,
  AuditLogEntityType,
  AuditLogOperation,
  EventManagerPermissionArchiveReason,
  Prisma,
} from '@prisma/client';
import { Permission } from '@cacic-fct/shared-permissions';
import { ANONYMOUS_AUDIENCE, audienceContext } from '../../audiences/audience-context';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { type AuditActor } from '../../audit-log/audit-log.types';
import { CertificateIssuingService } from '../../certificate/certificate-issuing.service';
import { PrismaService } from '../../prisma/prisma.service';
import { stalePendingMergeCandidateWhere } from './merge-candidate-filters';
import { collectCpfMatches, collectEmailMatches, collectNameMatches } from './operations/matching';
import { buildTargetMigrationData, normalizeMigrateFields } from './operations/migration';
import { toAttendanceCreateData } from './operations/attendance';
import { moveRelations } from './operations/relations';
import { restoreAudienceInvitations } from './operations/audience-invitations';
import { restoreManualRecipients } from './operations/certificate-manual-recipients';
import { restoreTicketPersonRelations } from '../../tickets/ticket-merge-relations';
import { parseMovedRelations, parsePersonSnapshot, toPersonSnapshot, toPersonUpdateData } from './operations/snapshots';
import { type CandidateMatch } from './operations/types';

@Injectable()
export class MergeCandidateOperationsService {
  private readonly logger = new Logger(MergeCandidateOperationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly certificateIssuingService: CertificateIssuingService,
    private readonly auditLog: AuditLogService,
  ) {}

  async scanMergeCandidates(actorId: string | null): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        const staleResult = await tx.mergeCandidate.updateMany({
          where: stalePendingMergeCandidateWhere,
          data: {
            status: 'STALE',
            updatedById: actorId ?? undefined,
          },
        });

        const people = await tx.people.findMany({
          where: {
            deletedAt: null,
            mergedIntoId: null,
          },
          select: {
            id: true,
            name: true,
            email: true,
            identityDocument: true,
          },
          orderBy: {
            id: 'asc',
          },
        });

        const matches = new Map<string, CandidateMatch>();
        collectCpfMatches(people, matches);
        collectEmailMatches(people, matches);
        collectNameMatches(people, matches);

        if (matches.size === 0) {
          await this.recordScan(tx, actorId, staleResult.count, 0);
          return staleResult.count;
        }

        const pairKeys = [...matches.keys()];
        const existingCandidates = await tx.mergeCandidate.findMany({
          where: {
            pairKey: {
              in: pairKeys,
            },
          },
          select: {
            id: true,
            pairKey: true,
            status: true,
          },
        });

        const existingByPairKey = new Map(existingCandidates.map((candidate) => [candidate.pairKey, candidate]));

        let touchedCandidates = 0;

        for (const match of matches.values()) {
          const existingCandidate = existingByPairKey.get(match.pairKey);
          if (!existingCandidate) {
            await tx.mergeCandidate.create({
              data: {
                personAId: match.personAId,
                personBId: match.personBId,
                pairKey: match.pairKey,
                score: match.score,
                matchMethod: match.method,
                matchValue: match.matchValue,
                status: 'PENDING',
                createdById: actorId ?? undefined,
              },
            });
            touchedCandidates += 1;
            continue;
          }

          if (existingCandidate.status !== 'PENDING' && existingCandidate.status !== 'STALE') {
            continue;
          }

          await tx.mergeCandidate.update({
            where: {
              id: existingCandidate.id,
            },
            data: {
              personAId: match.personAId,
              personBId: match.personBId,
              score: match.score,
              matchMethod: match.method,
              matchValue: match.matchValue,
              status: 'PENDING',
              updatedById: actorId ?? undefined,
            },
          });
          touchedCandidates += 1;
        }

        await this.recordScan(tx, actorId, staleResult.count, touchedCandidates);
        return touchedCandidates + staleResult.count;
      },
      { timeout: 60_000 },
    );
  }

  private async recordScan(tx: Prisma.TransactionClient, actorId: string | null, stale: number, matched: number) {
    await this.auditLog.record(
      {
        entityType: AuditLogEntityType.SYSTEM,
        entityId: 'merge-candidate-scan',
        operation: AuditLogOperation.SUBMIT,
        actor: actorId
          ? { id: actorId, name: actorId, type: AuditLogActorType.USER }
          : { name: 'Verificação de duplicidades', type: AuditLogActorType.SYSTEM },
        scope: { permission: Permission.MergeCandidate.Scan },
        summary: 'Verificação de possíveis cadastros duplicados concluída.',
        metadata: { staleCandidates: stale, matchedCandidates: matched },
        force: true,
        squashWindowMs: 0,
      },
      tx,
    );
  }

  async mergeCandidatePeople(input: MergeCandidateMergeInput, actorId: string | null) {
    const migrateFields = normalizeMigrateFields(input.migrateFields);

    const mergeResult = await this.runAsSystem(() =>
      this.prisma.$transaction(async (tx) => {
        const candidate = await tx.mergeCandidate.findUnique({
          where: {
            id: input.candidateId,
          },
          include: {
            personA: true,
            personB: true,
          },
        });

        if (!candidate) {
          throw new NotFoundException(`Merge candidate ${input.candidateId} was not found.`);
        }

        if (candidate.status !== 'PENDING') {
          throw new ConflictException(`Merge candidate ${candidate.id} is not pending anymore.`);
        }

        if (input.targetPersonId !== candidate.personAId && input.targetPersonId !== candidate.personBId) {
          throw new UnprocessableEntityException('The selected target person does not belong to this merge candidate.');
        }

        const sourcePersonId = input.targetPersonId === candidate.personAId ? candidate.personBId : candidate.personAId;

        const [targetPerson, sourcePerson] = await Promise.all([
          tx.people.findUnique({
            where: { id: input.targetPersonId },
          }),
          tx.people.findUnique({
            where: { id: sourcePersonId },
          }),
        ]);

        if (!targetPerson) {
          throw new NotFoundException(`Target person ${input.targetPersonId} was not found.`);
        }

        if (!sourcePerson) {
          throw new NotFoundException(`Source person ${sourcePersonId} was not found.`);
        }

        if (targetPerson.deletedAt || targetPerson.mergedIntoId) {
          throw new ConflictException(`Target person ${targetPerson.id} is not available for merge.`);
        }

        if (sourcePerson.deletedAt || sourcePerson.mergedIntoId) {
          throw new ConflictException(`Source person ${sourcePerson.id} is not available for merge.`);
        }

        const targetSnapshot = toPersonSnapshot(targetPerson);
        const sourceSnapshot = toPersonSnapshot(sourcePerson);
        const targetMigrationData = buildTargetMigrationData(migrateFields, targetPerson, sourcePerson);

        const movedRelations = await moveRelations(tx, targetPerson.id, sourcePerson.id, actorId);

        await tx.people.update({
          where: {
            id: sourcePerson.id,
          },
          data: {
            mergedIntoId: targetPerson.id,
            deletedAt: new Date(),
            updatedById: actorId ?? undefined,
          },
        });

        if (Object.keys(targetMigrationData).length > 0) {
          await tx.people.update({
            where: {
              id: targetPerson.id,
            },
            data: {
              ...targetMigrationData,
              updatedById: actorId ?? undefined,
            },
          });
        }

        const operation = await tx.peopleMergeOperation.create({
          data: {
            targetPersonId: targetPerson.id,
            sourcePersonId: sourcePerson.id,
            mergeCandidateId: candidate.id,
            migratedFields: migrateFields,
            targetSnapshot,
            sourceSnapshot,
            movedRelations,
            createdById: actorId ?? undefined,
          },
        });

        const updatedCandidate = await tx.mergeCandidate.update({
          where: {
            id: candidate.id,
          },
          data: {
            status: 'MERGED',
            resolvedById: actorId ?? undefined,
            updatedById: actorId ?? undefined,
          },
          include: {
            personA: true,
            personB: true,
          },
        });

        await this.auditLog.record(
          {
            entityType: AuditLogEntityType.MERGE_CANDIDATE,
            entityId: candidate.id,
            entityLabel: `${sourcePerson.name} → ${targetPerson.name}`,
            operation: AuditLogOperation.MERGE,
            force: true,
            actor: await this.resolveAuditActor(actorId, tx),
            before: { status: candidate.status },
            after: { status: updatedCandidate.status },
            metadata: {
              mergeOperationId: operation.id,
              sourcePersonId: sourcePerson.id,
              targetPersonId: targetPerson.id,
              migratedFields: migrateFields,
            },
            scope: { permission: Permission.MergeCandidate.Merge },
            summary: 'Pessoas unificadas e vínculos transferidos.',
          },
          tx,
        );

        this.logger.log(
          `Merged people for candidate=${candidate.id}, target=${targetPerson.id}, source=${sourcePerson.id}, fields=${migrateFields.join(',') || '(none)'}, actor=${actorId ?? 'system'}.`,
        );

        return updatedCandidate;
      }),
    );

    await this.runAsSystem(() =>
      this.refreshCertificatesAfterMerge(
        input.targetPersonId,
        mergeResult.personAId === input.targetPersonId ? mergeResult.personBId : mergeResult.personAId,
        actorId,
      ),
    );

    return mergeResult;
  }

  async undoMergeCandidatePeople(candidateId: string, actorId: string | null) {
    return this.runAsSystem(() =>
      this.prisma.$transaction(async (tx) => {
        const candidate = await tx.mergeCandidate.findUnique({
          where: {
            id: candidateId,
          },
        });

        if (!candidate) {
          throw new NotFoundException(`Merge candidate ${candidateId} was not found.`);
        }

        const operation = await tx.peopleMergeOperation.findFirst({
          where: {
            mergeCandidateId: candidateId,
            status: 'APPLIED',
          },
          orderBy: {
            createdAt: 'desc',
          },
        });

        if (!operation) {
          throw new NotFoundException(`No applied merge operation was found for merge candidate ${candidateId}.`);
        }

        const targetSnapshot = parsePersonSnapshot(operation.targetSnapshot, 'targetSnapshot');
        const sourceSnapshot = parsePersonSnapshot(operation.sourceSnapshot, 'sourceSnapshot');
        const movedRelations = parseMovedRelations(operation.movedRelations);

        const [targetPerson, sourcePerson] = await Promise.all([
          tx.people.findUnique({ where: { id: operation.targetPersonId } }),
          tx.people.findUnique({ where: { id: operation.sourcePersonId } }),
        ]);

        if (!targetPerson || !sourcePerson) {
          throw new NotFoundException(`Merge operation ${operation.id} references missing people.`);
        }

        if (sourcePerson.mergedIntoId !== targetPerson.id) {
          throw new ConflictException(`Source person ${sourcePerson.id} is not merged into target ${targetPerson.id}.`);
        }
        if (targetPerson.mergedIntoId) {
          throw new ConflictException('Desfaça primeiro a unificação posterior da pessoa de destino.');
        }

        if (movedRelations.movedEventSubscriptionIds.length > 0) {
          await tx.eventSubscription.updateMany({
            where: {
              id: {
                in: movedRelations.movedEventSubscriptionIds,
              },
              personId: targetPerson.id,
            },
            data: {
              personId: sourcePerson.id,
            },
          });
        }

        if (movedRelations.movedEventInterestIds?.length) {
          await tx.eventInterest.updateMany({
            where: { id: { in: movedRelations.movedEventInterestIds }, personId: targetPerson.id },
            data: { personId: sourcePerson.id },
          });
        }

        if (movedRelations.retiredEventInterestIds?.length) {
          await tx.eventInterest.updateMany({
            where: { id: { in: movedRelations.retiredEventInterestIds }, personId: sourcePerson.id },
            data: { deletedAt: null },
          });
        }

        if (movedRelations.movedEventGroupSubscriptionIds.length > 0) {
          await tx.eventGroupSubscription.updateMany({
            where: {
              id: {
                in: movedRelations.movedEventGroupSubscriptionIds,
              },
              personId: targetPerson.id,
            },
            data: {
              personId: sourcePerson.id,
            },
          });
        }

        if (movedRelations.movedCancellationEventIds?.length) {
          const restored = await tx.eventCancellationParticipant.updateMany({
            where: { personId: targetPerson.id, eventId: { in: movedRelations.movedCancellationEventIds } },
            data: { personId: sourcePerson.id },
          });
          if (restored.count !== movedRelations.movedCancellationEventIds.length) {
            throw new ConflictException('As participações em atividades canceladas mudaram após a unificação.');
          }
        }

        if (movedRelations.movedMajorEventSubscriptionIds.length > 0) {
          await tx.majorEventSubscription.updateMany({
            where: {
              id: {
                in: movedRelations.movedMajorEventSubscriptionIds,
              },
              personId: targetPerson.id,
            },
            data: {
              personId: sourcePerson.id,
            },
          });
        }

        if (movedRelations.movedAudienceInvitationSnapshots.length > 0) {
          await restoreAudienceInvitations(
            tx,
            movedRelations.movedAudienceInvitationSnapshots,
            sourcePerson.id,
            targetPerson.id,
          );
        }

        if (movedRelations.insertedAttendanceEventIds.length > 0) {
          await tx.eventAttendance.deleteMany({
            where: {
              personId: targetPerson.id,
              eventId: {
                in: movedRelations.insertedAttendanceEventIds,
              },
            },
          });
        }

        if (movedRelations.insertedLectureEventIds.length > 0) {
          await tx.eventLecturer.deleteMany({
            where: {
              personId: targetPerson.id,
              eventId: {
                in: movedRelations.insertedLectureEventIds,
              },
            },
          });
        }

        if (movedRelations.sourceAttendances.length > 0) {
          await tx.eventAttendance.createMany({
            data: movedRelations.sourceAttendances.map((attendance) =>
              toAttendanceCreateData(sourcePerson.id, attendance),
            ),
            skipDuplicates: true,
          });
        }

        if (movedRelations.sourceLectures.length > 0) {
          await tx.eventLecturer.createMany({
            data: movedRelations.sourceLectures.map((lecture) => ({
              personId: sourcePerson.id,
              eventId: lecture.eventId,
              createdAt: new Date(lecture.createdAt),
              createdById: lecture.createdById,
            })),
            skipDuplicates: true,
          });
        }

        if (movedRelations.roleAssignmentSnapshots.length > 0) {
          for (const snapshot of movedRelations.roleAssignmentSnapshots) {
            await tx.eventManagerRoleAssignment.update({
              where: { id: snapshot.id },
              data: {
                personId: snapshot.personId,
                validFrom: snapshot.validFrom ? new Date(snapshot.validFrom) : null,
                validUntil: snapshot.validUntil ? new Date(snapshot.validUntil) : null,
                unlimited: snapshot.unlimited,
                archivedAt: snapshot.archivedAt ? new Date(snapshot.archivedAt) : null,
                archivedReason: snapshot.archivedReason as EventManagerPermissionArchiveReason | null,
              },
            });
          }
          for (const snapshot of movedRelations.roleAssignmentScopeSnapshots) {
            await tx.eventManagerRoleAssignmentScope.update({
              where: { id: snapshot.id },
              data: {
                assignmentId: snapshot.assignmentId,
                validFrom: snapshot.validFrom ? new Date(snapshot.validFrom) : null,
                validUntil: snapshot.validUntil ? new Date(snapshot.validUntil) : null,
                unlimited: snapshot.unlimited,
                archivedAt: snapshot.archivedAt ? new Date(snapshot.archivedAt) : null,
                archivedReason: snapshot.archivedReason as EventManagerPermissionArchiveReason | null,
              },
            });
          }
        } else {
          if (movedRelations.movedRoleAssignmentIds.length > 0) {
            await tx.eventManagerRoleAssignment.updateMany({
              where: { id: { in: movedRelations.movedRoleAssignmentIds } },
              data: { personId: sourcePerson.id },
            });
          }
          if (movedRelations.archivedRoleAssignmentIds.length > 0) {
            await tx.eventManagerRoleAssignment.updateMany({
              where: { id: { in: movedRelations.archivedRoleAssignmentIds } },
              data: { archivedAt: null, archivedReason: null },
            });
          }
        }

        if (movedRelations.sportsTeamRepresentativeSnapshots.length > 0) {
          const snapshotsById = new Map(
            movedRelations.sportsTeamRepresentativeSnapshots.map((snapshot) => [snapshot.id, snapshot]),
          );
          for (const representativeId of movedRelations.movedSportsTeamRepresentativeIds) {
            const snapshot = snapshotsById.get(representativeId);
            if (!snapshot) {
              throw new ConflictException(`Missing sports representative snapshot for ${representativeId}.`);
            }
            const restored = await tx.sportsTeamRepresentative.updateMany({
              where: { id: representativeId, personId: targetPerson.id },
              data: { personId: sourcePerson.id },
            });
            if (restored.count !== 1) {
              throw new ConflictException(`Sports representative ${representativeId} changed after the merge.`);
            }
          }
          for (const representativeId of movedRelations.revokedSportsTeamRepresentativeIds) {
            const snapshot = snapshotsById.get(representativeId);
            if (!snapshot) {
              throw new ConflictException(`Missing sports representative snapshot for ${representativeId}.`);
            }
            if (!snapshot.mergeRevokedAt) {
              throw new ConflictException(`Sports representative ${representativeId} has no merge state guard.`);
            }
            if (!snapshot.mergeTargetRepresentativeId) {
              throw new ConflictException(`Sports representative ${representativeId} has no coalesced target guard.`);
            }
            const targetRepresentative = await tx.sportsTeamRepresentative.findUnique({
              where: { id: snapshot.mergeTargetRepresentativeId },
              select: { personId: true, active: true, revokedAt: true },
            });
            if (
              !targetRepresentative ||
              targetRepresentative.personId !== targetPerson.id ||
              !targetRepresentative.active ||
              targetRepresentative.revokedAt !== null
            ) {
              throw new ConflictException(
                `The target sports representative ${snapshot.mergeTargetRepresentativeId} changed after the merge.`,
              );
            }
            const restored = await tx.sportsTeamRepresentative.updateMany({
              where: {
                id: representativeId,
                personId: snapshot.personId,
                active: false,
                revokedAt: new Date(snapshot.mergeRevokedAt),
                revokedById: snapshot.mergeRevokedById,
              },
              data: {
                active: snapshot.active,
                assignedAt: new Date(snapshot.assignedAt),
                assignedById: snapshot.assignedById,
                revokedAt: snapshot.revokedAt ? new Date(snapshot.revokedAt) : null,
                revokedById: snapshot.revokedById,
                createdAt: new Date(snapshot.createdAt),
              },
            });
            if (restored.count !== 1) {
              throw new ConflictException(`Sports representative ${representativeId} changed after the merge.`);
            }
          }
        }

        if (movedRelations.sportsTournamentParticipantSnapshots.length > 0) {
          const participantSnapshotsById = new Map(
            movedRelations.sportsTournamentParticipantSnapshots.map((snapshot) => [snapshot.id, snapshot]),
          );
          for (const participantId of movedRelations.movedSportsTournamentParticipantIds) {
            if (!participantSnapshotsById.has(participantId)) {
              throw new ConflictException(`Missing sports participant snapshot for ${participantId}.`);
            }
            const restored = await tx.sportsTournamentParticipant.updateMany({
              where: { id: participantId, personId: targetPerson.id },
              data: { personId: sourcePerson.id },
            });
            if (restored.count !== 1) {
              throw new ConflictException(`Sports participant ${participantId} changed after the merge.`);
            }
          }
        }

        if (movedRelations.sportsOfficialAssignmentSnapshots.length > 0) {
          const assignmentSnapshotsById = new Map(
            movedRelations.sportsOfficialAssignmentSnapshots.map((snapshot) => [snapshot.id, snapshot]),
          );
          for (const assignmentId of movedRelations.movedSportsOfficialAssignmentIds) {
            if (!assignmentSnapshotsById.has(assignmentId)) {
              throw new ConflictException(`Missing sports official assignment snapshot for ${assignmentId}.`);
            }
            const restored = await tx.sportsOfficialAssignment.updateMany({
              where: { id: assignmentId, personId: targetPerson.id },
              data: { personId: sourcePerson.id },
            });
            if (restored.count !== 1) {
              throw new ConflictException(`Sports official assignment ${assignmentId} changed after the merge.`);
            }
          }
        }
        if (movedRelations.permissionGroupMembershipSnapshots.length > 0) {
          for (const snapshot of movedRelations.permissionGroupMembershipSnapshots) {
            await tx.eventManagerPermissionGroupMember.update({
              where: { id: snapshot.id },
              data: {
                personId: snapshot.personId,
                validFrom: snapshot.validFrom ? new Date(snapshot.validFrom) : null,
                validUntil: snapshot.validUntil ? new Date(snapshot.validUntil) : null,
                unlimited: snapshot.unlimited,
                archivedAt: snapshot.archivedAt ? new Date(snapshot.archivedAt) : null,
                archivedReason: snapshot.archivedReason as EventManagerPermissionArchiveReason | null,
              },
            });
          }
        } else {
          if (movedRelations.movedPermissionGroupMembershipIds.length > 0) {
            await tx.eventManagerPermissionGroupMember.updateMany({
              where: { id: { in: movedRelations.movedPermissionGroupMembershipIds } },
              data: { personId: sourcePerson.id },
            });
          }
          if (movedRelations.archivedPermissionGroupMembershipIds.length > 0) {
            await tx.eventManagerPermissionGroupMember.updateMany({
              where: { id: { in: movedRelations.archivedPermissionGroupMembershipIds } },
              data: { archivedAt: null, archivedReason: null },
            });
          }
        }

        if (movedRelations.manualRecipients) {
          await restoreManualRecipients(tx, sourcePerson.id, targetPerson.id, movedRelations.manualRecipients);
        }
        if (movedRelations.ticketRelations) {
          await restoreTicketPersonRelations(tx, movedRelations.ticketRelations, actorId);
        }

        await tx.people.update({
          where: {
            id: targetPerson.id,
          },
          data: {
            ...toPersonUpdateData(targetSnapshot),
            updatedById: actorId ?? undefined,
          },
        });

        await tx.people.update({
          where: {
            id: sourcePerson.id,
          },
          data: {
            ...toPersonUpdateData(sourceSnapshot),
            updatedById: actorId ?? undefined,
          },
        });

        await tx.peopleMergeOperation.update({
          where: {
            id: operation.id,
          },
          data: {
            status: 'ROLLED_BACK',
            rolledBackAt: new Date(),
            rolledBackById: actorId ?? undefined,
          },
        });

        const updatedCandidate = await tx.mergeCandidate.update({
          where: {
            id: candidate.id,
          },
          data: {
            status: 'PENDING',
            resolvedById: null,
            updatedById: actorId ?? undefined,
          },
          include: {
            personA: true,
            personB: true,
          },
        });

        await this.auditLog.record(
          {
            entityType: AuditLogEntityType.MERGE_CANDIDATE,
            entityId: candidate.id,
            entityLabel: `${sourcePerson.name} → ${targetPerson.name}`,
            operation: AuditLogOperation.UNDO,
            force: true,
            actor: await this.resolveAuditActor(actorId, tx),
            before: { status: candidate.status },
            after: { status: updatedCandidate.status },
            metadata: {
              mergeOperationId: operation.id,
              sourcePersonId: sourcePerson.id,
              targetPersonId: targetPerson.id,
            },
            scope: { permission: Permission.MergeCandidate.Undo },
            summary: 'Unificação de pessoas desfeita e vínculos restaurados.',
          },
          tx,
        );

        this.logger.warn(
          `Rolled back merge operation=${operation.id}, candidate=${candidate.id}, target=${targetPerson.id}, source=${sourcePerson.id}, actor=${actorId ?? 'system'}.`,
        );

        return updatedCandidate;
      }),
    );
  }

  private async resolveAuditActor(
    actorId: string | null,
    tx: Prisma.TransactionClient,
  ): Promise<AuditActor | undefined> {
    if (!actorId) {
      return undefined;
    }
    const user = await tx.user.findUnique({
      where: { id: actorId },
      select: { name: true, email: true },
    });
    return {
      id: actorId,
      name: user?.name ?? actorId,
      email: user?.email ?? null,
      type: AuditLogActorType.USER,
    };
  }

  private async refreshCertificatesAfterMerge(
    targetPersonId: string,
    sourcePersonId: string,
    actorId: string | null,
  ): Promise<void> {
    try {
      await this.certificateIssuingService.refreshIssuedCertificatesAfterPeopleMerge(
        targetPersonId,
        sourcePersonId,
        actorId ?? undefined,
      );
    } catch (error) {
      this.logger.error(
        `Failed to refresh certificates after people merge target=${targetPersonId}, source=${sourcePersonId}.`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private runAsSystem<T>(operation: () => Promise<T>): Promise<T> {
    return audienceContext.run({ ...ANONYMOUS_AUDIENCE, bypass: true }, operation);
  }
}
