import { useEffect, useMemo, useRef } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useQuotaStats } from '@/hooks/useQuotaStats';
import { useSettingsStore } from '@/store/settingsStore';
import { useLibraryStore } from '@/store/libraryStore';
import { debounce } from '@/utils/debounce';
import { getActiveFileSyncBackends } from '@/services/sync/cloudSyncProvider';
import { runFileLibrarySyncPass } from '@/services/sync/file/runLibrarySync';

/**
 * Library-scoped auto-sync for every enabled third-party cloud backend (#5062) —
 * the parity counterpart of {@link useBooksSync} (native cloud).
 *
 * The reader's per-book `useFileSync` keeps a book's progress/notes in sync while
 * reading, but never touches the shared `library.json` index. This hook fills
 * that gap: it runs a sync pass whenever the library changes — importing,
 * deleting, or closing a book all mutate the library array — so `library.json`
 * (book metadata + tombstones) stays current on every mirror. The OPDS browser
 * mounts it too, since a catalog download imports a book off this screen.
 *
 * All the execution (engine construction, transport readiness, device ids,
 * strategy, progress, per-backend failure isolation, the held mutex) lives in
 * {@link runFileLibrarySyncPass}. This hook only decides WHEN to run.
 *
 * Convergence note: a pull that changes the library re-fires this effect, which
 * is exactly what lets a pass that only carried data forward (backend N learns
 * from backends 1..N-1, but not the reverse) converge on the following pass.
 */

/** Quiet window before an auto library sync fires; collapses import bursts. */
const SYNC_DEBOUNCE_MS = 5_000;

export const useLibraryFileSync = () => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const settings = useSettingsStore((s) => s.settings);
  const customFonts = useSettingsStore((s) => s.settings?.customFonts);
  const library = useLibraryStore((s) => s.library);
  const libraryLoaded = useLibraryStore((s) => s.libraryLoaded);
  const { userProfilePlan } = useQuotaStats();

  const activeBackends = getActiveFileSyncBackends(settings, userProfilePlan ?? 'free');
  const hasBackends = activeBackends.length > 0;
  const usesOpenReadR2 = activeBackends.includes('openreadR2');

  // Keep one stable debounced trigger that always calls the latest pass (via
  // ref), so it isn't recreated — and lost — on every settings change.
  const inFlight = useRef<ReturnType<typeof runFileLibrarySyncPass> | null>(null);
  const passRef = useRef<() => void>(() => {});
  passRef.current = () => {
    if (!hasBackends || !libraryLoaded) return;
    const pass = runFileLibrarySyncPass(envConfig, _);
    inFlight.current = pass;
    const finish = () => {
      if (inFlight.current === pass) inFlight.current = null;
    };
    void pass.then(finish, finish);
  };
  const debouncedSync = useMemo(() => debounce(() => passRef.current(), SYNC_DEBOUNCE_MS), []);
  // Leaving the screen inside the quiet window (opening a book right after an
  // import) runs the waiting pass now. Cancelling it kept a new book out of
  // library.json until the user next sat on this screen for 5 s (#7464).
  useEffect(() => () => debouncedSync.flush(), [debouncedSync]);

  useEffect(() => {
    if (!usesOpenReadR2 || !libraryLoaded) return;
    let mounted = true;
    const scheduleRetry = () => {
      if (mounted) debouncedSync();
    };
    const onOnline = () => {
      const current = inFlight.current;
      if (current) void current.then(scheduleRetry, scheduleRetry);
      else scheduleRetry();
    };
    window.addEventListener('online', onOnline);
    return () => {
      mounted = false;
      window.removeEventListener('online', onOnline);
    };
  }, [usesOpenReadR2, libraryLoaded, debouncedSync]);

  // Library changes — import (adds a row), delete (sets deletedAt), book close
  // (bumps updatedAt) — all mutate `library`, so this single effect covers them
  // plus the initial load pull. A custom font import or delete saves a new
  // `customFonts` list, and the pass carries fonts too (#7793).
  useEffect(() => {
    if (!hasBackends || !libraryLoaded) return;
    debouncedSync();
  }, [library, customFonts, libraryLoaded, hasBackends, debouncedSync]);
};
