export type ExitInfo = {
  ip: string;
  country: string;
  viaProxy: boolean;
  checkedAt: string;
  source: string;
  geo?: {
    asn?: number;
    isp: string;
    organization: string;
    region: string;
    city: string;
    timezone: string;
    latitude?: number;
    longitude?: number;
  } | null;
};

// 仅在当前进程内缓存，按网络上下文隔离；不把出口 IP 写入磁盘。
const cache = new Map<string, ExitInfo>();
const pending = new Map<string, Promise<ExitInfo>>();
export function cachedExitInfo(key: string): ExitInfo | null {
  return cache.get(key) ?? null;
}

/** 切换网络后放弃在途结果；后续同一路径查询必须开启新请求。 */
export function invalidateExitInfoRequest(key: string): void {
  pending.delete(key);
}

/** 同一路径合并重复查询；只有成功结果能替换缓存，失败保留上次信息。 */
export function refreshExitInfo(key: string, query: () => Promise<ExitInfo>): Promise<ExitInfo> {
  const existing = pending.get(key);
  if (existing) return existing;
  const request = Promise.resolve()
    .then(query)
    .then(value => {
      if (pending.get(key) !== request) throw new Error("native.networkChangedRecheckExit");
      cache.delete(key);
      cache.set(key, value);
      // 限制长时间切换节点产生的缓存数量。
      if (cache.size > 16) cache.delete(cache.keys().next().value!);
      return value;
    })
    .finally(() => {
      if (pending.get(key) === request) pending.delete(key);
    });
  pending.set(key, request);
  return request;
}
