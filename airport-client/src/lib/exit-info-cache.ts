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

// Cached inside this process only and partitioned by network context. The exit IP never reaches
// the disk.
const cache = new Map<string, ExitInfo>();
const pending = new Map<string, Promise<ExitInfo>>();
export function cachedExitInfo(key: string): ExitInfo | null {
  return cache.get(key) ?? null;
}

/** A result still in flight is dropped once the network changes: a later query on the same path
 * has to start a fresh request. */
export function invalidateExitInfoRequest(key: string): void {
  pending.delete(key);
}

/** Repeat queries on one path are coalesced. Only a success replaces the cache; a failure leaves
 * the previous information in place. */
export function refreshExitInfo(key: string, query: () => Promise<ExitInfo>): Promise<ExitInfo> {
  const existing = pending.get(key);
  if (existing) return existing;
  const request = Promise.resolve()
    .then(query)
    .then(value => {
      if (pending.get(key) !== request) throw new Error("native.networkChangedRecheckExit");
      cache.delete(key);
      cache.set(key, value);
      // Caps how many entries a long session of switching nodes can leave behind.
      if (cache.size > 16) cache.delete(cache.keys().next().value!);
      return value;
    })
    .finally(() => {
      if (pending.get(key) === request) pending.delete(key);
    });
  pending.set(key, request);
  return request;
}
