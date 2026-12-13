// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Profiler } from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';

import type { Book, BookConfig } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import type { FileSystem } from '@/types/system';

const h = vi.hoisted(() => {
  const appService = {
    hasWindow: true,
    isDesktopApp: false,
    saveSettings: vi.fn(async () => {}),
    saveBookConfig: vi.fn(async () => {}),
    saveLibraryBooks: vi.fn(async (_books: unknown[]) => {}),
  };
  return {
    appService,
    envConfig: { getAppService: async () => appService },
    onCloseWindow: vi.fn(async (_callback: () => unknown) => () => {}),
    replace: vi.fn(),
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: h.replace, push: vi.fn(), back: vi.fn() }),
  useSearchParams: () => null,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: h.envConfig, appService: h.appService }),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useAndroidGamepadConnection', () => ({
  useAndroidGamepadConnection: () => false,
}));
vi.mock('@/hooks/useGamepad', () => ({ useGamepad: () => {} }));
vi.mock('@/app/reader/hooks/useBooksManager', () => ({
  default: () => ({ bookKeys: ['h1-k1'], dismissBook: vi.fn(), getNextBookKey: vi.fn() }),
}));
vi.mock('@/app/reader/hooks/useBookShortcuts', () => ({ default: () => {} }));
vi.mock('@/app/reader/hooks/useNotebookDocumentCoordinator', () => ({
  flushNotebookDocument: async () => ({ ok: true }),
  discardNotebookDocument: vi.fn(),
}));
vi.mock('@/app/reader/services/notebookDocumentCoordinator', () => ({
  canTransitionWithNotebookRecovery: () => true,
}));
vi.mock('@/utils/window', () => ({
  tauriHandleClose: vi.fn(),
  tauriHandleOnCloseWindow: h.onCloseWindow,
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ label: 'main', close: vi.fn() }),
}));
vi.mock('@/utils/discord', () => ({ clearDiscordPresence: vi.fn() }));
vi.mock('@/app/reader/components/sidebar/SideBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/notebook/Notebook', () => ({ default: () => null }));
vi.mock('@/app/reader/components/notebook/NotebookTransitionAlert', () => ({
  default: () => null,
}));
vi.mock('@/app/reader/components/BooksGrid', () => ({
  default: ({ onGoToLibrary }: { onGoToLibrary: () => Promise<void> }) => (
    <button type='button' onClick={() => void onGoToLibrary().catch(() => {})}>
      Go to Library
    </button>
  ),
}));
vi.mock('@/app/reader/components/audiobook/AudiobookPairingDialog', () => ({
  default: () => null,
}));
vi.mock('@/app/reader/components/hardcover/HardcoverLinkDialog', () => ({ default: () => null }));
vi.mock('@/app/reader/components/pagebound/PageboundLinkDialog', () => ({ default: () => null }));
vi.mock('@/components/localsend/LocalSendManager', () => ({ default: () => null }));
vi.mock('@/components/settings/SettingsDialog', () => ({ default: () => null }));
vi.mock('@/components/metadata', () => ({ BookDetailModal: () => null }));
vi.mock('@/app/library/components/ShareBookDialog', () => ({ default: () => null }));

