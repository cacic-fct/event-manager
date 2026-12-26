import { build } from 'esbuild';
import { access, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const output = 'dist/apps/public/server';
const manifest = (await import(pathToFileURL(join(output, 'angular-app-manifest.mjs')))).default;
const { staticSitemap } = await import(pathToFileURL(join(output, 'server.mjs')));
const routes = [];
for (const { route, renderMode, redirectTo, relativeRedirect, headers, status, preload } of manifest.routes) {
  if (renderMode === 0) continue;
  if (![1, 2].includes(renderMode) || !route.startsWith('/app') || route.includes('**')) {
    throw new Error(`Unsupported public route: ${route}`);
  }
  const client = renderMode === 1;
  const file = client ? 'index.csr.html' : join(route.slice(5), 'index.html');
  if (!redirectTo) await access(join(output, '../browser', file));
  const etag = !client && !redirectTo ? `"${manifest.assets[file].hash}"` : undefined;
  routes.push({
    route,
    file,
    etag,
    redirectTo,
    relativeRedirect,
    headers,
    status,
    preload: client ? preload : undefined,
  });
}

await writeFile(join(output, 'public-routes.json'), JSON.stringify({ routes, sitemap: await staticSitemap() }));
await build({
  entryPoints: ['apps/public/src/server/runtime.ts'],
  outfile: join(output, 'runtime.mjs'),
  tsconfig: 'apps/public/tsconfig.app.json',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node26',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
