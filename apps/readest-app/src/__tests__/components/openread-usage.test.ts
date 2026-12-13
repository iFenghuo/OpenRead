import { expect, test } from 'vitest';
import { formatBytes, isR2Usage, localDavAuthorization } from '@/components/openread/r2Usage';

test('only sends configured credentials to the same-origin DAV path', () => {
  const origin = 'https://openread.example';
  const credentials = { username: 'reader', password: 'café' };
  const auth = localDavAuthorization({ ...credentials, serverUrl: origin + '/dav/' }, origin);
  expect(atob(auth!.slice(6))).toBe(
    String.fromCharCode(...new TextEncoder().encode('reader:café')),
  );
  for (const serverUrl of [
    'https://other.example/dav',
    origin + '/dav-other',
    origin + '/dav/../',
  ]) {
    expect(localDavAuthorization({ ...credentials, serverUrl }, origin)).toBeNull();
  }
});

test('formats empty and nonzero buckets, and rejects invalid responses', () => {
  expect(formatBytes('0', 'en')).toBe('0 B');
  expect(formatBytes('2500000000', 'en')).toBe('2.5 GB');
  expect(isR2Usage({ usedBytes: '0', capacityLimitBytes: null, complete: true })).toBe(true);
  expect(isR2Usage({ usedBytes: '-1', capacityLimitBytes: null, complete: true })).toBe(false);
});
