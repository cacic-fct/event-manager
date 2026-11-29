import { userMcpWriteExecution } from './write-context';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { adminMcpExecution, trustedAdminMcpPrincipal } from '../admin-operations/execution-context';

export interface McpReadExecution {
  request: object;
  user?: AuthenticatedUser;
  operation: string;
  inTransaction?: boolean;
  readOnlyDatabase?: boolean;
  trustedRawRead?: boolean;
  phase: 'read';
}

// User MCP never enters the administrative approval or delegation context.
export const userMcpReadExecution = new AsyncLocalStorage<McpReadExecution>();

export function mcpReadExecution(): McpReadExecution | undefined {
  const admin = adminMcpExecution.getStore();
  return admin?.phase === 'read' ? { ...admin, phase: 'read' } : userMcpReadExecution.getStore();
}

export function isMcpExecution(): boolean {
  return !!adminMcpExecution.getStore() || !!userMcpReadExecution.getStore() || !!userMcpWriteExecution.getStore();
}

export function trustedMcpPrincipal(request: object): AuthenticatedUser | undefined {
  const read = userMcpReadExecution.getStore() ?? userMcpWriteExecution.getStore();
  return trustedAdminMcpPrincipal(request) ?? (read?.request === request ? read.user : undefined);
}

export function runMcpReadContext<T>(
  updates: Pick<McpReadExecution, 'inTransaction' | 'readOnlyDatabase' | 'trustedRawRead'>,
  work: () => T,
): T {
  const admin = adminMcpExecution.getStore();
  if (admin?.phase === 'read') return adminMcpExecution.run({ ...admin, ...updates }, work);
  const user = userMcpReadExecution.getStore();
  if (!user) throw new Error('Missing MCP read context.');
  return userMcpReadExecution.run({ ...user, ...updates }, work);
}
