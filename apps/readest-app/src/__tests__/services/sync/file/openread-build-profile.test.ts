// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

test('only the Cloudflare self-hosted build bypasses the local file-sync plan gate', async () => {
  vi.stubEnv('NEXT_PUBLIC_OPENREAD_WORKERS', '1');
  const { isCloudSyncAllowed } = await import('@/utils/access');
  const { isReadestCloudEnabled } = await import('@/services/sync/cloudSyncProvider');
  expect(isCloudSyncAllowed('free', false)).toBe(true);
  expect(isReadestCloudEnabled({ readestCloud: { enabled: true } } as never)).toBe(false);
});
