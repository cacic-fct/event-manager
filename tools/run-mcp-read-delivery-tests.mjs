import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Redis from 'ioredis';

const workspace = fileURLToPath(new URL('..', import.meta.url));
const name = `fct-mcp-redis-${randomUUID()}`;
let child;
let interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    interrupted = true;
    child?.kill(signal);
  });

function run(command, args, options = {}) {
  if (interrupted && !options.cleanup) throw new Error('MCP Redis checks interrupted.');
  return new Promise((resolve, reject) => {
    child = spawn(command, args, {
      cwd: workspace,
      env: options.env ?? process.env,
      stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    const current = child;
    let output = '';
    if (!options.inherit) {
      current.stdout.on('data', (chunk) => {
        output = (output + chunk).slice(-4096);
      });
      current.stderr.resume();
    }
    current.once('error', () => reject(new Error('Unable to start the MCP Redis test step.')));
    current.once('close', (code) => {
      if (child === current) child = undefined;
      if (code === 0) resolve(output.trim());
      else reject(new Error('MCP Redis test step failed.'));
    });
  });
}

let exitCode = 1;
try {
  await run('docker', [
    'run',
    '--detach',
    '--name',
    name,
    '--publish',
    '127.0.0.1::6379',
    'redis:8-alpine',
    'redis-server',
    '--save',
    '',
    '--appendonly',
    'no',
  ]);
  const published = await run('docker', ['port', name, '6379/tcp']);
  if (!/^127\.0\.0\.1:\d+$/.test(published)) throw new Error('Redis must use an isolated loopback port.');
  const url = `redis://${published}`;
  let ready = false;
  for (let attempt = 0; attempt < 40 && !ready; attempt++) {
    const redis = new Redis(url, { lazyConnect: true, connectTimeout: 500, retryStrategy: () => null });
    redis.on('error', () => undefined);
    try {
      await redis.connect();
      await redis.ping();
      ready = true;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    } finally {
      redis.disconnect();
    }
  }
  if (!ready) throw new Error('Disposable Redis did not become ready.');
  await run(
    process.execPath,
    [
      '--experimental-vm-modules',
      'node_modules/jest/bin/jest.js',
      '--config=apps/backend/jest.mcp.redis.config.mts',
      '--runInBand',
    ],
    {
      inherit: true,
      env: { ...process.env, MCP_REDIS_TEST_URL: url, MCP_REDIS_ISOLATED: '1' },
    },
  );
  exitCode = 0;
} catch (error) {
  console.error(error instanceof Error ? error.message : 'MCP Redis test setup failed.');
} finally {
  try {
    await run('docker', ['rm', '--force', '--volumes', name], { cleanup: true });
  } catch {
    console.error(`Could not remove owned test container ${name}.`);
    exitCode = 1;
  }
}
process.exitCode = exitCode;
