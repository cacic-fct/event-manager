import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import Redis, { Command } from 'ioredis';
import { createHash, randomUUID } from 'node:crypto';
import { MCP_FILE_CHUNK_BYTES, MCP_PDF_UPLOAD_TTL_SECONDS } from './file-limits';

const UPLOAD_READ_TIMEOUT_MS = 5_000;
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
const CONSUME = `
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
redis.call('DEL', KEYS[1], KEYS[2])
return 1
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
    await this.redis.set(key, JSON.stringify({ sizeBytes, sha256 }), 'EX', MCP_PDF_UPLOAD_TTL_SECONDS);
    return { uploadId, chunkBytes: MCP_FILE_CHUNK_BYTES, expiresInSeconds: MCP_PDF_UPLOAD_TTL_SECONDS };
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

  async read(owner: string, uploadId: string, signal?: AbortSignal): Promise<Buffer> {
    signal?.throwIfAborted();
    const key = this.key(owner, uploadId);
    const read = new Command('mget', [key, `${key}:bytes`], { replyEncoding: null });
    read.setTimeout(UPLOAD_READ_TIMEOUT_MS);
    const [meta, bytes] = (await this.redis.sendCommand(read)) as [Buffer | null, Buffer | null];
    signal?.throwIfAborted();
    if (!meta) throw new NotFoundException('PDF temporário indisponível.');
    const { sizeBytes, sha256 } = JSON.parse(meta.toString()) as { sizeBytes: number; sha256: string };
    if (!bytes || bytes.length !== sizeBytes || createHash('sha256').update(bytes).digest('hex') !== sha256) {
      throw new BadRequestException('Envie o PDF completo e confira seu SHA-256.');
    }
    return bytes;
  }

  async consume(owner: string, uploadId: string, signal?: AbortSignal): Promise<Buffer> {
    const bytes = await this.read(owner, uploadId, signal);
    const key = this.key(owner, uploadId);
    if ((await this.redis.eval(CONSUME, 2, key, `${key}:bytes`)) !== 1) {
      throw new NotFoundException('PDF temporário indisponível.');
    }
    return bytes;
  }
}
