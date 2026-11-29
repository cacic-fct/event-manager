import type { Prisma } from '@prisma/client';
import { AsyncLocalStorage } from 'node:async_hooks';
import { adminMcpExecution, type AdminMcpExecution } from '../admin-operations/execution-context';

// A separate capability: personal tools never enter administrative execution.
export const userMcpWriteExecution = new AsyncLocalStorage<AdminMcpExecution>();

export function mcpApplyExecution(): AdminMcpExecution | undefined {
  return adminMcpExecution.getStore() ?? userMcpWriteExecution.getStore();
}

export function runMcpApplyContext<T>(updates: Partial<AdminMcpExecution>, work: () => T): T {
  const admin = adminMcpExecution.getStore();
  if (admin) return adminMcpExecution.run({ ...admin, ...updates }, work);
  const user = userMcpWriteExecution.getStore();
  if (!user) throw new Error('Missing MCP write context.');
  return userMcpWriteExecution.run({ ...user, ...updates }, work);
}

export const userMcpSnapshotTransaction = new AsyncLocalStorage<Prisma.TransactionClient>();

export const userMcpDomainTransaction = new AsyncLocalStorage<Prisma.TransactionClient>();