import ReaderContent from '@/app/reader/components/ReaderContent';
import { safeSaveJSON } from '@/services/persistence';
import { flushPendingLibrarySave, useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';

const book = {
  hash: 'h1',
  format: 'EPUB',
  title: 'Book',
  author: 'Author',
  progress: [27, 39],
  createdAt: 1,
  updatedAt: 1,
} as Book;

describe('ReaderContent window close', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLibraryStore.getState().setLibrary([book]);
    useBookDataStore.setState({
      booksData: {
        h1: {
          id: 'h1',
          book,
          file: null,
          config: { progress: [29, 39], location: 'cfi-29', updatedAt: 1 } as BookConfig,
          bookDoc: null,
          isFixedLayout: false,
        },
      },
    });
    useReaderStore.setState({
      viewStates: {
        'h1-k1': { key: 'h1-k1', isPrimary: true } as NonNullable<
          ReturnType<ReturnType<typeof useReaderStore.getState>['getViewState']>
        >,
      },
    });
  });

  afterEach(async () => {
    cleanup();
    await flushPendingLibrarySave();
  });

  // Closing the reader window quits the app on Windows/Linux: the close
  // handler must not resolve until the library row carries the final
  // progress, or the shelf shows the old percentage on next launch (#6623).
  test('saves the library progress before the window is allowed to close', async () => {
    render(<ReaderContent settings={{} as SystemSettings} />);
    await waitFor(() => expect(h.onCloseWindow).toHaveBeenCalled());

    const onClose = h.onCloseWindow.mock.calls.at(-1)![0];
    await onClose();

    expect(h.appService.saveLibraryBooks).toHaveBeenCalled();
    const saved = h.appService.saveLibraryBooks.mock.calls.at(-1)![0] as Book[];
    expect(saved.find((b) => b.hash === 'h1')?.progress).toEqual([29, 39]);
  });
});

