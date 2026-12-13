import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

const onAuthStateChange = vi.hoisted(() => vi.fn());
vi.mock('@/utils/supabase', () => ({ supabase: { auth: { onAuthStateChange } } }));
vi.mock('@/libs/payment/gift/client', () => ({ claimGiftCards: vi.fn() }));
vi.mock('@/libs/syncDevices', () => ({ fetchSyncDevices: vi.fn(), hasDeviceLimit: vi.fn() }));
vi.mock('posthog-js', () => ({ default: { identify: vi.fn() } }));

import { AuthProvider, useAuth } from '@/context/AuthContext';

function AccountState() {
  const { token, user } = useAuth();
  return <span>{token || user ? 'Account active' : 'No Readest account'}</span>;
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  localStorage.clear();
});

test('the Workers build ignores saved Readest credentials and does not start the account client', () => {
  vi.stubEnv('NEXT_PUBLIC_OPENREAD_WORKERS', '1');
  localStorage.setItem('token', 'previous-test-token');
  localStorage.setItem('refresh_token', 'previous-test-refresh');
  localStorage.setItem('user', '{"id":"old-test-account"}');
  render(
    <AuthProvider>
      <AccountState />
    </AuthProvider>,
  );
  expect(screen.getByText('No Readest account')).toBeTruthy();
  expect(onAuthStateChange).not.toHaveBeenCalled();
});
