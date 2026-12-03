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

// 延迟是隔离内核访问测试端点的 HTTP 时间；失败率不是 ICMP 丢包率。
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

export function qualityScores(result: QualityResult | undefined, serviceCount: number) {
  if (!result) return { connection: null, availability: null, overall: null, observed: 0 };
  const stats = latencyStats(result.samples);
  const items = new Map(result.services.map(item => [item.serviceId, item]));
  const observed = [...items.values()].filter(item => item.status !== "unknown");
  const available = observed.reduce(
    (sum, item) => sum + (item.status === "available" ? 1 : item.status === "partial" ? 0.5 : 0),
    0
  );
  const availability = observed.length ? Math.round((100 * available) / observed.length) : null;
  // 固定三次样本，未完成的轮次不发布连接分；抖动未知时不补满分。
  const connection =
    stats.count < 3
      ? null
      : stats.latency === null
        ? 0
        : Math.round(
            0.5 * Math.max(0, 100 - stats.latency / 10) +
              0.3 * (100 - (stats.failure ?? 100)) +
              0.2 * (stats.jitter === null ? 0 : Math.max(0, 100 - stats.jitter / 2))
          );
  // 综合分必须具有完整服务证据；隐私/信誉不在此分数中，避免未知数据抬高总分。
  const overall =
    connection !== null && availability !== null && observed.length === serviceCount
      ? Math.round(connection * 0.6 + availability * 0.4)
      : null;
  return { connection, availability, overall, observed: observed.length };
}

export function maskIp(ip: string) {
  if (!ip) return "—";
  const parts = ip.split(".");
  return parts.length === 4 ? `${parts[0]}.***.***.${parts[3]}` : `${ip.split(":")[0]}:••••:••••`;
}
