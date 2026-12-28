import { applyCspToHtmlResponse, OPENSTREETMAP_TILE_REFERRER_POLICY } from '@cacic-fct/shared-utils';
import express, { type NextFunction, type Request, type Response as ExpressResponse } from 'express';
import { readFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOINDEX_HEADERS, shouldNoindexPublicPath } from './app/search-indexing';
import { frontendVersionStream } from './server/frontend-version-stream';

import xmlbuilder from 'xmlbuilder';

const serverDistFolder = dirname(fileURLToPath(import.meta.url));
const browserDistFolder = resolve(serverDistFolder, '../browser');
const turnstileSiteKeyMetaName = 'cacic-turnstile-site-key';
const turnstileSiteKey = process.env['TURNSTILE_SITE_KEY']?.trim() ?? '';
const publicAppVersion = 'APP_VERSION_PLACEHOLDER';
const publicAppOrigin = 'https://eventos.cacic.com.br';
const publicReferrerPolicy = OPENSTREETMAP_TILE_REFERRER_POLICY;
const sitemapGraphqlUrl =
  process.env['SITEMAP_API_URL']?.trim() ||
  (process.env['NODE_ENV'] === 'production' ? 'http://backend:3000/api/graphql' : 'http://localhost:3000/api/graphql');
const sitemapRequestTimeoutMs = 10_000;

type PublicEventSitemapEntry = {
  id: string;
  updatedAt: string;
};

type PublicEventSitemapPage = {
  entries: PublicEventSitemapEntry[];
  pageCount: number;
};

type PublicRenderer = {
  handle(request: Request): Promise<Response | null>;
};

