// @vitest-environment node
import { expect, test } from 'vitest';
import type { Book, BookConfig, BookNote } from '@/types/book';
import { FileSyncEngine } from '@/services/sync/file/engine';
import { FileSyncError, type FileSyncProvider } from '@/services/sync/file/provider';
import type { LocalStore } from '@/services/sync/file/localStore';
import { buildRemotePayload, type RemoteLibraryIndex } from '@/services/sync/file/wire';

const book = (hash: string): Book => ({
  hash,
  format: 'EPUB',
  title: hash,
  sourceTitle: hash,
  author: 'Test',
  createdAt: 1,
  updatedAt: 1,
});
const note = (id: string): BookNote => ({
  id,
  bookHash: 'book',
  type: 'annotation',
  cfi: 'epubcfi(/6/2)',
  text: id,
  note: '',
  createdAt: 1,
  updatedAt: 1,
});
const config = (id: string, updatedAt: number): BookConfig => ({
  updatedAt,
  location: id,
  booknotes: [note(id)],
});
const index = (...books: Book[]): RemoteLibraryIndex => ({
  schemaVersion: 1,
  updatedAt: 1,
  books,
});

function concurrentProvider(initial: string | null, concurrent: string) {
  let value = initial;
  let version = initial === null ? 0 : 1;
  const writes: Array<string | null> = [];
  const provider = {
    rootPath: '/',
    readText: async (_path: string) => value,
    readVersionedText: async () => ({
      text: value,
      etag: version ? `"${version}"` : null,
      conditional: true,
    }),
    writeVersionedText: async (_path: string, body: string, etag: string | null) => {
      writes.push(etag);
      if (writes.length === 1) {
        value = concurrent;
        version += 1;
      }
      if (etag !== (version ? `"${version}"` : null)) {
        throw new FileSyncError('changed', 'CONFLICT', 412);
      }
      value = body;
      version += 1;
    },
    readBinary: async () => null,
    head: async () => null,
    list: async () => [],
    writeText: async (_path: string, body: string) => {
      value = body;
    },
    writeBinary: async () => {},
    ensureDir: async () => {},
    deleteDir: async () => {},
  } satisfies FileSyncProvider & Record<string, unknown>;
  return { provider, writes, read: () => JSON.parse(value ?? '{}') };
}

test('keeps another device’s note and newer position after a concurrent write', async () => {
  const b = book('book');
  const backend = concurrentProvider(
    JSON.stringify(buildRemotePayload(b, config('previous', 5), 'peer')),
    JSON.stringify(buildRemotePayload(b, config('peer', 20), 'peer')),
  );
  await new FileSyncEngine(backend.provider, {} as LocalStore).pushBookConfig(
    b,
    config('mine', 10),
    'mine',
  );
  expect(backend.read().location ?? backend.read().config.location).toBe('peer');
  expect(
    backend
      .read()
      .booknotes.map((n: BookNote) => n.id)
      .sort(),
  ).toEqual(['mine', 'peer']);
  expect(backend.writes).toEqual(['"1"', '"2"']);
});

test('does not erase a peer’s new library when two clients create the index at once', async () => {
  const backend = concurrentProvider(null, JSON.stringify(index(book('peer'))));
  await new FileSyncEngine(backend.provider, {} as LocalStore).pushLibraryIndex(
    index(book('mine')),
  );
  expect(
    backend
      .read()
      .books.map((b: Book) => b.hash)
      .sort(),
  ).toEqual(['mine', 'peer']);
  expect(backend.writes).toEqual([null, '"1"']);
});

test('does not replace a damaged existing index', async () => {
  const backend = concurrentProvider('{broken', '');
  const engine = new FileSyncEngine(backend.provider, {} as LocalStore);
  await expect(engine.pushLibraryIndex(index(book('mine')))).rejects.toMatchObject({
    code: 'CONFLICT',
  });
  expect(backend.writes).toEqual([]);
  await expect(backend.provider.readText('/')).resolves.toBe('{broken');
});

test('a later note edit does not publish an older reading position', async () => {
  const b = book('book');
  const peer = JSON.stringify(
    buildRemotePayload(
      b,
      {
        ...config('peer', 20),
        readingProgressUpdatedAt: 20,
      } as BookConfig,
      'peer',
    ),
  );
  const backend = concurrentProvider(peer, peer);
  await new FileSyncEngine(backend.provider, {} as LocalStore).pushBookConfig(
    b,
    {
      ...config('mine', 30),
      readingProgressUpdatedAt: 5,
    } as BookConfig,
    'mine',
  );
  expect(backend.read().config.location).toBe('peer');
  expect(
    backend
      .read()
      .booknotes.map((n: BookNote) => n.id)
      .sort(),
  ).toEqual(['mine', 'peer']);
});

test('a concurrent delete wins over the timestamp of a queued publication', async () => {
  const peer = { ...book('mine'), deletedAt: 20 };
  const backend = concurrentProvider(
    JSON.stringify(index(book('mine'))),
    JSON.stringify(index(peer)),
  );
  await new FileSyncEngine(backend.provider, {} as LocalStore).pushLibraryIndex(
    index({ ...book('mine'), updatedAt: 100 }),
    { allowedDeletions: new Map() },
  );
  expect(backend.read().books[0].deletedAt).toBe(20);
});
