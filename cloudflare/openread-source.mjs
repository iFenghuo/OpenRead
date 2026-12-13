import { execFileSync } from 'node:child_process';

const defaultRepository = 'https://github.com/inkzer0/OpenRead';

function githubRepository(value = '') {
  const repo = value.trim().replace(/^git@github\.com:/i, 'https://github.com/');
  try {
    const url = new URL(repo);
    if (!['https:', 'ssh:'].includes(url.protocol) || url.host !== 'github.com') return null;
    const path = url.pathname.replace(/\/$/, '').replace(/\.git$/i, '');
    return /^\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(path)
      ? 'https://github.com' + path
      : null;
  } catch {
    return null;
  }
}

export function resolveOpenReadSourceUrl(repo, revision) {
  const repository = githubRepository(repo);
  if (!repository) return defaultRepository;
  return /^[0-9a-f]{40}$/i.test(revision ?? '')
    ? repository + '/tree/' + revision.toLowerCase()
    : repository;
}

export function openReadSourceUrl(cwd, env = process.env) {
  const git = (...args) => {
    try {
      return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return '';
    }
  };
  return resolveOpenReadSourceUrl(
    env['OPENREAD_SOURCE_REPOSITORY'] || git('config', '--get', 'remote.origin.url'),
    env['WORKERS_CI_COMMIT_SHA'] || git('rev-parse', 'HEAD'),
  );
}
