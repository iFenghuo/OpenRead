import { handleR2Usage, r2UsagePath } from './cloudflare/r2-usage.js';

const methods = 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, MKCOL, MOVE, COPY';
const logKey = '_system_logs/recent.json';
const davRoute = /^\/dav(?:\/|$)/;
const logRoute = /^\/logs(?:\/|$)/;
const syncDocument = /(?:^|\/)Readest\/(?:library\.json|books\/[^/]+\/config\.json)$/;
const maxConditionalBytes = 5 * 1024 * 1024;
const reply = (status, body = null, headers = {}) => new Response(body, { status, headers });
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};

function authenticate(request, env) {
  if (!env.WEBDAV_USER || !env.WEBDAV_PASS) return reply(500, 'Missing WEBDAV_USER or WEBDAV_PASS');
  const expected =
    'Basic ' +
    btoa(String.fromCharCode(...new TextEncoder().encode(env.WEBDAV_USER + ':' + env.WEBDAV_PASS)));
  const actual = request.headers.get('Authorization') || '';
  let diff = expected.length ^ actual.length;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  if (diff)
    return reply(401, 'Invalid WebDAV credentials', {
      'WWW-Authenticate': 'Basic realm="OpenRead R2"',
    });
}

function keyOf(url) {
  if (!davRoute.test(url.pathname)) fail(403, 'Outside DAV root');
  let key;
  try {
    key = decodeURIComponent(url.pathname.slice(5)).replace(/\/+$/, '');
  } catch {
    fail(400, 'Malformed URL encoding');
  }
  if (
    key &&
    (/[\x00-\x1f\\]/.test(key) || key.split('/').some((s) => !s || s === '.' || s === '..'))
  )
    fail(400, 'Invalid path');
  if (key.split('/')[0] === '_system_logs') fail(403, 'Reserved namespace');
  return key;
}

const xml = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&apos;',
      })[c],
  );

function property(key, obj) {
  const href =
    '/dav/' + key.split('/').map(encodeURIComponent).join('/') + (!obj && key ? '/' : '');
  const props = obj
    ? '<d:resourcetype/><d:getcontentlength>' +
      obj.size +
      '</d:getcontentlength><d:getetag>' +
      xml(obj.httpEtag) +
      '</d:getetag><d:getlastmodified>' +
      obj.uploaded.toUTCString() +
      '</d:getlastmodified><d:getcontenttype>' +
      xml(obj.httpMetadata?.contentType || 'application/octet-stream') +
      '</d:getcontenttype>'
    : '<d:resourcetype><d:collection/></d:resourcetype>';
  return (
    '<d:response><d:href>' +
    xml(href) +
    '</d:href><d:propstat><d:prop><d:displayname>' +
    xml(key.split('/').pop() || 'dav') +
    '</d:displayname>' +
    props +
    '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>'
  );
}

