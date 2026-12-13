// Account-wide billing and incomplete uploads aren't exposed by an R2 binding.
// Report the size of completed objects currently listed in this bucket.
export const r2UsagePath = '/api/openread/r2-usage';
const maxPages = 50;

export async function handleR2Usage(request, bucket, authenticate) {
  const headers = {
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    Vary: 'Authorization',
  };
  const json = (body, status = 200) => Response.json(body, { status, headers });
  if (request.method !== 'GET') {
    return new Response(null, { status: 405, headers: { ...headers, Allow: 'GET' } });
  }
  const denied = authenticate();
  if (denied) return json({ error: 'credentials_required' }, denied.status);
  if (!bucket) return json({ error: 'usage_unavailable' }, 503);

  let used = 0n;
  const byBook = new Map();
  const result = (complete) =>
    json({
      usedBytes: used.toString(),
      capacityLimitBytes: null,
      complete,
      bookBytes: Object.fromEntries([...byBook].map(([hash, size]) => [hash, size.toString()])),
    });
  let cursor;
  try {
    for (let i = 0; i < maxPages; i++) {
      const page = await bucket.list({ limit: 1000, ...(cursor ? { cursor } : {}) });
      for (const object of page.objects) {
        const size = BigInt(object.size);
        used += size;
        const hash = /^Readest\/books\/([0-9a-f]{32})\/.+/.exec(object.key)?.[1];
        if (hash) byBook.set(hash, (byBook.get(hash) ?? 0n) + size);
      }
      if (!page.truncated) return result(true);
      if (!page.cursor || page.cursor === cursor) throw new Error('Invalid R2 pagination');
      cursor = page.cursor;
    }
    return result(false);
  } catch {
    return json({ error: 'usage_unavailable' }, 503);
  }
}
