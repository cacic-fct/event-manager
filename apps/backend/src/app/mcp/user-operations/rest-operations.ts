import { BadRequestException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { readPermissionList } from '../../auth/auth-permission-input';
import { AuthorizationPolicyService } from '../../authorization/authorization-policy.service';
import { CalendarService } from '../../calendar/calendar.service';
import { ICalEventClass, ICalEventTransparency } from 'ical-generator';
import { buildCalendar, buildPublicEventUrl, mapEventToCalendarEntry } from '../../calendar/calendar-ical.builder';
import { getPrivateFeedEvents } from '../../calendar/calendar-private-feed.repository';
import { CertificatePdfVerificationService } from '../../certificate/certificate-pdf-verification.service';
import { CertificatePreviewService } from '../../certificate/certificate-preview.service';
import { CurrentUserContextService } from '../../current-user/context.service';
import { CurrentUserCertificateArchiveService } from '../../current-user/certificates/certificate-archive.service';
import { EventFormImagesService } from '../../event-forms/event-form-images.service';
import { MajorEventReceiptsService } from '../../major-event-receipts/major-event-receipts.service';
import { AccountManagerPrivacySyncService } from '../../privacy/account-manager-privacy-sync.service';
import { PrismaService } from '../../prisma/prisma.service';
import { SportsAccessService } from '../../sports/security/sports-access.service';
import { SportsTeamLogoService } from '../../sports/logos/sports-team-logo.service';
import { SportsMatchOverlayService } from '../../sports/overlays/sports-match-overlay.service';
import { TicketPurchasesService } from '../../ticket-purchases/ticket-purchases.service';
import { EventAudienceService } from '../../audiences/event-audience.service';
import { ANONYMOUS_AUDIENCE, audienceContext } from '../../audiences/audience-context';
import { RateLimitService } from '../../rate-limit/rate-limit.service';
import { RATE_LIMIT_POLICIES } from '../../rate-limit/rate-limit.policies';
import { mcpGraphqlRequest } from '../shared/graphql-request';
import { mcpReadFile } from '../shared/read-file';
import { McpReadUploads } from '../shared/read-uploads';
import { userMcpReadExecution } from '../shared/read-context';
import { parseMcpOperationInput } from '../shared/schemas';
import { McpUserConfig } from './config';
import { USER_MCP_REST_OPERATIONS } from './rest-catalog';

@Injectable()
export class UserMcpRestOperations {
  constructor(
    private readonly config: McpUserConfig,
    private readonly prisma: PrismaService,
    private readonly currentUser: CurrentUserContextService,
    private readonly audiences: EventAudienceService,
    private readonly calendars: CalendarService,
    private readonly privacy: AccountManagerPrivacySyncService,
    private readonly receipts: MajorEventReceiptsService,
    private readonly purchases: TicketPurchasesService,
    private readonly formImages: EventFormImagesService,
    private readonly logos: SportsTeamLogoService,
    private readonly sportsAccess: SportsAccessService,
    private readonly overlays: SportsMatchOverlayService,
    private readonly previews: CertificatePreviewService,
    private readonly archives: CurrentUserCertificateArchiveService,
    private readonly pdfs: CertificatePdfVerificationService,
    private readonly uploads: McpReadUploads,
    private readonly limits: RateLimitService,
    private readonly authorization: AuthorizationPolicyService,
  ) {}

  async execute(
    field: string,
    input: unknown,
    source: Request,
    owner: string,
    user?: AuthenticatedUser,
  ): Promise<unknown> {
    const operation = USER_MCP_REST_OPERATIONS.find((item) => item.field === field);
    if (!operation) throw new BadRequestException('Operação MCP indisponível.');
    if (operation.access === 'USER' && !user?.sub) throw new UnauthorizedException();
    const args = parseMcpOperationInput(input, operation.schema, field === 'append_user_pdf' ? 68000 : 64000);
    const request = mcpGraphqlRequest(this.config.resourceUrl, operation.access === 'USER' ? user : undefined, source);
    const safeUser = request.user;
    if (operation.access === 'USER' && !safeUser?.sub) throw new UnauthorizedException();
    const requireUser = () => {
      if (!safeUser?.sub) throw new UnauthorizedException();
      return safeUser;
    };
    const principal =
      operation.access === 'USER' ? await this.audiences.principalForMcpUser(requireUser()) : ANONYMOUS_AUDIENCE;
    const audience =
      field === 'downloadCurrentUserCertificateArchive'
        ? { ...principal, pastParticipationBefore: new Date() }
        : principal;
    return userMcpReadExecution.run({ request, user: request.user, operation: field, phase: 'read' }, () =>
      audienceContext.run(audience, async () => {
        const id = (name: string) => String(args[name]);
        const origin = process.env.PUBLIC_APP_ORIGIN?.trim() || new URL(this.config.resourceUrl).origin;
        switch (field) {
          case 'begin_user_pdf':
            return this.uploads.begin(owner, Number(args['sizeBytes']), id('sha256'));
          case 'append_user_pdf':
            return this.uploads.append(owner, id('uploadId'), Number(args['offset']), id('base64'));
          case 'validatePublicCertificatePdf':
            return this.pdfs.verifyPdf(
              source,
              (signal) => this.uploads.consume(owner, id('uploadId'), signal),
              id('turnstileToken'),
            );
          case 'downloadPublicEventCalendar':
            return this.calendars.buildPublicEventCalendar(id('eventId'), origin);
          case 'downloadCurrentUserCalendar': {
            const person = await this.currentUser.requireCurrentPerson({ req: request });
            const events = await getPrivateFeedEvents(this.prisma, [person.id]);
            return {
              fileName: 'calendario-cacic-eventos.ics',
              content: buildCalendar({
                name: 'CACiC Eventos',
                description: 'Eventos vinculados à sua conta.',
                entries: events.map((event) => mapEventToCalendarEntry(event, buildPublicEventUrl(origin, event.id))),
                eventClass: ICalEventClass.PRIVATE,
                transparency: ICalEventTransparency.OPAQUE,
                ttlSeconds: 3600,
              }),
            };
          }
          case 'evaluateCurrentUserPermissions': {
            const permissions = readPermissionList(args['permissions']);
            return { permissions: await this.authorization.evaluatePermissions(requireUser(), permissions) };
          }
          case 'currentUserPrivacySettings':
            return this.privacy.getUserPrivacySettings(requireUser().sub as string);
          case 'downloadCurrentUserReceipt': {
            const person = await this.currentUser.requireCurrentPerson({ req: request });
            const receipt = await this.prisma.majorEventReceipt.findFirst({
              where: { id: id('receiptId'), personId: person.id },
              select: { id: true },
            });
            if (!receipt) throw new NotFoundException();
            const file = await this.receipts.getReceiptImage(receipt.id, requireUser());
            return mcpReadFile(file.stream, file.contentType);
          }
          case 'downloadTicketPurchaseReceipt': {
            const person = await this.currentUser.requireCurrentPerson({ req: request });
            const purchase = await this.prisma.ticketPurchase.findFirst({
              where: { id: id('purchaseId'), personId: person.id },
              select: { id: true },
            });
            if (!purchase) throw new NotFoundException();
            const file = await this.purchases.image(purchase.id, requireUser());
            return mcpReadFile(file.stream, file.contentType ?? 'image/png');
          }
          case 'downloadUserEventFormImage': {
            const file = await this.formImages.download(id('formId'), id('imageId'), request.user);
            return mcpReadFile(file.stream, file.contentType);
          }
          case 'downloadUserEventFormImageById': {
            const file = await this.formImages.downloadById(id('imageId'), request.user);
            return mcpReadFile(file.stream, file.contentType);
          }
          case 'downloadPublicSportsTeamLogo': {
            const file = await this.logos.downloadPublic(id('sportsTeamId'), id('sha256'));
            return mcpReadFile(file.stream, file.mimeType);
          }
          case 'downloadCurrentUserSportsTeamLogo': {
            await this.sportsAccess.requireTeamRepresentativeReader({ req: request }, id('sportsTeamId'));
            const file = await this.logos.download(id('sportsTeamId'), id('sha256'));
            return mcpReadFile(file.stream, file.mimeType);
          }
          case 'publicSportsMatchOverlay':
            return {
              contentType: 'text/html',
              content: await this.overlays.render(id('matchId'), args['options'] as Record<string, unknown>),
            };
          case 'publicSportsMatchOverlayData':
            return this.overlays.data(id('matchId'));
          case 'downloadPublicCertificatePreview': {
            const image = await this.previews.read(id('certificateId'), id('previewToken'));
            if (!image) throw new NotFoundException();
            return { contentType: 'image/avif', sizeBytes: image.length, base64: image.toString('base64') };
          }
          case 'downloadCurrentUserCertificateArchive': {
            await this.limits.assertAllowed({
              policy: RATE_LIMIT_POLICIES.currentUserCertificateArchive,
              request: request,
            });
            const ids = args['certificateIds'] ? this.archives.readSelectedIds(args) : undefined;
            const file = await this.archives.streamArchive(request, ids, source.res);
            return mcpReadFile(file.getStream(), 'application/zip', 'certificados.zip');
          }
          default:
            throw new BadRequestException('Operação MCP indisponível.');
        }
      }),
    );
  }
}
