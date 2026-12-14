// App scripts run in readest-app, but pnpm does not add the intermediate
// apps/node_modules/.bin to their PATH. Resolve the installed native CLI
// directly without changing the app working directory or shell-quoting arguments.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { constants } from 'node:os';
import { fileURLToPath } from 'node:url';

const [tool, ...args] = process.argv.slice(2);
const packageName = new Map([
  ['tauri', '@tauri-apps/cli'],
  ['wdio', '@wdio/cli'],
]).get(tool);
if (!packageName) {
  console.error('Usage: node scripts/run-native-tool.mjs <tauri|wdio> [args]');
  process.exit(1);
}

const packageUrl = new URL('../../node_modules/' + packageName + '/package.json', import.meta.url);
let bin;
try {
  const { bin: commands } = JSON.parse(readFileSync(packageUrl, 'utf8'));
  bin = typeof commands === 'string' ? commands : commands?.[tool];
  if (!bin) throw new Error('missing CLI bin entry');
} catch (error) {
  console.error('Cannot load ' + packageName + '; install the full workspace first: ' + error.message);
  process.exit(1);
}

const child = spawn(process.execPath, [fileURLToPath(new URL(bin, packageUrl)), ...args], {
  stdio: 'inherit',
});
child.once('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
const handlers = new Map();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  const forward = () => child.kill(signal);
  handlers.set(signal, forward);
  process.on(signal, forward);
}
child.once('close', (code, signal) => {
  for (const [name, handler] of handlers) process.off(name, handler);
  process.exitCode = code ?? (signal ? 128 + constants.signals[signal] : 1);
});
