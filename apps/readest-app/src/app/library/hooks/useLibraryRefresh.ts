import type { RefObject } from 'react';
import { useAppRouter } from '@/hooks/useAppRouter';
import { navigateToLogin } from '@/utils/nav';
import { useAuth } from '@/context/AuthContext';
import { useABSSync } from '@/hooks/useABSSync';
import { useOPDSSubscriptions } from '@/hooks/useOPDSSubscriptions';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { useSettingsStore } from '@/store/settingsStore';
import { getActiveFileSyncBackends } from '@/services/sync/cloudSyncProvider';

export function useLibraryRefresh(
  scrollRef: RefObject<HTMLDivElement | null>,
  pullLibrary: (fullRefresh?: boolean, verbose?: boolean) => Promise<void>,
) {
  const { user } = useAuth();
  const router = useAppRouter();
  const { checkOPDSSubscriptions } = useOPDSSubscriptions();
  const { checkABSServers } = useABSSync();

  const refresh = async (fullRefresh: boolean) => {
    const { settings } = useSettingsStore.getState();
    const hasExternalSources =
      getActiveFileSyncBackends(settings).length > 0 ||
      settings.opdsCatalogs?.some((c) => !c.disabled && !c.deletedAt) ||
      settings.absServers?.some((s) => !s.disabled && !s.deletedAt) ||
      settings.kosync?.enabled ||
      settings.bookorbit?.enabled;
    if (!user && !hasExternalSources) {
      if (!(process.env['NEXT_PUBLIC_OPENREAD_WORKERS'] === '1')) navigateToLogin(router);
      return;
    }
    await pullLibrary(fullRefresh, true);
    await checkOPDSSubscriptions(true);
    await checkABSServers();
  };

  usePullToRefresh(
    scrollRef,
    () => refresh(false),
    () => refresh(true),
  );
}
