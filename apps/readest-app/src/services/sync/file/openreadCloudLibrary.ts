import type { Book } from '@/types/book';
import { getLocalBookFilename } from '@/utils/book';
import {
  matchesOpenReadDeletion,
  OpenReadStoredContentConflict,
  SupersededImport,
  type ImportContext,
} from './openreadPendingImports';
import { fullMD5, partialMD5 } from '@/utils/md5';
import { isDemoBook } from '@/services/demoBooks';
import type { FileSyncEngine } from './engine';
import {
  buildBookCoverPath,
  buildBookDirPath,
  buildBookFilePath,
  buildLibraryPath,
} from './layout';
import { parseRemoteLibraryIndex, stripDeviceLocalFields } from './wire';
import { createOpenReadR2Provider, getOpenReadRetryAfterMs } from './openreadR2Provider';
import { FileSyncError } from './provider';

type Provider = ReturnType<typeof createOpenReadR2Provider>;
type IndexWriter = Pick<FileSyncEngine, 'pullLibraryIndex' | 'pushLibraryIndex'>;

function whenOnline() {
  return new Promise<boolean>((resolve) => {
    const finish = (connected: boolean) => {
      window.removeEventListener('online', resume);
      clearTimeout(timer);
      resolve(connected);
    };
    const resume = () => finish(true);
    const timer = setTimeout(() => finish(false), 45000);
    window.addEventListener('online', resume, { once: true });
    if (navigator.onLine) finish(true);
  });
}

async function retryOnReconnect<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (
      !(error instanceof FileSyncError) ||
      (error.code !== 'NETWORK' && ![502, 503, 504].includes(error.status ?? 0)) ||
      getOpenReadRetryAfterMs(error) !== undefined ||
      typeof window === 'undefined'
    )
      throw error;
    // A fetch can fail while the OS still reports online, or just as the
    // connection comes back. Retry once either way, keeping the selected File.
    if (navigator.onLine) await new Promise((resolve) => setTimeout(resolve, 350));
    if (!navigator.onLine && !(await whenOnline())) throw error;
    return run();
  }
}

// One provider per selection. Concurrent files share a read and a short
// commit window, but each still awaits its own confirmed shelf membership.
type Shelf = Awaited<ReturnType<IndexWriter['pullLibraryIndex']>>;
const reads = new WeakMap<Provider, Promise<Shelf>>();
function readShelf(provider: Provider, engine: IndexWriter) {
  let read = reads.get(provider);
  if (!read) {
    read = engine.pullLibraryIndex().finally(() => reads.delete(provider));
    reads.set(provider, read);
  }
  return read;
}

type Entry = {
  book: Book;
  deletion: number;
  resolve: (book: Book) => void;
  reject: (e: unknown) => void;
};
const batches = new WeakMap<Provider, Entry[]>();
async function commit(provider: Provider, engine: IndexWriter, entries: Entry[]) {
  batches.delete(provider);
  const imports: NonNullable<Parameters<IndexWriter['pushLibraryIndex']>[1]> = {
    allowedDeletions: new Map(entries.map((e) => [e.book.hash, e.deletion])),
  };
  try {
    await engine.pushLibraryIndex(
      {
        schemaVersion: 1,
        updatedAt: Date.now(),
        books: entries.map((e) => e.book),
        uploadedHashes: entries.map((e) => e.book.hash),
      },
      imports,
    );
    const shelf = imports.committed ?? (await engine.pullLibraryIndex());
    for (const entry of entries) {
      const row = shelf?.books.find((b) => b.hash === entry.book.hash);
      if (row?.deletedAt) {
        entry.reject(
          new SupersededImport('Deleted on another device', {
            hash: row.hash,
            deletedAt: row.deletedAt,
          }),
        );
      } else if (row?.uploadedAt) entry.resolve(row);
      else
        entry.reject(
          new FileSyncError('The uploaded book was not saved in the cloud shelf', 'CONFLICT'),
        );
    }
  } catch (error) {
    for (const entry of entries) entry.reject(error);
  }
}

