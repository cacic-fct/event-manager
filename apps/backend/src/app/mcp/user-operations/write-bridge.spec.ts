import { UserMcpWriteBridge } from './write-bridge';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
const { jest } = import.meta;
const user = { sub: 'owner', claims: { azp: 'assistant' } } as AuthenticatedUser;

it('compares privacy preferences independently of freshly generated fallback timestamps', async () => {
  const settings = { analytics_tracking: false };
  const restReads = {
    execute: jest
      .fn()
      .mockResolvedValueOnce({ settings, updatedAt: new Date(Date.now() - 1000) })
      .mockResolvedValueOnce({ settings, updatedAt: new Date() }),
  };
  const bridge = new UserMcpWriteBridge(
    {} as never,
    {} as never,
    {} as never,
    restReads as never,
    { owner: () => 'owner-key' } as never,
    {} as never,
    {} as never,
    {} as never,
  );
  expect(await bridge.snapshot('acceptCurrentUserCookieBanner', {}, user)).toEqual({ settings });
  expect(await bridge.snapshot('acceptCurrentUserCookieBanner', {}, user)).toEqual({ settings });
});

it('derives the purchase parent from the actual event and verifies the exact uploaded file before comparison', async () => {
  const reads = { execute: jest.fn(async () => []) };
  const files = { file: jest.fn(async () => Buffer.from('verified')) };
  const prisma = { event: { findFirst: jest.fn(async () => ({ majorEventId: 'actual-parent' })) } };
  const bridge = new UserMcpWriteBridge(
    {} as never,
    {} as never,
    reads as never,
    {} as never,
    files as never,
    prisma as never,
    {} as never,
    {} as never,
  );
  const input = { eventId: 'event', file: { uploadId: 'file' } };
  expect(await bridge.snapshot('uploadCurrentUserTicketPurchaseReceipt', input, user)).toEqual([]);
  expect(files.file).toHaveBeenCalledWith(user, input.file);
  expect(reads.execute).toHaveBeenCalledWith('myTicketPurchases', { majorEventId: 'actual-parent' }, {}, user);
});

it('rejects another athlete profile before reading or displaying its state', async () => {
  const prisma = { sportsRegistrationMember: { findFirst: jest.fn(async () => null) } };
  const bridge = new UserMcpWriteBridge(
    {} as never,
    { resourceUrl: 'https://example.test/api/mcp/user' } as never,
    {} as never,
    {} as never,
    {} as never,
    prisma as never,
    {} as never,
    {} as never,
  );
  await expect(
    bridge.snapshot(
      'updateCurrentUserSportsAthleteProfile',
      { input: { registrationMemberId: 'other-profile' } },
      user,
    ),
  ).rejects.toThrow('indisponível');
  expect(prisma.sportsRegistrationMember.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ teamMember: { person: { userId: 'owner', deletedAt: null } } }),
    }),
  );
});
