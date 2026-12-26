import { BadRequestException, ConflictException, InternalServerErrorException } from '@nestjs/common';
import { AuditLogEntityType, AuditLogOperation, EventFormResponseMode, EventFormTargetType } from '@prisma/client';
import { AuditLogService } from '../audit-log/audit-log.service';
import { CertificateIssuingService } from '../certificate/certificate-issuing.service';
import { PrismaService } from '../prisma/prisma.service';
import { AccountMergeService } from './account-merge.service';
import { AccountMergeScoreRequestDto } from './dto';
const { jest } = import.meta;

describe('AccountMergeService', () => {
  let prisma: ReturnType<typeof createPrismaMock>;
  let service: AccountMergeService;
  let auditLog: { record: jest.Mock };

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-05-21T12:00:00.000Z'));
    prisma = createPrismaMock();
    auditLog = { record: jest.fn().mockResolvedValue(undefined) };
    service = new AccountMergeService(
      prisma as unknown as PrismaService,
      {} as unknown as CertificateIssuingService,
      auditLog as unknown as AuditLogService,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('scores trimmed unique account merge candidates from local user and people data', async () => {
    prisma.user.findUnique.mockResolvedValue({
      role: 'ADMIN',
      createdAt: new Date('2025-01-01T00:00:00.000Z'),
    });
    prisma.people.findMany.mockResolvedValue([
      {
        id: 'person-1',
        name: 'Ada Lovelace',
        email: 'ada@example.com',
        secondaryEmails: ['ada.secondary@example.com', 'ADA@EXAMPLE.COM'],
        phone: '+55 18 99999-0000',
        identityDocument: '123',
        academicId: 'RA123',
        createdAt: new Date('2025-01-01T00:00:00.000Z'),
        _count: {
          attendances: 2,
          eventSubscriptions: 3,
          eventGroupSubscriptions: 1,
          majorEventSubscriptions: 2,
          lectures: 4,
          certificates: 10,
        },
      },
    ]);
    prisma.majorEventSubscription.count.mockResolvedValue(5);

    await expect(
      service.scoreAccountMergeCandidates({
        userIds: [' old-user ', 'old-user'],
      }),
    ).resolves.toEqual({
      scores: {
        'old-user': 362,
      },
    });

    expect(prisma.people.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ userId: 'old-user' }, { externalRef: 'kc:old-user' }],
        }),
      }),
    );
  });

  it('rejects malformed score requests and returns zero for unknown users', async () => {
    const malformedRequest = { userIds: 'old-user' } as unknown as AccountMergeScoreRequestDto;

    await expect(service.scoreAccountMergeCandidates(malformedRequest)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.scoreAccountMergeCandidates({ userIds: [''] })).rejects.toBeInstanceOf(BadRequestException);

    prisma.user.findUnique.mockResolvedValue(null);
    prisma.people.findMany.mockResolvedValue([]);

    await expect(service.scoreAccountMergeCandidates({ userIds: ['missing-user'] })).resolves.toEqual({
      scores: {
        'missing-user': 0,
      },
    });
    expect(prisma.majorEventSubscription.count).not.toHaveBeenCalled();
  });

  it('rejects an unbounded candidate set before any scoring query', async () => {
    const candidates = Array.from({ length: 101 }, (_, index) => `candidate-${index}`);

    await expect(service.scoreAccountMergeCandidates({ userIds: candidates })).rejects.toThrow('no máximo 100');
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('moves a disjoint role assignment without widening the gap between validity windows', async () => {
    const tx = createTransactionMock();
    tx.eventManagerRoleAssignment.findMany
      .mockResolvedValueOnce([
        {
          id: 'source-assignment',
          roleId: 'role-1',
          validFrom: new Date('2026-06-15T00:00:00.000Z'),
          validUntil: new Date('2026-07-01T00:00:00.000Z'),
          unlimited: false,
          scopes: [
            {
              id: 'source-scope',
              scope: 'EVENT',
              eventId: 'event-source',
              majorEventId: null,
              eventGroupId: null,
              validFrom: null,
              validUntil: null,
              unlimited: true,
            },
          ],
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'target-assignment',
          roleId: 'role-1',
          validFrom: new Date('2026-05-01T00:00:00.000Z'),
          validUntil: new Date('2026-06-01T00:00:00.000Z'),
          unlimited: false,
          scopes: [
            {
              id: 'target-scope',
              scope: 'EVENT',
              eventId: 'event-target',
              majorEventId: null,
              eventGroupId: null,
              validFrom: new Date('2026-04-01T00:00:00.000Z'),
              validUntil: null,
              unlimited: true,
            },
          ],
        },
      ]);

    await (
      service as unknown as {
        movePermissionRelations: (transaction: unknown, targetId: string, sourceId: string) => Promise<unknown>;
      }
    ).movePermissionRelations(tx, 'target-person', 'source-person');

    expect(tx.eventManagerRoleAssignment.update).toHaveBeenCalledWith({
      where: { id: 'source-assignment' },
      data: { personId: 'target-person' },
    });
    expect(tx.eventManagerRoleAssignmentScope.update).not.toHaveBeenCalled();
  });

  it('resolves final user ids through merge chains and rejects cycles', async () => {
    prisma.accountUserMerge.findUnique
      .mockResolvedValueOnce({ oldUserId: 'user-a', newUserId: 'user-b' })
      .mockResolvedValueOnce({ oldUserId: 'user-b', newUserId: 'user-c' })
      .mockResolvedValueOnce(null);

    await expect(service.resolveFinalUserId(' user-a ')).resolves.toBe('user-c');
    await expect(service.resolveFinalUserId('  ')).resolves.toBeNull();

    prisma.accountUserMerge.findUnique
      .mockResolvedValueOnce({ oldUserId: 'cycle-a', newUserId: 'cycle-b' })
      .mockResolvedValueOnce({ oldUserId: 'cycle-b', newUserId: 'cycle-a' });

    await expect(service.resolveFinalUserId('cycle-a')).rejects.toBeInstanceOf(InternalServerErrorException);
  });

  it('acknowledges an already applied matching event idempotently', async () => {
    const tx = createTransactionMock();
    tx.externalAccountMergeOperation.findUnique.mockResolvedValue({
      status: 'APPLIED',
      type: 'account.merged',
      oldUserId: 'old-user',
      newUserId: 'new-user',
    });
    prisma.$transaction.mockImplementation(async (callback) => callback(tx));

    await expect(service.acknowledgeAccountMerge(notification(), 'actor-1')).resolves.toEqual({
      eventId: 'event-1',
      type: 'account.merged',
      oldUserId: 'old-user',
      newUserId: 'new-user',
      status: 'success',
    });

    expect(tx.accountUserMerge.create).not.toHaveBeenCalled();
    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('rejects an already applied event with different merge data and records the failure', async () => {
    const tx = createTransactionMock();
    tx.externalAccountMergeOperation.findUnique.mockResolvedValue({
      status: 'APPLIED',
      type: 'account.merged',
      oldUserId: 'other-user',
      newUserId: 'new-user',
    });
    prisma.$transaction.mockImplementation(async (callback) => callback(tx));
    prisma.externalAccountMergeOperation.findUnique.mockResolvedValue({ status: 'FAILED' });

    await expect(service.acknowledgeAccountMerge(notification(), 'actor-1')).rejects.toBeInstanceOf(ConflictException);

    expect(prisma.externalAccountMergeOperation.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          status: 'FAILED',
          errorMessage: expect.stringContaining('already registered with different account merge data'),
        }),
      }),
    );
  });

  it('creates account mapping and reassigns a source person when there is no target person', async () => {
    const tx = createTransactionMock();
    tx.people.findMany.mockResolvedValueOnce([person({ id: 'source-person', userId: 'old-user' })]);
    tx.people.findMany.mockResolvedValueOnce([]);
    tx.user.findUnique.mockResolvedValue(null);
    tx.people.findUnique.mockResolvedValue(null);
    prisma.$transaction.mockImplementation(async (callback) => callback(tx));

    await expect(service.acknowledgeAccountMerge(notification(), 'actor-1')).resolves.toEqual(
      expect.objectContaining({ status: 'success' }),
    );

    expect(tx.accountUserMerge.create).toHaveBeenCalledWith({
      data: {
        oldUserId: 'old-user',
        newUserId: 'new-user',
      },
    });
    expect(tx.people.update).toHaveBeenCalledWith({
      where: { id: 'source-person' },
      data: {
        userId: null,
        externalRef: 'kc:new-user',
        updatedById: 'actor-1',
      },
    });
    expect(tx.externalAccountMergeOperation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          result: 'PERSON_REASSIGNED',
        }),
      }),
    );
    expect(auditLog.record).toHaveBeenCalledWith(
      {
        entityType: AuditLogEntityType.SYSTEM,
        entityId: 'event-1',
        entityLabel: 'Unificação de contas',
        operation: AuditLogOperation.MERGE,
        actor: {
          id: 'actor-1',
          name: 'actor-1',
          type: 'SERVICE',
        },
        summary: 'Unificação de contas aplicada no gerenciador de eventos.',
        scope: { permission: 'account-merge:write' },
        metadata: {
          eventId: 'event-1',
          oldUserId: 'old-user',
          newUserId: 'new-user',
          sourcePersonId: 'source-person',
          targetPersonId: null,
          result: 'PERSON_REASSIGNED',
          peopleMergeOperationId: null,
        },
        force: true,
      },
      tx,
    );
  });

  it('reassigns pending ticket identity when an account merge has no linked people', async () => {
    const tx = createTransactionMock();
    tx.people.findMany.mockResolvedValue([]);
    tx.user.findUnique.mockResolvedValue({ id: 'new-user' });
    prisma.$transaction.mockImplementation(async (callback) => callback(tx));

    await expect(service.acknowledgeAccountMerge(notification(), null)).resolves.toEqual(
      expect.objectContaining({ status: 'success' }),
    );

    expect(tx.ticketTransfer.updateMany).toHaveBeenCalledWith({
      where: { senderStatus: 'PENDING', authorUserId: 'old-user' },
      data: { authorUserId: 'new-user' },
    });
    expect(tx.ticketTransfer.updateMany).toHaveBeenCalledWith({
      where: { senderStatus: 'PENDING', senderUserId: 'old-user' },
      data: { senderUserId: 'new-user' },
    });
    expect(tx.ticketTransfer.updateMany).toHaveBeenCalledWith({
      where: { senderStatus: 'PENDING', recipientUserId: 'old-user' },
      data: { recipientUserId: 'new-user' },
    });
    expect(tx.ticketNotificationOutbox.updateMany).toHaveBeenCalledWith({
      where: { recipientUserId: 'old-user', sentAt: null },
      data: { recipientUserId: 'new-user' },
    });
    expect(tx.ticketRealtimeOutbox.updateMany).toHaveBeenCalledWith({
      where: { recipientUserId: 'old-user', publishedAt: null },
      data: { recipientUserId: 'new-user' },
    });
  });

  it('merges two local people records and moves source relations to the target', async () => {
    const tx = createTransactionMock();
    tx.people.findMany.mockResolvedValueOnce([
      person({
        id: 'source-person',
        email: 'source@example.com',
        secondaryEmails: ['alt@example.com'],
        phone: '123',
        identityDocument: '456',
        academicId: 'RA456',
        userId: 'old-user',
      }),
    ]);
    tx.people.findMany.mockResolvedValueOnce([
      person({
        id: 'target-person',
        email: 'target@example.com',
        secondaryEmails: [],
        phone: null,
        identityDocument: null,
        academicId: null,
        userId: 'new-user',
      }),
    ]);
    tx.user.findUnique.mockResolvedValue({ id: 'new-user' });
    tx.people.findUnique.mockResolvedValue(null);
    tx.sportsTeamRepresentative.findMany
      .mockResolvedValueOnce([
        {
          id: 'representative-1',
          teamId: 'team-1',
          personId: 'source-person',
          active: true,
          assignedAt: new Date('2026-01-01T10:00:00.000Z'),
          assignedById: 'admin-1',
          revokedAt: null,
          revokedById: null,
          createdAt: new Date('2026-01-01T10:00:00.000Z'),
        },
      ])
      .mockResolvedValueOnce([]);
    tx.eventAttendance.findMany
      .mockResolvedValueOnce([
        {
          eventId: 'event-1',
          status: 'ABSENT',
          attendedAt: new Date('2026-01-01T12:00:00.000Z'),
          createdAt: new Date('2026-01-01T12:10:00.000Z'),
          createdById: 'collector-1',
          committedById: 'committer-1',
          createdByMethod: 'MANUAL_INPUT',
          category: 'NON_REGULAR',
          currentAssessment: 'PRICE_TIER_NOT_ELIGIBLE',
          collectedLatitude: -22.1,
          collectedLongitude: -51.4,
          collectedAccuracyMeters: 8,
        },
      ])
      .mockResolvedValueOnce([]);
    tx.eventLecturer.findMany
      .mockResolvedValueOnce([
        {
          eventId: 'event-2',
          createdAt: new Date('2026-01-02T12:00:00.000Z'),
          createdById: 'admin-1',
        },
      ])
      .mockResolvedValueOnce([]);
    tx.eventSubscription.findMany.mockImplementation(({ where }: { where: { personId: string } }) =>
      Promise.resolve(
        where.personId === 'source-person'
          ? [
              {
                id: 'event-subscription-1',
                eventId: 'event-1',
                deletedAt: null,
                imageLicenseAgreementAccepted: false,
              },
            ]
          : [],
      ),
    );
    tx.eventGroupSubscription.findMany.mockResolvedValue([]);
    tx.majorEventSubscription.findMany.mockImplementation(({ where }: { where: { personId: string } }) =>
      Promise.resolve(
        where.personId === 'source-person'
          ? [
              {
                id: 'major-subscription-1',
                majorEventId: 'major-1',
                deletedAt: null,
                amountPaid: null,
                paymentDate: null,
                paymentTier: null,
                desiredCourses: null,
                desiredLectures: null,
                desiredUncategorized: null,
                imageLicenseAgreementAccepted: false,
                subscriptionStatus: 'CONFIRMED',
              },
            ]
          : [],
      ),
    );
    tx.eventFormResponse.findMany.mockResolvedValue([
      {
        id: 'form-response-1',
        formId: 'form-1',
        targetType: EventFormTargetType.EVENT,
        eventId: 'event-1',
        majorEventId: null,
        form: {
          responseMode: EventFormResponseMode.ONE_PER_TARGET,
        },
      },
    ]);
    tx.ticketPurchase.findMany
      .mockResolvedValueOnce([
        {
          id: 'ticket-purchase-1',
          ticketConfigId: 'ticket-config-1',
          personId: 'source-person',
          majorEventSubscriptionId: 'major-subscription-1',
          status: 'UNDER_REVIEW',
        },
      ])
      .mockResolvedValueOnce([]);
    tx.eventFormResponse.findFirst.mockResolvedValue(null);
    tx.eventFormResponse.updateMany.mockResolvedValue({ count: 1 });
    tx.peopleMergeOperation.create.mockResolvedValue({ id: 'merge-operation-1' });
    prisma.$transaction.mockImplementation(async (callback) => callback(tx));

    await expect(service.acknowledgeAccountMerge(notification(), 'actor-1')).resolves.toEqual(
      expect.objectContaining({ status: 'success' }),
    );

    expect(tx.eventAttendance.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            personId: 'target-person',
            eventId: 'event-1',
            status: 'ABSENT',
            category: 'NON_REGULAR',
            currentAssessment: 'PRICE_TIER_NOT_ELIGIBLE',
            committedById: 'committer-1',
            createdByMethod: 'MANUAL_INPUT',
            collectedLatitude: -22.1,
            collectedLongitude: -51.4,
            collectedAccuracyMeters: 8,
          }),
        ],
        skipDuplicates: true,
      }),
    );
    expect(tx.eventSubscription.update).toHaveBeenCalledWith({
      where: { id: 'event-subscription-1' },
      data: { personId: 'target-person' },
    });
    expect(tx.sportsTeamRepresentative.update).toHaveBeenCalledWith({
      where: { id: 'representative-1' },
      data: { personId: 'target-person' },
    });
    expect(tx.eventFormResponse.updateMany).toHaveBeenCalledWith({
      where: { id: 'form-response-1', personId: 'source-person' },
      data: { personId: 'target-person' },
    });
    expect(tx.ticketPurchase.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'ticket-purchase-1',
        ticketConfigId: 'ticket-config-1',
        personId: 'source-person',
        majorEventSubscriptionId: 'major-subscription-1',
        status: 'UNDER_REVIEW',
      },
      data: { personId: 'target-person' },
    });
    expect(tx.peopleMergeOperation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          targetPersonId: 'target-person',
          sourcePersonId: 'source-person',
          movedRelations: expect.objectContaining({
            insertedAttendanceEventIds: ['event-1'],
            insertedLectureEventIds: ['event-2'],
            movedMajorEventSubscriptionIds: ['major-subscription-1'],
            movedEventFormResponseIds: ['form-response-1'],
            coalescedEventFormResponseIds: [],
            movedSportsTeamRepresentativeIds: ['representative-1'],
            revokedSportsTeamRepresentativeIds: [],
            ticketRelations: expect.objectContaining({
              purchaseSnapshots: [
                expect.objectContaining({
                  id: 'ticket-purchase-1',
                  personId: 'source-person',
                  expectedPersonId: 'target-person',
                  majorEventSubscriptionId: 'major-subscription-1',
                }),
              ],
            }),
          }),
        }),
      }),
    );
    expect(tx.externalAccountMergeOperation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          result: 'PEOPLE_MERGED',
          peopleMergeOperationId: 'merge-operation-1',
        }),
      }),
    );
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: AuditLogEntityType.SYSTEM,
        entityId: 'event-1',
        operation: AuditLogOperation.MERGE,
        metadata: expect.objectContaining({
          result: 'PEOPLE_MERGED',
          sourcePersonId: 'source-person',
          targetPersonId: 'target-person',
        }),
      }),
      tx,
    );
  });

  it('coalesces conflicting one-per-target form responses while merging accounts', async () => {
    const tx = createTransactionMock();
    tx.eventFormResponse.findMany.mockResolvedValue([
      {
        id: 'source-response',
        formId: 'form-1',
        targetType: EventFormTargetType.EVENT,
        eventId: 'event-1',
        majorEventId: null,
        form: {
          responseMode: EventFormResponseMode.ONE_PER_TARGET,
        },
      },
    ]);
    tx.eventFormResponse.findFirst.mockResolvedValue({ id: 'target-response' });
    tx.eventFormResponse.deleteMany.mockResolvedValue({ count: 1 });

    await expect(service['moveEventFormResponses'](tx as never, 'target-person', 'source-person')).resolves.toEqual({
      movedIds: [],
      coalescedIds: ['source-response'],
    });

    expect(tx.eventFormResponse.deleteMany).toHaveBeenCalledWith({
      where: { id: 'source-response', personId: 'source-person' },
    });
    expect(tx.eventFormResponse.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'source-response' },
      }),
    );
  });

  it('moves interests and records duplicate retirement for account merge undo', async () => {
    const tx = createTransactionMock();
    tx.eventInterest.findMany
      .mockResolvedValueOnce([
        { id: 'moved-interest', eventId: 'event-1', eventGroupId: null, majorEventId: null, deletedAt: null },
        { id: 'retired-interest', eventId: 'event-2', eventGroupId: null, majorEventId: null, deletedAt: null },
      ])
      .mockResolvedValueOnce([
        { id: 'existing-interest', eventId: 'event-2', eventGroupId: null, majorEventId: null, deletedAt: null },
      ]);

    const result = await service['moveRelations'](tx as never, 'target-person', 'source-person');

    expect(result.movedEventInterestIds).toEqual(['moved-interest']);
    expect(result.retiredEventInterestIds).toEqual(['retired-interest']);
    expect(tx.eventInterest.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['moved-interest'] }, personId: 'source-person' },
      data: { personId: 'target-person' },
    });
    expect(tx.eventInterest.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['retired-interest'] }, personId: 'source-person', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    });
  });

  it('moves audience invitations during account merges without resetting notification state', async () => {
    const tx = createTransactionMock();
    const createdAt = new Date('2026-01-01T10:00:00.000Z');
    const notifiedAt = new Date('2026-01-02T10:00:00.000Z');
    tx.eventAudienceInvitation.findMany
      .mockResolvedValueOnce([
        {
          eventId: 'event-1',
          personId: 'source-person',
          createdAt,
          createdById: 'creator-1',
          notifiedAt,
          notificationAttemptedAt: null,
        },
      ])
      .mockResolvedValueOnce([]);
    tx.eventGroupAudienceInvitation.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    tx.majorEventAudienceInvitation.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    const result = await service['moveRelations'](tx as never, 'target-person', 'source-person');

    expect(result.movedAudienceInvitationSnapshots).toEqual([
      {
        targetType: 'EVENT',
        targetId: 'event-1',
        personId: 'source-person',
        createdAt: createdAt.toISOString(),
        createdById: 'creator-1',
        notifiedAt: notifiedAt.toISOString(),
        notificationAttemptedAt: null,
      },
    ]);
    expect(tx.eventAudienceInvitation.update).toHaveBeenCalledWith({
      where: { eventId_personId: { eventId: 'event-1', personId: 'source-person' } },
      data: { personId: 'target-person' },
    });
  });

  it('coalesces overlapping event and major-event subscriptions without moving duplicates', async () => {
    const tx = createTransactionMock();
    tx.eventGroupSubscription.findMany
      .mockResolvedValueOnce([
        {
          id: 'source-group-subscription',
          eventGroupId: 'group-1',
          deletedAt: null,
          imageLicenseAgreementAccepted: false,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'target-group-subscription',
          eventGroupId: 'group-1',
          deletedAt: null,
          imageLicenseAgreementAccepted: true,
        },
      ]);
    tx.eventSubscription.findMany
      .mockResolvedValueOnce([
        {
          id: 'source-event-subscription',
          eventId: 'event-1',
          deletedAt: null,
          imageLicenseAgreementAccepted: false,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'target-event-subscription',
          eventId: 'event-1',
          deletedAt: null,
          imageLicenseAgreementAccepted: true,
        },
      ]);
    tx.majorEventSubscription.findMany
      .mockResolvedValueOnce([
        {
          id: 'source-major-subscription',
          majorEventId: 'major-1',
          deletedAt: null,
          amountPaid: 100,
          paymentDate: null,
          paymentTier: null,
          desiredCourses: null,
          desiredLectures: null,
          desiredUncategorized: null,
          imageLicenseAgreementAccepted: false,
          subscriptionStatus: 'CONFIRMED',
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'target-major-subscription',
          majorEventId: 'major-1',
          deletedAt: null,
          amountPaid: null,
          paymentDate: null,
          paymentTier: null,
          desiredCourses: 2,
          desiredLectures: null,
          desiredUncategorized: null,
          imageLicenseAgreementAccepted: true,
          subscriptionStatus: 'WAITING_RECEIPT_UPLOAD',
        },
      ]);
    tx.majorEventSubscriptionEventSelection.findMany
      .mockResolvedValueOnce([
        { id: 'source-selection-new', eventId: 'event-2', deletedAt: null },
        { id: 'source-selection-overlap', eventId: 'event-3', deletedAt: null },
      ])
      .mockResolvedValueOnce([{ eventId: 'event-3' }]);

    await expect(
      service['coalesceEventGroupSubscriptions'](tx as never, 'target-person', 'source-person'),
    ).resolves.toEqual([]);
    await expect(service['coalesceEventSubscriptions'](tx as never, 'target-person', 'source-person')).resolves.toEqual(
      [],
    );
    await expect(
      service['coalesceMajorEventSubscriptions'](tx as never, 'target-person', 'source-person'),
    ).resolves.toEqual([]);

    expect(tx.eventSubscription.update).toHaveBeenCalledWith({
      where: { id: 'source-event-subscription' },
      data: { deletedAt: expect.any(Date) },
    });
    expect(tx.eventSubscription.updateMany).toHaveBeenCalledWith({
      where: { eventGroupSubscriptionId: 'source-group-subscription' },
      data: { eventGroupSubscriptionId: 'target-group-subscription' },
    });
    expect(tx.majorEventSubscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'target-major-subscription' },
        data: expect.objectContaining({ amountPaid: 100, subscriptionStatus: 'CONFIRMED' }),
      }),
    );
    expect(tx.majorEventSubscriptionEventSelection.update).toHaveBeenCalledWith({
      where: { id: 'source-selection-new' },
      data: { subscriptionId: 'target-major-subscription' },
    });
    expect(tx.majorEventSubscriptionEventSelection.update).toHaveBeenCalledWith({
      where: { id: 'source-selection-overlap' },
      data: { deletedAt: expect.any(Date) },
    });
    expect(tx.majorEventReceipt.updateMany).toHaveBeenCalledWith({
      where: { subscriptionId: 'source-major-subscription' },
      data: { subscriptionId: 'target-major-subscription', personId: 'target-person' },
    });
    expect(tx.majorEventReceiptValidationAction.updateMany).toHaveBeenCalledWith({
      where: { subscriptionId: 'source-major-subscription' },
      data: { subscriptionId: 'target-major-subscription' },
    });
    expect(tx.sportsTournamentParticipant.updateMany).toHaveBeenCalledWith({
      where: { majorEventSubscriptionId: 'source-major-subscription' },
      data: { majorEventSubscriptionId: 'target-major-subscription' },
    });
  });

  it('keeps the confirmed subscription financial tuple when the other registration is unpaid', async () => {
    const tx = createTransactionMock();
    const paymentDate = new Date('2026-01-01T00:00:00.000Z');
    const source = {
      id: 'source-major-subscription',
      majorEventId: 'major-1',
      deletedAt: null,
      amountPaid: 1000,
      paymentDate,
      paymentTier: 'Basic',
      receiptRejectionReason: null,
      receiptValidatedAt: new Date('2026-01-02T00:00:00.000Z'),
      receiptValidatedBy: 'validator-1',
      subscriptionStatus: 'CONFIRMED',
    };
    const target = {
      id: 'target-major-subscription',
      majorEventId: 'major-1',
      deletedAt: null,
      amountPaid: 2500,
      paymentDate: null,
      paymentTier: 'Premium',
      receiptRejectionReason: 'old rejection',
      receiptValidatedAt: null,
      receiptValidatedBy: null,
      subscriptionStatus: 'WAITING_RECEIPT_UPLOAD',
    };
    tx.majorEventSubscription.findMany.mockResolvedValueOnce([source]).mockResolvedValueOnce([target]);

    await service['coalesceMajorEventSubscriptions'](tx as never, 'target-person', 'source-person');

    expect(tx.majorEventSubscription.update).toHaveBeenCalledWith({
      where: { id: target.id },
      data: expect.objectContaining({
        subscriptionStatus: 'CONFIRMED',
        amountPaid: 1000,
        paymentDate,
        paymentTier: 'Basic',
        receiptRejectionReason: null,
        receiptValidatedAt: source.receiptValidatedAt,
        receiptValidatedBy: 'validator-1',
      }),
    });
  });

  it('rejects conflicting confirmed payment tuples instead of combining their fields', async () => {
    const tx = createTransactionMock();
    tx.majorEventSubscription.findMany
      .mockResolvedValueOnce([
        {
          id: 'source-major-subscription',
          majorEventId: 'major-1',
          deletedAt: null,
          amountPaid: 1000,
          paymentDate: new Date('2026-01-01T00:00:00.000Z'),
          paymentTier: 'Basic',
          subscriptionStatus: 'CONFIRMED',
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'target-major-subscription',
          majorEventId: 'major-1',
          deletedAt: null,
          amountPaid: 2500,
          paymentDate: new Date('2026-01-02T00:00:00.000Z'),
          paymentTier: 'Premium',
          subscriptionStatus: 'CONFIRMED',
        },
      ]);

    await expect(
      service['coalesceMajorEventSubscriptions'](tx as never, 'target-person', 'source-person'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.majorEventSubscription.update).not.toHaveBeenCalled();
  });

  it('rejects same-status unpaid registrations with conflicting selected payment tuples', async () => {
    const tx = createTransactionMock();
    tx.majorEventSubscription.findMany
      .mockResolvedValueOnce([
        {
          id: 'source-major-subscription',
          majorEventId: 'major-1',
          deletedAt: null,
          amountPaid: 1000,
          paymentDate: null,
          paymentTier: 'Basic',
          subscriptionStatus: 'WAITING_RECEIPT_UPLOAD',
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'target-major-subscription',
          majorEventId: 'major-1',
          deletedAt: null,
          amountPaid: 2500,
          paymentDate: null,
          paymentTier: 'Premium',
          subscriptionStatus: 'WAITING_RECEIPT_UPLOAD',
        },
      ]);

    await expect(
      service['coalesceMajorEventSubscriptions'](tx as never, 'target-person', 'source-person'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.majorEventSubscription.update).not.toHaveBeenCalled();
  });

  it('does not record form responses that changed ownership during account merge', async () => {
    const tx = createTransactionMock();
    tx.eventFormResponse.findMany.mockResolvedValue([
      {
        id: 'source-response',
        formId: 'form-1',
        targetType: EventFormTargetType.EVENT,
        eventId: 'event-1',
        majorEventId: null,
        form: {
          responseMode: EventFormResponseMode.ONE_PER_TARGET,
        },
      },
    ]);
    tx.eventFormResponse.findFirst.mockResolvedValue(null);
    tx.eventFormResponse.updateMany.mockResolvedValue({ count: 0 });

    await expect(service['moveEventFormResponses'](tx as never, 'target-person', 'source-person')).resolves.toEqual({
      movedIds: [],
      coalescedIds: [],
    });

    expect(tx.eventFormResponse.updateMany).toHaveBeenCalledWith({
      where: { id: 'source-response', personId: 'source-person' },
      data: { personId: 'target-person' },
    });
  });

  it('records conflicting account mappings as failed acknowledgements', async () => {
    const tx = createTransactionMock();
    tx.accountUserMerge.findUnique.mockResolvedValue({
      oldUserId: 'old-user',
      newUserId: 'different-user',
    });
    prisma.$transaction.mockImplementation(async (callback) => callback(tx));
    prisma.externalAccountMergeOperation.findUnique.mockResolvedValue(null);

    await expect(service.acknowledgeAccountMerge(notification(), null)).rejects.toBeInstanceOf(ConflictException);

    expect(prisma.externalAccountMergeOperation.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: 'FAILED',
          createdById: undefined,
          updatedById: undefined,
          errorMessage: expect.stringContaining('already merged into different-user'),
        }),
      }),
    );
  });

  it('rejects invalid account merge notifications before opening a transaction', async () => {
    await expect(
      service.acknowledgeAccountMerge({ ...notification(), type: 'unknown' }, 'actor-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.acknowledgeAccountMerge({ ...notification(), oldUserId: 'same-user', newUserId: 'same-user' }, 'actor-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.acknowledgeAccountMerge({ ...notification(), occurredAt: 'not-a-date' }, 'actor-1'),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

function createPrismaMock() {
  return {
    user: {
      findUnique: jest.fn(),
    },
    people: {
      findMany: jest.fn(),
    },
    majorEventSubscription: {
      count: jest.fn(),
    },
    accountUserMerge: {
      findUnique: jest.fn(),
    },
    externalAccountMergeOperation: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
    },
    $transaction: jest.fn(),
  };
}

function createTransactionMock() {
  const delegate = () => ({
    findMany: jest.fn().mockResolvedValue([]),
    findFirst: jest.fn().mockResolvedValue(null),
    update: jest.fn(),
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    delete: jest.fn(),
    deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
  });

  return {
    $queryRaw: jest.fn().mockResolvedValue([]),
    externalAccountMergeOperation: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      update: jest.fn(),
    },
    accountUserMerge: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue(null),
    },
    people: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn(),
    },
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
    ticketNotificationOutbox: { updateMany: jest.fn() },
    ticketRealtimeOutbox: { updateMany: jest.fn() },
    ticketTransferAuthorCooldown: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn(),
      delete: jest.fn(),
    },
    auditLogEntry: { create: jest.fn() },
    eventInterest: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
    eventLecturer: {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    eventCancellationParticipant: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
    eventSubscription: delegate(),
    eventGroupSubscription: delegate(),
    majorEventSubscription: delegate(),
    eventAudienceInvitation: delegate(),
    eventGroupAudienceInvitation: delegate(),
    majorEventAudienceInvitation: delegate(),
    majorEventSubscriptionEventSelection: delegate(),
    majorEventReceipt: delegate(),
    majorEventReceiptValidationAction: delegate(),
    sportsTournamentParticipant: delegate(),
    eventFormResponse: delegate(),
    eventManagerRoleAssignment: delegate(),
    eventManagerRoleAssignmentScope: delegate(),
    eventManagerPermissionGroupMember: delegate(),
    sportsOfficialAssignment: delegate(),
    sportsTeamRepresentative: delegate(),
    peopleMergeOperation: {
      create: jest.fn(),
    },
  };
}

function notification(overrides: Record<string, unknown> = {}) {
  return {
    eventId: 'event-1',
    type: 'account.merged',
    oldUserId: 'old-user',
    newUserId: 'new-user',
    occurredAt: '2026-05-21T12:00:00.000Z',
    ...overrides,
  };
}

function person(overrides: Record<string, unknown> = {}) {
  return {
    id: 'person-1',
    name: 'Person',
    email: 'person@example.com',
    secondaryEmails: [],
    phone: null,
    identityDocument: null,
    academicId: null,
    userId: null,
    externalRef: null,
    mergedIntoId: null,
    deletedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    ...overrides,
  };
}
