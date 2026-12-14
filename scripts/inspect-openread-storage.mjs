import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { summarizeOpenReadResiduals } from '../cloudflare/r2-cleanup-plan.mjs';

const maximumInputBytes = 128 * 1024 * 1024;
const metadataReferenceBytes = 64 * 1024 * 1024;
const hashPattern = /^[0-9a-f]{32}$/;
const fields = new Set(['--index', '--inventory', '--pending', '--older-than']);
const usage =
  'Usage: node scripts/inspect-openread-storage.mjs --index <library.json>\n' +
  '       [--inventory <inventory.json> --older-than <YYYY-MM-DD> [--pending <pending.json>]]';

function argumentsFrom(tokens) {
  const options = new Map();
  for (let i = 0; i < tokens.length; i += 2) {
    const name = tokens[i];
    const value = tokens[i + 1];
    if (!fields.has(name) || options.has(name) || !value || value.startsWith('--')) {
      throw new Error('Invalid argument');
    }
    options.set(name, value);
  }
  if (!options.has('--index')) throw new Error('A local library index is required');
  if (
    options.has('--inventory') !== options.has('--older-than') ||
    (options.has('--pending') && !options.has('--inventory'))
  ) {
    throw new Error('An inventory needs a UTC cutoff; a pending snapshot needs an inventory');
  }
  return options;
}

function readJson(path, label) {
  let fd;
  try {
    // No credentials, HTTP, R2 binding, mutations, or auxiliary files.
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maximumInputBytes) throw new Error('Not a bounded local file');
    // Read at most the observed size plus one byte. A file growing after the
    // stat never makes us allocate or read an unbounded tail.
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const length = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!length) break;
      offset += length;
    }
    const finalStat = fstatSync(fd);
    if (
      offset !== stat.size ||
      finalStat.size !== stat.size ||
      finalStat.mtimeMs !== stat.mtimeMs ||
      finalStat.ctimeMs !== stat.ctimeMs
    ) throw new Error('Input changed while reading');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset));
    return { value: JSON.parse(text), inputBytes: offset };
  } catch {
    throw new Error(`Could not read ${label}: expected a local JSON file no larger than 128 MiB`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function utcStartOfDay(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error('Invalid UTC cutoff date');
  const stamp = Date.parse(text + 'T00:00:00.000Z');
  if (
    !Number.isSafeInteger(stamp) ||
    stamp < 0 ||
    new Date(stamp).toISOString().slice(0, 10) !== text
  ) {
    throw new Error('Invalid UTC cutoff date');
  }
  return stamp;
}

function describeIndex(value, inputBytes) {
  if (value?.schemaVersion !== 1 || !Array.isArray(value.books)) throw new Error('Invalid library index');
  const seen = new Set();
  let deletedRows = 0;
  for (const row of value.books) {
    if (
      typeof row?.hash !== 'string' ||
      !hashPattern.test(row.hash) ||
      (row.deletedAt != null && (!Number.isSafeInteger(row.deletedAt) || row.deletedAt < 0))
    ) {
      throw new Error('Invalid book row in library index');
    }
    seen.add(row.hash);
    if (row.deletedAt) deletedRows++;
  }
  for (const field of ['uploadedHashes', 'emptyDirs']) {
    if (
      value[field] !== undefined &&
      (!Array.isArray(value[field]) ||
        value[field].some((hash) => typeof hash !== 'string' || !hashPattern.test(hash)))
    ) {
      throw new Error('Invalid hash list in library index');
    }
  }
  const compactBytes = Buffer.byteLength(JSON.stringify(value));
  return {
    inputBytes,
    compactBytes,
    metadataReferenceBytes,
    exceedsCurrentReference: compactBytes > metadataReferenceBytes,
    rows: value.books.length,
    distinctHashes: seen.size,
    duplicateRows: value.books.length - seen.size,
    deletedRows,
  };
}

function inspect(options) {
  const { value: index, inputBytes } = readJson(options.get('--index'), 'the library index');
  const report = { readOnly: true, index: describeIndex(index, inputBytes) };
  if (!options.has('--inventory')) return report;

  const { value: inventory } = readJson(options.get('--inventory'), 'the object inventory');
  if (typeof inventory?.complete !== 'boolean' || !Array.isArray(inventory.objects)) {
    throw new Error('Invalid object inventory');
  }
  const pending = new Set();
  let pendingSnapshotComplete = false;
  if (options.has('--pending')) {
    const { value } = readJson(options.get('--pending'), 'the pending upload snapshot');
    if (
      typeof value?.complete !== 'boolean' ||
      !Array.isArray(value.hashes) ||
      value.hashes.some((hash) => typeof hash !== 'string' || !hashPattern.test(hash))
    ) {
      throw new Error('Invalid pending upload snapshot');
    }
    pendingSnapshotComplete = value.complete;
    for (const hash of value.hashes) pending.add(hash);
  }
  const cutoff = options.get('--older-than');
  const allowReview = inventory.complete && pendingSnapshotComplete;
  report.residuals = {
    inventoryComplete: inventory.complete,
    pendingSnapshotComplete,
    reviewSuppressed: !allowReview,
    cutoffUtc: cutoff,
    ...summarizeOpenReadResiduals(inventory.objects, index.books, pending, utcStartOfDay(cutoff), {
      allowReview,
    }),
  };
  return report;
}

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') console.log(usage);
  else console.log(JSON.stringify(inspect(argumentsFrom(args)), null, 2));
} catch (error) {
  console.error(error.message);
  console.error(usage);
  process.exitCode = 1;
}
