import { createFetchTimeout } from '@/utils/fetchTimeout';
import { md5 } from '@/utils/md5';
import { FileSyncError, type FileEntry, type FileSyncProvider } from './provider';

const headersFor = (contentType?: string) =>
  contentType ? { 'Content-Type': contentType } : undefined;

const networkError = () => new FileSyncError('OpenRead storage is unreachable', 'NETWORK');

class OpenReadResponseError extends FileSyncError {
  constructor(
    status: number,
    readonly retryAfterMs?: number,
  ) {
    super('OpenRead storage request failed', 'UNKNOWN', status);
  }
}

export const getOpenReadRetryAfterMs = (error: unknown) =>
  error instanceof OpenReadResponseError ? error.retryAfterMs : undefined;

function readRetryAfter(response: Response) {
  if (response.status !== 429 && response.status !== 503) return undefined;
  const value = response.headers.get('Retry-After')?.trim();
  if (!value) return undefined;
  const milliseconds = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isSafeInteger(milliseconds) ? Math.max(0, milliseconds) : undefined;
}

async function readBody<T>(consume: () => Promise<T>): Promise<T> {
  try {
    return await consume();
  } catch {
    // The same abort signal can fail the response stream after fetch resolves.
    throw networkError();
  }
}

async function request<T>(
  path: string,
  consume: (response: Response) => T | Promise<T>,
  init: RequestInit = {},
  allowMissing = false,
  query = '',
): Promise<T> {
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  const timeout = createFetchTimeout(init.body instanceof Blob || !init.method ? 300000 : 45000);
  try {
    let response: Response;
    try {
      response = await fetch('/api/openread/files' + encoded + query, {
        ...init,
        signal: timeout.signal,
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'manual',
      });
    } catch {
      throw networkError();
    }
    if (response.ok || (allowMissing && response.status === 404)) return await consume(response);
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
    if (response.status === 413 && /\/(library|config)\.json$/.test(path)) {
      throw new MetadataLimitError();
    }
    throw new OpenReadResponseError(response.status, readRetryAfter(response));
  } finally {
    timeout.dispose();
  }
}

const send = (path: string, init: RequestInit) => request(path, () => undefined, init);

export class MetadataLimitError extends FileSyncError {
  constructor() {
    super(
      'Sync metadata too large. Reduce the library or notes and retry. The pending import is retained when local storage is available.',
      'UNKNOWN',
      413,
    );
  }
}

type VersionedProvider = FileSyncProvider &
  Required<
    Pick<FileSyncProvider, 'readVersionedText' | 'writeVersionedText' | 'ensureImmutableBook'>
  > & {
    createBook(path: string, body: File): Promise<void>;
    writeBlob(path: string, body: Blob, contentType?: string): Promise<void>;
    readBlob(path: string): Promise<Blob | null>;
  };

const createBookBody = async (path: string, body: Blob) => {
  await send(path, {
    method: 'PUT',
    body,
    headers: {
      'Content-Type': body.type || 'application/octet-stream',
      'If-None-Match': '*',
    },
  });
};

async function matchesBytes(blob: Blob, local: ArrayBuffer): Promise<boolean> {
  if (blob.size !== local.byteLength) return false;
  const chunkSize = 4 * 1024 * 1024;
  const expected = new Uint8Array(local);
  for (let offset = 0; offset < expected.length; offset += chunkSize) {
    const chunk = new Uint8Array(await blob.slice(offset, offset + chunkSize).arrayBuffer());
    if (chunk.some((byte, index) => byte !== expected[offset + index])) return false;
  }
  return true;
}

