import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';
import { useLibraryStore } from '@/store/libraryStore';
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
  useLibraryStore.setState({ library: [] });
  vi.unstubAllGlobals();
});

test('opens the usage dialog on demand and shows the real byte count as a fraction of the release-time reference', async () => {
  const fetchMock = vi.fn(async () =>
    Response.json({ usedBytes: '1250000000', capacityLimitBytes: null, complete: true }),
  );
  vi.stubGlobal('fetch', fetchMock);
  render(<R2UsageButton />);
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '用量' }));
  const meter = await screen.findByRole('meter', { name: '本桶当前占用' });
  expect(meter.getAttribute('aria-valuetext')).toBe('1.25 GB / 10 GB 免费容量上限');
  expect(meter.getAttribute('aria-valuenow')).toBe('12.5');
  expect(screen.getByText(/Cloudflare 政策调整/)).toBeTruthy();
  expect(screen.queryByText('参考线')).toBeNull();
  expect(screen.queryByText('无硬上限')).toBeNull();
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
  fireEvent.click(screen.getByRole('button', { name: '用量' }));
  expect(await screen.findByText(/未配置访问密钥/)).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('refreshes exact per-book storage and reorders visible books without modifying the shelf', async () => {
  const first = 'a'.repeat(32);
  const second = 'b'.repeat(32);
  const removed = 'c'.repeat(32);
  const make = (hash: string, title: string, deletedAt?: number) => ({
    hash,
    title,
    deletedAt,
    author: '',
    sourceTitle: title,
    format: 'EPUB' as const,
    createdAt: 1,
    updatedAt: 1,
  });
  const library = [make(first, '第一本'), make(second, '第二本'), make(removed, '已删除', 2)];
  useLibraryStore.setState({ library });
  const usage = { usedBytes: '15000', capacityLimitBytes: null, complete: true };
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          ...usage,
          bookBytes: { [first]: '2000', [second]: '3000', [removed]: '10000' },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          ...usage,
          bookBytes: { [first]: '4000', [second]: '3000', [removed]: '10000' },
        }),
      ),
  );
  render(<R2UsageButton />);
  fireEvent.click(screen.getByRole('button', { name: '用量' }));
  await screen.findByText('2 KB');
  expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    '第二本3 KB',
    '第一本2 KB',
  ]);
  expect(screen.queryByText('已删除')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '刷新' }));
  await screen.findByText('4 KB');
  expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    '第一本4 KB',
    '第二本3 KB',
  ]);
  expect(useLibraryStore.getState().library).toBe(library);
});

test('caps the meter at 100 percent but keeps the true scanned amount and partial warning', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({ usedBytes: '12000000000', capacityLimitBytes: null, complete: false }),
    ),
  );
  render(<R2UsageButton />);
  fireEvent.click(screen.getByRole('button', { name: '用量' }));
  const meter = await screen.findByRole('meter');
  expect(meter.getAttribute('aria-valuenow')).toBe('100');
  expect(meter.getAttribute('aria-valuetext')).toBe('至少 12 GB / 10 GB 免费容量上限');
  expect(screen.getByRole('status').textContent).toContain('只显示已扫描部分');
});
