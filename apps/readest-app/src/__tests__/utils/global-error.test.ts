// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { handleGlobalError } from '@/utils/error';

afterEach(() => vi.unstubAllGlobals());

it('keeps ordinary reader errors visible and only retries a stale chunk once', () => {
  const reload = vi.fn();
  const values = new Map<string, string>();
  vi.stubGlobal('window', { location: { reload } });
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => values.get(key),
    setItem: (key: string, value: string) => values.set(key, value),
  });
  handleGlobalError(new Error('Book could not be opened'));
  expect(reload).not.toHaveBeenCalled();
  handleGlobalError(new Error('Loading chunk 12 failed'));
  handleGlobalError(new Error('Loading chunk 12 failed'));
  expect(reload).toHaveBeenCalledTimes(1);
});
