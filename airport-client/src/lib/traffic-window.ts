export type TrafficPoint = { ageMs: number; down: number; up: number };
export type TrafficSnapshot = {
  session: number;
  running: boolean;
  downloadTotal: number;
  uploadTotal: number;
  downloadSpeed: number;
  uploadSpeed: number;
  history: TrafficPoint[];
};

/** Map native monotonic sample ages into a fixed minute, oldest on the left. */
export function trafficWindow(points: TrafficPoint[]): { down: number; up: number }[] {
  const slots = Array.from({ length: 60 }, () => ({ down: 0, up: 0 }));
  const ages = Array<number>(60).fill(Infinity);
  for (const point of points) {
    if (!Number.isFinite(point.ageMs) || point.ageMs < 0 || point.ageMs >= 60_000) continue;
    const index = 59 - Math.floor(point.ageMs / 1000);
    if (point.ageMs >= ages[index]) continue;
    ages[index] = point.ageMs;
    slots[index] = { down: point.down, up: point.up };
  }
  return slots;
}
