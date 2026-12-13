// Validate Access at the Worker as well as the edge. Static Assets routing
// does not forward ctx.access to this Worker.
const cache = new Map();
const decode = (value) =>
  Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const json = (value) => JSON.parse(new TextDecoder().decode(decode(value)));

async function loadKeys(issuer, refresh = false) {
  const existing = cache.get(issuer);
  if (existing && existing.until > Date.now() && !refresh) return existing.keys;
  const response = await fetch(issuer + '/cdn-cgi/access/certs', {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Access keys unavailable');
  const { keys } = await response.json();
  if (!Array.isArray(keys)) throw new Error('Invalid Access key set');
  cache.set(issuer, { keys, until: Date.now() + 300000, fetched: Date.now() });
  return keys;
}

export async function checkOpenReadAccess(request, env) {
  const issuer = env.OPENREAD_ACCESS_ISSUER;
  const audience = env.OPENREAD_ACCESS_AUD;
  if (!/^https:\/\/[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(issuer ?? '') || !audience) {
    return 503;
  }
  const origin = request.headers.get('Origin');
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if ((origin && origin !== new URL(request.url).origin) || fetchSite === 'cross-site') return 403;
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token || token.length > 16384) return 401;
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts.every((s) => /^[\w-]+$/.test(s))) return 401;
    const [header, payload, signature] = parts;
    const { alg, kid } = json(header);
    const { iss, aud, exp, nbf, sub, email, type } = json(payload);
    const now = Math.floor(Date.now() / 1000);
    if (
      alg !== 'RS256' ||
      typeof kid !== 'string' ||
      iss !== issuer ||
      !Array.isArray(aud) ||
      !aud.includes(audience) ||
      !Number.isFinite(exp) ||
      exp <= now ||
      (nbf !== undefined && !(nbf <= now)) ||
      typeof sub !== 'string' ||
      !sub ||
      typeof email !== 'string' ||
      !email ||
      type !== 'app'
    )
      return 401;
    let key = (await loadKeys(issuer)).find((item) => item.kid === kid && item.kty === 'RSA');
    if (!key && Date.now() - (cache.get(issuer)?.fetched ?? 0) > 30000) {
      key = (await loadKeys(issuer, true)).find((item) => item.kid === kid && item.kty === 'RSA');
    }
    if (!key) return 401;
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      key,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      decode(signature),
      new TextEncoder().encode(header + '.' + payload),
    );
    return valid ? null : 401;
  } catch {
    return 401;
  }
}
