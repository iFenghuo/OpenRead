import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyOpenReadResiduals } from './r2-cleanup-plan.mjs';

const ids = Array.from('abcdefg', (c) => c.repeat(32));
const [live, pending, recent, old, unknown, conflicting] = ids;
const file = (hash, name, size) => ({ key: `Readest/books/${hash}/${name}`, size });

test('requires review and protects live, pending, recent, and unknown objects', () => {
  const books = [
    { hash: live },
    { hash: pending, deletedAt: 10 },
    { hash: recent, deletedAt: 100 },
    { hash: old, deletedAt: 20 },
    { hash: conflicting, deletedAt: 30 },
    { hash: conflicting, deletedAt: 40 },
  ];
  const objects = [
    file(live, 'book.epub', 1),
    file(pending, 'book.epub', 2),
    file(recent, 'book.epub', 4),
    file(old, 'book.epub', 8),
    file(old, 'config.json', 16),
    file(unknown, 'config.json', 32),
    file(conflicting, 'book.epub', 64),
    file(old, 'other/nested.epub', 128),
    { key: 'other/reference', size: 256 },
  ];
  assert.deepEqual(classifyOpenReadResiduals(objects, books, new Set([pending]), 100), {
    protected: '3',
    recent: '4',
    review: '24',
    unknown: '480',
  });
});

test('live data always wins over a conflicting tombstone in a read-only classification', () => {
  assert.deepEqual(
    classifyOpenReadResiduals(
      [file(live, 'book.epub', 1)],
      [{ hash: live, deletedAt: 20 }, { hash: live }],
      new Set(),
      100,
    ),
    { protected: '1', recent: '0', review: '0', unknown: '0' },
  );
});
