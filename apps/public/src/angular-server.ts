import {
  AngularNodeAppEngine,
  createNodeRequestHandler,
  isMainModule,
  writeResponseToNodeResponse,
} from '@angular/ssr/node';
import type { IncomingMessage, ServerResponse } from 'node:http';

type StandaloneMiddleware = (req: IncomingMessage, res: ServerResponse, next?: (error?: unknown) => void) => void;

export const angularApp = new AngularNodeAppEngine({
  allowedHosts: ['eventos.cacic.com.br'],
  trustProxyHeaders: [
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-forwarded-server',
    'x-forwarded-for',
    'x-forwarded-port',
  ],
});

export async function staticSitemap(): Promise<string> {
  const { generateStaticSitemap } = await import('./server/static-sitemap');
  return generateStaticSitemap();
}

// The production runtime only needs angularApp. Load Express here for the CLI and standalone SSR.
async function createStandaloneApp() {
  const { createPublicApp } = await import('./server');
  return createPublicApp(angularApp, staticSitemap, writeResponseToNodeResponse);
}

let standalone: ReturnType<typeof createStandaloneApp> | undefined;
export const reqHandler = createNodeRequestHandler(async (req, res, next?) => {
  standalone ??= createStandaloneApp();
  // Express accepts a continuation at runtime for raw Node requests too.
  const app: StandaloneMiddleware = await standalone;
  app(req, res, next);
});

if (isMainModule(import.meta.url)) {
  void createStandaloneApp().then((app) => app.listen(process.env['PORT'] || 4000));
}
