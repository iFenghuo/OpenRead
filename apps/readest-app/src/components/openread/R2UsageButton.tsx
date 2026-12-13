import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MdStorage } from 'react-icons/md';
import Dialog from '@/components/Dialog';
import { useSettingsStore } from '@/store/settingsStore';
import { formatBytes, isR2Usage, localDavAuthorization, type R2Usage } from './r2Usage';

const labels = {
  zh: {
    title: 'R2 用量',
    used: '已使用',
    capacity: '容量上限',
    unlimited: '无限制',
    atLeast: '至少 ',
    loading: '正在读取用量…',
    needsSetup: '请先在「设置 → 集成 → WebDAV」配置本站的 /dav 地址和凭证。',
    auth: 'WebDAV 凭证不正确，请在设置中检查。',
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
    needsSetup:
      'Configure this site’s /dav URL and credentials under Settings → Integrations → WebDAV.',
    auth: 'Check the WebDAV credentials in Settings.',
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
  const webdav = useSettingsStore((s) => s.settings.webdav);
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<UsageState>('loading');

  useEffect(() => {
    if (!open) return;
    const authorization = localDavAuthorization(webdav, window.location.origin);
    if (!authorization) {
      setState('needsSetup');
      return;
    }
    const controller = new AbortController();
    let active = true;
    const timer = setTimeout(() => controller.abort(), 12000);
    setState('loading');
    void (async () => {
      try {
        const response = await fetch('/api/openread/r2-usage', {
          headers: { Authorization: authorization },
          cache: 'no-store',
          credentials: 'omit',
          redirect: 'error',
          signal: controller.signal,
        });
        const result: unknown = response.ok ? await response.json() : null;
        if (active) {
          setState(response.status === 401 ? 'auth' : isR2Usage(result) ? result : 'unavailable');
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
  }, [open, refresh, webdav]);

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
