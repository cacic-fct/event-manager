// Run after bunx nx build public. Compare the production fast path with Angular's own responses.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createServer, get } from 'node:http';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';
import { test } from 'node:test';
import manifest from '../dist/apps/public/server/angular-app-manifest.mjs';

async function listen(handler, context) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(() => server.close());
  return server.address().port;
}

function request(port, path, headers = {}, signal = undefined) {
  return new Promise((resolve, reject) => {
    const options = { host: '127.0.0.1', port, path, headers: { host: 'eventos.cacic.com.br', ...headers }, signal };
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
  const legacy = await request(port, '/favicon.ico', { host: 'fctapp.cacic.com.br' });
  assert.equal(legacy.status, 301);
  assert.equal(legacy.headers.location, 'https://eventos.cacic.com.br/app/');
  assert.equal(loaded, false);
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

test('Angular middleware delegates requests skipped by SSR', async (context) => {
  const { reqHandler } = await import('../dist/apps/public/server/server.mjs');
  const port = await listen((req, res) => {
    reqHandler(req, res, (error) => {
      res.statusCode = error ? 500 : 204;
      res.end();
    }).catch(() => {
      res.statusCode = 500;
      res.end();
    });
  }, context);

  assert.equal((await request(port, '/.well-known/appspecific/com.chrome.devtools.json')).status, 204);
});

test('explicit index routes reuse the built shells across requests', async (context) => {
  const readFile = fs.readFile;
  const shellReads = [];
  context.mock.method(fs, 'readFile', (file, ...args) => {
    if (typeof file === 'string' && /\/browser\/index(?:\.csr)?\.html$/.test(file)) shellReads.push(basename(file));
    return readFile(file, ...args);
  });
  syncBuiltinESMExports();
  context.after(() => {
    context.mock.restoreAll();
    syncBuiltinESMExports();
  });

  const { reqHandler } = await import('../dist/apps/public/server/runtime.mjs?shell-reads');
  const port = await listen(reqHandler, context);
  for (const path of ['/app/index.html', '/app/index.csr.html']) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await request(port, path);
      assert.equal(response.status, 200, path);
      assert.match(response.body, /ngCspNonce="NONCE"/);
    }
  }
  assert.deepEqual(shellReads.sort(), ['index.csr.html', 'index.html']);
});

test('an unavailable shell recovers independently of the other shell', async (context) => {
  const readFile = fs.readFile;
  const csrRead = Promise.withResolvers();
  let indexReads = 0;
  context.mock.method(fs, 'readFile', async (file, ...args) => {
    if (typeof file === 'string' && file.endsWith('/browser/index.csr.html')) await csrRead.promise;
    if (typeof file === 'string' && file.endsWith('/browser/index.html') && ++indexReads === 1) {
      throw new Error('Fixture shell temporarily unavailable');
    }
    return readFile(file, ...args);
  });
  syncBuiltinESMExports();
  context.after(() => {
    csrRead.resolve();
    context.mock.restoreAll();
    syncBuiltinESMExports();
  });

  const { reqHandler } = await import('../dist/apps/public/server/runtime.mjs?shell-recovery');
  const port = await listen(reqHandler, context);
  const response = await request(port, '/app/index.html', {}, AbortSignal.timeout(5000));
  assert.equal(response.status, 200);
  assert.match(response.body, /ngCspNonce="NONCE"/);
  assert.equal(indexReads, 2);

  csrRead.resolve();
  assert.equal((await request(port, '/app/index.csr.html')).status, 200);
});
