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

function gitRevision(value = '') {
  const revision = value.trim();
  return /^[0-9a-f]{40}$/i.test(revision) && !/^0{40}$/.test(revision)
    ? revision.toLowerCase()
    : null;
}

export function resolveOpenReadSourceUrl(repo, revision) {
  const repository = githubRepository(repo);
  if (!repository) return defaultRepository;
  const commit = gitRevision(revision);
  return commit ? repository + '/tree/' + commit : repository;
}

export function openReadSourceUrl(cwd, env = process.env) {
  const git = (...args) => {
    try {
      return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return '';
    }
  };
  const configuredRepo = githubRepository(env['OPENREAD_SOURCE_REPOSITORY']);
  const origin = githubRepository(git('config', '--get', 'remote.origin.url'));
  // The checkout is the code being built. Use CI metadata only if Git isn't available.
  const revision = gitRevision(git('rev-parse', '--verify', 'HEAD'))
    ?? gitRevision(env['WORKERS_CI_COMMIT_SHA']);
  if (configuredRepo && !revision) {
    throw new Error('OpenRead: no source commit for the configured repository');
  }
  return resolveOpenReadSourceUrl(configuredRepo ?? origin ?? undefined, revision ?? undefined);
}
