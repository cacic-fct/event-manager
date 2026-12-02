import { Readable } from 'node:stream';
import { mcpReadFile } from './read-file';

describe('MCP bounded file serialization', () => {
  it('preserves binary bytes and metadata across mixed stream chunks', async () => {
    const binary = Buffer.from([0, 255, 128, 1]);
    const stream = Readable.from([binary, 'participação', Buffer.from([254])]);
    const expected = Buffer.concat([binary, Buffer.from('participação'), Buffer.from([254])]);
    await expect(mcpReadFile(stream, 'application/octet-stream', 'arquivo.bin')).resolves.toEqual({
      contentType: 'application/octet-stream',
      fileName: 'arquivo.bin',
      sizeBytes: expected.length,
      base64: expected.toString('base64'),
    });
    expect(stream.destroyed).toBe(true);
  });

  it('accepts the exact file-size boundary and rejects the first byte beyond it', async () => {
    const boundary = Buffer.alloc(20 * 1024 * 1024);
    const accepted = Readable.from([boundary]);
    const result = await mcpReadFile(accepted, 'application/zip');
    expect(result.sizeBytes).toBe(boundary.length);
    expect(Buffer.from(result.base64, 'base64').equals(boundary)).toBe(true);
    const excessive = Readable.from([boundary, Buffer.from([1])]);
    await expect(mcpReadFile(excessive, 'application/zip')).rejects.toThrow('Arquivo excessivo');
    expect(excessive.destroyed).toBe(true);
  });

  it('propagates a stream failure without returning a partial file and closes the stream', async () => {
    const failure = new Error('download interrupted');
    const stream = Readable.from(
      (async function* () {
        yield Buffer.from('partial-file');
        throw failure;
      })(),
    );
    await expect(mcpReadFile(stream, 'image/png')).rejects.toBe(failure);
    expect(stream.destroyed).toBe(true);
  });
});
