import { USER_MCP_WRITE_OPERATIONS } from './write-catalog';
import { USER_MCP_REST_WRITES, USER_MCP_WRITE_FILE_POLICIES } from './write-rest-catalog';
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  MethodNotAllowedException,
} from '@nestjs/common';
import type { Response } from 'express';
import type { AuthenticatedRequest } from '../../auth/authenticated-request';
import { KeycloakAuthService } from '../../auth/keycloak-auth.service';
import { PrismaService } from '../../prisma/prisma.service';
import { RateLimitService } from '../../rate-limit/rate-limit.service';
import { authenticateMcpResource, readMcpBearer, setMcpOAuthChallenge } from '../shared/oauth-resource';
import { assertMcpAccountEligible, withoutMcpBearer } from '../shared/principal';
import { mcpOperationRatePolicy } from '../shared/operation-rate-policy';
import { McpUserConfig, MCP_USER_READ_SCOPE, MCP_USER_WRITE_SCOPE } from './config';
import { USER_MCP_OPERATIONS } from './catalog';
import { USER_MCP_REST_OPERATIONS } from './rest-catalog';
import { MCP_CONNECTION_KEY_PREFIX, McpUserConnectionKeys } from './connection-keys';
import { parseUserMcpEnvelope } from './envelope';

export const MCP_USER_AUTH_POLICY = mcpOperationRatePolicy('user', 'authenticate', 120, 60);
export const MCP_USER_PROTOCOL_POLICY = mcpOperationRatePolicy('user', 'protocol', 120, 60);
export const MCP_USER_RESULT_POLICY = mcpOperationRatePolicy('user', 'read-result', 120, 60);

@Injectable()
export class McpUserAuthGuard implements CanActivate {
  constructor(
    private readonly config: McpUserConfig,
    private readonly auth: KeycloakAuthService,
    private readonly prisma: PrismaService,
    private readonly limits: RateLimitService,
    private readonly connections: McpUserConnectionKeys,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const response = context.switchToHttp().getResponse<Response>();
    response.setHeader('Cache-Control', 'no-store');
    if (!this.config.enabled) throw new NotFoundException();
    if (request.method !== 'POST') throw new MethodNotAllowedException();
    // Authenticate attempts are keyed by trusted Express IP before JWT validation.
    await this.limits.assertAllowed({
      policy: MCP_USER_AUTH_POLICY,
      request: { ip: request.ip, socket: request.socket } as AuthenticatedRequest,
      response,
    });
    const envelope = parseUserMcpEnvelope(request.body);
    // Cookies and request.user from other surfaces never authenticate this MCP resource.
    request.user = undefined;
    if (request.headers.authorization !== undefined) {
      this.setChallenge(response);
      const token = readMcpBearer(request, this.config);
      const user = token.startsWith(MCP_CONNECTION_KEY_PREFIX)
        ? await this.connections.authenticate(token)
        : await this.authenticateOAuth(request);
      if (!user.oidcScopeSet.has(MCP_USER_READ_SCOPE)) {
        setMcpOAuthChallenge(response, this.config.metadataUrl, MCP_USER_READ_SCOPE, 'insufficient_scope');
        throw new ForbiddenException('Escopo OAuth insuficiente para consultas pessoais.');
      }
      await assertMcpAccountEligible(user, this.prisma);
      request.user = withoutMcpBearer(user);
      response.removeHeader('WWW-Authenticate');
    }
    const operation = [...USER_MCP_OPERATIONS, ...USER_MCP_REST_OPERATIONS].find(
      (item) => item.field === envelope.tool,
    );
    const write = [...USER_MCP_WRITE_OPERATIONS, ...USER_MCP_REST_WRITES].find((item) => item.field === envelope.tool);
    const filePolicy =
      envelope.tool && Object.hasOwn(USER_MCP_WRITE_FILE_POLICIES, envelope.tool)
        ? USER_MCP_WRITE_FILE_POLICIES[envelope.tool as keyof typeof USER_MCP_WRITE_FILE_POLICIES]
        : undefined;
    if ((write || filePolicy) && !request.user) {
      this.setChallenge(response);
      throw new UnauthorizedException('Conecte sua conta para operações pessoais.');
    }
    if (
      (write || (filePolicy && envelope.tool !== 'user_write_status')) &&
      !request.user?.oidcScopeSet.has(MCP_USER_WRITE_SCOPE)
    ) {
      setMcpOAuthChallenge(
        response,
        this.config.metadataUrl,
        `${MCP_USER_READ_SCOPE} ${MCP_USER_WRITE_SCOPE}`,
        'insufficient_scope',
      );
      throw new ForbiddenException('Reconecte o assistente com acesso pessoal de escrita.');
    }
    if (operation?.access === 'USER' && !request.user) {
      this.setChallenge(response);
      throw new UnauthorizedException('Conecte sua conta para fazer consultas pessoais.');
    }
    await this.limits.assertAllowed({ policy: MCP_USER_PROTOCOL_POLICY, request, response });
    if (operation || write || filePolicy || envelope.tool === 'read_user_result') {
      await this.limits.assertAllowed({
        policy: operation?.policy ?? write?.policy ?? filePolicy ?? MCP_USER_RESULT_POLICY,
        request,
        response,
        // The service also consumes an account-wide bucket, preventing client rotation bypass.
        resourceParts: request.user ? [String(request.user.claims['azp'])] : [],
      });
    }
    return true;
  }

  private authenticateOAuth(request: AuthenticatedRequest) {
    if (!this.config.oauthEnabled) throw new UnauthorizedException('Use uma chave de acesso criada no aplicativo.');
    return authenticateMcpResource(request, this.config, this.auth);
  }

  private setChallenge(response: Response): void {
    if (this.config.oauthEnabled) {
      setMcpOAuthChallenge(response, this.config.metadataUrl, MCP_USER_READ_SCOPE);
    } else {
      response.setHeader('WWW-Authenticate', 'Bearer');
    }
  }
}
