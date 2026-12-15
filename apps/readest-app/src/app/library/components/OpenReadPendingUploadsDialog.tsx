import { useCallback, useEffect, useRef, useState } from 'react';
import Dialog from '@/components/Dialog';
import { useTranslation, type TranslationFunc } from '@/hooks/useTranslation';
import { formatBytes } from '@/utils/book';
import type { Book } from '@/types/book';
import {
  cancelOpenReadPendingImport,
  exportOpenReadPendingImport,
  listOpenReadPendingImports,
  type ImportContext,
  type OpenReadPendingImport,
  retryOpenReadPendingImport,
  SupersededImport,
} from '@/services/sync/file/openreadPendingImports';

type Action = 'retry' | 'export' | 'cancel';
type Confirmation = { action: 'retry' | 'cancel'; item: OpenReadPendingImport };

function describe(item: OpenReadPendingImport, _: TranslationFunc) {
  switch (item.state) {
    case 'busy':
      return _('This upload is in progress in an open tab.');
    case 'deleted':
      return item.deletion?.legacyUnverified
        ? _(
            'The deleted cloud copy could not be verified. Save the queued file and import it again.',
          )
        : _('Paused because this book was deleted on another device.');
    case 'auth':
      return _('Your session has expired. Reopen the site and enter your access key.');
    case 'metadata':
      return _('The cloud shelf is too large to update.');
    case 'terminal':
      if (item.status === 413) return _('This file exceeds the upload limit.');
      if (item.status === 403) return _('Storage rejected this file due to access permissions.');
      if (item.code === 'CONFLICT')
        return _('The existing cloud file differs and was left unchanged.');
      return _('Storage rejected this file. The queued copy is still here.');
    case 'retry':
      if (item.status === 429) return _('The server asked OpenRead to wait before retrying.');
      if (item.code === 'NETWORK') return _('The connection was interrupted. OpenRead will retry.');
      if (item.code === 'CONFLICT') return _('The cloud shelf changed. OpenRead will retry.');
      return _('Storage is temporarily unavailable. OpenRead will retry.');
    default:
      return _('Waiting to upload.');
  }
}

