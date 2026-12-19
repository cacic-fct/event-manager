import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

type RouteMatcher = (context: { request: Pick<Request, 'destination' | 'method' | 'mode'>; url: URL }) => boolean;
type RouteHandler = ((options: unknown) => Promise<Response>) | { handle(options: unknown): Promise<Response> };

interface RegisteredRoute {
  matcher: RouteMatcher;
  handler: RouteHandler;
  method?: string;
}

interface WaitUntilEvent {
  waitUntil(promise: Promise<unknown>): void;
}

interface WorkerMessageEvent extends WaitUntilEvent {
  data?: {
    type?: string;
    urls?: unknown;
  };
  ports?: Array<{
    postMessage(message: unknown): void;
  }>;
  source?: {
    id?: string;
    url?: string;
  };
}

interface WorkerNotificationEvent extends WaitUntilEvent {
  notification: {
    data?: {
      url?: unknown;
    };
    close(): void;
  };
}

interface WorkerListenerMap {
  install: Array<(event: WaitUntilEvent) => void>;
  activate: Array<(event: WaitUntilEvent) => void>;
  message: Array<(event: WorkerMessageEvent) => void>;
  notificationclick: Array<(event: WorkerNotificationEvent) => void>;
}

interface MockCache {
  keys: ReturnType<typeof vi.fn<() => Promise<Request[]>>>;
  match: ReturnType<typeof vi.fn<(request: Request) => Promise<Response | undefined>>>;
  put: ReturnType<typeof vi.fn<(request: Request, response: Response) => Promise<void>>>;
  delete: ReturnType<typeof vi.fn<(request: Request) => Promise<boolean>>>;
}

interface MockCacheExpiration {
  cacheName: string;
  config: Record<string, unknown>;
  updateTimestamp: ReturnType<typeof vi.fn<(url: string) => Promise<void>>>;
}

interface WorkerHarness {
  listeners: WorkerListenerMap;
  routes: RegisteredRoute[];
  catchHandler: ((options: { request: Pick<Request, 'mode'> }) => Promise<Response>) | null;
  networkFirstInstances: MockNetworkFirst[];
  staleWhileRevalidateInstances: MockStaleWhileRevalidate[];
  cacheFirstInstances: MockCacheFirst[];
  cacheExpirations: MockCacheExpiration[];
  fetchMock: ReturnType<typeof vi.fn<(request: Request) => Promise<Response>>>;
  caches: {
    match: ReturnType<typeof vi.fn<(request: RequestInfo | URL) => Promise<Response | undefined>>>;
    open: ReturnType<typeof vi.fn<(cacheName: string) => Promise<MockCache>>>;
  };
  openedCaches: Map<string, MockCache>;
  workbox: {
    precaching: {
      matchPrecache: ReturnType<typeof vi.fn<(url: string) => Promise<Response | undefined>>>;
    };
  };
  clients: {
    matchAll: ReturnType<typeof vi.fn<() => Promise<Array<{ url: string; postMessage(message: unknown): void }>>>>;
  };
  reportPrecacheProgress: (result: { event: { type: string }; response?: Response; error?: Error }) => Promise<void>;
  importScripts: ReturnType<typeof vi.fn>;
  createPolicy: ReturnType<typeof vi.fn>;
}

class MockNetworkOnly {
  readonly strategyName = 'NetworkOnly';

  async handle(): Promise<Response> {
    return new Response('', { status: 204 });
  }
}

class MockNetworkFirst {
  readonly strategyName = 'NetworkFirst';
  readonly handle = vi.fn<() => Promise<Response>>(async () => new Response('network'));

  constructor(readonly options: Record<string, unknown>) {}
}

class MockCacheFirst {
  readonly strategyName = 'CacheFirst';

  constructor(readonly options: Record<string, unknown>) {}
}

class MockStaleWhileRevalidate {
  readonly strategyName = 'StaleWhileRevalidate';

  constructor(readonly options: Record<string, unknown>) {}
}

function loadWorkerSource(): string {
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'cacic-public-worker.js'), 'utf8');
}

