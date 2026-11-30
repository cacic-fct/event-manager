import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import Redis from 'ioredis';
import { createHash, randomUUID } from 'node:crypto';
import { MCP_FILE_CHUNK_BYTES } from './file-limits';

const RESULT_TTL_SECONDS = 600;
const INLINE_RESULT_BYTES = 96 * 1024;
const MAX_RESULT_BYTES = 32 * 1024 * 1024;

const STORE_RESULT = `
local oldest = redis.call('LRANGE', KEYS[1], 1, -1)
for _, key in ipairs(oldest) do redis.call('DEL', key) end
redis.call('LTRIM', KEYS[1], 0, 0)
redis.call('SET', KEYS[2], ARGV[1], 'EX', ARGV[2])
redis.call('LPUSH', KEYS[1], KEYS[2])
redis.call('EXPIRE', KEYS[1], ARGV[2])
return 1
`;

/** Short-lived response delivery, never a credential or a reusable domain authorization. */
@Injectable()
export class McpReadResults {
  constructor(private readonly redis: Redis) {}

  private prefix(owner: string): string {
    return `cacic:mcp:read-result:${createHash('sha256').update(owner).digest('hex')}`;
  }

  async deliver(owner: string, value: unknown): Promise<unknown> {
    const json = JSON.stringify(value);
    const sizeBytes = Buffer.byteLength(json);
    if (sizeBytes <= INLINE_RESULT_BYTES) return value;
    if (sizeBytes > MAX_RESULT_BYTES) throw new BadRequestException('Resultado excessivo. Reduza a consulta.');
    const resultId = randomUUID();
    const prefix = this.prefix(owner);
    await this.redis.eval(
      STORE_RESULT,
      2,
      `${prefix}:recent`,
      `${prefix}:${resultId}`,
      json,
      String(RESULT_TTL_SECONDS),
    );
    return {
      resultId,
      encoding: 'base64',
      contentType: 'application/json',
      sizeBytes,
      sha256: createHash('sha256').update(json).digest('hex'),
      chunkBytes: MCP_FILE_CHUNK_BYTES,
      expiresInSeconds: RESULT_TTL_SECONDS,
      nextTool: 'read_user_result',
    };
  }

  async chunk(owner: string, resultId: string, offset: number) {
    const key = `${this.prefix(owner)}:${resultId}`;
    // A range read avoids fetching the complete response for every chunk. TTL is never extended.
    const [sizeBytes, bytes] = await Promise.all([
      this.redis.strlen(key),
      this.redis.getrangeBuffer(key, offset, offset + MCP_FILE_CHUNK_BYTES - 1),
    ]);
    if (!sizeBytes || !bytes.length) throw new NotFoundException('Resultado indisponível ou expirado.');
    return {
      resultId,
      offset,
      sizeBytes,
      base64: bytes.toString('base64'),
      nextOffset: offset + bytes.length < sizeBytes ? offset + bytes.length : null,
    };
  }
}