async function* pages(bucket, options) {
  let cursor;
  do {
    const page = await bucket.list({ ...options, cursor });
    yield page;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

async function propfind(bucket, key, depth) {
  if (!['0', '1'].includes(depth)) return reply(403, 'Depth 0 or 1 required');
  const prefix = key ? key + '/' : '';
  const file = key && (await bucket.head(key));
  const rows = [property(key, file)];
  if (!file) {
    let exists = !key;
    for await (const page of pages(bucket, {
      prefix,
      delimiter: '/',
      include: ['httpMetadata'],
      limit: depth === '0' ? 1 : 1000,
    })) {
      if (page.objects.length || page.delimitedPrefixes.length) exists = true;
      if (depth === '0') break;
      for (const dir of page.delimitedPrefixes)
        if (dir !== '_system_logs/') rows.push(property(dir.slice(0, -1)));
      for (const item of page.objects)
        if (
          item.key !== prefix &&
          item.key !== '_system_logs' &&
          !item.key.startsWith('_system_logs/')
        )
          rows.push(property(item.key, item));
    }
    if (!exists) return reply(404, 'Collection not found');
  }
  return reply(
    207,
    '<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">' +
      rows.join('') +
      '</d:multistatus>',
    { 'Content-Type': 'application/xml; charset=utf-8' },
  );
}

// Unknown-size request streams cannot go straight into R2.put. Bound memory
// to one 5 MiB part, and leave the old object intact until completion.
async function putChunked(bucket, key, stream, httpMetadata) {
  const buffer = new Uint8Array(5 * 1024 * 1024);
  let used = 0,
    upload;
  const parts = [];
  try {
    for await (const bytes of stream) {
      for (let i = 0; i < bytes.length; ) {
        const count = Math.min(bytes.length - i, buffer.length - used);
        buffer.set(bytes.subarray(i, i + count), used);
        i += count;
        used += count;
        if (used === buffer.length) {
          upload ??= await bucket.createMultipartUpload(key, { httpMetadata });
          parts.push(await upload.uploadPart(parts.length + 1, buffer));
          used = 0;
        }
      }
    }
    if (!upload) return bucket.put(key, buffer.subarray(0, used), { httpMetadata });
    if (used) parts.push(await upload.uploadPart(parts.length + 1, buffer.subarray(0, used)));
    return await upload.complete(parts);
  } catch (error) {
    await upload?.abort();
    throw error;
  }
}

async function dav(req, env, url) {
  if (req.method === 'OPTIONS') return reply(204);
  const b = env.BUCKET;
  const k = keyOf(url);
  if (req.method === 'PROPFIND') return propfind(b, k, req.headers.get('Depth') ?? '1');
  if (!k) return req.method === 'MKCOL' ? reply(201) : reply(403, 'Protected root');
  switch (req.method) {
    case 'HEAD':
    case 'GET': {
      const o = req.method === 'HEAD' ? await b.head(k) : await b.get(k);
      if (!o) return reply(404, 'File not found');
      return reply(200, o.body, {
        ETag: o.httpEtag,
        'Content-Length': String(o.size),
        'Content-Type': o.httpMetadata?.contentType || 'application/octet-stream',
        'Last-Modified': o.uploaded.toUTCString(),
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'X-Content-Type-Options': 'nosniff',
      });
    }
    case 'PUT': {
      const httpMetadata = {
        contentType: req.headers.get('Content-Type') || 'application/octet-stream',
      };
      const onlyIf = new Headers();
      for (const h of ['If-Match', 'If-None-Match']) {
        const value = req.headers.get(h);
        if (value !== null) onlyIf.set(h, value);
      }
      const conditional = onlyIf.has('If-Match') || onlyIf.has('If-None-Match');
      if (syncDocument.test(k) && !conditional) {
        return reply(428, 'Refresh OpenRead before syncing; a version is required');
      }
      if (conditional) {
        // R2 multipart completion cannot enforce a condition. Bound the buffer
        // and use one conditional PUT so a stale update cannot replace data.
        let length = 0;
        const chunks = [];
        for await (const chunk of req.body ?? []) {
          length += chunk.byteLength;
          if (length > maxConditionalBytes) return reply(413, 'Sync metadata exceeds 5 MiB');
          chunks.push(chunk);
        }
        const body = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) {
          body.set(chunk, offset);
          offset += chunk.byteLength;
        }
        const object = await b.put(k, body, { httpMetadata, onlyIf });
        return object ? reply(201, null, { ETag: object.httpEtag }) : reply(412, 'File changed');
      }
      const o =
        req.body && !req.headers.has('Content-Length')
          ? await putChunked(b, k, req.body, httpMetadata)
          : await b.put(k, req.body ?? '', { httpMetadata });
      return reply(201, null, { ETag: o.httpEtag });
    }
    case 'MKCOL':
      if (!(await b.head(k + '/'))) await b.put(k + '/', '');
      return reply(201);
    case 'DELETE':
      if (await b.head(k)) await b.delete(k);
      else
        for await (const page of pages(b, { prefix: k + '/' }))
          if (page.objects.length) await b.delete(page.objects.map((o) => o.key));
      return reply(204);
    case 'COPY':
    case 'MOVE': {
      const dest = req.headers.get('Destination');
      if (!dest || !URL.canParse(dest, url)) return reply(400, 'Invalid Destination');
      const target = new URL(dest, url);
      if (target.origin !== url.origin) return reply(403, 'Cross-origin destination');
      const to = keyOf(target);
      if (!to || to === k) return reply(409, 'Invalid destination key');
      const src = await b.get(k);
      if (!src) return reply(404, 'Source file not found');
      const copied = await b.put(to, src.body, {
        httpMetadata: src.httpMetadata,
        customMetadata: src.customMetadata,
        onlyIf: req.headers.get('Overwrite') === 'F' ? { etagDoesNotMatch: '*' } : undefined,
      });
      if (!copied) return reply(412, 'Destination exists');
      if (req.method === 'MOVE') await b.delete(k);
      return reply(201, null, { ETag: copied.httpEtag });
    }
    default:
      return reply(405, 'Unsupported method');
  }
}

const clip = (value) => String(value ?? '').slice(0, 2000);
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': methods,
  'Access-Control-Allow-Headers':
    'Authorization, Content-Type, Depth, Destination, Overwrite, If-Match, If-None-Match, Timeout, X-Requested-With',
  'Access-Control-Expose-Headers':
    'DAV, Allow, ETag, Last-Modified, Content-Length, WWW-Authenticate, X-OpenRead-Conditional-Put',
  'X-OpenRead-Conditional-Put': '1',
  'Cache-Control': 'no-store',
  Allow: methods,
  DAV: '1',
};

