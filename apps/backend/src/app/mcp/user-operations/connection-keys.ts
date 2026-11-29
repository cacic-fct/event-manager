import { EventManagerKeycloakRole } from '@cacic-fct/shared-permissions';
import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import Redis from 'ioredis';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { KeycloakAuthService } from '../../auth/keycloak-auth.service';
import { assertUserOnboarded } from '../../auth/onboarding';
import { McpUserConfig, MCP_USER_READ_SCOPE, MCP_USER_WRITE_SCOPE } from './config';

export const MCP_CONNECTION_KEY_PREFIX = 'cacic_mcp_';
const KEY_TTL_SECONDS = 60 * 60;

interface ConnectionRecord {
  digest: string;
  sessionId: string;
  expiresAt: number;
}

@Injectable()
export class McpUserConnectionKeys {
  constructor(
    private readonly redis: Redis,
    private readonly config: McpUserConfig,
    private readonly auth: KeycloakAuthService,
  ) {}

  async status(sessionId: string): Promise<{ expiresAt: number | null }> {
    const record = await this.read(this.sessionKey(sessionId));
    return { expiresAt: record?.expiresAt ?? null };
  }

  async create(sessionId: string): Promise<{ key: string; expiresAt: number }> {
    const sessionExpiresAt = await this.auth.getSessionExpiration(sessionId);
    const now = Date.now();
    const ttl = Math.min(KEY_TTL_SECONDS, Math.floor(((sessionExpiresAt ?? 0) - now) / 1000));
    if (ttl < 1) throw new UnauthorizedException('Entre novamente para criar uma chave de acesso.');
    const selector = this.selector(sessionId);
    const key = `${MCP_CONNECTION_KEY_PREFIX}${selector}.${randomBytes(32).toString('base64url')}`;
    const record: ConnectionRecord = { digest: digest(key), sessionId, expiresAt: now + ttl * 1000 };
    const created = await this.redis.set(this.redisKey(selector), JSON.stringify(record), 'EX', ttl, 'NX');
    if (!created) throw new ConflictException('Desconecte a chave atual antes de gerar outra.');
    return { key, expiresAt: record.expiresAt };
  }

  async revoke(sessionId: string): Promise<void> {
    await this.redis.del(this.sessionKey(sessionId));
  }

  async authenticate(key: string): Promise<AuthenticatedUser> {
    const selector = /^cacic_mcp_([a-f0-9]{64})\.[A-Za-z0-9_-]{43}$/.exec(key)?.[1];
    const record = selector ? await this.read(this.redisKey(selector)) : null;
    if (!record || !timingSafeEqual(Buffer.from(digest(key), 'hex'), Buffer.from(record.digest, 'hex'))) {
      throw new UnauthorizedException('Chave de acesso inválida ou expirada.');
    }
    const user = await this.auth.authenticateSession(record.sessionId);
    assertUserOnboarded(user);
    const roles = user.roleSet.has(EventManagerKeycloakRole.Access) ? [EventManagerKeycloakRole.Access] : [];
    return {
      sub: user.sub,
      email: user.email,
      preferredUsername: user.preferredUsername,
      token: '',
      realm_access: { roles: [] },
      roles,
      roleSet: new Set(roles),
      permissions: [],
      permissionSet: new Set(),
      oidcScopes: [MCP_USER_READ_SCOPE, MCP_USER_WRITE_SCOPE],
      oidcScopeSet: new Set([MCP_USER_READ_SCOPE, MCP_USER_WRITE_SCOPE]),
      scopes: [],
      scopeSet: new Set(),
      claims: { azp: 'personal-connection-key', is_onboarded: user.claims['is_onboarded'] },
    };
  }

  private selector(sessionId: string): string {
    return digest(JSON.stringify([this.config.resourceUrl, sessionId]));
  }

  private sessionKey(sessionId: string): string {
    return this.redisKey(this.selector(sessionId));
  }

  private redisKey(selector: string): string {
    return `cacic:mcp:user-connection:${digest(this.config.resourceUrl)}:${selector}`;
  }

  private async read(redisKey: string): Promise<ConnectionRecord | null> {
    const raw = await this.redis.get(redisKey);
    if (!raw) return null;
    const record = JSON.parse(raw) as ConnectionRecord;
    return record.expiresAt > Date.now() ? record : null;
  }
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