function createWorkerHarness({
  trustedTypes = false,
  active = false,
}: { trustedTypes?: boolean; active?: boolean } = {}): WorkerHarness {
  const listeners: WorkerListenerMap = {
    install: [],
    activate: [],
    message: [],
    notificationclick: [],
  };
  const routes: RegisteredRoute[] = [];
  const networkFirstInstances: MockNetworkFirst[] = [];
  const staleWhileRevalidateInstances: MockStaleWhileRevalidate[] = [];
  const cacheFirstInstances: MockCacheFirst[] = [];
  const cacheExpirations: MockCacheExpiration[] = [];
  const openedCaches = new Map<string, MockCache>();
  let catchHandler: WorkerHarness['catchHandler'] = null;

  const caches = {
    match: vi.fn<(request: RequestInfo | URL) => Promise<Response | undefined>>(),
    open: vi.fn(async (cacheName: string) => {
      const existing = openedCaches.get(cacheName);
      if (existing) {
        return existing;
      }

      const cache: MockCache = {
        keys: vi.fn<() => Promise<Request[]>>(async () => []),
        match: vi.fn<(request: Request) => Promise<Response | undefined>>(async () => undefined),
        put: vi.fn<(request: Request, response: Response) => Promise<void>>(async () => undefined),
        delete: vi.fn<(request: Request) => Promise<boolean>>(async () => true),
      };
      openedCaches.set(cacheName, cache);
      return cache;
    }),
  };

  const matchPrecache = vi.fn<(url: string) => Promise<Response | undefined>>();
  class MockPrecacheRoute {}
  let reportPrecacheProgress!: WorkerHarness['reportPrecacheProgress'];
  const workbox = {
    setConfig: vi.fn(),
    core: {
      setCacheNameDetails: vi.fn(),
      clientsClaim: vi.fn(),
    },
    precaching: {
      PrecacheController: class {
        readonly precache = vi.fn();
        readonly matchPrecache = matchPrecache;
        readonly getURLsToCacheKeys = () =>
          new Map([
            ['first', 'first'],
            ['second', 'second'],
          ]);

        constructor({ plugins }: { plugins: Array<{ handlerDidComplete: typeof reportPrecacheProgress }> }) {
          reportPrecacheProgress = plugins[0].handlerDidComplete;
        }
      },
      PrecacheRoute: MockPrecacheRoute,
      cleanupOutdatedCaches: vi.fn(),
      matchPrecache,
    },
    strategies: {
      NetworkOnly: MockNetworkOnly,
      NetworkFirst: class extends MockNetworkFirst {
        constructor(options: Record<string, unknown>) {
          super(options);
          networkFirstInstances.push(this);
        }
      },
      StaleWhileRevalidate: class extends MockStaleWhileRevalidate {
        constructor(options: Record<string, unknown>) {
          super(options);
          staleWhileRevalidateInstances.push(this);
        }
      },
      CacheFirst: class extends MockCacheFirst {
        constructor(options: Record<string, unknown>) {
          super(options);
          cacheFirstInstances.push(this);
        }
      },
    },
    expiration: {
      ExpirationPlugin: class {
        constructor(readonly options: Record<string, unknown>) {}
      },
      CacheExpiration: class implements MockCacheExpiration {
        readonly updateTimestamp = vi.fn<(url: string) => Promise<void>>(async () => undefined);

        constructor(
          readonly cacheName: string,
          readonly config: Record<string, unknown>,
        ) {
          cacheExpirations.push(this);
        }
      },
    },
    cacheableResponse: {
      CacheableResponsePlugin: class {
        constructor(readonly options: Record<string, unknown>) {}
      },
    },
    routing: {
      registerRoute: vi.fn((matcher: RouteMatcher | MockPrecacheRoute, handler?: RouteHandler, method?: string) => {
        if (typeof matcher === 'function' && handler) {
          routes.push({ matcher, handler, method });
        }
      }),
      setCatchHandler: vi.fn((handler: WorkerHarness['catchHandler']) => {
        catchHandler = handler;
      }),
    },
  };

  const createPolicy = vi.fn((_: string, rules: { createScriptURL(value: string): string }) => {
    return {
      createScriptURL: vi.fn((value: string) => rules.createScriptURL(value)),
    };
  });
  const workerGlobal = {
    __WB_MANIFEST: [],
    location: new URL('https://eventos.example/app/cacic-public-worker.js'),
    registration: {
      scope: 'https://eventos.example/app/',
      active: active ? {} : null,
    },
    clients: {
      get: vi.fn(),
      matchAll: vi.fn<WorkerHarness['clients']['matchAll']>(async () => []),
      openWindow: vi.fn(),
    },
    skipWaiting: vi.fn(async () => undefined),
    crypto: {
      getRandomValues: (bytes: Uint8Array) => {
        bytes.fill(1);
        return bytes;
      },
    },
    addEventListener: vi.fn((type: keyof WorkerListenerMap, listener: never) => {
      listeners[type].push(listener);
    }),
  };
  if (trustedTypes) {
    Object.assign(workerGlobal, { trustedTypes: { createPolicy } });
  }
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>();
  const importScripts = vi.fn(() => {
    Object.assign(workerGlobal, {
      CspNonce: {
        createCspNonce: () => btoa(String.fromCharCode(...new Uint8Array(16).fill(1))),
        applyCspNonceToHtml: (html: string, nonce: string) =>
          html
            .replace(
              /<app-root\b([^>]*)>/i,
              (_match, attributes: string) =>
                `<app-root${attributes.replace(/\sngcspnonce\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')} ngCspNonce="${nonce}">`,
            )
            .replace(
              /<(script|style)\b([^>]*)>/gi,
              (_match, tagName: string, attributes: string) =>
                `<${tagName}${attributes.replace(/\snonce\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')} nonce="${nonce}">`,
            ),
      },
    });
  });

  const evaluate = new Function(
    'self',
    'workbox',
    'caches',
    'importScripts',
    'Response',
    'Request',
    'fetch',
    loadWorkerSource(),
  );

  evaluate(workerGlobal, workbox, caches, importScripts, Response, Request, fetchMock);

  return {
    listeners,
    routes,
    get catchHandler() {
      return catchHandler;
    },
    networkFirstInstances,
    staleWhileRevalidateInstances,
    cacheFirstInstances,
    cacheExpirations,
    fetchMock,
    caches,
    openedCaches,
    workbox,
    clients: workerGlobal.clients,
    reportPrecacheProgress,
    importScripts,
    createPolicy,
  };
}

