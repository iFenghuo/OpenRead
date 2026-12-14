// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createOpenReadR2Provider } from '@/services/sync/file/openreadR2Provider';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('reads built-in storage on the same origin and never caches it', async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response('book'));
  vi.stubGlobal('fetch', fetchMock);
  const provider = createOpenReadR2Provider();
  await expect(provider.readText('/Readest/books/x/书 #1.epub')).resolves.toBe('book');
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/openread/files/Readest/books/x/%E4%B9%A6%20%231.epub',
    expect.objectContaining({
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'manual',
    }),
  );
});

test('distinguishes an empty library from authorization and precondition failures', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response('', { status: 404 }))
    .mockResolvedValueOnce(new Response('', { status: 401 }))
    .mockResolvedValueOnce(new Response('', { status: 412 }));
  vi.stubGlobal('fetch', fetchMock);
  const provider = createOpenReadR2Provider();
  const path = '/Readest/library.json';
  await expect(provider.readVersionedText(path)).resolves.toEqual({
    conditional: true,
    etag: null,
    text: null,
  });
  await expect(provider.readVersionedText(path)).rejects.toMatchObject({ code: 'AUTH_FAILED' });
  await expect(provider.writeVersionedText(path, '{}', '"x"')).rejects.toMatchObject({
    code: 'CONFLICT',
  });
  expect(fetchMock.mock.calls[2]?.[1].headers.get('If-Match')).toBe('"x"');
});

test('uses the R2 write version when the edge weakens the HTTP ETag', async () => {
  const path = '/Readest/library.json';
  const version = '"0123456789abcdef0123456789abcdef"';
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      new Response('{}', {
        headers: { ETag: `W/${version}`, 'X-OpenRead-Object-Version': version },
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 201 }));
  vi.stubGlobal('fetch', fetchMock);
  const provider = createOpenReadR2Provider();
  const object = await provider.readVersionedText(path);
  expect(object).toEqual({ text: '{}', etag: version, conditional: true });
  await provider.writeVersionedText(path, '{}', object.etag);
  expect(fetchMock.mock.calls[1]?.[1].headers.get('If-Match')).toBe(version);
});

test('a request deadline aborts the actual in-flight upload', async () => {
  const timeout = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
  const fetchMock = vi.fn(
    (_path: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const provider = createOpenReadR2Provider();
  const upload = provider.createBook('/Readest/books/x/a.epub', new File(['book'], 'a.epub'));
  const outcome = expect(upload).rejects.toMatchObject({ code: 'NETWORK' });
  expect(fetchMock.mock.calls[0]?.[1].signal).toBe(timeout.signal);
  timeout.abort(new DOMException('Timed out', 'TimeoutError'));
  await outcome;
});

test('a timeout is classified as a network failure after response headers arrive', async () => {
  const timeout = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (_path: string, init: RequestInit) =>
        new Response(
          new ReadableStream({
            start(controller) {
              init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), {
                once: true,
              });
            },
          }),
        ),
    ),
  );
  const provider = createOpenReadR2Provider();
  const download = provider.readBlob('/Readest/books/x/a.epub');
  const outcome = expect(download).rejects.toMatchObject({ code: 'NETWORK' });
  await Promise.resolve();
  timeout.abort(new DOMException('Timed out', 'TimeoutError'));
  await outcome;
});

describe('legacy browsers without AbortSignal.timeout', () => {
  const nativeTimeout = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');

  beforeEach(() => {
    Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: undefined });
    vi.useFakeTimers();
  });

  afterEach(() => {
    if (nativeTimeout) Object.defineProperty(AbortSignal, 'timeout', nativeTimeout);
    else Reflect.deleteProperty(AbortSignal, 'timeout');
    vi.useRealTimers();
  });

  test('can read or upload and does not keep timers after successful or rejected requests', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('book'))
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = createOpenReadR2Provider();
    await expect(provider.readText('/Readest/books/x/a.epub')).resolves.toBe('book');
    await expect(
      provider.createBook('/Readest/books/x/a.epub', new File(['book'], 'a.epub')),
    ).resolves.toBeUndefined();
    await expect(provider.readText('/Readest/books/x/a.epub')).rejects.toMatchObject({
      code: 'AUTH_FAILED',
    });
    expect(fetchMock.mock.calls.every(([, init]) => init.signal instanceof AbortSignal)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('keeps its abort timer until a response body finishes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (_path: string, init: RequestInit) =>
          new Response(
            new ReadableStream({
              start(controller) {
                init.signal?.addEventListener(
                  'abort',
                  () => controller.error(init.signal?.reason),
                  { once: true },
                );
              },
            }),
          ),
      ),
    );
    const provider = createOpenReadR2Provider();
    const outcome = expect(provider.readBlob('/Readest/books/x/a.epub')).rejects.toMatchObject({
      code: 'NETWORK',
    });
    await vi.advanceTimersByTimeAsync(299999);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await outcome;
    expect(vi.getTimerCount()).toBe(0);
  });
});