function enqueue(provider: Provider, engine: IndexWriter, book: Book, deletion: number) {
  return new Promise<Book>((resolve, reject) => {
    const entries = batches.get(provider) ?? [];
    if (!entries.length) {
      batches.set(provider, entries);
      setTimeout(() => void commit(provider, engine, entries), 40);
    }
    entries.push({ book, deletion, resolve, reject });
  });
}

async function sameContent(provider: Provider, path: string, file: File, digest: string) {
  const head = await provider.head(path);
  if (!head) return null;
  if (head.size !== undefined && head.size !== file.size) return false;
  if (head.etag === '"' + digest + '"') return true;
  const blob = await provider.readBlob(path);
  return !!blob && blob.size === file.size && (await fullMD5(new File([blob], 'check'))) === digest;
}

async function alternateBodyPaths(provider: Provider, book: Book, standard: string) {
  const directory = buildBookDirPath(provider.rootPath, book.hash);
  const prefix = directory + '/';
  const extension = standard.slice(standard.lastIndexOf('.')).toLowerCase();
  const entries = await provider.list(directory);
  return [
    ...new Set(
      entries.flatMap(({ isDirectory, path }) => {
        if (isDirectory || path === standard || !path.startsWith(prefix)) return [];
        const child = path.slice(prefix.length);
        return child.includes('/') || !child.toLowerCase().endsWith(extension) ? [] : [path];
      }),
    ),
  ];
}

async function sameLegacyBody(provider: Provider, book: Book, file: File, digest: string) {
  const standard = buildBookFilePath(provider.rootPath, book);
  const match = await sameContent(provider, standard, file, digest);
  if (match !== null) return match;
  const alternatives = await alternateBodyPaths(provider, book, standard);
  // The old reader has no full digest on its shelf row. Only a unique
  // alternate that it would actually open can prove that this is the same book.
  const [candidate] = alternatives;
  if (!candidate || alternatives.length !== 1) return null;
  // The canonical file is missing. A stray alternate cannot prove a deleted
  // legacy book was a different edition, so report an unknown match on failure.
  return (await sameContent(provider, candidate, file, digest)) === true ? true : null;
}

