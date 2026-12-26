import { jest } from '@jest/globals';
import type { Request, Response } from 'express';
import { handleMcpRequest } from './transport';

const loadError = new Error('MCP adapter could not load');
jest.unstable_mockModule('@modelcontextprotocol/node', () => {
  throw loadError;
});

test('records a failed tool operation when the transport cannot load', async () => {
  const createServer = jest.fn<Parameters<typeof handleMcpRequest>[3]>();
  const recordOutcome = jest.fn<Parameters<typeof handleMcpRequest>[4]>().mockResolvedValue(undefined);

  await expect(
    handleMcpRequest({} as Request, {} as Response, 'tool:example', createServer, recordOutcome),
  ).rejects.toBe(loadError);

  expect(createServer).not.toHaveBeenCalled();
  expect(recordOutcome).toHaveBeenCalledTimes(1);
  expect(recordOutcome).toHaveBeenCalledWith('FAILED');
});
