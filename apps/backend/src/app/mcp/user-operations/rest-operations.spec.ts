import { Readable } from 'node:stream';
import { UserMcpRestOperations } from './rest-operations';
import { userMcpReadExecution } from '../shared/read-context';
import { adminMcpExecution } from '../admin-operations/execution-context';
import { ANONYMOUS_AUDIENCE } from '../../audiences/audience-context';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
const { jest } = import.meta;

function setup() {
  const user = { sub: 'reader', claims: { azp: 'client' }, token: 'private-token' } as AuthenticatedUser;
  const prisma = { majorEventReceipt: { findFirst: jest.fn() }, ticketPurchase: { findFirst: jest.fn() } };
  const currentUser = { requireCurrentPerson: jest.fn(async () => ({ id: 'own-person' })) };
  const audiences = {
    principalForMcpUser: jest.fn(async () => ({ ...ANONYMOUS_AUDIENCE, personIds: ['own-person'] })),
  };
  const receipts = {
    getReceiptImage: jest.fn(async () => ({ stream: Readable.from('receipt'), contentType: 'image/png' })),
  };
  const purchases = { image: jest.fn(async () => ({ stream: Readable.from('purchase'), contentType: 'image/png' })) };
  const forms = { download: jest.fn(), downloadById: jest.fn() };
  const pdfs = { verifyPdf: jest.fn() };
  const uploads = { consume: jest.fn() };
  const rest = new UserMcpRestOperations(
    { resourceUrl: 'https://example.test/api/mcp/user' } as never,
    prisma as never,
    currentUser as never,
    audiences as never,
    {} as never,
    {} as never,
    receipts as never,
    purchases as never,
    forms as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    pdfs as never,
    uploads as never,
    {} as never,
  );
  return { rest, user, prisma, currentUser, receipts, purchases, forms, pdfs, uploads };
}

describe('user MCP REST owning policies', () => {
  it('requires ownership for receipt reads even when the owning service can also admit administrative reviewers', async () => {
    const { rest, user, prisma, receipts, purchases } = setup();
    prisma.majorEventReceipt.findFirst.mockResolvedValue(null);
    prisma.ticketPurchase.findFirst.mockResolvedValue(null);
    await expect(
      rest.execute('downloadCurrentUserReceipt', { receiptId: 'other' }, {} as never, 'owner', user),
    ).rejects.toThrow();
    await expect(
      rest.execute('downloadTicketPurchaseReceipt', { purchaseId: 'other' }, {} as never, 'owner', user),
    ).rejects.toThrow();
    expect(prisma.majorEventReceipt.findFirst).toHaveBeenCalledWith({
      where: { id: 'other', personId: 'own-person' },
      select: { id: true },
    });
    expect(prisma.ticketPurchase.findFirst).toHaveBeenCalledWith({
      where: { id: 'other', personId: 'own-person' },
      select: { id: true },
    });
    expect(receipts.getReceiptImage).not.toHaveBeenCalled();
    expect(purchases.image).not.toHaveBeenCalled();
  });

  it('returns owned files through the original service inside user-only read context', async () => {
    const { rest, user, prisma, receipts } = setup();
    prisma.majorEventReceipt.findFirst.mockResolvedValue({ id: 'own-receipt' });
    receipts.getReceiptImage.mockImplementation(async (_id, safeUser) => {
      expect(safeUser).toMatchObject({ token: '', authenticationTransport: 'mcp' });
      expect(userMcpReadExecution.getStore()?.phase).toBe('read');
      expect(adminMcpExecution.getStore()).toBeUndefined();
      return { stream: Readable.from('receipt'), contentType: 'image/png' };
    });
    await expect(
      rest.execute('downloadCurrentUserReceipt', { receiptId: 'own-receipt' }, {} as never, 'owner', user),
    ).resolves.toMatchObject({ contentType: 'image/png', base64: Buffer.from('receipt').toString('base64') });
  });

  it('rejects anonymous personal operations, extra owner arguments and unknown operations before file access', async () => {
    const { rest, user, receipts } = setup();
    await expect(
      rest.execute('downloadCurrentUserReceipt', { receiptId: 'id' }, {} as never, 'owner'),
    ).rejects.toThrow();
    await expect(
      rest.execute('downloadCurrentUserReceipt', { receiptId: 'id', personId: 'other' }, {} as never, 'owner', user),
    ).rejects.toThrow();
    await expect(rest.execute('scheduleDeletion', {}, {} as never, 'owner', user)).rejects.toThrow();
    expect(receipts.getReceiptImage).not.toHaveBeenCalled();
  });
});
