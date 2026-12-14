import { act, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Providers, { signalWindowsThemePaint } from '@/components/Providers';

const { listeners, emit } = vi.hoisted(() => ({
  listeners: new Set<(lng: string) => void>(),
  emit: vi.fn(async () => {}),
}));

vi.mock('@tauri-apps/api/event', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/event')>()),
  emit,
}));

vi.mock('@/i18n/i18n', () => ({
  default: {
    on: (_event: string, fn: (lng: string) => void) => listeners.add(fn),
    off: (_event: string, fn: (lng: string) => void) => listeners.delete(fn),
  },
}));

// Without an appService, Providers skips settings loading and renders nothing,
// so only its UI language effect runs.
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));

afterEach(() => {
  emit.mockClear();
  vi.unstubAllGlobals();
});

const changeLanguage = (lng: string) =>
  act(() => {
    localStorage.setItem('i18nextLng', lng);
    listeners.forEach((fn) => fn(lng));
  });

it('sets the html dir from the UI language', () => {
  render(<Providers>{null}</Providers>);

  changeLanguage('ar');
  expect(document.documentElement.lang).toBe('ar');
  expect(document.documentElement.dir).toBe('rtl');

  changeLanguage('en');
  expect(document.documentElement.dir).toBe('ltr');
});

it('does not request a paint notification in browsers or non-Windows native apps', async () => {
  const frame = vi.fn();
  vi.stubGlobal('requestAnimationFrame', frame);

  await signalWindowsThemePaint({ appPlatform: 'web', isWindowsApp: false });
  await signalWindowsThemePaint({ appPlatform: 'tauri', isWindowsApp: false });

  expect(frame).not.toHaveBeenCalled();
  expect(emit).not.toHaveBeenCalled();
});

it('notifies the Windows native shell after two frames', async () => {
  const frame = vi.fn((callback: FrameRequestCallback) => {
    queueMicrotask(() => callback(0));
    return 1;
  });
  vi.stubGlobal('requestAnimationFrame', frame);

  await signalWindowsThemePaint({ appPlatform: 'tauri', isWindowsApp: true });

  expect(frame).toHaveBeenCalledTimes(2);
  expect(emit).toHaveBeenCalledExactlyOnceWith('window-themed');
  expect(emit.mock.invocationCallOrder[0]).toBeGreaterThan(frame.mock.invocationCallOrder[1]!);
});

it('still notifies the Windows native shell if the hidden window never paints', async () => {
  const frame = vi.fn(() => 1);
  vi.stubGlobal('requestAnimationFrame', frame);

  await signalWindowsThemePaint({ appPlatform: 'tauri', isWindowsApp: true });

  expect(frame).toHaveBeenCalledTimes(1);
  expect(emit).toHaveBeenCalledExactlyOnceWith('window-themed');
});
