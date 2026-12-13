// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest';
import { createOpenReadR2Provider } from '@/services/sync/file/openreadR2Provider';

afterEach(() => vi.unstubAllGlobals());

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