describe('OpenRead ReaderContent return to the shelf', () => {
  const openUploadedBook = ({ uploadedAt }: { uploadedAt: number | null }) => {
    const uploadedBook = { ...book, uploadedAt };
    useLibraryStore.getState().setLibrary([uploadedBook]);
    const { settings, setSettings } = useSettingsStore.getState();
    setSettings({ ...settings, lastOpenBooks: ['h1'] });
    useBookDataStore.setState({
      booksData: {
        h1: {
          id: 'h1',
          book: uploadedBook,
          file: null,
          config: { progress: [29, 39], location: 'cfi-29', updatedAt: 1 } as BookConfig,
          bookDoc: {} as NonNullable<
            ReturnType<typeof useBookDataStore.getState>['booksData'][string]
          >['bookDoc'],
          isFixedLayout: false,
        },
      },
    });
    useReaderStore.setState({
      bookKeys: ['h1-k1'],
      viewStates: {
        'h1-k1': { key: 'h1-k1', isPrimary: true, viewSettings: {} } as NonNullable<
          ReturnType<ReturnType<typeof useReaderStore.getState>['getViewState']>
        >,
      },
    });
    return render(<ReaderContent ids='h1' settings={{} as SystemSettings} />);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('NEXT_PUBLIC_OPENREAD_WORKERS', '1');
    h.appService.hasWindow = false;
    window.history.replaceState(null, '', '/reader?ids=h1');
  });

  afterEach(async () => {
    cleanup();
    await flushPendingLibrarySave();
    vi.unstubAllEnvs();
    h.appService.hasWindow = true;
    window.history.replaceState(null, '', '/');
  });

  test('the reader toolbar returns to the shelf when its library cache is full', async () => {
    const failure = new DOMException('Browser storage is full', 'QuotaExceededError');
    const writeFile = vi.fn().mockRejectedValue(failure);
    const fs = { writeFile } as unknown as FileSystem;
    h.appService.saveLibraryBooks.mockImplementationOnce((books) =>
      safeSaveJSON(fs, 'library.json', 'Books', books),
    );
    const reader = openUploadedBook({ uploadedAt: 2 });
    const pendingCloudProgress = vi.fn((event: CustomEvent) => {
      const key = event.detail?.bookKey as string;
      return useReaderStore.getState().getViewState(key);
    });
    const onFlush = (event: CustomEvent) => {
      pendingCloudProgress(event);
    };
    eventDispatcher.on('flush-openread-progress', onFlush);

    try {
      fireEvent.click(reader.getByRole('button', { name: 'Go to Library' }));

      await waitFor(() => expect(h.replace).toHaveBeenCalledWith('/library', undefined));
      expect(writeFile).toHaveBeenCalledWith('library.json.bak', 'Books', expect.any(String));
      expect(pendingCloudProgress).toHaveReturnedWith(expect.objectContaining({ key: 'h1-k1' }));
      expect(useReaderStore.getState().getViewState('h1-k1')).toBeNull();
      expect(useLibraryStore.getState().getBookByHash('h1')?.progress).toEqual([29, 39]);
    } finally {
      eventDispatcher.off('flush-openread-progress', onFlush);
    }
  });

  test('the reader toolbar returns to the shelf when the book config cache is full', async () => {
    h.appService.saveBookConfig.mockRejectedValueOnce(
      new DOMException('Browser storage is full', 'QuotaExceededError'),
    );
    const reader = openUploadedBook({ uploadedAt: 2 });

    fireEvent.click(reader.getByRole('button', { name: 'Go to Library' }));

    await waitFor(() => expect(h.replace).toHaveBeenCalledWith('/library', undefined));
    expect(useReaderStore.getState().getViewState('h1-k1')).toBeNull();
  });

  test('the reader toolbar returns to the shelf when local settings cannot fit', async () => {
    h.appService.saveSettings.mockRejectedValueOnce(
      new DOMException('Browser storage is full', 'QuotaExceededError'),
    );
    const reader = openUploadedBook({ uploadedAt: 2 });

    fireEvent.click(reader.getByRole('button', { name: 'Go to Library' }));

    await waitFor(() => expect(h.replace).toHaveBeenCalledWith('/library', undefined));
    expect(useReaderStore.getState().getViewState('h1-k1')).toBeNull();
  });

  test.each([
    ['1', 2, 'UnknownError'],
    ['1', null, 'QuotaExceededError'],
    ['0', 2, 'QuotaExceededError'],
  ] as const)('does not mask unrelated write failures (OpenRead %s, uploaded %s, %s)', async (openRead, uploadedAt, name) => {
    vi.stubEnv('NEXT_PUBLIC_OPENREAD_WORKERS', openRead);
    const failure = new DOMException('Unexpected local save failure', name);
    h.appService.saveLibraryBooks.mockRejectedValueOnce(failure);
    openUploadedBook({ uploadedAt });
    const onClose = vi.fn();

    await act(async () => {
      await expect(eventDispatcher.dispatch('close-reader', { onClose })).rejects.toBe(failure);
    });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('ReaderContent subscriptions', () => {
  beforeEach(() => {
    useBookDataStore.setState({
      booksData: {
        h1: {
          id: 'h1',
          book,
          file: null,
          config: { progress: [29, 39], location: 'cfi-29', updatedAt: 1 } as BookConfig,
          bookDoc: {} as NonNullable<
            ReturnType<typeof useBookDataStore.getState>['booksData'][string]
          >['bookDoc'],
          isFixedLayout: false,
        },
      },
    });
    useReaderStore.setState({
      viewStates: {
        'h1-k1': { key: 'h1-k1', isPrimary: true, viewSettings: {} } as NonNullable<
          ReturnType<ReturnType<typeof useReaderStore.getState>['getViewState']>
        >,
      },
    });
  });

  afterEach(async () => {
    cleanup();
    await flushPendingLibrarySave();
  });

  // Every page turn writes the book's progress into its config; the reader below must not
  // re-render for it
  test('a progress write does not re-render it; a new book document does', async () => {
    const onRender = vi.fn();
    const { container } = render(
      <Profiler id='reader' onRender={onRender}>
        <ReaderContent settings={{} as SystemSettings} />
      </Profiler>,
    );
    await waitFor(() => expect(container.querySelector('.reader-content')).not.toBeNull());
    await act(async () => {});
    onRender.mockClear();
    act(() =>
      useBookDataStore.setState((state) => ({
        booksData: {
          ...state.booksData,
          h1: {
            ...state.booksData['h1']!,
            config: { ...state.booksData['h1']!.config!, progress: [30, 39], location: 'cfi-30' },
          },
        },
      })),
    );
    expect(onRender).not.toHaveBeenCalled();
    act(() =>
      useBookDataStore.setState((state) => ({
        booksData: { ...state.booksData, h1: { ...state.booksData['h1']!, bookDoc: null } },
      })),
    );
    expect(onRender).toHaveBeenCalled();
    expect(container.querySelector('.reader-content')).toBeNull();
  });
});
