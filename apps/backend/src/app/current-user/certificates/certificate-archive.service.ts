import { BadRequestException, Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { CertificateDownloadService } from '../../certificate/certificate-download.service';
import { PrismaService } from '../../prisma/prisma.service';
import { CurrentUserContextService } from '../context.service';

type RequestWithUser = Request & { user?: AuthenticatedUser };

@Injectable()
export class CurrentUserCertificateArchiveService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly currentUserContext: CurrentUserContextService,
    private readonly downloadService: CertificateDownloadService,
  ) {}

  async streamArchive(
    request: RequestWithUser,
    selectedIds?: string[],
    response = request.res,
  ): Promise<StreamableFile> {
    const person = await this.currentUserContext.requireCurrentPerson({ req: request });
    const issuedBefore = new Date();
    if (selectedIds) {
      const availableCount = await this.prisma.certificate.count({
        where: { personId: person.id, deletedAt: null, issuedAt: { lte: issuedBefore }, id: { in: selectedIds } },
      });
      if (availableCount !== selectedIds.length) {
        throw new NotFoundException(
          'One or more selected certificates are unavailable. Refresh the selection and try again.',
        );
      }
    }
    const certificates = this.archiveCertificates(person.id, issuedBefore, selectedIds);
    const first = await certificates.next();
    if (first.done) {
      throw new NotFoundException('No certificates were found for the current user.');
    }
    const firstCertificate = first.value;
    async function* archiveEntries() {
      yield firstCertificate;
      yield* certificates;
    }
    if (response?.destroyed) throw new BadRequestException('Certificate archive request was interrupted.');
    const archive = await this.downloadService.createCertificatesArchive(person.name, archiveEntries(), issuedBefore);
    const cancel = () => archive.stream.destroy();
    response?.once('close', cancel);
    archive.stream.once('close', () => response?.off('close', cancel));
    if (response?.destroyed) cancel();

    return new StreamableFile(archive.stream, {
      type: 'application/zip',
      disposition: `attachment; filename="${archive.fileName}"`,
    });
  }

  readSelectedIds(input: unknown): string[] {
    const ids = input && typeof input === 'object' && 'certificateIds' in input ? input.certificateIds : null;
    if (
      !Array.isArray(ids) ||
      ids.length === 0 ||
      ids.length > 10000 ||
      ids.some((id: unknown) => typeof id !== 'string' || !id.trim() || id.length > 128)
    ) {
      throw new BadRequestException('Select between 1 and 10000 valid certificate IDs.');
    }
    return [...new Set((ids as string[]).map((id) => id.trim()))];
  }

  private async *archiveCertificates(personId: string, issuedBefore: Date, selectedIds?: string[]) {
    let lastId: string | undefined;
    while (true) {
      const certificates = await this.prisma.certificate.findMany({
        where: {
          personId,
          deletedAt: null,
          issuedAt: { lte: issuedBefore },
          id: { ...(selectedIds ? { in: selectedIds } : {}), ...(lastId ? { gt: lastId } : {}) },
        },
        select: { id: true, issuedAt: true },
        orderBy: { id: 'asc' },
        take: 50,
      });
      yield* certificates;
      if (certificates.length < 50) {
        return;
      }
      lastId = certificates[certificates.length - 1].id;
    }
  }
}
