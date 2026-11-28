import { AuditLogOperation } from '@prisma/client';
import { CertificateIssuanceRefresh } from './certificate-issuance-refresh';
const { jest } = import.meta;

describe('CertificateIssuanceRefresh', () => {
  it('keeps queued recipient writes sequential when the server uses a single-recipient batch', async () => {
    let concurrentWrites = 0;
    let peakWrites = 0;
    const upsert = jest.fn(async () => {
      concurrentWrites += 1;
      peakWrites = Math.max(peakWrites, concurrentWrites);
      await Promise.resolve();
      concurrentWrites -= 1;
      return { certificate: { id: 'certificate' }, shouldNotify: true };
    });
    const refresh = new CertificateIssuanceRefresh(
      { certificate: { findMany: jest.fn().mockResolvedValue([]) } } as never,
      {} as never,
      {
        resolveEligibleRecipients: jest
          .fn()
          .mockResolvedValue([{ person: { id: 'first' } }, { person: { id: 'second' } }, { person: { id: 'third' } }]),
      } as never,
      upsert as never,
      { resolveActor: jest.fn() } as never,
    );
    await refresh.issueForConfig({ id: 'config', issuedTo: 'ATTENDEE' } as never, undefined, { batchSize: 1 });
    expect(peakWrites).toBe(1);
    expect(upsert).toHaveBeenCalledTimes(3);
  });

  it('refreshes each person configuration once while preserving its first-seen order', async () => {
    const prisma = transactionPrisma([{ configId: 'config-1' }, { configId: 'config-2' }, { configId: 'config-1' }]);
    const eligibility = {
      getConfigById: jest.fn(async (id: string) => ({ id })),
      resolveEligibleRecipients: jest.fn(async () => [{ person: { id: 'person-1' } }]),
    };
    const upsertCertificate = jest.fn(async (config: { id: string }) => ({
      certificate: { id: `certificate-${config.id}` },
      shouldNotify: false,
    }));
    const refresh = new CertificateIssuanceRefresh(
      prisma as never,
      { normalizeRequiredId: jest.fn((_field: string, value: string) => value) } as never,
      eligibility as never,
      upsertCertificate as never,
      { record: jest.fn(), resolveActor: jest.fn().mockResolvedValue(undefined) } as never,
    );

    await refresh.refreshForPerson('person-1', 'admin-1');

    expect(eligibility.getConfigById).toHaveBeenNthCalledWith(1, 'config-1');
    expect(eligibility.getConfigById).toHaveBeenNthCalledWith(2, 'config-2');
    expect(eligibility.getConfigById).toHaveBeenCalledTimes(2);
    expect(upsertCertificate).toHaveBeenCalledTimes(2);
  });

  it.each(['profile refresh', 'people merge', 'folder rename'])(
    'keeps issuance silent during %s',
    async (operation) => {
      const config = { id: 'config-1', issuedTo: 'ATTENDEE' };
      const recipient = { person: { id: 'person-1' } };
      const certificate = { id: 'certificate-1' };
      const prisma = {
        ...transactionPrisma([{ configId: config.id, personId: recipient.person.id }], []),
        certificateConfig: { findMany: jest.fn().mockResolvedValue([config]) },
      };
      const upsertCertificate = jest.fn().mockResolvedValue({ certificate, shouldNotify: true });
      const refresh = new CertificateIssuanceRefresh(
        prisma as never,
        { normalizeRequiredId: jest.fn((_field: string, value: string) => value) } as never,
        {
          getConfigById: jest.fn().mockResolvedValue(config),
          resolveEligibleRecipients: jest.fn().mockResolvedValue([recipient]),
        } as never,
        upsertCertificate as never,
        { resolveActor: jest.fn().mockResolvedValue(undefined) } as never,
      );

      switch (operation) {
        case 'profile refresh':
          await expect(refresh.refreshForPerson(recipient.person.id)).resolves.toEqual([certificate]);
          break;
        case 'people merge':
          await expect(refresh.refreshAfterPeopleMerge(recipient.person.id, 'source-person')).resolves.toEqual([
            certificate,
          ]);
          break;
        case 'folder rename':
          await expect(
            refresh.reissueFolder('folder-1', undefined, prisma as never, { notify: false }),
          ).resolves.toEqual({
            certificateCount: 1,
            configCount: 1,
          });
          break;
      }

      expect(upsertCertificate).toHaveBeenCalledTimes(1);
      expect(upsertCertificate).toHaveBeenCalledWith(
        config,
        recipient,
        undefined,
        expect.objectContaining({ notify: false, createNotifications: false }),
      );
    },
  );

  it('audits every active source certificate deleted after a people merge', async () => {
    const sourceCertificate = { id: 'certificate-1', personId: 'source-person', deletedAt: null };
    const prisma = transactionPrisma([], [sourceCertificate]);
    const audit = { record: jest.fn(), resolveActor: jest.fn().mockResolvedValue(undefined) };
    const refresh = new CertificateIssuanceRefresh(
      prisma as never,
      { normalizeRequiredId: jest.fn((_field: string, value: string) => value) } as never,
      {} as never,
      jest.fn() as never,
      audit as never,
    );

    await refresh.refreshAfterPeopleMerge('target-person', 'source-person', 'admin-1');

    expect(prisma.certificate.updateMany).toHaveBeenCalledWith({
      where: { personId: 'source-person', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    });
    expect(audit.record).toHaveBeenCalledWith(
      sourceCertificate,
      expect.objectContaining({ ...sourceCertificate, deletedAt: expect.any(Date) }),
      AuditLogOperation.DELETE,
      'admin-1',
      prisma,
      undefined,
    );
  });

  it('does not delete or audit when the source person has no active certificates after a people merge', async () => {
    const prisma = transactionPrisma([], []);
    const audit = { record: jest.fn(), resolveActor: jest.fn().mockResolvedValue(undefined) };
    const refresh = new CertificateIssuanceRefresh(
      prisma as never,
      { normalizeRequiredId: jest.fn((_field: string, value: string) => value) } as never,
      {} as never,
      jest.fn() as never,
      audit as never,
    );

    await refresh.refreshAfterPeopleMerge('target-person', 'source-person', 'admin-1');

    expect(prisma.certificate.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });
});

function transactionPrisma(...findManyResults: unknown[]) {
  const prisma = {
    certificate: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    $transaction: jest.fn(async (callback: (tx: unknown) => unknown) => callback(prisma)),
  };
  for (const result of findManyResults) {
    prisma.certificate.findMany.mockResolvedValueOnce(result);
  }
  return prisma;
}