/** The immutable file must reach R2 before its hash is published in the shelf. */
export async function publishOpenReadBook(
  provider: Provider,
  engine: IndexWriter,
  book: Book,
  file: File,
  cover: Blob | null,
  context?: ImportContext,
): Promise<Book> {
  if (isDemoBook(book) || !file.size) throw new Error('A non-empty personal book is required');
  const digest = context?.digest ?? (await fullMD5(file));
  const upload = async () => {
    const shelf = await readShelf(provider, engine);
    if (shelf && !Array.isArray(shelf.books)) throw new FileSyncError('Invalid shelf', 'CONFLICT');
    let current = shelf?.books.find((entry) => entry.hash === digest);
    let verified = false;
    if (!current && digest !== book.hash) {
      // Legacy shelves use a sampled hash. Keep the old ID (and notes) only
      // when the original bytes match. Never write over a different edition.
      const legacy = shelf?.books.find((entry) => entry.hash === book.hash);
      if (legacy) {
        const match = await sameLegacyBody(provider, legacy, file, digest);
        if (match) {
          current = legacy;
          verified = true;
        } else if (match === null && context?.recovering && legacy.deletedAt) {
          throw new SupersededImport('Deleted on another device', {
            hash: legacy.hash,
            deletedAt: legacy.deletedAt,
            legacyUnverified: true,
          });
        }
      }
    }
    const restoring = current?.deletedAt ? current : undefined;
    if (context?.recovering && restoring?.deletedAt) {
      const deletion = { hash: restoring.hash, deletedAt: restoring.deletedAt };
      if (!matchesOpenReadDeletion(deletion, context.confirmedDeletion))
        throw new SupersededImport('Deleted on another device', deletion);
    }
    const previous = current?.deletedAt ? undefined : current;
    const identity = { ...book, hash: current?.hash ?? digest };
    const original = previous ?? restoring;
    const path = buildBookFilePath(provider.rootPath, original ?? identity);
    const existing = verified && original ? true : await sameContent(provider, path, file, digest);
    if (existing === false) throw new OpenReadStoredContentConflict();
    if (existing === null) {
      try {
        await provider.createBook(path, file);
      } catch (error) {
        if (!(error instanceof FileSyncError) || error.status !== 412) throw error;
        const match = await sameContent(provider, path, file, digest);
        if (match === false) throw new OpenReadStoredContentConflict();
        if (match === null) throw error;
      }
    } else if (previous?.uploadedAt && (!cover || previous.coverHash)) {
      if (!context?.recovering) return previous;
      // A queued file can have landed before the response was lost. Confirm
      // that the shelf still includes it after the HEAD check before removing
      // the queue entry; another device may have deleted it in between.
      const refreshed = (await engine.pullLibraryIndex())?.books.find(
        (entry) => entry.hash === previous.hash,
      );
      if (!refreshed)
        throw new FileSyncError('The uploaded book is not in the cloud shelf', 'CONFLICT');
      if (refreshed.deletedAt)
        throw new SupersededImport('Deleted on another device', {
          hash: refreshed.hash,
          deletedAt: refreshed.deletedAt,
        });
      if (!refreshed.uploadedAt)
        throw new FileSyncError('The uploaded book is not in the cloud shelf', 'CONFLICT');
      return refreshed;
    }
    const now = Date.now();
    const published: Book = previous
      ? { ...previous, uploadedAt: previous.uploadedAt || now }
      : {
          ...(restoring ? { ...restoring, deletedAt: null } : identity),
          uploadedAt: now,
          downloadedAt: null,
          updatedAt: Math.max(book.updatedAt, now, (current?.deletedAt ?? 0) + 1),
        };
    if (cover && !original?.coverHash) {
      try {
        await provider.writeBlob(
          buildBookCoverPath(provider.rootPath, published.hash),
          cover,
          'image/png',
        );
        published.coverHash = await partialMD5(new File([cover], 'cover.png'));
      } catch {
        // A missing optional thumbnail must not veto an uploaded book.
      }
    }
    return enqueue(provider, engine, published, current?.deletedAt ?? 0);
  };
  // Journal recovery already schedules another attempt; don't retry twice
  // inside a pass or sleep while holding the queue's per-book lock.
  return context?.recovering ? upload() : retryOnReconnect(upload);
}

/** The initial reader URL can arrive before this browser has synced its shelf. */
export async function readOpenReadShelfBook(
  hash: string,
  provider = createOpenReadR2Provider(),
): Promise<Book | undefined> {
  if (!/^[0-9a-f]{32}$/.test(hash)) return undefined;
  const index = parseRemoteLibraryIndex(
    await provider.readText(buildLibraryPath(provider.rootPath)),
  );
  if (!Array.isArray(index?.books)) return undefined;
  const book = index.books.find(
    (entry) =>
      entry?.hash === hash &&
      !entry.deletedAt &&
      !isDemoBook(entry) &&
      typeof entry.title === 'string' &&
      typeof entry.format === 'string',
  );
  return book ? stripDeviceLocalFields(book) : undefined;
}

/** Read the remote bytes without first writing them to a browser filesystem. */
export async function openOpenReadBook(
  book: Book,
  provider = createOpenReadR2Provider(),
): Promise<File> {
  const standard = buildBookFilePath(provider.rootPath, book);
  let blob = await provider.readBlob(standard);
  if (!blob) {
    const alternatives = await alternateBodyPaths(provider, book, standard);
    if (alternatives.length > 1) {
      throw new FileSyncError('Multiple legacy book files match; no file was selected', 'CONFLICT');
    }
    const [alternative] = alternatives;
    if (alternative) blob = await provider.readBlob(alternative);
  }
  if (!blob?.size) throw new FileSyncError('Book file was not found in OpenRead R2', 'NOT_FOUND');
  const name = getLocalBookFilename(book).split('/').at(-1) || 'book';
  return new File([blob], name, { type: blob.type });
}
