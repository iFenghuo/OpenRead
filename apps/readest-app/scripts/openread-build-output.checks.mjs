import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildAndPromoteOpenRead } from './openread-build-output.mjs';

function fixture(t) {
  const apps = mkdtempSync(join(tmpdir(), 'openread-promotion-test-'));
  t.after(() => rmSync(apps, { recursive: true, force: true }));
  const root = join(apps, 'readest-app');
  mkdirSync(join(root, 'out'), { recursive: true });
  writeFileSync(join(root, 'out', 'index.html'), 'old');
  return { apps, root };
}
function writeOutput(stage) {
  mkdirSync(join(stage, 'out'));
  writeFileSync(join(stage, 'out', 'index.html'), 'new');
}
function output(root) {
  return readFileSync(join(root, 'out', 'index.html'), 'utf8');
}

test('keeps prior output and cleans the staging folder when compilation fails', async (t) => {
  const { apps, root } = fixture(t);
  await assert.rejects(
    buildAndPromoteOpenRead(root, (stage) => {
      writeOutput(stage);
      throw new Error('compiler failed');
    }),
    /compiler failed/,
  );
  assert.equal(output(root), 'old');
  assert.deepEqual(readdirSync(apps), ['readest-app']);
});

test('restores prior output if promoting new output fails', async (t) => {
  const { apps, root } = fixture(t);
  let calls = 0;
  await assert.rejects(
    buildAndPromoteOpenRead(root, writeOutput, (from, to) => {
      if (++calls === 2) throw new Error('cannot promote');
      renameSync(from, to);
    }),
    /cannot promote/,
  );
  assert.equal(output(root), 'old');
  assert.deepEqual(readdirSync(apps), ['readest-app']);
});

test('preserves and reports the last good output if even restoring it fails', async (t) => {
  const { apps, root } = fixture(t);
  let calls = 0;
  let stagedPath;
  await assert.rejects(
    buildAndPromoteOpenRead(root, (stage) => {
      stagedPath = stage;
      writeOutput(stage);
    }, (from, to) => {
      if (++calls > 1) throw new Error('target is locked');
      renameSync(from, to);
    }),
    (error) => error instanceof AggregateError &&
      error.errors.length === 2 &&
      error.message.endsWith(join(stagedPath, 'previous')),
  );
  assert.equal(readFileSync(join(stagedPath, 'previous', 'index.html'), 'utf8'), 'old');
  assert.deepEqual(readdirSync(apps).sort(), [stagedPath.split(/[\\/]/).at(-1), 'readest-app'].sort());
});

test('rejects reentry before running another compiler and releases lock after success', async (t) => {
  const { apps, root } = fixture(t);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = buildAndPromoteOpenRead(root, async (stage) => {
    await gate;
    writeOutput(stage);
  });
  try {
    await assert.rejects(
      buildAndPromoteOpenRead(root, () => {
        assert.fail('another compiler must not start');
      }),
      /already holds/,
    );
    assert.equal(output(root), 'old');
  } finally {
    release();
    await first;
  }
  assert.equal(output(root), 'new');
  assert.deepEqual(readdirSync(apps), ['readest-app']);
});
