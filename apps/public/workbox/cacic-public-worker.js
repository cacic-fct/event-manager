/* global caches, importScripts, Response, self, workbox */

// Keep Novu push handling in the same registered Service Worker.
// The document enforces Trusted Types when registering this same-origin worker.
// Worker evaluation itself has no CSP header, so creating another policy here is
// redundant and breaks Firefox service-worker startup.
importScripts('./novu-push-handler.js');
importScripts('./__WORKBOX_LIBRARY_DIRECTORY__/workbox-sw.js', './csp-nonce.js');

const { applyCspNonceToHtml, createCspNonce } = self.CspNonce;

workbox.setConfig({
  modulePathPrefix: './__WORKBOX_LIBRARY_DIRECTORY__/',
});

workbox.core.setCacheNameDetails({
  prefix: 'cacic-public',
});

let filesPrepared = 0;
let lastProgressReport = 0;
const precacheController = new workbox.precaching.PrecacheController({
  plugins: [{ handlerDidComplete: reportPrecacheProgress }],
});
precacheController.precache(self.__WB_MANIFEST);
workbox.routing.registerRoute(
  new workbox.precaching.PrecacheRoute(precacheController, {
    ignoreURLParametersMatching: [/^utm_/, /^fbclid$/],
  }),
);
workbox.precaching.cleanupOutdatedCaches();
workbox.core.clientsClaim();

async function reportPrecacheProgress({ event, response, error }) {
  if (event?.type !== 'install' || !response || error || !self.registration.active) {
    return;
  }

  // Workbox completes the same install callback for cache hits and freshly cached files.
  const completed = ++filesPrepared;
  const total = precacheController.getURLsToCacheKeys().size;
  const now = Date.now();
  if (completed > 1 && completed < total && now - lastProgressReport < 250) {
    return;
  }
  lastProgressReport = now;

  try {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      if (client.url.startsWith(self.registration.scope)) {
        try {
          client.postMessage({ type: 'PRECACHE_PROGRESS', completed, total });
        } catch {
          // A closed tab must not prevent delivery to the remaining tabs.
        }
      }
    }
  } catch {
    // The browser still reports the install and activation states to the app.
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(removeInvalidOpenStreetMapTiles());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    event.waitUntil(skipWaitingForTrustedClient(event));
    return;
  }

  if (event.data?.type === 'CACHE_ATTENDANCE_SCANNER') {
    event.waitUntil(cacheAttendanceScannerUrlsForClient(event));
    return;
  }

  if (event.data?.type === 'CACHE_MAP_TILES') {
    event.waitUntil(cacheMapTileUrlsForClient(event));
  }
});

async function cacheAttendanceScannerUrlsForClient(event) {
  const ok = await cacheAttendanceScannerUrls(event.data.urls);
  event.ports?.[0]?.postMessage({
    type: 'CACHE_ATTENDANCE_SCANNER_RESULT',
    ok,
  });
}

async function cacheMapTileUrlsForClient(event) {
  const ok = await cacheMapTileUrls(event.data.urls, getMessageClientReferrer(event));
  event.ports?.[0]?.postMessage({
    type: 'CACHE_MAP_TILES_RESULT',
    ok,
  });
}

async function skipWaitingForTrustedClient(event) {
  if (!event.source?.id) {
    return;
  }

  const client = await self.clients.get(event.source.id);
  if (!client || new URL(client.url).origin !== self.location.origin) {
    return;
  }

  await self.skipWaiting();
}

const scopePath = new URL(self.registration.scope).pathname;
const appScopePath = scopePath.endsWith('/') ? scopePath : `${scopePath}/`;
const appShellUrl = `${appScopePath}index.csr.html`;

const sameOrigin = (url) => url.origin === self.location.origin;
const isApiPath = (url) => url.pathname.startsWith('/api/');
const isAuthPath = (url) =>
  url.pathname.startsWith('/api/auth/') ||
  url.pathname.endsWith('/silent-check-sso.html') ||
  url.pathname.includes('/login') ||
  url.pathname.includes('/logout') ||
  url.pathname.includes('/callback');
