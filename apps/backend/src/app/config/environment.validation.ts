import { validateMcpResourceEnvironment } from '../mcp/shared/environment';
import { isIP } from 'node:net';
import { validateMcpAdminEnvironment } from '../mcp/mcp-admin-environment';

type Environment = Record<string, unknown>;

const REQUIRED_ALWAYS = ['DATABASE_URL'] as const;

const REQUIRED_OUTSIDE_LOCAL_DEVELOPMENT = [
  'PUBLIC_APP_ORIGIN',
  'PUBLIC_CONTENT_PREVIEW_TOKEN_SECRET',
  'OFFLINE_ATTENDANCE_COLLECTOR_SECRET',
] as const;

const REQUIRED_IN_PRODUCTION = [
  'KEYCLOAK_REALM_URL',
  'KEYCLOAK_CLIENT_ID',
  'KEYCLOAK_CLIENT_SECRET',
  'KEYCLOAK_REDIRECT_URI',
  'KEYCLOAK_POST_LOGIN_REDIRECT_URI',
  'KEYCLOAK_POST_LOGOUT_REDIRECT_URI',
  'KEYCLOAK_M2M_CLIENT_ID',
  'KEYCLOAK_M2M_CLIENT_SECRET',
  'KEYCLOAK_M2M_AUDIENCE',
  'KEYCLOAK_M2M_ALLOWED_CLIENTS',
  'ACCOUNT_MANAGER_GRPC_URL',
  'ACCOUNT_MANAGER_M2M_AUDIENCE',
  'CALENDAR_FEED_KEY_PEPPER',
  'TURNSTILE_SECRET_KEY',
  'SSE_REPLAY_CURSOR_SECRET',
  'SPORTS_IDENTITY_SECRET',
] as const;
const NODE_ENV_VALUES = ['development', 'test', 'staging', 'production'] as const;

const S3_STORAGE_KEYS = ['S3_ENDPOINT', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'S3_BUCKET_NAME'] as const;
const KEYCLOAK_TOKEN_ENDPOINT_AUTH_METHODS = ['client_secret_basic', 'client_secret_post'] as const;

export function validateBackendEnvironment(config: Environment): Environment {
  const errors: string[] = [];
  const nodeEnv = readString(config, 'NODE_ENV');
  const localDevelopmentEnabled = isEnabled(config, 'ALLOW_LOCAL_DEVELOPMENT');
  const effectiveNodeEnv = nodeEnv ?? (localDevelopmentEnabled ? 'development' : undefined);

  if (!effectiveNodeEnv) {
    errors.push('NODE_ENV is required unless ALLOW_LOCAL_DEVELOPMENT=true.');
  } else if (!(NODE_ENV_VALUES as readonly string[]).includes(effectiveNodeEnv)) {
    errors.push(`NODE_ENV must be one of: ${NODE_ENV_VALUES.join(', ')}.`);
  } else if (effectiveNodeEnv === 'development' && !localDevelopmentEnabled) {
    errors.push('ALLOW_LOCAL_DEVELOPMENT must be true for development mode.');
  }

  const production = effectiveNodeEnv === 'production';

  requireKeys(config, REQUIRED_ALWAYS, errors);

  if (!isLocalDevelopment(effectiveNodeEnv)) {
    requireKeys(config, REQUIRED_OUTSIDE_LOCAL_DEVELOPMENT, errors);
    if (!production) {
      requireKeys(config, ['SPORTS_IDENTITY_SECRET'], errors);
    }
  }

  if (production) {
    requireKeys(config, REQUIRED_IN_PRODUCTION, errors);
  }

  if (isEnabled(config, 'TYPESENSE_ENABLED')) {
    requireKeys(config, ['TYPESENSE_URL', 'TYPESENSE_API_KEY'], errors);
    requireHttpUrl(config, 'TYPESENSE_URL', errors);
  }

  if (isEnabled(config, 'TURNSTILE_ENABLED')) {
    requireKeys(config, ['TURNSTILE_SECRET_KEY'], errors);
  }

  validateNovuConfiguration(config, errors);
  validateMcpAdminEnvironment(config, errors);
  validateMcpResourceEnvironment(config, errors, 'user');

  validateCompleteGroup(config, S3_STORAGE_KEYS, errors);
  if (
    ['NOVU_VAPID_PRIVATE_KEY', 'NOVU_VAPID_SUBJECT', 'NOVU_PUSH_WEBHOOK_SECRET'].some((key) => readString(config, key))
  ) {
    requireKeys(
      config,
      [
        'NOVU_PUSH_INTEGRATION_IDENTIFIER',
        'NOVU_VAPID_PUBLIC_KEY',
        'NOVU_VAPID_PRIVATE_KEY',
        'NOVU_VAPID_SUBJECT',
        'NOVU_PUSH_WEBHOOK_SECRET',
      ],
      errors,
    );
  }

  requireHttpUrl(config, 'PUBLIC_APP_ORIGIN', errors);
  requireHttpUrl(config, 'BACKEND_URL', errors);
  requireHttpUrl(config, 'KEYCLOAK_REALM_URL', errors);
  requireHttpUrl(config, 'KEYCLOAK_REDIRECT_URI', errors);
  requireHttpUrl(config, 'KEYCLOAK_POST_LOGIN_REDIRECT_URI', errors);
  requireHttpUrl(config, 'KEYCLOAK_POST_LOGOUT_REDIRECT_URI', errors);
  requireUrlPath(config, 'KEYCLOAK_REDIRECT_URI', '/api/auth/callback', errors);
  requireOneOf(config, 'KEYCLOAK_TOKEN_ENDPOINT_AUTH_METHOD', KEYCLOAK_TOKEN_ENDPOINT_AUTH_METHODS, errors);
  requireGrpcTarget(config, 'ACCOUNT_MANAGER_GRPC_URL', errors);
  requireGrpcTarget(config, 'EVENT_MANAGER_GRPC_BIND_URL', errors);
  requireHttpUrl(config, 'NOVU_API_URL', errors);
  requireHttpUrl(config, 'NOVU_CLIENT_API_URL', errors);
  requireHttpUrl(config, 'NOVU_CLIENT_SOCKET_URL', errors);
  requireHttpUrl(config, 'TURNSTILE_SITEVERIFY_URL', errors);
  requireHttpUrl(config, 'S3_ENDPOINT', errors);

  if (errors.length > 0) {
    throw new Error(`Invalid backend environment configuration:\n- ${errors.join('\n- ')}`);
  }

  return config;
}

