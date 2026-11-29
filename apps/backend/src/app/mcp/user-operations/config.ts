import { Injectable } from '@nestjs/common';

export const MCP_USER_PATH = '/api/mcp/user';
export const MCP_USER_METADATA_PATH = '/.well-known/oauth-protected-resource/api/mcp/user';
export const MCP_USER_READ_SCOPE = 'mcp:user:read';
export const MCP_USER_WRITE_SCOPE = 'mcp:user:write';

@Injectable()
export class McpUserConfig {
  get enabled(): boolean {
    return process.env.MCP_USER_ENABLED === 'true';
  }

  get resourceUrl(): string {
    return process.env.MCP_USER_RESOURCE_URL?.trim() || 'http://localhost:3000/api/mcp/user';
  }

  get metadataUrl(): string {
    return new URL(MCP_USER_METADATA_PATH, this.resourceUrl).href;
  }

  get oauthClientId(): string | undefined {
    return process.env.MCP_USER_ALLOWED_CLIENTS?.trim() || undefined;
  }

  get cimdClientIds(): string[] {
    return (process.env.MCP_USER_CIMD_CLIENT_IDS ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
  }

  get allowedClients(): string[] {
    return this.oauthClientId ? [this.oauthClientId, ...this.cimdClientIds] : this.cimdClientIds;
  }

  get oauthEnabled(): boolean {
    return this.allowedClients.length > 0;
  }

  get appOrigin(): string {
    return new URL(process.env.PUBLIC_APP_ORIGIN?.trim() || this.resourceUrl).origin;
  }

  get allowedOrigins(): Set<string> {
    return new Set([
      new URL(this.resourceUrl).origin,
      ...(process.env.MCP_USER_ALLOWED_ORIGINS ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
    ]);
  }
}
