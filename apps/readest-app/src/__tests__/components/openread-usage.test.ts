import { expect, test } from 'vitest';
import { formatBytes, isR2Usage } from '@/components/openread/r2Usage';

test('formats empty and nonzero buckets, and rejects invalid responses', () => {
  expect(formatBytes('0', 'en')).toBe('0 B');
  expect(formatBytes('2500000000', 'en')).toBe('2.5 GB');
  expect(isR2Usage({ usedBytes: '0', capacityLimitBytes: null, complete: true })).toBe(true);
  expect(isR2Usage({ usedBytes: '-1', capacityLimitBytes: null, complete: true })).toBe(false);
});
