// Stage a web-only app alongside the original so ../../packages and tsconfig
// aliases keep working. Never rename source routes in a developer checkout.
import { cpSync, existsSync, readdirSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { join, relative, resolve, sep } from 'node:path';
import { buildAndPromoteOpenRead } from './openread-build-output.mjs';

const require = createRequire(import.meta.url);
const sharp = createRequire(require.resolve('next/package.json'))('sharp');
const root = process.cwd();
const disabled = new Set([
  'auth',
  'user',
  'link',
  'send',
  'o',
  'opds',
  's',
  'api',
  'updater',
  'gdrive-callback',
  'hardcover',
  'onedrive-callback',
  'neodb-callback',
]);
await buildAndPromoteOpenRead(root, async (stage) => {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && /\.(mjs|json|d\.ts)$/.test(entry.name))
      cpSync(entry.name, join(stage, entry.name));
  }
  for (const dir of ['node_modules', 'src-tauri'])
    symlinkSync(resolve(dir), join(stage, dir), 'junction');
  for (const dir of ['src', 'public', 'data']) {
    cpSync(resolve(dir), join(stage, dir), {
      recursive: true,
      filter(path) {
        const parts = relative(root, path).split(sep);
        if (parts.includes('__tests__') || parts.join('/') === 'public/sw.js') return false;
        if (parts[0] !== 'src') return true;
        if (parts[1] === 'pages' && parts[2] === 'api') return false;
        return !(
          parts[1] === 'app' &&
          disabled.has(parts[2]) &&
          /^(page|route)\.[jt]sx?$/.test(parts.at(-1))
        );
      },
    });
  }
  // The 512px original has the same artwork as the web icon; avoid upscaling.
  const iconSource = existsSync('src-tauri/icons/icon.png')
    ? 'src-tauri/icons/icon.png'
    : 'public/icon.png';
  for (const size of [180, 192, 256, 512]) {
    await sharp(iconSource)
      .resize(size, size)
      .png()
      .toFile(join(stage, 'public', 'openread-' + size + '.png'));
  }
  execFileSync(process.execPath, [require.resolve('next/dist/bin/next'), 'build', '--webpack'], {
    cwd: stage,
    stdio: 'inherit',
    env: {
      ...process.env,
      OPENREAD_WORKERS_BUILD: '1',
      NEXT_PUBLIC_APP_PLATFORM: 'web',
      GOMEMLIMIT: process.env.GOMEMLIMIT ?? '3072MiB',
      GOMAXPROCS: process.env.GOMAXPROCS ?? '2',
      NODE_OPTIONS: process.env.NODE_OPTIONS ?? '--max-old-space-size=3400',
    },
  });
  if (process.env.ANALYZE === 'true') {
    const report = join(stage, '.next', 'analyze');
    if (existsSync(report)) cpSync(report, join(root, '.next', 'analyze'), { recursive: true });
  }
  for (const file of [
    'index.html',
    'library/index.html',
    'reader/index.html',
    'sw.js',
    'offline/index.html',
    'openread.webmanifest',
    'openread-180.png',
    'openread-192.png',
    'openread-256.png',
    'openread-512.png',
    'favicon.ico',
  ]) {
    if (!existsSync(join(stage, 'out', file))) throw new Error('Missing OpenRead output: ' + file);
  }
});
