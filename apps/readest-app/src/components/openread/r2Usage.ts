export interface R2Usage {
  usedBytes: string;
  capacityLimitBytes: null;
  complete: boolean;
}

export function isR2Usage(value: unknown): value is R2Usage {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<R2Usage>;
  return (
    typeof data.usedBytes === 'string' &&
    /^\d{1,24}$/.test(data.usedBytes) &&
    data.capacityLimitBytes === null &&
    typeof data.complete === 'boolean'
  );
}

export function formatBytes(bytes: string, locale: string) {
  let size = Number(bytes);
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
  let unit = 0;
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000;
    unit++;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(size)} ${units[unit]}`;
}
