import {
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../../auth/authenticated-request';
import { AUTH_SESSION_COOKIE_NAME } from '../../auth/auth.constants';
import { readAuthCookie } from '../../auth/auth-cookie-utils';
import { Public } from '../../auth/decorators/public.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { RateLimitService } from '../../rate-limit/rate-limit.service';
import { mcpOperationRatePolicy } from '../shared/operation-rate-policy';
import { assertMcpAccountEligible } from '../shared/principal';
import { McpUserConfig, MCP_USER_READ_SCOPE, MCP_USER_WRITE_SCOPE } from './config';
import { McpUserConnectionKeys } from './connection-keys';

const CREATE_KEY_POLICY = mcpOperationRatePolicy('user', 'create-connection-key', 5, 300);

@ApiTags('User MCP')
@Controller('mcp/user')
export class McpUserConnectionController {
  constructor(
    private readonly config: McpUserConfig,
    private readonly keys: McpUserConnectionKeys,
    private readonly prisma: PrismaService,
    private readonly limits: RateLimitService,
  ) {}

  @Public()
  @Get('setup')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Consulta como conectar um assistente ao MCP pessoal.' })
  setup() {
    if (!this.config.enabled) throw new NotFoundException();
    return {
      url: this.config.resourceUrl,
      oauth: this.config.oauthEnabled
        ? {
            automatic: this.config.cimdClientIds.length > 0,
            clientId: this.config.oauthClientId ?? null,
            scope: `${MCP_USER_READ_SCOPE} ${MCP_USER_WRITE_SCOPE}`,
          }
        : null,
    };
  }

  @Get('connection')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Consulta a validade da chave vinculada à sessão atual.' })
  status(@Req() request: AuthenticatedRequest) {
    return this.keys.status(this.browserSession(request).sessionId);
  }

  @Post('connection')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Cria uma chave MCP para a sessão atual e a mostra uma única vez. Escritas exigem consentimento.',
  })
  async create(@Req() request: AuthenticatedRequest) {
    const { sessionId, user } = this.browserSession(request, true);
    await this.limits.assertAllowed({ policy: CREATE_KEY_POLICY, request });
    await assertMcpAccountEligible(user, this.prisma);
    return this.keys.create(sessionId);
  }

  @Delete('connection')
  @Header('Cache-Control', 'no-store')
  @HttpCode(204)
  @ApiOperation({ summary: 'Revoga a chave MCP vinculada à sessão atual.' })
  revoke(@Req() request: AuthenticatedRequest) {
    return this.keys.revoke(this.browserSession(request, true).sessionId);
  }

  private browserSession(request: AuthenticatedRequest, write = false) {
    if (!this.config.enabled) throw new NotFoundException();
    if (write && request.headers.origin !== this.config.appOrigin) throw new ForbiddenException();
    const sessionId = readAuthCookie(request, AUTH_SESSION_COOKIE_NAME);
    if (!sessionId || !request.user?.sub || request.headers.authorization !== undefined) {
      throw new UnauthorizedException('Entre na sua conta para gerenciar o acesso do assistente.');
    }
    return { sessionId, user: request.user };
  }
}
