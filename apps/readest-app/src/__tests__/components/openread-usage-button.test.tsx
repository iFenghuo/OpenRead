import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';
import { useLibraryStore } from '@/store/libraryStore';
import R2UsageButton from '@/components/openread/R2UsageButton';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { resolvedLanguage: 'zh-CN' } }),
}));
vi.mock('@/components/Dialog', () => ({
  default: ({
    isOpen,
    children,
    onClose,
  }: {
    isOpen: boolean;
    children: ReactNode;
    onClose: () => void;
  }) =>
    isOpen ? (
      <div role='dialog'>
        <button onClick={onClose}>Close</button>
        {children}
      </div>
    ) : null,
}));

afterEach(() => {
  cleanup();
  useLibraryStore.setState({ library: [] });
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const makeBook = (hash: string, title: string, deletedAt?: number) => ({
  hash,
  title,
  deletedAt,
  author: '',
  sourceTitle: title,
  format: 'EPUB' as const,
  createdAt: 1,
  updatedAt: 1,
});

const showUsage = () => fireEvent.click(screen.getByRole('button', { name: '用量' }));
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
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
  fireEvent.click(screen.getByText('Close'));
  fireEvent.click(screen.getByRole('button', { name: '用量' }));
  await screen.findByRole('meter');
  expect(fetchMock).toHaveBeenCalledTimes(1);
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
  const library = [
    makeBook(first, '第一本'),
    makeBook(second, '第二本'),
    makeBook(removed, '已删除', 2),
  ];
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
          usedBytes: '17000',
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
  expect(screen.getByText(/已移除书籍仍占用 10 KB/)).toBeTruthy();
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

test('revalidates an expired result while open, stops on close, and reloads stale data on reopen', async () => {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const fetchMock = vi.fn(async () =>
    Response.json({ usedBytes: '2500', capacityLimitBytes: null, complete: true }),
  );
  vi.stubGlobal('fetch', fetchMock);
  render(<R2UsageButton />);
  await act(async () => void showUsage());
  expect(screen.getByRole('meter')).toBeTruthy();
  await advance(29_999);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByText('Close'));
  await advance(90_000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await act(async () => void showUsage());
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test('defers expiry revalidation in a hidden tab and does not poll after an error', async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ usedBytes: '2500', capacityLimitBytes: null, complete: true }),
    )
    .mockRejectedValueOnce(new Error('Offline'));
  vi.stubGlobal('fetch', fetchMock);
  render(<R2UsageButton />);
  await act(async () => void showUsage());
  visibility.mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  await advance(60_000);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  visibility.mockReturnValue('visible');
  await act(async () => void fireEvent(document, new Event('visibilitychange')));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('status').textContent).toContain('暂时无法读取');
  await advance(90_000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('marks all partial usage rows as lower bounds and distinguishes an unscanned shelf', async () => {
  const active = 'a'.repeat(32);
  const removed = 'b'.repeat(32);
  const missing = 'c'.repeat(32);
  useLibraryStore.setState({ library: [makeBook(active, '在读'), makeBook(removed, '已删除', 2)] });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        usedBytes: '9000',
        capacityLimitBytes: null,
        complete: false,
        bookBytes: { [active]: '2000', [removed]: '3000' },
      }),
    ),
  );
  render(<R2UsageButton />);
  showUsage();
  await screen.findByRole('meter');
  expect(screen.getByText(/已移除书籍仍占用 至少 3 KB/)).toBeTruthy();
  expect(screen.getByText(/未归属当前书架及其他文件 至少 4 KB/)).toBeTruthy();
  expect(screen.getByRole('listitem').textContent).toBe('在读至少 2 KB');
  act(() => useLibraryStore.setState({ library: [makeBook(missing, '未扫描到的书')] }));
  expect(screen.getByText('已扫描部分没有当前书架书籍的用量记录。')).toBeTruthy();
});

test('does not double count duplicate shelf records or show a negative remainder', async () => {
  const active = 'a'.repeat(32);
  const removed = 'b'.repeat(32);
  const activeBook = makeBook(active, '在读');
  const removedBook = makeBook(removed, '已删除', 2);
  useLibraryStore.setState({ library: [activeBook, activeBook, removedBook, removedBook] });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        usedBytes: '4000',
        capacityLimitBytes: null,
        complete: true,
        bookBytes: { [active]: '3000', [removed]: '2000' },
      }),
    ),
  );
  render(<R2UsageButton />);
  showUsage();
  await screen.findByRole('meter');
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(screen.getByText(/已移除书籍仍占用 2 KB/)).toBeTruthy();
  expect(screen.queryByText(/未归属当前书架及其他文件/)).toBeNull();
});
