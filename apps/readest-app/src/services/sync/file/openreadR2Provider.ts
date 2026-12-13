import { FileSyncError, type FileEntry, type FileSyncProvider } from './provider';

const headersFor = (contentType?: string) =>
  contentType ? { 'Content-Type': contentType } : undefined;

async function request(path: string, init: RequestInit = {}, allowMissing = false, query = '') {
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  let response: Response;
  try {
    response = await fetch('/api/openread/files' + encoded + query, {
      ...init,
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'manual',
    });
  } catch {
    throw new FileSyncError('OpenRead storage is unreachable', 'NETWORK');
  }
  if (response.ok || (allowMissing && response.status === 404)) return response;
  if (response.type === 'opaqueredirect' || [401, 403].includes(response.status)) {
    throw new FileSyncError(
      'OpenRead site key verification required',
      'AUTH_FAILED',
      response.status,
    );
  }
  if (response.status === 412) {
    throw new FileSyncError('OpenRead data changed', 'CONFLICT', 412);
  }
  throw new FileSyncError('OpenRead storage request failed', 'UNKNOWN', response.status);
}

type VersionedProvider = FileSyncProvider &
  Required<Pick<FileSyncProvider, 'readVersionedText' | 'writeVersionedText'>> & {
    writeBlob(path: string, body: Blob, contentType?: string): Promise<void>;
    readBlob(path: string): Promise<Blob | null>;
  };

export function createOpenReadR2Provider(): VersionedProvider {
  return {
    rootPath: '/',
    async writeBlob(path, body, contentType) {
      await request(path, { method: 'PUT', body, headers: headersFor(contentType) });
    },
    async readBlob(path) {
      const response = await request(path, {}, true);
      return response.ok ? response.blob() : null;
    },
    async readText(path) {
      const response = await request(path, {}, true);
      return response.ok ? response.text() : null;
    },
    async readBinary(path) {
      const response = await request(path, {}, true);
      return response.ok ? response.arrayBuffer() : null;
    },
    async head(path) {
      const response = await request(path, { method: 'HEAD' }, true);
      if (!response.ok) return null;
      const size = response.headers.get('Content-Length');
      return {
        size: size === null ? undefined : Number(size),
        etag: response.headers.get('ETag') ?? undefined,
      };
    },
    async list(path) {
      // Keep list query separate from key encoding.
      const response = await request(path, {}, false, '?list');
      const value: unknown = await response.json();
      if (!Array.isArray(value)) throw new FileSyncError('Invalid OpenRead directory response');
      return value as FileEntry[];
    },
    async writeText(path, body, contentType) {
      await request(path, { method: 'PUT', body, headers: headersFor(contentType) });
    },
    async readVersionedText(path) {
      const response = await request(path, {}, true);
      // The HTTP ETag can be weakened by transport compression at the Cloudflare edge.
      const etag =
        response.headers.get('X-OpenRead-Object-Version') ?? response.headers.get('ETag');
      if (response.ok && !etag) throw new FileSyncError('Missing OpenRead object version');
      return { text: response.ok ? await response.text() : null, etag, conditional: true };
    },
    async writeVersionedText(path, body, etag) {
      const headers = new Headers({ 'Content-Type': 'application/json' });
      headers.set(etag ? 'If-Match' : 'If-None-Match', etag ?? '*');
      await request(path, { method: 'PUT', body, headers });
    },
    async writeBinary(path, body, contentType) {
      await request(path, { method: 'PUT', body, headers: headersFor(contentType) });
    },
    async ensureDir() {},
    async deleteDir() {
      throw new FileSyncError(
        'OpenRead does not permanently delete R2 objects through library sync',
      );
    },
  };
}
