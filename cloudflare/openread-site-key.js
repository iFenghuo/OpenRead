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
  function takeKeys() {
    const fragment = new URLSearchParams(location.hash.slice(1));
    if (fragment.has('key')) history.replaceState(null, '', location.pathname + location.search);
    return fragment.getAll('key');
  }
  const form = document.querySelector('#openread-unlock');
  if (!form) {
    takeKeys();
    return;
  }
  const input = form.querySelector('input');
  const submit = form.querySelector('[type=submit]');
  const toggle = form.querySelector('[type=button]');
  const status = form.querySelector('[role=status]');
  toggle.onclick = () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.setAttribute('aria-label', show ? '隐藏密钥' : '显示密钥');
    toggle.setAttribute('aria-pressed', String(show));
  };
  input.oninput = () => {
    status.textContent = '';
    input.removeAttribute('aria-invalid');
  };
  async function unlock(value) {
    if (submit.disabled) return;
    const key = value.trim();
    if (!key) {
      status.textContent = '请输入访问密钥。';
      return;
    }
    input.readOnly = submit.disabled = true;
    submit.textContent = '正在解锁…';
    status.textContent = '';
    try {
      if (!/^[A-Za-z0-9_-]{24,128}$/.test(key)) {
        status.textContent = '密钥格式不正确，请检查后重试。';
        input.setAttribute('aria-invalid', 'true');
        return;
      }
      const response = await fetch('/api/openread/unlock', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': 'application/octet-stream' }, body: key,
      });
      if (response.ok) {
        input.value = '';
        location.reload();
        return;
      }
      if (response.status === 401) {
        input.setAttribute('aria-invalid', 'true');
        status.textContent = '密钥不正确，请重新输入。';
      } else {
        status.textContent = response.status === 429 ? '请求过于频繁，请稍后重试。'
          : '验证服务暂时不可用，请稍后重试。';
      }
    } catch {
      status.textContent = '无法连接书库，请检查网络后重试。';
    } finally {
      input.readOnly = submit.disabled = false;
      submit.textContent = '解锁书库';
    }
  }
  form.onsubmit = (event) => {
    event.preventDefault();
    return unlock(input.value);
  };
  function submitLink() {
    const keys = takeKeys();
    if (keys.length === 1 && keys[0].trim()) return unlock(keys[0]);
    if (keys.length > 1) status.textContent = '链接含有多个密钥，请手动输入。';
  }
  window.addEventListener('hashchange', submitLink);
  await submitLink();
})();`;

const gateStyle = `
:root{color-scheme:light dark;--bg:#f7f8f5;--ink:#162f2b;--sub:#60716d;--accent:#146856;--paper:white;--edge:#cad6d1;--error:#ad3930}
@media(prefers-color-scheme:dark){
  :root{--bg:#111c1b;--ink:#edf6f2;--sub:#a0b7af;--accent:#87d9be;--paper:#1b2927;--edge:#425854;--error:#ffa49a}
}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:16px system-ui,sans-serif;padding:32px 24px}
main{text-align:center;width:min(100%,340px)}
.logo{color:var(--accent);width:66px}
h1{font:600 36px Georgia,serif;letter-spacing:-1.3px;margin:12px 0}
p{color:var(--sub);font-size:15px;margin:0 0 30px}
.field{display:flex;align-items:center;background:var(--paper);border:1px solid var(--edge);border-radius:13px}
.field:focus-within{outline:2px solid var(--accent);outline-offset:2px}
.field:has([aria-invalid=true]){border-color:var(--error)}
input,button{background:none;color:inherit;border:0;font:inherit}
input{min-width:0;flex:1;padding:15px 0 15px 16px;outline:none}
button{cursor:pointer}
[type=button]{display:grid;place-items:center;color:var(--sub);width:48px;height:48px}
[aria-pressed=false] path:last-child{display:none}
[type=submit]{width:100%;padding:14px;background:var(--accent);color:var(--bg);border-radius:13px;font-weight:600}
[type=submit]:disabled{opacity:.7}
[role=status]{text-align:left;color:var(--error);font-size:14px}
[role=status]:not(:empty){margin-top:9px}
.field{margin-top:4px}
[type=submit]{margin-top:16px}
footer{color:var(--sub);font-size:13px;margin-top:20px}
`;

export function siteGatePage(configured) {
  const form = `<p>请输入访问密钥以打开书库</p>
    <form id="openread-unlock" method="post">
      <div class="field">
        <input aria-label="访问密钥" aria-describedby="key-status" type="password"
          placeholder="访问密钥" autocomplete="current-password" autocapitalize="none" spellcheck="false">
        <button type="button" aria-label="显示密钥" aria-pressed="false">
          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
            <path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/><path d="M3 3L21 21"/>
          </svg>
        </button>
      </div>
      <div id="key-status" role="status"></div>
      <button type="submit">解锁书库</button>
    </form>
    <footer>解锁后，此浏览器可访问 7 天</footer>`;
  return new Response(
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>解锁书库 · OpenRead</title><style>${gateStyle}</style>
    <script defer src="${unlockScriptPath}"></script></head>
    <body><main>
      <svg class="logo" aria-hidden="true" viewBox="0 0 64 52" fill="currentColor">
        <path d="M30 45Q20 38 6 39V8Q20 7 30 15ZM34 45Q44 38 58 39V8Q44 7 34 15Z"/>
        <path d="M2 14V44Q17 42 30 49M62 14V44Q47 42 34 49" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>
      </svg>
      <h1>OpenRead</h1>
      ${configured ? form : '<p>站点尚未配置访问密钥。</p>'}
    </main></body></html>`,
    {
      status: configured ? 401 : 503,
      headers: {
        ...privateHeaders,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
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
