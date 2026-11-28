import { Injectable } from '@nestjs/common';

export const MCP_USER_PATH = '/api/mcp/user';
export const MCP_USER_METADATA_PATH = '/.well-known/oauth-protected-resource/api/mcp/user';
export const MCP_USER_READ_SCOPE = 'mcp:user:read';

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

  get allowedClients(): string[] {
    return (process.env.MCP_USER_ALLOWED_CLIENTS ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
  }

  get oauthClientId(): string | undefined {
    return this.allowedClients[0];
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