function requestContext(
  url: string,
  request: Partial<Pick<Request, 'destination' | 'method' | 'mode'>> = {},
): { request: Pick<Request, 'destination' | 'method' | 'mode'>; url: URL } {
  const defaultRequest: Pick<Request, 'destination' | 'method' | 'mode'> = {
    destination: '',
    method: 'GET',
    mode: 'same-origin',
  };

  return {
    url: new URL(url, 'https://eventos.example'),
    request: {
      ...defaultRequest,
      ...request,
    },
  };
}

async function dispatchMessage(harness: WorkerHarness, event: Omit<WorkerMessageEvent, 'waitUntil'>): Promise<void> {
  const pending: Array<Promise<unknown>> = [];
  harness.listeners.message[0]({
    ...event,
    waitUntil: (promise) => {
      pending.push(promise);
    },
  });

  await Promise.all(pending);
}

async function dispatchActivate(harness: WorkerHarness): Promise<void> {
  const pending: Array<Promise<unknown>> = [];
  harness.listeners.activate[0]({
    waitUntil: (promise) => {
      pending.push(promise);
    },
  });

  await Promise.all(pending);
}

describe('cacic-public-worker', () => {
  it('reports completed precache entries to in-scope tabs during an update', async () => {
    const harness = createWorkerHarness({ active: true });
    const appTab = { url: 'https://eventos.example/app/events', postMessage: vi.fn() };
    const otherTab = { url: 'https://eventos.example/admin/', postMessage: vi.fn() };
    harness.clients.matchAll.mockResolvedValue([appTab, otherTab]);
    const response = new Response('asset');

    await harness.reportPrecacheProgress({ event: { type: 'fetch' }, response });
    await harness.reportPrecacheProgress({ event: { type: 'install' }, error: new Error('failed') });
    await harness.reportPrecacheProgress({ event: { type: 'install' }, response });
    await harness.reportPrecacheProgress({ event: { type: 'install' }, response });

    expect(appTab.postMessage.mock.calls).toEqual([
      [{ type: 'PRECACHE_PROGRESS', completed: 1, total: 2 }],
      [{ type: 'PRECACHE_PROGRESS', completed: 2, total: 2 }],
    ]);
    expect(otherTab.postMessage).not.toHaveBeenCalled();
  });

  it('skips progress reports for first installs and tolerates client messaging failures', async () => {
    const firstInstall = createWorkerHarness();
    const install = { event: { type: 'install' }, response: new Response('asset') };
    await firstInstall.reportPrecacheProgress(install);
    expect(firstInstall.clients.matchAll).not.toHaveBeenCalled();

    const update = createWorkerHarness({ active: true });
    update.clients.matchAll.mockRejectedValue(new Error('client lookup failed'));
    await expect(update.reportPrecacheProgress(install)).resolves.toBeUndefined();
  });

  it('keeps sending progress when an earlier tab cannot receive messages', async () => {
    const harness = createWorkerHarness({ active: true });
    const closedTab = {
      url: 'https://eventos.example/app/closed',
      postMessage: vi.fn(() => {
        throw new Error('Tab closed');
      }),
    };
    const openTab = { url: 'https://eventos.example/app/events', postMessage: vi.fn() };
    harness.clients.matchAll.mockResolvedValue([closedTab, openTab]);

    const install = { event: { type: 'install' }, response: new Response('asset') };
    await harness.reportPrecacheProgress(install);
    await harness.reportPrecacheProgress(install);

    expect(closedTab.postMessage).toHaveBeenCalledTimes(2);
    expect(openTab.postMessage.mock.calls).toEqual([
      [{ type: 'PRECACHE_PROGRESS', completed: 1, total: 2 }],
      [{ type: 'PRECACHE_PROGRESS', completed: 2, total: 2 }],
    ]);
  });

  it('loads worker dependencies without requiring Trusted Types support in service workers', () => {
    const harness = createWorkerHarness({ trustedTypes: true });

    expect(harness.createPolicy).not.toHaveBeenCalled();
    expect(harness.importScripts).toHaveBeenNthCalledWith(1, './novu-push-handler.js');
    expect(harness.importScripts).toHaveBeenNthCalledWith(
      2,
      './__WORKBOX_LIBRARY_DIRECTORY__/workbox-sw.js',
      './csp-nonce.js',
    );
  });

  it('registers the expected runtime routes for private traffic and offline navigations', () => {
    const harness = createWorkerHarness();

    const authGetRoute = harness.routes.find(
      (route) => route.method === 'GET' && route.matcher(requestContext('/api/auth/me')),
    );
    const graphqlPostRoute = harness.routes.find(
      (route) => route.method === 'POST' && route.matcher(requestContext('/api/graphql')),
    );
    const certificateRoute = harness.routes.find((route) =>
      route.matcher(requestContext('/api/current-user/certificates/event.pdf')),
    );
    const navigationRoute = harness.routes.find((route) =>
      route.matcher(requestContext('/app/major-event', { mode: 'navigate' })),
    );

    expect(authGetRoute?.handler).toBeInstanceOf(MockNetworkOnly);
    expect(graphqlPostRoute?.handler).toBeInstanceOf(MockNetworkOnly);
    expect(certificateRoute?.handler).toBeInstanceOf(MockNetworkOnly);
    expect(navigationRoute).toBeDefined();
    expect(navigationRoute?.matcher(requestContext('/api/graphql', { mode: 'navigate' }))).toBe(false);
    expect(navigationRoute?.matcher(requestContext('/api/auth/login', { mode: 'navigate' }))).toBe(false);
  });

  it('caches Google profile pictures briefly with background revalidation', () => {
    const harness = createWorkerHarness();

    const profileRoute = harness.routes.find((route) =>
      route.matcher(
        requestContext('https://lh3.googleusercontent.com/a/ACg8ocK=s512-c', {
          destination: 'image',
        }),
      ),
    );

    expect(profileRoute?.handler).toBeInstanceOf(MockStaleWhileRevalidate);
    expect(profileRoute?.matcher(requestContext('https://lh3.googleusercontent.com/not-a-profile.jpg'))).toBe(false);
    const profileHandler = profileRoute?.handler as unknown as MockStaleWhileRevalidate;
    expect(profileHandler.options).toMatchObject({
      cacheName: 'google-profile-pictures',
    });
    expect((profileHandler.options['plugins'] as Array<{ options?: unknown }>)[1].options).toMatchObject({
      maxEntries: 80,
      maxAgeSeconds: 60 * 60 * 24,
      purgeOnQuotaError: true,
    });
  });

  it('caches maintained Twemoji SVG assets for one year', () => {
    const harness = createWorkerHarness();

    const twemojiRoute = harness.routes.find((route) =>
      route.matcher(
        requestContext('https://cdn.jsdelivr.net/gh/jdecked/twemoji@latest/assets/svg/1f389.svg', {
          destination: 'image',
        }),
      ),
    );

    expect(twemojiRoute?.handler).toBeInstanceOf(MockCacheFirst);
    expect(
      twemojiRoute?.matcher(requestContext('https://cdn.jsdelivr.net/gh/jdecked/twemoji@latest/assets/png/1f389.png')),
    ).toBe(false);
    expect(
      twemojiRoute?.matcher(
        requestContext('https://cdn.jsdelivr.net/gh/twitter/twemoji@latest/assets/svg/1f389.svg', {
          destination: 'image',
        }),
      ),
    ).toBe(false);
    const twemojiHandler = twemojiRoute?.handler as unknown as MockCacheFirst;
    expect(twemojiHandler.options).toMatchObject({
      cacheName: 'twemoji-svg',
    });
    expect((twemojiHandler.options['plugins'] as Array<{ options?: unknown }>)[1].options).toMatchObject({
      maxEntries: 512,
      maxAgeSeconds: 60 * 60 * 24 * 365,
      purgeOnQuotaError: true,
    });
  });

  it('caches only viewed OpenStreetMap tiles with bounded background revalidation', async () => {
    const harness = createWorkerHarness();

    const tileRoute = harness.routes.find((route) =>
      route.matcher(
        requestContext('https://tile.openstreetmap.org/16/23456/34567.png', {
          destination: 'image',
        }),
      ),
    );

    expect(tileRoute?.handler).toBeInstanceOf(MockStaleWhileRevalidate);
    expect(tileRoute?.matcher(requestContext('https://tile.openstreetmap.org/styles/current.json'))).toBe(false);
    expect(tileRoute?.matcher(requestContext('https://tiles.example.org/16/23456/34567.png'))).toBe(false);
    const tileHandler = tileRoute?.handler as unknown as MockStaleWhileRevalidate;
    expect(tileHandler.options).toMatchObject({ cacheName: 'openstreetmap-tiles' });
    expect((tileHandler.options['plugins'] as Array<{ options?: unknown }>)[1].options).toMatchObject({
      maxEntries: 200,
      maxAgeSeconds: 60 * 60 * 24 * 7,
      purgeOnQuotaError: true,
    });

    const cachePlugin = (
      tileHandler.options['plugins'] as Array<{
        cacheWillUpdate?: (context: { response: Response }) => Promise<Response | null>;
      }>
    )[0];
    const blockedResponse = new Response('blocked', {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'X-Blocked': 'Access denied',
      },
    });
    await expect(cachePlugin.cacheWillUpdate?.({ response: blockedResponse })).resolves.toBeNull();
  });

  it('warms validated map tiles into the shared runtime cache', async () => {
    const harness = createWorkerHarness();
    const replies: unknown[] = [];
    const urls = [
      'https://tile.openstreetmap.org/16/23456/34567.png',
      'https://tile.openstreetmap.org/18/93824/138268.png',
    ];
    harness.fetchMock.mockResolvedValue(
      new Response('tile', {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      }),
    );

    await dispatchMessage(harness, {
      data: { type: 'CACHE_MAP_TILES', urls },
      ports: [{ postMessage: (message) => replies.push(message) }],
      source: { url: 'https://eventos.example/app/map' },
    });

    expect(replies).toEqual([{ type: 'CACHE_MAP_TILES_RESULT', ok: true }]);
    expect(harness.fetchMock).toHaveBeenCalledTimes(2);
    expect(harness.fetchMock.mock.calls.map(([request]) => [request.referrer, request.referrerPolicy])).toEqual([
      ['https://eventos.example/app/map', 'strict-origin-when-cross-origin'],
      ['https://eventos.example/app/map', 'strict-origin-when-cross-origin'],
    ]);
    expect(harness.caches.open).toHaveBeenCalledWith('openstreetmap-tiles');
    expect(harness.openedCaches.get('openstreetmap-tiles')?.put).toHaveBeenCalledTimes(2);
    expect(harness.cacheExpirations).toHaveLength(2);
    expect(harness.cacheExpirations.every(({ cacheName }) => cacheName === 'openstreetmap-tiles')).toBe(true);
    expect(harness.cacheExpirations.every(({ updateTimestamp }) => updateTimestamp.mock.calls.length === 1)).toBe(true);
  });

  it('does not cache blocked OpenStreetMap responses that return HTTP 200', async () => {
    const harness = createWorkerHarness();
    const replies: unknown[] = [];
    harness.fetchMock.mockResolvedValue(
      new Response('blocked', {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'X-Blocked': 'Access denied',
        },
      }),
    );

    await dispatchMessage(harness, {
      data: {
        type: 'CACHE_MAP_TILES',
        urls: ['https://tile.openstreetmap.org/16/23456/34567.png'],
      },
      ports: [{ postMessage: (message) => replies.push(message) }],
    });

    expect(replies).toEqual([{ type: 'CACHE_MAP_TILES_RESULT', ok: false }]);
    expect(harness.caches.open).not.toHaveBeenCalled();
  });

  it('removes previously cached blocked OpenStreetMap responses during activation', async () => {
    const harness = createWorkerHarness();
    const cache = await harness.caches.open('openstreetmap-tiles');
    const request = new Request('https://tile.openstreetmap.org/16/23456/34567.png');
    cache.keys.mockResolvedValue([request]);
    cache.match.mockResolvedValue(
      new Response('blocked', {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'X-Blocked': 'Access denied',
        },
      }),
    );

    await dispatchActivate(harness);

    expect(cache.delete).toHaveBeenCalledWith(request);
  });

  it.each([
    ['untrusted origin', ['https://tiles.example.org/16/23456/34567.png']],
    ['invalid URL', ['not a URL']],
    ['oversized batch', Array.from({ length: 21 }, (_, index) => `https://tile.openstreetmap.org/16/${index}/1.png`)],
  ])('rejects an %s map tile warmup batch', async (_case, urls) => {
    const harness = createWorkerHarness();
    const replies: unknown[] = [];

    await dispatchMessage(harness, {
      data: { type: 'CACHE_MAP_TILES', urls },
      ports: [{ postMessage: (message) => replies.push(message) }],
    });

    expect(replies).toEqual([{ type: 'CACHE_MAP_TILES_RESULT', ok: false }]);
    expect(harness.fetchMock).not.toHaveBeenCalled();
    expect(harness.caches.open).not.toHaveBeenCalled();
  });

  it('returns the precached CSR shell when an offline navigation misses the network', async () => {
    const harness = createWorkerHarness();
    const navigationRoute = harness.routes.find((route) =>
      route.matcher(requestContext('/app/about', { mode: 'navigate' })),
    );
    const ssrStrategy = harness.networkFirstInstances[0];

    ssrStrategy.handle.mockRejectedValueOnce(new Error('offline'));
    harness.workbox.precaching.matchPrecache.mockResolvedValueOnce(new Response('csr-shell'));

    expect(typeof navigationRoute?.handler).toBe('function');
    const response = await (navigationRoute?.handler as (options: unknown) => Promise<Response>)(
      requestContext('/app/about', { mode: 'navigate' }),
    );

    await expect(response.text()).resolves.toBe('csr-shell');
    expect(harness.workbox.precaching.matchPrecache).toHaveBeenCalledWith('/app/index.csr.html');
  });

  it('uses the CSR shell from Cache Storage if Workbox precache lookup misses', async () => {
    const harness = createWorkerHarness();
    const navigationRoute = harness.routes.find((route) =>
      route.matcher(requestContext('/app/about', { mode: 'navigate' })),
    );

    harness.networkFirstInstances[0].handle.mockRejectedValueOnce(new Error('offline'));
    harness.workbox.precaching.matchPrecache.mockResolvedValueOnce(undefined);
    harness.caches.match.mockResolvedValueOnce(new Response('cached-shell'));

    expect(typeof navigationRoute?.handler).toBe('function');
    const response = await (navigationRoute?.handler as (options: unknown) => Promise<Response>)(
      requestContext('/app/about', { mode: 'navigate' }),
    );

    await expect(response.text()).resolves.toBe('cached-shell');
    expect(harness.caches.match).toHaveBeenCalledWith('/app/index.csr.html');
  });

  it('rotates the cached shell nonce before returning it offline', async () => {
    const harness = createWorkerHarness();
    const navigationRoute = harness.routes.find((route) =>
      route.matcher(requestContext('/app/about', { mode: 'navigate' })),
    );

    harness.networkFirstInstances[0].handle.mockRejectedValueOnce(new Error('offline'));
    harness.workbox.precaching.matchPrecache.mockResolvedValueOnce(
      new Response('<app-root ngCspNonce="stale"></app-root><script src="main.js"></script><style>body {}</style>', {
        headers: {
          'Content-Security-Policy': "script-src 'nonce-stale'; style-src 'nonce-stale'",
        },
      }),
    );

    const response = await (navigationRoute?.handler as (options: unknown) => Promise<Response>)(
      requestContext('/app/about', { mode: 'navigate' }),
    );

    const nonce = 'AQEBAQEBAQEBAQEBAQEBAQ==';
    await expect(response.text()).resolves.toBe(
      `<app-root ngCspNonce="${nonce}"></app-root><script src="main.js" nonce="${nonce}"></script><style nonce="${nonce}">body {}</style>`,
    );
    expect(response.headers.get('Content-Security-Policy')).toBe(
      `script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'`,
    );
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('reports scanner-cache success only after every requested URL is cached', async () => {
    const harness = createWorkerHarness();
    const replies: unknown[] = [];
    const sameOriginUrl = 'https://eventos.example/app/attendance/collect/evento-1';
    const wasmUrl = 'https://cdn.jsdelivr.net/npm/zxing-wasm@3.1.0/dist/full/zxing_full.wasm';

    harness.fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));

    await dispatchMessage(harness, {
      data: {
        type: 'CACHE_ATTENDANCE_SCANNER',
        urls: [sameOriginUrl, wasmUrl],
      },
      ports: [{ postMessage: (message) => replies.push(message) }],
    });

    expect(replies).toEqual([{ type: 'CACHE_ATTENDANCE_SCANNER_RESULT', ok: true }]);
    expect(harness.caches.open).toHaveBeenCalledWith('ssr-html');
    expect(harness.caches.open).toHaveBeenCalledWith('zxing-wasm');
    expect(harness.openedCaches.get('ssr-html')?.put).toHaveBeenCalledWith(expect.any(Request), expect.any(Response));
    expect(harness.openedCaches.get('zxing-wasm')?.put).toHaveBeenCalledWith(expect.any(Request), expect.any(Response));
    expect(harness.cacheExpirations).toHaveLength(1);
    expect(harness.cacheExpirations[0].cacheName).toBe('zxing-wasm');
    expect(harness.cacheExpirations[0].updateTimestamp).toHaveBeenCalledWith(wasmUrl);
  });

  it('rejects private scanner-cache responses and reports failure to the client', async () => {
    const harness = createWorkerHarness();
    const replies: unknown[] = [];

    harness.fetchMock.mockResolvedValue(
      new Response('private', {
        status: 200,
        headers: {
          'Cache-Control': 'private, max-age=0',
        },
      }),
    );

    await dispatchMessage(harness, {
      data: {
        type: 'CACHE_ATTENDANCE_SCANNER',
        urls: ['https://eventos.example/app/attendance/collect/evento-privado'],
      },
      ports: [{ postMessage: (message) => replies.push(message) }],
    });

    expect(replies).toEqual([{ type: 'CACHE_ATTENDANCE_SCANNER_RESULT', ok: false }]);
    expect(harness.caches.open).not.toHaveBeenCalled();
  });

  it('rejects untrusted cross-origin scanner-cache URLs', async () => {
    const harness = createWorkerHarness();
    const replies: unknown[] = [];

    await dispatchMessage(harness, {
      data: {
        type: 'CACHE_ATTENDANCE_SCANNER',
        urls: ['https://example.invalid/not-allowed.js'],
      },
      ports: [{ postMessage: (message) => replies.push(message) }],
    });

    expect(replies).toEqual([{ type: 'CACHE_ATTENDANCE_SCANNER_RESULT', ok: false }]);
    expect(harness.fetchMock).not.toHaveBeenCalled();
    expect(harness.caches.open).not.toHaveBeenCalled();
  });
});
