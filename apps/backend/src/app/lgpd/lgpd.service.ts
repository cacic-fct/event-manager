import { lockPersonalMcpUsers } from '../mcp/mcp-admin-advisory-lock.service';
import { lockMcpJobAttribution } from '../audit-log/mcp-job-attribution';
import { anonymizeTicketingData, collectTicketingData } from './lgpd-ticketing';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TypesenseSearchService } from '../search/typesense-search.service';
import { S3Service } from '../s3/s3.service';
import { REMOVED_PRIZE_DRAW_PARTICIPANT_LABEL } from '../prize-draw/prize-draw-name';
import {
  anonymizeAuditEntries,
  buildAnonymizedAuditSubjectId,
  synchronizeAnonymizedAuditEntries,
} from './lgpd-audit-anonymization';
import { resolveDataSubject } from './lgpd-data-subject';
import { anonymizeEventDrafts, buildEventDraftSubjectWhere } from './lgpd-event-drafts';
import { mapPersonForExport, selectManyForExport } from './lgpd-export-mappers';
import { anonymizeOfflineAttendanceSubmissions } from './lgpd-offline-submissions';
import { findReceiptObjectKeys } from './lgpd-receipts';
import { LgpdStorageCleanupService } from './lgpd-storage-cleanup.service';
import { suppressErasedImportPeople } from './lgpd-import-suppression';
import {
  LGPD_MCP_USER_SETTINGS_SELECT,
  LGPD_MCP_USER_COMMAND_SELECT,
  LGPD_MCP_OPERATION_DELEGATION_SELECT,
  LGPD_MCP_COMMAND_SELECT,
  LGPD_MCP_ADMIN_DELEGATION_SELECT,
  LGPD_MCP_ADMIN_PROPOSAL_SELECT,
  LGPD_MCP_ADMIN_OPERATION_LOG_SELECT,
  LGPD_ACCOUNT_USER_MERGE_SELECT,
  LGPD_ACCOUNT_USER_SELECT,
  LGPD_CERTIFICATE_SELECT,
  LGPD_EVENT_ATTENDANCE_SELECT,
  LGPD_EVENT_CANCELLATION_SELECT,
  LGPD_EVENT_DRAFT_SELECT,
  LGPD_EVENT_GROUP_SUBSCRIPTION_SELECT,
  LGPD_EVENT_INTEREST_SELECT,
  LGPD_EVENT_LECTURER_SELECT,
  LGPD_LECTURER_PROFILE_SELECT,
  LGPD_EVENT_SUBSCRIPTION_SELECT,
  LGPD_EXTERNAL_ACCOUNT_MERGE_OPERATION_SELECT,
  LGPD_MAJOR_EVENT_RECEIPT_SELECT,
  LGPD_MAJOR_EVENT_SUBSCRIPTION_SELECT,
  LGPD_PEOPLE_MERGE_OPERATION_SELECT,
  LGPD_PRIZE_DRAW_FROZEN_ENTRY_SELECT,
  LGPD_PRIZE_DRAW_EXCLUSION_SELECT,
  LGPD_PRIZE_DRAW_MANUAL_ENTRY_SELECT,
  LGPD_PRIZE_DRAW_SPIN_ENTRY_SELECT,
  LGPD_PRIZE_DRAW_WIN_SELECT,
  type LgpdCategoryData,
} from './lgpd-records';

@Injectable()
export class LgpdService {
  private readonly logger = new Logger(LgpdService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly s3: S3Service,
    private readonly typesenseSearch: TypesenseSearchService,
    @Optional() private readonly storageCleanup?: LgpdStorageCleanupService,
  ) {}

