import { v4 as uuidv4 } from 'uuid';
import type { Book } from '@/types/book';
import { fullMD5 } from '@/utils/md5';
import { getOpenReadRetryAfterMs, MetadataLimitError } from './openreadR2Provider';
import { FileSyncError } from './provider';

type FailureKind = 'retry' | 'metadata' | 'auth' | 'terminal';
type ObservedDeletion = { hash: string; deletedAt: number; legacyUnverified?: boolean };

export type OpenReadPendingImportRef = { hash: string; revision: string };

export interface OpenReadPendingImport extends OpenReadPendingImportRef {
  title: string;
  filename: string;
  size: number;
  state: FailureKind | 'queued' | 'deleted' | 'busy';
  status?: number;
  code?: FileSyncError['code'];
  deletion?: ObservedDeletion;
}

interface PendingImport extends OpenReadPendingImportRef {
  digest?: string;
  pausedByDeletion?: boolean;
  deletion?: ObservedDeletion;
  failureKind?: FailureKind;
  failureStatus?: number;
  failureCode?: FileSyncError['code'];
  attempts?: number;
  retryAt?: number;
  book: Book;
  file: File;
  cover: Blob | null;
}
type Publish = (
  book: Book,
  file: File,
  cover: Blob | null,
  context: ImportContext,
) => Promise<Book>;

export type ImportContext = {
  digest: string;
  recovering: boolean;
  confirmedDeletion?: ObservedDeletion;
};

export class SupersededImport extends Error {
  constructor(
    message?: string,
    readonly deletion?: ObservedDeletion,
  ) {
    super(message);
  }
}

export function matchesOpenReadDeletion(a?: ObservedDeletion, b?: ObservedDeletion) {
  return !!a && !!b && a.hash === b.hash && a.deletedAt === b.deletedAt;
}
export class OpenReadStoredContentConflict extends FileSyncError {
  constructor() {
    super('Stored content differs; original preserved', 'CONFLICT');
  }
}

const isSiteAuthError = (error: unknown) =>
  error instanceof FileSyncError &&
  error.code === 'AUTH_FAILED' &&
  (error.status === 401 || error.status === 0);

function failureState(pending: PendingImport, error: unknown): Partial<PendingImport> {
  if (error instanceof SupersededImport)
    return { pausedByDeletion: true, deletion: error.deletion };
  const failureStatus = error instanceof FileSyncError ? error.status : undefined;
  const failureCode = error instanceof FileSyncError ? error.code : undefined;
  if (isSiteAuthError(error)) {
    // Unlock reloads the page. Don't delay the new session's first recovery pass.
    return { failureKind: 'auth', failureStatus, failureCode, attempts: 0, retryAt: undefined };
  }
  if (
    error instanceof OpenReadStoredContentConflict ||
    (error instanceof FileSyncError &&
      !(error instanceof MetadataLimitError) &&
      [400, 403, 413, 415, 428].includes(error.status ?? 0))
  ) {
    return { failureKind: 'terminal', failureStatus, failureCode, attempts: 0, retryAt: undefined };
  }
  const kind = error instanceof MetadataLimitError ? 'metadata' : 'retry';
  const attempts = pending.failureKind === kind ? Math.min((pending.attempts ?? 0) + 1, 10) : 1;
  const base = kind === 'metadata' ? 300_000 : 60_000;
  const cap = kind === 'metadata' ? 3_600_000 : 900_000;
  const delay = Math.min(base * 2 ** (attempts - 1) * (1 + Math.random() * 0.15), cap);
  return {
    failureKind: kind,
    failureStatus,
    failureCode,
    attempts,
    retryAt: Math.min(
      Date.now() + Math.max(delay, getOpenReadRetryAfterMs(error) ?? 0),
      Number.MAX_SAFE_INTEGER,
    ),
  };
}

