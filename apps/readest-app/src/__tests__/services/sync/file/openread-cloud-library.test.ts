// @vitest-environment node
import { fullMD5, partialMD5 } from '@/utils/md5';
import { afterEach, expect, test, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { RemoteLibraryIndex } from '@/services/sync/file/wire';
import { createOpenReadR2Provider } from '@/services/sync/file/openreadR2Provider';
import { FileSyncError } from '@/services/sync/file/provider';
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
const digest = await fullMD5(file);

function writer(initial: RemoteLibraryIndex | null = null) {
  let current = initial;
  return {
    pullLibraryIndex: vi.fn(async () => current),
    pushLibraryIndex: vi.fn(
      async (next: RemoteLibraryIndex, _imports?: { allowedDeletions: Map<string, number> }) => {
        current = next;
      },
    ),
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
      books: [expect.objectContaining({ hash: digest })],
      uploadedHashes: [digest],
    }),
    expect.objectContaining({ allowedDeletions: expect.any(Map) }),
  );
});

test('does not publish a failed upload, and reuses the committed binary on retry', async () => {
  const shelf = writer();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      new Response(null, {
        status: 200,
        headers: { 'Content-Length': String(file.size), ETag: '"' + digest + '"' },
      }),
    );
  vi.stubGlobal('fetch', fetcher);
  const provider = createOpenReadR2Provider();
  await expect(publishOpenReadBook(provider, shelf, book, file, null)).rejects.toMatchObject({
    status: 503,
  });
  expect(shelf.pushLibraryIndex).not.toHaveBeenCalled();
  await expect(publishOpenReadBook(provider, shelf, book, file, null)).resolves.toMatchObject({
    hash: digest,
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
  ).resolves.toMatchObject({ hash: digest });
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

test.each(['', 'extra'])('keeps sampled hash collisions separate (%s)', async (suffix) => {
  const a = new File(['a'.repeat(100000)], 'a.epub');
  const b = new File(['a'.repeat(99999) + 'b' + suffix], 'b.epub');
  const hash = await partialMD5(a);
  expect(await partialMD5(b)).toBe(hash);
  const legacy = { ...book, hash, uploadedAt: 1 };
  const shelf = writer({ schemaVersion: 1, updatedAt: 1, books: [legacy] });
  const provider = createOpenReadR2Provider();
  provider.head = vi.fn(async (path) => (path.includes(hash) ? { size: a.size } : null));
  provider.readBlob = vi.fn(async () => a);
  provider.createBook = vi.fn(async () => {});
  const row = await publishOpenReadBook(provider, shelf, { ...book, hash }, b, null);
  expect(row.hash).toBe(await fullMD5(b));
  expect(provider.createBook).toHaveBeenCalledWith(
    expect.stringContaining('/' + row.hash + '/'),
    b,
  );
});

test('keeps a verified legacy ID but skips stale queued restores', async () => {
  const legacy = { ...book, uploadedAt: 1 };
  const shelf = writer({ schemaVersion: 1, updatedAt: 1, books: [legacy] });
  const provider = createOpenReadR2Provider();
  provider.head = vi.fn(async () => ({ size: file.size }));
  provider.readBlob = vi.fn(async () => file);
  expect((await publishOpenReadBook(provider, shelf, book, file, null)).hash).toBe(book.hash);
  Object.assign(legacy, { deletedAt: 5 });
  await expect(
    publishOpenReadBook(provider, shelf, book, file, null, { digest, recovering: true }),
  ).rejects.toThrow('Deleted');
  expect(shelf.pushLibraryIndex).not.toHaveBeenCalled();
});

test('coalesces concurrent small uploads into one publication', async () => {
  const provider = createOpenReadR2Provider();
  provider.head = async () => null;
  provider.createBook = async () => {};
  const shelf = writer();
  const rows = await Promise.all(
    [file, new File(['abc'], 'second.epub')].map((f) =>
      publishOpenReadBook(provider, shelf, book, f, null),
    ),
  );
  expect(new Set(rows.map((row) => row.hash)).size).toBe(2);
  expect(shelf.pushLibraryIndex).toHaveBeenCalledTimes(1);
});

test.each([
  false,
  true,
])('replays a failed shelf response without uploading the body again (index committed: %s)', async (indexAlreadyWritten) => {
  const shelf = writer();
  const accept = shelf.pushLibraryIndex.getMockImplementation()!;
  shelf.pushLibraryIndex.mockImplementationOnce(async (row) => {
    if (indexAlreadyWritten) await accept(row);
    throw new FileSyncError('shelf write response lost', 'NETWORK');
  });
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 201 }))
    .mockResolvedValueOnce(
      new Response(null, {
        status: 200,
        headers: { 'Content-Length': String(file.size), ETag: '"' + digest + '"' },
      }),
    );
  vi.stubGlobal('fetch', fetcher);
  const provider = createOpenReadR2Provider();
  const context = { digest, recovering: true };
  await expect(publishOpenReadBook(provider, shelf, book, file, null, context)).rejects.toThrow(
    'shelf write response lost',
  );
  await expect(
    publishOpenReadBook(provider, shelf, book, file, null, context),
  ).resolves.toMatchObject({
    hash: digest,
    uploadedAt: expect.any(Number),
  });
  expect(shelf.pushLibraryIndex).toHaveBeenCalledTimes(indexAlreadyWritten ? 1 : 2);
  expect(fetcher.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(1);
});

