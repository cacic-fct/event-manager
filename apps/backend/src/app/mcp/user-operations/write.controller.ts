import type { Response } from 'express';
import {
  Body,
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  Injectable,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiBody, ApiCookieAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Public } from '../../auth/decorators/public.decorator';
import { KeycloakAuthService } from '../../auth/keycloak-auth.service';
import { PrismaService } from '../../prisma/prisma.service';
import { RateLimitService } from '../../rate-limit/rate-limit.service';
import { authenticateMcpReviewSession } from '../shared/review-session';
import { assertMcpAccountEligible, type McpAuthenticatedRequest } from '../shared/principal';
import { parseMcpInput, mcpIdSchema } from '../shared/schemas';
import { mcpOperationRatePolicy } from '../shared/operation-rate-policy';
import { McpUserConfig } from './config';
import { UserMcpWriteService } from './write-service';
import { userMcpDecisionSchema, userMcpReviewSchema, userMcpSettingsSchema } from './write-schemas';

@Injectable()
export class McpUserWriteSessionGuard implements CanActivate {
  constructor(
    private readonly config: McpUserConfig,
    private readonly auth: KeycloakAuthService,
    private readonly prisma: PrismaService,
    private readonly limits: RateLimitService,
  ) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.config.enabled) throw new NotFoundException();
    context
      .switchToHttp()
      .getResponse<{ setHeader: (name: string, value: string) => void }>()
      .setHeader('Cache-Control', 'no-store');
    const request = context.switchToHttp().getRequest<McpAuthenticatedRequest>();
    request.user = await authenticateMcpReviewSession(request, new Set([this.config.appOrigin]), this.auth);
    await assertMcpAccountEligible(request.user, this.prisma);
    await this.limits.assertAllowed({
      request,
      policy: mcpOperationRatePolicy('user', `browser-${context.getHandler().name}`, 30, 60),
    });
    return true;
  }
}

@ApiTags('Personal MCP writes')
@ApiCookieAuth()
@Public()
@UseGuards(McpUserWriteSessionGuard)
@Controller('mcp/user')
export class McpUserWriteController {
  constructor(private readonly writes: UserMcpWriteService) {}

  @Get('settings')
  @ApiOperation({ summary: 'Consultar consentimento de escrita da própria conta.' })
  @ApiResponse({
    status: 200,
    schema: { example: { mode: 'DISABLED', version: 0, operationModes: {}, responsibilityAcknowledgedAt: null } },
  })
  settings(@Req() req: McpAuthenticatedRequest) {
    return this.writes.settings(req.user);
  }

  @Patch('settings')
  @ApiOperation({ summary: 'Definir escrita bloqueada, revisada ou automática e exceções por operação.' })
  @ApiBody({
    schema: { example: { mode: 'REVIEW', operationModes: {}, responsibilityAcknowledged: false, expectedVersion: 0 } },
  })
  @ApiResponse({
    status: 200,
    description: 'Preferências atualizadas; pedidos anteriores são invalidados.',
    schema: { example: { mode: 'REVIEW', version: 1, operationModes: {}, responsibilityAcknowledgedAt: null } },
  })
  updateSettings(@Req() req: McpAuthenticatedRequest, @Body() body: unknown) {
    return this.writes.updateSettings(req.user, parseMcpInput(userMcpSettingsSchema, body));
  }

  @Get('operations')
  @ApiOperation({ summary: 'Listar todas as operações pessoais para configurar exceções.' })
  @ApiResponse({
    status: 200,
    schema: {
      example: {
        items: [
          {
            operation: 'setCurrentUserInterest',
            title: 'Atualizar interesse',
            description: 'Somente o interesse da própria pessoa.',
          },
        ],
      },
    },
  })
  operations() {
    return this.writes.operations();
  }

  @Get('proposals')
  @ApiOperation({ summary: 'Consultar pedidos e histórico da própria conta.' })
  @ApiResponse({ status: 200, schema: { example: { items: [], hasMore: false } } })
  list(@Req() req: McpAuthenticatedRequest, @Query('page') page = '0') {
    return this.writes.list(req.user, parseMcpInput(z.coerce.number().int().min(0).max(100), page));
  }

  @Get('proposals/:id/file')
  @ApiOperation({ summary: 'Conferir o arquivo imutável de um pedido da própria conta.' })
  @ApiResponse({ status: 200, description: 'Bytes verificados pelo SHA-256 original, sem endereço de armazenamento.' })
  async file(
    @Req() req: McpAuthenticatedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.writes.file(req.user, parseMcpInput(mcpIdSchema, id));
    response.setHeader('Content-Type', file.mimetype);
    response.setHeader('Content-Length', String(file.size));
    const encodedFileName = encodeURIComponent(file.originalname).replace(
      /['()*]/g,
      (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    response.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodedFileName}`);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    return new StreamableFile(file.buffer);
  }

  @Post('proposals/:id/review')
  @ApiOperation({ summary: 'Conferir a versão atual e assinar a prévia final do pedido.' })
  @ApiBody({ schema: { example: { expectedFingerprint: 'a'.repeat(64) } } })
  @ApiResponse({
    status: 201,
    description: 'Prévia final vinculada à conta, ao pedido e à autorização.',
    schema: {
      example: {
        proposalId: '01999999-1111-7000-8000-111111111111',
        operation: 'setCurrentUserInterest',
        expectedFingerprint: 'a'.repeat(64),
        token: 'previa-assinada',
      },
    },
  })
  review(@Req() req: McpAuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.writes.review(
      req.user,
      parseMcpInput(mcpIdSchema, id),
      parseMcpInput(userMcpReviewSchema, body).expectedFingerprint,
    );
  }

  @Post('proposals/:id/decision')
  @ApiOperation({ summary: 'Aprovar uma única tentativa revisada ou recusar o pedido.' })
  @ApiBody({ schema: { example: { decision: 'REJECT', expectedFingerprint: 'a'.repeat(64) } } })
  @ApiResponse({ status: 201, schema: { example: { success: true, state: 'REJECTED' } } })
  decide(@Req() req: McpAuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.writes.decide(req.user, parseMcpInput(mcpIdSchema, id), parseMcpInput(userMcpDecisionSchema, body));
  }
}
