import type { Job } from 'bullmq';
import { McpAdminMaintenanceProcessor } from './mcp-admin-maintenance.jobs';
const { jest } = import.meta;

it('flushes and prunes administrative records before reporting a personal maintenance failure', async () => {
  const failure = new Error('personal lock connection failed');
  const maintenance = { flush: jest.fn(async () => undefined), prune: jest.fn(async () => undefined) };
  const commands = { recoverInterrupted: jest.fn(async () => undefined) };
  const userCommands = {
    maintain: jest.fn(async () => {
      throw failure;
    }),
  };
  const processor = new McpAdminMaintenanceProcessor(maintenance as never, commands as never, userCommands as never);
  await expect(processor.process({ name: 'recover-and-prune' } as Job)).rejects.toBe(failure);
  expect(maintenance.flush).toHaveBeenCalledTimes(1);
  expect(maintenance.prune).toHaveBeenCalledTimes(1);
});
