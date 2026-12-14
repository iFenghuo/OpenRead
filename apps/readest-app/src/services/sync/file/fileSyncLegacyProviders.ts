/** Legacy integrations are replaced with a no-op facade only in OpenRead Web builds. */
import type { WebDAVSettings } from '@/types/settings';
import type { FileSyncProvider } from './provider';
import type { FileSyncBackendKind, FileSyncBackendsSettings } from './providerRegistry';
import { isWebAppPlatform } from '@/services/environment';
import { hasValidWebDriveToken } from '@/services/sync/providers/gdrive/auth/webTokenStore';
import { createWebDAVProvider } from '@/services/sync/providers/webdav/WebDAVProvider';
import { checkConnection as checkWebDAVConnection } from '@/services/sync/providers/webdav/client';
import { buildGoogleDriveProvider } from '@/services/sync/providers/gdrive/buildGoogleDriveProvider';
import { buildOneDriveProvider } from '@/services/sync/providers/onedrive/buildOneDriveProvider';
import {
  buildICloudProvider,
  isICloudSupportedPlatform,
} from '@/services/sync/providers/icloud/buildICloudProvider';
import { createS3Provider } from '@/services/sync/providers/s3/S3Provider';

type LegacyBackend = Exclude<FileSyncBackendKind, 'openreadR2'>;

export const buildLegacyFileSyncProvider = (
  kind: LegacyBackend,
  settings: FileSyncBackendsSettings,
): FileSyncProvider | null | Promise<FileSyncProvider | null> => {
  switch (kind) {
    case 'webdav':
      return settings.webdav ? createWebDAVProvider(settings.webdav) : null;
    case 's3':
      return settings.s3 ? createS3Provider(settings.s3) : null;
    case 'onedrive':
      return buildOneDriveProvider();
    case 'icloud':
      return buildICloudProvider();
    case 'gdrive':
      return buildGoogleDriveProvider();
  }
};

export const checkLegacyWebDAVRoot = async ({
  serverUrl,
  username,
  password,
  rootPath,
}: WebDAVSettings): Promise<void> => {
  const root = await checkWebDAVConnection({ serverUrl, username, password }, rootPath);
  if (root.code === 'ROOT_NOT_FOUND') throw new Error('Root directory not found');
};

export const canLegacyBackendRun = (kind: LegacyBackend): boolean => {
  if (kind === 'gdrive' && isWebAppPlatform() && !hasValidWebDriveToken()) return false;
  if (kind === 'icloud' && !isICloudSupportedPlatform()) return false;
  return true;
};
