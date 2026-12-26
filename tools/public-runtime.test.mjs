// Run after bunx nx build public. Compare the production fast path with Angular's own responses.
import assert from 'node:assert/strict';
import { createServer, get } from 'node:http';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import manifest from '../dist/apps/public/server/angular-app-manifest.mjs';

async function listen(handler, context) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(() => server.close());
  return server.address().port;
}

function request(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const options = { host: '127.0.0.1', port, path, headers: { host: 'eventos.cacic.com.br', ...headers } };
    get(options, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => (body += chunk));
      response.on('error', reject);
      response.on('end', () => {
        const headers = { ...response.headers };
        for (const name of ['date', 'connection', 'keep-alive', 'transfer-encoding', 'content-length']) {
          delete headers[name];
        }
        const policy = headers['content-security-policy'];
        if (policy) {
          const nonce = policy.match(/nonce-([^']+)/)[1];
          body = body.replaceAll(nonce, 'NONCE');
          headers['content-security-policy'] = policy.replaceAll(nonce, 'NONCE');
        }
        resolve({ status: response.statusCode, headers, body });
      });
    }).on('error', reject);
  });
}

test('production serves static HTML, redirects and the sitemap before loading Angular SSR', async (context) => {
  process.env.TURNSTILE_SITE_KEY = 'fixture';
  let loaded = false;
  const hooks = registerHooks({
    load(url, context, next) {
      if (url.endsWith('/server.mjs') || url.endsWith('/main.server.mjs')) loaded = true;
      return next(url, context);
    },
  });
  context.after(() => hooks.deregister());
  const runtime = await import('../dist/apps/public/server/runtime.mjs');
  const port = await listen(runtime.reqHandler, context);
  const paths = manifest.routes
    .filter((route) => route.renderMode !== 0)
    .map(({ route }) => route.replaceAll('*', 'sample') + '?q=test');
  paths.push('/app/', '/app/preferences/', '/app/map?evento=1', '/app/sitemaps/static.xml');
  const responses = new Map();
  for (const path of paths) {
    responses.set(path, await request(port, path));
    assert.equal(loaded, false, path);
  }
  const home = responses.get('/app/');
  assert.match(home.body, /ngCspNonce="NONCE"/);
  assert.match(home.body, /name="cacic-turnstile-site-key" content="fixture"/);
  assert.equal((await request(port, '/app/', { 'if-none-match': home.headers.etag })).status, 304);
  assert.equal(loaded, false);
  const error = await request(port, '/app/error/404');
  assert.equal(error.status, 404);
  assert.match(error.body, /ngCspNonce="NONCE"/);
  assert.equal(loaded, true);
  const angular = await import('../dist/apps/public/server/server.mjs');
  const reference = await listen(angular.reqHandler, context);
  for (const [path, response] of responses) {
    assert.deepEqual(response, await request(reference, path), path);
  }
});
