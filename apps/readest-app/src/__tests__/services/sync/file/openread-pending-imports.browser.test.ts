import { afterEach, expect, test, vi } from 'vitest';
import type { Book } from '@/types/book';
import { fullMD5 } from '@/utils/md5';
import { FileSyncError } from '@/services/sync/file/provider';
import {
  createOpenReadR2Provider,
  MetadataLimitError,
} from '@/services/sync/file/openreadR2Provider';
import {
  cancelOpenReadPendingImport,
  exportOpenReadPendingImport,
  listOpenReadPendingImports,
  publishPendingOpenReadImport,
  resumeOpenReadImports,
  retryOpenReadPendingImport,
  SupersededImport,
} from '@/services/sync/file/openreadPendingImports';

const makeBook = (): Book => ({
  hash: crypto.randomUUID(),
  title: 'OpenRead pending upload test',
  sourceTitle: 'OpenRead pending upload test',
  author: '',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
});

function openQueue() {
  return new Promise<IDBDatabase>((ok, fail) => {
    const open = indexedDB.open('OpenReadPendingImports', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('books', { keyPath: 'hash' });
    open.onsuccess = () => ok(open.result);
    open.onerror = () => fail(open.error);
  });
}

async function readQueued(digest: string) {
  const db = await openQueue();
  try {
    const read = db.transaction('books').objectStore('books').get(digest);
    return await new Promise<{ file: File; pausedByDeletion?: boolean; failureKind?: string }>(
      (ok, fail) => {
        read.onsuccess = () => ok(read.result);
        read.onerror = () => fail(read.error);
      },
    );
  } finally {
    db.close();
  }
}

function startClock(time = 1_000_000) {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const now = vi.spyOn(Date, 'now').mockReturnValue(time);
  return (milliseconds: number) => now.mockReturnValue(time + milliseconds);
}

async function distinctFiles(earlier: string, later: string) {
  const a = new File([earlier], 'a.epub');
  const b = new File([later], 'b.epub');
  return (await fullMD5(a)) < (await fullMD5(b)) ? ([a, b] as const) : ([b, a] as const);
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  const db = await openQueue();
  try {
    const tx = db.transaction('books', 'readwrite');
    tx.objectStore('books').clear();
    await new Promise<void>((ok, fail) => {
      tx.oncomplete = () => ok();
      tx.onabort = () => fail(tx.error);
    });
  } finally {
    db.close();
  }
});

test('recovers selected bytes from IndexedDB and clears them only after R2 commits', async () => {
  const advance = startClock();
  const book = makeBook();
  const source = new File(['fixture bytes'], 'fixture.epub', { type: 'application/epub+zip' });
  const interrupted = vi.fn().mockRejectedValue(new FileSyncError('offline', 'NETWORK'));
  await expect(publishPendingOpenReadImport(book, source, null, interrupted)).rejects.toThrow(
    'offline',
  );

  const finish = vi.fn(async (stored: Book, file: File) => {
    expect(stored?.hash).toBe(book.hash);
    expect(file.name).toBe(source.name);
    expect(file.type).toBe(source.type);
    expect(await file.text()).toBe('fixture bytes');
    return { ...stored, uploadedAt: 100 };
  });
  await expect(resumeOpenReadImports(finish)).resolves.toEqual([]);
  expect(finish).not.toHaveBeenCalled();
  advance(60_000);
  await expect(resumeOpenReadImports(finish)).resolves.toEqual([{ ...book, uploadedAt: 100 }]);
  await expect(resumeOpenReadImports(finish)).resolves.toEqual([]);
  expect(finish).toHaveBeenCalledTimes(1);
});

test('parks a permanently rejected upload without discarding its bytes', async () => {
  const file = new File(['fixture'], 'fixture.epub');
  const rejected = vi.fn().mockRejectedValue(new FileSyncError('too large', 'UNKNOWN', 413));
  await expect(publishPendingOpenReadImport(makeBook(), file, null, rejected)).rejects.toThrow(
    'too large',
  );
  const publish = vi.fn();
  await expect(resumeOpenReadImports(publish)).resolves.toEqual([]);
  expect(publish).not.toHaveBeenCalled();
  const stored = await readQueued(await fullMD5(file));
  expect(stored.failureKind).toBe('terminal');
  expect(await stored.file.text()).toBe('fixture');
});

test('a metadata limit keeps the original file and two recoveries only commit once', async () => {
  const advance = startClock();
  const file = new File(['persistent'], 'large.epub');
  await expect(
    publishPendingOpenReadImport(makeBook(), file, null, async () => {
      throw new MetadataLimitError();
    }),
  ).rejects.toThrow('metadata');
  const publish = vi.fn(async (book: Book) => book);
  advance(300_000);
  await Promise.all([resumeOpenReadImports(publish), resumeOpenReadImports(publish)]);
  expect(publish).toHaveBeenCalledTimes(1);
});

