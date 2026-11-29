import { userMcpReadExecution } from '../shared/read-context';
import { createHash } from 'node:crypto';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { MajorEventReceiptsController } from '../../major-event-receipts/major-event-receipts.controller';
import { TicketPurchasesController } from '../../ticket-purchases/ticket-purchases.controller';
import { SportsTeamRepresentativeLogoController } from '../../sports/logos/sports-team-logo.controller';
import { PrivacyController } from '../../privacy/privacy.controller';
import { NovuNotificationsController } from '../../notifications/novu-notifications.controller';
import { McpUserConfig } from './config';
import { McpUserWriteController } from './write.controller';
import { UserMcpRestWrites } from './write-rest';
const { jest } = import.meta;

const actor = { sub: 'owner', token: 'must-not-reach-controller', claims: { azp: 'assistant' } } as AuthenticatedUser;
const bytes = Buffer.from('synthetic image bytes');
const file = {
  uploadId: '01999999-1111-7000-8000-111111111111',
  fileName: 'comprovante.png',
  mimeType: 'image/png',
  sizeBytes: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex'),
};

function fixture() {
  const handlers = {
    receipt: { uploadReceipt: jest.fn(async () => ({ id: 'receipt' })) },
    purchase: { upload: jest.fn(async () => ({ storageKey: 'must-not-return' })) },
    logo: { submitChange: jest.fn(async () => ({ storageKey: 'must-not-return' })) },
    privacy: { acceptCookieBanner: jest.fn(async () => ({ synced: true })) },
    push: {
      registerPushSubscription: jest.fn(async () => undefined),
      currentPushRegistration: jest.fn(async () => {
        expect(userMcpReadExecution.getStore()?.phase).toBe('read');
        return { subscriberId: 'owner', subscriptions: [] };
      }),
    },
  };
  const modules = {
    get: (type: unknown) => {
      if (type === MajorEventReceiptsController) return handlers.receipt;
      if (type === TicketPurchasesController) return handlers.purchase;
      if (type === SportsTeamRepresentativeLogoController) return handlers.logo;
      if (type === PrivacyController) return handlers.privacy;
      if (type === NovuNotificationsController) return handlers.push;
      throw new Error('Unexpected controller');
    },
  };
  const uploads = { read: jest.fn(async () => bytes) };
  const config = { resourceUrl: 'https://example.test/api/mcp/user' } as McpUserConfig;
  return { handlers, uploads, bridge: new UserMcpRestWrites(modules as never, uploads as never, config) };
}

it('reuses the owning receipt handler with a verified file and a credential-free current principal', async () => {
  const { bridge, handlers, uploads } = fixture();
  expect(
    await bridge.execute('uploadCurrentUserMajorEventReceipt', { majorEventId: 'major-event', file }, actor),
  ).toEqual({ id: 'receipt' });
  expect(handlers.receipt.uploadReceipt).toHaveBeenCalledWith(
    'major-event',
    expect.objectContaining({ buffer: bytes, mimetype: 'image/png', size: bytes.length }),
    expect.objectContaining({
      user: expect.objectContaining({ sub: 'owner', token: '', authenticationTransport: 'mcp' }),
    }),
  );
  expect(uploads.read).toHaveBeenCalledWith(
    JSON.stringify(['user-write', 'https://example.test/api/mcp/user', 'owner', 'assistant']),
    file.uploadId,
  );
});

it('preserves the expected purchase offer and amount while hiding storage metadata', async () => {
  const { bridge, handlers } = fixture();
  expect(
    await bridge.execute(
      'uploadCurrentUserTicketPurchaseReceipt',
      { eventId: 'event', ticketConfigId: 'offer', expectedAmountCents: 2500, file },
      actor,
    ),
  ).toEqual({ success: true });
  expect(handlers.purchase.upload).toHaveBeenCalledWith(
    'event',
    expect.any(Object),
    'offer',
    '2500',
    expect.any(Object),
  );
});

it('preserves both optimistic team revisions and the representative review path', async () => {
  const { bridge, handlers } = fixture();
  expect(
    await bridge.execute(
      'submitCurrentUserSportsTeamLogo',
      { teamId: 'team', expectedRevision: 3, expectedRequestRevision: 4, file },
      actor,
    ),
  ).toEqual({ success: true });
  expect(handlers.logo.submitChange).toHaveBeenCalledWith(
    'team',
    3,
    4,
    expect.objectContaining({ buffer: bytes }),
    expect.any(Object),
  );
});