const isGraphqlPath = (url) => url.pathname === '/api/graphql';
const isCertificateDownload = (url) =>
  url.pathname.toLowerCase().includes('certificate') || url.pathname.toLowerCase().endsWith('.pdf');
const isZxingWasmUrl = (url) =>
  ['https://fastly.jsdelivr.net', 'https://cdn.jsdelivr.net'].includes(url.origin) &&
  /^\/npm\/zxing-wasm@[^/]+\/dist\/full\/zxing_full\.wasm$/.test(url.pathname);
const isGoogleProfilePictureUrl = (url) =>
  url.origin === 'https://lh3.googleusercontent.com' && /^\/a(?:-|\/)/.test(url.pathname);
const isTwemojiSvgUrl = (url) =>
  url.origin === 'https://cdn.jsdelivr.net' &&
  /^\/gh\/jdecked\/twemoji@latest\/assets\/svg\/[a-f0-9-]+\.svg$/.test(url.pathname);
const isOpenStreetMapTileUrl = (url) =>
  url.origin === 'https://tile.openstreetmap.org' && /^\/\d+\/\d+\/\d+\.png$/.test(url.pathname);
const hasPrivateCacheControl = (response) => {
  const cacheControl = response.headers.get('Cache-Control')?.toLowerCase() ?? '';
  return cacheControl.includes('no-store') || cacheControl.includes('private');
};
const isCacheableOpenStreetMapTileResponse = (response) => {
  if (response.status === 0) {
    return true;
  }

  if (response.status !== 200 || hasPrivateCacheControl(response) || response.headers.has('x-blocked')) {
    return false;
  }

  return response.headers.get('content-type')?.toLowerCase().startsWith('image/') ?? false;
};
const openStreetMapTileCachePlugin = {
  cacheWillUpdate: async ({ response }) => (isCacheableOpenStreetMapTileResponse(response) ? response : null),
};
const zxingWasmCacheName = 'zxing-wasm';
const zxingWasmExpirationConfig = {
  maxEntries: 4,
  maxAgeSeconds: 60 * 60 * 24 * 30,
};
const openStreetMapTileCacheName = 'openstreetmap-tiles';
const openStreetMapTileExpirationConfig = {
  maxEntries: 200,
  maxAgeSeconds: 60 * 60 * 24 * 7,
};

const networkOnly = new workbox.strategies.NetworkOnly();
const cacheableHtmlPlugin = {
  cacheWillUpdate: async ({ response }) => {
    if (response.status !== 200) {
      return null;
    }

    if (hasPrivateCacheControl(response)) {
      return null;
    }

    const contentType = response.headers.get('Content-Type')?.toLowerCase() ?? '';
    return contentType.includes('text/html') ? response : null;
  },
};
const cacheableStaticMediaPlugin = {
  cacheWillUpdate: async ({ response }) => {
    if (![0, 200].includes(response.status) || hasPrivateCacheControl(response)) {
      return null;
    }

    return response;
  },
};
const ssrNavigationStrategy = new workbox.strategies.NetworkFirst({
  cacheName: 'ssr-html',
  networkTimeoutSeconds: 3,
  plugins: [
    cacheableHtmlPlugin,
    new workbox.expiration.ExpirationPlugin({
      maxEntries: 30,
      maxAgeSeconds: 60 * 60 * 24,
      purgeOnQuotaError: true,
    }),
  ],
});

for (const method of ['GET', 'POST']) {
  workbox.routing.registerRoute(
    ({ url }) => sameOrigin(url) && (isAuthPath(url) || isGraphqlPath(url) || isCertificateDownload(url)),
    networkOnly,
    method,
  );
}

workbox.routing.registerRoute(
  ({ request, url }) => request.mode === 'navigate' && sameOrigin(url) && !isApiPath(url) && !isAuthPath(url),
  async (options) => {
    try {
      return await ssrNavigationStrategy.handle(options);
    } catch {
      return appShellFallback();
    }
  },
);

workbox.routing.setCatchHandler(({ request }) => {
  if (request.mode === 'navigate') {
    return appShellFallback();
  }

  return Response.error();
});

