import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';
import R2UsageButton from '@/components/openread/R2UsageButton';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { resolvedLanguage: 'zh-CN' } }),
}));
vi.mock('@/components/Dialog', () => ({
  default: ({ isOpen, children }: { isOpen: boolean; children: ReactNode }) =>
    isOpen ? <div role='dialog'>{children}</div> : null,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('opens the usage dialog on demand and shows the real byte count and unlimited capacity', async () => {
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
      redirect: 'manual',
      credentials: 'same-origin',
    }),
  );
});

test('reports missing server configuration without requesting WebDAV settings', async () => {
  const fetchMock = vi.fn(async () =>
    Response.json({ error: 'credentials_required' }, { status: 503 }),
  );
  vi.stubGlobal('fetch', fetchMock);
  render(<R2UsageButton />);
  fireEvent.click(screen.getByRole('button', { name: 'R2 用量' }));
  expect(await screen.findByText(/未配置 R2 访问保护/)).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