export function createPublicApp(
  angularApp: PublicRenderer,
  staticSitemap: () => string | Promise<string>,
  writeResponseToNodeResponse: (response: Response, res: ExpressResponse) => Promise<void>,
) {
  validateServerEnvironment();
  const app = express();
  const indexFiles = ['index.html', 'index.csr.html'];
  const readShells = indexFiles.map((file) => cacheHtmlShell(join(browserDistFolder, file)));
  app.use((req, res, next) => {
    if (/^fctapp\.cacic\.com\.br(?::(?:80|443))?$/i.test(req.headers.host ?? '')) {
      res.redirect(301, `${publicAppOrigin}/app/`);
      return;
    }
    res.setHeader('Referrer-Policy', publicReferrerPolicy);
    if (req.path.startsWith('/app/') && shouldNoindexPublicPath(req.originalUrl.slice('/app/'.length))) {
      res.set(NOINDEX_HEADERS);
    }
    next();
  });

  app.get('/app/api/version/events', frontendVersionStream(publicAppVersion));

  app.get('/app/api/version', (_req, res) => {
    res.set({
      'Cache-Control': 'no-store, max-age=0',
      'CDN-Cache-Control': 'no-store',
    });
    res.json({ version: publicAppVersion });
  });

  app.get('/app/sitemap.xml', (_req, res) => {
    sendXml(res, buildSitemapIndex(['/app/sitemaps/static.xml', '/app/sitemaps/events.xml']));
  });

  app.get('/app/sitemaps/static.xml', async (_req, res) => {
    sendXml(res, await staticSitemap());
  });

  app.get('/app/sitemaps/events.xml', async (_req, res, next) => {
    try {
      const { pageCount } = await getPublicEventSitemapPage(0);
      sendXml(
        res,
        buildSitemapIndex(Array.from({ length: pageCount }, (_, page) => `/app/sitemaps/events/${page}.xml`)),
      );
    } catch (error) {
      next(error);
    }
  });

  app.get('/app/sitemaps/events/:page.xml', async (req, res, next) => {
    const page = Number(req.params['page']);
    if (!Number.isSafeInteger(page) || page < 0) {
      res.sendStatus(404);
      return;
    }

    try {
      const sitemapPage = await getPublicEventSitemapPage(page);
      if (page >= sitemapPage.pageCount) {
        res.sendStatus(404);
        return;
      }

      sendXml(
        res,
        buildUrlSet(
          sitemapPage.entries.map(({ id, updatedAt }) => ({
            loc: `${publicAppOrigin}/app/event/${encodeURIComponent(id)}`,
            lastmod: new Date(updatedAt),
          })),
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * Serve static files from /browser
   */
  app.use(
    '/app/.well-known',
    express.static(join(browserDistFolder, '.well-known'), {
      dotfiles: 'allow',
      index: false,
      redirect: false,
      maxAge: '1y',
    }),
  );

  app.get(
    indexFiles.map((file) => `/app/${file}`),
    async (req, res, next) => {
      try {
        const index = indexFiles.indexOf(basename(req.path).toLowerCase());
        const html = await readShells[index]();
        await writeResponseToNodeResponse(
          await applyCspToHtmlResponse(
            new Response(html, {
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            }),
            publicCspPolicy,
            addTurnstileSiteKeyMeta,
          ),
          res,
        );
      } catch (error) {
        next(error);
      }
    },
  );

  app.use(
    '/app',
    express.static(browserDistFolder, {
      maxAge: '1y',
      index: false,
      redirect: false,
      setHeaders: (res, path) => {
        const fileName = basename(path);
        const extension = extname(path);

        if (fileName === 'cacic-public-worker.js' || fileName === 'novu-ngsw-worker.js') {
          res.setHeader('Cache-Control', 'no-store, max-age=0');
          res.setHeader('CDN-Cache-Control', 'no-store');
          res.setHeader('Service-Worker-Allowed', '/app/');
          return;
        }

        if (fileName === 'novu-push-handler.js' || fileName === 'manifest.webmanifest' || extension === '.html') {
          res.setHeader('Cache-Control', 'no-store, max-age=0');
          res.setHeader('CDN-Cache-Control', 'no-store');
        }
      },
    }),
  );

  /**
   * Handle all other requests by rendering the Angular application.
   */
  app.use('/{*splat}', (req, res, next) => {
    angularApp
      .handle(req)
      .then(async (response) => {
        if (!response) {
          next();
          return;
        }

        const configuredResponse = isHtmlResponse(response)
          ? await applyCspToHtmlResponse(response, publicCspPolicy, addTurnstileSiteKeyMeta)
          : response;
        await writeResponseToNodeResponse(configuredResponse, res);
      })
      .catch(next);
  });

  app.use((error: unknown, req: Request, res: ExpressResponse, next: NextFunction) => {
    const sitemapRequest = req.path.startsWith('/app/sitemaps/');
    console.error(
      JSON.stringify({
        level: 'error',
        event: sitemapRequest ? 'public_sitemap_request_failed' : 'public_request_failed',
        request: {
          method: req.method,
          path: req.originalUrl,
          id: req.get('x-request-id') ?? req.get('cf-ray') ?? undefined,
        },
        ...(sitemapRequest ? { sitemapApi: safeUrlForLog(sitemapGraphqlUrl) } : {}),
        error: describeError(error),
      }),
    );

    if (res.headersSent) {
      next(error);
      return;
    }

    res
      .status(sitemapRequest ? 502 : 500)
      .type('text/plain')
      .send(sitemapRequest ? 'Sitemap temporarily unavailable.' : 'Internal Server Error');
  });

  return app;
}

function cacheHtmlShell(path: string): () => Promise<string> {
  let contents: Promise<string> | undefined;
  const read = () => {
    if (!contents) {
      contents = readFile(path, 'utf8');
      // An unsuccessful preload must not prevent the route from recovering.
      void contents.catch(() => {
        contents = undefined;
      });
    }
    return contents;
  };

  void read();
  return read;
}

export function buildStaticSitemap(routes: string[]): string {
  return buildUrlSet(routes.map((route) => ({ loc: `${publicAppOrigin}/app${route}` })));
}

async function getPublicEventSitemapPage(page: number): Promise<PublicEventSitemapPage> {
  const response = await fetch(sitemapGraphqlUrl, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'accept-encoding': 'identity',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      query: `
        query PublicEventSitemap($page: Int!) {
          publicEventSitemap(page: $page) {
            pageCount
            entries {
              id
              updatedAt
            }
          }
        }
      `,
      variables: { page },
    }),
    signal: AbortSignal.timeout(sitemapRequestTimeoutMs),
  });
  if (!response.ok) {
    throw new Error(`Unable to load public event sitemap: API returned ${response.status}.`);
  }

  const payload = (await response.json()) as unknown;
  const sitemap = parsePublicEventSitemapPayload(payload);
  if (!sitemap) {
    const message = getSitemapErrorMessage(payload);
    throw new Error(`Unable to load public event sitemap: ${message}`);
  }

  return sitemap;
}

export function parsePublicEventSitemapPayload(payload: unknown): PublicEventSitemapPage | null {
  if (!isRecord(payload) || !isRecord(payload['data']) || !isRecord(payload['data']['publicEventSitemap'])) {
    return null;
  }

  const sitemap = payload['data']['publicEventSitemap'];
  const pageCount = sitemap['pageCount'];
  if (
    typeof pageCount !== 'number' ||
    !Number.isSafeInteger(pageCount) ||
    pageCount < 0 ||
    !Array.isArray(sitemap['entries'])
  ) {
    return null;
  }

  const entries: PublicEventSitemapEntry[] = [];
  for (const entry of sitemap['entries']) {
    if (!isRecord(entry) || typeof entry['id'] !== 'string' || !isSafeSitemapId(entry['id'])) {
      return null;
    }
    if (typeof entry['updatedAt'] !== 'string' || !Number.isFinite(new Date(entry['updatedAt']).getTime())) {
      return null;
    }
    entries.push({ id: entry['id'], updatedAt: entry['updatedAt'] });
  }

  return { pageCount, entries };
}

function getSitemapErrorMessage(payload: unknown): string {
  if (isRecord(payload) && Array.isArray(payload['errors'])) {
    const message = payload['errors'].find(isRecord)?.['message'];
    if (typeof message === 'string' && message.trim()) {
      return message;
    }
  }

  return 'API returned an invalid sitemap payload.';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSafeSitemapId(value: string): boolean {
  if (value.length === 0 || value.length > 200 || value !== value.trim()) {
    return false;
  }
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f || '/\\<>'.includes(character)) {
      return false;
    }
  }
  return true;
}

function buildSitemapIndex(paths: readonly string[]): string {
  const root = xmlbuilder.create('sitemapindex', {
    version: '1.0',
    encoding: 'UTF-8',
  });
  root.att('xmlns', 'http://www.sitemaps.org/schemas/sitemap/0.9');

  for (const path of paths) {
    const sitemap = root.ele('sitemap');
    sitemap.ele('loc', `${publicAppOrigin}${path}`);
  }

  return root.end({ pretty: true });
}

function buildUrlSet(entries: readonly { loc: string; lastmod?: Date }[]): string {
  const root = xmlbuilder.create('urlset', {
    version: '1.0',
    encoding: 'UTF-8',
  });
  root.att('xmlns', 'http://www.sitemaps.org/schemas/sitemap/0.9');

  for (const entry of entries) {
    const url = root.ele('url');
    url.ele('loc', entry.loc);
    if (entry.lastmod) {
      url.ele('lastmod', entry.lastmod.toISOString());
    }
  }

  return root.end({ pretty: true });
}

function sendXml(res: ExpressResponse, xml: string): void {
  res.set('Cache-Control', 'public, max-age=0, must-revalidate');
  res.type('application/xml; charset=utf-8');
  res.send(xml);
}

function isHtmlResponse(response: Response): boolean {
  return (response.headers.get('content-type') ?? '').includes('text/html');
}

function addTurnstileSiteKeyMeta(html: string): string {
  if (html.includes(`name="${turnstileSiteKeyMetaName}"`)) {
    return html;
  }

  const meta = `<meta name="${turnstileSiteKeyMetaName}" content="${escapeHtmlAttribute(turnstileSiteKey)}" />`;
  return html.replace('</head>', `    ${meta}\n  </head>`);
}

function escapeHtmlAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function safeUrlForLog(value: string): string {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return 'invalid-configured-url';
  }
}

