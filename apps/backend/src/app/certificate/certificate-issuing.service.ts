import {
  Certificate,
  CertificateIssuedTo,
  CertificatePage,
  CertificateReissueResult,
  CertificateScope,
  DeletionResult,
} from '@cacic-fct/shared-data-types';
import {
  BadRequestException,
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AuditLogOperation, Prisma } from '@prisma/client';
import { AuditLogService } from '../audit-log/audit-log.service';
import { type AuditActor, type AuditPrismaClient } from '../audit-log/audit-log.types';
import { NovuNotificationsService } from '../notifications/novu-notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import type { DeferredInjection } from '../common/deferred-injection';
import {
  ACTIVE_OR_REVOKED_CERTIFICATE_WHERE,
  CERTIFICATE_SELECT,
  CERTIFICATE_CONFIG_SELECT,
  type CertificateRecord,
  type CertificateConfigRecord,
  buildConfigTargetWhere,
  mapCertificate,
} from './certificate.constants';
import { CertificateEligibilityService, type EligibleCertificateRecipient } from './certificate-eligibility.service';
import { CertificateAdministrationAudit } from './certificate-administration-audit';
import { CertificateIssuanceAudit } from './certificate-issuance-audit';
import { notifyCertificateAvailable } from './certificate-issuance-notifications';
import { CertificateNotificationJobsService } from './certificate-notification-jobs.service';
import { CertificateIssuanceRefresh, type CertificateIssuanceOptions } from './certificate-issuance-refresh';
import { CertificateIssuanceRecipients } from './certificate-issuance-recipients';
import { isManualCertificateIssuedTo } from './certificate-sports-roles';
import { buildCertificateRenderedData, hasSameJson } from './certificate-rendered-data';
import { lockCertificateRecipient } from './certificate-recipient-lock';
import { CertificateValidationService } from './certificate-validation.service';

type CertificateWriteClient = AuditPrismaClient;
type CertificateReissueClient = AuditPrismaClient;
type CertificateUpsertOptions = Omit<CertificateIssuanceOptions, 'client'> & {
  prisma?: CertificateWriteClient;
  restore?: { id: string; revokedAt: Date };
};

@Injectable()
export class CertificateIssuingService {
  private static readonly CERTIFICATE_ISSUING_BATCH_SIZE = 10;
  private readonly logger = new Logger(CertificateIssuingService.name);
  private readonly audit: CertificateIssuanceAudit;
  private readonly administrationAudit: CertificateAdministrationAudit;
  private readonly refresh: CertificateIssuanceRefresh;
  private readonly recipients: CertificateIssuanceRecipients;

  constructor(
    private readonly prisma: PrismaService,
    private readonly validation: CertificateValidationService,
    @Inject(forwardRef(() => CertificateEligibilityService))
    private readonly eligibilityService: DeferredInjection<CertificateEligibilityService>,
    private readonly notifications?: NovuNotificationsService,
    @Inject(forwardRef(() => AuditLogService))
    auditLog: DeferredInjection<AuditLogService> = { record: async () => undefined } as unknown as AuditLogService,
    private readonly notificationJobs?: CertificateNotificationJobsService,
  ) {
    this.audit = new CertificateIssuanceAudit(auditLog);
    this.administrationAudit = new CertificateAdministrationAudit(auditLog);
    this.recipients = new CertificateIssuanceRecipients(prisma, eligibilityService);
    this.refresh = new CertificateIssuanceRefresh(
      prisma,
      validation,
      eligibilityService,
      (config, recipient, issuedById, options) =>
        options === undefined
          ? this.upsertCertificateForRecipientResult(config, recipient, issuedById)
          : this.upsertCertificateForRecipientResult(config, recipient, issuedById, options),
      this.audit,
    );
  }

  async listCertificatesByTarget(
    scope: CertificateScope,
    targetId: string,
    configId?: string,
    skip?: number,
    take?: number,
    includeRevoked = false,
  ): Promise<Certificate[]> {
    const query = this.certificatePageQuery(scope, targetId, configId, skip, take, includeRevoked);
    const certificates = await this.prisma.certificate.findMany(query);
    return certificates.map(mapCertificate);
  }

