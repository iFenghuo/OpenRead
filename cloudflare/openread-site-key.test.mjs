import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import worker from '../cf-worker.js';
import { origin, secret, fixture, call, tryKey, login } from './openread-auth-fixture.mjs';

test('missing, wrong, absent configuration and cross-origin keys fail closed', async () => {
  const asset = { ...fixture, ASSETS: { fetch: () => { throw Error('Must not serve assets'); } } };
  const noKey = await call('/', { headers: { Accept: 'text/html' } }, asset);
  assert.equal(noKey.status, 401);
  assert.match(await noKey.text(), /请输入访问密钥/);
  assert.equal((await call('/?key=' + secret, {}, asset)).status, 401);
  assert.equal((await call('/_next/static/example.js', {}, asset)).status, 401);
  assert.equal((await call('/api/openread/files/Readest/library.json', {}, asset)).status, 401);
  assert.equal((await call('/', { headers: { Accept: 'text/html' } }, {})).status, 503);
  assert.equal((await tryKey('wrong-test-key-with-good-length')).status, 401);
  assert.equal((await tryKey(secret, fixture, { Origin: 'https://untrusted.example' })).status, 403);
  assert.equal((await tryKey(secret, { OPENREAD_SITE_KEY: secret })).status, 503);
  assert.equal((await tryKey(secret, {
    ...fixture,
    OPENREAD_UNLOCK_LIMIT: { limit: async () => ({ success: false }) },
  })).status, 429);
});

test('a same-origin browser POST can omit Origin without permitting other sites', async () => {
  const post = (headers) => call('/api/openread/unlock', {
    method: 'POST',
    body: secret,
    headers: { 'Content-Type': 'application/octet-stream', ...headers },
  });
  assert.equal((await post({ 'Sec-Fetch-Site': 'same-origin' })).status, 204);
  assert.equal((await post({ Origin: 'null', 'Sec-Fetch-Site': 'same-origin' })).status, 204);
  assert.equal((await post({})).status, 403);
  assert.equal((await post({ 'Sec-Fetch-Site': 'same-site' })).status, 403);
  assert.equal((await post({ 'Sec-Fetch-Site': 'cross-site', Origin: origin })).status, 403);
  assert.equal((await post({ 'Sec-Fetch-Site': 'same-origin', Origin: 'https://other.example' })).status, 403);
});

test('correct key unlocks private pages with a scoped cookie that rejects tampering or rotation', async () => {
  const env = { ...fixture, ASSETS: { fetch: () => new Response('Library') } };
  const unlocked = await tryKey(secret, env);
  const session = unlocked.headers.get('Set-Cookie');
  assert.match(session, /^__Host-openread=/);
  assert.match(session, /; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=604800$/);
  assert.ok(!session.includes(secret));
  const cookie = session.split(';')[0];
  const response = await call('/', { headers: { Cookie: cookie } }, env);
  assert.equal(await response.text(), 'Library');
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  const bad = cookie.slice(0, -1) + (cookie.endsWith('a') ? 'b' : 'a');
  assert.equal((await call('/', { headers: { Cookie: bad } }, env)).status, 401);
  assert.equal((await call('/', { headers: { Cookie: cookie } }, {
    ...env, OPENREAD_SITE_KEY: 'new-synthetic-key-not-a-live-secret',
  })).status, 401);
  assert.equal((await worker.fetch(new Request('https://other.example/', {
    headers: { Cookie: cookie },
  }), env)).status, 401);
});

test('browser entry removes the fragment before submitting and refreshes after success', async () => {
  const script = await (await call('/api/openread/unlock.js')).text();
  const trace = [];
  const status = { textContent: '' };
  const input = { value: '' };
  const submit = {};
  const form = { querySelector: (selector) => ({
    input, '[type=submit]': submit, '[type=button]': {}, '[role=status]': status,
  })[selector] };
  const ctx = {
    URLSearchParams,
    window: { addEventListener() {} },
    location: {
      hash: '#key=' + secret,
      pathname: '/library/',
      search: '',
      reload: () => trace.push('reload'),
    },
    history: { replaceState: (...args) => trace.push(args[2]) },
    document: { querySelector: () => form },
    fetch: async (url, options) => {
      assert.equal(url, '/api/openread/unlock');
      assert.equal(options.body, secret);
      assert.equal(options.credentials, 'same-origin');
      trace.push('POST');
      return { ok: true };
    },
  };
  await vm.runInNewContext(script, ctx);
  assert.deepEqual(trace, ['/library/', 'POST', 'reload']);
  trace.length = 0;
  ctx.location.hash = '';
  await vm.runInNewContext(script, ctx);
  assert.deepEqual(trace, []);
  const event = { preventDefault() {} };
  input.value = '   ';
  await form.onsubmit(event);
  assert.deepEqual(trace, []);
  input.value = ' ' + secret + ' ';
  await Promise.all([form.onsubmit(event), form.onsubmit(event)]);
  assert.deepEqual(trace, ['POST', 'reload']);
  assert.equal(input.value, '');
  trace.length = 0;
  ctx.location.hash = '#key=' + secret;
  ctx.document.querySelector = () => null;
  await vm.runInNewContext(script, ctx);
  assert.deepEqual(trace, ['/library/']);
  trace.length = 0;
  ctx.location.hash = '';
  await vm.runInNewContext(script, ctx);
  assert.deepEqual(trace, []);
});

test('same-site session cannot make cross-site calls to private R2', async () => {
  const cookie = await login();
  const r = await call('/api/openread/r2-usage', {
    headers: { Cookie: cookie, Origin: 'https://untrusted.example' },
  });
  assert.equal(r.status, 403);
});
