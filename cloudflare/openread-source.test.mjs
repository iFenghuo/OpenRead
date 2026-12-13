import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openReadSourceUrl, resolveOpenReadSourceUrl } from './openread-source.mjs';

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

function checkout(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'openread-source-'));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  git('init', '--quiet');
  git('-c', 'user.name=Source test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', 'Fixture');
  git('remote', 'add', 'origin', 'https://github.com/fork/openread.git');
  const nested = join(cwd, 'apps', 'readest-app');
  mkdirSync(nested, { recursive: true });
  return { cwd: nested, head: git('rev-parse', 'HEAD') };
}

test('uses the checked out commit even with missing, invalid or stale Workers CI metadata', (t) => {
  const { cwd, head } = checkout(t);
  for (const value of [undefined, 'main', '0'.repeat(40), sha]) {
    assert.equal(openReadSourceUrl(cwd, {
      OPENREAD_SOURCE_REPOSITORY: 'https://github.com/inkzer0/OpenRead',
      WORKERS_CI_COMMIT_SHA: value,
    }), 'https://github.com/inkzer0/OpenRead/tree/' + head);
  }
});

test('falls back to the current GitHub fork if the configured repository is invalid', (t) => {
  const { cwd, head } = checkout(t);
  assert.equal(openReadSourceUrl(cwd, {
    OPENREAD_SOURCE_REPOSITORY: 'https://github.com.example/fork/openread',
  }), 'https://github.com/fork/openread/tree/' + head);
});

test('in an exported tree, accepts a valid CI hash but rejects an unresolved configured source', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'openread-source-export-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const repository = 'https://github.com/inkzer0/OpenRead';
  assert.equal(openReadSourceUrl(cwd, {
    OPENREAD_SOURCE_REPOSITORY: repository,
    WORKERS_CI_COMMIT_SHA: ' ' + sha.toUpperCase() + ' ',
  }), repository + '/tree/' + sha);
  assert.throws(() => openReadSourceUrl(cwd, {
    OPENREAD_SOURCE_REPOSITORY: repository,
    WORKERS_CI_COMMIT_SHA: 'main',
  }), /no source commit/);
});