  async listCertificatePageByTarget(
    scope: CertificateScope,
    targetId: string,
    options: { configId?: string; skip: number; take: number; includeRevoked?: boolean; personName?: string },
  ): Promise<CertificatePage> {
    const { configId, skip, take, includeRevoked = false, personName } = options;
    const query = this.certificatePageQuery(scope, targetId, configId, skip, take, includeRevoked, personName);
    const [certificates, totalCount] = await this.prisma.$transaction(
      (tx) => Promise.all([tx.certificate.findMany(query), tx.certificate.count({ where: query.where })]),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    return { items: certificates.map(mapCertificate), totalCount };
  }

  private certificatePageQuery(
    scope: CertificateScope,
    targetId: string,
    configId: string | undefined,
    skip: number | undefined,
    take: number | undefined,
    includeRevoked: boolean,
    personName?: string,
  ) {
    this.validation.assertSupportedScope(scope);
    const normalizedTargetId = this.validation.normalizeRequiredId('targetId', targetId);
    const normalizedConfigId = configId?.trim();
    const normalizedName = personName?.trim().replace(/[\\%_]/g, '\\$&');

    return {
      where: {
        ...(includeRevoked ? ACTIVE_OR_REVOKED_CERTIFICATE_WHERE : { deletedAt: null }),
        person: {
          deletedAt: null,
          ...(normalizedName ? { name: { contains: normalizedName, mode: 'insensitive' } } : {}),
        },
        config: {
          deletedAt: null,
          ...buildConfigTargetWhere(scope, normalizedTargetId),
          ...(normalizedConfigId ? { id: normalizedConfigId } : {}),
        },
      },
      select: CERTIFICATE_SELECT,
      orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
      skip,
      take,
    } satisfies Prisma.CertificateFindManyArgs;
  }

  async issueForPerson(configId: string, personId: string, issuedById?: string): Promise<Certificate> {
    const normalizedConfigId = this.validation.normalizeRequiredId('configId', configId);
    const normalizedPersonId = this.validation.normalizeRequiredId('personId', personId);
    const { config, recipient } = await this.resolvePersonRecipient(normalizedConfigId, normalizedPersonId);

    const certificate = await this.upsertCertificateForRecipient(config, recipient, issuedById);
    return mapCertificate(certificate);
  }

  async issueManualForPeople(configId: string, personIds: string[], issuedById?: string): Promise<Certificate[]> {
    const normalizedConfigId = this.validation.normalizeRequiredId('configId', configId);
    const config = await this.eligibilityService.getConfigById(normalizedConfigId);
    if (!isManualCertificateIssuedTo(config.issuedTo as CertificateIssuedTo)) {
      throw new BadRequestException('CSV imports are available only for manual certificate configurations.');
    }

    const uniquePersonIds = [
      ...new Set(personIds.map((personId) => this.validation.normalizeRequiredId('personId', personId))),
    ];
    const certificates: CertificateRecord[] = [];
    for (
      let index = 0;
      index < uniquePersonIds.length;
      index += CertificateIssuingService.CERTIFICATE_ISSUING_BATCH_SIZE
    ) {
      const batch = uniquePersonIds.slice(index, index + CertificateIssuingService.CERTIFICATE_ISSUING_BATCH_SIZE);
      const issuedBatch = await Promise.all(
        batch.map(async (personId) => {
          const recipient = await this.resolveRecipientForConfig(config, normalizedConfigId, personId);
          return this.upsertCertificateForRecipient(config, recipient, issuedById);
        }),
      );
      certificates.push(...issuedBatch);
    }

    return certificates.map(mapCertificate);
  }

  async issueManualForPeopleWithResults(
    configId: string,
    personIds: string[],
    issuedById?: string,
  ): Promise<{ certificates: Certificate[]; failedPersonIds: string[] }> {
    const normalizedConfigId = this.validation.normalizeRequiredId('configId', configId);
    const config = await this.eligibilityService.getConfigById(normalizedConfigId);
    if (!isManualCertificateIssuedTo(config.issuedTo as CertificateIssuedTo)) {
      throw new BadRequestException('CSV imports are available only for manual certificate configurations.');
    }

    const uniquePersonIds = [
      ...new Set(personIds.map((personId) => this.validation.normalizeRequiredId('personId', personId))),
    ];
    const certificates: CertificateRecord[] = [];
    const failedPersonIds: string[] = [];
    for (
      let index = 0;
      index < uniquePersonIds.length;
      index += CertificateIssuingService.CERTIFICATE_ISSUING_BATCH_SIZE
    ) {
      const batch = uniquePersonIds.slice(index, index + CertificateIssuingService.CERTIFICATE_ISSUING_BATCH_SIZE);
      const results = await Promise.all(
        batch.map(async (personId) => {
          try {
            const recipient = await this.resolveRecipientForConfig(config, normalizedConfigId, personId);
            return { personId, certificate: await this.upsertCertificateForRecipient(config, recipient, issuedById) };
          } catch (error: unknown) {
            this.logger.warn(
              `Certificate CSV row for person ${personId} failed after previous rows may have committed: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
            return { personId, certificate: null };
          }
        }),
      );
      for (const result of results) {
        if (result.certificate) {
          certificates.push(result.certificate);
        } else {
          failedPersonIds.push(result.personId);
        }
      }
    }

    return {
      certificates: certificates.map(mapCertificate),
      failedPersonIds,
    };
  }

  async issueMissedCertificates(
    configId: string,
    issuedById?: string,
    options: CertificateIssuanceOptions = {},
  ): Promise<Certificate[]> {
    const normalizedConfigId = this.validation.normalizeRequiredId('configId', configId);
    const config = await this.eligibilityService.getConfigById(normalizedConfigId);
    return (await this.refresh.issueForConfig(config, issuedById, options)).map(mapCertificate);
  }

  async issueForExistingConfigRecipients(
    sourceConfigId: string,
    targetConfigId: string,
    issuedById?: string,
  ): Promise<Certificate[]> {
    const normalizedSourceConfigId = this.validation.normalizeRequiredId('sourceConfigId', sourceConfigId);
    const normalizedTargetConfigId = this.validation.normalizeRequiredId('targetConfigId', targetConfigId);
    const sourceCertificates = await this.prisma.certificate.findMany({
      where: {
        configId: normalizedSourceConfigId,
        deletedAt: null,
        person: {
          deletedAt: null,
        },
      },
      select: {
        personId: true,
      },
      orderBy: {
        issuedAt: 'asc',
      },
    });
    const personIds = [...new Set(sourceCertificates.map((certificate) => certificate.personId))];
    const config = await this.eligibilityService.getConfigById(normalizedTargetConfigId);
    const recipients: EligibleCertificateRecipient[] = [];

    for (let index = 0; index < personIds.length; index += CertificateIssuingService.CERTIFICATE_ISSUING_BATCH_SIZE) {
      const batch = personIds.slice(index, index + CertificateIssuingService.CERTIFICATE_ISSUING_BATCH_SIZE);
      const issuedBatch = await Promise.allSettled(
        batch.map(async (personId) => {
          const normalizedPersonId = this.validation.normalizeRequiredId('personId', personId);
          return this.resolveRecipientForConfig(config, normalizedTargetConfigId, normalizedPersonId);
        }),
      );
      const unexpectedError = issuedBatch.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected' && !this.isExpectedRecipientSkipError(result.reason),
      );
      if (unexpectedError) {
        throw unexpectedError.reason;
      }
      recipients.push(
        ...issuedBatch
          .filter(
            (result): result is PromiseFulfilledResult<EligibleCertificateRecipient> => result.status === 'fulfilled',
          )
          .map((result) => result.value),
      );
    }

    const issuedCertificates = await this.prisma.$transaction(async (tx) => {
      const certificates: { certificate: CertificateRecord; shouldNotify: boolean }[] = [];
      for (
        let index = 0;
        index < recipients.length;
        index += CertificateIssuingService.CERTIFICATE_ISSUING_BATCH_SIZE
      ) {
        const batch = recipients.slice(index, index + CertificateIssuingService.CERTIFICATE_ISSUING_BATCH_SIZE);
        const issuedBatch = await Promise.all(
          batch.map((recipient) =>
            this.upsertCertificateForRecipientResult(config, recipient, issuedById, {
              notify: false,
              prisma: tx,
            }),
          ),
        );
        certificates.push(...issuedBatch);
      }

      return certificates;
    });

    await Promise.all(
      issuedCertificates
        .filter((issued) => issued.shouldNotify)
        .map((issued) => this.notifyCertificateAvailable(issued.certificate)),
    );

    return issuedCertificates.map((issued) => mapCertificate(issued.certificate));
  }

  async copyManualRecipients(
    sourceConfigId: string,
    targetConfigId: string,
    issuedById: string | undefined,
    client: CertificateWriteClient,
  ): Promise<CertificateRecord[]> {
    const normalizedSourceConfigId = this.validation.normalizeRequiredId('sourceConfigId', sourceConfigId);
    const normalizedTargetConfigId = this.validation.normalizeRequiredId('targetConfigId', targetConfigId);
    const [sourceConfig, targetConfig] = await Promise.all(
      [normalizedSourceConfigId, normalizedTargetConfigId].map((id) =>
        client.certificateConfig.findFirst({
          where: { id, deletedAt: null },
          select: CERTIFICATE_CONFIG_SELECT,
        }),
      ),
    );

    if (!sourceConfig || !targetConfig) {
      throw new NotFoundException('Certificate config was not found while copying manual recipients.');
    }
    if (
      !isManualCertificateIssuedTo(sourceConfig.issuedTo as CertificateIssuedTo) ||
      !isManualCertificateIssuedTo(targetConfig.issuedTo as CertificateIssuedTo)
    ) {
      throw new BadRequestException('Manual recipients can only be copied between manual certificate configurations.');
    }

    const sourceCertificates = await client.certificate.findMany({
      where: {
        configId: normalizedSourceConfigId,
        deletedAt: null,
        person: { deletedAt: null },
      },
      select: { personId: true },
      orderBy: { issuedAt: 'asc' },
    });
    const auditActor = await this.audit.resolveActor(issuedById, client);
    const issuedCertificates: CertificateRecord[] = [];

    for (
      let index = 0;
      index < sourceCertificates.length;
      index += CertificateIssuingService.CERTIFICATE_ISSUING_BATCH_SIZE
    ) {
      const batch = sourceCertificates.slice(index, index + CertificateIssuingService.CERTIFICATE_ISSUING_BATCH_SIZE);
      const results = await Promise.allSettled(
        batch.map(async ({ personId }) => {
          const recipient = await this.resolveRecipientForConfig(targetConfig, normalizedTargetConfigId, personId);
          return this.upsertCertificateForRecipientResult(targetConfig, recipient, issuedById, {
            auditActor,
            notify: false,
            prisma: client,
          });
        }),
      );
      const unexpectedError = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected' && !this.isExpectedRecipientSkipError(result.reason),
      );
      if (unexpectedError) {
        throw unexpectedError.reason;
      }
      issuedCertificates.push(
        ...results
          .filter(
            (result): result is PromiseFulfilledResult<{ certificate: CertificateRecord; shouldNotify: boolean }> =>
              result.status === 'fulfilled' && result.value.shouldNotify,
          )
          .map((result) => result.value.certificate),
      );
    }

    return issuedCertificates;
  }

  async notifyCopiedCertificates(certificates: CertificateRecord[]): Promise<void> {
    const results = await Promise.allSettled(
      certificates.map((certificate) => this.notifyCertificateAvailable(certificate)),
    );
    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.error('Could not enqueue a copied certificate notification.', result.reason);
      }
    }
  }

  private isExpectedRecipientSkipError(error: unknown): boolean {
    if (!(error instanceof BadRequestException)) {
      return false;
    }

    const response = error.getResponse();
    const message =
      typeof response === 'string'
        ? response
        : typeof response === 'object' && response !== null && 'message' in response
          ? response.message
          : undefined;
    const messages = Array.isArray(message) ? message : [message];

    return messages.some(
      (item) =>
        typeof item === 'string' &&
        item.startsWith('Person ') &&
        (item.includes(' was not found.') || item.includes(' is not eligible for config ')),
    );
  }

  async reissueAllCertificates(issuedById?: string): Promise<CertificateReissueResult> {
    return this.refresh.reissueAll(issuedById);
  }

  async reissueCertificatesForFolder(
    folderId: string,
    issuedById?: string,
    client: CertificateReissueClient = this.prisma,
    options: { notify?: boolean } = {},
  ): Promise<CertificateReissueResult> {
    return this.refresh.reissueFolder(folderId, issuedById, client, options);
  }

  async refreshIssuedCertificatesForPerson(personId: string, issuedById?: string): Promise<Certificate[]> {
    return (await this.refresh.refreshForPerson(personId, issuedById)).map(mapCertificate);
  }

  async refreshIssuedCertificatesAfterPeopleMerge(
    targetPersonId: string,
    sourcePersonId: string,
    issuedById?: string,
  ): Promise<Certificate[]> {
    return (await this.refresh.refreshAfterPeopleMerge(targetPersonId, sourcePersonId, issuedById)).map(mapCertificate);
  }

  async deleteCertificate(certificateId: string, deletedById?: string): Promise<DeletionResult> {
    const normalizedCertificateId = this.validation.normalizeRequiredId('certificateId', certificateId);
    await this.prisma.$transaction(async (tx) => {
      const certificate = await tx.certificate.findFirst({
        where: { id: normalizedCertificateId, deletedAt: null },
        select: CERTIFICATE_SELECT,
      });
      if (!certificate) {
        throw new NotFoundException(`Certificate ${normalizedCertificateId} not found.`);
      }
      await lockCertificateRecipient(tx, certificate.configId, certificate.personId);
      const deleted = await tx.certificate.update({
        where: { id: normalizedCertificateId, deletedAt: null },
        data: {
          deletedAt: new Date(),
          revokedAt: new Date(),
          revokedById: deletedById ?? null,
          revocationReason: 'ADMIN',
        },
        select: CERTIFICATE_SELECT,
      });
      await this.notificationJobs?.supersedeCertificateNotifications(normalizedCertificateId, tx);
      await this.recordCertificateAudit(certificate, deleted, AuditLogOperation.DELETE, deletedById, tx);
    });

    return {
      deleted: true,
      id: normalizedCertificateId,
    };
  }

  async restoreCertificate(
    certificateId: string,
    issuedById?: string,
    { allowDeferred = false }: { allowDeferred?: boolean } = {},
  ): Promise<Certificate> {
    const certificate = await this.prisma.certificate.findUnique({
      where: { id: certificateId, lgpdDeletionRequestId: null, person: { deletedAt: null } },
      select: CERTIFICATE_SELECT,
    });
    if (!certificate) throw new NotFoundException(`Certificate ${certificateId} not found.`);
    if (!certificate.revokedAt) {
      throw new BadRequestException('Este certificado não está revogado.');
    }
    const config = await this.eligibilityService.getConfigById(certificate.configId);
    const mayDefer = allowDeferred && !isManualCertificateIssuedTo(config.issuedTo as CertificateIssuedTo);
    const canIssueNow = config.isActive && config.certificateTemplate.isActive && !config.certificateTemplate.deletedAt;
    const recipients = canIssueNow
      ? await this.eligibilityService.resolveEligibleRecipients(config, certificate.personId)
      : [];
    const recipient = recipients.find(({ person }) => person.id === certificate.personId);
    if (!recipient) {
      if (mayDefer) {
        return this.clearCertificateRevocation(certificate, issuedById);
      }
      if (!canIssueNow) {
        throw new BadRequestException('Ative a configuração e selecione um modelo disponível antes de reemitir.');
      }
      throw new BadRequestException('A pessoa não atende aos critérios atuais para receber este certificado.');
    }
    return mapCertificate(
      await this.upsertCertificateForRecipient(config, recipient, issuedById, {
        restore: { id: certificate.id, revokedAt: certificate.revokedAt },
        force: true,
      }),
    );
  }

  private async clearCertificateRevocation(before: CertificateRecord, issuedById?: string): Promise<Certificate> {
    if (!before.deletedAt || !before.revokedAt) {
      throw new ConflictException('Não foi possível liberar a próxima emissão deste certificado.');
    }
    const certificate = await this.prisma.$transaction(async (tx) => {
      await lockCertificateRecipient(tx, before.configId, before.personId);
      const after = await tx.certificate.update({
        where: {
          id: before.id,
          personId: before.personId,
          person: { deletedAt: null },
          configId: before.configId,
          config: { deletedAt: null },
          deletedAt: before.deletedAt,
          revokedAt: before.revokedAt,
          lgpdDeletionRequestId: null,
        },
        data: { revokedAt: null, revokedById: null, revocationReason: null },
        select: CERTIFICATE_SELECT,
      });
      await this.recordCertificateAudit(before, after, AuditLogOperation.UPDATE, issuedById, tx);
      return after;
    });
    return mapCertificate(certificate);
  }

  private async resolvePersonRecipient(
    configId: string,
    personId: string,
  ): Promise<{ config: CertificateConfigRecord; recipient: EligibleCertificateRecipient }> {
    return this.recipients.resolvePersonRecipient(configId, personId);
  }

  private async resolveRecipientForConfig(
    config: CertificateConfigRecord,
    configId: string,
    personId: string,
    options: { personExists?: boolean } = {},
  ): Promise<EligibleCertificateRecipient> {
    return this.recipients.resolveForConfig(config, configId, personId, options);
  }

  private async upsertCertificateForRecipient(
    config: CertificateConfigRecord,
    recipient: EligibleCertificateRecipient,
    issuedById?: string,
    options: CertificateUpsertOptions = {},
  ) {
    const result = await this.upsertCertificateForRecipientResult(config, recipient, issuedById, options);
    return result.certificate;
  }

  private async upsertCertificateForRecipientResult(
    config: CertificateConfigRecord,
    recipient: EligibleCertificateRecipient,
    issuedById?: string,
    options: CertificateUpsertOptions = {},
  ): Promise<{ certificate: CertificateRecord; shouldNotify: boolean }> {
    const { issuanceRunId } = options;
    if (issuanceRunId && (!options.prisma || options.prisma === this.prisma)) {
      return this.prisma.$transaction((tx) =>
        this.upsertCertificateForRecipientResult(config, recipient, issuedById, { ...options, prisma: tx }),
      );
    }

    const createNotifications = options.createNotifications !== false;
    const shouldNotifyNow =
      (options.notify ?? true) && (options.prisma === undefined || options.prisma === this.prisma);
    const prisma = options.prisma ?? this.prisma;
    if (issuanceRunId) {
      // Check attribution under the same recipient lock used for issuance and revocation.
      await lockCertificateRecipient(prisma, config.id, recipient.person.id);
    }
    const existingCertificate = await prisma.certificate.findUnique({
      where: {
        personId_configId: {
          personId: recipient.person.id,
          configId: config.id,
        },
      },
      select: { ...CERTIFICATE_SELECT, ...(issuanceRunId ? { issuanceRunId: true } : {}) },
    });
    if (existingCertificate && issuanceRunId && existingCertificate.issuanceRunId === issuanceRunId) {
      return { certificate: existingCertificate, shouldNotify: false };
    }
    const { restore } = options;
    if (
      restore &&
      (existingCertificate?.id !== restore.id ||
        existingCertificate.revokedAt?.getTime() !== restore.revokedAt.getTime())
    ) {
      throw new ConflictException('A revogação do certificado mudou. Atualize a lista e tente novamente.');
    }
    if (existingCertificate?.revokedAt && !restore) {
      throw new ConflictException('Este certificado foi revogado. Remova a revogação antes de emitir novamente.');
    }
    const now = new Date();
    const currentRenderedData = existingCertificate
      ? this.buildRenderedData(config, recipient, existingCertificate.issuedAt)
      : null;
    const hasChanges =
      options.force === true ||
      !existingCertificate ||
      existingCertificate.deletedAt !== null ||
      existingCertificate.certificateTemplateId !== config.certificateTemplateId ||
      !hasSameJson(existingCertificate.renderedData, currentRenderedData);

    if (existingCertificate && !hasChanges) {
      return { certificate: existingCertificate, shouldNotify: false };
    }

    const issuedAt = hasChanges ? now : (existingCertificate?.issuedAt ?? now);
    const renderedData = this.buildRenderedData(config, recipient, issuedAt);

    if (!existingCertificate) {
      const createCertificate = async (client: CertificateWriteClient) => {
        if (!issuanceRunId) await lockCertificateRecipient(client, config.id, recipient.person.id);
        await this.prepareRecipientWrite(client, config, recipient.person.id, issuedById);
        const certificate = await client.certificate.create({
          data: {
            personId: recipient.person.id,
            configId: config.id,
            renderedData,
            certificateTemplateId: config.certificateTemplateId,
            issuedById: issuedById ?? null,
            issuedAt,
            ...(issuanceRunId ? { issuanceRunId } : {}),
          },
          select: CERTIFICATE_SELECT,
        });
        await this.recordCertificateAudit(
          null,
          certificate,
          AuditLogOperation.ISSUE,
          issuedById,
          client,
          options.auditActor,
          createNotifications,
        );
        if (createNotifications) {
          await this.notificationJobs?.createPendingOutbox(certificate, client);
        }
        return certificate;
      };
      const certificate =
        options.prisma && options.prisma !== this.prisma
          ? await createCertificate(options.prisma)
          : await this.prisma.$transaction((tx) => createCertificate(tx));
      if (shouldNotifyNow) {
        await this.notifyCertificateAvailableBestEffort(certificate);
      }
      return { certificate, shouldNotify: true };
    }

    const updateCertificate = async (client: CertificateWriteClient) => {
      if (!issuanceRunId) await lockCertificateRecipient(client, config.id, recipient.person.id);
      await this.prepareRecipientWrite(client, config, recipient.person.id, issuedById);
      const certificate = await client.certificate.update({
        where: {
          id: existingCertificate.id,
          revokedAt: restore?.revokedAt ?? null,
          ...(restore
            ? {
                personId: recipient.person.id,
                person: { deletedAt: null },
                configId: config.id,
                lgpdDeletionRequestId: null,
              }
            : {}),
        },
        data: {
          personId: recipient.person.id,
          configId: config.id,
          renderedData,
          certificateTemplateId: config.certificateTemplateId,
          issuedById: issuedById ?? null,
          issuedAt,
          ...(issuanceRunId ? { issuanceRunId } : {}),
          deletedAt: null,
          ...(restore ? { revokedAt: null, revokedById: null, revocationReason: null } : {}),
        },
        select: CERTIFICATE_SELECT,
      });
      await this.recordCertificateAudit(
        existingCertificate,
        certificate,
        AuditLogOperation.REISSUE,
        issuedById,
        client,
        options.auditActor,
        createNotifications,
      );
      if (createNotifications) {
        await this.notificationJobs?.createPendingOutbox(certificate, client);
      }
      return certificate;
    };
    const certificate =
      options.prisma && options.prisma !== this.prisma
        ? await updateCertificate(options.prisma)
        : await this.prisma.$transaction((tx) => updateCertificate(tx));
    if (shouldNotifyNow) {
      await this.notifyCertificateAvailableBestEffort(certificate);
    }
    return { certificate, shouldNotify: true };
  }

  private async prepareRecipientWrite(
    client: CertificateWriteClient,
    config: CertificateConfigRecord,
    personId: string,
    actorId?: string,
  ) {
    if (isManualCertificateIssuedTo(config.issuedTo as CertificateIssuedTo)) {
      const membership = await client.certificateManualRecipient.findUnique({
        where: { configId_personId: { configId: config.id, personId } },
      });
      if (membership?.removedAt) throw new ConflictException('Adicione a pessoa novamente à lista antes de emitir.');
      // Preserve compatibility with individual issuance and CSV imports.
      await client.certificateManualRecipient.upsert({
        where: { configId_personId: { configId: config.id, personId } },
        create: { configId: config.id, personId, createdById: actorId },
        update: {},
      });
      if (!membership) {
        await this.administrationAudit.record(
          client,
          config.id,
          actorId,
          AuditLogOperation.ASSIGN,
          'Destinatário adicionado à lista manual durante a emissão.',
          { resourceType: 'CERTIFICATE_MANUAL_RECIPIENT', personId, included: true },
          config,
        );
      }
    }
  }

  private async recordCertificateAudit(
    before: CertificateRecord | null,
    after: CertificateRecord,
    operation: AuditLogOperation,
    actorId: string | undefined,
    prisma: CertificateWriteClient,
    actor?: AuditActor,
    createNotifications = false,
  ): Promise<void> {
    return this.audit.record(before, after, operation, actorId, prisma, actor, createNotifications);
  }

  private async notifyCertificateAvailable(certificate: CertificateRecord): Promise<void> {
    if (this.notificationJobs) {
      await this.notificationJobs.enqueue(certificate);
      return;
    }
    return notifyCertificateAvailable(this.notifications, certificate);
  }

  private async notifyCertificateAvailableBestEffort(certificate: CertificateRecord): Promise<void> {
    try {
      await this.notifyCertificateAvailable(certificate);
    } catch (error: unknown) {
      this.logger.warn(
        `Certificate ${certificate.id} committed but availability notification enqueue failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private buildRenderedData(
    config: CertificateConfigRecord,
    recipient: EligibleCertificateRecipient,
    issuedAt: Date,
  ): Prisma.InputJsonObject {
    return buildCertificateRenderedData(config, recipient, issuedAt);
  }
}
