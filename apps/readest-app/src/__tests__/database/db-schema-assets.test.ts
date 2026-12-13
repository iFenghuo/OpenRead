// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const db = resolve(process.cwd(), '../../database');
const migrations = resolve(db, 'migrations');

describe('preserved PostgreSQL schema and migrations', () => {
  const sql = [
    resolve(db, 'init/schema.sql'),
    ...readdirSync(migrations)
      .filter((name) => name.endsWith('.sql'))
      .sort()
      .map((name) => resolve(migrations, name)),
  ]
    .map((path) => readFileSync(path, 'utf-8'))
    .join('\n');

  it.each([
    ['files.replica_id', /ADD COLUMN IF NOT EXISTS replica_id/],
    ['files.replica_kind', /ADD COLUMN IF NOT EXISTS replica_kind/],
    ['the replicas table', /CREATE TABLE IF NOT EXISTS public\.replicas\b/],
    ['the claim_inbox_item RPC', /CREATE OR REPLACE FUNCTION public\.claim_inbox_item/],
    ['the book_shares table', /CREATE TABLE IF NOT EXISTS public\.book_shares\b/],
    ['the reading stats tables', /CREATE TABLE IF NOT EXISTS public\.stat_books\b/],
  ])('creates %s in the SQL assets', (_label, pattern) => {
    expect(sql).toMatch(pattern);
  });
});
