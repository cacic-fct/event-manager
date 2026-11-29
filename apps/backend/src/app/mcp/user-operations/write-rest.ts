import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { MajorEventReceiptsController } from '../../major-event-receipts/major-event-receipts.controller';
import { TicketPurchasesController } from '../../ticket-purchases/ticket-purchases.controller';
import { SportsTeamRepresentativeLogoController } from '../../sports/logos/sports-team-logo.controller';
import { PrivacyController } from '../../privacy/privacy.controller';
import { NovuNotificationsController } from '../../notifications/novu-notifications.controller';
import { McpReadUploads } from '../shared/read-uploads';
import { userMcpReadExecution } from '../shared/read-context';
import { mcpGraphqlRequest } from '../shared/graphql-request';
import { parseMcpOperationInput, parseMcpInput } from '../shared/schemas';
import { McpUserConfig } from './config';
import { USER_MCP_REST_WRITES, userMcpFileSchema } from './write-rest-catalog';
import { createHash } from 'node:crypto';

@Injectable()
export class UserMcpRestWrites {
  constructor(
    private readonly modules: ModuleRef,
    private readonly uploads: McpReadUploads,
    private readonly config: McpUserConfig,
  ) {}

  owner(user: AuthenticatedUser): string {
    return JSON.stringify(['user-write', this.config.resourceUrl, user.sub, user.claims['azp']]);
  }

  async file(user: AuthenticatedUser, input: unknown) {
    const meta = parseMcpInput(userMcpFileSchema, input);
    const buffer = await this.uploads.read(this.owner(user), meta.uploadId);
    if (buffer.length !== meta.sizeBytes || createHash('sha256').update(buffer).digest('hex') !== meta.sha256) {
      throw new Error('O arquivo não corresponde à proposta revisada.');
    }
    return { buffer, originalname: meta.fileName, mimetype: meta.mimeType, size: buffer.length };
  }

  async pushSnapshot(user: AuthenticatedUser, endpoint: string) {
    const request = mcpGraphqlRequest(this.config.resourceUrl, user);
    return userMcpReadExecution.run(
      { request, user, operation: 'registerCurrentUserPushSubscription', phase: 'read' },
      () => this.modules.get(NovuNotificationsController, { strict: false }).currentPushRegistration(request, endpoint),
    );
  }

  async execute(
    field: string,
    input: Record<string, unknown>,
    user: AuthenticatedUser,
    beforeExternalDispatch?: () => Promise<void>,
  ): Promise<unknown> {
    const definition = USER_MCP_REST_WRITES.find((item) => item.field === field);
    if (!definition) throw new Error('Operação indisponível.');
    const args = parseMcpOperationInput(input, definition.schema, 64000);
    const request = mcpGraphqlRequest(this.config.resourceUrl, user);
    // Only these explicitly inventoried personal handlers are callable. Their ownership,
    // eligibility and service validation run unchanged; schemas replace HTTP DTO coercion.
    switch (field) {
      case 'uploadCurrentUserMajorEventReceipt': {
        const value = args as { majorEventId: string; file: unknown };
        const result = await this.modules
          .get(MajorEventReceiptsController, { strict: false })
          .uploadReceipt(value.majorEventId, await this.file(user, value.file), request);
        return { id: result.id };
      }
      case 'uploadCurrentUserTicketPurchaseReceipt': {
        const value = args as { eventId: string; ticketConfigId: string; expectedAmountCents: number; file: unknown };
        await this.modules
          .get(TicketPurchasesController, { strict: false })
          .upload(
            value.eventId,
            await this.file(user, value.file),
            value.ticketConfigId,
            String(value.expectedAmountCents),
            request,
          );
        return { success: true };
      }
      case 'submitCurrentUserSportsTeamLogo': {
        const value = args as {
          teamId: string;
          expectedRevision: number;
          expectedRequestRevision?: number;
          file: unknown;
        };
        await this.modules
          .get(SportsTeamRepresentativeLogoController, { strict: false })
          .submitChange(
            value.teamId,
            value.expectedRevision,
            value.expectedRequestRevision,
            await this.file(user, value.file),
            request,
          );
        return { success: true };
      }
      case 'acceptCurrentUserCookieBanner':
        await beforeExternalDispatch?.();
        return this.modules.get(PrivacyController, { strict: false }).acceptCookieBanner(request);
      case 'registerCurrentUserPushSubscription':
        await beforeExternalDispatch?.();
        await this.modules
          .get(NovuNotificationsController, { strict: false })
          .registerPushSubscription(
            request,
            args as { subscriberId: string; endpoint: string; p256dh: string; auth: string },
          );
        return { success: true };
      default:
        throw new Error('Operação indisponível.');
    }
  }
}
