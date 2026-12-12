import { mcpJobAttribution } from './mcp-job-attribution';
import { EventManagerKeycloakRole, Permission } from '@cacic-fct/shared-permissions';
import { AuditLogActorType, AuditLogEntityType, AuditLogOperation, AuditLogRevertMode, Prisma } from '@prisma/client';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { AuditLogExplorerRevertedStatus } from './audit-log.models';
import { AuditLogService } from './audit-log.service';
import { AuditLogMetadataCategory } from './audit-log.types';
import { AUDIT_BATCH_TRANSACTION } from './audit-transaction-context';
const { jest } = import.meta;

describe('AuditLogService', () => {
  let prisma: ReturnType<typeof createPrisma>;
  let authorizationPolicy: { assertPermissions: jest.Mock; isSuperAdmin: jest.Mock };
  let typesenseSearch: ReturnType<typeof createTypesenseSearch>;
  let attendanceRealtime: { notifyAllConnectedPeople: jest.Mock };
  let frozenResources: ReturnType<typeof createFrozenResources>;
  let attendanceCategories: { refreshForEvent: jest.Mock };
  let ticketIssuance: { alignActiveTicketExpirations: jest.Mock; lockEventExpirationAlignment: jest.Mock };
  let service: AuditLogService;

  beforeEach(() => {
    prisma = createPrisma();
    authorizationPolicy = { assertPermissions: jest.fn(), isSuperAdmin: jest.fn().mockReturnValue(true) };
    typesenseSearch = createTypesenseSearch();
    attendanceRealtime = { notifyAllConnectedPeople: jest.fn() };
    frozenResources = createFrozenResources();
    attendanceCategories = { refreshForEvent: jest.fn().mockResolvedValue(undefined) };
    ticketIssuance = {
      alignActiveTicketExpirations: jest.fn().mockResolvedValue(0),
      lockEventExpirationAlignment: jest.fn().mockResolvedValue(undefined),
    };
    service = new AuditLogService(
      prisma as never,
      authorizationPolicy as never,
      attendanceCategories as never,
      typesenseSearch as never,
      attendanceRealtime as never,
      frozenResources as never,
      ticketIssuance as never,
    );
  });

  it('preserves approved MCP attribution on background job audit records', async () => {
    await mcpJobAttribution.run(
      { source: 'mcp', proposalId: 'p', approvedById: 'admin', approvedByName: 'Admin' },
      () =>
        service.record({
          entityType: AuditLogEntityType.CERTIFICATE_CONFIG,
          entityId: 'config',
          operation: AuditLogOperation.FINALIZE,
          actor: { id: 'admin', name: 'Admin', type: AuditLogActorType.USER },
          force: true,
          metadata: { runId: 'run' },
        }),
    );
    expect(prisma.auditLogEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        summary: 'Alteração MCP aprovada por Admin.',
        metadata: { source: 'mcp', proposalId: 'p', approvedById: 'admin', approvedByName: 'Admin', runId: 'run' },
      }),
    });
  });

  it('records field-level changes while ignoring bookkeeping fields', async () => {
    await service.record({
      entityType: AuditLogEntityType.PERSON,
      entityId: 'person-1',
      entityLabel: 'Ana Silva',
      operation: AuditLogOperation.UPDATE,
      actor: {
        id: 'admin-1',
        name: 'Renan Yudi',
        email: 'renan@example.com',
        type: AuditLogActorType.USER,
      },
      before: {
        name: 'Ana Silva',
        email: null,
        description: 'Unchanged lengthy content',
        updatedAt: '2026-06-21T17:00:00.000Z',
        updatedById: 'admin-0',
        paymentInfo: {
          bankName: 'Banco A',
        },
      },
      after: {
        name: 'Ana Clara Silva',
        email: 'ana@unesp.br',
        description: 'Unchanged lengthy content',
        updatedAt: '2026-06-21T17:10:00.000Z',
        updatedById: 'admin-1',
        paymentInfo: {
          bankName: 'Banco B',
        },
      },
      scope: {
        permission: Permission.Person.Update,
      },
      summary: 'Pessoa atualizada pelo painel administrativo.',
      squashWindowMs: 0,
    });

    expect(prisma.auditLogEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entityType: AuditLogEntityType.PERSON,
        entityId: 'person-1',
        actorId: 'admin-1',
        actorName: 'Renan Yudi',
        permission: Permission.Person.Update,
        changedFields: ['email', 'name', 'paymentInfo.bankName'],
        before: { name: 'Ana Silva', email: null, paymentInfo: { bankName: 'Banco A' } },
        after: { name: 'Ana Clara Silva', email: 'ana@unesp.br', paymentInfo: { bankName: 'Banco B' } },
      }),
    });
    expect(createdChanges(prisma)).toEqual([
      expect.objectContaining({ field: 'email', before: null, after: 'ana@unesp.br' }),
      expect.objectContaining({ field: 'name', before: 'Ana Silva', after: 'Ana Clara Silva' }),
      expect.objectContaining({ field: 'paymentInfo.bankName', before: 'Banco A', after: 'Banco B' }),
    ]);
    expect(createdChanges(prisma).some((change) => change.field === 'updatedAt')).toBe(false);
    expect(createdChanges(prisma).some((change) => change.field === 'updatedById')).toBe(false);
  });

  it('defers Typesense synchronization for transaction-scoped audit records until the row is committed', async () => {
    const tx = createPrisma();
    tx.auditLogEntry.create.mockResolvedValue(createAuditEntry({ id: 'audit-tx' }));
    prisma.auditLogEntry.findUnique.mockResolvedValue(createAuditEntry({ id: 'audit-tx', entityLabel: 'Committed' }));

    await service.record(
      {
        entityType: AuditLogEntityType.PERSON,
        entityId: 'person-1',
        entityLabel: 'Ana Silva',
        operation: AuditLogOperation.UPDATE,
        actor: {
          id: 'admin-1',
          name: 'Renan Yudi',
          email: 'renan@example.com',
          type: AuditLogActorType.USER,
        },
        before: {
          name: 'Ana Silva',
        },
        after: {
          name: 'Ana Clara Silva',
        },
        squashWindowMs: 0,
      },
      tx as never,
    );

    expect(typesenseSearch.upsertAuditLogEntry).not.toHaveBeenCalled();

    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    expect(prisma.auditLogEntry.findUnique).toHaveBeenCalledWith({
      where: { id: 'audit-tx' },
    });
    expect(typesenseSearch.upsertAuditLogEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'audit-tx',
        entityLabel: 'Committed',
      }),
    );
  });

  it('keeps batch audit entries independent and lets the durable outbox synchronize them', async () => {
    const tx = { ...createPrisma(), [AUDIT_BATCH_TRANSACTION]: 'batch-1' };
    await service.record(
      {
        entityType: AuditLogEntityType.EVENT_GROUP,
        entityId: 'group-1',
        operation: AuditLogOperation.UPDATE,
        actor: { id: 'admin-1', name: 'Organizador', type: AuditLogActorType.USER },
        before: { name: 'Anterior' },
        after: { name: 'Importado' },
        metadata: { source: 'JSON' },
      },
      tx as never,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(tx.auditLogEntry.findFirst).not.toHaveBeenCalled();
    expect(tx.auditLogEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ metadata: { source: 'JSON', dataTransferBatchId: 'batch-1' } }),
    });
    expect(typesenseSearch.upsertAuditLogEntry).not.toHaveBeenCalled();
    expect(prisma.auditLogEntry.findUnique).not.toHaveBeenCalled();
  });

  it('does not squash a later manual edit into an import batch audit entry', async () => {
    prisma.auditLogEntry.findFirst.mockResolvedValue(
      createAuditEntry({
        entityType: AuditLogEntityType.EVENT_GROUP,
        entityId: 'group-1',
        operation: AuditLogOperation.UPDATE,
        actorId: 'admin-1',
        actorName: 'Organizador',
        lastRecordedAt: new Date(),
        metadata: { dataTransferBatchId: 'batch-1' },
        before: { name: 'Anterior' },
        after: { name: 'Importado' },
      }),
    );
    await service.record({
      entityType: AuditLogEntityType.EVENT_GROUP,
      entityId: 'group-1',
      operation: AuditLogOperation.UPDATE,
      actor: { id: 'admin-1', name: 'Organizador', type: AuditLogActorType.USER },
      before: { name: 'Importado' },
      after: { name: 'Manual' },
    });
    expect(prisma.auditLogEntry.update).not.toHaveBeenCalled();
    expect(prisma.auditLogEntry.create).toHaveBeenCalled();
  });

  it.each([
    ['MCP then manual', true, false],
    ['manual then MCP', false, true],
    ['separate MCP approvals', true, true],
  ])(
    'keeps %s audit entries distinct despite an otherwise compatible squash context',
    async (_name, previousMcp, incomingMcp) => {
      const previousMetadata = previousMcp ? { source: 'mcp', proposalId: 'proposal-original' } : null;
      const incomingMetadata = incomingMcp ? { source: 'mcp', proposalId: 'proposal-new' } : undefined;
      prisma.auditLogEntry.findFirst.mockResolvedValue(
        createAuditEntry({
          entityType: AuditLogEntityType.EVENT,
          entityId: 'event-1',
          operation: AuditLogOperation.UPDATE,
          actorId: 'admin-1',
          actorName: 'Admin',
          permission: Permission.Event.Update,
          eventId: 'event-1',
          lastRecordedAt: new Date(),
          before: { description: 'Descrição anterior' },
          after: { description: 'Primeira revisão' },
          changedFields: ['description'],
          metadata: previousMetadata,
        }),
      );

      // Deliberately use the normal squash window to protect both sides of the boundary.
      await service.record({
        entityType: AuditLogEntityType.EVENT,
        entityId: 'event-1',
        operation: AuditLogOperation.UPDATE,
        actor: { id: 'admin-1', name: 'Admin', type: AuditLogActorType.USER },
        before: { description: 'Primeira revisão' },
        after: { description: 'Segunda revisão' },
        scope: { permission: Permission.Event.Update, eventId: 'event-1' },
        metadata: incomingMetadata,
      });

      expect(prisma.auditLogEntry.findFirst).toHaveBeenCalled();
      expect(prisma.auditLogEntry.update).not.toHaveBeenCalled();
      expect(prisma.auditLogEntry.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          before: { description: 'Primeira revisão' },
          after: { description: 'Segunda revisão' },
          ...(incomingMcp ? { metadata: incomingMetadata } : {}),
        }),
      });
    },
  );

  it.each([true, false])(
    'preserves notification approval across adjacent edits (first edit notified: %s)',
    async (first) => {
      const metadata = { notification: { workflow: 'event-subscriber-information', decision: 'REQUESTED' } };
      prisma.auditLogEntry.findFirst.mockResolvedValue(
        createAuditEntry({
          entityType: AuditLogEntityType.EVENT,
          entityId: 'event-1',
          operation: AuditLogOperation.UPDATE,
          actorId: 'admin-1',
          actorName: 'Admin',
          permission: Permission.Event.Update,
          eventId: 'event-1',
          lastRecordedAt: new Date(),
          before: { subscriberInformation: 'A' },
          after: { subscriberInformation: 'B' },
          changedFields: ['subscriberInformation'],
          metadata: first ? metadata : null,
        }),
      );
      await service.record({
        entityType: AuditLogEntityType.EVENT,
        entityId: 'event-1',
        operation: AuditLogOperation.UPDATE,
        actor: { id: 'admin-1', name: 'Admin', type: AuditLogActorType.USER },
        before: { subscriberInformation: 'B' },
        after: { subscriberInformation: 'C' },
        scope: { permission: Permission.Event.Update, eventId: 'event-1' },
        metadata: first ? undefined : metadata,
      });
      expect(prisma.auditLogEntry.update).not.toHaveBeenCalled();
      expect(prisma.auditLogEntry.create).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps structured location edits separate from legacy combined snapshots', async () => {
    prisma.auditLogEntry.findFirst.mockResolvedValue(
      createAuditEntry({
        entityType: AuditLogEntityType.EVENT,
        entityId: 'event-1',
        lastRecordedAt: new Date(),
        changedFields: ['locationDescription'],
        before: { locationDescription: 'Auditório A - Bloco 1' },
        after: { locationDescription: 'Auditório B - Bloco 2' },
        metadata: { eventLocationFormat: 'legacy-combined' },
      }),
    );

    await service.record({
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      operation: AuditLogOperation.UPDATE,
      actor: { id: 'admin-1', name: 'Admin', type: AuditLogActorType.USER },
      before: { locationName: 'Auditório B', locationDescription: 'Bloco 2' },
      after: { locationName: 'Auditório C', locationDescription: 'Bloco 2' },
    });

    expect(prisma.auditLogEntry.update).not.toHaveBeenCalled();
    expect(prisma.auditLogEntry.create).toHaveBeenCalled();
  });

  it('blocks an individual import audit entry from bypassing the atomic batch undo', async () => {
    prisma.auditLogEntry.findUnique.mockResolvedValue(
      createAuditEntry({ metadata: { dataTransferBatchId: 'batch-1' } }),
    );
    await expect(
      service.revertEntry({ entryId: 'audit-1', mode: AuditLogRevertMode.ENTRY_ONLY }, {
        sub: 'admin-1',
        roleSet: new Set([EventManagerKeycloakRole.SuperAdmin]),
      } as AuthenticatedUser),
    ).rejects.toThrow('Desfaça o lote');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('retries transaction-scoped Typesense synchronization when the committed row is not visible yet', async () => {
    jest.useFakeTimers();
    const tx = createPrisma();
    tx.auditLogEntry.create.mockResolvedValue(createAuditEntry({ id: 'audit-retry' }));
    prisma.auditLogEntry.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(createAuditEntry({ id: 'audit-retry', entityLabel: 'Committed after retry' }));

    try {
      await service.record(
        {
          entityType: AuditLogEntityType.PERSON,
          entityId: 'person-1',
          entityLabel: 'Ana Silva',
          operation: AuditLogOperation.UPDATE,
          actor: {
            id: 'admin-1',
            name: 'Renan Yudi',
            email: 'renan@example.com',
            type: AuditLogActorType.USER,
          },
          before: {
            name: 'Ana Silva',
          },
          after: {
            name: 'Ana Clara Silva',
          },
          squashWindowMs: 0,
        },
        tx as never,
      );

      await jest.advanceTimersByTimeAsync(0);
      expect(typesenseSearch.upsertAuditLogEntry).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(25);

      expect(prisma.auditLogEntry.findUnique).toHaveBeenCalledTimes(2);
      expect(typesenseSearch.upsertAuditLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'audit-retry',
          entityLabel: 'Committed after retry',
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('retries transaction-scoped Typesense synchronization when the committed row is still stale', async () => {
    jest.useFakeTimers();
    const tx = createPrisma();
    const expectedLastRecordedAt = new Date('2026-06-22T12:00:00.000Z');
    tx.auditLogEntry.create.mockResolvedValue(
      createAuditEntry({ id: 'audit-stale', lastRecordedAt: expectedLastRecordedAt }),
    );
    prisma.auditLogEntry.findUnique
      .mockResolvedValueOnce(
        createAuditEntry({
          id: 'audit-stale',
          entityLabel: 'Stale before commit',
          lastRecordedAt: new Date('2026-06-22T11:59:59.000Z'),
        }),
      )
      .mockResolvedValueOnce(createAuditEntry({ id: 'audit-stale', entityLabel: 'Committed after retry' }));

    try {
      await service.record(
        {
          entityType: AuditLogEntityType.PERSON,
          entityId: 'person-1',
          entityLabel: 'Ana Silva',
          operation: AuditLogOperation.UPDATE,
          actor: {
            id: 'admin-1',
            name: 'Renan Yudi',
            email: 'renan@example.com',
            type: AuditLogActorType.USER,
          },
          before: {
            name: 'Ana Silva',
          },
          after: {
            name: 'Ana Clara Silva',
          },
          squashWindowMs: 0,
        },
        tx as never,
      );

      await jest.advanceTimersByTimeAsync(0);
      expect(typesenseSearch.upsertAuditLogEntry).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(25);

      expect(prisma.auditLogEntry.findUnique).toHaveBeenCalledTimes(2);
      expect(typesenseSearch.upsertAuditLogEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'audit-stale',
          entityLabel: 'Committed after retry',
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('skips no-op audit records unless they are forced', async () => {
    await service.record({
      entityType: AuditLogEntityType.PERSON,
      entityId: 'person-1',
      operation: AuditLogOperation.UPDATE,
      actor: null,
      before: {
        name: 'Ana Silva',
      },
      after: {
        name: 'Ana Silva',
      },
    });

    expect(prisma.auditLogEntry.create).not.toHaveBeenCalled();

    await service.record({
      entityType: AuditLogEntityType.SYSTEM,
      entityId: 'import-1',
      operation: AuditLogOperation.IMPORT,
      actor: null,
      force: true,
      metadata: {
        importedRows: 2,
      },
      squashWindowMs: 0,
    });

    expect(prisma.auditLogEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: null,
        actorName: 'Sistema',
        actorEmail: null,
        actorType: AuditLogActorType.SYSTEM,
        before: Prisma.JsonNull,
        after: Prisma.JsonNull,
        changes: [],
        changedFields: [],
        metadata: {
          importedRows: 2,
        },
      }),
    });
  });

  it('resolves authenticated actors from persisted user data before falling back to claims', async () => {
    prisma.user.findUnique.mockResolvedValueOnce({
      name: 'Persisted User',
      email: 'persisted@example.com',
    });

    await service.record({
      entityType: AuditLogEntityType.PERSON,
      entityId: 'person-1',
      operation: AuditLogOperation.UPDATE,
      actor: createAuthenticatedUser({
        sub: 'user-1',
        email: 'claim@example.com',
        preferredUsername: 'claim-user',
        claims: {
          name: 'Claim User',
        },
      }),
      before: {
        name: 'Old',
      },
      after: {
        name: 'New',
      },
      squashWindowMs: 0,
    });

    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: {
        id: 'user-1',
      },
      select: {
        name: true,
        email: true,
      },
    });
    expect(prisma.auditLogEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'user-1',
        actorName: 'Persisted User',
        actorEmail: 'persisted@example.com',
        actorType: AuditLogActorType.USER,
      }),
    });
  });

  it('squashes consecutive updates for the same entity and actor inside the squash window', async () => {
    prisma.auditLogEntry.findFirst.mockResolvedValue({
      id: 'audit-1',
      entityLabel: 'Ana Silva',
      summary: 'Pessoa atualizada.',
      operation: AuditLogOperation.UPDATE,
      actorId: 'admin-1',
      actorName: 'Renan Yudi',
      permission: Permission.Person.Update,
      lastRecordedAt: new Date(),
      before: {
        name: 'Ana Silva',
        email: 'ana@example.com',
      },
    });

    await service.record({
      entityType: AuditLogEntityType.PERSON,
      entityId: 'person-1',
      entityLabel: 'Ana Clara Silva',
      operation: AuditLogOperation.UPDATE,
      actor: {
        id: 'admin-1',
        name: 'Renan Yudi',
        type: AuditLogActorType.USER,
      },
      before: {
        name: 'Ana Maria Silva',
        email: 'ana@example.com',
      },
      after: {
        name: 'Ana Clara Silva',
        email: 'ana@unesp.br',
      },
      scope: {
        permission: Permission.Person.Update,
      },
    });

    expect(prisma.auditLogEntry.create).not.toHaveBeenCalled();
    expect(prisma.auditLogEntry.update).toHaveBeenCalledWith({
      where: {
        id: 'audit-1',
      },
      data: expect.objectContaining({
        entityLabel: 'Ana Clara Silva',
        changedFields: ['email', 'name'],
        groupedCount: {
          increment: 1,
        },
      }),
    });
    expect(updatedChanges(prisma)).toEqual([
      expect.objectContaining({ field: 'email', before: 'ana@example.com', after: 'ana@unesp.br' }),
      expect.objectContaining({ field: 'name', before: 'Ana Silva', after: 'Ana Clara Silva' }),
    ]);
  });

  it('squashes compact snapshots when a later edit changes a different field', async () => {
    prisma.auditLogEntry.findFirst.mockResolvedValue(
      createAuditEntry({
        operation: AuditLogOperation.UPDATE,
        actorId: null,
        actorName: 'Sistema',
        permission: null,
        before: { name: 'Original' },
        after: { name: 'Edited' },
        changedFields: ['name'],
        lastRecordedAt: new Date(),
      }),
    );

    await service.record({
      entityType: AuditLogEntityType.PERSON,
      entityId: 'person-1',
      operation: AuditLogOperation.UPDATE,
      before: { name: 'Edited', email: 'old@example.com', description: 'Unchanged' },
      after: { name: 'Edited', email: 'new@example.com', description: 'Unchanged' },
    });

    expect(prisma.auditLogEntry.create).not.toHaveBeenCalled();
    expect(prisma.auditLogEntry.update).toHaveBeenCalledWith({
      where: { id: 'audit-1' },
      data: expect.objectContaining({
        before: { name: 'Original', email: 'old@example.com' },
        after: { name: 'Edited', email: 'new@example.com' },
        changedFields: ['email', 'name'],
      }),
    });
  });

  it('drops fields restored to their original values when squashing compact updates', async () => {
    prisma.auditLogEntry.findFirst.mockResolvedValue(
      createAuditEntry({
        operation: AuditLogOperation.UPDATE,
        actorId: null,
        actorName: 'Sistema',
        permission: null,
        before: { name: 'Original', email: 'old@example.com' },
        after: { name: 'Edited', email: 'new@example.com' },
        changedFields: ['email', 'name'],
        lastRecordedAt: new Date(),
      }),
    );

    await service.record({
      entityType: AuditLogEntityType.PERSON,
      entityId: 'person-1',
      operation: AuditLogOperation.UPDATE,
      before: { name: 'Edited', email: 'new@example.com' },
      after: { name: 'Original', email: 'new@example.com' },
    });

    expect(prisma.auditLogEntry.update).toHaveBeenCalledWith({
      where: { id: 'audit-1' },
      data: expect.objectContaining({
        before: { email: 'old@example.com' },
        after: { email: 'new@example.com' },
        changedFields: ['email'],
      }),
    });
  });

  it.each([
    {
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      scope: { eventId: 'event-1', majorEventId: 'major-1' },
      contentChanged: false,
      scenario: 'publish-only update',
    },
    {
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      scope: { eventId: 'event-1', majorEventId: 'major-1' },
      contentChanged: true,
      scenario: 'combined update',
    },
    {
      entityType: AuditLogEntityType.MAJOR_EVENT,
      entityId: 'major-1',
      scope: { majorEventId: 'major-1' },
      contentChanged: false,
      scenario: 'publish-only update',
    },
    {
      entityType: AuditLogEntityType.MAJOR_EVENT,
      entityId: 'major-1',
      scope: { majorEventId: 'major-1' },
      contentChanged: true,
      scenario: 'combined update',
    },
  ] as const)(
    'keeps publication history separate for $entityType after a $scenario',
    async ({ entityType, entityId, scope, contentChanged }) => {
      const tx = createPrisma();
      const records: ReturnType<typeof createAuditEntry>[] = [];
      const transactionService = new AuditLogService(
        tx as never,
        authorizationPolicy as never,
        attendanceCategories as never,
        typesenseSearch as never,
        attendanceRealtime as never,
        frozenResources as never,
      );
      tx.auditLogEntry.findFirst.mockImplementation(async () => records.at(-1) ?? null);
      tx.auditLogEntry.create.mockImplementation(async ({ data }) => {
        const entry = createAuditEntry({ ...data, id: `audit-${records.length + 1}` });
        records.push(entry);
        return entry as never;
      });
      tx.auditLogEntry.update.mockImplementation(async ({ where, data }) => {
        const entry = records.find((candidate) => candidate.id === where.id);
        if (!entry) {
          throw new Error(`Audit entry ${where.id} was not found.`);
        }
        Object.assign(entry, data);
        return entry as never;
      });
      const actor = {
        id: 'admin-1',
        name: 'Admin',
        type: AuditLogActorType.USER,
      } as const;
      const permission =
        entityType === AuditLogEntityType.EVENT ? Permission.Event.Update : Permission.MajorEvent.Update;
      const auditScope = { permission, ...scope };
      const publishedAt = new Date();
      const publicationMetadata = {
        category: AuditLogMetadataCategory.PUBLICATION_LIFECYCLE,
      };
      const contentBefore = { name: 'Original' };
      const contentAfter = { name: 'Updated' };
      const currentContent = contentChanged ? contentAfter : contentBefore;

      // A publish-only update still calls the content audit path, which must
      // be a no-op; a combined update records the content row before lifecycle.
      await transactionService.record(
        {
          entityType,
          entityId,
          operation: AuditLogOperation.UPDATE,
          actor,
          before: contentBefore,
          after: contentChanged ? contentAfter : contentBefore,
          scope: auditScope,
        },
        tx as never,
      );
      await transactionService.record(
        {
          entityType,
          entityId,
          operation: AuditLogOperation.UPDATE,
          actor,
          before: { publicationState: 'DRAFT', publishedAt: null },
          after: { publicationState: 'PUBLISHED', publishedAt },
          scope: auditScope,
          summary: 'Conteúdo publicado.',
          metadata: publicationMetadata,
          force: true,
          squashWindowMs: 0,
        },
        tx as never,
      );

      expect(records).toHaveLength(contentChanged ? 2 : 1);
      const lifecycleEntry = records.at(-1);
      if (!lifecycleEntry) {
        throw new Error('Publication lifecycle audit entry was not recorded.');
      }
      expect(lifecycleEntry.changedFields).toEqual(['publicationState', 'publishedAt']);
      expect(lifecycleEntry.after).toEqual({
        publicationState: 'PUBLISHED',
        publishedAt: publishedAt.toISOString(),
      });
      expect(lifecycleEntry.metadata).toEqual(publicationMetadata);

      await transactionService.record(
        {
          entityType,
          entityId,
          operation: AuditLogOperation.UPDATE,
          actor,
          before: currentContent,
          after: {
            ...currentContent,
            name: 'Edited after publication',
          },
          scope: auditScope,
        },
        tx as never,
      );

      expect(tx.auditLogEntry.update).not.toHaveBeenCalled();
      expect(records).toHaveLength(contentChanged ? 3 : 2);
      const laterContentEntry = records.at(-1);
      if (!laterContentEntry) {
        throw new Error('Content audit entry was not recorded.');
      }
      expect(laterContentEntry.before).toEqual(currentContent);
      expect(laterContentEntry.after).toEqual({ ...currentContent, name: 'Edited after publication' });
      expect(lifecycleEntry.after).toEqual({
        publicationState: 'PUBLISHED',
        publishedAt: publishedAt.toISOString(),
      });
    },
  );

  it.each([AuditLogEntityType.EVENT, AuditLogEntityType.MAJOR_EVENT])(
    'keeps legacy %s publication rows out of the content squash path',
    async (entityType) => {
      const legacyLifecycleEntry = createAuditEntry({
        entityType,
        entityId: entityType === AuditLogEntityType.EVENT ? 'event-1' : 'major-1',
        summary: 'Conteúdo publicado.',
        changedFields: ['publicationState', 'publishedAt'],
        before: { publicationState: 'DRAFT', publishedAt: null },
        after: { publicationState: 'PUBLISHED', publishedAt: new Date() },
        lastRecordedAt: new Date(),
      });
      prisma.auditLogEntry.findFirst.mockResolvedValue(legacyLifecycleEntry);

      await service.record({
        entityType,
        entityId: legacyLifecycleEntry.entityId,
        operation: AuditLogOperation.UPDATE,
        actor: {
          id: 'admin-1',
          name: 'Admin',
          type: AuditLogActorType.USER,
        },
        before: { name: 'Original' },
        after: { name: 'Changed' },
        scope: { permission: Permission.Event.Update },
      });

      expect(prisma.auditLogEntry.update).not.toHaveBeenCalled();
      expect(prisma.auditLogEntry.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          entityType,
          entityId: legacyLifecycleEntry.entityId,
          before: { name: 'Original' },
          after: { name: 'Changed' },
        }),
      });
    },
  );

  it('does not squash an incoming lifecycle row into a recent content edit', async () => {
    prisma.auditLogEntry.findFirst.mockResolvedValue(
      createAuditEntry({
        entityType: AuditLogEntityType.EVENT,
        entityId: 'event-1',
        summary: 'Evento atualizado.',
        changedFields: ['name'],
        lastRecordedAt: new Date(),
      }),
    );

    await service.record({
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      operation: AuditLogOperation.UPDATE,
      actor: {
        id: 'admin-1',
        name: 'Admin',
        type: AuditLogActorType.USER,
      },
      before: { publicationState: 'DRAFT' },
      after: { publicationState: 'PUBLISHED' },
      summary: 'Conteúdo publicado.',
      metadata: { category: AuditLogMetadataCategory.PUBLICATION_LIFECYCLE },
    });

    expect(prisma.auditLogEntry.update).not.toHaveBeenCalled();
    expect(prisma.auditLogEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entityType: AuditLogEntityType.EVENT,
        entityId: 'event-1',
        metadata: { category: AuditLogMetadataCategory.PUBLICATION_LIFECYCLE },
      }),
    });
  });

  it('does not squash updates recorded under a different scope id', async () => {
    prisma.auditLogEntry.findFirst.mockResolvedValue({
      id: 'audit-1',
      entityLabel: 'Ana Silva',
      summary: 'Pessoa atualizada.',
      operation: AuditLogOperation.UPDATE,
      actorId: 'admin-1',
      actorName: 'Renan Yudi',
      permission: Permission.Person.Update,
      eventId: 'event-1',
      majorEventId: null,
      eventGroupId: null,
      lastRecordedAt: new Date(),
      before: {
        name: 'Ana Silva',
      },
    });

    await service.record({
      entityType: AuditLogEntityType.PERSON,
      entityId: 'person-1',
      entityLabel: 'Ana Clara Silva',
      operation: AuditLogOperation.UPDATE,
      actor: {
        id: 'admin-1',
        name: 'Renan Yudi',
        type: AuditLogActorType.USER,
      },
      before: {
        name: 'Ana Maria Silva',
      },
      after: {
        name: 'Ana Clara Silva',
      },
      scope: {
        permission: Permission.Person.Update,
        eventId: 'event-2',
      },
    });

    expect(prisma.auditLogEntry.update).not.toHaveBeenCalled();
    expect(prisma.auditLogEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entityId: 'person-1',
        eventId: 'event-2',
        changedFields: ['name'],
      }),
    });
  });

  it('does not squash when another audit entry is the latest entity change', async () => {
    prisma.auditLogEntry.findFirst.mockResolvedValue({
      id: 'audit-2',
      entityLabel: 'Ana Silva',
      summary: 'Pessoa atualizada por outra pessoa.',
      operation: AuditLogOperation.UPDATE,
      actorId: 'admin-2',
      actorName: 'Outro Admin',
      permission: Permission.Person.Update,
      lastRecordedAt: new Date(),
      before: {
        name: 'Ana Maria Silva',
      },
    });

    await service.record({
      entityType: AuditLogEntityType.PERSON,
      entityId: 'person-1',
      entityLabel: 'Ana Clara Silva',
      operation: AuditLogOperation.UPDATE,
      actor: {
        id: 'admin-1',
        name: 'Renan Yudi',
        type: AuditLogActorType.USER,
      },
      before: {
        name: 'Ana Silva',
      },
      after: {
        name: 'Ana Clara Silva',
      },
      scope: {
        permission: Permission.Person.Update,
      },
    });

    expect(prisma.auditLogEntry.update).not.toHaveBeenCalled();
    expect(prisma.auditLogEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entityId: 'person-1',
        changedFields: ['name'],
      }),
    });
  });

  it('creates a new entry when a squash candidate does not change the original snapshot', async () => {
    prisma.auditLogEntry.findFirst.mockResolvedValue({
      id: 'audit-1',
      entityLabel: 'Ana Silva',
      summary: 'Pessoa atualizada.',
      operation: AuditLogOperation.UPDATE,
      actorId: 'admin-1',
      actorName: 'Renan Yudi',
      permission: null,
      lastRecordedAt: new Date(),
      before: {
        name: 'Ana Clara Silva',
      },
    });

    await service.record({
      entityType: AuditLogEntityType.PERSON,
      entityId: 'person-1',
      operation: AuditLogOperation.UPDATE,
      actor: {
        id: 'admin-1',
        name: 'Renan Yudi',
        type: AuditLogActorType.USER,
      },
      before: {
        name: 'Ana Silva',
      },
      after: {
        name: 'Ana Clara Silva',
      },
    });

    expect(prisma.auditLogEntry.update).not.toHaveBeenCalled();
    expect(prisma.auditLogEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entityId: 'person-1',
        changedFields: ['name'],
      }),
    });
  });

  it('normalizes dates, bigint values, arrays, and missing nested values before diffing', async () => {
    await service.record({
      entityType: AuditLogEntityType.PERSON,
      entityId: 'person-1',
      operation: AuditLogOperation.UPDATE,
      actor: {
        id: 'admin-1',
        name: 'Renan Yudi',
        type: AuditLogActorType.USER,
      },
      before: {
        externalRef: BigInt(1),
        validFrom: new Date('2026-06-22T12:00:00.000Z'),
        selectedEventIds: ['event-1', undefined],
        metadata: {
          oldValue: undefined,
        },
      },
      after: {
        externalRef: BigInt(2),
        validFrom: new Date('2026-06-22T13:00:00.000Z'),
        selectedEventIds: ['event-1', 'event-2'],
        metadata: {
          newValue: 'visible',
        },
      },
      squashWindowMs: 0,
    });

    expect(createdChanges(prisma)).toEqual([
      expect.objectContaining({ field: 'externalRef', before: '1', after: '2' }),
      expect.objectContaining({ field: 'metadata.newValue', before: null, after: 'visible' }),
      expect.objectContaining({ field: 'selectedEventIds', before: ['event-1', null], after: ['event-1', 'event-2'] }),
      expect.objectContaining({
        field: 'validFrom',
        before: '2026-06-22T12:00:00.000Z',
        after: '2026-06-22T13:00:00.000Z',
      }),
    ]);
  });

  it('builds the same encoded composite ids used by attendance audit entries', () => {
    expect(service.buildCompositeEntityId(['person:1', 'event/2'])).toBe('person%3A1:event%2F2');
  });

  it('lists history with authorization context and formatted changes', async () => {
    const createdAt = new Date('2026-06-22T12:00:00.000Z');
    prisma.auditLogEntry.findMany.mockResolvedValue([
      createAuditEntry({
        id: 'audit-1',
        entityType: AuditLogEntityType.EVENT,
        entityId: 'event-1',
        operation: AuditLogOperation.UPDATE,
        changes: [
          { field: 'allowSubscription', before: false, after: true },
          { field: 'selectedEventIds', before: ['event-1', 'event-2'], after: [] },
          { field: 'metadata', before: { source: 'old' }, after: { source: 'new' } },
        ],
        changedFields: ['allowSubscription', 'selectedEventIds', 'metadata'],
        groupedCount: 2,
        firstRecordedAt: createdAt,
        lastRecordedAt: createdAt,
        createdAt,
      }),
    ]);

    await expect(
      service.listEntityHistory(
        AuditLogEntityType.EVENT,
        'event-1',
        createAuthenticatedUser({
          sub: 'user-1',
          email: 'user@example.com',
          claims: {},
        }),
        500,
      ),
    ).resolves.toEqual([
      expect.objectContaining({
        id: 'audit-1',
        entityType: AuditLogEntityType.EVENT,
        entityId: 'event-1',
        groupedCount: 2,
        canRevert: false,
        changes: [
          expect.objectContaining({ field: 'allowSubscription', beforeValue: 'Não', afterValue: 'Sim' }),
          expect.objectContaining({ field: 'selectedEventIds', beforeValue: 'event-1, event-2', afterValue: '[]' }),
          expect.objectContaining({
            field: 'metadata',
            beforeValue: '{"source":"old"}',
            afterValue: '{"source":"new"}',
          }),
        ],
      }),
    ]);

    expect(authorizationPolicy.assertPermissions).toHaveBeenCalledWith(
      expect.objectContaining({ sub: 'user-1' }),
      [Permission.Event.Read],
      {
        genericId: 'event-1',
        primaryResource: 'event',
        eventId: 'event-1',
      },
    );
    expect(prisma.auditLogEntry.findMany).toHaveBeenCalledWith({
      where: { entityType: AuditLogEntityType.EVENT, entityId: 'event-1' },
      orderBy: [{ lastRecordedAt: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
      skip: 0,
      take: 150,
    });
  });

  it('includes lecturer-profile history associated by person id and accepts a bounded page offset', async () => {
    prisma.auditLogEntry.findMany.mockResolvedValue([
      createAuditEntry({
        id: 'audit-profile',
        entityType: AuditLogEntityType.LECTURER_PROFILE,
        entityId: 'profile-1',
        entityLabel: 'Ana Silva',
        operation: AuditLogOperation.CREATE,
        before: null,
        after: { id: 'profile-1', personId: 'person-1', displayName: 'Ana Silva' },
        changes: Prisma.JsonNull,
      }),
      createAuditEntry({
        id: 'audit-profile-delete',
        entityType: AuditLogEntityType.LECTURER_PROFILE,
        entityId: 'profile-2',
        entityLabel: 'Ana Silva',
        operation: AuditLogOperation.DELETE,
        before: { id: 'profile-2', personId: 'person-1', displayName: 'Ana Silva' },
        after: null,
        changes: Prisma.JsonNull,
      }),
    ]);

    await expect(service.listEntityHistory(AuditLogEntityType.PERSON, 'person-1', undefined, 51, 75)).resolves.toEqual([
      expect.objectContaining({ id: 'audit-profile', entityType: AuditLogEntityType.LECTURER_PROFILE }),
      expect.objectContaining({ id: 'audit-profile-delete', entityType: AuditLogEntityType.LECTURER_PROFILE }),
    ]);

    expect(prisma.auditLogEntry.findMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { entityType: AuditLogEntityType.PERSON, entityId: 'person-1' },
          {
            entityType: AuditLogEntityType.LECTURER_PROFILE,
            OR: [
              { before: { path: ['personId'], equals: 'person-1' } },
              { after: { path: ['personId'], equals: 'person-1' } },
            ],
          },
        ],
      },
      orderBy: [{ lastRecordedAt: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
      skip: 75,
      take: 51,
    });
  });

  it('keeps event-form history scoped to the form entity without importing response history', async () => {
    prisma.auditLogEntry.findMany.mockResolvedValue([
      createAuditEntry({
        id: 'audit-form',
        entityType: AuditLogEntityType.EVENT_FORM,
        entityId: 'form-1',
      }),
    ]);

    await expect(service.listEntityHistory(AuditLogEntityType.EVENT_FORM, 'form-1', undefined)).resolves.toEqual([
      expect.objectContaining({ id: 'audit-form', entityType: AuditLogEntityType.EVENT_FORM }),
    ]);

    expect(prisma.auditLogEntry.findMany).toHaveBeenCalledWith({
      where: { entityType: AuditLogEntityType.EVENT_FORM, entityId: 'form-1' },
      orderBy: [{ lastRecordedAt: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
      skip: 0,
      take: 80,
    });
  });

  it('rejects entity-history offsets beyond the shared pagination limit', async () => {
    await expect(
      service.listEntityHistory(AuditLogEntityType.PERSON, 'person-1', undefined, 51, 10_001),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.auditLogEntry.findMany).not.toHaveBeenCalled();
  });

  it('rejects global audit exploration for non-super-admin users', async () => {
    authorizationPolicy.isSuperAdmin.mockReturnValue(false);

    await expect(service.exploreAuditLogs({}, undefined)).rejects.toBeInstanceOf(ForbiddenException);

    expect(typesenseSearch.searchAuditLogEntries).not.toHaveBeenCalled();
    expect(prisma.auditLogEntry.findMany).not.toHaveBeenCalled();
  });

  it('explores audit logs through Typesense and resolves authoritative rows from Prisma', async () => {
    const dateFrom = new Date('2026-06-20T00:00:00.000Z');
    const dateTo = new Date('2026-06-25T23:59:59.999Z');
    authorizationPolicy.isSuperAdmin.mockReturnValue(true);
    typesenseSearch.searchAuditLogEntries.mockResolvedValue({
      available: true,
      ids: ['audit-2', 'audit-1'],
      found: 12,
    });
    prisma.auditLogEntry.findMany.mockResolvedValue([
      createAuditEntry({
        id: 'audit-1',
        before: { name: 'Ana' },
        after: { name: 'Ana Silva' },
        metadata: { requestId: 'request-1' },
      }),
      createAuditEntry({
        id: 'audit-2',
        entityId: 'person-2',
        entityLabel: 'Bruno',
      }),
    ]);

    await expect(
      service.exploreAuditLogs(
        {
          query: 'nome',
          actor: 'renan',
          entity: 'person-',
          entityType: AuditLogEntityType.PERSON,
          operation: AuditLogOperation.UPDATE,
          dateFrom,
          dateTo,
          revertedStatus: AuditLogExplorerRevertedStatus.NOT_REVERTED,
          skip: 50,
          take: 25,
        },
        createAuthenticatedUser({ sub: 'super-admin' }),
      ),
    ).resolves.toEqual({
      entries: [
        expect.objectContaining({
          id: 'audit-2',
          entityId: 'person-2',
        }),
        expect.objectContaining({
          id: 'audit-1',
          beforeJson: JSON.stringify({ name: 'Ana' }, null, 2),
          afterJson: JSON.stringify({ name: 'Ana Silva' }, null, 2),
          metadataJson: JSON.stringify({ requestId: 'request-1' }, null, 2),
        }),
      ],
      skip: 50,
      take: 25,
      total: 12,
      typesenseAvailable: true,
    });

    expect(typesenseSearch.searchAuditLogEntries).toHaveBeenCalledWith('nome renan person-', {
      filterBy: [
        'entityType:=`PERSON`',
        'operation:=`UPDATE`',
        `lastRecordedAt:>=${Math.floor(dateFrom.getTime() / 1000)}`,
        `lastRecordedAt:<=${Math.floor(dateTo.getTime() / 1000)}`,
        'reverted:=false',
      ].join(' && '),
      limit: 25,
      offset: 50,
      sortBy: 'lastRecordedAt:desc,createdAt:desc',
    });
    expect(prisma.auditLogEntry.findMany).toHaveBeenCalledWith({
      where: {
        id: {
          in: ['audit-2', 'audit-1'],
        },
      },
    });
  });

  it('falls back to SQL filtering when Typesense is unavailable', async () => {
    authorizationPolicy.isSuperAdmin.mockReturnValue(true);
    typesenseSearch.searchAuditLogEntries.mockResolvedValue({ available: false, ids: [], found: 0 });
    prisma.auditLogEntry.count.mockResolvedValue(1);
    prisma.auditLogEntry.findMany.mockResolvedValue([
      createAuditEntry({
        id: 'audit-sql',
        revertedAt: new Date('2026-06-25T12:00:00.000Z'),
      }),
    ]);

    await expect(
      service.exploreAuditLogs({
        actor: 'renan',
        entity: 'person-1',
        operation: AuditLogOperation.UPDATE,
        revertedStatus: AuditLogExplorerRevertedStatus.REVERTED,
        take: 500,
      }),
    ).resolves.toEqual({
      entries: [expect.objectContaining({ id: 'audit-sql' })],
      skip: 0,
      take: 100,
      total: 1,
      typesenseAvailable: false,
    });

    expect(prisma.auditLogEntry.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        AND: expect.arrayContaining([
          { operation: AuditLogOperation.UPDATE },
          { revertedAt: { not: null } },
          expect.objectContaining({ OR: expect.any(Array) }),
        ]),
      }),
    });
    expect(prisma.auditLogEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ lastRecordedAt: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
        skip: 0,
        take: 100,
      }),
    );
  });

  it('rejects audit history reads for non-super-admin event managers', async () => {
    authorizationPolicy.isSuperAdmin.mockReturnValue(false);

    await expect(
      service.listEntityHistory(
        AuditLogEntityType.EVENT_GROUP_SUBSCRIPTION,
        'subscription-1',
        createAuthenticatedUser({
          sub: 'user-1',
          roleSet: new Set([EventManagerKeycloakRole.Access]),
          permissionSet: new Set([Permission.Subscription.Read]),
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(authorizationPolicy.assertPermissions).not.toHaveBeenCalled();
    expect(prisma.auditLogEntry.findMany).not.toHaveBeenCalled();
  });

  it('authorizes subscription and contextual histories with their resource scopes', async () => {
    prisma.auditLogEntry.findMany.mockResolvedValue([
      createAuditEntry({
        id: 'audit-subscription',
        entityType: AuditLogEntityType.EVENT_GROUP_SUBSCRIPTION,
        entityId: 'subscription-1',
        operation: AuditLogOperation.USER_CREATE,
        changes: Prisma.JsonNull,
      }),
    ]);

    await expect(
      service.listEntityHistory(AuditLogEntityType.EVENT_GROUP_SUBSCRIPTION, 'subscription-1', undefined, 0),
    ).resolves.toEqual([
      expect.objectContaining({
        id: 'audit-subscription',
        canRevert: false,
        changes: [],
      }),
    ]);

    expect(authorizationPolicy.assertPermissions).toHaveBeenLastCalledWith(undefined, [Permission.Subscription.Read], {
      genericId: 'subscription-1',
      primaryResource: 'subscription',
      subscriptionId: 'subscription-1',
    });

    prisma.auditLogEntry.findMany.mockResolvedValue([
      createAuditEntry({
        id: 'audit-attendance',
        entityType: AuditLogEntityType.EVENT_ATTENDANCE,
        entityId: 'person-1:event-1',
        operation: AuditLogOperation.UPDATE,
        eventId: 'event-1',
        majorEventId: 'major-1',
        eventGroupId: 'group-1',
        changes: [{ label: 'invalid change without field' }],
      }),
    ]);

    prisma.auditLogEntry.findMany.mockClear();
    await service.listEntityHistory(AuditLogEntityType.EVENT_ATTENDANCE, 'person-1:event-1', undefined, 1);

    expect(authorizationPolicy.assertPermissions).toHaveBeenLastCalledWith(
      undefined,
      [Permission.EventAttendance.Read],
      {
        eventId: 'event-1',
        majorEventId: undefined,
        eventGroupId: undefined,
      },
    );
  });

  it('does not offer automatic reversal for multi-entity merge operations', async () => {
    prisma.auditLogEntry.findUnique.mockResolvedValue({
      id: 'audit-merge',
      operation: AuditLogOperation.MERGE,
      revertedAt: null,
    });

    await expect(
      service.revertEntry({ entryId: 'audit-merge', mode: AuditLogRevertMode.ENTRY_ONLY }, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects audit log reverts for non-super-admins before loading the entry', async () => {
    authorizationPolicy.isSuperAdmin.mockReturnValue(false);

    await expect(
      service.revertEntry(
        { entryId: 'missing-or-existing-entry', mode: AuditLogRevertMode.ENTRY_ONLY },
        createAuthenticatedUser({
          sub: 'user-1',
          roleSet: new Set([EventManagerKeycloakRole.Access]),
          permissionSet: new Set([Permission.Event.Update]),
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(prisma.auditLogEntry.findUnique).not.toHaveBeenCalled();
    expect(authorizationPolicy.assertPermissions).not.toHaveBeenCalled();
  });

  it('rejects missing, already reverted, and unsupported audit log reverts', async () => {
    prisma.auditLogEntry.findUnique.mockResolvedValueOnce(null);

    await expect(
      service.revertEntry({ entryId: 'missing-entry', mode: AuditLogRevertMode.ENTRY_ONLY }, undefined),
    ).rejects.toBeInstanceOf(NotFoundException);

    prisma.auditLogEntry.findUnique.mockResolvedValueOnce(
      createAuditEntry({
        id: 'audit-reverted',
        revertedAt: new Date('2026-06-22T12:00:00.000Z'),
      }),
    );

    await expect(
      service.revertEntry({ entryId: 'audit-reverted', mode: AuditLogRevertMode.ENTRY_ONLY }, undefined),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.auditLogEntry.findUnique.mockResolvedValueOnce(
      createAuditEntry({
        id: 'audit-subscription',
        entityType: AuditLogEntityType.EVENT_SUBSCRIPTION,
        operation: AuditLogOperation.UPDATE,
      }),
    );

    await expect(
      service.revertEntry({ entryId: 'audit-subscription', mode: AuditLogRevertMode.ENTRY_ONLY }, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('blocks entry-only reverts when a later audit entry changed the same field', async () => {
    const targetEntry = createAuditEntry({
      id: 'audit-1',
      entityType: AuditLogEntityType.PERSON,
      entityId: 'person-1',
      operation: AuditLogOperation.UPDATE,
      changedFields: ['name'],
      before: {
        name: 'Ana',
      },
      after: {
        name: 'Ana Clara',
      },
      lastRecordedAt: new Date('2026-06-22T12:00:00.000Z'),
    });
    prisma.auditLogEntry.findUnique.mockResolvedValue(targetEntry);
    prisma.auditLogEntry.findMany.mockResolvedValue([
      {
        changedFields: ['name'],
      },
    ]);

    await expect(
      service.revertEntry(
        {
          entryId: 'audit-1',
          mode: AuditLogRevertMode.ENTRY_ONLY,
        },
        createAuthenticatedUser({
          sub: 'admin-1',
          email: 'admin@example.com',
          claims: {},
        }),
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(authorizationPolicy.assertPermissions).toHaveBeenCalledWith(
      expect.objectContaining({ sub: 'admin-1' }),
      [Permission.Person.Update],
      {},
    );
  });

  it('rejects cascade reverts when a later entry is non-reversible', async () => {
    const targetEntry = createAuditEntry({
      id: 'audit-update',
      entityType: AuditLogEntityType.PERSON,
      entityId: 'person-1',
      operation: AuditLogOperation.UPDATE,
      changedFields: ['name'],
      before: {
        name: 'Ana',
      },
      after: {
        name: 'Ana Clara',
      },
      lastRecordedAt: new Date('2026-06-22T12:00:00.000Z'),
    });
    const mergeEntry = createAuditEntry({
      id: 'audit-merge',
      entityType: AuditLogEntityType.PERSON,
      entityId: 'person-1',
      operation: AuditLogOperation.MERGE,
      changedFields: ['mergedIntoId'],
      before: {
        mergedIntoId: null,
      },
      after: {
        mergedIntoId: 'person-2',
      },
      lastRecordedAt: new Date('2026-06-22T12:01:00.000Z'),
    });
    prisma.auditLogEntry.findUnique.mockResolvedValue(targetEntry);
    prisma.auditLogEntry.findMany.mockResolvedValue([mergeEntry, targetEntry]);
    prisma.people.findUnique.mockResolvedValue({
      id: 'person-1',
      name: 'Ana Clara',
      mergedIntoId: 'person-2',
    });

    await expect(
      service.revertEntry(
        {
          entryId: 'audit-update',
          mode: AuditLogRevertMode.ENTRY_AND_AFTER,
        },
        undefined,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects reverts when the current record no longer exists', async () => {
    prisma.auditLogEntry.findUnique.mockResolvedValue(
      createAuditEntry({
        id: 'audit-person',
        entityType: AuditLogEntityType.PERSON,
        entityId: 'person-1',
        operation: AuditLogOperation.UPDATE,
        changedFields: ['name'],
        before: {
          name: 'Ana',
        },
        after: {
          name: 'Ana Clara',
        },
      }),
    );
    prisma.people.findUnique.mockResolvedValue(null);

    await expect(
      service.revertEntry(
        {
          entryId: 'audit-person',
          mode: AuditLogRevertMode.ENTRY_ONLY,
        },
        undefined,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('enforces frozen event checks before applying a revert update', async () => {
    const targetEntry = createAuditEntry({
      id: 'audit-event',
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      operation: AuditLogOperation.UPDATE,
      eventId: 'event-1',
      before: {
        id: 'event-1',
        name: 'Evento antigo',
        eventGroupId: 'group-old',
        majorEventId: null,
      },
      after: {
        id: 'event-1',
        name: 'Evento novo',
        eventGroupId: 'group-new',
        majorEventId: null,
      },
      changedFields: ['name', 'eventGroupId'],
    });
    prisma.auditLogEntry.findUnique.mockResolvedValue(targetEntry);
    prisma.event.findUnique.mockResolvedValue({
      id: 'event-1',
      name: 'Evento novo',
      eventGroupId: 'group-new',
      majorEventId: null,
      deletedAt: null,
    });
    frozenResources.assertEventUpdateMutable.mockRejectedValue(new ForbiddenException('Dados congelados.'));

    await expect(
      service.revertEntry(
        {
          entryId: 'audit-event',
          mode: AuditLogRevertMode.ENTRY_ONLY,
        },
        undefined,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(frozenResources.assertEventUpdateMutable).toHaveBeenCalledWith(
      'event-1',
      {
        eventGroupId: 'group-old',
        majorEventId: undefined,
      },
      undefined,
      true,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('reverts an event group entry and applies certificate invariants in the same transaction', async () => {
    const targetEntry = createAuditEntry({
      id: 'audit-group',
      entityType: AuditLogEntityType.EVENT_GROUP,
      entityId: 'group-1',
      entityLabel: 'Grupo',
      operation: AuditLogOperation.UPDATE,
      permission: Permission.EventGroup.Update,
      eventGroupId: 'group-1',
      before: {
        id: 'group-1',
        name: 'Grupo antigo',
        shouldIssueCertificate: false,
        shouldIssueCertificateForNonPayingAttendees: false,
        shouldIssueCertificateForNonSubscribedAttendees: true,
      },
      after: {
        id: 'group-1',
        name: 'Grupo novo',
        shouldIssueCertificate: true,
        shouldIssueCertificateForNonPayingAttendees: true,
        shouldIssueCertificateForNonSubscribedAttendees: true,
      },
      changedFields: ['name', 'shouldIssueCertificate', 'shouldIssueCertificateForNonPayingAttendees'],
      lastRecordedAt: new Date('2026-06-22T12:00:00.000Z'),
    });
    const currentGroup = {
      id: 'group-1',
      name: 'Grupo novo',
      shouldIssueCertificate: true,
      shouldIssueCertificateForNonPayingAttendees: true,
      shouldIssueCertificateForNonSubscribedAttendees: true,
      shouldIssueCertificateForEachEvent: true,
      shouldIssuePartialCertificate: true,
      emoji: 'school',
      majorEventId: 'major-1',
      deletedAt: null,
    };
    const revertedGroup = {
      ...currentGroup,
      name: 'Grupo antigo',
      shouldIssueCertificate: false,
      shouldIssueCertificateForNonPayingAttendees: false,
    };
    const revertLog = createAuditEntry({
      id: 'audit-revert',
      entityType: AuditLogEntityType.EVENT_GROUP,
      entityId: 'group-1',
      operation: AuditLogOperation.REVERT,
      revertTargetId: 'audit-group',
    });
    const tx = createTransaction(revertedGroup, revertLog);
    prisma.auditLogEntry.findUnique.mockResolvedValue(targetEntry);
    prisma.auditLogEntry.findMany.mockResolvedValue([targetEntry]);
    prisma.eventGroup.findUnique.mockResolvedValue(currentGroup);
    prisma.$transaction.mockImplementation(async (operation: (transaction: typeof tx) => Promise<unknown>) =>
      operation(tx),
    );
    prisma.auditLogEntry.findUniqueOrThrow.mockResolvedValue(revertLog);

    await expect(
      service.revertEntry(
        {
          entryId: 'audit-group',
          mode: AuditLogRevertMode.ENTRY_AND_AFTER,
        },
        createAuthenticatedUser({
          sub: 'admin-1',
          email: 'admin@example.com',
          claims: {
            preferred_username: 'admin',
          },
        }),
      ),
    ).resolves.toEqual(expect.objectContaining({ id: 'audit-revert', revertTargetId: 'audit-group' }));

    expect(tx.eventGroup.update).toHaveBeenCalledWith({
      where: {
        id: 'group-1',
      },
      data: {
        name: 'Grupo antigo',
        shouldIssueCertificate: false,
        shouldIssueCertificateForNonPayingAttendees: false,
      },
      select: expect.objectContaining({
        name: true,
        shouldIssueCertificate: true,
      }),
    });
    expect(tx.event.updateMany).toHaveBeenCalledWith({
      where: {
        eventGroupId: 'group-1',
        deletedAt: null,
      },
      data: {
        shouldIssueCertificate: false,
        shouldIssueCertificateForNonPayingAttendees: false,
        shouldIssueCertificateForNonSubscribedAttendees: false,
      },
    });
    expect(tx.auditLogEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        operation: AuditLogOperation.REVERT,
        summary: 'Alteração e entradas posteriores desfeitas.',
        actorId: 'admin-1',
        actorName: 'admin',
        revertTargetId: 'audit-group',
        revertMode: AuditLogRevertMode.ENTRY_AND_AFTER,
        metadata: {
          revertedEntryIds: ['audit-group'],
        },
      }),
    });
    expect(tx.auditLogEntry.updateMany).toHaveBeenCalledWith({
      where: {
        id: {
          in: ['audit-group'],
        },
        revertedAt: null,
      },
      data: expect.objectContaining({
        revertedById: 'admin-1',
        revertedByName: 'admin',
        revertedByEntryId: 'audit-revert',
      }),
    });
    expect(typesenseSearch.upsertEventGroup).toHaveBeenCalledWith(revertedGroup);
  });

  it('reindexes reverted place presets with their id', async () => {
    const targetEntry = createAuditEntry({
      id: 'audit-place',
      entityType: AuditLogEntityType.PLACE_PRESET,
      entityId: 'place-1',
      entityLabel: 'Sala nova',
      operation: AuditLogOperation.UPDATE,
      permission: Permission.PlacePreset.Update,
      before: {
        id: 'place-1',
        name: 'Sala antiga',
        locationDescription: 'Bloco A',
      },
      after: {
        id: 'place-1',
        name: 'Sala nova',
        locationDescription: 'Bloco B',
      },
      changedFields: ['name', 'locationDescription'],
      lastRecordedAt: new Date('2026-06-22T12:00:00.000Z'),
    });
    const currentPlace = {
      id: 'place-1',
      name: 'Sala nova',
      latitude: null,
      longitude: null,
      locationDescription: 'Bloco B',
      deletedAt: null,
    };
    const revertedPlace = {
      ...currentPlace,
      name: 'Sala antiga',
      locationDescription: 'Bloco A',
    };
    const revertLog = createAuditEntry({
      id: 'audit-place-revert',
      entityType: AuditLogEntityType.PLACE_PRESET,
      entityId: 'place-1',
      operation: AuditLogOperation.REVERT,
      revertTargetId: 'audit-place',
    });
    const tx = createTransaction(revertedPlace, revertLog);
    prisma.auditLogEntry.findUnique.mockResolvedValue(targetEntry);
    prisma.auditLogEntry.findMany.mockResolvedValue([targetEntry]);
    prisma.placePreset.findUnique.mockResolvedValue(currentPlace);
    prisma.$transaction.mockImplementation(async (operation: (transaction: typeof tx) => Promise<unknown>) =>
      operation(tx),
    );
    prisma.auditLogEntry.findUniqueOrThrow.mockResolvedValue(revertLog);

    await expect(
      service.revertEntry(
        {
          entryId: 'audit-place',
          mode: AuditLogRevertMode.ENTRY_AND_AFTER,
        },
        undefined,
      ),
    ).resolves.toEqual(expect.objectContaining({ id: 'audit-place-revert', revertTargetId: 'audit-place' }));

    expect(tx.placePreset.update).toHaveBeenCalledWith({
      where: {
        id: 'place-1',
      },
      data: {
        name: 'Sala antiga',
        locationDescription: 'Bloco A',
      },
      select: expect.objectContaining({
        id: true,
        name: true,
        locationDescription: true,
      }),
    });
    expect(typesenseSearch.upsertPlacePreset).toHaveBeenCalledWith(revertedPlace);
  });

  it('removes reverted major events from search when the revert soft-deletes the record', async () => {
    const deletedAt = new Date('2026-06-22T12:00:00.000Z');
    const targetEntry = createAuditEntry({
      id: 'audit-major',
      entityType: AuditLogEntityType.MAJOR_EVENT,
      entityId: 'major-1',
      entityLabel: 'Grande evento',
      operation: AuditLogOperation.UPDATE,
      permission: Permission.MajorEvent.Update,
      majorEventId: 'major-1',
      before: {
        id: 'major-1',
        name: 'Grande evento',
        deletedAt,
      },
      after: {
        id: 'major-1',
        name: 'Grande evento',
        deletedAt: null,
      },
      changedFields: ['deletedAt'],
      lastRecordedAt: new Date('2026-06-22T12:01:00.000Z'),
    });
    const currentMajorEvent = {
      id: 'major-1',
      name: 'Grande evento',
      deletedAt: null,
    };
    const revertedMajorEvent = {
      ...currentMajorEvent,
      deletedAt,
    };
    const revertLog = createAuditEntry({
      id: 'audit-major-revert',
      entityType: AuditLogEntityType.MAJOR_EVENT,
      entityId: 'major-1',
      operation: AuditLogOperation.REVERT,
      revertTargetId: 'audit-major',
    });
    const tx = createTransaction(revertedMajorEvent, revertLog);
    prisma.auditLogEntry.findUnique.mockResolvedValue(targetEntry);
    prisma.majorEvent.findUnique.mockResolvedValue(currentMajorEvent);
    prisma.$transaction.mockImplementation(async (operation: (transaction: typeof tx) => Promise<unknown>) =>
      operation(tx),
    );
    prisma.auditLogEntry.findUniqueOrThrow.mockResolvedValue(revertLog);

    await expect(
      service.revertEntry(
        {
          entryId: 'audit-major',
          mode: AuditLogRevertMode.ENTRY_ONLY,
        },
        undefined,
      ),
    ).resolves.toEqual(expect.objectContaining({ id: 'audit-major-revert' }));

    expect(tx.majorEvent.update).toHaveBeenCalledWith({
      where: {
        id: 'major-1',
      },
      data: {
        deletedAt,
      },
      select: expect.objectContaining({
        id: true,
        deletedAt: true,
      }),
    });
    expect(typesenseSearch.deleteMajorEvent).toHaveBeenCalledWith('major-1');
  });

  it('reverts event updates, restores event-group invariants, and reindexes live events', async () => {
    const previousEndDate = new Date(Date.now() - 60 * 60 * 1_000);
    const currentEndDate = new Date();
    const targetEntry = createAuditEntry({
      id: 'audit-event',
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      operation: AuditLogOperation.UPDATE,
      eventId: 'event-1',
      before: {
        id: 'event-1',
        name: 'Evento antigo',
        endDate: previousEndDate,
        eventGroupId: 'group-1',
        majorEventId: 'major-1',
      },
      after: {
        id: 'event-1',
        name: 'Evento novo',
        endDate: currentEndDate,
        eventGroupId: 'group-1',
        majorEventId: 'major-1',
      },
      changedFields: ['name', 'endDate'],
    });
    const currentEvent = {
      id: 'event-1',
      name: 'Evento novo',
      endDate: currentEndDate,
      eventGroupId: 'group-1',
      majorEventId: 'major-1',
      deletedAt: null,
    };
    const revertedEvent = {
      ...currentEvent,
      name: 'Evento antigo',
      endDate: previousEndDate,
    };
    const revertLog = createAuditEntry({
      id: 'audit-event-revert',
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      operation: AuditLogOperation.REVERT,
      revertTargetId: 'audit-event',
    });
    const tx = createTransaction(revertedEvent, revertLog);
    prisma.auditLogEntry.findUnique.mockResolvedValue(targetEntry);
    prisma.event.findUnique.mockResolvedValue(currentEvent);
    prisma.$transaction.mockImplementation(async (operation: (transaction: typeof tx) => Promise<unknown>) =>
      operation(tx),
    );
    prisma.auditLogEntry.findUniqueOrThrow.mockResolvedValue(revertLog);

    await service.revertEntry(
      {
        entryId: 'audit-event',
        mode: AuditLogRevertMode.ENTRY_ONLY,
      },
      undefined,
    );

    expect(tx.event.update).toHaveBeenCalledWith({
      where: {
        id: 'event-1',
      },
      data: {
        name: 'Evento antigo',
        endDate: previousEndDate,
      },
      select: expect.objectContaining({
        id: true,
        name: true,
      }),
    });
    expect(ticketIssuance.lockEventExpirationAlignment).toHaveBeenCalledWith(tx, 'event-1', 'UPDATE');
    expect(ticketIssuance.lockEventExpirationAlignment.mock.invocationCallOrder[0]).toBeLessThan(
      tx.event.update.mock.invocationCallOrder[0],
    );
    expect(frozenResources.assertEventUpdateMutable).toHaveBeenCalledWith(
      'event-1',
      {
        eventGroupId: undefined,
        majorEventId: undefined,
      },
      undefined,
      true,
    );
    expect(tx.eventGroup.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'group-1',
        deletedAt: null,
        shouldIssueCertificateForEachEvent: true,
      },
      data: {
        shouldIssueCertificateForEachEvent: false,
      },
    });
    expect(typesenseSearch.upsertEvent).toHaveBeenCalledWith(revertedEvent);
    expect(ticketIssuance.alignActiveTicketExpirations).toHaveBeenCalledWith(tx, 'event-1', {
      scope: 'EVENT_END_ONLY',
      actorUserId: null,
      permission: null,
    });
    expect(ticketIssuance.alignActiveTicketExpirations).toHaveBeenCalledWith(tx, 'event-1', {
      scope: 'EVENT_END_ONLY',
      actorUserId: null,
      permission: null,
    });
    expect(attendanceRealtime.notifyAllConnectedPeople).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      description: 'Auditório A - Bloco 1 - Piso térreo',
      expected: { locationName: 'Auditório A', locationDescription: 'Bloco 1 - Piso térreo', isVirtual: false },
    },
    {
      description: 'Praça da Geo',
      expected: { locationName: 'Praça da Geo', locationDescription: null, isVirtual: false },
    },
    { description: null, expected: { locationName: null, locationDescription: null, isVirtual: false } },
    {
      description: ' Evento on-line ',
      expected: { locationName: null, locationDescription: null, isVirtual: true, latitude: null, longitude: null },
    },
    {
      description: 'Local '.repeat(60).trim(),
      expected: { locationName: 'Local '.repeat(60).trim(), locationDescription: null, isVirtual: false },
    },
  ])('translates a legacy location during undo: $description', async ({ description, expected }) => {
    const targetEntry = createAuditEntry({
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      changedFields: ['locationDescription'],
      before: { locationDescription: description },
      after: { locationDescription: 'Auditório B - Bloco 2' },
      metadata: { eventLocationFormat: 'legacy-combined' },
    });
    const currentEvent = {
      id: 'event-1',
      locationName: 'Auditório B',
      locationDescription: 'Bloco 2',
      isVirtual: false,
    };
    const revertLog = createAuditEntry({ id: 'revert-location', operation: AuditLogOperation.REVERT });
    const tx = createTransaction({ ...currentEvent, ...expected }, revertLog);
    prisma.auditLogEntry.findUnique.mockResolvedValue(targetEntry);
    prisma.event.findUnique.mockResolvedValue(currentEvent);
    prisma.$transaction.mockImplementation(async (operation: (transaction: typeof tx) => Promise<unknown>) =>
      operation(tx),
    );
    prisma.auditLogEntry.findUniqueOrThrow.mockResolvedValue(revertLog);

    await service.revertEntry({ entryId: targetEntry.id, mode: AuditLogRevertMode.ENTRY_ONLY }, undefined);

    expect(tx.event.update).toHaveBeenCalledWith(expect.objectContaining({ data: expected }));
  });

  it('does not interpret a new description-only edit as a legacy combined location', async () => {
    const targetEntry = createAuditEntry({
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      changedFields: ['locationDescription'],
      before: { locationDescription: 'Bloco 1 - Piso térreo' },
      after: { locationDescription: 'Bloco 2' },
    });
    const currentEvent = { id: 'event-1', locationName: 'Auditório', locationDescription: 'Bloco 2' };
    const revertLog = createAuditEntry({ id: 'revert-description', operation: AuditLogOperation.REVERT });
    const tx = createTransaction({ ...currentEvent, locationDescription: 'Bloco 1 - Piso térreo' }, revertLog);
    prisma.auditLogEntry.findUnique.mockResolvedValue(targetEntry);
    prisma.event.findUnique.mockResolvedValue(currentEvent);
    prisma.$transaction.mockImplementation(async (operation: (transaction: typeof tx) => Promise<unknown>) =>
      operation(tx),
    );
    prisma.auditLogEntry.findUniqueOrThrow.mockResolvedValue(revertLog);

    await service.revertEntry({ entryId: targetEntry.id, mode: AuditLogRevertMode.ENTRY_ONLY }, undefined);

    expect(tx.event.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { locationDescription: 'Bloco 1 - Piso térreo' } }),
    );
  });

  it.each(['locationName', 'isVirtual'])('blocks legacy undo after a later %s edit', async (field) => {
    const targetEntry = createAuditEntry({
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      changedFields: ['locationDescription'],
      before: { locationDescription: 'Auditório A - Bloco 1' },
      metadata: { eventLocationFormat: 'legacy-combined' },
    });
    prisma.auditLogEntry.findUnique.mockResolvedValue(targetEntry);
    prisma.auditLogEntry.findMany.mockResolvedValue([{ changedFields: [field] }]);

    await expect(
      service.revertEntry({ entryId: targetEntry.id, mode: AuditLogRevertMode.ENTRY_ONLY }, undefined),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('validates reverted event tier IDs and recalculates attendance in the same transaction', async () => {
    const targetEntry = createAuditEntry({
      id: 'audit-event-policy',
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      operation: AuditLogOperation.UPDATE,
      eventId: 'event-1',
      before: {
        id: 'event-1',
        majorEventId: 'major-1',
        regularAttendancePriceTierIds: ['tier-old'],
      },
      after: {
        id: 'event-1',
        majorEventId: 'major-1',
        regularAttendancePriceTierIds: ['tier-new'],
      },
      changedFields: ['regularAttendancePriceTierIds'],
    });
    const currentEvent = {
      id: 'event-1',
      majorEventId: 'major-1',
      regularAttendancePriceTierIds: ['tier-new'],
      deletedAt: null,
    };
    const revertedEvent = {
      ...currentEvent,
      regularAttendancePriceTierIds: ['tier-old'],
    };
    const revertLog = createAuditEntry({
      id: 'audit-event-policy-revert',
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      operation: AuditLogOperation.REVERT,
      revertTargetId: 'audit-event-policy',
    });
    const tx = createTransaction(revertedEvent, revertLog);
    tx.priceTier.findMany.mockResolvedValue([{ id: 'tier-old' }]);
    prisma.auditLogEntry.findUnique.mockResolvedValue(targetEntry);
    prisma.event.findUnique.mockResolvedValue(currentEvent);
    prisma.$transaction.mockImplementation(async (operation: (transaction: typeof tx) => Promise<unknown>) =>
      operation(tx),
    );
    prisma.auditLogEntry.findUniqueOrThrow.mockResolvedValue(revertLog);

    await expect(
      service.revertEntry({ entryId: 'audit-event-policy', mode: AuditLogRevertMode.ENTRY_ONLY }, undefined),
    ).resolves.toEqual(expect.objectContaining({ id: 'audit-event-policy-revert' }));

    expect(tx.priceTier.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['tier-old'] },
        price: { majorEventId: 'major-1' },
      },
      select: { id: true },
    });
    expect(attendanceCategories.refreshForEvent).toHaveBeenCalledWith('event-1', tx);
  });

  it('reverts attendance eligibility and recalculates assessments in the same transaction', async () => {
    const targetEntry = createAuditEntry({
      id: 'audit-event-policy',
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      operation: AuditLogOperation.UPDATE,
      eventId: 'event-1',
      before: {
        id: 'event-1',
        majorEventId: 'major-1',
        attendanceEligibility: 'ANYONE',
      },
      after: {
        id: 'event-1',
        majorEventId: 'major-1',
        attendanceEligibility: 'REGISTERED_ONLY',
      },
      changedFields: ['attendanceEligibility'],
    });
    const currentEvent = {
      id: 'event-1',
      majorEventId: 'major-1',
      attendanceEligibility: 'REGISTERED_ONLY',
      deletedAt: null,
    };
    const revertedEvent = {
      ...currentEvent,
      attendanceEligibility: 'ANYONE',
    };
    const revertLog = createAuditEntry({
      id: 'audit-event-policy-revert',
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      operation: AuditLogOperation.REVERT,
      revertTargetId: 'audit-event-policy',
    });
    const tx = createTransaction(revertedEvent, revertLog);
    tx.priceTier.findMany.mockResolvedValue([{ id: 'tier-old' }]);
    prisma.auditLogEntry.findUnique.mockResolvedValue(targetEntry);
    prisma.event.findUnique.mockResolvedValue(currentEvent);
    prisma.$transaction.mockImplementation(async (operation: (transaction: typeof tx) => Promise<unknown>) =>
      operation(tx),
    );
    prisma.auditLogEntry.findUniqueOrThrow.mockResolvedValue(revertLog);

    await expect(
      service.revertEntry({ entryId: 'audit-event-policy', mode: AuditLogRevertMode.ENTRY_ONLY }, undefined),
    ).resolves.toEqual(expect.objectContaining({ id: 'audit-event-policy-revert' }));

    expect(tx.event.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { attendanceEligibility: 'ANYONE' } }),
    );
    expect(attendanceCategories.refreshForEvent).toHaveBeenCalledWith('event-1', tx);
  });

  it('reverts an interest-enable change without losing the audited setting', async () => {
    const targetEntry = createAuditEntry({
      id: 'audit-event-interest',
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      operation: AuditLogOperation.UPDATE,
      eventId: 'event-1',
      before: { interestEnabled: false },
      after: { interestEnabled: true },
      changedFields: ['interestEnabled'],
    });
    const currentEvent = { id: 'event-1', interestEnabled: true, deletedAt: null, description: 'Unchanged content' };
    const revertLog = createAuditEntry({
      id: 'audit-event-interest-revert',
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      operation: AuditLogOperation.REVERT,
      revertTargetId: targetEntry.id,
    });
    const tx = createTransaction({ ...currentEvent, interestEnabled: false }, revertLog);
    prisma.auditLogEntry.findUnique.mockResolvedValue(targetEntry);
    prisma.event.findUnique.mockResolvedValue(currentEvent);
    prisma.$transaction.mockImplementation(async (operation: (transaction: typeof tx) => Promise<unknown>) =>
      operation(tx),
    );
    prisma.auditLogEntry.findUniqueOrThrow.mockResolvedValue(revertLog);

    await expect(
      service.revertEntry({ entryId: targetEntry.id, mode: AuditLogRevertMode.ENTRY_ONLY }, undefined),
    ).resolves.toEqual(expect.objectContaining({ id: revertLog.id }));

    expect(tx.event.update).toHaveBeenCalledWith(expect.objectContaining({ data: { interestEnabled: false } }));
    expect(tx.auditLogEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        before: { interestEnabled: true },
        after: { interestEnabled: false },
        changedFields: ['interestEnabled'],
      }),
    });
  });

  it('soft-deletes created events when reverting their creation', async () => {
    const targetEntry = createAuditEntry({
      id: 'audit-event-create',
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      operation: AuditLogOperation.CREATE,
      eventId: 'event-1',
      before: Prisma.JsonNull,
      after: {
        name: 'Evento',
      },
      changedFields: ['name'],
    });
    const currentEvent = {
      id: 'event-1',
      name: 'Evento',
      deletedAt: null,
    };
    const deletedEvent = {
      ...currentEvent,
      deletedAt: new Date('2026-06-22T12:00:00.000Z'),
    };
    const revertLog = createAuditEntry({
      id: 'audit-event-revert',
      entityType: AuditLogEntityType.EVENT,
      entityId: 'event-1',
      operation: AuditLogOperation.REVERT,
      revertTargetId: 'audit-event-create',
    });
    const tx = createTransaction(deletedEvent, revertLog);
    prisma.auditLogEntry.findUnique.mockResolvedValue(targetEntry);
    prisma.event.findUnique.mockResolvedValue(currentEvent);
    prisma.$transaction.mockImplementation(async (operation: (transaction: typeof tx) => Promise<unknown>) =>
      operation(tx),
    );
    prisma.auditLogEntry.findUniqueOrThrow.mockResolvedValue(revertLog);

    await expect(
      service.revertEntry(
        {
          entryId: 'audit-event-create',
          mode: AuditLogRevertMode.ENTRY_ONLY,
        },
        undefined,
      ),
    ).resolves.toEqual(expect.objectContaining({ id: 'audit-event-revert' }));

    expect(tx.event.update).toHaveBeenCalledWith({
      where: {
        id: 'event-1',
      },
      data: {
        deletedAt: expect.any(Date),
      },
      select: expect.objectContaining({
        id: true,
        deletedAt: true,
      }),
    });
    expect(typesenseSearch.deleteEvent).toHaveBeenCalledWith('event-1');
    expect(attendanceRealtime.notifyAllConnectedPeople).toHaveBeenCalledTimes(1);
  });
});

function createPrisma() {
  return {
    auditLogEntry: {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue(createAuditEntry()),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      update: jest.fn().mockResolvedValue(createAuditEntry()),
      updateMany: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
    },
    people: {
      findUnique: jest.fn(),
    },
    event: {
      findUnique: jest.fn(),
    },
    majorEvent: {
      findUnique: jest.fn(),
    },
    eventGroup: {
      findUnique: jest.fn(),
    },
    placePreset: {
      findUnique: jest.fn(),
    },
    eventManagerPermissionGrant: {
      findUnique: jest.fn(),
    },
    $transaction: jest.fn(),
  };
}

function createdChanges(prisma: ReturnType<typeof createPrisma>): AuditChange[] {
  return prisma.auditLogEntry.create.mock.calls[0][0].data.changes;
}

function updatedChanges(prisma: ReturnType<typeof createPrisma>): AuditChange[] {
  return prisma.auditLogEntry.update.mock.calls[0][0].data.changes;
}

type AuditChange = {
  field: string;
  before: unknown;
  after: unknown;
};

function createAuditEntry(overrides: Record<string, unknown> = {}) {
  const recordedAt = new Date('2026-06-22T12:00:00.000Z');

  return {
    id: 'audit-1',
    entityType: AuditLogEntityType.PERSON,
    entityId: 'person-1',
    entityLabel: 'Pessoa',
    operation: AuditLogOperation.UPDATE,
    summary: null,
    actorId: 'admin-1',
    actorName: 'Admin',
    actorEmail: 'admin@example.com',
    actorType: AuditLogActorType.USER,
    permission: null,
    eventId: null,
    majorEventId: null,
    eventGroupId: null,
    before: {},
    after: {},
    changes: [],
    changedFields: [],
    groupedCount: 1,
    firstRecordedAt: recordedAt,
    lastRecordedAt: recordedAt,
    createdAt: recordedAt,
    revertedAt: null,
    revertedById: null,
    revertedByName: null,
    revertedByEntryId: null,
    revertTargetId: null,
    revertMode: null,
    metadata: null,
    ...overrides,
  };
}

function createTransaction(updated: Record<string, unknown>, revertLog: ReturnType<typeof createAuditEntry>) {
  return {
    people: {
      update: jest.fn().mockResolvedValue(updated),
    },
    event: {
      update: jest.fn().mockResolvedValue(updated),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    priceTier: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    majorEvent: {
      update: jest.fn().mockResolvedValue(updated),
    },
    eventGroup: {
      update: jest.fn().mockResolvedValue(updated),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    placePreset: {
      update: jest.fn().mockResolvedValue(updated),
    },
    eventManagerPermissionGrant: {
      update: jest.fn().mockResolvedValue(updated),
    },
    auditLogEntry: {
      create: jest.fn().mockResolvedValue(revertLog),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
}

function createFrozenResources() {
  return {
    assertEventMutable: jest.fn(),
    assertEventUpdateMutable: jest.fn(),
    assertEventGroupMutable: jest.fn(),
    assertMajorEventMutable: jest.fn(),
  };
}

function createTypesenseSearch() {
  return {
    upsertEvent: jest.fn(),
    deleteEvent: jest.fn(),
    upsertMajorEvent: jest.fn(),
    deleteMajorEvent: jest.fn(),
    upsertEventGroup: jest.fn(),
    deleteEventGroup: jest.fn(),
    upsertPerson: jest.fn(),
    deletePerson: jest.fn(),
    upsertPlacePreset: jest.fn(),
    deletePlacePreset: jest.fn(),
    upsertAuditLogEntry: jest.fn().mockResolvedValue(undefined),
    searchAuditLogEntries: jest.fn().mockResolvedValue({ available: false, ids: [], found: 0 }),
  };
}

function createAuthenticatedUser(overrides: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    realm_access: {
      roles: [],
    },
    sub: undefined,
    preferredUsername: undefined,
    email: undefined,
    token: 'token',
    roles: [],
    roleSet: new Set(),
    permissions: [],
    permissionSet: new Set(),
    oidcScopes: [],
    oidcScopeSet: new Set(),
    scopes: [],
    scopeSet: new Set(),
    claims: {},
    ...overrides,
  };
}
