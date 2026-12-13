import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MdStorage } from 'react-icons/md';
import Dialog from '@/components/Dialog';
import { formatBytes, isR2Usage, type R2Usage } from './r2Usage';

const labels = {
  zh: {
    title: 'R2 用量',
    used: '已使用',
    capacity: '容量上限',
    unlimited: '无限制',
    atLeast: '至少 ',
    loading: '正在读取用量…',
    needsSetup: '站点管理员还未配置 R2 访问保护。',
    auth: '请重新打开本站并通过 Cloudflare Access 验证。',
    unavailable: '暂时无法读取桶用量，请重试。',
    refresh: '刷新',
    caption: '按桶中已完成的对象统计，不等于账单用量。',
    partial: '对象较多，当前只显示已扫描部分的用量。',
  },
  en: {
    title: 'R2 usage',
    used: 'Storage used',
    capacity: 'Bucket capacity',
    unlimited: 'Unlimited',
    atLeast: 'At least ',
    loading: 'Reading usage…',
    needsSetup: 'The site administrator has not set up R2 access protection.',
    auth: 'Reopen this site and sign in through Cloudflare Access.',
    unavailable: 'Could not read bucket usage. Please try again.',
    refresh: 'Refresh',
    caption: 'Counts completed objects in this bucket, not billable usage.',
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
          </div>
        )}
      </Dialog>
    </>
  );
}