test('explicit recovery can restore only the reviewed deletion without overwriting its previous file', async () => {
  const original = {
    ...book,
    hash: digest,
    sourceTitle: 'Existing original path',
    uploadedAt: 1,
    deletedAt: 200,
    coverHash: 'existing-cover',
  };
  const shelf = writer({ schemaVersion: 1, updatedAt: 200, books: [original] });
  const provider = createOpenReadR2Provider();
  provider.head = vi.fn(async () => ({ size: file.size, etag: '"' + digest + '"' }));
  provider.createBook = vi.fn(async () => {});
  provider.writeBlob = vi.fn(async () => {});

  await expect(
    publishOpenReadBook(provider, shelf, book, file, null, {
      digest,
      recovering: true,
      confirmedDeletion: { hash: digest, deletedAt: 100 },
    }),
  ).rejects.toMatchObject({ deletion: { hash: digest, deletedAt: 200 } });
  expect(provider.head).not.toHaveBeenCalled();
  expect(shelf.pushLibraryIndex).not.toHaveBeenCalled();

  await expect(
    publishOpenReadBook(provider, shelf, book, file, new Blob(['new cover']), {
      digest,
      recovering: true,
      confirmedDeletion: { hash: digest, deletedAt: 200 },
    }),
  ).resolves.toMatchObject({
    hash: digest,
    sourceTitle: original.sourceTitle,
    deletedAt: null,
    coverHash: original.coverHash,
  });
  expect(provider.head).toHaveBeenCalledWith(
    '/Readest/books/' + digest + '/Existing original path.epub',
  );
  expect(provider.createBook).not.toHaveBeenCalled();
  expect(provider.writeBlob).not.toHaveBeenCalled();
  expect(shelf.pushLibraryIndex.mock.calls[0]?.[1]?.allowedDeletions.get(digest)).toBe(200);
});

test('a renamed legacy body is verified and reuses the shelf ID and metadata without a write', async () => {
  const legacy = { ...book, uploadedAt: 1, coverHash: 'old-cover', sourceTitle: 'Original title' };
  const shelf = writer({ schemaVersion: 1, updatedAt: 1, books: [legacy] });
  const directory = '/Readest/books/' + legacy.hash;
  const actual = directory + '/renamed.EPUB';
  const provider = createOpenReadR2Provider();
  provider.head = vi.fn(async (path) =>
    path === actual ? { size: file.size, etag: 'unrelated' } : null,
  );
  provider.list = vi.fn(async () => [
    { name: 'cover.png', path: directory + '/cover.png', isDirectory: false },
    { name: 'renamed.EPUB', path: actual, isDirectory: false },
  ]);
  provider.readBlob = vi.fn(async (path) => (path === actual ? file : null));
  provider.createBook = vi.fn(async () => {});
  const result = await publishOpenReadBook(provider, shelf, book, file, null);
  expect(result).toEqual(legacy);
  expect(provider.list).toHaveBeenCalledWith(directory);
  expect(provider.readBlob).toHaveBeenCalledWith(actual);
  expect(provider.createBook).not.toHaveBeenCalled();
  expect(shelf.pushLibraryIndex).not.toHaveBeenCalled();
  await expect((await openOpenReadBook(result, provider)).text()).resolves.toBe(await file.text());
});

test('an ambiguous legacy directory cannot be adopted even if one object would verify', async () => {
  const legacy = { ...book, uploadedAt: 1 };
  const shelf = writer({ schemaVersion: 1, updatedAt: 1, books: [legacy] });
  const directory = '/Readest/books/' + legacy.hash;
  const names = ['a-different.epub', 'b-exact.epub'];
  const provider = createOpenReadR2Provider();
  provider.head = vi.fn(async (path) =>
    names.some((name) => path.endsWith(name))
      ? { size: file.size, etag: '"' + digest + '"' }
      : null,
  );
  provider.list = vi.fn(async () =>
    names.map((name) => ({ name, path: directory + '/' + name, isDirectory: false })),
  );
  provider.createBook = vi.fn(async () => {});
  const result = await publishOpenReadBook(provider, shelf, book, file, null);
  expect(result.hash).toBe(digest);
  expect(provider.head).not.toHaveBeenCalledWith(directory + '/b-exact.epub');
  expect(provider.createBook).toHaveBeenCalledWith('/Readest/books/' + digest + '/Test.epub', file);
});

