import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MdStorage } from 'react-icons/md';
import Dialog from '@/components/Dialog';
import { useLibraryStore } from '@/store/libraryStore';
import { formatBytes, getBookUsageRows, isR2Usage, type R2Usage } from './r2Usage';

// Standard storage allowance at release, used only as a visual baseline.
const FREE_STORAGE_REFERENCE_BYTES = 10_000_000_000;
const USAGE_CACHE_TTL_MS = 30_000;

const labels = {
  zh: {
    title: '用量',
    used: '本桶当前占用',
    allowance: '免费容量上限',
    perBook: '每本书的占用',
    removed: '已移除书籍仍占用',
    other: '未归属当前书架及其他文件',
    perBookNote: '含书籍文件、封面和阅读数据，按占用从大到小排列。',
    noBooks: '当前书架没有可显示的用量记录。',
    noScannedBooks: '已扫描部分没有当前书架书籍的用量记录。',
    atLeast: '至少 ',
    loading: '正在读取用量…',
    needsSetup: '站点管理员还未配置访问密钥。',
    auth: '请使用管理员提供的访问链接重新验证。',
    unavailable: '暂时无法读取桶用量，请重试。',
    refresh: '刷新',
    caption:
      '此用量提醒以本项目发布时 Cloudflare 提供的免费容量上限为参考，不代表账户剩余免费额度。免费容量上限可能随 Cloudflare 政策调整，请以账户实际额度为准。',
    partial: '对象较多，当前只显示已扫描部分的用量。',
  },
  en: {
    title: 'Storage usage',
    used: 'Current bucket usage',
    allowance: 'Free storage limit',
    perBook: 'Storage by book',
    removed: 'Removed books',
    other: 'Other files and unlisted books',
    perBookNote: 'Includes the book file, cover, and reading data. Largest first.',
    noBooks: 'No cloud storage usage records for books on this shelf.',
    noScannedBooks: 'The scanned portion has no usage records for books on this shelf.',
    atLeast: 'At least ',
    loading: 'Reading usage…',
    needsSetup: 'The site administrator has not set up a site key.',
    auth: 'Reopen this site with the access link from your administrator.',
    unavailable: 'Could not read bucket usage. Please try again.',
    refresh: 'Refresh',
    caption:
      'This reminder uses the Cloudflare free storage limit at the time of release, not the account’s remaining allowance. The limit can change with Cloudflare policy; check your account for the actual allowance.',
    partial: 'This bucket has many objects. Only the scanned portion is shown.',
  },
};

type UsageState = 'loading' | 'needsSetup' | 'auth' | 'unavailable' | R2Usage;

