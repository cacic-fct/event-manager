import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import Redis from 'ioredis';
import { createHash, randomUUID } from 'node:crypto';
import { MCP_FILE_CHUNK_BYTES } from './file-limits';

const TTL = 600;
const APPEND = `
local meta = redis.call('GET', KEYS[1])
if not meta then return -1 end
local value = cjson.decode(meta)
local length = redis.call('STRLEN', KEYS[2])
if length ~= tonumber(ARGV[1]) or length + string.len(ARGV[2]) > value.sizeBytes then return -2 end
local ttl = redis.call('TTL', KEYS[1])
redis.call('APPEND', KEYS[2], ARGV[2])
redis.call('EXPIRE', KEYS[2], math.max(1, ttl))
return length + string.len(ARGV[2])
`;

@Injectable()
export class McpReadUploads {
  constructor(private readonly redis: Redis) {}

  private key(owner: string, uploadId: string): string {
    return `cacic:mcp:read-upload:${createHash('sha256').update(owner).digest('hex')}:${uploadId}`;
  }

  async begin(owner: string, sizeBytes: number, sha256: string) {
    const uploadId = randomUUID();
    const key = this.key(owner, uploadId);
    await this.redis.set(key, JSON.stringify({ sizeBytes, sha256 }), 'EX', TTL);
    return { uploadId, chunkBytes: MCP_FILE_CHUNK_BYTES, expiresInSeconds: TTL };
  }

  async append(owner: string, uploadId: string, offset: number, base64: string) {
    const bytes = Buffer.from(base64, 'base64');
    if (!bytes.length || bytes.length > MCP_FILE_CHUNK_BYTES || bytes.toString('base64') !== base64) {
      throw new BadRequestException('Bloco base64 inválido.');
    }
    const key = this.key(owner, uploadId);
    const nextOffset = Number(await this.redis.eval(APPEND, 2, key, `${key}:bytes`, offset, bytes));
    if (nextOffset < 0) throw new BadRequestException('Arquivo expirado, deslocamento incorreto ou tamanho excessivo.');
    return { uploadId, nextOffset };
  }

  async consume(owner: string, uploadId: string): Promise<Buffer> {
    const key = this.key(owner, uploadId);
    const meta = await this.redis.get(key);
    if (!meta) throw new NotFoundException('PDF temporário indisponível.');
    const { sizeBytes, sha256 } = JSON.parse(meta) as { sizeBytes: number; sha256: string };
    const bytes = await this.redis.getBuffer(`${key}:bytes`);
    if (!bytes || bytes.length !== sizeBytes || createHash('sha256').update(bytes).digest('hex') !== sha256) {
      throw new BadRequestException('Envie o PDF completo e confira seu SHA-256.');
    }
    await this.redis.del(key, `${key}:bytes`);
    return bytes;
  }
}
