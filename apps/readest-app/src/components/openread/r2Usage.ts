export interface R2Usage {
  usedBytes: string;
  capacityLimitBytes: null;
  complete: boolean;
  bookBytes?: Record<string, string>;
}

export function isR2Usage(value: unknown): value is R2Usage {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<R2Usage>;
  return (
    typeof data.usedBytes === 'string' &&
    /^\d{1,24}$/.test(data.usedBytes) &&
    data.capacityLimitBytes === null &&
    typeof data.complete === 'boolean' &&
    (data.bookBytes === undefined ||
      (data.bookBytes !== null &&
        typeof data.bookBytes === 'object' &&
        !Array.isArray(data.bookBytes) &&
        Object.entries(data.bookBytes).every(
          ([hash, size]) =>
            /^[0-9a-f]{32}$/.test(hash) && typeof size === 'string' && /^\d{1,24}$/.test(size),
        )))
  );
}

export function getBookUsageRows(
  library: ReadonlyArray<{ hash: string; title: string; deletedAt?: number | null }>,
  bookBytes: Record<string, string>,
  locale: string,
) {
  const rows = new Map<string, { hash: string; title: string; size: string; bytes: bigint }>();
  for (const book of library) {
    if (book.deletedAt || !Object.hasOwn(bookBytes, book.hash) || rows.has(book.hash)) continue;
    const size = bookBytes[book.hash]!;
    rows.set(book.hash, { hash: book.hash, title: book.title, size, bytes: BigInt(size) });
  }
  return [...rows.values()].sort((a, b) => {
    if (a.bytes !== b.bytes) return a.bytes > b.bytes ? -1 : 1;
    return a.title.localeCompare(b.title, locale) || a.hash.localeCompare(b.hash);
  });
}

export function createByteFormatter(locale: string) {
  const formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
  return (bytes: string) => {
    let size = Number(bytes);
    let unit = 0;
    while (size >= 1000 && unit < units.length - 1) {
      size /= 1000;
      unit++;
    }
    return `${formatter.format(size)} ${units[unit]}`;
  };
}
