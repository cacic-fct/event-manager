import { BadRequestException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const localKey = randomBytes(32);
function payloadKeys(): { active: string; keys: Record<string, string> } {
  const active = process.env.MCP_USER_PAYLOAD_KEY_ID?.trim() || 'v1';
  const configured = process.env.MCP_USER_PAYLOAD_KEYS;
  if (!configured) {
    if (process.env.NODE_ENV === 'production') throw new Error('MCP payload encryption key unavailable.');
    return { active, keys: { [active]: localKey.toString('base64') } };
  }
  const value: unknown = JSON.parse(configured);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid MCP payload keyring.');
  const keys: Record<string, string> = {};
  for (const [id, encoded] of Object.entries(value)) {
    if (
      !/^[a-zA-Z0-9_-]{1,64}$/.test(id) ||
      typeof encoded !== 'string' ||
      Buffer.from(encoded, 'base64').length !== 32 ||
      Buffer.from(encoded, 'base64').toString('base64') !== encoded
    )
      throw new Error('Invalid MCP payload keyring.');
    keys[id] = encoded;
  }
  if (!keys[active]) throw new Error('Active MCP payload encryption key unavailable.');
  return { active, keys };
}

// Includes owner/resource and the key version as authenticated data.
export function protectUserMcpPayload(owner: string, value: unknown): string {
  const { active, keys } = payloadKeys();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(keys[active], 'base64'), iv);
  cipher.setAAD(Buffer.from(JSON.stringify([owner, active])));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['v1', active, ...[iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url'))].join('.');
}

export function revealUserMcpPayload<T>(owner: string, value: string): T {
  try {
    const parts = value.split('.');
    const [version, id, ...encodedParts] = parts;
    if (parts.length !== 5 || version !== 'v1' || !id) throw new Error('Invalid payload envelope.');
    const encoded = payloadKeys().keys[id];
    if (!encoded) throw new Error('Payload key version unavailable.');
    const [iv, tag, encrypted] = encodedParts.map((part) => Buffer.from(part, 'base64url'));
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(encoded, 'base64'), iv);
    decipher.setAAD(Buffer.from(JSON.stringify([owner, id])));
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
