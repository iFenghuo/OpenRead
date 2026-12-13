import { expect, test, vi } from 'vitest';
import type { Book } from '@/types/book';
import { FileSyncError } from '@/services/sync/file/provider';
import {
  publishPendingOpenReadImport,
  resumeOpenReadImports,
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

test('recovers selected bytes from IndexedDB and clears them only after R2 commits', async () => {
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
  await expect(resumeOpenReadImports(finish)).resolves.toEqual([{ ...book, uploadedAt: 100 }]);
  await expect(resumeOpenReadImports(finish)).resolves.toEqual([]);
  expect(finish).toHaveBeenCalledTimes(1);
});

test('does not keep retrying a permanently rejected upload', async () => {
  const rejected = vi.fn().mockRejectedValue(new FileSyncError('too large', 'UNKNOWN', 413));
  await expect(
    publishPendingOpenReadImport(makeBook(), new File(['fixture'], 'fixture.epub'), null, rejected),
  ).rejects.toThrow('too large');
  const publish = vi.fn();
  await expect(resumeOpenReadImports(publish)).resolves.toEqual([]);
  expect(publish).not.toHaveBeenCalled();
});
