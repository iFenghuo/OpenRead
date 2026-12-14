// Read-only classification for local planning. This module has no R2 binding
// and never returns object keys or a list authorized for deletion.
const ownedBookPath = /^Readest\/books\/([0-9a-f]{32})\/([^/]+)$/;
const possibleBody = /\.(epub|pdf|txt|mobi|azw3?|fb2|fbz|cbz|md|html?|mhtml?|docx|rtf)$/i;
const invalidLeaf = /[\\\x00-\x1f]/;
const counters = (initial) => ({
  protected: initial,
  recent: initial,
  review: initial,
  unknown: initial,
});

export function classifyOpenReadResiduals(objects, books, pendingHashes, olderThan) {
  return summarizeOpenReadResiduals(objects, books, pendingHashes, olderThan).bytes;
}

export function summarizeOpenReadResiduals(
  objects,
  books,
  pendingHashes,
  olderThan,
  { allowReview = true } = {},
) {
  if (!Number.isSafeInteger(olderThan) || olderThan < 0) throw new Error('Invalid retention date');
  const rows = new Map();
  for (const book of books) {
    const prior = rows.get(book.hash);
    if (prior) prior.push(book);
    else rows.set(book.hash, [book]);
  }
  const bytes = counters(0n);
  const counts = counters(0);
  const keys = new Set();
  const review = new Map();
  for (const object of objects) {
    if (typeof object.key !== 'string' || !object.key || keys.has(object.key)) {
      throw new Error('Invalid or repeated inventory object key');
    }
    keys.add(object.key);
    if (!Number.isSafeInteger(object.size) || object.size < 0) throw new Error('Invalid object size');
    const parsed = ownedBookPath.exec(object.key);
    const leaf = parsed?.[2];
    const match = leaf && leaf !== '.' && leaf !== '..' && !invalidLeaf.test(leaf) ? parsed : null;
    const id = match?.[1];
    const name = match?.[2];
    const role =
      name === 'config.json' ? 'readingData' :
      name === 'cover.png' ? 'cover' :
      name && possibleBody.test(name) ? 'bodyCandidates' : undefined;
    const entries = id ? rows.get(id) : undefined;
    const tombstone = entries?.[0]?.deletedAt;
    let status = 'unknown';
    if (id && (pendingHashes.has(id) || entries?.some((book) => !book.deletedAt))) {
      status = 'protected';
    } else if (entries?.length === 1 && Number.isSafeInteger(tombstone) && tombstone > 0) {
      if (tombstone >= olderThan) status = 'recent';
      else if (id && role && allowReview) {
        status = 'review';
        const item = review.get(id) ?? {
          hash: id,
          deletedAt: tombstone,
          bytes: 0n,
          objects: 0,
          bodyCandidates: 0,
          cover: 0,
          readingData: 0,
        };
        item.bytes += BigInt(object.size);
        item.objects++;
        item[role]++;
        review.set(id, item);
      }
    }
    bytes[status] += BigInt(object.size);
    counts[status]++;
  }
  return {
    bytes: Object.fromEntries(Object.entries(bytes).map(([name, size]) => [name, size.toString()])),
    counts,
    review: [...review.values()]
      .sort((a, b) => a.hash.localeCompare(b.hash))
      .map((item) => ({ ...item, bytes: item.bytes.toString() })),
  };
}
