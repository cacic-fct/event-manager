import { randomBytes } from 'node:crypto';
import { protectUserMcpPayload, revealUserMcpPayload } from './write-payload';
const { jest } = import.meta;

afterEach(() => jest.restoreAllMocks());

it('retains older payloads across dedicated-key and Keycloak rotations', () => {
  const keys = { old: randomBytes(32).toString('base64'), next: randomBytes(32).toString('base64') };
  jest.replaceProperty(process, 'env', {
    ...process.env,
    MCP_USER_PAYLOAD_KEY_ID: 'old',
    MCP_USER_PAYLOAD_KEYS: JSON.stringify(keys),
  });
  const old = protectUserMcpPayload('owner', { value: 'private' });
  process.env.MCP_USER_PAYLOAD_KEY_ID = 'next';
  process.env.KEYCLOAK_CLIENT_SECRET = 'rotated-independent-secret';
  const next = protectUserMcpPayload('owner', { value: 'new' });
  expect(revealUserMcpPayload('owner', old)).toEqual({ value: 'private' });
  expect(revealUserMcpPayload('owner', next)).toEqual({ value: 'new' });
  expect(() => revealUserMcpPayload('other', old)).toThrow();
  process.env.MCP_USER_PAYLOAD_KEYS = JSON.stringify({ next: keys.next });
  expect(() => revealUserMcpPayload('owner', old)).toThrow();
});

it('fails closed for absent or malformed production keyrings', () => {
  jest.replaceProperty(process, 'env', { ...process.env, NODE_ENV: 'production', MCP_USER_PAYLOAD_KEYS: '' });
  expect(() => protectUserMcpPayload('owner', {})).toThrow('key unavailable');
  process.env.MCP_USER_PAYLOAD_KEYS = JSON.stringify({ v1: 'too-short' });
  expect(() => protectUserMcpPayload('owner', {})).toThrow('Invalid MCP payload keyring');
});
