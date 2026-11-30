import { CurrentUserCertificateArchiveService } from './certificate-archive.service';
import { IncludePastParticipation } from '../../audiences/past-participation.decorator';
import { Body, Controller, Get, Header, Post, Req, StreamableFile, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { type Request } from 'express';
import { type AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { RateLimit } from '../../rate-limit/rate-limit.decorator';
import { RateLimitGuard } from '../../rate-limit/rate-limit.guard';
import { RATE_LIMIT_POLICIES } from '../../rate-limit/rate-limit.policies';

type RequestWithUser = Request & { user?: AuthenticatedUser };

@ApiTags('Current user certificates')
@ApiBearerAuth()
@Controller('current-user/certificates')
export class CurrentUserCertificatesDownloadController {
  constructor(private readonly archives: CurrentUserCertificateArchiveService) {}

  @Post('archive.zip')
  @UseGuards(RateLimitGuard)
  @RateLimit(RATE_LIMIT_POLICIES.currentUserCertificateArchive)
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary: 'Download selected certificates owned by the current user',
    description:
      'Checks ownership of the entire selection before streaming PDFs and a versioned validation manifest. ' +
      'Reuses a rendering browser and propagates download backpressure.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['certificateIds'],
      properties: {
        certificateIds: {
          type: 'array',
          minItems: 1,
          maxItems: 10000,
          items: { type: 'string', maxLength: 128 },
          example: ['certificate-1'],
        },
      },
    },
  })
  @ApiProduces('application/zip')
  @ApiOkResponse({ description: 'A streamed ZIP with selected PDFs and certificates.json (schema version 2).' })
  @ApiBadRequestResponse({ description: 'The certificate selection is empty, malformed, or too large.' })
  @ApiNotFoundResponse({ description: 'At least one selected certificate is unavailable to the current user.' })
  @IncludePastParticipation()
  async downloadSelectedArchive(@Req() request: RequestWithUser, @Body() input: unknown): Promise<StreamableFile> {
    return this.archives.streamArchive(request, this.archives.readSelectedIds(input));
  }

  // Preserve existing direct download links; the attendance UI always sends an explicit selection.
  @Get('archive.zip')
  @UseGuards(RateLimitGuard)
  @RateLimit(RATE_LIMIT_POLICIES.currentUserCertificateArchive)
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({ summary: 'Download all owned certificates', deprecated: true })
  @ApiProduces('application/zip')
  @ApiOkResponse({ description: 'A streamed ZIP containing owned certificates and the validation manifest.' })
  @ApiNotFoundResponse({ description: 'The current user has no certificates.' })
  @IncludePastParticipation()
  async downloadArchive(@Req() request: RequestWithUser): Promise<StreamableFile> {
    return this.archives.streamArchive(request);
  }
}
