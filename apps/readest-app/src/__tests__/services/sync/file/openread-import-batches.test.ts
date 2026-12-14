// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest';
import type { Book } from '@/types/book';
import { publishOpenReadBook } from '@/services/sync/file/openreadCloudLibrary';
import { createOpenReadR2Provider } from '@/services/sync/file/openreadR2Provider';
import { FileSyncEngine } from '@/services/sync/file/engine';
import type { LocalStore } from '@/services/sync/file/localStore';

const peer: Book = {
  hash: 'f'.repeat(32),
  format: 'EPUB',
  title: 'Previously synced',
  author: 'Fixture',
  createdAt: 1,
  updatedAt: 1,
  uploadedAt: 1,
};

function mockBucket() {
  let version = 1;
  let index = JSON.stringify({ schemaVersion: 1, updatedAt: 1, books: [peer] });
  const bodies = new Map<string, Blob>();
  const calls = { indexGet: 0, indexPut: 0, bookHead: 0, bookPut: 0 };
  const etag = () => '"' + String(version) + '"';
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    if (path.endsWith('/library.json')) {
      if (!init.method || init.method === 'GET') {
        calls.indexGet++;
        return new Response(index, { headers: { ETag: etag() } });
      }
      expect(init.method).toBe('PUT');
      expect(headers.get('If-Match')).toBe(etag());
      if (!(init.body instanceof Blob)) throw new Error('Expected streamed index');
      calls.indexPut++;
      index = await init.body.text();
      version++;
      return new Response(null, { status: 201 });
    }
    if (init.method === 'HEAD') {
      calls.bookHead++;
      const body = bodies.get(path);
      return body
        ? new Response(null, { headers: { 'Content-Length': String(body.size) } })
        : new Response(null, { status: 404 });
    }
    if (init.method === 'PUT') {
      calls.bookPut++;
      expect(headers.get('If-None-Match')).toBe('*');
      if (bodies.has(path)) return new Response(null, { status: 412 });
      if (!(init.body instanceof Blob)) throw new Error('Expected streamed book');
      bodies.set(path, init.body);
      return new Response(null, { status: 201 });
    }
    const body = bodies.get(path);
    return body ? new Response(body) : new Response(null, { status: 404 });
  });
  return { calls, bodies, read: () => JSON.parse(index) as { books: Book[] } };
}

const recipe = (index: number) => ({
  book: {
    ...peer,
    hash: '0'.repeat(32),
    title: 'Fixture ' + index,
    sourceTitle: 'Fixture ' + index,
  },
  file: new File(['synthetic book body ' + index], 'fixture.epub'),
});

afterEach(() => vi.unstubAllGlobals());

test.each([
  10, 100, 500, 1000,
])('preserves all %i imports and shares index reads and conditionals in batches of six', async (total) => {
  const bucket = mockBucket();
  const provider = createOpenReadR2Provider();
  const engine = new FileSyncEngine(provider, {} as LocalStore);
  for (let start = 0; start < total; start += 6) {
    await Promise.all(
      Array.from({ length: Math.min(6, total - start) }, (_, offset) => {
        const { book, file } = recipe(start + offset);
        return publishOpenReadBook(provider, engine, book, file, null);
      }),
    );
  }
  expect(bucket.bodies.size).toBe(total);
  expect(bucket.read().books).toContainEqual(peer);
  expect(new Set(bucket.read().books.map((book) => book.hash)).size).toBe(total + 1);
  expect(bucket.calls).toEqual({
    indexGet: 2 * Math.ceil(total / 6),
    indexPut: Math.ceil(total / 6),
    bookHead: total,
    bookPut: total,
  });
}, 30_000);

test('does not upload another body for an identical file with an existing shelf row', async () => {
  const bucket = mockBucket();
  const provider = createOpenReadR2Provider();
  const engine = new FileSyncEngine(provider, {} as LocalStore);
  const { book, file } = recipe(1);
  const first = await publishOpenReadBook(provider, engine, book, file, null);
  const same = await publishOpenReadBook(
    provider,
    engine,
    { ...book, sourceTitle: 'Renamed input' },
    new File([file], 'renamed.epub'),
    null,
  );
  expect(same.hash).toBe(first.hash);
  expect(bucket.calls.bookPut).toBe(1);
  expect(bucket.calls.indexPut).toBe(1);
  expect(bucket.read().books).toHaveLength(2);
});