export default function R2UsageButton() {
  const { i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? 'en';
  const copy = /^zh(?:-|$)/i.test(locale) ? labels.zh : labels.en;
  const cached = useRef<{ value: R2Usage; expires: number } | null>(null);
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<UsageState>('loading');
  const [refreshing, setRefreshing] = useState(false);
  const library = useLibraryStore((s) => s.library);
  const usage = typeof state === 'object' ? state : null;
  const sizes = usage?.bookBytes;
  const shownBytes = usage
    ? (usage.complete ? '' : copy.atLeast) + formatBytes(usage.usedBytes, locale)
    : '—';
  const freeLimit = formatBytes(String(FREE_STORAGE_REFERENCE_BYTES), locale);
  const percentage = usage
    ? Math.min(100, (Number(usage.usedBytes) / FREE_STORAGE_REFERENCE_BYTES) * 100)
    : 0;
  const books = useMemo(
    () => (open && sizes ? getBookUsageRows(library, sizes, locale) : []),
    [open, library, sizes, locale],
  );

  const removed = useMemo(() => {
    if (!sizes) return 0n;
    const hashes = new Set(library.filter((b) => b.deletedAt).map((b) => b.hash));
    for (const b of books) hashes.delete(b.hash);
    return Array.from(hashes).reduce((n, h) => n + BigInt(sizes[h] ?? '0'), 0n);
  }, [library, books, sizes]);
  const totalBytes = BigInt(usage?.usedBytes ?? '0');
  const categorizedBytes = removed + books.reduce((n, b) => n + b.bytes, 0n);
  const other = totalBytes > categorizedBytes ? totalBytes - categorizedBytes : 0n;
  const lowerBound = usage?.complete ? '' : copy.atLeast;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let active = true;
    let requestTimer: ReturnType<typeof setTimeout> | undefined;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;

    const refreshExpired = () => {
      const entry = cached.current;
      if (document.visibilityState === 'hidden' || !entry || entry.expires > Date.now()) return;
      cached.current = null;
      setRefresh((n) => n + 1);
    };
    const scheduleExpiry = (expires: number) => {
      expiryTimer = setTimeout(refreshExpired, Math.max(0, expires - Date.now()));
    };
    document.addEventListener('visibilitychange', refreshExpired);

    const entry = cached.current;
    if (entry && entry.expires > Date.now()) {
      setState(entry.value);
      setRefreshing(false);
      scheduleExpiry(entry.expires);
    } else {
      cached.current = null;
      setRefreshing(true);
      setState((previous) => (typeof previous === 'object' ? previous : 'loading'));
      requestTimer = setTimeout(() => controller.abort(), 12000);
      void (async () => {
        try {
          const response = await fetch('/api/openread/r2-usage', {
            cache: 'no-store',
            credentials: 'same-origin',
            redirect: 'manual',
            signal: controller.signal,
          });
          const result: unknown =
            response.ok || response.status === 503 ? await response.json().catch(() => null) : null;
          if (!active) return;

          if (response.ok && isR2Usage(result)) {
            const expires = Date.now() + USAGE_CACHE_TTL_MS;
            cached.current = { value: result, expires };
            setState(result);
            scheduleExpiry(expires);
          } else if (response.type === 'opaqueredirect' || [401, 403].includes(response.status)) {
            setState('auth');
          } else if (
            response.status === 503 &&
            result &&
            typeof result === 'object' &&
            'error' in result &&
            result.error === 'credentials_required'
          ) {
            setState('needsSetup');
          } else {
            setState('unavailable');
          }
        } catch {
          if (active) setState('unavailable');
        } finally {
          clearTimeout(requestTimer);
          if (active) setRefreshing(false);
        }
      })();
    }
    return () => {
      active = false;
      clearTimeout(requestTimer);
      clearTimeout(expiryTimer);
      controller.abort();
      document.removeEventListener('visibilitychange', refreshExpired);
    };
  }, [open, refresh]);

  return (
    <>
      <button
        type='button'
        aria-label={copy.title}
        title={copy.title}
        aria-haspopup='dialog'
        className='exclude-title-bar-mousedown btn btn-ghost h-8 min-h-8 w-8 p-0'
        onClick={() => {
          setState('loading');
          setOpen(true);
        }}
      >
        <MdStorage aria-hidden='true' size={18} />
      </button>
      <Dialog
        isOpen={open}
        title={copy.title}
        boxClassName='sm:w-[360px]! sm:h-auto'
        onClose={() => setOpen(false)}
      >
        {open && (
          <div className='space-y-3 px-5 pb-5'>
            <div
              className='bg-base-300 relative isolate overflow-hidden rounded-lg'
              role={usage ? 'meter' : undefined}
              aria-label={usage ? copy.used : undefined}
              aria-valuemin={usage ? 0 : undefined}
              aria-valuemax={usage ? 100 : undefined}
              aria-valuenow={usage ? percentage : undefined}
              aria-valuetext={usage ? `${shownBytes} / ${freeLimit} ${copy.allowance}` : undefined}
            >
              <div
                aria-hidden='true'
                className='absolute inset-y-0 start-0 bg-green-500/55'
                style={{ width: `${percentage}%` }}
              />
              <div className='relative flex min-h-12 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 py-2 text-sm font-semibold'>
                <span>{copy.used}</span>
                <span className='ms-auto text-end tabular-nums'>
                  <bdi className='whitespace-nowrap'>
                    {shownBytes} / {freeLimit}
                  </bdi>{' '}
                  <span className='text-base-content/80 whitespace-nowrap text-xs font-normal'>
                    {copy.allowance}
                  </span>
                </span>
              </div>
            </div>
            <p className='text-base-content/70 text-xs leading-relaxed'>{copy.caption}</p>
            {(!usage || !usage.complete) && (
              <p className='text-base-content/70 text-xs' role='status'>
                {typeof state === 'string' ? copy[state] : copy.partial}
              </p>
            )}
            <section className='border-base-200 space-y-2 border-t pt-3' aria-label={copy.perBook}>
              <div className='flex items-center justify-between gap-2'>
                <h3 className='text-sm font-semibold'>{copy.perBook}</h3>
                <button
                  type='button'
                  className='btn btn-outline btn-sm'
                  disabled={refreshing || state === 'loading' || state === 'needsSetup'}
                  onClick={() => {
                    cached.current = null;
                    setRefresh((n) => n + 1);
                  }}
                >
                  {copy.refresh}
                </button>
              </div>
              {sizes && (
                <>
                  <p className='text-base-content/70 text-xs'>{copy.perBookNote}</p>
                  {removed > 0n && (
                    <p>
                      {copy.removed} {lowerBound}
                      {formatBytes(String(removed), locale)}
                    </p>
                  )}
                  {other > 0n && (
                    <p>
                      {copy.other} {lowerBound}
                      {formatBytes(String(other), locale)}
                    </p>
                  )}
                  {books.length ? (
                    <ul className='max-h-[36vh] divide-y divide-base-200 overflow-y-auto sm:max-h-56'>
                      {books.map(({ hash, title, size }) => (
                        <li
                          key={hash}
                          className='flex items-start justify-between gap-3 py-2 text-sm'
                        >
                          <span className='min-w-0 break-words'>{title}</span>
                          <span className='shrink-0 tabular-nums'>
                            {lowerBound}
                            {formatBytes(size, locale)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className='text-base-content/70 text-sm'>
                      {usage?.complete ? copy.noBooks : copy.noScannedBooks}
                    </p>
                  )}
                </>
              )}
            </section>
          </div>
        )}
      </Dialog>
    </>
  );
}
