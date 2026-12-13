import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// Cloudflare's Deploy Button can copy the repo without its gitlinks. Keep these
// fallback pins in sync with the gitlinks whenever the Web build's submodules change.
const sources = [
  ['packages/foliate-js', 'readest/foliate-js', 'c568574301191955df96c2e32ed5b9b5a50ff25e'],
  ['packages/simplecc-wasm', 'readest/simplecc-wasm', '5e5b56f5b82394e7df07f9171ac70f4578b24a32'],
  ['packages/js-mdict', 'readest/js-mdict', 'd01bf62af872b1fbeacb2f18446460960e7400de'],
  ['packages/qcms', 'mozilla/pdf.js.qcms', 'fc23a407f1ed9ccfea15875d27e0936dcc798a1f'],
  [
    'apps/readest-app/src-tauri/plugins/tauri-plugin-turso',
    'readest/tauri-plugin-turso',
    '1b974a3afaae0a0726e17593d5e37f47b850dacb',
  ],
];

function git(cwd, args, capture = false) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  });
}

function prepareSnapshotSource(relativePath, repository, commit) {
  const path = join(root, relativePath);
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing && (!existing.isDirectory() || readdirSync(path).length)) {
    // A build retry can reuse the exact checkout, but never replace local files.
    if (
      existing.isDirectory() &&
      lstatSync(join(path, '.git'), { throwIfNoEntry: false })?.isDirectory() &&
      git(path, ['rev-parse', 'HEAD'], true).trim() === commit
    ) {
      return;
    }
    throw new Error(`Cannot prepare ${relativePath}: target is not an empty directory`);
  }

  mkdirSync(dirname(path), { recursive: true });
  const temp = mkdtempSync(`${path}.openread-`);
  try {
    git(temp, ['init', '--quiet']);
    git(temp, ['fetch', '--depth=1', '--no-tags', `https://github.com/${repository}.git`, commit]);
    git(temp, ['checkout', '--quiet', '--detach', commit]);
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
}

const paths = sources.map(([path]) => path);
const gitlinks = new Set(
  git(root, ['ls-files', '--stage', '--', ...paths], true)
    .split('\n')
    .filter((line) => line.startsWith('160000 '))
    .map((line) => line.split('\t')[1]),
);
const submodules = paths.filter((path) => gitlinks.has(path));
if (submodules.length) {
  git(root, ['submodule', 'update', '--init', '--', ...submodules]);
}
for (const [path, repository, commit] of sources) {
  if (!gitlinks.has(path)) {
    prepareSnapshotSource(path, repository, commit);
  }
}
