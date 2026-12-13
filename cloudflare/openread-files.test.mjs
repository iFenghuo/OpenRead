import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Miniflare } = createRequire(require.resolve('../apps/readest-app/node_modules/wrangler/package.json'))('miniflare');
import worker from '../cf-worker.js';

test('private R2 routes store books, restore progress and reject stale or unauthenticated writes', async (t) => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default {fetch() { return new Response("test") }}',
    r2Buckets: ['BUCKET'],
  });
  t.after(() => mf.dispose());
  const BUCKET = await mf.getR2Bucket('BUCKET');
  const issuer = 'https://openread-test.cloudflareaccess.com';
  const env = { BUCKET, OPENREAD_ACCESS_ISSUER: issuer, OPENREAD_ACCESS_AUD: 'test-audience' };
  const algorithm = {
    name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256',
  };
  const { privateKey, publicKey } = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const key = { ...await crypto.subtle.exportKey('jwk', publicKey), kid: 'test-rsa' };
  const makeToken = async (fields = {}) => {
    const encode = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
    const bare = [
      encode({ alg: 'RS256', kid: key.kid }),
      encode({
        iss: issuer, aud: [env.OPENREAD_ACCESS_AUD], exp: Math.floor(Date.now() / 1000) + 600,
        sub: 'test-sub', email: 'reader@example.com', type: 'app', ...fields,
      }),
    ].join('.');
    const signature = await crypto.subtle.sign(algorithm.name, privateKey, new TextEncoder().encode(bare));
    return bare + '.' + Buffer.from(signature).toString('base64url');
  };
  const token = await makeToken();
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, issuer + '/cdn-cgi/access/certs');
    return Response.json({ keys: [key] });
  });
  const fetchWorker = (path, init = {}, current = token, config = env) => {
    const headers = new Headers(init.headers);
    if (current) headers.set('Cf-Access-Jwt-Assertion', current);
    return worker.fetch(new Request(new URL(path, 'https://openread.example'), { ...init, headers }), config);
  };
  const book = '/api/openread/files/Readest/books/test/%E6%B5%8B%E8%AF%95.epub';
  const progress = '/api/openread/files/Readest/books/test/config.json';
  const noAuth = await fetchWorker(book, { method: 'PUT', body: 'blocked' }, '');
  assert.equal(noAuth.status, 401);
  assert.equal(await BUCKET.head('Readest/books/test/测试.epub'), null);
  assert.equal((await fetchWorker(book, {}, token, { BUCKET })).status, 503);
  assert.equal((await fetchWorker(book, {}, await makeToken({ aud: ['other'] }))).status, 401);
  assert.equal((await fetchWorker(book, {}, await makeToken({ exp: 100 }))).status, 401);
  assert.equal((await fetchWorker(book, { headers: { Origin: 'https://foreign.example' } })).status, 403);

  // Simulate two independent clients reading/writing the same private shelf.
  assert.equal((await fetchWorker(book, { method: 'PUT', body: 'synthetic book' })).status, 201);
  const onOtherDevice = await fetchWorker(book, {}, await makeToken({ sub: 'second-client' }));
  assert.equal(onOtherDevice.status, 200);
  assert.equal(await onOtherDevice.text(), 'synthetic book');
  assert.equal(onOtherDevice.headers.get('Cache-Control'), 'private, no-store');
  const listing = await (await fetchWorker('/api/openread/files/Readest/books/test?list')).json();
  assert.equal(listing[0].name, '测试.epub');

  assert.equal((await fetchWorker(progress, { method: 'PUT', body: '{"chapter":1}' })).status, 428);
  assert.equal((await fetchWorker(progress, {
    method: 'PUT', body: '{"chapter":1}', headers: { 'If-None-Match': '*' },
  })).status, 201);
  const first = await fetchWorker(progress);
  const version = first.headers.get('ETag');
  assert.ok(version);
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
