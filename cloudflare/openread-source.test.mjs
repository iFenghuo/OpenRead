import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveOpenReadSourceUrl } from './openread-source.mjs';

const sha = 'aabb'.repeat(10);

test('links to the exact revision even when the installer uses a different fork', () => {
  assert.equal(
    resolveOpenReadSourceUrl('git@github.com:reader-fork/library.git', sha),
    'https://github.com/reader-fork/library/tree/' + sha,
  );
});

test('does not expose credentials, query strings or malformed revisions', () => {
  assert.equal(
    resolveOpenReadSourceUrl('https://user:not-public@github.com/fork/openread.git?token=secret', 'main'),
    'https://github.com/fork/openread',
  );
  assert.equal(
    resolveOpenReadSourceUrl('https://github.com.example/fork/openread', sha),
    'https://github.com/inkzer0/OpenRead',
  );
});
