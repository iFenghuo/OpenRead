// Local-only production smoke test. Miniflare creates fresh R2 state; nothing
// here uses Cloudflare credentials, a developer's data, or the production URL.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openReadSourceUrl } from '../cloudflare/openread-source.mjs';

const app = resolve('apps/readest-app');
const fromApp = createRequire(join(app, 'package.json'));
const fromWrangler = createRequire(fromApp.resolve('wrangler/package.json'));
const { chromium } = fromApp('@playwright/test');
const { Miniflare } = fromWrangler('miniflare');
// Ask the pinned Wrangler to parse its own config without starting Wrangler dev.
process.env.WRANGLER_LOG_PATH = join(tmpdir(), `openread-wrangler-${process.pid}.log`);
const { unstable_readConfig } = fromApp('wrangler');
const config = unstable_readConfig({ config: resolve('wrangler.toml') });
const key = randomBytes(24).toString('hex');
assert.equal(config.assets?.run_worker_first, true);
assert.equal(config.assets?.binding, 'ASSETS');
assert.deepEqual(config.r2_buckets?.map(({ binding }) => binding), ['BUCKET']);

const worker = new Miniflare({
  host: '127.0.0.1',
  port: 0,
  modules: true,
  modulesRoot: resolve('.'),
  modulesRules: [{ type: 'ESModule', include: ['**/*.js'] }],
  scriptPath: resolve(config.main),
  // The checked-in Wrangler dependency pins this older local workerd date.
  // The release configuration stays unchanged and is not used for this test.
  compatibilityDate: '2026-05-07',
  bindings: { OPENREAD_SITE_KEY: key },
  r2Buckets: ['BUCKET'],
  ratelimits: Object.fromEntries(config.ratelimits.map(({ name, simple }) => [name, { simple }])),
  assets: {
    binding: config.assets.binding,
    directory: resolve(config.assets.directory),
    routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
    assetConfig: { html_handling: config.assets.html_handling },
  },
});
let browser;
let workerDisposed = false;
try {
  const origin = (await worker.ready).origin;
  const executablePath = process.env.OPENREAD_TEST_CHROMIUM;
  browser = await chromium.launch(executablePath ? { executablePath } : {});
  const context = await browser.newContext({ locale: 'en-US' });
  await context.route(
    (url) => ['http:', 'https:'].includes(url.protocol) && url.origin !== origin,
    (route) => route.abort('blockedbyclient'),
  );
  const page = await context.newPage();
  await page.goto(origin + '/#key=' + key, { waitUntil: 'commit' });
  await page.getByText('Start your library', { exact: true }).first().waitFor();
  assert.equal(new URL(page.url()).hash, '');
  await page.waitForFunction(
    () => navigator.serviceWorker.controller?.state === 'activated',
    null,
    { timeout: 150_000 },
  );
  await page.waitForFunction(
    async () => (await caches.match(location.origin + '/library', { cacheName: 'pages' }))?.redirected === false,
    null,
    { timeout: 20_000 },
  );
  const statuses = await page.evaluate(async () => {
    const path = '/api/openread/files/Readest/books/test/config.json';
    const put = () =>
      fetch(path, {
        method: 'PUT',
        headers: { 'If-None-Match': '*' },
        body: new Blob([' '.repeat(5242881)]),
      });
    return [(await put()).status, (await put()).status, (await (await fetch(path)).blob()).size];
  });
  assert.deepEqual(statuses, [201, 412, 5242881]);

  await worker.dispose();
  workerDisposed = true;
  await context.setOffline(true);
  const offline = await context.newPage();
  const response = await offline.goto(origin + '/library/', { waitUntil: 'commit' });
  assert.ok(response?.ok() && response.fromServiceWorker());
  await offline.getByText('Start your library', { exact: true }).first().waitFor();
  await offline.getByRole('button', { name: 'Settings Menu', exact: true }).click();
  await offline.getByText('About', { exact: true }).click();
  const about = offline.locator('#about_window');
  const source = about.getByRole('link', { name: 'Get source code for this deployment' });
  await source.waitFor();
  assert.equal(await source.getAttribute('href'), openReadSourceUrl(app));
  assert.equal(await about.getByText(/^Version \d/).count(), 0);
  assert.equal(await about.getByRole('button', { name: 'Check Update' }).count(), 0);
  console.log('OpenRead passed unlock, large conditional R2 writes, offline reload, and commit-only About.');
} catch (error) {
  console.error(String(error?.stack ?? error).replaceAll(key, '[redacted]'));
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (!workerDisposed) await worker.dispose();
}
