import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Miniflare } = createRequire(require.resolve('../apps/readest-app/node_modules/wrangler/package.json'))('miniflare');
import { fixture, call, login, origin, secret } from './openread-auth-fixture.mjs';

test('private R2 routes store books, restore progress and reject stale or unauthenticated writes', async (t) => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default {fetch() { return new Response("test") }}',
    r2Buckets: ['BUCKET'],
  });
  t.after(() => mf.dispose());
  const BUCKET = await mf.getR2Bucket('BUCKET');
  const env = { ...fixture, BUCKET };
  const cookie = await login(env);
  const secondCookie = await login(env);
  const fetchWorker = (path, init = {}, current = cookie, config = env) => {
    const headers = new Headers(init.headers);
    if (current) headers.set('Cookie', current);
    return call(path, { ...init, headers }, config);
  };
  const book = '/api/openread/files/Readest/books/test/%E6%B5%8B%E8%AF%95.epub';
  const progress = '/api/openread/files/Readest/books/test/config.json';
  const noAuth = await fetchWorker(book, { method: 'PUT', body: 'blocked' }, '');
  assert.equal(noAuth.status, 401);
  assert.equal(await BUCKET.head('Readest/books/test/测试.epub'), null);
  assert.equal((await fetchWorker(book, {}, cookie, { BUCKET })).status, 503);
  assert.equal((await fetchWorker(book, { headers: { Origin: 'https://foreign.example' } })).status, 403);

  // Simulate two independent clients reading/writing the same private shelf.
  assert.equal((await fetchWorker(book, { method: 'PUT', body: 'synthetic book' })).status, 201);
  const onOtherDevice = await fetchWorker(book, {}, secondCookie);
  assert.equal(onOtherDevice.status, 200);
  assert.equal(await onOtherDevice.text(), 'synthetic book');
  assert.equal(onOtherDevice.headers.get('Cache-Control'), 'private, no-store');
  const conflictingBody = 'different text';
  assert.equal(conflictingBody.length, 'synthetic book'.length);
  const duplicateCreate = await fetchWorker(book, {
    method: 'PUT', body: conflictingBody, headers: { 'If-None-Match': '*' },
  }, secondCookie);
  assert.equal(duplicateCreate.status, 412);
  assert.equal(await (await fetchWorker(book)).text(), 'synthetic book');
  const listing = await (await fetchWorker('/api/openread/files/Readest/books/test?list')).json();
  assert.equal(listing[0].name, '测试.epub');

  assert.equal((await fetchWorker(progress, { method: 'PUT', body: '{"chapter":1}' })).status, 428);
  assert.equal((await fetchWorker(progress, {
    method: 'PUT', body: '{"chapter":1}', headers: { 'If-None-Match': '*' },
  })).status, 201);
  const first = await fetchWorker(progress);
  const version = first.headers.get('ETag');
  assert.ok(version);
  assert.equal(first.headers.get('X-OpenRead-Object-Version'), version);
  assert.equal(await first.text(), '{"chapter":1}');
  assert.equal((await fetchWorker(progress, {
    method: 'PUT', body: '{"chapter":2}', headers: { 'If-Match': version },
  })).status, 201);
  assert.equal((await fetchWorker(progress, {
    method: 'PUT', body: '{"chapter":0}', headers: { 'If-Match': version },
  })).status, 412);
  assert.equal(await (await fetchWorker(progress)).text(), '{"chapter":2}');

  assert.equal((await fetchWorker('/api/openread/files/_system_logs/recent.json')).status, 403);
  assert.equal((await fetchWorker('/dav/Readest/library.json')).status, 404);
  assert.equal((await fetchWorker(book, { method: 'DELETE' })).status, 405);
  assert.ok(Number((await (await fetchWorker('/api/openread/r2-usage')).json()).usedBytes) > 0);
});

test('the Worker rewrites authenticated HTML so an already-unlocked browser also clears the fragment', async (t) => {
  const mf = new Miniflare({
    modules: true,
    scriptPath: new URL('../cf-worker.js', import.meta.url).pathname,
    modulesRules: [{ type: 'ESModule', include: ['**/*.js'] }],
    bindings: { OPENREAD_SITE_KEY: secret },
    serviceBindings: {
      ASSETS: async () => new Response('<html><head><title>OpenRead</title></head><body>Library</body></html>', {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    },
  });
  t.after(() => mf.dispose());
  const Cookie = await login();
  const result = await mf.dispatchFetch(origin + '/', { headers: { Cookie } });
  assert.equal(result.status, 200);
  assert.match(await result.text(), /<head><script defer src="\/api\/openread\/unlock\.js"><\/script>/);
  assert.equal(result.headers.get('Cache-Control'), 'private, no-store');
});

test('a known-size index over 5 MiB streams into a conditional write without multipart', async () => {
  const cookie = await login();
  const body = ' '.repeat(5242881);
  let written = 0;
  const BUCKET = {
    async put(key, stream, { onlyIf }) {
      assert.equal(key, 'Readest/library.json');
      assert.equal(onlyIf.etagDoesNotMatch, '*');
      for await (const chunk of stream) written += chunk.byteLength;
      return { httpEtag: '"new"' };
    },
  };
  const response = await call('/api/openread/files/Readest/library.json', {
    method: 'PUT', headers: { Cookie: cookie, 'Content-Length': String(body.length), 'If-None-Match': '*' }, body,
  }, { ...fixture, BUCKET });
  assert.equal(response.status, 201);
  assert.equal(written, body.length);
});