workbox.routing.registerRoute(
  ({ url }) => sameOrigin(url) && url.pathname === `${appScopePath}manifest.webmanifest`,
  new workbox.strategies.NetworkFirst({
    cacheName: 'manifest',
    networkTimeoutSeconds: 3,
    plugins: [
      new workbox.cacheableResponse.CacheableResponsePlugin({
        statuses: [0, 200],
      }),
      new workbox.expiration.ExpirationPlugin({
        maxEntries: 2,
        maxAgeSeconds: 60 * 60 * 24 * 7,
      }),
    ],
  }),
);

workbox.routing.registerRoute(
  ({ request, url }) =>
    sameOrigin(url) && !isApiPath(url) && (request.destination === 'image' || request.destination === 'font'),
  new workbox.strategies.CacheFirst({
    cacheName: 'static-media',
    plugins: [
      cacheableStaticMediaPlugin,
      new workbox.expiration.ExpirationPlugin({
        maxEntries: 120,
        maxAgeSeconds: 60 * 60 * 24 * 30,
        purgeOnQuotaError: true,
      }),
    ],
  }),
);

workbox.routing.registerRoute(
  ({ request, url }) => request.method === 'GET' && request.destination === 'image' && isGoogleProfilePictureUrl(url),
  new workbox.strategies.StaleWhileRevalidate({
    cacheName: 'google-profile-pictures',
    plugins: [
      new workbox.cacheableResponse.CacheableResponsePlugin({
        statuses: [0, 200],
      }),
      new workbox.expiration.ExpirationPlugin({
        maxEntries: 80,
        maxAgeSeconds: 60 * 60 * 24,
        purgeOnQuotaError: true,
      }),
    ],
  }),
);

workbox.routing.registerRoute(
  ({ request, url }) => request.method === 'GET' && request.destination === 'image' && isTwemojiSvgUrl(url),
  new workbox.strategies.CacheFirst({
    cacheName: 'twemoji-svg',
    plugins: [
      new workbox.cacheableResponse.CacheableResponsePlugin({
        statuses: [0, 200],
      }),
      new workbox.expiration.ExpirationPlugin({
        maxEntries: 512,
        maxAgeSeconds: 60 * 60 * 24 * 365,
        purgeOnQuotaError: true,
      }),
    ],
  }),
);

workbox.routing.registerRoute(
  ({ request, url }) => request.method === 'GET' && request.destination === 'image' && isOpenStreetMapTileUrl(url),
  new workbox.strategies.StaleWhileRevalidate({
    cacheName: openStreetMapTileCacheName,
    plugins: [
      openStreetMapTileCachePlugin,
      new workbox.expiration.ExpirationPlugin({
        ...openStreetMapTileExpirationConfig,
        purgeOnQuotaError: true,
      }),
    ],
  }),
);

async function cacheMapTileUrls(urls, referrer) {
  if (!Array.isArray(urls) || urls.length === 0 || urls.length > 20) {
    return false;
  }

  const uniqueUrls = [...new Set(urls)];
  if (uniqueUrls.some((url) => !isMapTileWarmupUrl(url))) {
    return false;
  }

  const results = await Promise.allSettled(uniqueUrls.map((url) => cacheMapTileUrl(url, referrer)));
  return results.every((result) => result.status === 'fulfilled' && result.value);
}

function isMapTileWarmupUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return false;
  }
  try {
    return isOpenStreetMapTileUrl(new URL(rawUrl));
  } catch {
    return false;
  }
}

async function cacheMapTileUrl(url, referrer) {
  const request = new Request(url, {
    credentials: 'omit',
    mode: 'cors',
    referrer: referrer || self.location.href,
    referrerPolicy: 'strict-origin-when-cross-origin',
  });
  const response = await fetch(request);
  if (!response || !isCacheableOpenStreetMapTileResponse(response)) {
    return false;
  }

  const cache = await caches.open(openStreetMapTileCacheName);
  await cache.put(request, response);
  const expiration = new workbox.expiration.CacheExpiration(
    openStreetMapTileCacheName,
    openStreetMapTileExpirationConfig,
  );
  await expiration.updateTimestamp(request.url);
  return true;
}

