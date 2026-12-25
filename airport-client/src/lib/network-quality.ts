import type { ServiceResult } from "./quality-services.ts";

export type QualityResult = {
  nodeId: string;
  name: string;
  checkedAt: string;
  samples: (number | null)[];
  services: ServiceResult[];
  download: number | null;
  upload: number | null;
  error?: string;
};

// The latency is the HTTP time for the isolated core to reach the test endpoint, and the failure
// rate is not an ICMP packet-loss rate.
export function latencyStats(samples: readonly (number | null)[]) {
  const valid = samples.filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0);
  const changes: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1],
      b = samples[i];
    if (a !== null && b !== null && Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b >= 0)
      changes.push(Math.abs(b - a));
  }
  return {
    latency: valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null,
    jitter: changes.length ? changes.reduce((a, b) => a + b, 0) / changes.length : null,
    failure: samples.length ? ((samples.length - valid.length) / samples.length) * 100 : null,
    count: samples.length,
  };
}

export function qualityScores(result: QualityResult | undefined) {
  if (!result) return { connection: null, availability: null, overall: null, observed: 0 };
  const stats = latencyStats(result.samples);
  const items = new Map(result.services.map(item => [item.serviceId, item]));
  const observed = [...items.values()].filter(item => item.status !== "unknown");
  const available = observed.reduce(
    (sum, item) => sum + (item.status === "available" ? 1 : item.status === "partial" ? 0.5 : 0),
    0
  );
  const availability = observed.length ? Math.round((100 * available) / observed.length) : null;
  // Three samples, fixed. A round that did not finish publishes no connection score, and an
  // unknown jitter is not rounded up to full marks.
  const connection =
    stats.count < 3
      ? null
      : stats.latency === null
        ? 0
        : Math.round(
            ((100 - (stats.failure ?? 100)) / 100) *
              (0.5 * Math.max(0, 100 - stats.latency / 10) +
                30 +
                0.2 * (stats.jitter === null ? 0 : Math.max(0, 100 - stats.jitter / 2)))
          );
  // The network quality uses this round's connection observations and nothing else: an unlock
  // check running on its own must not change the score or hold it back.
  // The success rate scales the whole score, so a handful of fast responses cannot mask a great
  // many failures, and missing jitter evidence earns no points.
  const overall = connection;
  return { connection, availability, overall, observed: observed.length };
}

export function maskIp(ip: string) {
  if (!ip) return "—";
  const parts = ip.split(".");
  return parts.length === 4 ? `${parts[0]}.***.***.${parts[3]}` : `${ip.split(":")[0]}:••••:••••`;
}
