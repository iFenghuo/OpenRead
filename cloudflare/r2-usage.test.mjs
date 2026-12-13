import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../cf-worker.js';
import { handleR2Usage } from './r2-usage.js';

const req = (options = {}) => new Request('https://openread.example/api/openread/r2-usage', options);

test('lists all completed objects across pages, including outside the DAV root', async () => {
  let calls = 0;
  const bucket = { list: async (opts) => {
    calls++;
    if (!opts.cursor) {
      assert.equal(opts.prefix, undefined);
      return { truncated: true, cursor: 'next', objects: [{ size: 18 }] };
    }
    assert.equal(opts.cursor, 'next');
    return { truncated: false, objects: [{ size: 1234 }, { size: 0 }] };
  }};
  const response = await worker.fetch(req({ headers: { Authorization: 'Basic ' + btoa('reader:test') } }),
    { WEBDAV_USER: 'reader', WEBDAV_PASS: 'test', BUCKET: bucket });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.deepEqual(await response.json(), { usedBytes: '1252', capacityLimitBytes: null, complete: true });
  assert.equal(calls, 2);
});

test('reports an empty bucket, and flags an intentionally bounded scan as partial', async () => {
  const full = await handleR2Usage(req(), { list: async () => ({ objects: [], truncated: false }) }, () => {});
  assert.equal((await full.json()).usedBytes, '0');
  let pages = 0;
  const partial = await handleR2Usage(req(), { list: async () => ({
    objects: [{ size: 2 }], cursor: String(++pages), truncated: true,
  }) }, () => {});
  assert.deepEqual(await partial.json(), { usedBytes: '100', capacityLimitBytes: null, complete: false });
  assert.equal(pages, 50);
});

test('does not scan without credentials and returns a clean error when listing fails', async () => {
  let called = false;
  const bucket = { list: async () => { called = true; }};
  const denied = await worker.fetch(req(), { WEBDAV_USER: 'reader', WEBDAV_PASS: 'test', BUCKET: bucket });
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('www-authenticate'), null);
  assert.equal(called, false);
  const failed = await handleR2Usage(req(), { list: async () => { throw Error('internal details'); } }, () => {});
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: 'usage_unavailable' });
});

test('the Workers host does not serve Readest account pages or hosted API paths', async () => {
  const fixture = { ASSETS: { fetch: async () => new Response('local library') } };
  for (const path of ['/auth/', '/user/', '/link/', '/send/', '/api/account']) {
    const response = await worker.fetch(new Request('https://openread.example' + path), fixture);
    assert.equal(response.status, 404);
  }
  const response = await worker.fetch(new Request('https://openread.example/library/'), fixture);
  assert.equal(await response.text(), 'local library');
});

test('existing installations receive the OpenRead manifest at the old URL', async () => {
  const fixture = { ASSETS: { fetch: async (request) => {
    assert.equal(new URL(request.url).pathname, '/openread.webmanifest');
    return Response.json({ name: 'OpenRead' });
  } } };
  const response = await worker.fetch(new Request('https://openread.example/manifest.json'), fixture);
  assert.deepEqual(await response.json(), { name: 'OpenRead' });
});
