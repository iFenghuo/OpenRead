import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MdStorage } from 'react-icons/md';
import Dialog from '@/components/Dialog';
import { useLibraryStore } from '@/store/libraryStore';
import { formatBytes, getBookUsageRows, isR2Usage, type R2Usage } from './r2Usage';

const labels = {
  zh: {
    title: '用量',
    used: '已使用',
    capacity: '桶容量上限',
    unlimited: '无硬上限',
    allowance: '标准存储免费额度',
    allowanceAmount: '每账户每月 10 GB-month',
    perBook: '每本书的占用',
    perBookNote: '含书籍文件、封面和阅读数据，按占用从大到小排列。',
    noBooks: '当前书架没有可显示的用量记录。',
    atLeast: '至少 ',
    loading: '正在读取用量…',
    needsSetup: '站点管理员还未配置访问密钥。',
    auth: '请使用管理员提供的访问链接重新验证。',
    unavailable: '暂时无法读取桶用量，请重试。',
    refresh: '刷新',
    caption: '超出免费额度按量计费。这里显示当前桶占用，不是账户账单用量。',
    partial: '对象较多，当前只显示已扫描部分的用量。',
  },
  en: {
    title: 'Storage usage',
    used: 'Storage used',
    capacity: 'Bucket capacity',
    unlimited: 'No hard limit',
    allowance: 'Standard storage free tier',
    allowanceAmount: '10 GB-month per account per month',
    perBook: 'Storage by book',
    perBookNote: 'Includes the book file, cover, and reading data. Largest first.',
    noBooks: 'No cloud storage usage records for books on this shelf.',
    atLeast: 'At least ',
    loading: 'Reading usage…',
    needsSetup: 'The site administrator has not set up a site key.',
    auth: 'Reopen this site with the access link from your administrator.',
    unavailable: 'Could not read bucket usage. Please try again.',
    refresh: 'Refresh',
    caption:
      'Usage above the free tier is billed. This shows current bucket usage, not account billing usage.',
    partial: 'This bucket has many objects. Only the scanned portion is shown.',
  },
};

type UsageState = 'loading' | 'needsSetup' | 'auth' | 'unavailable' | R2Usage;

export default function R2UsageButton() {
  const { i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? 'en';
  const copy = /^zh(?:-|$)/i.test(locale) ? labels.zh : labels.en;
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<UsageState>('loading');
  const library = useLibraryStore((s) => s.library);
  const sizes = typeof state === 'object' ? state.bookBytes : undefined;
  const books = useMemo(
    () => (open && sizes ? getBookUsageRows(library, sizes, locale) : []),
    [open, library, sizes, locale],
  );

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let active = true;
    const timer = setTimeout(() => controller.abort(), 12000);
    setState('loading');
    void (async () => {
      try {
        const response = await fetch('/api/openread/r2-usage', {
          cache: 'no-store',
          credentials: 'same-origin',
          redirect: 'manual',
          signal: controller.signal,
        });
        const result: unknown = response.ok ? await response.json() : null;
        if (active) {
          setState(
            response.type === 'opaqueredirect' || [401, 403].includes(response.status)
              ? 'auth'
              : response.status === 503 &&
                  (await response.json().catch(() => null))?.error === 'credentials_required'
                ? 'needsSetup'
                : isR2Usage(result)
                  ? result
                  : 'unavailable',
          );
        }
      } catch {
        if (active) setState('unavailable');
      } finally {
        clearTimeout(timer);
      }
    })();
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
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
            <dl className='space-y-2 text-sm'>
              <div className='flex items-baseline justify-between gap-2'>
                <dt>{copy.capacity}</dt>
                <dd>{copy.unlimited}</dd>
              </div>
              <div className='flex items-baseline justify-between gap-2'>
                <dt>{copy.used}</dt>
                <dd aria-live='polite'>
                  {typeof state === 'object'
                    ? (state.complete ? '' : copy.atLeast) + formatBytes(state.usedBytes, locale)
                    : '—'}
                </dd>
              </div>
              <div className='flex justify-between gap-3'>
                <dt>{copy.allowance}</dt>
                <dd className='text-right'>{copy.allowanceAmount}</dd>
              </div>
            </dl>
            <p className='text-base-content/70 text-xs' role='status'>
              {typeof state === 'string'
                ? copy[state]
                : state.complete
                  ? copy.caption
                  : copy.partial}
            </p>
            <button
              type='button'
              className='btn btn-ghost btn-sm'
              disabled={state === 'loading' || state === 'needsSetup'}
              onClick={() => setRefresh((n) => n + 1)}
            >
              {copy.refresh}
            </button>
            {sizes && (
              <section className='space-y-2' aria-label={copy.perBook}>
                <h3 className='text-sm font-medium'>{copy.perBook}</h3>
                <p className='text-base-content/70 text-xs'>{copy.perBookNote}</p>
                {books.length ? (
                  <ul className='max-h-[36vh] divide-y divide-base-200 overflow-y-auto sm:max-h-56'>
                    {books.map(({ hash, title, size }) => (
                      <li
                        key={hash}
                        className='flex items-start justify-between gap-3 py-2 text-sm'
                      >
                        <span className='min-w-0 break-words'>{title}</span>
                        <span className='shrink-0 tabular-nums'>
                          {typeof state === 'object' && !state.complete ? copy.atLeast : ''}
                          {formatBytes(size, locale)}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className='text-base-content/70 text-sm'>{copy.noBooks}</p>
                )}
              </section>
            )}
          </div>
        )}
      </Dialog>
    </>
  );
}