export function createOpenReadR2Provider(): VersionedProvider {
  const provider: VersionedProvider = {
    rootPath: '/',
    createBook: createBookBody,
    async ensureImmutableBook(path, body) {
      const matchesRemote = async (): Promise<boolean | null> => {
        const head = await provider.head(path);
        if (!head) return null;
        if (head.size !== undefined && head.size !== body.byteLength) return false;
        // A simple strong R2 ETag is the full-content MD5, not a multipart
        // token. Other versions need a byte comparison, not just equal sizes.
        if (head.etag && /^"[0-9a-f]{32}"$/.test(head.etag) && head.etag === `"${md5(body)}"`) {
          return true;
        }
        const blob = await provider.readBlob(path);
        return !!blob && (await matchesBytes(blob, body));
      };
      const conflict = () =>
        new FileSyncError(
          'Stored book content differs or cannot be verified; original preserved',
          'CONFLICT',
          412,
        );
      const existing = await matchesRemote();
      if (existing === true) return 'remote-matches';
      if (existing === false) throw conflict();
      try {
        await createBookBody(path, new Blob([body]));
        return 'created';
      } catch (error) {
        if (!(error instanceof FileSyncError) || error.status !== 412) throw error;
        // Another writer may have created this object after the HEAD. Never
        // retry without the create-only precondition, even if HEAD is stale.
        const winner = await matchesRemote();
        if (winner === true) return 'remote-matches';
        if (winner === false) throw conflict();
        throw error;
      }
    },
    async writeBlob(path, body, contentType) {
      await send(path, { method: 'PUT', body, headers: headersFor(contentType) });
    },
    async readBlob(path) {
      return request(
        path,
        (response) => (response.ok ? readBody(() => response.blob()) : null),
        {},
        true,
      );
    },
    async readText(path) {
      return request(
        path,
        (response) => (response.ok ? readBody(() => response.text()) : null),
        {},
        true,
      );
    },
    async readBinary(path) {
      return request(
        path,
        (response) => (response.ok ? readBody(() => response.arrayBuffer()) : null),
        {},
        true,
      );
    },
    async head(path) {
      return request(
        path,
        (response) => {
          if (!response.ok) return null;
          const size = response.headers.get('Content-Length');
          return {
            size: size === null ? undefined : Number(size),
            etag:
              response.headers.get('X-OpenRead-Object-Version') ??
              response.headers.get('ETag') ??
              undefined,
          };
        },
        { method: 'HEAD' },
        true,
      );
    },
    async list(path) {
      // Keep list query separate from key encoding.
      return request(
        path,
        async (response) => {
          const value: unknown = JSON.parse(await readBody(() => response.text()));
          if (!Array.isArray(value)) throw new FileSyncError('Invalid OpenRead directory response');
          return value as FileEntry[];
        },
        {},
        false,
        '?list',
      );
    },
    async writeText(path, body, contentType) {
      await send(path, { method: 'PUT', body, headers: headersFor(contentType) });
    },
    async readVersionedText(path) {
      return request(
        path,
        async (response) => {
          // HTTP ETag can be weakened by transport compression at the Cloudflare edge.
          const etag =
            response.headers.get('X-OpenRead-Object-Version') ?? response.headers.get('ETag');
          if (response.ok && !etag) throw new FileSyncError('Missing OpenRead object version');
          return {
            text: response.ok ? await readBody(() => response.text()) : null,
            etag,
            conditional: true,
          };
        },
        {},
        true,
      );
    },
    async writeVersionedText(path, body, etag) {
      const payload = new Blob([body], { type: 'application/json' });
      if (payload.size > 64 * 1024 * 1024) throw new MetadataLimitError();
      const headers = new Headers({ 'Content-Type': 'application/json' });
      headers.set(etag ? 'If-Match' : 'If-None-Match', etag ?? '*');
      await send(path, { method: 'PUT', body: payload, headers });
    },
    async writeBinary(path, body, contentType) {
      await send(path, { method: 'PUT', body, headers: headersFor(contentType) });
    },
    async ensureDir() {},
    async deleteDir() {
      throw new FileSyncError(
        'OpenRead does not permanently delete R2 objects through library sync',
      );
    },
  };
  return provider;
}
