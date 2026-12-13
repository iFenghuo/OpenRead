import type { Book } from '@/types/book';
import { getLocalBookFilename } from '@/utils/book';
import { partialMD5 } from '@/utils/md5';
import { isDemoBook } from '@/services/demoBooks';
import type { FileSyncEngine } from './engine';
import {
  buildBookCoverPath,
  buildBookDirPath,
  buildBookFilePath,
  buildLibraryPath,
} from './layout';
import { parseRemoteLibraryIndex, stripDeviceLocalFields } from './wire';
import { createOpenReadR2Provider } from './openreadR2Provider';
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
      error.code !== 'NETWORK' ||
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

/** The immutable file must reach R2 before its hash is published in the shelf. */
export async function publishOpenReadBook(
  provider: Provider,
  engine: IndexWriter,
  book: Book,
  file: File,
  cover: Blob | null,
): Promise<Book> {
  if (isDemoBook(book) || !file.size) throw new Error('A non-empty personal book is required');
  return retryOnReconnect(async () => {
    const shelf = await engine.pullLibraryIndex();
    const current = shelf?.books.find((entry) => entry.hash === book.hash);
    const previous = current?.deletedAt ? undefined : current;
    const base = previous || book;
    const path = buildBookFilePath(provider.rootPath, base);
    const existing = await provider.head(path);
    if (!existing || existing.size !== file.size) {
      await provider.writeBlob(path, file, file.type || 'application/octet-stream');
    }
    const now = Date.now();
    const published: Book = previous
      ? { ...previous, uploadedAt: previous.uploadedAt || now }
      : {
          ...book,
          uploadedAt: now,
          downloadedAt: null,
          updatedAt: Math.max(book.updatedAt, now, (current?.deletedAt ?? 0) + 1),
        };
    if (cover && !previous?.coverHash) {
      try {
        await provider.writeBlob(
          buildBookCoverPath(provider.rootPath, book.hash),
          cover,
          'image/png',
        );
        published.coverHash = await partialMD5(new File([cover], 'cover.png'));
      } catch {
        // A missing optional thumbnail must not veto an uploaded book.
      }
    }
    await engine.pushLibraryIndex({
      schemaVersion: 1,
      books: [published],
      updatedAt: now,
      uploadedHashes: [published.hash],
    });
    const committed = (await engine.pullLibraryIndex())?.books.find(
      (entry) => entry.hash === published.hash && !entry.deletedAt && entry.uploadedAt,
    );
    if (!committed)
      throw new FileSyncError('The uploaded book was not saved in the cloud shelf', 'CONFLICT');
    return committed;
  });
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
    const entries = await provider.list(buildBookDirPath(provider.rootPath, book.hash));
    const extension = standard.slice(standard.lastIndexOf('.')).toLowerCase();
    const alternative = entries.find(
      ({ isDirectory, path }) =>
        !isDirectory && path !== standard && path.toLowerCase().endsWith(extension),
    );
    if (alternative) blob = await provider.readBlob(alternative.path);
  }
  if (!blob?.size) throw new FileSyncError('Book file was not found in OpenRead R2', 'NOT_FOUND');
  const name = getLocalBookFilename(book).split('/').at(-1) || 'book';
  return new File([blob], name, { type: blob.type });
}
