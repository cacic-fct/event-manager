import { PassThrough, Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { jest } from '@jest/globals';
import { ForbiddenException } from '@nestjs/common';
import { RATE_LIMIT_POLICIES } from '../../rate-limit/rate-limit.policies';
import { CurrentUserCertificateArchiveService } from '../../current-user/certificates/certificate-archive.service';
import { UserMcpRestOperations } from './rest-operations';
import { USER_MCP_REST_OPERATIONS } from './rest-catalog';
import { userMcpReadExecution } from '../shared/read-context';
import { adminMcpExecution } from '../admin-operations/execution-context';
import { ANONYMOUS_AUDIENCE, audienceContext } from '../../audiences/audience-context';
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
  const certificate = {
    findMany: jest.fn(async () => [{ id: 'own-certificate', issuedAt: new Date() }]),
    count: jest.fn(async () => 1),
  };
  const prisma = {
    certificate,
    eventSubscription: { findMany: jest.fn(async () => []) },
    majorEventSubscriptionEventSelection: { findMany: jest.fn(async () => []) },
    sportsMatch: { findMany: jest.fn(async () => []) },
    eventLecturer: { findMany: jest.fn(async () => []) },
    eventAttendance: { findMany: jest.fn(async () => []) },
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
  const file = async () => ({ stream: Readable.from('image'), contentType: 'image/webp' });
  const forms = { download: jest.fn(file), downloadById: jest.fn(file) };
  const calendars = { buildPublicEventCalendar: jest.fn(async () => 'public-calendar') };
  const privacy = { getUserPrivacySettings: jest.fn(async () => ({ newsletter: false })) };
  const logos = {
    downloadPublic: jest.fn(async () => ({ stream: Readable.from('public-logo'), mimeType: 'image/svg+xml' })),
    download: jest.fn(async () => ({ stream: Readable.from('private-logo'), mimeType: 'image/png' })),
  };
  const sportsAccess = { requireTeamRepresentativeReader: jest.fn(async () => undefined) };
  const overlays = { render: jest.fn(async () => '<html>score</html>'), data: jest.fn(async () => ({ score: 2 })) };
  const previews = { read: jest.fn<() => Promise<Buffer | null>>(async () => Buffer.from('preview')) };
  const limits = { assertAllowed: jest.fn(async () => undefined) };
  const stream = new PassThrough();
  const downloads = { createCertificatesArchive: jest.fn(async () => ({ stream, fileName: 'certificados.zip' })) };
  const archives = new CurrentUserCertificateArchiveService(prisma as never, currentUser as never, downloads as never);
  const pdfs = {
    verifyPdf: jest.fn<
      (source: unknown, load: (signal: AbortSignal) => Promise<Buffer>, token: string) => Promise<{ valid: boolean }>
    >(async () => ({ valid: true })),
  };
  const uploads = {
    begin: jest.fn(async () => ({ uploadId: 'temporary-upload' })),
    append: jest.fn(async () => ({ nextOffset: 8 })),
    consume: jest.fn<(owner: string, id: string, signal: AbortSignal) => Promise<Buffer>>(async () =>
      Buffer.from('%PDF-1.7'),
    ),
  };
  const authorization = { evaluatePermissions: jest.fn(async () => ['Event.Read']) };
  const rest = new UserMcpRestOperations(
    { resourceUrl: 'https://example.test/api/mcp/user' } as never,
    prisma as never,
    currentUser as never,
    audiences as never,
    calendars as never,
    privacy as never,
    receipts as never,
    purchases as never,
    forms as never,
    logos as never,
    sportsAccess as never,
    overlays as never,
    previews as never,
    archives,
    pdfs as never,
    uploads as never,
    limits as never,
    authorization as never,
  );
  return {
    rest,
    user,
    prisma,
    currentUser,
    receipts,
    purchases,
    forms,
    pdfs,
    uploads,
    stream,
    authorization,
    calendars,
    privacy,
    logos,
    sportsAccess,
    overlays,
    previews,
    audiences,
    limits,
    certificate,
    downloads,
  };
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

describe('user MCP REST read dispatch', () => {
  const uploadId = '12345678-1234-4234-8234-123456789abc';
  const sha256 = 'a'.repeat(64);

  it.each([
    ['downloadPublicEventCalendar', { eventId: 'public-event' }, 'public-calendar'],
    ['downloadPublicSportsTeamLogo', { sportsTeamId: 'public-team', sha256 }, { contentType: 'image/svg+xml' }],
    [
      'publicSportsMatchOverlay',
      { matchId: 'public-match' },
      { contentType: 'text/html', content: '<html>score</html>' },
    ],
    ['publicSportsMatchOverlayData', { matchId: 'public-match' }, { score: 2 }],
    [
      'downloadPublicCertificatePreview',
      { certificateId: 'certificate', previewToken: 'signed-token' },
      { contentType: 'image/avif' },
    ],
    ['begin_user_pdf', { sizeBytes: 8, sha256 }, { uploadId: 'temporary-upload' }],
    ['append_user_pdf', { uploadId, offset: 0, base64: 'JVBERi0xLjc=' }, { nextOffset: 8 }],
    ['validatePublicCertificatePdf', { uploadId, turnstileToken: 'captcha' }, { valid: true }],
  ])('executes public %s anonymously even with a supplied account', async (field, args, expected) => {
    const fixture = setup();
    const assertAnonymous = () => {
      expect(audienceContext.getStore()).toBe(ANONYMOUS_AUDIENCE);
      expect(userMcpReadExecution.getStore()).toMatchObject({ operation: field, phase: 'read', user: undefined });
      expect(userMcpReadExecution.getStore()?.request).toMatchObject({ user: undefined, cookies: {} });
      expect(adminMcpExecution.getStore()).toBeUndefined();
    };
    fixture.calendars.buildPublicEventCalendar.mockImplementation(async () => {
      assertAnonymous();
      return 'public-calendar';
    });
    fixture.logos.downloadPublic.mockImplementation(async () => {
      assertAnonymous();
      return { stream: Readable.from('public-logo'), mimeType: 'image/svg+xml' };
    });
    fixture.overlays.render.mockImplementation(async () => {
      assertAnonymous();
      return '<html>score</html>';
    });
    fixture.overlays.data.mockImplementation(async () => {
      assertAnonymous();
      return { score: 2 };
    });
    fixture.previews.read.mockImplementation(async () => {
      assertAnonymous();
      return Buffer.from('preview');
    });
    fixture.uploads.begin.mockImplementation(async () => {
      assertAnonymous();
      return { uploadId: 'temporary-upload' };
    });
    fixture.uploads.append.mockImplementation(async () => {
      assertAnonymous();
      return { nextOffset: 8 };
    });
    fixture.pdfs.verifyPdf.mockImplementation(async () => {
      assertAnonymous();
      return { valid: true };
    });
    const result = await fixture.rest.execute(field, args, {} as never, 'anonymous-source', fixture.user);
    if (typeof expected === 'string') expect(result).toBe(expected);
    else expect(result).toMatchObject(expected);
    expect(fixture.audiences.principalForMcpUser).not.toHaveBeenCalled();
    expect(fixture.currentUser.requireCurrentPerson).not.toHaveBeenCalled();
    expect(userMcpReadExecution.getStore()).toBeUndefined();
    expect(audienceContext.getStore()).toBeUndefined();
  });

  it('forwards public resource IDs, preview tokens and overlay options to their owning services', async () => {
    const { rest, calendars, logos, previews, overlays } = setup();
    await rest.execute('downloadPublicEventCalendar', { eventId: 'event' }, {} as never, 'owner');
    expect(calendars.buildPublicEventCalendar).toHaveBeenCalledWith(
      'event',
      process.env.PUBLIC_APP_ORIGIN?.trim() || 'https://example.test',
    );
    await rest.execute('downloadPublicSportsTeamLogo', { sportsTeamId: 'team', sha256 }, {} as never, 'owner');
    expect(logos.downloadPublic).toHaveBeenCalledWith('team', sha256);
    await rest.execute(
      'publicSportsMatchOverlay',
      { matchId: 'match', options: { theme: 'dark' } },
      {} as never,
      'owner',
    );
    expect(overlays.render).toHaveBeenCalledWith('match', { theme: 'dark' });
    await rest.execute('publicSportsMatchOverlayData', { matchId: 'match' }, {} as never, 'owner');
    expect(overlays.data).toHaveBeenCalledWith('match');
    await rest.execute(
      'downloadPublicCertificatePreview',
      { certificateId: 'certificate', previewToken: 'signed' },
      {} as never,
      'owner',
    );
    expect(previews.read).toHaveBeenCalledWith('certificate', 'signed');
    previews.read.mockResolvedValue(null);
    await expect(
      rest.execute(
        'downloadPublicCertificatePreview',
        { certificateId: 'certificate', previewToken: 'expired' },
        {} as never,
        'owner',
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('keeps staged PDF ownership and defers upload consumption to the verification service', async () => {
    const { rest, uploads, pdfs } = setup();
    const source = {} as never;
    await rest.execute('begin_user_pdf', { sizeBytes: 8, sha256 }, source, 'bound-owner');
    expect(uploads.begin).toHaveBeenCalledWith('bound-owner', 8, sha256);
    await rest.execute('append_user_pdf', { uploadId, offset: 0, base64: 'JVBERi0xLjc=' }, source, 'bound-owner');
    expect(uploads.append).toHaveBeenCalledWith('bound-owner', uploadId, 0, 'JVBERi0xLjc=');
    pdfs.verifyPdf.mockRejectedValueOnce(new ForbiddenException('Captcha inválido.'));
    await expect(
      rest.execute('validatePublicCertificatePdf', { uploadId, turnstileToken: 'invalid' }, source, 'bound-owner'),
    ).rejects.toThrow('Captcha inválido.');
    expect(uploads.consume).not.toHaveBeenCalled();
    await rest.execute('validatePublicCertificatePdf', { uploadId, turnstileToken: 'captcha' }, source, 'bound-owner');
    expect(pdfs.verifyPdf).toHaveBeenLastCalledWith(source, expect.any(Function), 'captcha');
    expect(uploads.consume).not.toHaveBeenCalled();
    const signal = new AbortController().signal;
    await expect(pdfs.verifyPdf.mock.calls[1][1](signal)).resolves.toEqual(Buffer.from('%PDF-1.7'));
    expect(uploads.consume).toHaveBeenCalledWith('bound-owner', uploadId, signal);
  });

  it('uses the authenticated subject for privacy settings and passes sanitized identity to form image reads', async () => {
    const { rest, user, privacy, forms } = setup();
    await expect(rest.execute('currentUserPrivacySettings', {}, {} as never, 'owner', user)).resolves.toEqual({
      newsletter: false,
    });
    expect(privacy.getUserPrivacySettings).toHaveBeenCalledWith(user.sub);
    const safeUser = expect.objectContaining({ sub: user.sub, token: '', authenticationTransport: 'mcp' });
    await expect(
      rest.execute('downloadUserEventFormImage', { formId: 'form', imageId: 'image' }, {} as never, 'owner', user),
    ).resolves.toMatchObject({ contentType: 'image/webp', base64: Buffer.from('image').toString('base64') });
    expect(forms.download).toHaveBeenCalledWith('form', 'image', safeUser);
    await rest.execute('downloadUserEventFormImageById', { imageId: 'image' }, {} as never, 'owner', user);
    expect(forms.downloadById).toHaveBeenCalledWith('image', safeUser);
    forms.downloadById.mockRejectedValueOnce(new ForbiddenException('Formulário indisponível.'));
    await expect(
      rest.execute('downloadUserEventFormImageById', { imageId: 'other' }, {} as never, 'owner', user),
    ).rejects.toThrow('Formulário indisponível.');
  });

  it('checks current team representation before downloading a personal logo', async () => {
    const { rest, user, sportsAccess, logos } = setup();
    sportsAccess.requireTeamRepresentativeReader.mockRejectedValueOnce(
      new ForbiddenException('Representante necessário.'),
    );
    await expect(
      rest.execute('downloadCurrentUserSportsTeamLogo', { sportsTeamId: 'team', sha256 }, {} as never, 'owner', user),
    ).rejects.toThrow('Representante necessário.');
    expect(logos.download).not.toHaveBeenCalled();
    await expect(
      rest.execute('downloadCurrentUserSportsTeamLogo', { sportsTeamId: 'team', sha256 }, {} as never, 'owner', user),
    ).resolves.toMatchObject({ contentType: 'image/png', base64: Buffer.from('private-logo').toString('base64') });
    expect(sportsAccess.requireTeamRepresentativeReader).toHaveBeenLastCalledWith(
      { req: expect.objectContaining({ user: expect.objectContaining({ sub: user.sub, token: '' }) }) },
      'team',
    );
    expect(logos.download).toHaveBeenCalledWith('team', sha256);
  });

  it('returns a purchase receipt only after an owner-constrained lookup', async () => {
    const { rest, user, prisma, purchases } = setup();
    prisma.ticketPurchase.findFirst.mockResolvedValue({ id: 'own-purchase' });
    await expect(
      rest.execute('downloadTicketPurchaseReceipt', { purchaseId: 'own-purchase' }, {} as never, 'owner', user),
    ).resolves.toMatchObject({ contentType: 'image/png', base64: Buffer.from('purchase').toString('base64') });
    expect(prisma.ticketPurchase.findFirst).toHaveBeenCalledWith({
      where: { id: 'own-purchase', personId: 'own-person' },
      select: { id: true },
    });
    expect(purchases.image).toHaveBeenCalledWith('own-purchase', expect.objectContaining({ sub: user.sub, token: '' }));
  });

  it('derives the private calendar from the current person without a feed credential', async () => {
    const { rest, user, prisma, certificate } = setup();
    certificate.findMany.mockResolvedValue([]);
    await expect(rest.execute('downloadCurrentUserCalendar', {}, {} as never, 'owner', user)).resolves.toMatchObject({
      fileName: 'calendario-cacic-eventos.ics',
      content: expect.stringContaining('BEGIN:VCALENDAR'),
    });
    expect(prisma.eventSubscription.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ personId: { in: ['own-person'] } }),
      }),
    );
    expect(prisma.eventLecturer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ personId: { in: ['own-person'] } }),
      }),
    );
    expect(certificate.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ personId: { in: ['own-person'] } }),
      }),
    );
  });

  it('honors the owning archive quota before any certificate query or rendering', async () => {
    const { rest, user, limits, currentUser, certificate, downloads } = setup();
    limits.assertAllowed.mockRejectedValueOnce(new ForbiddenException('Limite de arquivos.'));
    await expect(rest.execute('downloadCurrentUserCertificateArchive', {}, {} as never, 'owner', user)).rejects.toThrow(
      'Limite de arquivos.',
    );
    expect(limits.assertAllowed).toHaveBeenCalledWith({
      policy: RATE_LIMIT_POLICIES.currentUserCertificateArchive,
      request: expect.objectContaining({ user: expect.objectContaining({ sub: user.sub, token: '' }) }),
    });
    expect(currentUser.requireCurrentPerson).not.toHaveBeenCalled();
    expect(certificate.findMany).not.toHaveBeenCalled();
    expect(downloads.createCertificatesArchive).not.toHaveBeenCalled();
  });

  it.each(USER_MCP_REST_OPERATIONS.filter((operation) => operation.access === 'USER'))(
    'requires authentication before dispatching $field',
    async ({ field }) => {
      const { rest, audiences, currentUser } = setup();
      await expect(rest.execute(field, {}, {} as never, 'anonymous-owner')).rejects.toMatchObject({ status: 401 });
      expect(audiences.principalForMcpUser).not.toHaveBeenCalled();
      expect(currentUser.requireCurrentPerson).not.toHaveBeenCalled();
    },
  );

  it('serializes selected certificates through the owning archive service with personal history audience', async () => {
    const { rest, user, stream, certificate, downloads } = setup();
    downloads.createCertificatesArchive.mockImplementation(async () => {
      expect(audienceContext.getStore()).toMatchObject({
        personIds: ['own-person'],
        pastParticipationBefore: expect.any(Date),
      });
      expect(userMcpReadExecution.getStore()?.operation).toBe('downloadCurrentUserCertificateArchive');
      stream.end(Buffer.from('archive'));
      return { stream, fileName: 'certificados.zip' };
    });
    await expect(
      rest.execute(
        'downloadCurrentUserCertificateArchive',
        { certificateIds: [uploadId, uploadId] },
        {} as never,
        'owner',
        user,
      ),
    ).resolves.toEqual({
      fileName: 'certificados.zip',
      contentType: 'application/zip',
      sizeBytes: 7,
      base64: Buffer.from('archive').toString('base64'),
    });
    expect(certificate.count).toHaveBeenCalledWith({
      where: { personId: 'own-person', deletedAt: null, issuedAt: { lte: expect.any(Date) }, id: { in: [uploadId] } },
    });
    expect(certificate.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ personId: 'own-person', id: { in: [uploadId] } }),
      }),
    );
  });

  it('rejects a foreign archive selection before querying certificate contents or rendering', async () => {
    const { rest, user, certificate, downloads } = setup();
    certificate.count.mockResolvedValue(0);
    await expect(
      rest.execute('downloadCurrentUserCertificateArchive', { certificateIds: [uploadId] }, {} as never, 'owner', user),
    ).rejects.toMatchObject({ status: 404 });
    expect(certificate.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ personId: 'own-person', id: { in: [uploadId] } }),
      }),
    );
    expect(certificate.findMany).not.toHaveBeenCalled();
    expect(downloads.createCertificatesArchive).not.toHaveBeenCalled();
  });
});
