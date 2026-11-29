export function validateMcpResourceEnvironment(
  input: Record<string, unknown>,
  outputErrors: string[],
  surface: 'admin' | 'user',
): void {
  const prefix = `MCP_${surface.toUpperCase()}`;
  const config = { ...input };
  if (surface === 'user') {
    for (const suffix of [
      'ENABLED',
      'RESOURCE_URL',
      'ALLOWED_CLIENTS',
      'ALLOWED_ORIGINS',
      'WEB_ORIGINS',
      'APP_ORIGIN',
    ]) {
      config[`MCP_ADMIN_${suffix}`] = input[`MCP_USER_${suffix}`];
    }
    config['MCP_ADMIN_PROPOSALS_ENABLED'] = undefined;
  }
  const errors: string[] = [];
  validate(config, errors, surface);
  outputErrors.push(
    ...errors.map((error) => error.replaceAll('MCP_ADMIN', prefix).replaceAll('/api/mcp/admin', `/api/mcp/${surface}`)),
  );
}

function validate(config: Record<string, unknown>, errors: string[], surface: string): void {
  for (const key of ['MCP_ADMIN_ENABLED', 'MCP_ADMIN_PROPOSALS_ENABLED']) {
    if (config[key] !== undefined && !['true', 'false'].includes(String(config[key])))
      errors.push(`${key} must be true or false.`);
  }
  if (config['MCP_ADMIN_ENABLED'] !== 'true') return;
  const resource = String(config['MCP_ADMIN_RESOURCE_URL'] ?? '').trim();
  try {
    const url = new URL(resource);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (
      url.pathname !== `/api/mcp/${surface}` ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      url.hostname.includes('*') ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback && config['NODE_ENV'] !== 'production'))
    ) {
      throw new Error();
    }
  } catch {
    errors.push(
      'MCP_ADMIN_RESOURCE_URL must be the exact HTTPS /api/mcp/admin URL (HTTP loopback is allowed only outside production).',
    );
  }
  const clients = String(config['MCP_ADMIN_ALLOWED_CLIENTS'] ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const reserved = new Set([
    'cacic-event-manager',
    'cacic-event-manager-m2m',
    String(config['KEYCLOAK_CLIENT_ID'] ?? ''),
    String(config['KEYCLOAK_M2M_CLIENT_ID'] ?? ''),
  ]);
  if (
    (surface === 'admin' && clients.length === 0) ||
    clients.length > (surface === 'user' ? 1 : 20) ||
    clients.some((client) => reserved.has(client) || !/^[a-zA-Z0-9._:-]{1,200}$/.test(client))
  ) {
    errors.push(
      surface === 'user'
        ? 'MCP_ADMIN_ALLOWED_CLIENTS must be empty or contain one dedicated OAuth client ID.'
        : 'MCP_ADMIN_ALLOWED_CLIENTS must list 1 to 20 dedicated, manually registered OAuth client IDs.',
    );
  }
  for (const key of ['MCP_ADMIN_ALLOWED_ORIGINS', 'MCP_ADMIN_WEB_ORIGINS', 'MCP_ADMIN_APP_ORIGIN']) {
    const origins = key === 'MCP_ADMIN_APP_ORIGIN' ? [String(config[key] ?? '')] : String(config[key] ?? '').split(',');
    for (const value of origins.map((value) => value.trim()).filter(Boolean)) {
      try {
        const url = new URL(value);
        const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
        if (
          value !== url.origin ||
          url.hostname.includes('*') ||
          (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback && config['NODE_ENV'] !== 'production'))
        )
          throw new Error();
      } catch {
        errors.push(
          `${key} must contain exact trusted HTTPS origins, without wildcards or paths (HTTP loopback only outside production).`,
        );
      }
    }
  }
  const cimdClients =
    surface === 'user'
      ? String(config['MCP_USER_CIMD_CLIENT_IDS'] ?? '')
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean)
      : [];
  if (cimdClients.length > 20 || cimdClients.some((client) => !isCimdClientId(client))) {
    errors.push('MCP_USER_CIMD_CLIENT_IDS must list up to 20 exact HTTPS client metadata document URLs.');
  }
  if (
    (surface === 'admin' || clients.length || cimdClients.length) &&
    config['NODE_ENV'] === 'production' &&
    !String(config['KEYCLOAK_REALM_URL'] ?? '').startsWith('https://')
  ) {
    errors.push('MCP requires an HTTPS Keycloak issuer in production.');
  }
}

function isCimdClientId(client: string): boolean {
  try {
    const url = new URL(client);
    return (
      url.href === client &&
      url.protocol === 'https:' &&
      url.pathname !== '/' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !url.hostname.includes('*')
    );
  } catch {
    return false;
  }
}
