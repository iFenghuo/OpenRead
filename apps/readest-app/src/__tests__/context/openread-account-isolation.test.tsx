// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { AuthProvider, useAuth } from '@/context/OpenReadAuthContext';
import { getAccessToken, getSignedInToken, getUserID, validateUserAndToken } from '@/utils/access';

const loadSupabase = vi.hoisted(() => vi.fn());
vi.mock('@/utils/supabase', () => {
  loadSupabase();
  return { supabase: { auth: { getClaims: vi.fn(), getSession: vi.fn() } } };
});

describe('OpenRead account isolation', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_OPENREAD_WORKERS', '1');
    window.localStorage.setItem('token', 'legacy-token');
    window.localStorage.setItem('user', JSON.stringify({ id: 'legacy-user' }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    window.localStorage.removeItem('token');
    window.localStorage.removeItem('user');
  });

  it('always provides a stable local account without using hosted auth', async () => {
    const { result, rerender, unmount } = renderHook(useAuth, { wrapper: AuthProvider });
    const auth = result.current;
    expect(auth.token).toBeNull();
    expect(auth.user).toBeNull();
    expect(await auth.refresh()).toBe(false);
    rerender();
    expect(result.current).toBe(auth);
    unmount();
    expect(loadSupabase).not.toHaveBeenCalled();
  });

  it.each([
    'web',
    'tauri',
  ])('ignores legacy %s credentials before importing Supabase', async (platform) => {
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', platform);
    expect(getSignedInToken()).toBeNull();
    expect(await getAccessToken()).toBeNull();
    expect(await getUserID()).toBeNull();
    expect(await validateUserAndToken('Bearer legacy-token')).toEqual({});
    expect(loadSupabase).not.toHaveBeenCalled();
    expect(window.localStorage.getItem('token')).toBe('legacy-token');
  });
});