  async collectUserData(input: { userId: string; email?: string }): Promise<Record<string, LgpdCategoryData>> {
    const dataSubject = await resolveDataSubject(this.prisma, input);
    const { people, personIds, userIds } = dataSubject;
    const eventDraftWhere = buildEventDraftSubjectWhere(dataSubject);

    const userWhere = { OR: [{ oldUserId: { in: userIds } }, { newUserId: { in: userIds } }] };
    const [
      mcpUserSettings,
      mcpUserCommands,
      mcpOperationDelegations,
      mcpCommands,
      mcpDelegations,
      mcpProposals,
      mcpOperationLogs,
      lecturerProfiles,
      accountUsers,
      accountUserMerges,
      externalAccountMergeOperations,
      eventSubscriptions,
      eventCancellations,
      eventInterests,
      eventGroupSubscriptions,
      majorEventSubscriptions,
      attendances,
      lectures,
      certificates,
      majorEventReceipts,
      mergeOperations,
      eventDrafts,
      prizeDrawManualEntriesForExport,
      prizeDrawExclusionsForExport,
      prizeDrawFrozenEntriesForExport,
      prizeDrawSpinEntriesForExport,
      prizeDrawWinsForExport,
    ] = await Promise.all([
      this.prisma.mcpUserSettings.findMany({
        where: { userId: { in: userIds } },
        select: LGPD_MCP_USER_SETTINGS_SELECT,
      }),
      this.prisma.mcpUserCommand.findMany({
        where: { userId: { in: userIds } },
        select: LGPD_MCP_USER_COMMAND_SELECT,
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.mcpAdminOperationDelegation.findMany({
        where: { userId: { in: userIds } },
        select: LGPD_MCP_OPERATION_DELEGATION_SELECT,
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.mcpAdminCommand.findMany({
        where: { delegation: { userId: { in: userIds } } },
        select: LGPD_MCP_COMMAND_SELECT,
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.mcpAdminDelegation.findMany({
        where: { userId: { in: userIds } },
        select: LGPD_MCP_ADMIN_DELEGATION_SELECT,
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.mcpAdminProposal.findMany({
        where: { delegation: { userId: { in: userIds } } },
        select: LGPD_MCP_ADMIN_PROPOSAL_SELECT,
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.mcpAdminOperationLog.findMany({
        where: { userId: { in: userIds } },
        select: LGPD_MCP_ADMIN_OPERATION_LOG_SELECT,
        orderBy: { createdAt: 'asc' },
      }),
      personIds.length > 0
        ? this.prisma.lecturerProfile.findMany({
            where: { personId: { in: personIds } },
            select: LGPD_LECTURER_PROFILE_SELECT,
            orderBy: { createdAt: 'asc' },
          })
        : Promise.resolve([]),
      this.prisma.user.findMany({
        where: { id: { in: userIds } },
        select: LGPD_ACCOUNT_USER_SELECT,
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.accountUserMerge.findMany({
        where: userWhere,
        select: LGPD_ACCOUNT_USER_MERGE_SELECT,
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.externalAccountMergeOperation.findMany({
        where: userWhere,
        select: LGPD_EXTERNAL_ACCOUNT_MERGE_OPERATION_SELECT,
        orderBy: { occurredAt: 'desc' },
      }),
      personIds.length > 0
        ? this.prisma.eventSubscription.findMany({
            where: { personId: { in: personIds } },
            select: LGPD_EVENT_SUBSCRIPTION_SELECT,
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
      personIds.length > 0
        ? this.prisma.eventCancellationParticipant.findMany({
            where: { personId: { in: personIds } },
            select: LGPD_EVENT_CANCELLATION_SELECT,
            orderBy: [{ eventId: 'asc' }, { personId: 'asc' }],
          })
        : Promise.resolve([]),
      personIds.length > 0
        ? this.prisma.eventInterest.findMany({
            where: { personId: { in: personIds } },
            select: LGPD_EVENT_INTEREST_SELECT,
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
      personIds.length > 0
        ? this.prisma.eventGroupSubscription.findMany({
            where: { personId: { in: personIds } },
            select: LGPD_EVENT_GROUP_SUBSCRIPTION_SELECT,
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
      personIds.length > 0
        ? this.prisma.majorEventSubscription.findMany({
            where: { personId: { in: personIds } },
            select: LGPD_MAJOR_EVENT_SUBSCRIPTION_SELECT,
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
      personIds.length > 0
        ? this.prisma.eventAttendance.findMany({
            where: { personId: { in: personIds } },
            select: LGPD_EVENT_ATTENDANCE_SELECT,
            orderBy: { attendedAt: 'desc' },
          })
        : Promise.resolve([]),
      personIds.length > 0
        ? this.prisma.eventLecturer.findMany({
            where: { personId: { in: personIds } },
            select: LGPD_EVENT_LECTURER_SELECT,
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
      personIds.length > 0
        ? this.prisma.certificate.findMany({
            where: { personId: { in: personIds } },
            select: LGPD_CERTIFICATE_SELECT,
            orderBy: { issuedAt: 'desc' },
          })
        : Promise.resolve([]),
      personIds.length > 0
        ? this.prisma.majorEventReceipt.findMany({
            where: { personId: { in: personIds } },
            select: LGPD_MAJOR_EVENT_RECEIPT_SELECT,
            orderBy: { uploadedAt: 'desc' },
          })
        : Promise.resolve([]),
      personIds.length > 0
        ? this.prisma.peopleMergeOperation.findMany({
            where: {
              OR: [{ targetPersonId: { in: personIds } }, { sourcePersonId: { in: personIds } }],
            },
            select: LGPD_PEOPLE_MERGE_OPERATION_SELECT,
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
      eventDraftWhere
        ? this.prisma.eventDraft.findMany({
            where: eventDraftWhere,
            select: LGPD_EVENT_DRAFT_SELECT,
            orderBy: { updatedAt: 'desc' },
          })
        : Promise.resolve([]),
      personIds.length > 0
        ? this.prisma.prizeDrawManualEntry.findMany({
            where: { personId: { in: personIds } },
            select: LGPD_PRIZE_DRAW_MANUAL_ENTRY_SELECT,
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
      personIds.length > 0
        ? this.prisma.prizeDrawExcludedPerson.findMany({
            where: { personId: { in: personIds } },
            select: LGPD_PRIZE_DRAW_EXCLUSION_SELECT,
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
      personIds.length > 0
        ? this.prisma.prizeDrawFrozenEntry.findMany({
            where: { personId: { in: personIds } },
            select: LGPD_PRIZE_DRAW_FROZEN_ENTRY_SELECT,
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
      personIds.length > 0
        ? this.prisma.prizeDrawSpinEntry.findMany({
            where: { personId: { in: personIds } },
            select: LGPD_PRIZE_DRAW_SPIN_ENTRY_SELECT,
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
      personIds.length > 0
        ? this.prisma.prizeDrawSpin.findMany({
            where: { winnerPersonId: { in: personIds } },
            select: LGPD_PRIZE_DRAW_WIN_SELECT,
            orderBy: { drawnAt: 'desc' },
          })
        : Promise.resolve([]),
    ]);

    return {
      metadata: this.metadata(input, dataSubject),
      mcp: {
        personalSettings: selectManyForExport(mcpUserSettings, LGPD_MCP_USER_SETTINGS_SELECT),
        personalCommands: selectManyForExport(mcpUserCommands, LGPD_MCP_USER_COMMAND_SELECT),
        operationDelegations: selectManyForExport(mcpOperationDelegations, LGPD_MCP_OPERATION_DELEGATION_SELECT),
        commands: selectManyForExport(mcpCommands, LGPD_MCP_COMMAND_SELECT),
        delegations: selectManyForExport(mcpDelegations, LGPD_MCP_ADMIN_DELEGATION_SELECT),
        proposals: selectManyForExport(mcpProposals, LGPD_MCP_ADMIN_PROPOSAL_SELECT),
        operationLogs: selectManyForExport(mcpOperationLogs, LGPD_MCP_ADMIN_OPERATION_LOG_SELECT),
      },
      ticketing: await collectTicketingData(this.prisma, personIds, userIds),
      accountUsers: { records: selectManyForExport(accountUsers, LGPD_ACCOUNT_USER_SELECT) },
      people: { records: people.map((person) => mapPersonForExport(person)) },
      interests: { records: selectManyForExport(eventInterests, LGPD_EVENT_INTEREST_SELECT) },
      subscriptions: {
        eventCancellations: selectManyForExport(eventCancellations, LGPD_EVENT_CANCELLATION_SELECT),
        eventSubscriptions: selectManyForExport(eventSubscriptions, LGPD_EVENT_SUBSCRIPTION_SELECT),
        eventGroupSubscriptions: selectManyForExport(eventGroupSubscriptions, LGPD_EVENT_GROUP_SUBSCRIPTION_SELECT),
        majorEventSubscriptions: selectManyForExport(majorEventSubscriptions, LGPD_MAJOR_EVENT_SUBSCRIPTION_SELECT),
      },
      attendances: {
        records: selectManyForExport(attendances, LGPD_EVENT_ATTENDANCE_SELECT),
      },
      eventDrafts: { records: selectManyForExport(eventDrafts, LGPD_EVENT_DRAFT_SELECT) },
      prizeDraws: {
        manualEntries: selectManyForExport(prizeDrawManualEntriesForExport, LGPD_PRIZE_DRAW_MANUAL_ENTRY_SELECT),
        exclusions: selectManyForExport(prizeDrawExclusionsForExport, LGPD_PRIZE_DRAW_EXCLUSION_SELECT),
        frozenEntries: selectManyForExport(prizeDrawFrozenEntriesForExport, LGPD_PRIZE_DRAW_FROZEN_ENTRY_SELECT),
        spinEntries: selectManyForExport(prizeDrawSpinEntriesForExport, LGPD_PRIZE_DRAW_SPIN_ENTRY_SELECT),
        wins: selectManyForExport(prizeDrawWinsForExport, LGPD_PRIZE_DRAW_WIN_SELECT),
      },
      lecturerProfiles: { records: selectManyForExport(lecturerProfiles, LGPD_LECTURER_PROFILE_SELECT) },
      lecturerActivities: { records: selectManyForExport(lectures, LGPD_EVENT_LECTURER_SELECT) },
      certificates: { records: selectManyForExport(certificates, LGPD_CERTIFICATE_SELECT) },
      receipts: {
        majorEventReceipts: selectManyForExport(majorEventReceipts, LGPD_MAJOR_EVENT_RECEIPT_SELECT),
      },
      mergeHistory: {
        mergeOperations: selectManyForExport(mergeOperations, LGPD_PEOPLE_MERGE_OPERATION_SELECT),
        accountUserMerges: selectManyForExport(accountUserMerges, LGPD_ACCOUNT_USER_MERGE_SELECT),
        externalAccountMergeOperations: selectManyForExport(
          externalAccountMergeOperations,
          LGPD_EXTERNAL_ACCOUNT_MERGE_OPERATION_SELECT,
        ),
      },
    };
  }

  private async deleteMcpData(tx: Prisma.TransactionClient, userIds: string[]): Promise<number> {
    const personalSettings = await tx.mcpUserSettings.deleteMany({ where: { userId: { in: userIds } } });
    const operationLogs = await tx.mcpAdminOperationLog.deleteMany({ where: { userId: { in: userIds } } });
    // Delegation deletion also removes proposals through their cascading foreign key.
    const delegations = await tx.mcpAdminDelegation.deleteMany({ where: { userId: { in: userIds } } });
    // The operation delegation owns its command payloads through an ON DELETE CASCADE foreign key.
    const operationDelegations = await tx.mcpAdminOperationDelegation.deleteMany({
      where: { userId: { in: userIds } },
    });
    return personalSettings.count + operationLogs.count + delegations.count + operationDelegations.count;
  }

  async scheduleDeletion(input: { userId: string; email?: string; requestId: string }) {
    const dataSubject = await resolveDataSubject(this.prisma, input);
    const { personIds, userIds } = dataSubject;
    if (personIds.length === 0 && userIds.length === 0) {
      return { success: true, peopleUpdated: 0, recordsUpdated: 0 };
    }

    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      await lockPersonalMcpUsers(tx, userIds);
      const mcpRecordsDeleted = await this.deleteMcpData(tx, userIds);
      const people = await tx.people.updateMany({
        where: { id: { in: personIds }, deletedAt: null },
        data: { deletedAt: now, lgpdDeletionRequestId: input.requestId, updatedById: input.userId },
      });
      const eventSubscriptions = await tx.eventSubscription.updateMany({
        where: { personId: { in: personIds }, deletedAt: null },
        data: { deletedAt: now, lgpdDeletionRequestId: input.requestId },
      });
      const eventGroupSubscriptions = await tx.eventGroupSubscription.updateMany({
        where: { personId: { in: personIds }, deletedAt: null },
        data: { deletedAt: now, lgpdDeletionRequestId: input.requestId },
      });
      const eventInterests = await tx.eventInterest.updateMany({
        where: { personId: { in: personIds }, deletedAt: null },
        data: { deletedAt: now, lgpdDeletionRequestId: input.requestId },
      });
      const majorEventSubscriptions = await tx.majorEventSubscription.updateMany({
        where: { personId: { in: personIds }, deletedAt: null },
        data: { deletedAt: now, lgpdDeletionRequestId: input.requestId },
      });
      const selections = await tx.majorEventSubscriptionEventSelection.updateMany({
        where: {
          subscription: { personId: { in: personIds } },
          deletedAt: null,
        },
        data: { deletedAt: now, lgpdDeletionRequestId: input.requestId },
      });
      const certificates = await tx.certificate.updateMany({
        where: { personId: { in: personIds }, deletedAt: null },
        data: { deletedAt: now, lgpdDeletionRequestId: input.requestId },
      });
      return {
        people,
        recordsUpdated:
          mcpRecordsDeleted +
          eventSubscriptions.count +
          eventInterests.count +
          eventGroupSubscriptions.count +
          majorEventSubscriptions.count +
          selections.count +
          certificates.count,
      };
    });

    await Promise.all(personIds.map((personId) => this.typesenseSearch.deletePerson(personId)));

    this.logger.log(
      `Scheduled LGPD deletion request=${input.requestId}, user=${input.userId}, people=${result.people.count}, related=${result.recordsUpdated}.`,
    );

    return { success: true, peopleUpdated: result.people.count, recordsUpdated: result.recordsUpdated };
  }

  async cancelDeletion(input: { userId: string; email?: string; requestId: string }) {
    const dataSubject = await resolveDataSubject(this.prisma, input);
    const { personIds, userIds } = dataSubject;
    if (personIds.length === 0 && userIds.length === 0) {
      return { success: true, peopleUpdated: 0, recordsUpdated: 0 };
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const people = await tx.people.updateMany({
        where: { id: { in: personIds }, lgpdDeletionRequestId: input.requestId },
        data: { deletedAt: null, lgpdDeletionRequestId: null },
      });
      const eventSubscriptions = await tx.eventSubscription.updateMany({
        where: { personId: { in: personIds }, lgpdDeletionRequestId: input.requestId },
        data: { deletedAt: null, lgpdDeletionRequestId: null },
      });
      const eventGroupSubscriptions = await tx.eventGroupSubscription.updateMany({
        where: { personId: { in: personIds }, lgpdDeletionRequestId: input.requestId },
        data: { deletedAt: null, lgpdDeletionRequestId: null },
      });
      const eventInterests = await tx.eventInterest.updateMany({
        where: { personId: { in: personIds }, lgpdDeletionRequestId: input.requestId },
        data: { deletedAt: null, lgpdDeletionRequestId: null },
      });
      const majorEventSubscriptions = await tx.majorEventSubscription.updateMany({
        where: { personId: { in: personIds }, lgpdDeletionRequestId: input.requestId },
        data: { deletedAt: null, lgpdDeletionRequestId: null },
      });
      const selections = await tx.majorEventSubscriptionEventSelection.updateMany({
        where: { subscription: { personId: { in: personIds } }, lgpdDeletionRequestId: input.requestId },
        data: { deletedAt: null, lgpdDeletionRequestId: null },
      });
      const certificates = await tx.certificate.updateMany({
        where: { personId: { in: personIds }, lgpdDeletionRequestId: input.requestId },
        data: { deletedAt: null, lgpdDeletionRequestId: null },
      });

      return {
        people,
        recordsUpdated:
          eventSubscriptions.count +
          eventInterests.count +
          eventGroupSubscriptions.count +
          majorEventSubscriptions.count +
          selections.count +
          certificates.count,
      };
    });

    this.logger.log(
      `Cancelled scheduled LGPD deletion request=${input.requestId}, user=${input.userId}, people=${result.people.count}, related=${result.recordsUpdated}.`,
    );

    return { success: true, peopleUpdated: result.people.count, recordsUpdated: result.recordsUpdated };
  }

  async hardDelete(input: { userId: string; email?: string; requestId: string }) {
    const dataSubject = await resolveDataSubject(this.prisma, input);
    const { people: dataSubjectPeople, personIds, userIds } = dataSubject;
    const receiptObjectKeys = await findReceiptObjectKeys(this.prisma, personIds);
    const { anonymizedAuditEntryIds, ...result } = await this.prisma.$transaction(async (tx) => {
      await lockPersonalMcpUsers(tx, userIds);
      await lockMcpJobAttribution(tx, true);
      const importRecords = await suppressErasedImportPeople(tx, personIds);
      if (personIds.length === 0 && userIds.length === 0) {
        return { anonymizedAuditEntryIds: [], peopleDeleted: 0, usersDeleted: 0, recordsDeleted: importRecords };
      }
      await this.storageCleanup?.enqueueInTransaction(tx, input.requestId, receiptObjectKeys);
      const anonymizedSubjectId = buildAnonymizedAuditSubjectId(input.requestId);
      const anonymizedAuditEntryIds = await anonymizeAuditEntries(
        tx,
        {
          people: dataSubjectPeople,
          personIds,
          userIds,
          emails: dataSubject.emails,
        },
        anonymizedSubjectId,
      );
      const offlineAttendanceSubmissions = await anonymizeOfflineAttendanceSubmissions(
        tx,
        dataSubject,
        anonymizedSubjectId,
      );
      const eventDrafts = await anonymizeEventDrafts(tx, dataSubject, anonymizedSubjectId);
      await anonymizeTicketingData(tx, personIds, userIds);
      await tx.mcpAdminCommand.updateMany({
        where: { approvedById: { in: userIds } },
        data: { approvedById: null, approvedByName: null },
      });
      await tx.mcpAdminProposal.updateMany({
        where: { approvedById: { in: userIds } },
        data: { approvedById: null, approvedByName: null },
      });
      const mcpRecordsDeleted = await this.deleteMcpData(tx, userIds);
      const certificates = await tx.certificate.deleteMany({ where: { personId: { in: personIds } } });
      const selections = await tx.majorEventSubscriptionEventSelection.deleteMany({
        where: { subscription: { personId: { in: personIds } } },
      });
      const receiptValidationActions = await tx.majorEventReceiptValidationAction.deleteMany({
        where: { subscription: { personId: { in: personIds } } },
      });
      const majorEventReceipts = await tx.majorEventReceipt.deleteMany({ where: { personId: { in: personIds } } });
      const eventSubscriptions = await tx.eventSubscription.deleteMany({ where: { personId: { in: personIds } } });
      const eventInterests = await tx.eventInterest.deleteMany({ where: { personId: { in: personIds } } });
      const eventGroupSubscriptions = await tx.eventGroupSubscription.deleteMany({
        where: { personId: { in: personIds } },
      });
      const majorEventSubscriptions = await tx.majorEventSubscription.deleteMany({
        where: { personId: { in: personIds } },
      });
      const attendances = await tx.eventAttendance.deleteMany({ where: { personId: { in: personIds } } });
      const lecturerProfiles = await tx.lecturerProfile.deleteMany({ where: { personId: { in: personIds } } });
      const lecturers = await tx.eventLecturer.deleteMany({ where: { personId: { in: personIds } } });
      const prizeDrawManualEntries = await tx.prizeDrawManualEntry.deleteMany({
        where: { personId: { in: personIds } },
      });
      const prizeDrawWeightOverrides = await tx.prizeDrawWeightOverride.deleteMany({
        where: { personId: { in: personIds } },
      });
      const prizeDrawExcludedPeople = await tx.prizeDrawExcludedPerson.deleteMany({
        where: { personId: { in: personIds } },
      });
      if (personIds.length > 0) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE "prize_draw_frozen_entries"
          SET "personId" = NULL,
              "displayName" = ${REMOVED_PRIZE_DRAW_PARTICIPANT_LABEL},
              "identityKey" = 'lgpd:' || "id"
          WHERE "personId" IN (${Prisma.join(personIds)})
        `);
        await tx.$executeRaw(Prisma.sql`
          UPDATE "prize_draw_spin_entries"
          SET "personId" = NULL,
              "displayName" = ${REMOVED_PRIZE_DRAW_PARTICIPANT_LABEL},
              "identityKey" = 'lgpd:' || "id"
          WHERE "personId" IN (${Prisma.join(personIds)})
        `);
        await tx.$executeRaw(Prisma.sql`
          UPDATE "prize_draw_spins"
          SET "winnerPersonId" = NULL,
              "winnerDisplayName" = ${REMOVED_PRIZE_DRAW_PARTICIPANT_LABEL},
              "winnerEntryKey" = 'lgpd-winner:' || "id"
          WHERE "winnerPersonId" IN (${Prisma.join(personIds)})
        `);
      }
      await tx.externalAccountMergeOperation.deleteMany({
        where: { OR: [{ oldUserId: { in: userIds } }, { newUserId: { in: userIds } }] },
      });
      await tx.peopleMergeOperation.deleteMany({
        where: { OR: [{ targetPersonId: { in: personIds } }, { sourcePersonId: { in: personIds } }] },
      });
      await tx.mergeCandidate.deleteMany({
        where: { OR: [{ personAId: { in: personIds } }, { personBId: { in: personIds } }] },
      });
      await tx.accountUserMerge.deleteMany({
        where: { OR: [{ oldUserId: { in: userIds } }, { newUserId: { in: userIds } }] },
      });
      const roleAssignmentIds = await tx.eventManagerRoleAssignment.findMany({
        where: { personId: { in: personIds } },
        select: { id: true },
      });
      const roleAssignmentScopes = await tx.eventManagerRoleAssignmentScope.deleteMany({
        where: { assignmentId: { in: roleAssignmentIds.map((assignment) => assignment.id) } },
      });
      const roleAssignments = await tx.eventManagerRoleAssignment.deleteMany({
        where: { id: { in: roleAssignmentIds.map((assignment) => assignment.id) } },
      });
      const permissionGroupMemberships = await tx.eventManagerPermissionGroupMember.deleteMany({
        where: { personId: { in: personIds } },
      });
      const sportsParticipants = await tx.sportsTournamentParticipant.findMany({
        where: { personId: { in: personIds } },
        select: { id: true },
      });
      const sportsTeamMembers = await tx.sportsTeamMember.findMany({
        where: { participantId: { in: sportsParticipants.map((participant) => participant.id) } },
        select: { id: true },
      });
      const sportsRegistrationMembers = await tx.sportsRegistrationMember.findMany({
        where: { teamMemberId: { in: sportsTeamMembers.map((member) => member.id) } },
        select: { id: true },
      });
      const sportsRosterEntries = await tx.sportsMatchRosterEntry.deleteMany({
        where: { registrationMemberId: { in: sportsRegistrationMembers.map((member) => member.id) } },
      });
      const deletedSportsRegistrationMembers = await tx.sportsRegistrationMember.deleteMany({
        where: { id: { in: sportsRegistrationMembers.map((member) => member.id) } },
      });
      const deletedSportsTeamMembers = await tx.sportsTeamMember.deleteMany({
        where: { id: { in: sportsTeamMembers.map((member) => member.id) } },
      });
      const deletedSportsParticipants = await tx.sportsTournamentParticipant.deleteMany({
        where: { id: { in: sportsParticipants.map((participant) => participant.id) } },
      });
      const sportsRepresentatives = await tx.sportsTeamRepresentative.deleteMany({
        where: { personId: { in: personIds } },
      });
      const sportsOfficials = await tx.sportsOfficialAssignment.deleteMany({
        where: { personId: { in: personIds } },
      });
      const sportsTeamChangeRequests = await tx.sportsTeamChangeRequest.deleteMany({
        where: { submittedByPersonId: { in: personIds } },
      });
      const sportsPlayerApplicationCategories = await tx.sportsPlayerApplicationCategory.deleteMany({
        where: { application: { applicantPersonId: { in: personIds } } },
      });
      const sportsPlayerApplications = await tx.sportsPlayerApplication.deleteMany({
        where: { applicantPersonId: { in: personIds } },
      });
      const people = await tx.people.deleteMany({ where: { id: { in: personIds } } });
      const users = await tx.user.deleteMany({ where: { id: { in: userIds } } });

      return {
        anonymizedAuditEntryIds,
        peopleDeleted: people.count,
        usersDeleted: users.count,
        recordsDeleted:
          mcpRecordsDeleted +
          certificates.count +
          selections.count +
          receiptValidationActions.count +
          majorEventReceipts.count +
          eventSubscriptions.count +
          eventInterests.count +
          eventGroupSubscriptions.count +
          majorEventSubscriptions.count +
          attendances.count +
          lecturers.count +
          lecturerProfiles.count +
          prizeDrawManualEntries.count +
          prizeDrawWeightOverrides.count +
          prizeDrawExcludedPeople.count +
          roleAssignmentScopes.count +
          roleAssignments.count +
          permissionGroupMemberships.count +
          sportsRosterEntries.count +
          deletedSportsRegistrationMembers.count +
          deletedSportsTeamMembers.count +
          deletedSportsParticipants.count +
          sportsRepresentatives.count +
          sportsOfficials.count +
          sportsTeamChangeRequests.count +
          sportsPlayerApplicationCategories.count +
          sportsPlayerApplications.count +
          offlineAttendanceSubmissions +
          eventDrafts +
          importRecords,
      };
    });

    await Promise.all(personIds.map((personId) => this.typesenseSearch.deletePerson(personId)));
    await synchronizeAnonymizedAuditEntries(this.prisma, this.typesenseSearch, this.logger, anonymizedAuditEntryIds);
    try {
      await this.storageCleanup?.reconcile();
    } catch (error: unknown) {
      this.logger.warn(
        `Could not enqueue LGPD storage cleanup request=${input.requestId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    this.logger.log(
      `Hard-deleted LGPD data request=${input.requestId}, user=${input.userId}, people=${result.peopleDeleted}, users=${result.usersDeleted}, related=${result.recordsDeleted}.`,
    );

    return { success: true, ...result };
  }

  private metadata(input: { userId: string; email?: string }, dataSubject: { userIds: string[]; personIds: string[] }) {
    return {
      generatedAt: new Date().toISOString(),
      source: 'event_manager',
      userId: input.userId,
      email: input.email ?? null,
      resolvedUserIds: dataSubject.userIds,
      personIds: dataSubject.personIds,
      note: 'Event Manager stores event data on person records linked to account users.',
    };
  }
}
