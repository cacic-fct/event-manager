import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { AuditLogActorType, AuditLogEntityType, AuditLogOperation, type People } from '@prisma/client';
import { Permission } from '@cacic-fct/shared-permissions';
import { MergeCandidateOperationsService } from './operations.service';
const { jest } = import.meta;

describe('MergeCandidateOperationsService', () => {
  let prisma: ReturnType<typeof createPrisma>;
  let certificates: { refreshIssuedCertificatesAfterPeopleMerge: jest.Mock };
  let service: MergeCandidateOperationsService;
  let auditLog: { record: jest.Mock };

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-05-21T12:00:00.000Z'));
    prisma = createPrisma();
    prisma.$transaction.mockImplementation(async (callback) => callback(prisma));
    certificates = {
      refreshIssuedCertificatesAfterPeopleMerge: jest.fn().mockResolvedValue(undefined),
    };
    auditLog = { record: jest.fn().mockResolvedValue(undefined) };
    service = new MergeCandidateOperationsService(prisma as never, certificates as never, auditLog as never);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('scans people and creates or refreshes pending candidates by match priority', async () => {
    prisma.mergeCandidate.updateMany.mockResolvedValue({ count: 1 });
    prisma.people.findMany.mockResolvedValue([
      person({ id: 'person-b', name: 'Maria Souza', email: 'same@example.com', identityDocument: '529.982.247-25' }),
      person({ id: 'person-a', name: 'Maria Souza', email: 'SAME@example.com', identityDocument: '52998224725' }),
      person({ id: 'person-c', name: 'Grace Hopper', email: 'grace@example.com' }),
      person({ id: 'person-d', name: 'Grace Hopper', email: null }),
    ]);
    prisma.mergeCandidate.findMany.mockResolvedValue([
      {
        id: 'candidate-existing',
        pairKey: 'person-c:person-d',
        status: 'STALE',
      },
    ]);

    await expect(service.scanMergeCandidates('actor-1')).resolves.toBe(3);

    expect(prisma.mergeCandidate.create).toHaveBeenCalledWith({
      data: {
        personAId: 'person-a',
        personBId: 'person-b',
        pairKey: 'person-a:person-b',
        score: 1,
        matchMethod: 'CPF',
        matchValue: '52998224725',
        status: 'PENDING',
        createdById: 'actor-1',
      },
    });
    expect(prisma.mergeCandidate.update).toHaveBeenCalledWith({
      where: { id: 'candidate-existing' },
      data: expect.objectContaining({
        personAId: 'person-c',
        personBId: 'person-d',
        status: 'PENDING',
        updatedById: 'actor-1',
      }),
    });
  });

  it('returns stale candidate count when a scan finds no active matches', async () => {
    prisma.mergeCandidate.updateMany.mockResolvedValue({ count: 2 });
    prisma.people.findMany.mockResolvedValue([person({ id: 'person-a', name: 'Ada', email: 'ada@example.com' })]);

    await expect(service.scanMergeCandidates(null)).resolves.toBe(2);
    expect(prisma.mergeCandidate.findMany).not.toHaveBeenCalled();
  });

  it('merges people, migrates selected fields, records snapshots, and refreshes certificates', async () => {
    const tx = createTransaction();
    const target = person({
      id: 'target-person',
      name: 'Target',
      email: 'target@example.com',
      secondaryEmails: [],
    });
    const source = person({
      id: 'source-person',
      name: ' Source ',
      email: 'source@example.com',
      identityDocument: '52998224725',
    });
    const updatedCandidate = candidate({
      status: 'MERGED',
      personAId: target.id,
      personBId: source.id,
    });

    tx.mergeCandidate.findUnique.mockResolvedValue(
      candidate({
        status: 'PENDING',
        personAId: target.id,
        personBId: source.id,
        personA: target,
        personB: source,
      }),
    );
    tx.people.findUnique.mockResolvedValueOnce(target).mockResolvedValueOnce(source);
    tx.sportsTeamRepresentative.findMany
      .mockResolvedValueOnce([
        {
          id: 'representative-1',
          teamId: 'team-1',
          personId: source.id,
          active: true,
          assignedAt: new Date('2026-01-01T10:00:00.000Z'),
          assignedById: 'admin-1',
          revokedAt: null,
          revokedById: null,
          createdAt: new Date('2026-01-01T10:00:00.000Z'),
        },
      ])
      .mockResolvedValueOnce([]);
    tx.ticketPurchase.findMany
      .mockResolvedValueOnce([
        {
          id: 'ticket-purchase-1',
          ticketConfigId: 'ticket-config-1',
          personId: source.id,
          majorEventSubscriptionId: null,
          status: 'UNDER_REVIEW',
        },
      ])
      .mockResolvedValueOnce([]);
    tx.mergeCandidate.update.mockResolvedValue(updatedCandidate);
    prisma.$transaction.mockImplementation(async (callback) => callback(tx));

    await expect(
      service.mergeCandidatePeople(
        {
          candidateId: 'candidate-1',
          targetPersonId: target.id,
          migrateFields: ['NAME', 'EMAIL', 'EMAIL'],
        },
        'actor-1',
      ),
    ).resolves.toBe(updatedCandidate);

    expect(auditLog.record).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: AuditLogEntityType.MERGE_CANDIDATE,
        entityId: 'candidate-1',
        operation: AuditLogOperation.MERGE,
        actor: { id: 'actor-1', name: 'Operator', email: 'operator@example.com', type: AuditLogActorType.USER },
        before: { status: 'PENDING' },
        after: { status: 'MERGED' },
        metadata: {
          mergeOperationId: 'merge-operation-1',
          sourcePersonId: source.id,
          targetPersonId: target.id,
          migratedFields: ['NAME', 'EMAIL'],
        },
        scope: { permission: Permission.MergeCandidate.Merge },
      }),
      tx,
    );

    expect(tx.people.update).toHaveBeenCalledWith({
      where: { id: source.id },
      data: {
        mergedIntoId: target.id,
        deletedAt: new Date('2026-05-21T12:00:00.000Z'),
        updatedById: 'actor-1',
      },
    });
    expect(tx.people.update).toHaveBeenCalledWith({
      where: { id: target.id },
      data: {
        secondaryEmails: ['target@example.com'],
        name: 'Source',
        email: 'source@example.com',
        updatedById: 'actor-1',
      },
    });
    expect(tx.sportsTeamRepresentative.update).toHaveBeenCalledWith({
      where: { id: 'representative-1' },
      data: { personId: target.id },
    });
    expect(tx.ticketPurchase.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'ticket-purchase-1',
        ticketConfigId: 'ticket-config-1',
        personId: source.id,
        majorEventSubscriptionId: null,
        status: 'UNDER_REVIEW',
      },
      data: { personId: target.id },
    });
    expect(tx.peopleMergeOperation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        targetPersonId: target.id,
        sourcePersonId: source.id,
        mergeCandidateId: 'candidate-1',
        migratedFields: ['NAME', 'EMAIL'],
        targetSnapshot: expect.objectContaining({ name: 'Target' }),
        sourceSnapshot: expect.objectContaining({ name: ' Source ' }),
        movedRelations: expect.objectContaining({
          sourceAttendances: [],
          sourceLectures: [],
          movedSportsTeamRepresentativeIds: ['representative-1'],
          ticketRelations: expect.objectContaining({
            purchaseSnapshots: [
              expect.objectContaining({
                id: 'ticket-purchase-1',
                personId: source.id,
                expectedPersonId: target.id,
                status: 'UNDER_REVIEW',
              }),
            ],
          }),
        }),
        createdById: 'actor-1',
      }),
    });
    expect(certificates.refreshIssuedCertificatesAfterPeopleMerge).toHaveBeenCalledWith(
      target.id,
      source.id,
      'actor-1',
    );
  });

  it('fails the merge transaction when its audit entry cannot be persisted', async () => {
    const tx = createTransaction();
    tx.mergeCandidate.findUnique.mockResolvedValue(candidate({ status: 'PENDING' }));
    tx.people.findUnique
      .mockResolvedValueOnce(person({ id: 'person-a' }))
      .mockResolvedValueOnce(person({ id: 'person-b' }));
    tx.mergeCandidate.update.mockResolvedValue(candidate({ status: 'MERGED' }));
    prisma.$transaction.mockImplementation(async (callback) => callback(tx));
    auditLog.record.mockRejectedValue(new Error('Audit unavailable'));

    await expect(
      service.mergeCandidatePeople(
        {
          candidateId: 'candidate-1',
          targetPersonId: 'person-a',
          migrateFields: [],
        },
        null,
      ),
    ).rejects.toThrow('Audit unavailable');
    expect(auditLog.record).toHaveBeenCalledWith(expect.objectContaining({ actor: undefined }), tx);
    expect(certificates.refreshIssuedCertificatesAfterPeopleMerge).not.toHaveBeenCalled();
  });

  it('validates merge candidate state and selected target', async () => {
    const tx = createTransaction();
    prisma.$transaction.mockImplementation(async (callback) => callback(tx));
    tx.mergeCandidate.findUnique.mockResolvedValue(null);

    await expect(
      service.mergeCandidatePeople({ candidateId: 'missing', targetPersonId: 'person-a', migrateFields: [] }, null),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(auditLog.record).not.toHaveBeenCalled();

    tx.mergeCandidate.findUnique.mockResolvedValue(candidate({ status: 'MERGED' }));
    await expect(
      service.mergeCandidatePeople({ candidateId: 'candidate-1', targetPersonId: 'person-a', migrateFields: [] }, null),
    ).rejects.toBeInstanceOf(ConflictException);

    tx.mergeCandidate.findUnique.mockResolvedValue(candidate({ status: 'PENDING' }));
    await expect(
      service.mergeCandidatePeople(
        { candidateId: 'candidate-1', targetPersonId: 'person-outside', migrateFields: [] },
        null,
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it.each(['complete', 'missing cancellation', 'merged target'])('handles merge reversal with %s', async (scenario) => {
    const tx = createTransaction();
    const target = person({ id: 'target-person', mergedIntoId: scenario === 'merged target' ? 'other-person' : null });
    const source = person({ id: 'source-person', mergedIntoId: target.id, deletedAt: new Date() });
    const operation = {
      id: 'operation-1',
      targetPersonId: target.id,
      sourcePersonId: source.id,
      targetSnapshot: snapshot({ name: 'Target Before' }),
      sourceSnapshot: snapshot({ name: 'Source Before' }),
      movedRelations: {
        sourceAttendances: [
          {
            eventId: 'event-1',
            status: 'ABSENT',
            category: 'REGULAR',
            currentAssessment: 'REQUIREMENTS_CURRENTLY_MET',
            attendedAt: '2026-05-21T10:00:00.000Z',
            createdAt: '2026-05-21T09:00:00.000Z',
            createdById: 'actor-1',
            committedById: 'committer-1',
            createdByMethod: 'ORAL_CALL',
            collectedLatitude: -22.1,
            collectedLongitude: -51.4,
            collectedAccuracyMeters: 8,
          },
        ],
        sourceLectures: [
          {
            eventId: 'lecture-1',
            createdAt: '2026-05-21T08:00:00.000Z',
            createdById: null,
          },
        ],
        insertedAttendanceEventIds: ['event-1'],
        insertedLectureEventIds: ['lecture-1'],
        movedEventSubscriptionIds: ['event-subscription-1'],
        movedCancellationEventIds: ['canceled-event'],
        movedEventInterestIds: ['moved-interest'],
        retiredEventInterestIds: ['duplicate-interest'],
        movedEventGroupSubscriptionIds: ['group-subscription-1'],
        movedMajorEventSubscriptionIds: ['major-subscription-1'],
        movedSportsTeamRepresentativeIds: [],
        revokedSportsTeamRepresentativeIds: ['representative-1'],
        sportsTeamRepresentativeSnapshots: [
          {
            id: 'representative-1',
            teamId: 'team-1',
            personId: 'source-person',
            active: true,
            assignedAt: '2026-01-01T10:00:00.000Z',
            assignedById: 'admin-1',
            revokedAt: null,
            revokedById: null,
            createdAt: '2026-01-01T10:00:00.000Z',
            mergeRevokedAt: '2026-05-21T12:00:00.000Z',
            mergeRevokedById: 'actor-1',
            mergeTargetRepresentativeId: 'target-representative',
          },
        ],
        movedSportsTournamentParticipantIds: ['participant-1'],
        sportsTournamentParticipantSnapshots: [
          {
            id: 'participant-1',
            tournamentId: 'tournament-1',
            personId: 'source-person',
            deletedAt: null,
          },
        ],
        movedSportsOfficialAssignmentIds: ['official-1'],
        sportsOfficialAssignmentSnapshots: [
          {
            id: 'official-1',
            tournamentId: 'tournament-1',
            categoryId: 'category-1',
            matchId: 'match-1',
            personId: 'source-person',
            role: 'REFEREE',
            active: true,
            assignedAt: '2026-01-01T10:00:00.000Z',
            assignedById: 'admin-1',
            revokedAt: null,
            revokedById: null,
            revision: 1,
            createdAt: '2026-01-01T10:00:00.000Z',
          },
        ],
        roleAssignmentSnapshots: [
          {
            id: 'role-assignment-1',
            personId: 'source-person',
            validFrom: '2026-05-01T00:00:00.000Z',
            validUntil: '2026-06-01T00:00:00.000Z',
            unlimited: false,
            archivedAt: null,
            archivedReason: null,
          },
        ],
        roleAssignmentScopeSnapshots: [
          {
            id: 'role-scope-1',
            assignmentId: 'role-assignment-1',
            validFrom: null,
            validUntil: null,
            unlimited: true,
            archivedAt: null,
            archivedReason: null,
          },
        ],
        permissionGroupMembershipSnapshots: [
          {
            id: 'group-membership-1',
            personId: 'source-person',
            validFrom: null,
            validUntil: null,
            unlimited: true,
            archivedAt: null,
            archivedReason: null,
          },
        ],
        ticketRelations: {
          holderSnapshots: [
            {
              action: 'MOVED',
              id: 'ticket-1',
              eventId: 'event-ticket-1',
              sourceKey: 'event-subscription:event-ticket-1:source-person',
              originalHolderPersonId: 'source-person',
              holderPersonId: 'source-person',
              status: 'ACTIVE',
              revokedAt: null,
              revokedReason: null,
              expectedHolderPersonId: 'target-person',
              expectedStatus: 'ACTIVE',
              expectedRevokedAt: null,
              expectedRevokedReason: null,
            },
          ],
          transferSnapshots: [
            {
              id: 'ticket-transfer-1',
              senderPersonId: 'source-person',
              recipientPersonId: 'recipient-person',
              expectedSenderPersonId: 'target-person',
              expectedRecipientPersonId: 'recipient-person',
            },
          ],
          purchaseSnapshots: [
            {
              id: 'ticket-purchase-1',
              ticketConfigId: 'ticket-config-1',
              personId: 'source-person',
              majorEventSubscriptionId: 'source-subscription',
              status: 'UNDER_REVIEW',
              expectedPersonId: 'target-person',
              expectedMajorEventSubscriptionId: 'target-subscription',
              expectedStatus: 'UNDER_REVIEW',
            },
          ],
        },
      },
    };
    const updatedCandidate = candidate({ status: 'PENDING' });

    tx.mergeCandidate.findUnique.mockResolvedValue(candidate({ status: 'MERGED' }));
    tx.peopleMergeOperation.findFirst.mockResolvedValue(operation);
    tx.people.findUnique.mockResolvedValueOnce(target).mockResolvedValueOnce(source);
    tx.mergeCandidate.update.mockResolvedValue(updatedCandidate);
    tx.eventCancellationParticipant.updateMany.mockResolvedValue({
      count: scenario === 'missing cancellation' ? 0 : 1,
    });
    prisma.$transaction.mockImplementation(async (callback) => callback(tx));

    if (scenario !== 'complete') {
      await expect(service.undoMergeCandidatePeople('candidate-1', 'actor-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(tx.people.update).not.toHaveBeenCalled();
      expect(tx.peopleMergeOperation.update).not.toHaveBeenCalled();
      expect(auditLog.record).not.toHaveBeenCalled();
      return;
    }

    await expect(service.undoMergeCandidatePeople('candidate-1', 'actor-1')).resolves.toBe(updatedCandidate);
    expect(tx.eventCancellationParticipant.updateMany).toHaveBeenCalledWith({
      where: { personId: target.id, eventId: { in: ['canceled-event'] } },
      data: { personId: source.id },
    });
    expect(tx.eventInterest.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['moved-interest'] }, personId: 'target-person' },
      data: { personId: 'source-person' },
    });
    expect(tx.eventInterest.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['duplicate-interest'] }, personId: 'source-person' },
      data: { deletedAt: null },
    });

    expect(auditLog.record).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: AuditLogEntityType.MERGE_CANDIDATE,
        entityId: 'candidate-1',
        operation: AuditLogOperation.UNDO,
        actor: { id: 'actor-1', name: 'Operator', email: 'operator@example.com', type: AuditLogActorType.USER },
        before: { status: 'MERGED' },
        after: { status: 'PENDING' },
        metadata: {
          mergeOperationId: operation.id,
          sourcePersonId: source.id,
          targetPersonId: target.id,
        },
        scope: { permission: Permission.MergeCandidate.Undo },
      }),
      tx,
    );

    expect(tx.eventSubscription.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['event-subscription-1'] },
        personId: target.id,
      },
      data: { personId: source.id },
    });
    expect(tx.eventTicket.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'ticket-1',
        holderPersonId: target.id,
        status: 'ACTIVE',
        revokedAt: null,
        revokedReason: null,
        sourceKey: 'event-subscription:event-ticket-1:source-person',
        originalHolderPersonId: source.id,
      },
      data: { holderPersonId: source.id },
    });
    expect(tx.ticketTransfer.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'ticket-transfer-1',
        senderStatus: 'PENDING',
        senderPersonId: target.id,
        recipientPersonId: 'recipient-person',
      },
      data: { senderPersonId: source.id, recipientPersonId: 'recipient-person' },
    });
    expect(tx.ticketPurchase.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'ticket-purchase-1',
        ticketConfigId: 'ticket-config-1',
        personId: target.id,
        majorEventSubscriptionId: 'target-subscription',
        status: 'UNDER_REVIEW',
      },
      data: { personId: source.id, majorEventSubscriptionId: 'source-subscription' },
    });
    expect(tx.eventAttendance.deleteMany).toHaveBeenCalledWith({
      where: {
        personId: target.id,
        eventId: { in: ['event-1'] },
      },
    });
    expect(tx.eventAttendance.createMany).toHaveBeenCalledWith({
      data: [
        {
          personId: source.id,
          eventId: 'event-1',
          attendedAt: new Date('2026-05-21T10:00:00.000Z'),
          createdAt: new Date('2026-05-21T09:00:00.000Z'),
          createdById: 'actor-1',
          committedById: 'committer-1',
          status: 'ABSENT',
          category: 'REGULAR',
          currentAssessment: 'REQUIREMENTS_CURRENTLY_MET',
          createdByMethod: 'ORAL_CALL',
          collectedLatitude: -22.1,
          collectedLongitude: -51.4,
          collectedAccuracyMeters: 8,
        },
      ],
      skipDuplicates: true,
    });
    expect(tx.sportsTeamRepresentative.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'representative-1',
        personId: 'source-person',
        active: false,
        revokedAt: new Date('2026-05-21T12:00:00.000Z'),
        revokedById: 'actor-1',
      },
      data: {
        active: true,
        assignedAt: new Date('2026-01-01T10:00:00.000Z'),
        assignedById: 'admin-1',
        revokedAt: null,
        revokedById: null,
        createdAt: new Date('2026-01-01T10:00:00.000Z'),
      },
    });
    expect(tx.sportsTournamentParticipant.updateMany).toHaveBeenCalledWith({
      where: { id: 'participant-1', personId: target.id },
      data: { personId: source.id },
    });
    expect(tx.sportsOfficialAssignment.updateMany).toHaveBeenCalledWith({
      where: { id: 'official-1', personId: target.id },
      data: { personId: source.id },
    });
    expect(tx.sportsTeamRepresentative.findUnique).toHaveBeenCalledWith({
      where: { id: 'target-representative' },
      select: { personId: true, active: true, revokedAt: true },
    });
    expect(tx.eventManagerRoleAssignment.update).toHaveBeenCalledWith({
      where: { id: 'role-assignment-1' },
      data: {
        personId: 'source-person',
        validFrom: new Date('2026-05-01T00:00:00.000Z'),
        validUntil: new Date('2026-06-01T00:00:00.000Z'),
        unlimited: false,
        archivedAt: null,
        archivedReason: null,
      },
    });
    expect(tx.eventManagerRoleAssignmentScope.update).toHaveBeenCalledWith({
      where: { id: 'role-scope-1' },
      data: {
        assignmentId: 'role-assignment-1',
        validFrom: null,
        validUntil: null,
        unlimited: true,
        archivedAt: null,
        archivedReason: null,
      },
    });
    expect(tx.eventManagerPermissionGroupMember.update).toHaveBeenCalledWith({
      where: { id: 'group-membership-1' },
      data: {
        personId: 'source-person',
        validFrom: null,
        validUntil: null,
        unlimited: true,
        archivedAt: null,
        archivedReason: null,
      },
    });
    expect(tx.people.update).toHaveBeenCalledWith({
      where: { id: target.id },
      data: expect.objectContaining({
        name: 'Target Before',
        updatedById: 'actor-1',
      }),
    });
    expect(tx.peopleMergeOperation.update).toHaveBeenCalledWith({
      where: { id: operation.id },
      data: {
        status: 'ROLLED_BACK',
        rolledBackAt: new Date('2026-05-21T12:00:00.000Z'),
        rolledBackById: 'actor-1',
      },
    });
    expect(tx.mergeCandidate.update).toHaveBeenCalledWith({
      where: { id: 'candidate-1' },
      data: {
        status: 'PENDING',
        resolvedById: null,
        updatedById: 'actor-1',
      },
      include: {
        personA: true,
        personB: true,
      },
    });
  });

  it('rejects undo when the source is no longer merged into the operation target', async () => {
    const tx = createTransaction();
    prisma.$transaction.mockImplementation(async (callback) => callback(tx));
    tx.mergeCandidate.findUnique.mockResolvedValue(candidate({ status: 'MERGED' }));
    tx.peopleMergeOperation.findFirst.mockResolvedValue({
      id: 'operation-1',
      targetPersonId: 'target-person',
      sourcePersonId: 'source-person',
      targetSnapshot: snapshot(),
      sourceSnapshot: snapshot(),
      movedRelations: emptyMovedRelations(),
    });
    tx.people.findUnique
      .mockResolvedValueOnce(person({ id: 'target-person' }))
      .mockResolvedValueOnce(person({ id: 'source-person', mergedIntoId: 'other-person' }));

    await expect(service.undoMergeCandidatePeople('candidate-1', null)).rejects.toBeInstanceOf(ConflictException);
  });
});

