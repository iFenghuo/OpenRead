import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../cf-worker.js';
import { call, fixture as authFixture, login } from './openread-auth-fixture.mjs';
import { handleR2Usage } from './r2-usage.js';

const small = 'a'.repeat(32);
const large = 'b'.repeat(32);

const req = (options = {}) => new Request('https://openread.example/api/openread/r2-usage', options);

test('lists all completed objects across pages, without scoping to the library prefix', async () => {
  let calls = 0;
  const bucket = { list: async (opts) => {
    calls++;
    if (!opts.cursor) {
      assert.equal(opts.prefix, undefined);
      return { truncated: true, cursor: 'next', objects: [{ key: 'Readest/library.json', size: 18 }, { key: `Readest/books/${small}/a.epub`, size: 12 }] };
    }
    assert.equal(opts.cursor, 'next');
    return { truncated: false, objects: [{ key: `Readest/books/${large}/b.epub`, size: 1234 }, { key: `Readest/books/${small}/cover.png`, size: 4 }, { key: 'misc', size: 0 }] };
  }};
  const response = await handleR2Usage(req(), bucket, () => {});
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.deepEqual(await response.json(), { usedBytes: '1268', capacityLimitBytes: null, complete: true, bookBytes: {[small]:'16',[large]:'1234'} });
  assert.equal(calls, 2);
});

test('reports an empty bucket, and flags an intentionally bounded scan as partial', async () => {
  const full = await handleR2Usage(req(), { list: async () => ({ objects: [], truncated: false }) }, () => {});
  assert.equal((await full.json()).usedBytes, '0');
  let pages = 0;
  const partial = await handleR2Usage(req(), { list: async () => ({
    objects: [{ size: 2 }], cursor: String(++pages), truncated: true,
  }) }, () => {});
  assert.deepEqual(await partial.json(), { usedBytes: '100', capacityLimitBytes: null, complete: false, bookBytes: {} });
  assert.equal(pages, 50);
});

test('does not scan without credentials and returns a clean error when listing fails', async () => {
  let called = false;
  const bucket = { list: async () => { called = true; }};
  const denied = await worker.fetch(req(), { ...authFixture, BUCKET: bucket });
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('www-authenticate'), null);
  assert.equal(called, false);
  const failed = await handleR2Usage(req(), { list: async () => { throw Error('internal details'); } }, () => {});
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: 'usage_unavailable' });
});

test('the Workers host does not serve Readest account pages or hosted API paths', async () => {
  const fixture = { ...authFixture, ASSETS: { fetch: async () => new Response('local library') } };
  const Cookie = await login(fixture);
  for (const path of ['/auth/', '/user/', '/link/', '/send/', '/o/', '/opds/', '/s/', '/api/account']) {
    const response = await call(path, { headers: { Cookie } }, fixture);
    assert.equal(response.status, 404);
  }
  const response = await call('/library/', { headers: { Cookie } }, fixture);
  assert.equal(await response.text(), 'local library');
});

test('existing installations receive the OpenRead manifest at the old URL', async () => {
  const fixture = { ...authFixture, ASSETS: { fetch: async (request) => {
    assert.equal(new URL(request.url).pathname, '/openread.webmanifest');
    return Response.json({ name: 'OpenRead' });
  } } };
  const Cookie = await login(fixture);
  const response = await call('/manifest.json', { headers: { Cookie } }, fixture);
  assert.deepEqual(await response.json(), { name: 'OpenRead' });
});


test('deduplicates an overlapping page boundary without counting another key twice', async () => {
  const boundary = { key: `Readest/books/${small}/cover.png`, size: 12 };
  const bucket = { list: async ({ cursor, include }) => {
    assert.deepEqual(include, []);
    return cursor
      ? { truncated: false, objects: [boundary, { key: 'other', size: 4 }] }
      : { truncated: true, cursor: 'next', objects: [boundary] };
  }};
  const response = await handleR2Usage(req(), bucket, () => {});
  assert.deepEqual(await response.json(), {
    usedBytes: '16', capacityLimitBytes: null, complete: true, bookBytes: { [small]: '12' },
  });
});

test('rejects a repeated cursor and invalid sizes instead of reporting inflated usage', async () => {
  let calls = 0;
  const cyclic = await handleR2Usage(req(), { list: async () => ({
    objects: [], cursor: ['a', 'b', 'a'][calls++], truncated: true,
  }) }, () => {});
  assert.equal(cyclic.status, 503);
  assert.equal(calls, 3);
  const negative = await handleR2Usage(req(), {
    list: async () => ({ objects: [{ key: 'broken', size: -1 }], truncated: false }),
  }, () => {});
  assert.equal(negative.status, 503);
});