test('a legacy queued file is rehashed and parked after a peer deletion', async () => {
  const book = makeBook();
  const file = new File(['legacy bytes'], 'old.epub');
  const db = await openQueue();
  try {
    const tx = db.transaction('books', 'readwrite');
    tx.objectStore('books').put({ hash: book.hash, revision: 'old', book, file, cover: null });
    await new Promise<void>((ok, fail) => {
      tx.oncomplete = () => ok();
      tx.onabort = () => fail(tx.error);
    });
    const publish = vi.fn().mockRejectedValue(new SupersededImport());
    await resumeOpenReadImports(publish);
    await resumeOpenReadImports(publish);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0]?.[3]).toEqual({ digest: await fullMD5(file), recovering: true });
    const read = db.transaction('books').objectStore('books').get(book.hash);
    const stored = await new Promise<{ file: File; pausedByDeletion: boolean }>((ok, fail) => {
      read.onsuccess = () => ok(read.result);
      read.onerror = () => fail(read.error);
    });
    expect(stored.pausedByDeletion).toBe(true);
    expect(await stored.file.text()).toBe('legacy bytes');
  } finally {
    db.transaction('books', 'readwrite').objectStore('books').delete(book.hash);
    db.close();
  }
});

test('honors Retry-After, backs off again, and completes an unrelated eligible row', async () => {
  const advance = startClock();
  const [slow, other] = await distinctFiles('rate limited', 'unrelated');
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(null, {
        status: 429,
        headers: { 'Retry-After': '90' },
      }),
    ),
  );
  await expect(
    publishPendingOpenReadImport(makeBook(), slow, null, async () => {
      await createOpenReadR2Provider().createBook('/Readest/books/x/a.epub', slow);
      throw new Error('Expected rate-limit response');
    }),
  ).rejects.toMatchObject({ status: 429 });
  const unavailable = new FileSyncError('storage temporarily unavailable', 'UNKNOWN', 503);
  const otherBook = makeBook();
  await expect(
    publishPendingOpenReadImport(otherBook, other, null, async () => {
      throw unavailable;
    }),
  ).rejects.toBe(unavailable);

  const publish = vi.fn(async (book: Book, file: File) => {
    if (file.name === slow.name) throw unavailable;
    return { ...book, uploadedAt: 1 };
  });
  advance(60_000);
  await expect(resumeOpenReadImports(publish)).resolves.toEqual([{ ...otherBook, uploadedAt: 1 }]);
  advance(89_000);
  await expect(resumeOpenReadImports(publish)).resolves.toEqual([]);
  expect(publish).toHaveBeenCalledTimes(1);
  advance(90_000);
  await expect(resumeOpenReadImports(publish)).resolves.toEqual([]);
  expect(publish).toHaveBeenCalledTimes(2);
  advance(209_000);
  await resumeOpenReadImports(publish);
  expect(publish).toHaveBeenCalledTimes(2);
  advance(210_000);
  const finish = vi.fn(async (book: Book) => ({ ...book, uploadedAt: 1 }));
  await expect(resumeOpenReadImports(finish)).resolves.toHaveLength(1);
  expect(finish).toHaveBeenCalledTimes(1);
});

test('skips a busy cross-tab lock, then recovers it on another pass', async () => {
  const advance = startClock();
  const [busy, other] = await distinctFiles('busy lock', 'available lock');
  const busyBook = makeBook();
  const otherBook = makeBook();
  const fail = async () => {
    throw new FileSyncError('offline', 'NETWORK');
  };
  await expect(publishPendingOpenReadImport(busyBook, busy, null, fail)).rejects.toThrow('offline');
  await expect(publishPendingOpenReadImport(otherBook, other, null, fail)).rejects.toThrow(
    'offline',
  );
  advance(60_000);

  const digest = await fullMD5(busy);
  const publish = vi.fn(async (book: Book) => ({ ...book, uploadedAt: 1 }));
  await navigator.locks.request('openread-upload-' + digest, async () => {
    await expect(resumeOpenReadImports(publish)).resolves.toEqual([
      { ...otherBook, uploadedAt: 1 },
    ]);
  });
  await expect(resumeOpenReadImports(publish)).resolves.toEqual([{ ...busyBook, uploadedAt: 1 }]);
});

test('a job-level metadata limit and a scoped 403 never stop later jobs', async () => {
  const advance = startClock();
  const [first, second] = await distinctFiles('metadata at limit', 'independent upload');
  const firstBook = makeBook();
  const secondBook = makeBook();
  const fail = async () => {
    throw new FileSyncError('offline', 'NETWORK');
  };
  await expect(publishPendingOpenReadImport(firstBook, first, null, fail)).rejects.toThrow(
    'offline',
  );
  await expect(publishPendingOpenReadImport(secondBook, second, null, fail)).rejects.toThrow(
    'offline',
  );
  advance(60_000);
  await expect(
    resumeOpenReadImports(async (book) => {
      if (book.hash === firstBook.hash) throw new MetadataLimitError();
      throw new FileSyncError('outside storage', 'AUTH_FAILED', 403);
    }),
  ).resolves.toEqual([]);
  expect((await readQueued(await fullMD5(first))).failureKind).toBe('metadata');
  expect((await readQueued(await fullMD5(second))).failureKind).toBe('terminal');
});