function saveFile(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Keep the URL alive while mobile browsers hand the download off.
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

interface Props {
  onClose: () => void;
  publish: (book: Book, file: File, cover: Blob | null, context: ImportContext) => Promise<Book>;
  onPublished: (book: Book) => Promise<void>;
}

export default function OpenReadPendingUploadsDialog({ onClose, publish, onPublished }: Props) {
  const _ = useTranslation();
  const [queue, setQueue] = useState<OpenReadPendingImport[] | null>(null);
  const [readError, setReadError] = useState(false);
  const [notice, setNotice] = useState('');
  const [running, setRunning] = useState<string | null>(null);
  const busy = useRef(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const requestId = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++requestId.current;
    try {
      const items = await listOpenReadPendingImports();
      if (id === requestId.current) {
        setQueue(items);
        setReadError(false);
      }
    } catch {
      if (id === requestId.current) setReadError(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 5_000);
    return () => {
      ++requestId.current;
      window.clearInterval(timer);
    };
  }, [refresh]);

  const run = async (action: Action, item: OpenReadPendingImport, confirmed = false) => {
    if (busy.current) return;
    busy.current = true;
    setRunning(item.hash);
    setConfirmation(null);
    setNotice('');
    try {
      if (action === 'retry') {
        const result = await retryOpenReadPendingImport(
          item,
          publish,
          confirmed ? { deletion: item.deletion } : undefined,
        );
        if (result.status === 'ok') {
          try {
            await onPublished(result.value);
          } catch {
            setNotice(_('Uploaded. Refresh the shelf if the book does not appear yet.'));
          }
          return;
        }
        if (result.status === 'select-original') {
          setNotice(
            _(
              'The deleted cloud copy could not be verified. Save the queued file and import it again.',
            ),
          );
          return;
        }
        if (result.status === 'confirm-deletion') {
          setNotice(_('This book was deleted on another device. Review the queue and confirm.'));
          return;
        }
        setNotice(
          result.status === 'busy'
            ? _('This upload is in progress in an open tab.')
            : _('This upload changed. Review the current queue.'),
        );
      } else if (action === 'export') {
        const result = await exportOpenReadPendingImport(item);
        if (result.status === 'ok') saveFile(result.value);
        else
          setNotice(
            result.status === 'busy'
              ? _('This upload is in progress in an open tab.')
              : _('This upload changed. Review the current queue.'),
          );
      } else {
        const result = await cancelOpenReadPendingImport(item);
        if (result.status !== 'ok')
          setNotice(
            result.status === 'busy'
              ? _('This upload is in progress in an open tab.')
              : _('This upload changed. Review the current queue.'),
          );
      }
    } catch (error) {
      if (error instanceof SupersededImport) {
        setNotice(_('This book was deleted on another device. Review the queue and confirm.'));
      } else {
        setNotice(
          action === 'retry'
            ? _('Upload did not finish. Refresh the queue to see its status.')
            : _('Operation failed'),
        );
      }
    } finally {
      if (action !== 'export') await refresh();
      busy.current = false;
      setRunning(null);
    }
  };

  return (
    <Dialog
      isOpen
      title={_('Pending uploads')}
      onClose={onClose}
      boxClassName='sm:min-w-[440px] sm:max-w-[560px] sm:h-auto! sm:max-h-[80%]'
      contentClassName='my-0! px-5! pt-0! pb-4! grow-0!'
    >
      <div className='space-y-3'>
        <div className='flex items-center justify-between gap-2'>
          <p className='text-sm' aria-live='polite'>
            {readError
              ? _('This browser could not open the local upload queue.')
              : queue
                ? _('Files waiting in this browser: {{total}}', { total: queue.length })
                : _('Loading…')}
          </p>
          <button type='button' className='btn btn-ghost btn-sm' onClick={() => void refresh()}>
            {_('Refresh')}
          </button>
        </div>
        {notice && (
          <p role='status' className='bg-base-200 rounded-lg p-2 text-sm'>
            {notice}
          </p>
        )}
        {!readError && queue?.length === 0 && <p className='text-sm'>{_('No pending uploads.')}</p>}
        {!readError && !!queue?.length && (
          <p className='text-base-content/60 text-xs'>
            {_(
              'Some formats are converted before upload. Saving a queued file downloads that copy, which may not match the originally selected format.',
            )}
          </p>
        )}
        {!readError && !!queue?.length && (
          <ul className='border-base-300 divide-base-300 divide-y rounded-xl border'>
            {queue.map((item) => {
              const disabled = running !== null || item.state === 'busy';
              const confirm =
                confirmation?.item.hash === item.hash &&
                confirmation.item.revision === item.revision
                  ? confirmation
                  : null;
              return (
                <li key={item.hash} className='p-3'>
                  <p className='break-all text-sm font-medium'>{item.title || item.filename}</p>
                  <p className='text-base-content/60 break-all text-xs'>
                    {item.title !== item.filename ? item.filename + ' · ' : ''}
                    {formatBytes(item.size, navigator.language)}
                  </p>
                  <p className='mt-1 text-sm'>{describe(item, _)}</p>
                  {confirm ? (
                    <div className='bg-base-200 mt-2 space-y-2 rounded-lg p-2 text-sm'>
                      <p>
                        {confirm.action === 'cancel'
                          ? _(
                              'Cancel this upload? Only the queued copy in this browser is removed. Cloud files are not deleted. Save the queued file first if you need it.',
                            )
                          : _(
                              'Upload this book again even though another device deleted it? A newer deletion will still be respected.',
                            )}
                      </p>
                      <div className='flex flex-wrap gap-1'>
                        <button
                          type='button'
                          className='btn btn-ghost btn-sm'
                          onClick={() => setConfirmation(null)}
                        >
                          {_('Back')}
                        </button>
                        <button
                          type='button'
                          className='btn btn-contrast btn-sm'
                          disabled={disabled}
                          onClick={() => void run(confirm.action, confirm.item, true)}
                        >
                          {confirm.action === 'cancel'
                            ? _('Confirm cancellation')
                            : _('Upload again')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className='mt-2 flex flex-wrap gap-1'>
                      <button
                        type='button'
                        className='btn btn-ghost btn-sm'
                        disabled={disabled || !!item.deletion?.legacyUnverified}
                        onClick={() =>
                          item.state === 'deleted'
                            ? setConfirmation({ action: 'retry', item })
                            : void run('retry', item)
                        }
                      >
                        {running === item.hash ? _('Working…') : _('Retry')}
                      </button>
                      <button
                        type='button'
                        className='btn btn-ghost btn-sm'
                        disabled={disabled}
                        onClick={() => void run('export', item)}
                      >
                        {_('Save queued file')}
                      </button>
                      <button
                        type='button'
                        className='btn btn-ghost btn-sm text-error'
                        disabled={disabled}
                        onClick={() => setConfirmation({ action: 'cancel', item })}
                      >
                        {_('Cancel upload')}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <div className='flex justify-end'>
          <button
            type='button'
            className='btn btn-contrast btn-sm min-w-24 rounded-lg'
            onClick={onClose}
          >
            {_('Close')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