async function serveDav(req, env, ctx, url) {
  const start = Date.now();
  const denied = req.method === 'OPTIONS' ? null : authenticate(req, env);
  if (denied) {
    for (const [k, v] of Object.entries(cors)) denied.headers.set(k, v);
    return denied;
  }
  let res, message;
  try {
    res = await dav(req, env, url);
    if (res.status >= 400) message = await res.clone().text();
  } catch (error) {
    message = clip(error.message || 'R2 gateway error');
    res = reply(error.status || 500, error.status ? error.message : 'R2 gateway error');
  }
  for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
  const entry = {
    time: new Date().toISOString(),
    type: 'dav',
    method: req.method,
    path: clip(url.pathname),
    status: res.status,
    ms: Date.now() - start,
    message: clip(message),
  };
  // Expected misses, version conflicts and ordinary reads need no R2 log write.
  if (res.status >= 400 && ![404, 412].includes(res.status)) {
    ctx.waitUntil(save(env.BUCKET, entry).catch((e) => console.error('R2 diagnostics', e)));
  }
  return res;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === r2UsagePath) {
      return handleR2Usage(req, env.BUCKET, () => authenticate(req, env));
    }
    // This host owns neither Readest accounts nor the official account-backed APIs.
    const href = url.pathname.replace(/%[0-9a-f]{2}/gi, (value) =>
      String.fromCharCode(parseInt(value.slice(1), 16)),
    );
    if (/^\/(?:auth|user|link|send|api)(?:[/.]|$)/i.test(href)) {
      return reply(404, 'Not available in OpenRead', { 'Cache-Control': 'no-store' });
    }
    if (davRoute.test(url.pathname)) return serveDav(req, env, ctx, url);
    if (logRoute.test(url.pathname)) {
      const res = await logs(req, env, url).catch((e) => {
        console.error(e);
        return reply(500, 'R2 log storage unavailable');
      });
      res.headers.set('Cache-Control', 'no-store');
      res.headers.set('X-Frame-Options', 'DENY');
      return res;
    }
    // The old manifest URL is kept for installations created before the rename.
    if (url.pathname === '/manifest.json' && ['GET', 'HEAD'].includes(req.method)) {
      return env.ASSETS.fetch(new Request(new URL('/openread.webmanifest', url), req));
    }
    let res = await env.ASSETS.fetch(req);
    if (
      res.status === 404 &&
      ['GET', 'HEAD'].includes(req.method) &&
      !/\.[^/]+$/.test(url.pathname)
    ) {
      res = await env.ASSETS.fetch(new Request(new URL('/', url), req));
    }
    return res;
  },
};

// R2 conditional writes avoid dropping another isolate's concurrent update.
async function save(bucket, entry) {
  if (!bucket) throw new Error('Missing BUCKET binding');
  for (let attempt = 0; attempt < 9; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 250 + Math.random() * 1250));
    const current = await bucket.get(logKey);
    const rows = current ? await current.json() : [];
    if (entry) rows.push(entry);
    rows.sort((a, b) => b.time.localeCompare(a.time));
    try {
      const wrote = await bucket.put(logKey, JSON.stringify(entry ? rows.slice(0, 100) : []), {
        httpMetadata: { contentType: 'application/json' },
        onlyIf: current ? { etagMatches: current.etag } : { etagDoesNotMatch: '*' },
      });
      if (wrote) return;
    } catch (e) {
      if (!/429|rate limit|too many/i.test(String(e))) throw e;
    }
  }
  throw new Error('R2 log write contention');
}

