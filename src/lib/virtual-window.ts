/** 固定行高窗口：按真实滚动距离定位，数据缩短后自动收回越界窗口。 */
export function virtualWindow(count: number, scrollTop: number, height: number, rowHeight: number, overscan = 4) {
  const total = Math.max(0, count);
  const size = Math.max(1, rowHeight);
  const top = Math.min(Math.max(0, scrollTop), Math.max(0, total * size - height));
  const start = Math.max(0, Math.floor(top / size) - overscan);
  const end = Math.min(total, Math.ceil((top + height) / size) + overscan);
  return { start, end, before: start * size, after: Math.max(0, (total - end) * size) };
}
