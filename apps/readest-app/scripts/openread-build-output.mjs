import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, rmdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

export async function buildAndPromoteOpenRead(root, build, move = renameSync) {
  const lock = resolve(root, '../.openread-build-lock');
  try {
    mkdirSync(lock);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(
      'An OpenRead build already holds ' + lock +
        '. Remove the lock only after confirming no build is running.',
      { cause: error },
    );
  }

  let stage;
  let keepBackup = false;
  try {
    stage = mkdtempSync(resolve(root, '../.openread-'));
    await build(stage);
    const out = join(root, 'out');
    const previous = join(stage, 'previous');
    if (existsSync(out)) move(out, previous);
    try {
      move(join(stage, 'out'), out);
    } catch (error) {
      if (existsSync(previous)) {
        try {
          move(previous, out);
        } catch (restoreError) {
          keepBackup = true;
          throw new AggregateError(
            [error, restoreError],
            'Could not replace or restore OpenRead output. Last good output is at ' + previous,
          );
        }
      }
      throw error;
    }
  } finally {
    try {
      if (stage && !keepBackup) rmSync(stage, { recursive: true, force: true });
    } finally {
      rmdirSync(lock);
    }
  }
}
