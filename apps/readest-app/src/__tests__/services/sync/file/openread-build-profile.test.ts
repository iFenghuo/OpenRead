// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://disabled.invalid');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'offline');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

test('only the Cloudflare self-hosted build bypasses the local file-sync plan gate', async () => {
  vi.stubEnv('NEXT_PUBLIC_OPENREAD_WORKERS', '1');
  const { isCloudSyncAllowed } = await import('@/utils/access');
  const { isReadestCloudEnabled, getActiveFileSyncBackends } = await import(
    '@/services/sync/cloudSyncProvider'
  );
  expect(isCloudSyncAllowed('free', false)).toBe(true);
  expect(
    getActiveFileSyncBackends({
      webdav: { enabled: true },
      s3: { enabled: true },
    } as never),
  ).toEqual(['openreadR2']);
  expect(isReadestCloudEnabled({ readestCloud: { enabled: true } } as never)).toBe(false);
});

test('the Workers build reuses upstream self-hosted gates without granting hosted plans', async () => {
  vi.stubEnv('OPENREAD_WORKERS_BUILD', '1');
  vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
  vi.stubEnv('SELF_HOSTED', '');
  vi.stubEnv('NODE_ENV', 'production');
  const configured = (await import('../../../../../next.config.mjs')).default;
  // Next inlines next.config.env into the exported client.
  expect(configured.env?.NEXT_PUBLIC_SELF_HOSTED).toBe('true');
  vi.stubEnv('NEXT_PUBLIC_SELF_HOSTED', configured.env?.NEXT_PUBLIC_SELF_HOSTED);
  const access = await import('@/utils/access');
  expect(access.isCustomTranslatorAllowed(null)).toBe(true);
  expect(access.isCustomTTSAllowed(null)).toBe(true);
  expect(access.isTTSCacheAllowed('free', false)).toBe(true);
  expect(access.isAbsOfflineAllowed('free', false)).toBe(true);
  expect(access.isAnkiAllowed('free', false)).toBe(true);
  expect(access.isNearbyPairingAllowed('free', false)).toBe(true);
  expect(access.isTTSInPlan('free')).toBe(false);
  vi.stubEnv('NEXT_PUBLIC_SELF_HOSTED', '');
  expect(access.isCustomTTSAllowed(null)).toBe(false);
});