const active = new Map<string, number>();
const begin = (hash: string) => active.set(hash, (active.get(hash) ?? 0) + 1);
const end = (hash: string) => {
  const count = active.get(hash) ?? 0;
  if (count <= 1) active.delete(hash);
  else active.set(hash, count - 1);
};

async function transact<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore, result: (value: T) => void) => void,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('OpenReadPendingImports', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('books', { keyPath: 'hash' });
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('books', mode);
      let value: T;
      tx.oncomplete = () => resolve(value);
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
      work(tx.objectStore('books'), (next) => {
        value = next;
      });
    });
  } finally {
    db.close();
  }
}

function remove(pending: OpenReadPendingImportRef) {
  return transact<boolean>('readwrite', (store, result) => {
    const read = store.get(pending.hash);
    read.onsuccess = () => {
      const matches = read.result?.revision === pending.revision;
      if (matches) store.delete(pending.hash);
      result(matches);
    };
  });
}

function readPending(hash: string) {
  return transact<PendingImport | undefined>('readonly', (store, result) => {
    const read = store.get(hash);
    read.onsuccess = () => result(read.result);
  });
}

async function publishStored(
  pending: PendingImport,
  publish: Publish,
  recovering: boolean,
  confirmedDeletion?: ObservedDeletion,
): Promise<Book> {
  try {
    const committed = await publish(pending.book, pending.file, pending.cover, {
      digest: pending.digest ?? (await fullMD5(pending.file)),
      recovering,
      ...(confirmedDeletion ? { confirmedDeletion } : {}),
    });
    await remove(pending).catch(() => false);
    return committed;
  } catch (error) {
    // Keep the original bytes on every failure. A peer deletion or permanent
    // rejection pauses recovery without touching a newer manual selection.
    await transact<void>('readwrite', (store) => {
      const read = store.get(pending.hash);
      read.onsuccess = () => {
        const current: PendingImport | undefined = read.result;
        if (current?.revision === pending.revision)
          store.put({ ...current, ...failureState(current, error) });
      };
    }).catch(() => {});
    throw error;
  }
}

/** Journal the selected bytes before the network write; the visible shelf still waits for R2. */
export async function publishPendingOpenReadImport(
  book: Book,
  file: File,
  cover: Blob | null,
  publish: Publish,
): Promise<Book> {
  const digest = await fullMD5(file);
  const pending: PendingImport = {
    digest,
    hash: digest,
    revision: uuidv4(),
    book,
    file,
    cover,
  };
  return withImportLock(digest, async () => {
    begin(digest);
    try {
      try {
        await transact<void>('readwrite', (store) => {
          store.put(pending);
        });
      } catch {
        // Private browsing/quota can prevent journaling; online R2 imports still work.
        return await publish(book, file, cover, { digest, recovering: false });
      }
      return await publishStored(pending, publish, false);
    } finally {
      end(digest);
    }
  });
}

const importLockName = (hash: string) => 'openread-upload-' + hash;

function withImportLock<T>(hash: string, run: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request(importLockName(hash), run) : run();
}

function withAvailableImportLock<T>(hash: string, run: () => Promise<T>): Promise<T | undefined> {
  return navigator.locks
    ? navigator.locks.request(importLockName(hash), { ifAvailable: true }, (lock) =>
        lock ? run() : undefined,
      )
    : run();
}

/** On reload or reconnection, only committed rows are returned to the visible shelf. */
export async function resumeOpenReadImports(publish: Publish): Promise<Book[]> {
  // Snapshot keys only. Read each File after ownership is acquired, so other
  // tabs can complete or replace a queued revision without replaying it.
  const keys = await transact<IDBValidKey[]>('readonly', (store, result) => {
    const read = store.getAllKeys();
    read.onsuccess = () => result(read.result);
  }).catch(() => []);
  const books: Book[] = [];
  for (const key of keys) {
    if (!navigator.onLine) break;
    if (typeof key !== 'string' || active.has(key)) continue;
    try {
      // Do not hold up later jobs on a manual import or another tab's recovery.
      await withAvailableImportLock(key, async () => {
        const pending = await readPending(key);
        if (
          !pending ||
          pending.pausedByDeletion ||
          pending.failureKind === 'terminal' ||
          (pending.retryAt ?? 0) > Date.now() ||
          active.has(key)
        )
          return;
        begin(key);
        try {
          books.push(await publishStored(pending, publish, true));
        } finally {
          end(key);
        }
      });
    } catch (error) {
      if (error instanceof SupersededImport) continue;
      console.warn('OpenRead import remains uncommitted', error);
      if (!navigator.onLine || isSiteAuthError(error)) break;
    }
  }
  return books;
}

