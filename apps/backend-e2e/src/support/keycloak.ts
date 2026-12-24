import { readFileSync } from 'node:fs';
import axios from 'axios';

export function readSessionCookie(setCookie: string[] | string | undefined): string {
  const cookies = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const sessionCookie = cookies.find((cookie) => cookie.startsWith('cacic_eventos_session='));
  if (!sessionCookie) {
    throw new Error('Expected password login to set the Event Manager session cookie.');
  }

  return sessionCookie.split(';')[0];
}

export async function loginTestAccount(account: 'super-admin' | 'professor') {
  const file = new URL('../../../../docker/keycloak/cacic-sso-realm.json', import.meta.url);
  const realm = JSON.parse(readFileSync(file, 'utf8')) as {
    users: { username: string; credentials?: { type: string; value: string }[] }[];
  };
  const user = realm.users.find((item) => item.username === account + '@unesp.br');
  const password = user?.credentials?.find((item) => item.type === 'password')?.value;
  if (!user || !password) throw new Error('Missing test account in the imported realm.');

  const response = await axios.post<{ user: { sub: string } }>(
    '/api/auth/password-login',
    { email: user.username, password },
    { validateStatus: () => true },
  );
  expect(response.status).toBe(201);
  return { userId: response.data.user.sub, cookie: readSessionCookie(response.headers['set-cookie']) };
}
