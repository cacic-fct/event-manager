import type { Request, Response as ExpressResponse } from 'express';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPublicApp } from '../server';

interface PublicRoute {
  route: string;
  file: string;
  etag?: string;
  redirectTo?: string;
  relativeRedirect?: boolean;
  headers?: Record<string, string>;
  status?: number;
  preload?: string[];
}

const manifest: { routes: PublicRoute[]; sitemap: string } = JSON.parse(
  await readFile(join(import.meta.dirname, 'public-routes.json'), 'utf8'),
);
const routes = manifest.routes.map((route) => ({ ...route, segments: route.route.split('/') }));

function matchRoute(request: Request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return;
  // Leave unusual hosts and URL normalization to Angular's request validator.
  const allowedHost = /^eventos\.cacic\.com\.br(?::(?:80|443))?$/i;
  const forwardedHost = request.get('x-forwarded-host');
  if (!allowedHost.test(request.headers.host ?? '') || (forwardedHost && !allowedHost.test(forwardedHost))) return;
  if (!/^https?$/i.test(request.get('x-forwarded-proto') ?? 'http')) return;
  if (!/^(80|443)$/.test(request.get('x-forwarded-port') ?? '80')) return;

  // Express strips the matched prefix inside the catch-all middleware.
  const path = request.originalUrl.split('?', 1)[0];
  if (path.includes('\\') || /%2e/i.test(path) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) return;

  const parts = path.replace(/\/$/, '').split('/');
  const route = routes.find(
    ({ segments }) =>
      segments.length === parts.length &&
      segments.every((segment, index) => (segment === '*' ? !!parts[index] : segment === parts[index])),
  );
  return route ? { route, parts } : undefined;
}

async function handle(request: Request): Promise<Response | null> {
  const match = matchRoute(request);
  if (!match) {
    const entry = './server.mjs';
    const { angularApp } = await import(entry);
    return angularApp.handle(request);
  }

  const { route, parts } = match;
  const headers = new Headers(route.headers);
  if (route.redirectTo) {
    // Angular encodes positional redirect parameters as * or *<source segment>.
    const target = route.redirectTo
      .split('/')
      .map((segment, index) => (segment.startsWith('*') ? parts[Number(segment.slice(1) || index)] : segment));
    const query = route.relativeRedirect ? new URL(request.originalUrl, 'https://eventos.cacic.com.br').search : '';
    headers.set('Location', target.join('/') + query);
    headers.set('Vary', 'X-Forwarded-Prefix');
    return new Response(null, { status: route.status ?? 302, headers });
  }

  if (route.etag) {
    if (request.headers['if-none-match'] === route.etag) return new Response(null, { status: 304 });
    headers.set('ETag', route.etag);
  }
  let html = await readFile(join(import.meta.dirname, '../browser', route.file), 'utf8');
  if (route.preload?.length) {
    const links = route.preload.map((file) => `<link rel="modulepreload" href="${file}">`);
    html = html.replace('</body>', ['', ...links, '</body>'].join('\n'));
  }
  headers.set('Content-Type', 'text/html;charset=UTF-8');
  return new Response(html, { status: route.status, headers });
}

async function writeResponse(response: Response, res: ExpressResponse): Promise<void> {
  const body = await response.bytes();
  if (res.destroyed || res.writableEnded) return;
  res.statusCode = response.status;
  response.headers.forEach((value, name) => {
    res.setHeader(name, name === 'set-cookie' ? response.headers.getSetCookie() : value);
  });
  res.end(body);
}

export const reqHandler = createPublicApp({ handle }, () => manifest.sitemap, writeResponse);
if (import.meta.main || process.env['pm_id']) {
  reqHandler.listen(process.env['PORT'] || 4000);
}
