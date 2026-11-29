import { BadRequestException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const localKey = randomBytes(32);
function key(): Buffer {
  const secret = process.env.KEYCLOAK_CLIENT_SECRET?.trim();
  if (!secret && process.env.NODE_ENV === 'production') throw new Error('MCP payload encryption key unavailable.');
  return Buffer.from(hkdfSync('sha256', secret || localKey, '', 'personal-mcp-command-v1', 32));
}

// Includes the owner/resource as authenticated data: ciphertext cannot be moved between accounts.
export function protectUserMcpPayload(owner: string, value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(owner));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url')).join('.');
}

export function revealUserMcpPayload<T>(owner: string, value: string): T {
  try {
    const [iv, tag, encrypted] = value.split('.').map((part) => Buffer.from(part, 'base64url'));
    const decipher = createDecipheriv('aes-256-gcm', key(), iv);
    decipher.setAAD(Buffer.from(owner));
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')) as T;
  } catch {
    throw new BadRequestException('Dados da proposta indisponíveis. Crie uma nova proposta.');
  }
}

export function redactUserMcpSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactUserMcpSecrets);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [
      name,
      /^(code|token|claims|feedPath|aztecPayload|offlineCollectorCredential|collectorCredential|scannerCode|auth|p256dh|endpoint)$/i.test(
        name,
      )
        ? '[dado protegido]'
        : redactUserMcpSecrets(item),
    ]),
  );
}

// The fingerprint covers the complete authorized snapshot. The persisted/UI
// comparison stays bounded even for an event with thousands of participants.
export function userMcpReviewSnapshot(value: unknown): unknown {
  if (Buffer.byteLength(JSON.stringify(value)) <= 256_000) return value;
  const compact = (item: unknown, depth = 0): unknown => {
    if (typeof item === 'string') return item.length > 2000 ? item.slice(0, 2000) + ' [conteúdo abreviado]' : item;
    if (!item || typeof item !== 'object') return item;
    if (depth >= 6) return '[consulte o recurso para ver os detalhes]';
    if (Array.isArray(item))
      return {
        itens: item.slice(0, 10).map((entry) => compact(entry, depth + 1)),
        total: item.length,
      };
    return Object.fromEntries(
      Object.entries(item)
        .slice(0, 50)
        .map(([name, entry]) => [name, compact(entry, depth + 1)]),
    );
  };
  const summary = compact(value);
  return {
    observacao:
      'Comparação resumida pelo tamanho dos dados. Consulte o recurso na aplicação antes de aprovar. A revisão verifica a versão completa.',
    dados:
      Buffer.byteLength(JSON.stringify(summary)) <= 256_000
        ? summary
        : '[Consulte o recurso na aplicação para conferir os dados atuais.]',
  };
}