it('reuses privacy and push recipient checks with strict validated schemas', async () => {
  const { bridge, handlers } = fixture();
  expect(await bridge.execute('acceptCurrentUserCookieBanner', {}, actor)).toEqual({ synced: true });
  const input = {
    subscriberId: 'owner',
    endpoint: 'https://fcm.googleapis.com/synthetic',
    p256dh: 'B' + 'a'.repeat(86),
    auth: 'b'.repeat(22),
  };
  expect(await bridge.execute('registerCurrentUserPushSubscription', input, actor)).toEqual({ success: true });
  expect(handlers.push.registerPushSubscription).toHaveBeenCalledWith(
    expect.objectContaining({ user: expect.objectContaining({ sub: 'owner' }) }),
    input,
  );
  await expect(
    bridge.execute('registerCurrentUserPushSubscription', { ...input, userId: 'other' }, actor),
  ).rejects.toThrow();
});

it('rejects file substitution, changed size, unsafe names and unknown operations before a handler runs', async () => {
  const { bridge, handlers } = fixture();
  for (const altered of [
    { ...file, sha256: '0'.repeat(64) },
    { ...file, sizeBytes: bytes.length + 1 },
    { ...file, fileName: '../private' },
    { ...file, fileName: 'recibo\uD800.pdf' },
    { ...file, fileName: 'recibo\uDC00.pdf' },
  ]) {
    await expect(
      bridge.execute('uploadCurrentUserMajorEventReceipt', { majorEventId: 'event', file: altered }, actor),
    ).rejects.toThrow();
  }
  await expect(bridge.execute('adminUpload', { file }, actor)).rejects.toThrow();
  expect(handlers.receipt.uploadReceipt).not.toHaveBeenCalled();
});

it('preserves accented and emoji file names', async () => {
  const { bridge } = fixture();
  await expect(bridge.file(actor, { ...file, fileName: 'inscrição 🎟️.png' })).resolves.toMatchObject({
    originalname: 'inscrição 🎟️.png',
  });
});

it.each(['acceptCurrentUserCookieBanner', 'registerCurrentUserPushSubscription'])(
  'revalidates before external dispatch for %s',
  async (operation) => {
    const { bridge, handlers } = fixture();
    const before = jest.fn(async () => {
      throw new Error('consent revoked');
    });
    const args =
      operation === 'acceptCurrentUserCookieBanner'
        ? {}
        : {
            subscriberId: 'owner',
            endpoint: 'https://fcm.googleapis.com/synthetic',
            p256dh: 'B' + 'a'.repeat(86),
            auth: 'b'.repeat(22),
          };
    await expect(bridge.execute(operation, args, actor, before)).rejects.toThrow('consent revoked');
    expect(handlers.privacy.acceptCookieBanner).not.toHaveBeenCalled();
    expect(handlers.push.registerPushSubscription).not.toHaveBeenCalled();
  },
);

it('encodes reserved filename characters without changing preview bytes or security headers', async () => {
  const writes = {
    file: jest.fn(async () => ({
      buffer: bytes,
      originalname: "recibo d'água(1)*.png",
      mimetype: 'image/png',
      size: bytes.length,
    })),
  };
  const controller = new McpUserWriteController(writes as never);
  const headers = new Map<string, string>();
  const response = { setHeader: (name: string, value: string) => headers.set(name, value) };
  const stream = await controller.file({ user: actor } as never, file.uploadId, response as never);
  expect(headers.get('Content-Disposition')).toBe("inline; filename*=UTF-8''recibo%20d%27%C3%A1gua%281%29%2A.png");
  expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(headers.get('Content-Security-Policy')).toBe("sandbox; default-src 'none'");
  expect(headers.get('Content-Length')).toBe(String(bytes.length));
  const chunks: Buffer[] = [];
  for await (const chunk of stream.getStream()) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks)).toEqual(bytes);
});

it('reads push recipient state in a read-only MCP context during browser review', async () => {
  const { bridge } = fixture();
  await expect(bridge.pushSnapshot(actor, 'https://fcm.googleapis.com/synthetic')).resolves.toEqual({
    subscriberId: 'owner',
    subscriptions: [],
  });
  expect(userMcpReadExecution.getStore()).toBeUndefined();
});
