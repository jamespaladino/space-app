const DAY = 86_400_000;

// Decimal units, to agree with Finder.
export function formatSize(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (bytes >= 999.5 && i < units.length - 1) {
    bytes /= 1000;
    i++;
  }
  return `${i === 0 || bytes >= 99.95 ? Math.round(bytes) : bytes.toFixed(1)} ${units[i]}`;
}

export const daysSince = (ms, now) => Math.max(0, Math.floor((now - ms) / DAY));

export function formatDuration(days) {
  const n = (v, unit) => `${v} ${unit}${v === 1 ? '' : 's'}`;
  if (days < 1) return 'less than a day';
  if (days < 60) return n(days, 'day');
  if (days < 730) return n(Math.floor(days / 30.44), 'month');
  return n(Math.floor(days / 365.25), 'year');
}
