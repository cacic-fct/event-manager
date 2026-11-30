import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Request } from 'express';
import { PUBLIC_CERTIFICATE_PDF_MAX_BYTES } from '@cacic-fct/event-manager-public-contracts';
import { TURNSTILE_ACTIONS } from '@cacic-fct/shared-utils';
import { TurnstileService } from '../turnstile/turnstile.service';
import { PublicCertificateVerificationService } from './public-certificate-verification.service';
import { extractCertificatePdfId } from './extract-certificate-pdf-id';

const MAX_ACTIVE_UPLOADS = 2;
const UPLOAD_DEADLINE_MS = 15_000;

@Injectable()
export class CertificatePdfVerificationService {
  private activeUploads = 0;
  constructor(
    private readonly turnstile: TurnstileService,
    private readonly verification: PublicCertificateVerificationService,
  ) {}
  async verifyPdf(
    request: Request,
    loadPdf: (signal: AbortSignal) => Promise<Buffer>,
    turnstileToken: string | undefined,
  ) {
    if (this.activeUploads >= MAX_ACTIVE_UPLOADS) {
      throw new ServiceUnavailableException('Certificate PDF processing is busy.');
    }
    if (process.env.NODE_ENV === 'production' && process.platform !== 'linux') {
      throw new ServiceUnavailableException('Bounded certificate PDF processing is unavailable.');
    }

    // Admit before Turnstile or body buffering. Slow and aborted uploads must release their slot.
    this.activeUploads++;
    const extraction = new AbortController();
    const response = request.res;
    const interrupted = new BadRequestException('Certificate PDF upload was interrupted.');
    const cancelExtraction = () => {
      if (!response?.writableFinished) {
        extraction.abort(interrupted);
      }
    };
    const uploadAborted = new Promise<never>((_resolve, reject) => {
      extraction.signal.addEventListener('abort', () => reject(extraction.signal.reason), { once: true });
    });
    response?.on('close', cancelExtraction);
    const deadline = setTimeout(() => {
      extraction.abort(new BadRequestException('Certificate PDF upload timed out.'));
      if (!request.complete) {
        request.destroy();
      }
    }, UPLOAD_DEADLINE_MS);
    try {
      const pdf = await Promise.race([
        uploadAborted,
        (async () => {
          if ((!request.complete && request.destroyed) || response?.destroyed) throw interrupted;
          await this.turnstile.assertValidToken(turnstileToken, request, TURNSTILE_ACTIONS.certificateValidation);
          extraction.signal.throwIfAborted();
          if ((!request.complete && request.destroyed) || response?.destroyed) throw interrupted;
          return loadPdf(extraction.signal);
        })(),
      ]);
      extraction.signal.throwIfAborted();
      if (
        !Buffer.isBuffer(pdf) ||
        pdf.length > PUBLIC_CERTIFICATE_PDF_MAX_BYTES ||
        !/^%PDF-\d\.\d/.test(pdf.toString('ascii', 0, 8))
      ) {
        throw new BadRequestException('Invalid certificate PDF.');
      }
      clearTimeout(deadline);
      const certificateId = await extractCertificatePdfId(pdf, extraction.signal).catch(() => {
        throw new BadRequestException('Could not read the certificate PDF.');
      });
      extraction.signal.throwIfAborted();
      if (!certificateId) {
        throw new UnprocessableEntityException('No unique certificate ID in the PDF body.');
      }
      return { certificateId, ...(await this.verification.verify(certificateId)) };
    } finally {
      response?.off('close', cancelExtraction);
      clearTimeout(deadline);
      this.activeUploads--;
    }
  }
}