const bookPath = '/Readest/books/test/book.epub';
const bookBytes = new TextEncoder().encode('book').buffer;

test('creates a missing book with If-None-Match, including its full local bytes', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 201 }));
  vi.stubGlobal('fetch', fetchMock);

  await expect(createOpenReadR2Provider().ensureImmutableBook(bookPath, bookBytes)).resolves.toBe(
    'created',
  );
  expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(['HEAD', 'PUT']);
  const [, put] = fetchMock.mock.calls[1]!;
  expect(new Headers(put.headers).get('If-None-Match')).toBe('*');
  expect(await put.body.text()).toBe('book');
});

test('skips the upload using the matching R2 full-content ETag', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(
    new Response(null, {
      headers: {
        'Content-Length': '4',
        ETag: 'W/"821f03288846297c2cf43c34766a38f7"',
        'X-OpenRead-Object-Version': '"821f03288846297c2cf43c34766a38f7"',
      },
    }),
  );
  vi.stubGlobal('fetch', fetchMock);

  await expect(createOpenReadR2Provider().ensureImmutableBook(bookPath, bookBytes)).resolves.toBe(
    'remote-matches',
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test.each([
  'text',
  null,
])('preserves an existing same-size book when verified bytes are %s', async (text) => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { headers: { 'Content-Length': '4' } }))
    .mockResolvedValueOnce(new Response(text, { status: text === null ? 404 : 200 }));
  vi.stubGlobal('fetch', fetchMock);

  await expect(
    createOpenReadR2Provider().ensureImmutableBook(bookPath, bookBytes),
  ).rejects.toMatchObject({
    code: 'CONFLICT',
    status: 412,
  });
  expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(['HEAD', undefined]);
});

test('preserves a different-size book without sending its local body', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { headers: { 'Content-Length': '100' } }));
  vi.stubGlobal('fetch', fetchMock);

  await expect(
    createOpenReadR2Provider().ensureImmutableBook(bookPath, bookBytes),
  ).rejects.toMatchObject({
    code: 'CONFLICT',
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('verifies the winner byte-for-byte after a concurrent create with a multipart ETag', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 412 }))
    .mockResolvedValueOnce(
      new Response(null, {
        headers: { 'Content-Length': '4', ETag: '"00000000000000000000000000000000-2"' },
      }),
    )
    .mockResolvedValueOnce(new Response('book'));
  vi.stubGlobal('fetch', fetchMock);

  await expect(createOpenReadR2Provider().ensureImmutableBook(bookPath, bookBytes)).resolves.toBe(
    'remote-matches',
  );
  expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual([
    'HEAD',
    'PUT',
    'HEAD',
    undefined,
  ]);
  expect(new Headers(fetchMock.mock.calls[1]?.[1].headers).get('If-None-Match')).toBe('*');
});

test('never retries as an overwrite if the concurrent object still cannot be verified', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 412 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', fetchMock);

  await expect(
    createOpenReadR2Provider().ensureImmutableBook(bookPath, bookBytes),
  ).rejects.toMatchObject({
    code: 'CONFLICT',
    status: 412,
  });
  expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(['HEAD', 'PUT', 'HEAD']);
});

test.each([
  'AUTH_FAILED',
  'NETWORK',
])('propagates %s on HEAD without sending a PUT', async (code) => {
  const fetchMock = vi.fn();
  if (code === 'NETWORK') fetchMock.mockRejectedValueOnce(new Error('Transient failure'));
  else fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal('fetch', fetchMock);

  await expect(
    createOpenReadR2Provider().ensureImmutableBook(bookPath, bookBytes),
  ).rejects.toMatchObject({
    code,
  });
  expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(['HEAD']);
});
