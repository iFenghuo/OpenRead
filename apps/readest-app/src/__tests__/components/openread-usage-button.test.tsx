import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';
import R2UsageButton from '@/components/openread/R2UsageButton';

const { settings } = vi.hoisted(() => ({
  settings: {
    webdav: undefined as { serverUrl: string; username: string; password: string } | undefined,
  },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { resolvedLanguage: 'zh-CN' } }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: (selector: (state: { settings: typeof settings }) => unknown) =>
    selector({ settings }),
}));
vi.mock('@/components/Dialog', () => ({
  default: ({ isOpen, children }: { isOpen: boolean; children: ReactNode }) =>
    isOpen ? <div role='dialog'>{children}</div> : null,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  settings.webdav = undefined;
});

test('opens the usage dialog on demand and shows the real byte count and unlimited capacity', async () => {
  settings.webdav = { serverUrl: '/dav', username: 'reader', password: 'test' };
  const fetchMock = vi.fn(async () =>
    Response.json({ usedBytes: '1250000000', capacityLimitBytes: null, complete: true }),
  );
  vi.stubGlobal('fetch', fetchMock);
  render(<R2UsageButton />);
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'R2 用量' }));
  expect(await screen.findByText('1.25 GB')).toBeTruthy();
  expect(screen.getByText('无限制')).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/openread/r2-usage',
    expect.objectContaining({
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
    }),
  );
});

test('does not query usage with credentials for another WebDAV host', async () => {
  settings.webdav = {
    serverUrl: 'https://elsewhere.example/dav',
    username: 'reader',
    password: 'test',
  };
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  render(<R2UsageButton />);
  fireEvent.click(screen.getByRole('button', { name: 'R2 用量' }));
  expect(await screen.findByText(/配置本站的 \/dav/)).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalled();
});