function describeError(error: unknown): { message: string; name?: string; stack?: string } {
  if (error instanceof Error) {
    return {
      message: error.message,
      name: error.name,
      stack: error.stack,
    };
  }

  return { message: String(error) };
}

function validateServerEnvironment(): void {
  if (process.env['NODE_ENV'] === 'production' && !turnstileSiteKey) {
    throw new Error('TURNSTILE_SITE_KEY must be set for the production public app server.');
  }
}

function publicCspPolicy(nonce: string): string {
  return [
    "base-uri 'self'",
    "default-src 'self'",
    "object-src 'none'",
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval' https://a.cacic.com.br https://challenges.cloudflare.com https://static.cloudflareinsights.com`,
    "script-src-attr 'none'",
    `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob: https://cdn.jsdelivr.net https://lh3.googleusercontent.com https://tile.openstreetmap.org https://notifications.cacic.com.br",
    "font-src 'self' data:",
    "connect-src 'self' https://a.cacic.com.br https://account.cacic.com.br https://cdn.jsdelivr.net https://fastly.jsdelivr.net https://glitchtip.cacic.com.br https://notifications.cacic.com.br wss://notifications.cacic.com.br https://unleash.cacic.com.br https://cloudflareinsights.com",
    'report-uri https://glitchtip.cacic.com.br/api/1/security/?glitchtip_key=44b2480fd6cd4402b61590135a093fd6',
    "frame-src 'self' https://sso.cacic.com.br https://challenges.cloudflare.com https://www.youtube-nocookie.com https://player.twitch.tv",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "media-src 'self' blob:",
    "form-action 'self'",
    "frame-ancestors 'none'",
    'trusted-types angular angular#bundler angular#unsafe-bypass default cacic#external-script dompurify',
    "require-trusted-types-for 'script'",
    'upgrade-insecure-requests',
  ].join('; ');
}
