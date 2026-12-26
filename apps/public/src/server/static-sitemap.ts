import { collectPaths } from '@cacic-fct/shared-angular';
import { appRoutes } from '../app/app.routes';
import { shouldNoindexPublicPath } from '../app/search-indexing';
import { buildStaticSitemap } from '../server';

export function generateStaticSitemap(): string {
  const routes = Array.from(new Set(collectPaths(appRoutes)))
    .map((route) => (route.startsWith('/') ? route : `/${route}`))
    .filter((route) => !route.includes(':') && !shouldNoindexPublicPath(route));

  return buildStaticSitemap(routes);
}
