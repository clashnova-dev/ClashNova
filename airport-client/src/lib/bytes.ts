// The one byte formatter, so the same traffic number never renders as "1.2 MiB" on one page
// and "1.2 MB" on another. Binary divisor (1024) with the KB/MB/GB labels mainstream VPN
// clients use.
export function formatBytes(value: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = Math.max(0, value || 0);
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i ? 1 : 0)} ${units[i]}`;
}
