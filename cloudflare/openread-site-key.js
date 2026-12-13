export const unlockPath = '/api/openread/unlock';
export const unlockScriptPath = '/api/openread/unlock.js';
const cookieName = '__Host-openread';
const ttl = 7 * 24 * 60 * 60;
const encode = new TextEncoder();
const keyPattern = /^[A-Za-z0-9_-]{24,128}$/;
const randPattern = /^[a-f0-9]{32}$/;
const sigPattern = /^[a-f0-9]{64}$/;

export const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
const bytesFromHex = (value) =>
  Uint8Array.from(value.match(/../g), (byte) => Number.parseInt(byte, 16));
const epoch = () => Math.floor(Date.now() / 1000);
const keyed = (key) =>
  crypto.subtle.importKey('raw', encode.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
const context = (origin, expiry, nonce) =>
  encode.encode(JSON.stringify(['OpenRead/1', origin, expiry, nonce]));

export function siteKeyConfigured(env) {
  return typeof env.OPENREAD_SITE_KEY === 'string' && keyPattern.test(env.OPENREAD_SITE_KEY);
}

export function fromOtherSite(req) {
  const origin = req.headers.get('Origin');
  return (
    (origin !== null && origin !== new URL(req.url).origin) ||
    req.headers.get('Sec-Fetch-Site') === 'cross-site'
  );
}

export async function hasSiteSession(req, env) {
  if (!siteKeyConfigured(env)) return false;
  const value = req.headers
    .get('Cookie')
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(cookieName + '='))
    ?.slice(cookieName.length + 1);
  if (!value || value.length > 120) return false;
  const [expiry, nonce, sig, extra] = value.split('.');
  const now = epoch();
  if (
    extra !== undefined ||
    !/^\d{10}$/.test(expiry) ||
    Number(expiry) <= now ||
    Number(expiry) > now + ttl ||
    !randPattern.test(nonce) ||
    !sigPattern.test(sig)
  )
    return false;
  return crypto.subtle.verify(
    'HMAC',
    await keyed(env.OPENREAD_SITE_KEY),
    bytesFromHex(sig),
    context(new URL(req.url).origin, expiry, nonce),
  );
}

async function makeCookie(req, secret) {
  const expiry = String(epoch() + ttl);
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const sig = hex(
    await crypto.subtle.sign(
      'HMAC',
      await keyed(secret),
      context(new URL(req.url).origin, expiry, nonce),
    ),
  );
  return (
    cookieName +
    '=' +
    [expiry, nonce, sig].join('.') +
    '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' +
    ttl
  );
}

const unlockScript = `(async function () {
  const fragment = new URLSearchParams(location.hash.slice(1));
  if (!fragment.has('key')) return;
  history.replaceState(null, '', location.pathname + location.search);
  const status = document.querySelector('#openread-key-status');
  if (!status) return;
  const key = fragment.get('key');
  if (!key || fragment.getAll('key').length !== 1 || !/^[A-Za-z0-9_-]{24,128}$/.test(key)) {
    status.textContent = '密钥格式不正确。请检查访问链接。';
    return;
  }
  status.textContent = '正在验证密钥…';
  try {
    const response = await fetch('/api/openread/unlock', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      headers: { 'Content-Type': 'application/octet-stream' }, body: key,
    });
    if (response.ok) { location.reload(); return; }
    status.textContent = response.status === 429 ? '尝试次数过多，请稍后再试。'
      : response.status === 503 ? '站点尚未配置密钥，或验证暂时不可用。'
      : '密钥不正确。请检查访问链接。';
  } catch {
    status.textContent = '无法验证密钥，请重新打开原访问链接。';
  }
})();`;

export function siteGatePage(configured) {
  return new Response(
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>OpenRead · 访问验证</title>' +
      '<body><main><h1>OpenRead</h1><p id="openread-key-status" role="status">' +
      (configured ? '缺少访问密钥。请使用管理员提供的完整链接。' : '站点尚未配置访问密钥。') +
      '</p></main><script defer src="' +
      unlockScriptPath +
      '"></script></body></html>',
    {
      status: configured ? 401 : 503,
      headers: {
        ...privateHeaders,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
      },
    },
  );
}

async function readKey(req) {
  if (!req.body) return null;
  const reader = req.body.getReader();
  let size = 0;
  const chunks = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 128) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const value of chunks) {
      body.set(value, offset);
      offset += value.byteLength;
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return null;
  }
}

export async function handleUnlock(req, env, url) {
  if (url.pathname === unlockScriptPath) {
    return req.method === 'GET'
      ? new Response(unlockScript, {
          headers: { ...privateHeaders, 'Content-Type': 'text/javascript; charset=utf-8' },
        })
      : new Response(null, { status: 405, headers: privateHeaders });
  }
  if (url.pathname !== unlockPath) return null;
  const reply = (status, headers = {}) =>
    new Response(null, { status, headers: { ...privateHeaders, ...headers } });
  if (req.method !== 'POST') return reply(405, { Allow: 'POST' });
  // no-referrer can suppress Origin even for a same-origin browser POST.
  // Accept only the browser's exact same-origin Fetch Metadata in that case.
  const origin = req.headers.get('Origin');
  const fetchSite = req.headers.get('Sec-Fetch-Site');
  const sameOrigin =
    origin === url.origin ||
    ((origin === null || origin === 'null') && fetchSite === 'same-origin');
  if (
    !sameOrigin ||
    fetchSite === 'cross-site' ||
    req.headers.get('Content-Type') !== 'application/octet-stream'
  )
    return reply(403);
  if (!siteKeyConfigured(env) || !env.OPENREAD_UNLOCK_LIMIT) return reply(503);
  try {
    const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
    const { success } = await env.OPENREAD_UNLOCK_LIMIT.limit({ key: ip });
    if (!success) return reply(429, { 'Retry-After': '60' });
    const supplied = await readKey(req);
    if (!supplied || !keyPattern.test(supplied)) return reply(401);
    const [left, right] = await Promise.all(
      [supplied, env.OPENREAD_SITE_KEY].map(
        async (value) =>
          new Uint8Array(await crypto.subtle.digest('SHA-256', encode.encode(value))),
      ),
    );
    let diff = 0;
    for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
    if (diff) return reply(401);
    return reply(204, { 'Set-Cookie': await makeCookie(req, env.OPENREAD_SITE_KEY) });
  } catch {
    return reply(503);
  }
}