function createPrisma() {
  return {
    mergeCandidate: {
      updateMany: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    people: {
      findMany: jest.fn(),
    },
    $transaction: jest.fn(),
  };
}

function createTransaction() {
  return {
    user: { findUnique: jest.fn().mockResolvedValue({ name: 'Operator', email: 'operator@example.com' }) },
    mergeCandidate: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    people: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    peopleMergeOperation: {
      create: jest.fn().mockResolvedValue({ id: 'merge-operation-1' }),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    certificateManualRecipient: { findMany: jest.fn().mockResolvedValue([]) },
    eventAttendance: {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    eventTicket: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    eventTicketHistory: { create: jest.fn() },
    ticketTransfer: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    ticketPurchase: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    auditLogEntry: { create: jest.fn() },
    eventLecturer: {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    eventInterest: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
    eventCancellationParticipant: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
    eventSubscription: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn(),
    },
    eventGroupSubscription: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn(),
    },
    majorEventSubscription: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn(),
    },
    eventAudienceInvitation: {
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    eventGroupAudienceInvitation: {
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    majorEventAudienceInvitation: {
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    eventManagerRoleAssignment: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    eventManagerRoleAssignmentScope: {
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    eventManagerPermissionGroupMember: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    sportsTeamRepresentative: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue({ personId: 'target-person', active: true, revokedAt: null }),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    sportsTournamentParticipant: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    sportsOfficialAssignment: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
}

type PersonMock = People;

function person(overrides: Partial<PersonMock> = {}): PersonMock {
  return {
    ...personShape(),
    ...overrides,
  };
}

function personShape(): PersonMock {
  return {
    id: 'person-a',
    name: 'Person Name',
    email: null,
    secondaryEmails: [] as string[],
    phone: null,
    identityDocument: null,
    academicId: null,
    userId: null,
    mergedIntoId: null,
    externalRef: null,
    deletedAt: null as Date | null,
    createdAt: new Date('2026-05-21T12:00:00.000Z'),
    createdById: null,
    updatedAt: new Date('2026-05-21T12:00:00.000Z'),
    updatedById: null,
    isCPF: null,
  };
}

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    id: 'candidate-1',
    personAId: 'person-a',
    personBId: 'person-b',
    status: 'PENDING',
    ...overrides,
  };
}

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Person Snapshot',
    email: null,
    secondaryEmails: [],
    identityDocument: null,
    academicId: null,
    userId: null,
    externalRef: null,
    mergedIntoId: null,
    deletedAt: null,
    ...overrides,
  };
}

function emptyMovedRelations() {
  return {
    sourceAttendances: [],
    sourceLectures: [],
    insertedAttendanceEventIds: [],
    insertedLectureEventIds: [],
    movedEventSubscriptionIds: [],
    movedEventGroupSubscriptionIds: [],
    movedMajorEventSubscriptionIds: [],
    movedAudienceInvitationSnapshots: [],
    movedSportsTeamRepresentativeIds: [],
    revokedSportsTeamRepresentativeIds: [],
    sportsTeamRepresentativeSnapshots: [],
    movedSportsTournamentParticipantIds: [],
    sportsTournamentParticipantSnapshots: [],
    movedSportsOfficialAssignmentIds: [],
    sportsOfficialAssignmentSnapshots: [],
  };
}