function getMessageClientReferrer(event) {
  const sourceUrl = event.source?.url;
  if (typeof sourceUrl !== 'string') {
    return self.location.href;
  }

  try {
    const url = new URL(sourceUrl);
    return sameOrigin(url) ? url.href : self.location.href;
  } catch {
    return self.location.href;
  }
}

async function removeInvalidOpenStreetMapTiles() {
  const cache = await caches.open(openStreetMapTileCacheName);
  const requests = await cache.keys();
  await Promise.all(
    requests.map(async (request) => {
      const response = await cache.match(request);
      if (!response || !isCacheableOpenStreetMapTileResponse(response)) {
        await cache.delete(request);
      }
    }),
  );
}

workbox.routing.registerRoute(
  ({ request, url }) => request.method === 'GET' && isZxingWasmUrl(url),
  new workbox.strategies.CacheFirst({
    cacheName: zxingWasmCacheName,
    plugins: [
      new workbox.cacheableResponse.CacheableResponsePlugin({
        statuses: [0, 200],
      }),
      new workbox.expiration.ExpirationPlugin({
        ...zxingWasmExpirationConfig,
        purgeOnQuotaError: true,
      }),
    ],
  }),
);

async function appShellFallback() {
  const precachedResponse = await precacheController.matchPrecache(appShellUrl);
  if (precachedResponse) {
    return createOfflineHtmlResponse(precachedResponse);
  }

  const cachedResponse = await caches.match(appShellUrl);
  return cachedResponse ? createOfflineHtmlResponse(cachedResponse) : Response.error();
}

async function createOfflineHtmlResponse(response) {
  const nonce = createCspNonce();
  const headers = new Headers(response.headers);
  const contentSecurityPolicy = headers.get('Content-Security-Policy');

  if (contentSecurityPolicy) {
    headers.set('Content-Security-Policy', contentSecurityPolicy.replace(/'nonce-[^']+'/g, `'nonce-${nonce}'`));
  }

  headers.set('Cache-Control', 'private, no-store');
  headers.delete('content-length');

  return new Response(applyCspNonceToHtml(await response.text(), nonce), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function cacheAttendanceScannerUrls(urls) {
  if (!Array.isArray(urls)) {
    return false;
  }

  const results = await Promise.allSettled(
    urls.filter((url) => typeof url === 'string').map((url) => cacheAttendanceScannerUrl(url)),
  );
  return results.every((result) => result.status === 'fulfilled' && result.value);
}

async function cacheAttendanceScannerUrl(rawUrl) {
  const url = new URL(rawUrl, self.location.origin);
  if (!sameOrigin(url) && !isZxingWasmUrl(url)) {
    return false;
  }

  const request = new Request(url.toString(), {
    credentials: sameOrigin(url) ? 'same-origin' : 'omit',
    mode: sameOrigin(url) ? 'same-origin' : 'cors',
  });
  const response = await fetch(request);
  if (!response || ![0, 200].includes(response.status) || hasPrivateCacheControl(response)) {
    return false;
  }

  const cacheName = sameOrigin(url) ? 'ssr-html' : zxingWasmCacheName;
  const cache = await caches.open(cacheName);
  await cache.put(request, response);
  if (cacheName === zxingWasmCacheName) {
    const expiration = new workbox.expiration.CacheExpiration(cacheName, zxingWasmExpirationConfig);
    await expiration.updateTimestamp(request.url);
  }
  return true;
}

self.addEventListener('notificationclick', (event) => {
  const url = event.notification.data?.url;
  event.notification.close();
  if (typeof url !== 'string') {
    return;
  }

  event.waitUntil(openTrustedClientUrl(url));
});

async function openTrustedClientUrl(rawUrl) {
  const url = new URL(rawUrl, self.location.origin);
  if (!sameOrigin(url)) {
    return;
  }

  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const existing = clients.find((client) => new URL(client.url).pathname === url.pathname);
  if (existing) {
    await existing.focus();
    return;
  }

  await self.clients.openWindow(url.toString());
}
