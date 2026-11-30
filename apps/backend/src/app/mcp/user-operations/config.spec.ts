import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateMcpResourceEnvironment } from '../shared/environment';
import { McpUserConfig } from './config';

const valid = {
  NODE_ENV: 'production',
  KEYCLOAK_REALM_URL: 'https://identity.example.test/realms/cacic',
  MCP_USER_ENABLED: 'true',
  MCP_USER_RESOURCE_URL: 'https://events.example.test/api/mcp/user',
  MCP_USER_ALLOWED_CLIENTS: 'dedicated-user-reader',
};

describe('user MCP environment and local OAuth setup', () => {
  it('does not inherit the admin enabled flag or weaken resource admission', () => {
    const errors: string[] = [];
    validateMcpResourceEnvironment({ MCP_ADMIN_ENABLED: 'true' }, errors, 'user');
    expect(errors).toEqual([]);
    validateMcpResourceEnvironment(valid, errors, 'user');
    expect(errors).toEqual([]);
  });

  it('enables self-service keys without a dedicated Keycloak client', () => {
    const errors: string[] = [];
    validateMcpResourceEnvironment({ ...valid, MCP_USER_ALLOWED_CLIENTS: '' }, errors, 'user');
    expect(errors).toEqual([]);
  });

  it.each([
    { MCP_USER_RESOURCE_URL: 'https://events.example.test/api/mcp/admin' },
    { MCP_USER_RESOURCE_URL: 'https://user:password@events.example.test/api/mcp/user' },
    { MCP_USER_RESOURCE_URL: 'http://events.example.test/api/mcp/user' },
    { MCP_USER_ALLOWED_ORIGINS: 'https://*.example.test' },
    { MCP_USER_ALLOWED_CLIENTS: 'cacic-event-manager' },
    { MCP_USER_ALLOWED_CLIENTS: 'first,second' },
    { MCP_USER_CIMD_CLIENT_IDS: 'http://assistant.example/client.json' },
    { MCP_USER_CIMD_CLIENT_IDS: 'https://*.assistant.example/client.json' },
    { MCP_USER_CIMD_CLIENT_IDS: 'https://assistant.example/client.json?discovery=1' },
    { MCP_USER_ENABLED: 'yes' },
  ])('rejects insecure or incompatible user configuration: %j', (change) => {
    const errors: string[] = [];
    validateMcpResourceEnvironment({ ...valid, ...change }, errors, 'user');
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join('\n')).not.toContain('MCP_ADMIN');
  });

  it('defaults to disabled and advertises its own protected-resource metadata path', () => {
    const previous = process.env.MCP_USER_ENABLED;
    delete process.env.MCP_USER_ENABLED;
    try {
      const config = new McpUserConfig();
      expect(config.enabled).toBe(false);
      expect(new URL(config.metadataUrl).pathname).toBe('/.well-known/oauth-protected-resource/api/mcp/user');
    } finally {
      if (previous === undefined) delete process.env.MCP_USER_ENABLED;
      else process.env.MCP_USER_ENABLED = previous;
    }
  });

  it('ships a dedicated local PKCE client with consent and the exact personal audience', () => {
    type Scope = { name: string; protocolMappers: { protocolMapper: string; config: Record<string, string> }[] };
    const realm = JSON.parse(
      readFileSync(resolve(process.cwd(), '../../docker/keycloak/cacic-sso-realm.json'), 'utf8'),
    ) as {
      clients: {
        clientId: string;
        publicClient: boolean;
        consentRequired: boolean;
        attributes: Record<string, string>;
        defaultClientScopes: string[];
        optionalClientScopes: string[];
      }[];
      clientScopes: Scope[];
      clientScopeMappings: Record<string, { client: string; roles: string[] }[]>;
    };
    const client = realm.clients.find((entry) => entry.clientId === 'cacic-event-manager-user-mcp-dev');
    expect(client?.publicClient).toBe(true);
    expect(client?.consentRequired).toBe(true);
    expect(client?.attributes['pkce.code.challenge.method']).toBe('S256');
    expect(client?.optionalClientScopes).toEqual(['mcp:user:read', 'mcp:user:write']);
    expect(client?.defaultClientScopes).toEqual(['mcp-user-identity']);
    expect(realm.clientScopeMappings['cacic-event-manager'].find((entry) => entry.client === client?.clientId)).toEqual(
      {
        client: client?.clientId,
        roles: ['access'],
      },
    );
    const scope = realm.clientScopes.find((entry) => entry.name === 'mcp:user:read');
    expect(scope?.protocolMappers.map((entry) => entry.config['included.custom.audience'])).toEqual([
      'http://localhost:3000/api/mcp/user',
    ]);
  });
});
