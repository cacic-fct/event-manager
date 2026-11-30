import { BadRequestException } from '@nestjs/common';
import type { Readable } from 'node:stream';

export async function mcpReadFile(stream: Readable, contentType: string, fileName?: string) {
  const chunks: Buffer[] = [];
  let sizeBytes = 0;
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      sizeBytes += bytes.length;
      if (sizeBytes > 20 * 1024 * 1024) throw new BadRequestException('Arquivo excessivo. Reduza a seleção.');
      chunks.push(bytes);
    }
  } finally {
    stream.destroy();
  }
  return { fileName, contentType, sizeBytes, base64: Buffer.concat(chunks).toString('base64') };
}
