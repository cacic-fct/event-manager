import { BadRequestException, type INestApplication } from '@nestjs/common';
import { jest } from '@jest/globals';
import { Test } from '@nestjs/testing';
import { request } from 'node:http';
import type { Request } from 'express';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { PUBLIC_CERTIFICATE_PDF_MAX_BYTES } from '@cacic-fct/event-manager-public-contracts';
import { RateLimitGuard } from '../rate-limit/rate-limit.guard';
import { TurnstileService } from '../turnstile/turnstile.service';
import { PublicCertificateVerificationService } from './public-certificate-verification.service';

const extractId = jest.fn<(pdf: Buffer, signal?: AbortSignal) => Promise<string | null>>();
jest.unstable_mockModule('./extract-certificate-pdf-id', () => ({ extractCertificatePdfId: extractId }));
const { CertificatePdfValidationController } = await import('./certificate-pdf-validation.controller');
const { CertificatePdfVerificationService } = await import('./certificate-pdf-verification.service');

describe('certificate PDF verification over HTTP', () => {
  const id = '019cb4fe-76e3-7000-8000-8a75e6b8f1cb';
  const pdf = Buffer.from('%PDF-1.7\n');
  const result = { certificate: null, revokedAt: null, previewToken: null };
  const turnstile = { assertValidToken: jest.fn<() => Promise<void>>() };
  const verification = { verify: jest.fn<() => Promise<typeof result>>() };
  let app: INestApplication;
  let url: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CertificatePdfValidationController],
      providers: [
        CertificatePdfVerificationService,
        { provide: TurnstileService, useValue: turnstile },
        { provide: PublicCertificateVerificationService, useValue: verification },
      ],
    })
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    url = `${await app.getUrl()}/certificates/validate/pdf`;
  });

  afterAll(async () => app.close());

  beforeEach(() => {
    turnstile.assertValidToken.mockReset().mockResolvedValue(undefined);
    verification.verify.mockReset().mockResolvedValue(result);
    extractId.mockReset().mockResolvedValue(id);
  });

  function upload(body: BodyInit = pdf, headers?: Record<string, string>) {
    return fetch(url, {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/pdf', 'X-Turnstile-Token': 'token', ...headers },
    });
  }

  it('verifies the extracted ID after checking Turnstile', async () => {
    const response = await upload();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(await response.json()).toEqual({ certificateId: id, ...result });
    expect(turnstile.assertValidToken).toHaveBeenCalledWith('token', expect.anything(), 'certificate_validation');
    expect(extractId).toHaveBeenCalledWith(pdf, expect.any(AbortSignal));
    expect(verification.verify).toHaveBeenCalledWith(id);
  });

  it('accepts already-consumed MCP bodies while the response remains connected', async () => {
    const verifier = app.get(CertificatePdfVerificationService);
    const consumed = { complete: true, destroyed: true } as Request;
    await expect(verifier.verifyPdf(consumed, async () => pdf, 'token')).resolves.toEqual({
      certificateId: id,
      ...result,
    });
  });

  it('times out a stalled PDF load even after MCP has consumed the request body', async () => {
    const verifier = app.get(CertificatePdfVerificationService);
    const consumed = { complete: true, destroyed: true } as Request;
    const loadPdf = jest.fn<(signal: AbortSignal) => Promise<Buffer>>(() => new Promise<Buffer>(() => undefined));
    await expect(verifier.verifyPdf(consumed, loadPdf, 'token')).rejects.toThrow('timed out');
    expect(loadPdf.mock.calls[0][0].aborted).toBe(true);
    expect(extractId).not.toHaveBeenCalled();
    await expect(verifier.verifyPdf(consumed, async () => pdf, 'token')).resolves.toHaveProperty('certificateId', id);
  }, 20_000);

  it('rejects invalid tokens and files without calling the parser', async () => {
    turnstile.assertValidToken.mockRejectedValueOnce(new BadRequestException('Invalid token'));
    expect((await upload()).status).toBe(400);
    expect((await upload('not a PDF')).status).toBe(400);
    expect(extractId).not.toHaveBeenCalled();
  });

  it('rejects a PDF without a unique code before looking up a certificate', async () => {
    extractId.mockResolvedValueOnce(null);
    expect((await upload()).status).toBe(422);
    expect(verification.verify).not.toHaveBeenCalled();
  });

  it('rejects multipart, compressed transport, and oversized bodies before Turnstile', async () => {
    const form = new FormData();
    form.append('file', new Blob([pdf], { type: 'application/pdf' }), 'first.pdf');
    form.append('file', new Blob([pdf], { type: 'application/pdf' }), 'second.pdf');
    expect((await fetch(url, { method: 'POST', body: form })).status).toBe(415);
    expect((await upload(pdf, { 'Content-Encoding': 'gzip' })).status).toBe(415);
    expect((await upload(Buffer.alloc(PUBLIC_CERTIFICATE_PDF_MAX_BYTES + 1))).status).toBe(413);
    expect(turnstile.assertValidToken).not.toHaveBeenCalled();
    expect(extractId).not.toHaveBeenCalled();
  });

  it('enforces the same byte limit for a chunked body without a length header', async () => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf', 'X-Turnstile-Token': 'token' },
      duplex: 'half',
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.alloc(PUBLIC_CERTIFICATE_PDF_MAX_BYTES + 1));
          controller.close();
        },
      }),
    } as RequestInit & { duplex: 'half' });
    expect(response.status).toBe(413);
    expect(extractId).not.toHaveBeenCalled();
  });

  it('cancels disconnected clients but holds admission until extraction stops', async () => {
    const signals: AbortSignal[] = [];
    const finish: Array<() => void> = [];
    extractId.mockImplementation(
      (_pdf, signal) =>
        new Promise((_resolve, reject) => {
          if (!signal) {
            reject(new Error('Missing cancellation signal'));
            return;
          }
          signals.push(signal);
          finish.push(() => reject(new Error('Parser stopped')));
        }),
    );
    const clients = [new AbortController(), new AbortController()];
    const uploads = clients.map((client) =>
      fetch(url, {
        method: 'POST',
        body: pdf,
        signal: client.signal,
        headers: { 'Content-Type': 'application/pdf', 'X-Turnstile-Token': 'token' },
      }).catch(() => undefined),
    );
    try {
      for (let attempt = 0; attempt < 200 && signals.length < 2; attempt++) {
        await setImmediate();
      }
      expect(signals).toHaveLength(2);
      // Reading a complete request body must not cancel an extraction.
      expect(signals.every((signal) => !signal.aborted)).toBe(true);
      clients.forEach((client) => client.abort());
      await Promise.all(uploads);
      for (let attempt = 0; attempt < 200 && signals.some((signal) => !signal.aborted); attempt++) {
        await setImmediate();
      }
      expect(signals.every((signal) => signal.aborted)).toBe(true);
      expect((await upload()).status).toBe(503);
      expect(verification.verify).not.toHaveBeenCalled();
    } finally {
      finish.forEach((stop) => stop());
    }
    extractId.mockResolvedValue(id);
    await setImmediate();
    expect((await upload()).status).toBe(200);
  });

  it('closes incomplete uploads at the deadline and releases both slots', async () => {
    const startedAt = performance.now();
    const testDeadline = AbortSignal.timeout(18_000);
    const clients = Array.from({ length: 2 }, () =>
      request(url, {
        method: 'POST',
        signal: testDeadline,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Length': pdf.length + 100,
          'X-Turnstile-Token': 'token',
        },
      }),
    );
    const closed = clients.map(
      (client) =>
        new Promise<void>((resolve) => {
          client.on('error', () => undefined);
          client.once('close', resolve);
          client.write(pdf);
        }),
    );
    try {
      for (let attempt = 0; attempt < 200 && turnstile.assertValidToken.mock.calls.length < 2; attempt++) {
        await setImmediate();
      }
      expect(turnstile.assertValidToken).toHaveBeenCalledTimes(2);
      expect((await upload()).status).toBe(503);
      await delay(100);
      expect(clients.every((client) => !client.destroyed)).toBe(true);
      await Promise.all(closed);
      expect(testDeadline.aborted).toBe(false);
      expect(performance.now() - startedAt).toBeGreaterThanOrEqual(15_000);
      expect(extractId).not.toHaveBeenCalled();
      expect((await upload()).status).toBe(200);
    } finally {
      clients.forEach((client) => client.destroy());
    }
  }, 20_000);

  it('bounds concurrent work and recovers the slots after parser errors', async () => {
    let fail!: (error: Error) => void;
    const pending = new Promise<string | null>((_resolve, reject) => {
      fail = reject;
    });
    extractId.mockReturnValueOnce(pending).mockReturnValueOnce(pending);
    const admitted = [upload(), upload()];
    try {
      for (let attempt = 0; attempt < 200 && extractId.mock.calls.length < 2; attempt++) {
        await setImmediate();
      }
      expect(extractId).toHaveBeenCalledTimes(2);
      expect((await upload()).status).toBe(503);
      expect(turnstile.assertValidToken).toHaveBeenCalledTimes(2);
    } finally {
      fail(new Error('Parser limit exceeded'));
    }
    expect((await Promise.all(admitted)).map((response) => response.status)).toEqual([400, 400]);
    expect((await upload()).status).toBe(200);
  });
});