function requireUrlPath(config: Environment, key: string, expectedPathname: string, errors: string[]): void {
  const value = readString(config, key);
  if (!value) {
    return;
  }

  try {
    const url = new URL(value);
    if (url.pathname !== expectedPathname || url.search || url.hash) {
      errors.push(`${key} must be exactly ${url.origin}${expectedPathname}.`);
    }
  } catch {
    return;
  }
}

function requireKeys(config: Environment, keys: readonly string[], errors: string[]): void {
  for (const key of keys) {
    if (!readString(config, key)) {
      errors.push(`${key} is required.`);
    }
  }
}

function validateNovuConfiguration(config: Environment, errors: string[]): void {
  const configuredKeys = ['NOVU_SECRET_KEY', 'NOVU_APPLICATION_IDENTIFIER'].filter((key) => readString(config, key));
  const secureModeEnabled = isEnabled(config, 'NOVU_SECURE_MODE_ENABLED');

  if (secureModeEnabled) {
    requireKeys(config, ['NOVU_SECRET_KEY', 'NOVU_APPLICATION_IDENTIFIER'], errors);
    return;
  }

  if (configuredKeys.length > 0) {
    errors.push('NOVU_SECURE_MODE_ENABLED must be true when NOVU_SECRET_KEY or NOVU_APPLICATION_IDENTIFIER is set.');
  }
}

function validateCompleteGroup(config: Environment, keys: readonly string[], errors: string[]): void {
  const configuredKeys = keys.filter((key) => readString(config, key));
  if (configuredKeys.length === 0 || configuredKeys.length === keys.length) {
    return;
  }

  const missingKeys = keys.filter((key) => !readString(config, key));
  errors.push(`${missingKeys.join(', ')} must be set when any S3 storage variable is set.`);
}

function requireHttpUrl(config: Environment, key: string, errors: string[]): void {
  const value = readString(config, key);
  if (!value) {
    return;
  }

  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      errors.push(`${key} must use http or https.`);
    }
  } catch {
    errors.push(`${key} must be a valid URL.`);
  }
}

function requireGrpcTarget(config: Environment, key: string, errors: string[]): void {
  const value = readString(config, key);
  if (!value) {
    return;
  }

  const match = /^(?:\[([0-9a-fA-F:.]+)\]|([a-zA-Z0-9._-]+)):(\d{1,5})$/.exec(value);
  if (!match || Number(match[3]) > 65_535 || (match[1] !== undefined && isIP(match[1]) !== 6)) {
    errors.push(`${key} must use the host:port format without a URL scheme or path.`);
  }
}

function requireOneOf(config: Environment, key: string, allowedValues: readonly string[], errors: string[]): void {
  const value = readString(config, key);
  if (!value || allowedValues.includes(value)) {
    return;
  }

  errors.push(`${key} must be one of: ${allowedValues.join(', ')}.`);
}

function isEnabled(config: Environment, key: string): boolean {
  return readString(config, key)?.toLowerCase() === 'true';
}

function isLocalDevelopment(nodeEnv: string | undefined): boolean {
  return nodeEnv === 'development' || nodeEnv === 'test';
}

function readString(config: Environment, key: string): string | undefined {
  const value = config[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
