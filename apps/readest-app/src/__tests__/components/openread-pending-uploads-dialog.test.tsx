// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import OpenReadPendingUploadsDialog from '@/app/library/components/OpenReadPendingUploadsDialog';
import type { OpenReadPendingImport } from '@/services/sync/file/openreadPendingImports';

const actions = vi.hoisted(() => ({
  listOpenReadPendingImports: vi.fn(),
  retryOpenReadPendingImport: vi.fn(),
  exportOpenReadPendingImport: vi.fn(),
  cancelOpenReadPendingImport: vi.fn(),
}));

vi.mock('@/services/sync/file/openreadPendingImports', () => ({
  ...actions,
  SupersededImport: class extends Error {},
}));

vi.mock('@/components/Dialog', () => ({
  default: ({ title, children }: { title: string; children: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, params?: { total: number }) =>
    params ? key.replace('{{total}}', String(params.total)) : key,
}));
vi.mock('@/utils/book', () => ({ formatBytes: (size: number) => size + ' B' }));

const book: OpenReadPendingImport = {
  hash: 'queued',
  revision: 'first',
  title: 'Example',
  filename: 'example.epub',
  size: 32,
  state: 'terminal',
  status: 413,
};

function open(item: OpenReadPendingImport) {
  actions.listOpenReadPendingImports.mockResolvedValue([item]);
  const publish = vi.fn();
  const onPublished = vi.fn();
  render(
    <OpenReadPendingUploadsDialog onClose={vi.fn()} onPublished={onPublished} publish={publish} />,
  );
  return { publish, onPublished };
}

beforeEach(() => {
  vi.resetAllMocks();
});
afterEach(cleanup);

test('shows the local count and upload reason and requires explicit local cancellation', async () => {
  open(book);
  await screen.findByText('Files waiting in this browser: 1');
  expect(screen.getByText('This file exceeds the upload limit.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel upload' }));
  expect(actions.cancelOpenReadPendingImport).not.toHaveBeenCalled();
  expect(screen.getByText(/Only the queued copy in this browser is removed/)).toBeTruthy();
  actions.cancelOpenReadPendingImport.mockResolvedValue({ status: 'ok' });
  actions.listOpenReadPendingImports.mockResolvedValue([]);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm cancellation' }));
  await screen.findByText('No pending uploads.');
  expect(actions.cancelOpenReadPendingImport).toHaveBeenCalledWith(book);
});

test('peer deletion only retries after explicit confirmation and updates the shelf on success', async () => {
  const deleted = {
    ...book,
    state: 'deleted' as const,
    deletion: { hash: book.hash, deletedAt: 10 },
  };
  const { publish, onPublished } = open(deleted);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(actions.retryOpenReadPendingImport).not.toHaveBeenCalled();
  const result = { hash: book.hash, title: 'Example' };
  actions.retryOpenReadPendingImport.mockResolvedValue({ status: 'ok', value: result });
  fireEvent.click(screen.getByRole('button', { name: 'Upload again' }));
  await waitFor(() => expect(onPublished).toHaveBeenCalledWith(result));
  expect(actions.retryOpenReadPendingImport).toHaveBeenCalledWith(deleted, publish, {
    deletion: deleted.deletion,
  });
});

test('shows a busy upload and disables actions while another tab owns it', async () => {
  open({ ...book, state: 'busy' });
  await screen.findByText('This upload is in progress in an open tab.');
  for (const name of ['Retry', 'Save queued file', 'Cancel upload']) {
    const button = screen.getByRole<HTMLButtonElement>('button', { name });
    expect(button.disabled).toBe(true);
  }
});
