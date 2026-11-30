import { PassThrough, Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { jest } from '@jest/globals';
import { CurrentUserCertificateArchiveService } from '../../current-user/certificates/certificate-archive.service';
import { UserMcpRestOperations } from './rest-operations';
import { userMcpReadExecution } from '../shared/read-context';
import { adminMcpExecution } from '../admin-operations/execution-context';
import { ANONYMOUS_AUDIENCE } from '../../audiences/audience-context';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';

function setup() {
  const user: AuthenticatedUser = {
    sub: 'reader',
    claims: { azp: 'client' },
    token: 'test-token',
    realm_access: { roles: [] },
    roles: [],
    roleSet: new Set(),
    permissions: [],
    permissionSet: new Set(),
    oidcScopes: [],
    oidcScopeSet: new Set(),
    scopes: [],
    scopeSet: new Set(),
  };
  const prisma = {
    majorEventReceipt: { findFirst: jest.fn<() => Promise<{ id: string } | null>>() },
    ticketPurchase: { findFirst: jest.fn<() => Promise<{ id: string } | null>>() },
  };
  const currentUser = { requireCurrentPerson: jest.fn(async () => ({ id: 'own-person' })) };
  const audiences = {
    principalForMcpUser: jest.fn(async () => ({ ...ANONYMOUS_AUDIENCE, personIds: ['own-person'] })),
  };
  const receipts = {
    getReceiptImage: jest.fn<
      (id: string, user: AuthenticatedUser) => Promise<{ stream: Readable; contentType: string }>
    >(async () => ({ stream: Readable.from('receipt'), contentType: 'image/png' })),
  };
  const purchases = { image: jest.fn(async () => ({ stream: Readable.from('purchase'), contentType: 'image/png' })) };
  const forms = { download: jest.fn(), downloadById: jest.fn() };
  const certificate = { findMany: jest.fn(async () => [{ id: 'own-certificate', issuedAt: new Date() }]) };
  const stream = new PassThrough();
  const downloads = { createCertificatesArchive: jest.fn(async () => ({ stream, fileName: 'certificados.zip' })) };
  const archives = new CurrentUserCertificateArchiveService(
    { certificate } as never,
    currentUser as never,
    downloads as never,
  );
  const pdfs = { verifyPdf: jest.fn() };
  const uploads = { consume: jest.fn() };
  const authorization = { evaluatePermissions: jest.fn(async () => ['Event.Read']) };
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
    archives,
    pdfs as never,
    uploads as never,
    { assertAllowed: async () => undefined } as never,
    authorization as never,
  );
  return { rest, user, prisma, currentUser, receipts, purchases, forms, pdfs, uploads, stream, authorization };
}

describe('user MCP REST owning policies', () => {
  it('evaluates a bounded set of permissions for the authenticated account only', async () => {
    const { rest, user, authorization } = setup();
    const source = {} as never;
    const input = { permissions: [' Event.Read ', 'Event.Read', ''] };
    await expect(rest.execute('evaluateCurrentUserPermissions', input, source, 'owner')).rejects.toThrow();
    await expect(
      rest.execute('evaluateCurrentUserPermissions', { ...input, userId: 'other' }, source, 'owner', user),
    ).rejects.toThrow();
    await expect(
      rest.execute(
        'evaluateCurrentUserPermissions',
        { permissions: Array(101).fill('Event.Read') },
        source,
        'owner',
        user,
      ),
    ).rejects.toThrow();
    expect(authorization.evaluatePermissions).not.toHaveBeenCalled();

    await expect(rest.execute('evaluateCurrentUserPermissions', input, source, 'owner', user)).resolves.toEqual({
      permissions: ['Event.Read'],
    });
    expect(authorization.evaluatePermissions).toHaveBeenCalledWith(expect.objectContaining({ sub: user.sub }), [
      'Event.Read',
    ]);
  });

  it('cancels certificate archive streaming when the MCP response closes', async () => {
    const { rest, user, currentUser, stream } = setup();
    const response = new EventEmitter();
    const archive = rest.execute(
      'downloadCurrentUserCertificateArchive',
      {},
      { res: response } as never,
      'owner',
      user,
    );
    const failure = expect(archive).rejects.toThrow();
    await setImmediate();
    expect(response.listenerCount('close')).toBe(1);
    expect(currentUser.requireCurrentPerson).toHaveBeenCalledWith({
      req: expect.objectContaining({ user: expect.objectContaining({ token: '' }) }),
    });
    response.emit('close');
    await failure;
    expect(stream.destroyed).toBe(true);
    expect(response.listenerCount('close')).toBe(0);
  });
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
