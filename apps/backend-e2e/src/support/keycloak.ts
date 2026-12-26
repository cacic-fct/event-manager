import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import axios from 'axios';
import { getBackendE2eApp } from './test-setup';

const requireFixture = createRequire(import.meta.url);

export function readSessionCookie(setCookie: string[] | string | undefined): string {
  const cookies = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const sessionCookie = cookies.find((cookie) => cookie.startsWith('cacic_eventos_session='));
  if (!sessionCookie) {
    throw new Error('Expected password login to set the Event Manager session cookie.');
  }

  return sessionCookie.split(';')[0];
}

export async function loginTestAccount(account: 'super-admin' | 'professor') {
  const realm = requireFixture('../../../../docker/keycloak/cacic-sso-realm.json') as {
    users: { username: string; credentials?: { type: string; value: string }[] }[];
  };
  const user = realm.users.find((item) => item.username === account + '@unesp.br');
  const password = user?.credentials?.find((item) => item.type === 'password')?.value;
  if (!user || !password) throw new Error('Missing test account in the imported realm.');

  const address = getBackendE2eApp().getHttpServer().address() as AddressInfo;
  const response = await axios.post<{ user: { sub: string } }>(
    `http://127.0.0.1:${address.port}/api/auth/password-login`,
    { email: user.username, password },
    { maxRedirects: 0, proxy: false, validateStatus: () => true },
  );
  expect(response.status).toBe(201);
  return { userId: response.data.user.sub, cookie: readSessionCookie(response.headers['set-cookie']) };
}
