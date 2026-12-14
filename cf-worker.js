import {
  fromOtherSite,
  handleUnlock,
  hasSiteSession,
  privateHeaders,
  siteGatePage,
  siteKeyConfigured,
  unlockScriptPath,
} from './cloudflare/openread-site-key.js';
import { handleR2Usage, r2UsagePath } from './cloudflare/r2-usage.js';

const davRoute = /^\/dav(?:\/|$)/;
const logRoute = /^\/logs(?:\/|$)/;
const syncDocument = /(?:^|\/)Readest\/(?:library\.json|books\/[^/]+\/config\.json)$/;
const maxBufferedBytes = 5 * 1024 * 1024;
const maxMetadataBytes = 64 * 1024 * 1024;
const reply = (status, body = null, headers = {}) => new Response(body, { status, headers });
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};

function keyOf(path) {
  let key;
  try {
    key = decodeURIComponent(path).replace(/\/+$/, '');
  } catch {
    fail(400, 'Malformed URL encoding');
  }
  if (
    key &&
    (/[\x00-\x1f\\]/.test(key) || key.split('/').some((s) => !s || s === '.' || s === '..'))
  )
    fail(400, 'Invalid path');
  return key;
}

async function* pages(bucket, options) {
  let cursor;
  do {
    const page = await bucket.list({ ...options, cursor });
    yield page;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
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

async function accessObject(req, b, k) {
  switch (req.method) {
    case 'HEAD':
    case 'GET': {
      const o = req.method === 'HEAD' ? await b.head(k) : await b.get(k);
      if (!o) return reply(404, 'File not found');
      return reply(200, o.body, {
        ETag: o.httpEtag,
        // Edge response compression can weaken HTTP ETag. Keep the R2 write token intact.
        'X-OpenRead-Object-Version': o.httpEtag,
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
      const match = req.headers.get('If-Match');
      const create = req.headers.get('If-None-Match');
      const etag = match?.match(/^"([0-9a-f]{32}(?:-\d+)?)"$/i)?.[1];
      if ((match !== null && (!etag || create !== null)) || (create !== null && create !== '*')) {
        return reply(400, 'Invalid object condition');
      }
      const onlyIf = etag ? { etagMatches: etag } : create ? { etagDoesNotMatch: '*' } : null;
      if (syncDocument.test(k) && !onlyIf) {
        return reply(428, 'Refresh OpenRead before syncing; a version is required');
      }
      if (onlyIf) {
        // Pass fixed-size bodies straight through to one atomic R2 write. Only
        // streams without a known size need buffering (multipart has no CAS).
        if (req.body && req.headers.has('Content-Length')) {
          if (syncDocument.test(k) && Number(req.headers.get('Content-Length')) > maxMetadataBytes)
            return reply(413, 'Sync metadata exceeds 64 MiB');
          const object = await b.put(k, req.body, { httpMetadata, onlyIf });
          return object ? reply(201, null, { ETag: object.httpEtag }) : reply(412, 'File changed');
        }
        let length = 0;
        const chunks = [];
        for await (const chunk of req.body ?? []) {
          length += chunk.byteLength;
          if (length > maxBufferedBytes) return reply(413, 'Sync metadata exceeds 5 MiB');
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
    default:
      return reply(405);
  }
}

const syncRoute = '/api/openread/files';
const noCache = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

async function openReadFiles(req, env, url) {
  if (!env.BUCKET) return reply(503, 'Book storage unavailable', noCache);
  try {
    const k = keyOf(url.pathname.slice(syncRoute.length + 1));
    if (k !== 'Readest' && !k.startsWith('Readest/')) {
      return reply(403, 'Outside library storage', noCache);
    }
    if (url.searchParams.has('list')) {
      if (req.method !== 'GET') return reply(405, null, noCache);
      const entries = [];
      const prefix = k + '/';
      for await (const page of pages(env.BUCKET, { prefix, delimiter: '/' })) {
        for (const key of page.delimitedPrefixes ?? []) {
          const path = key.slice(0, -1);
          entries.push({ name: path.slice(prefix.length), path: '/' + path, isDirectory: true });
        }
        for (const item of page.objects) {
          if (item.key === prefix) continue;
          entries.push({
            name: item.key.slice(prefix.length),
            path: '/' + item.key,
            isDirectory: false,
            size: item.size,
            lastModified: item.uploaded.toISOString(),
          });
        }
        if (entries.length > 10000) return reply(413, 'Directory too large', noCache);
      }
      return Response.json(entries, { headers: noCache });
    }
    // Use the same object primitives and conditional writes as the previous
    // deployment, preserving the existing R2 layout without a WebDAV client.
    if (!['GET', 'HEAD', 'PUT'].includes(req.method) || k === 'Readest') {
      return reply(405, null, { ...noCache, Allow: 'GET, HEAD, PUT' });
    }
    const response = await accessObject(req, env.BUCKET, k);
    response.headers.set('Cache-Control', noCache['Cache-Control']);
    return response;
  } catch (e) {
    return reply(e.status ?? 503, e.status ? e.message : 'Book storage unavailable', noCache);
  }
}

function protectAsset(response) {
  const protectedResponse = new Response(response.body, response);
  protectedResponse.headers.set('Cache-Control', 'private, no-store');
  protectedResponse.headers.set('Referrer-Policy', 'no-referrer');
  if (response.headers.get('Content-Type')?.includes('text/html') && response.body) {
    protectedResponse.headers.delete('ETag');
    protectedResponse.headers.delete('Content-Length');
    return new HTMLRewriter()
      .on('head', {
        element(element) {
          element.prepend('<script defer src="' + unlockScriptPath + '"></script>', { html: true });
        },
      })
      .transform(protectedResponse);
  }
  return protectedResponse;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const unlock = await handleUnlock(req, env, url);
    if (unlock) return unlock;
    const cloudApi = url.pathname === r2UsagePath || url.pathname.startsWith(syncRoute + '/');
    if (cloudApi && fromOtherSite(req)) return reply(403, 'Same-origin access required', noCache);
    const configured = siteKeyConfigured(env);
    if (!configured || !(await hasSiteSession(req, env))) {
      const status = configured ? 401 : 503;
      if (url.pathname === r2UsagePath) {
        return handleR2Usage(req, env.BUCKET, () => reply(status));
      }
      if (req.method === 'GET' && !cloudApi && req.headers.get('Accept')?.includes('text/html')) {
        return siteGatePage(configured);
      }
      return reply(status, 'OpenRead site key required', privateHeaders);
    }
    if (url.pathname === r2UsagePath) {
      return handleR2Usage(req, env.BUCKET, () => undefined);
    }
    if (url.pathname.startsWith(syncRoute + '/')) return openReadFiles(req, env, url);
    // This host owns neither Readest accounts nor the official account-backed APIs.
    const href = url.pathname.replace(/%[0-9a-f]{2}/gi, (value) =>
      String.fromCharCode(parseInt(value.slice(1), 16)),
    );
    if (/^\/(?:auth|user|link|send|o|opds|s|api)(?:[/.]|$)/i.test(href)) {
      return reply(404, 'Not available in OpenRead', { 'Cache-Control': 'no-store' });
    }
    if (davRoute.test(url.pathname) || logRoute.test(url.pathname)) {
      return reply(404, 'Not available in OpenRead', noCache);
    }
    // The old manifest URL is kept for installations created before the rename.
    if (url.pathname === '/manifest.json' && ['GET', 'HEAD'].includes(req.method)) {
      return protectAsset(
        await env.ASSETS.fetch(new Request(new URL('/openread.webmanifest', url), req)),
      );
    }
    let res = await env.ASSETS.fetch(req);
    if (
      res.status === 404 &&
      ['GET', 'HEAD'].includes(req.method) &&
      !/\.[^/]+$/.test(url.pathname)
    ) {
      res = await env.ASSETS.fetch(new Request(new URL('/', url), req));
    }
    return protectAsset(res);
  },
};