type PendingAction<T> =
  | { status: 'ok'; value: T }
  | { status: 'busy' | 'changed' | 'confirm-deletion' | 'select-original' };

export async function listOpenReadPendingImports(): Promise<OpenReadPendingImport[]> {
  const locks = await navigator.locks?.query?.().catch(() => null);
  const held = new Set(locks?.held?.map((lock) => lock.name));
  return transact<OpenReadPendingImport[]>('readonly', (store, result) => {
    const queue: OpenReadPendingImport[] = [];
    const read = store.openCursor();
    read.onsuccess = () => {
      const cursor = read.result;
      if (!cursor) {
        result(queue);
        return;
      }
      // Inventory retains only metadata, never all the queued File objects.
      const pending: PendingImport = cursor.value;
      const busy = active.has(pending.hash) || held.has(importLockName(pending.hash));
      queue.push({
        hash: pending.hash,
        revision: pending.revision,
        title: pending.book.title,
        filename: pending.file.name,
        size: pending.file.size,
        state: busy
          ? 'busy'
          : pending.pausedByDeletion
            ? 'deleted'
            : (pending.failureKind ?? 'queued'),
        status: pending.failureStatus,
        code: pending.failureCode,
        deletion: pending.deletion,
      });
      cursor.continue();
    };
  });
}

async function withQueuedImport<T>(
  ref: OpenReadPendingImportRef,
  run: (pending: PendingImport) => Promise<PendingAction<T>>,
): Promise<PendingAction<T>> {
  const result = await withAvailableImportLock(ref.hash, async (): Promise<PendingAction<T>> => {
    if (active.has(ref.hash)) return { status: 'busy' };
    begin(ref.hash);
    try {
      const pending = await readPending(ref.hash);
      if (!pending || pending.revision !== ref.revision) return { status: 'changed' };
      return await run(pending);
    } finally {
      end(ref.hash);
    }
  });
  return result ?? { status: 'busy' };
}

export function retryOpenReadPendingImport(
  ref: OpenReadPendingImportRef,
  publish: Publish,
  deletionConfirmed?: { deletion?: ObservedDeletion },
) {
  return withQueuedImport<Book>(ref, async (pending) => {
    if (pending.pausedByDeletion && pending.deletion?.legacyUnverified)
      return { status: 'select-original' };
    if (pending.pausedByDeletion && !deletionConfirmed) return { status: 'confirm-deletion' };
    if (
      pending.pausedByDeletion &&
      pending.deletion &&
      !matchesOpenReadDeletion(pending.deletion, deletionConfirmed?.deletion)
    )
      return { status: 'changed' };

    // Even explicit retry is a recovery. Only its previously observed peer
    // deletion can be overridden; a new tombstone parks the file again.
    const confirmedDeletion = pending.pausedByDeletion ? pending.deletion : undefined;
    return { status: 'ok', value: await publishStored(pending, publish, true, confirmedDeletion) };
  });
}

export function exportOpenReadPendingImport(ref: OpenReadPendingImportRef) {
  return withQueuedImport<File>(ref, async (pending) => ({ status: 'ok', value: pending.file }));
}

export function cancelOpenReadPendingImport(ref: OpenReadPendingImportRef) {
  return withQueuedImport<void>(ref, async () =>
    (await remove(ref)) ? { status: 'ok', value: undefined } : { status: 'changed' },
  );
}
