// Read-only classification for local planning. This module has no R2 binding
// and never returns a list of objects authorized for deletion.
const ownedBookPath = /^Readest\/books\/([0-9a-f]{32})\/([^/]+)$/;

export function classifyOpenReadResiduals(objects, books, pendingHashes, olderThan) {
  if (!Number.isSafeInteger(olderThan) || olderThan < 0) throw new Error('Invalid retention date');
  const rows = new Map();
  for (const book of books) {
    const prior = rows.get(book.hash);
    rows.set(book.hash, prior === undefined ? [book] : [...prior, book]);
  }
  const totals = { protected: 0n, recent: 0n, review: 0n, unknown: 0n };
  for (const object of objects) {
    if (!Number.isSafeInteger(object.size) || object.size < 0) throw new Error('Invalid object size');
    const match = typeof object.key === 'string' && ownedBookPath.exec(object.key);
    const id = match?.[1];
    const entries = id ? rows.get(id) : undefined;
    const tombstone = entries?.[0]?.deletedAt;
    const status = id && (pendingHashes.has(id) || entries?.some((book) => !book.deletedAt))
      ? 'protected'
      : entries?.length !== 1 || !Number.isSafeInteger(tombstone) || tombstone <= 0
        ? 'unknown'
        : tombstone >= olderThan ? 'recent' : 'review';
    totals[status] += BigInt(object.size);
  }
  return Object.fromEntries(Object.entries(totals).map(([name, bytes]) => [name, bytes.toString()]));
}
