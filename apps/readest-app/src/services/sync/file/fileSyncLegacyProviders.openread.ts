import type * as Legacy from './fileSyncLegacyProviders';

// There is no legacy transport or OAuth code in the OpenRead Web build.
export const buildLegacyFileSyncProvider: typeof Legacy.buildLegacyFileSyncProvider = () => null;
export const canLegacyBackendRun: typeof Legacy.canLegacyBackendRun = () => false;
export const checkLegacyWebDAVRoot: typeof Legacy.checkLegacyWebDAVRoot = async () => {
  throw new Error('WebDAV is not available in OpenRead');
};
