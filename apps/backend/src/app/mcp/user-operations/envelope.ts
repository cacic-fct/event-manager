import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { MCP_PROTOCOL_METHODS } from '../shared/transport';

const envelopeSchema = z.object({
  jsonrpc: z.literal('2.0'),
  method: z.string(),
  params: z
    .object({ name: z.string().max(100).optional() })
    .passthrough()
    .optional(),
});

export function parseUserMcpEnvelope(input: unknown): { method: string; tool?: string } {
  const parsed = envelopeSchema.safeParse(input);
  if (!parsed.success || !MCP_PROTOCOL_METHODS.has(parsed.data.method)) {
    throw new BadRequestException('Solicitação MCP inválida ou método indisponível.');
  }
  return {
    method: parsed.data.method,
    tool: parsed.data.method === 'tools/call' ? parsed.data.params?.name : undefined,
  };
}