async function logs(req, env, url) {
  const path = url.pathname;
  if (
    req.method === 'POST' &&
    req.headers.has('Origin') &&
    req.headers.get('Origin') !== url.origin
  )
    return reply(403, 'Origin mismatch');
  const denied = authenticate(req, env);
  if (denied) return denied;
  if (path === '/logs/clear' && req.method === 'POST') {
    await save(env.BUCKET, null);
    return reply(204);
  }
  if ((path === '/logs' || path === '/logs/') && req.method === 'GET') {
    const obj = await env.BUCKET.get(logKey);
    const rows = obj ? await obj.json() : [];
    return reply(200, dashboard(rows), {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
    });
  }
  return reply(404);
}

function dashboard(rows) {
  return `<!doctype html><html lang="zh"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>OpenRead · 诊断日志</title>
<style>
:root{color-scheme:light dark;font:16px system-ui;--accent:light-dark(#006955,#69e1bb)}
body{max-width:960px;margin:5vh auto;padding:0 20px}small,strong{color:var(--accent)}
nav{display:flex;flex-wrap:wrap;gap:10px;margin:20px 0}
button,select{font:inherit;padding:8px 13px;border-radius:8px;border:1px solid #8887;cursor:pointer}
button:first-child{background:var(--accent);color:Canvas}
article{border-top:1px solid #8885;padding:16px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6}
</style><small>OPENREAD / R2</small><h1>诊断日志</h1>
<nav><button id="copy">一键复制全部错误日志</button><button onclick="location.reload()">刷新</button>
<button id="clear">清空日志</button><select id="filter" aria-label="分类"></select></nav>
<p id="notice"></p><main></main><script>
const rows=${JSON.stringify(rows).replaceAll('<', '\\u003c')};
const tags=['全部错误','CF-R2 / 网关问题','前端改造 / 鉴权问题','上游原版 Bug','其他异常','常规同步','全部记录'];
function classify(r){
  const s=[r.message,r.stack].join(' ');
  if(r.type==='dav'&&r.status>=200&&r.status<300)return 5;
  if([401,403,500,502].includes(r.status)||/R2|XML|WEBDAV_PASS|BUCKET/i.test(s))return 1;
  if(/supabase|not authenticated|subscription|isPlus|isPro|paywall/i.test(s))return 2;
  if(/foliate-js|pdfjs|reader[/]/i.test(s))return 3;
  return 4;
}
const $=id=>document.getElementById(id);
const filter=$('filter'), main=document.querySelector('main');
tags.forEach((t,i)=>filter.add(new Option(t,i)));
function format(r){
 return [r.time,r.type,r.method,r.path,r.status,r.ms==null?'':r.ms+' ms'].filter(Boolean).join(' ')+
   [r.message,r.stack,r.ua].filter(Boolean).map(x=>'\\n'+x).join('');
}
function render(){
 main.replaceChildren();
 const i=+filter.value;
 for(const r of rows){
  const tag=classify(r);
  if(i!==6 && (i===0?tag===5:i!==tag))continue;
  const card=document.createElement('article'), title=document.createElement('strong'), body=document.createElement('pre');
  title.textContent='['+tags[tag]+']';body.textContent=format(r);
  card.append(title,body);main.append(card);
 }
 $('notice').textContent='显示 '+main.childElementCount+' / '+rows.length+' 条 · 最近 100 条 · 自动归因仅供参考';
}
filter.onchange=render;render();
$('copy').onclick=async()=>{
 const errors=rows.filter(r=>classify(r)!==5);
 if(!errors.length){$('notice').textContent='暂无错误';return}
 try{
 await navigator.clipboard.writeText(errors.map(r=>'### ['+tags[classify(r)]+']\\n\\n    '+format(r).replaceAll('\\n','\\n    ')).join('\\n\\n'));
 $('notice').textContent='已复制 '+errors.length+' 条错误，请先检查敏感信息再分享';
 }catch{$('notice').textContent='无法访问剪贴板，请检查浏览器权限'}
};
$('clear').onclick=async()=>{
 if(!confirm('清空全部诊断日志？'))return;
 try{if((await fetch('/logs/clear',{method:'POST'})).ok)return location.reload()}catch{}
 $('notice').textContent='清空失败，请刷新后重试';
};
</script></html>`;
}
