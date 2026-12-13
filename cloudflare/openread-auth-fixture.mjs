import assert from 'node:assert/strict';
import worker from '../cf-worker.js';
import { unlockPath } from './openread-site-key.js';

export const origin = 'https://openread.example';
export const secret = 'synthetic-key-not-a-live-secret';
export const fixture = {
  OPENREAD_SITE_KEY: secret,
  OPENREAD_UNLOCK_LIMIT: { limit: async () => ({ success: true }) },
};
export function call(path, init = {}, env = fixture) {
  return worker.fetch(new Request(new URL(path, origin), init), env);
}
export function tryKey(key, env = fixture, extra = {}) {
  return call(unlockPath, {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/octet-stream',
      ...extra,
    },
    body: key,
  }, env);
}
export async function login(env = fixture) {
  const response = await tryKey(env.OPENREAD_SITE_KEY, env);
  assert.equal(response.status, 204);
  return response.headers.get('Set-Cookie').split(';')[0];
}
