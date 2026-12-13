import type { Book } from '@/types/book';
import { FileSyncError } from './provider';

interface PendingImport {
  hash: string;
  revision: string;
  book: Book;
  file: File;
  cover: Blob | null;
}
type Publish = (book: Book, file: File, cover: Blob | null) => Promise<Book>;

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

function remove(pending: PendingImport) {
  return transact<void>('readwrite', (store) => {
    const read = store.get(pending.hash);
    read.onsuccess = () => {
      if (read.result?.revision === pending.revision) store.delete(pending.hash);
    };
  }).catch(() => {});
}

async function publishStored(pending: PendingImport, publish: Publish): Promise<Book> {
  try {
    const committed = await publish(pending.book, pending.file, pending.cover);
    await remove(pending);
    return committed;
  } catch (error) {
    // A permanently rejected upload doesn't belong in the retry queue.
    if (error instanceof FileSyncError && error.status && [400, 413, 415].includes(error.status)) {
      await remove(pending);
    }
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
  const pending: PendingImport = {
    hash: book.hash,
    revision: crypto.randomUUID(),
    book,
    file,
    cover,
  };
  begin(book.hash);
  try {
    try {
      await transact<void>('readwrite', (store) => {
        store.put(pending);
      });
    } catch {
      // Private browsing/quota can prevent journaling; online R2 imports still work.
      return await publish(book, file, cover);
    }
    return await publishStored(pending, publish);
  } finally {
    end(book.hash);
  }
}

/** On reload or reconnection, only committed rows are returned to the visible shelf. */
export async function resumeOpenReadImports(publish: Publish): Promise<Book[]> {
  const entries = await transact<PendingImport[]>('readonly', (store, result) => {
    const read = store.getAll();
    read.onsuccess = () => result(read.result);
  }).catch(() => []);
  const books: Book[] = [];
  for (const pending of entries) {
    if (active.has(pending.hash)) continue;
    begin(pending.hash);
    try {
      books.push(await publishStored(pending, publish));
    } catch (error) {
      console.warn('OpenRead import remains uncommitted', error);
      if (!navigator.onLine) break;
    } finally {
      end(pending.hash);
    }
  }
  return books;
}
