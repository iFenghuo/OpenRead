import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { classifyOpenReadResiduals, summarizeOpenReadResiduals } from './r2-cleanup-plan.mjs';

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

test('review groups summarize recognized objects without emitting keys; invalid inventory is rejected', () => {
  const entries = [
    file(old, 'book.epub', 8),
    file(old, 'future-plugin.data', 12),
    file(old, 'bad\\body.epub', 6),
    file(old, 'cover.png', 16),
    file(old, 'config.json', 32),
  ];
  const books = [{ hash: old, deletedAt: 20 }];
  const report = summarizeOpenReadResiduals(entries, books, new Set(), 100);
  assert.deepEqual(report, {
    bytes: { protected: '0', recent: '0', review: '56', unknown: '18' },
    counts: { protected: 0, recent: 0, review: 3, unknown: 2 },
    review: [{
      hash: old, deletedAt: 20, bytes: '56', objects: 3, bodyCandidates: 1, cover: 1, readingData: 1,
    }],
  });
  assert.ok(!JSON.stringify(report).includes('Readest/books/'));
  assert.throws(
    () => summarizeOpenReadResiduals([...entries, entries[0]], books, new Set(), 100),
    /repeated inventory object key/,
  );
});

test('offline CLI reports compact bytes and suppresses review if either snapshot is incomplete', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'openread-storage-report-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../scripts/inspect-openread-storage.mjs', import.meta.url));
  const index = join(directory, 'library.json');
  const inventory = join(directory, 'inventory.json');
  const pendingSnapshot = join(directory, 'pending.json');
  const fixtureBook = {
    hash: old,
    format: 'EPUB',
    title: '合成书目',
    sourceTitle: '合成书目',
    author: 'Synthetic author',
    createdAt: 1,
    updatedAt: 2,
    progress: [17, 120],
    readingStatus: 'reading',
    metadata: {
      title: '合成书目',
      author: 'Synthetic author',
      language: 'zh',
      subject: ['测试'],
      description: '仅用于验证 UTF-8 字节数。',
    },
  };
  const indexValue = {
    schemaVersion: 1,
    updatedAt: 30,
    books: [{ ...fixtureBook, deletedAt: 20 }, { ...fixtureBook, hash: live, uploadedAt: 2 }],
    uploadedHashes: [live],
    emptyDirs: [unknown],
  };
  writeFileSync(index, JSON.stringify(indexValue, null, 2));
  const writeInventory = (complete) => writeFileSync(inventory, JSON.stringify({
    complete,
    objects: [file(old, 'book.epub', 11), file(pending, 'book.epub', 13)],
  }));
  const writePending = (complete) => writeFileSync(pendingSnapshot, JSON.stringify({
    complete, hashes: [pending],
  }));
  const args = ['--index', index, '--inventory', inventory, '--older-than', '2026-01-01'];
  const run = (parameters) => {
    const names = readdirSync(directory);
    const before = Object.fromEntries(names.map((name) => [name, readFileSync(join(directory, name))]));
    const result = spawnSync(process.execPath, [cli, ...parameters], { cwd: directory, encoding: 'utf8' });
    assert.deepEqual(readdirSync(directory), names);
    for (const [name, bytes] of Object.entries(before)) {
      assert.deepEqual(readFileSync(join(directory, name)), bytes);
    }
    return result;
  };
  const parse = (parameters) => {
    const response = run(parameters);
    assert.equal(response.status, 0, response.stderr);
    return JSON.parse(response.stdout);
  };
  const indexOnly = parse(['--index', index]);
  assert.equal(indexOnly.readOnly, true);
  assert.equal(indexOnly.index.compactBytes, Buffer.byteLength(JSON.stringify(indexValue)));
  assert.ok(indexOnly.index.inputBytes > indexOnly.index.compactBytes);
  assert.equal(indexOnly.index.rows, 2);
  assert.equal(indexOnly.index.deletedRows, 1);
  assert.equal(indexOnly.residuals, undefined);

  writeInventory(true);
  assert.deepEqual(parse(args).residuals.review, []);
  writePending(false);
  assert.deepEqual(parse([...args, '--pending', pendingSnapshot]).residuals.review, []);
  writePending(true);
  writeInventory(false);
  assert.deepEqual(parse([...args, '--pending', pendingSnapshot]).residuals.review, []);
  writeInventory(true);
  const report = parse([...args, '--pending', pendingSnapshot]);
  assert.equal(report.residuals.reviewSuppressed, false);
  assert.deepEqual(report.residuals.bytes, { protected: '13', recent: '0', review: '11', unknown: '0' });
  assert.deepEqual(report.residuals.review.map(({ hash }) => hash), [old]);
  assert.doesNotMatch(JSON.stringify(report), /Readest\/books|合成书目/);

  assert.equal(run([...args, '--delete', 'true']).status, 1);
  assert.equal(run([...args.slice(0, -1), '2026-02-30']).status, 1);

  // A sparse input exceeding the bound should be rejected before reading it.
  const oversized = join(directory, 'oversized.json');
  writeFileSync(oversized, '');
  const oversizedBytes = 128 * 1024 * 1024 + 1;
  truncateSync(oversized, oversizedBytes);
  const rejected = spawnSync(process.execPath, [cli, '--index', oversized], { encoding: 'utf8' });
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /no larger than 128 MiB/);
  assert.equal(statSync(oversized).size, oversizedBytes);
});
