// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { RemoteLibraryIndex } from '@/services/sync/file/wire';
import { createOpenReadR2Provider } from '@/services/sync/file/openreadR2Provider';
import {
  openOpenReadBook,
  publishOpenReadBook,
  readOpenReadShelfBook,
} from '@/services/sync/file/openreadCloudLibrary';

const book: Book = {
  hash: 'h1',
  format: 'EPUB',
  title: 'Test',
  sourceTitle: 'Test',
  author: 'Reader',
  createdAt: 1,
  updatedAt: 1,
};
const file = new File(['contents'], 'source.epub', { type: 'application/epub+zip' });

function writer(initial: RemoteLibraryIndex | null = null) {
  let current = initial;
  return {
    pullLibraryIndex: vi.fn(async () => current),
    pushLibraryIndex: vi.fn(async (next: RemoteLibraryIndex) => {
      current = next;
    }),
  };
}
afterEach(() => vi.unstubAllGlobals());

test('uploads the original File before publishing one cloud shelf row without a local download claim', async () => {
  const shelf = writer();
  const fetcher = vi.fn(async (_path: string, init: RequestInit) => {
    expect(shelf.pushLibraryIndex).not.toHaveBeenCalled();
    if (init.method === 'HEAD') return new Response(null, { status: 404 });
    expect(init.body).toBe(file);
    return new Response(null, { status: 201 });
  });
  vi.stubGlobal('fetch', fetcher);
  const result = await publishOpenReadBook(createOpenReadR2Provider(), shelf, book, file, null);
  expect(result.downloadedAt).toBeNull();
  expect(result.uploadedAt).toBeGreaterThan(0);
  expect(shelf.pushLibraryIndex).toHaveBeenCalledWith(
    expect.objectContaining({
      books: [expect.objectContaining({ hash: 'h1' })],
      uploadedHashes: ['h1'],
    }),
  );
});

test('does not publish a failed upload, and reuses the committed binary on retry', async () => {
  const shelf = writer();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      new Response(null, { status: 200, headers: { 'Content-Length': String(file.size) } }),
    );
  vi.stubGlobal('fetch', fetcher);
  const provider = createOpenReadR2Provider();
  await expect(publishOpenReadBook(provider, shelf, book, file, null)).rejects.toMatchObject({
    status: 503,
  });
  expect(shelf.pushLibraryIndex).not.toHaveBeenCalled();
  await expect(publishOpenReadBook(provider, shelf, book, file, null)).resolves.toMatchObject({
    hash: 'h1',
  });
  expect(shelf.pushLibraryIndex).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(1);
});

test('opens directly from the Worker when an older object has a different title', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(
      Response.json([{ path: '/Readest/books/h1/Original.epub', isDirectory: false }]),
    )
    .mockResolvedValueOnce(
      new Response('remote bytes', { headers: { 'Content-Type': 'application/epub+zip' } }),
    );
  vi.stubGlobal('fetch', fetcher);
  expect(await (await openOpenReadBook(book)).text()).toBe('remote bytes');
  expect(fetcher.mock.calls[2]?.[0]).toBe('/api/openread/files/Readest/books/h1/Original.epub');
});

test('keeps the selected file and retries an interrupted request when the OS still reports online', async () => {
  const shelf = writer();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError('connection reset'))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 201 })),
  );
  await expect(
    publishOpenReadBook(createOpenReadR2Provider(), shelf, book, file, null),
  ).resolves.toMatchObject({ hash: 'h1' });
  expect(shelf.pushLibraryIndex).toHaveBeenCalledTimes(1);
});

test('resolves a cold reader link through the same-origin shelf without importing device-local fields', async () => {
  const target = 'b'.repeat(32);
  const fetcher = vi.fn(async () =>
    Response.json({
      schemaVersion: 1,
      books: [
        { ...book, hash: 'a'.repeat(32), deletedAt: 10 },
        { ...book, hash: target, filePath: '/old/device.epub', downloadedAt: 12, uploadedAt: 15 },
      ],
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  const resolved = await readOpenReadShelfBook(target);
  expect(resolved).toMatchObject({ hash: target, uploadedAt: 15 });
  expect(resolved).not.toHaveProperty('filePath');
  expect(resolved).not.toHaveProperty('downloadedAt');
  await expect(readOpenReadShelfBook('a'.repeat(32))).resolves.toBeUndefined();
  await expect(readOpenReadShelfBook('invalid')).resolves.toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher).toHaveBeenCalledWith(
    '/api/openread/files/Readest/library.json',
    expect.objectContaining({ credentials: 'same-origin' }),
  );
});
