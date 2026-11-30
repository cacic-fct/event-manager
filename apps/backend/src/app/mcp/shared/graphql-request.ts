import type { Request } from 'express';
import type { AuthenticatedRequest } from '../../auth/authenticated-request';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { withoutMcpBearer } from './principal';

export function mcpGraphqlRequest(
  resourceUrl: string,
  user: AuthenticatedUser,
  source?: Pick<Request, 'ip'>,
): AuthenticatedRequest & { user: AuthenticatedUser };
export function mcpGraphqlRequest(
  resourceUrl: string,
  user?: AuthenticatedUser,
  source?: Pick<Request, 'ip'>,
): AuthenticatedRequest;
export function mcpGraphqlRequest(resourceUrl: string, user?: AuthenticatedUser, source?: Pick<Request, 'ip'>) {
  const safeUser = user ? withoutMcpBearer(user) : undefined;
  const headers: Record<string, string> = { host: new URL(resourceUrl).host };
  return {
    user: safeUser,
    headers,
    cookies: {},
    method: 'POST',
    ip: source?.ip ?? `mcp:${user?.sub ?? 'anonymous'}`,
    socket: { remoteAddress: '127.0.0.1' },
    body: {},
    get: (name: string) => headers[name.toLowerCase()],
  } as unknown as AuthenticatedRequest;
}