test('a present mismatched canonical legacy body is not bypassed by a matching alternative', async () => {
  const legacy = { ...book, uploadedAt: 1 };
  const shelf = writer({ schemaVersion: 1, updatedAt: 1, books: [legacy] });
  const directory = '/Readest/books/' + legacy.hash;
  const canonical = directory + '/Test.epub';
  const provider = createOpenReadR2Provider();
  provider.head = vi.fn(async (path) =>
    path === canonical ? { size: file.size, etag: '"different"' } : null,
  );
  provider.readBlob = vi.fn(async () => new Blob(['different'.slice(0, file.size)]));
  provider.list = vi.fn(async () => [
    { name: 'matching.epub', path: directory + '/matching.epub', isDirectory: false },
  ]);
  provider.createBook = vi.fn(async () => {});
  expect((await publishOpenReadBook(provider, shelf, book, file, null)).hash).toBe(digest);
  expect(provider.list).not.toHaveBeenCalled();
  expect(provider.createBook).toHaveBeenCalledWith('/Readest/books/' + digest + '/Test.epub', file);
});

test('a missing deleted legacy body stays queued without writing a full-digest duplicate', async () => {
  const legacy = { ...book, deletedAt: 3 };
  const shelf = writer({ schemaVersion: 1, updatedAt: 3, books: [legacy] });
  const provider = createOpenReadR2Provider();
  provider.head = vi.fn(async () => null);
  provider.list = vi.fn(async () => []);
  provider.createBook = vi.fn(async () => {});
  await expect(
    publishOpenReadBook(provider, shelf, book, file, null, {
      digest,
      recovering: true,
    }),
  ).rejects.toMatchObject({ deletion: { hash: legacy.hash, legacyUnverified: true } });
  expect(provider.createBook).not.toHaveBeenCalled();
  expect(shelf.pushLibraryIndex).not.toHaveBeenCalled();
});

test('explicit queue recovery of a verified renamed legacy tombstone preserves the existing body and cover', async () => {
  const original = { ...book, deletedAt: 5, sourceTitle: 'Old title', coverHash: 'old-cover' };
  const shelf = writer({ schemaVersion: 1, updatedAt: 5, books: [original] });
  const directory = '/Readest/books/' + original.hash;
  const actual = directory + '/renamed.epub';
  const provider = createOpenReadR2Provider();
  provider.head = vi.fn(async (path) =>
    path === actual ? { size: file.size, etag: '"' + digest + '"' } : null,
  );
  provider.list = vi.fn(async () => [{ name: 'renamed.epub', path: actual, isDirectory: false }]);
  provider.createBook = vi.fn(async () => {});
  provider.writeBlob = vi.fn(async () => {});
  await expect(
    publishOpenReadBook(provider, shelf, book, file, new Blob(['another cover']), {
      digest,
      recovering: true,
      confirmedDeletion: { hash: original.hash, deletedAt: 5 },
    }),
  ).resolves.toMatchObject({
    hash: original.hash,
    sourceTitle: original.sourceTitle,
    deletedAt: null,
    coverHash: original.coverHash,
  });
  expect(provider.createBook).not.toHaveBeenCalled();
  expect(provider.writeBlob).not.toHaveBeenCalled();
  expect(shelf.pushLibraryIndex.mock.calls[0]?.[1]?.allowedDeletions.get(original.hash)).toBe(5);
});

test('direct reimport preserves the body path and cover of a matching deleted book', async () => {
  const deleted = {
    ...book,
    hash: digest,
    sourceTitle: 'Old title',
    coverHash: 'old-cover',
    deletedAt: 52,
  };
  const shelf = writer({ schemaVersion: 1, updatedAt: 52, books: [deleted] });
  const provider = createOpenReadR2Provider();
  provider.head = vi.fn(async () => ({ size: file.size, etag: '"' + digest + '"' }));
  provider.createBook = vi.fn(async () => {});
  provider.writeBlob = vi.fn(async () => {});
  const restored = await publishOpenReadBook(
    provider,
    shelf,
    { ...book, sourceTitle: 'New title' },
    file,
    new Blob(['other-cover']),
  );
  expect(restored).toMatchObject({
    hash: digest,
    deletedAt: null,
    sourceTitle: 'Old title',
    coverHash: 'old-cover',
  });
  expect(provider.head).toHaveBeenCalledWith('/Readest/books/' + digest + '/Old title.epub');
  expect(provider.createBook).not.toHaveBeenCalled();
  expect(provider.writeBlob).not.toHaveBeenCalled();
  expect(shelf.pushLibraryIndex.mock.calls[0]?.[1]?.allowedDeletions.get(digest)).toBe(52);
});

test('a queue replay detects a peer deletion after checking the existing body', async () => {
  const member = { ...book, hash: digest, uploadedAt: 1 };
  const envelope = { schemaVersion: 1 as const, updatedAt: 1, books: [member] };
  const shelf = writer(envelope);
  shelf.pullLibraryIndex.mockResolvedValueOnce(envelope).mockResolvedValueOnce({
    ...envelope,
    updatedAt: 42,
    books: [{ ...member, deletedAt: 42 }],
  });
  const provider = createOpenReadR2Provider();
  provider.head = vi.fn(async () => ({ size: file.size, etag: '"' + digest + '"' }));
  await expect(
    publishOpenReadBook(provider, shelf, book, file, null, { digest, recovering: true }),
  ).rejects.toMatchObject({ deletion: { hash: digest, deletedAt: 42 } });
  expect(shelf.pushLibraryIndex).not.toHaveBeenCalled();
});