test('expired session stops the pass but does not delay recovery after re-unlock', async () => {
  const [first, second] = await distinctFiles('expired session', 'other job');
  const firstBook = makeBook();
  const secondBook = makeBook();
  const auth = new FileSyncError('site session expired', 'AUTH_FAILED', 401);
  const fail = vi.fn().mockRejectedValue(auth);
  await expect(publishPendingOpenReadImport(firstBook, first, null, fail)).rejects.toBe(auth);
  await expect(publishPendingOpenReadImport(secondBook, second, null, fail)).rejects.toBe(auth);
  fail.mockClear();
  await expect(resumeOpenReadImports(fail)).resolves.toEqual([]);
  expect(fail).toHaveBeenCalledTimes(1);
  const finish = vi.fn(async (book: Book) => ({ ...book, uploadedAt: 1 }));
  await expect(resumeOpenReadImports(finish)).resolves.toHaveLength(2);
});

test('inventory and actions protect the latest revision and retain original download bytes', async () => {
  const failure = vi.fn().mockRejectedValue(new FileSyncError('offline', 'NETWORK'));
  const book = makeBook();
  await expect(
    publishPendingOpenReadImport(book, new File(['the same bytes'], 'earlier.epub'), null, failure),
  ).rejects.toThrow('offline');
  const [stale] = await listOpenReadPendingImports();
  expect(stale).toMatchObject({ filename: 'earlier.epub', state: 'retry', code: 'NETWORK' });
  if (!stale) throw new Error('Expected a queued file');

  await expect(
    publishPendingOpenReadImport(book, new File(['the same bytes'], 'latest.epub'), null, failure),
  ).rejects.toThrow('offline');
  const [latest] = await listOpenReadPendingImports();
  expect(latest?.revision).not.toBe(stale.revision);
  if (!latest) throw new Error('Expected the newer queue row');

  const publish = vi.fn();
  await expect(retryOpenReadPendingImport(stale, publish)).resolves.toEqual({ status: 'changed' });
  await expect(exportOpenReadPendingImport(stale)).resolves.toEqual({ status: 'changed' });
  await expect(cancelOpenReadPendingImport(stale)).resolves.toEqual({ status: 'changed' });
  expect(publish).not.toHaveBeenCalled();
  await navigator.locks.request('openread-upload-' + latest.hash, async () => {
    await expect(listOpenReadPendingImports()).resolves.toMatchObject([{ state: 'busy' }]);
    await expect(cancelOpenReadPendingImport(latest)).resolves.toEqual({ status: 'busy' });
  });

  const output = await exportOpenReadPendingImport(latest);
  expect(output.status).toBe('ok');
  if (output.status === 'ok') {
    expect(output.value.name).toBe('latest.epub');
    await expect(output.value.text()).resolves.toBe('the same bytes');
  }
  await expect(cancelOpenReadPendingImport(latest)).resolves.toMatchObject({ status: 'ok' });
  await expect(listOpenReadPendingImports()).resolves.toEqual([]);
  expect(failure).toHaveBeenCalledTimes(2);
});

test('only a confirmed parked deletion is passed to the publisher and a newer one keeps bytes', async () => {
  const first = { hash: 'example', deletedAt: 100 };
  const second = { hash: 'example', deletedAt: 200 };
  const file = new File(['keep my original'], 'deleted.epub');
  const publish = vi.fn().mockRejectedValue(new SupersededImport('deleted', first));
  await expect(publishPendingOpenReadImport(makeBook(), file, null, publish)).rejects.toThrow(
    'deleted',
  );
  const [row] = await listOpenReadPendingImports();
  if (!row) throw new Error('Expected a parked queue row');
  expect(row).toMatchObject({ state: 'deleted', deletion: first });
  publish.mockClear();
  await expect(retryOpenReadPendingImport(row, publish)).resolves.toEqual({
    status: 'confirm-deletion',
  });
  expect(publish).not.toHaveBeenCalled();
  publish.mockRejectedValue(new SupersededImport('newer deletion', second));
  await expect(retryOpenReadPendingImport(row, publish, { deletion: first })).rejects.toThrow(
    'newer deletion',
  );
  expect(publish.mock.calls[0]?.[3]).toMatchObject({ recovering: true, confirmedDeletion: first });
  await expect(listOpenReadPendingImports()).resolves.toMatchObject([{ deletion: second }]);
  await expect(retryOpenReadPendingImport(row, publish, { deletion: first })).resolves.toEqual({
    status: 'changed',
  });
  const original = await exportOpenReadPendingImport(row);
  if (original.status !== 'ok') throw new Error('Expected the parked File');
  await expect(original.value.text()).resolves.toBe('keep my original');
});
