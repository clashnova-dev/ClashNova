import { parse } from "yaml";
import { unsupportedClash as unsupported } from "./clash-rules.ts";

type Config = Record<string, any>;
export type ProviderRequest = { url: string; headers: Record<string, string>; interval: number };
export type ProviderLoader = (request: ProviderRequest) => Promise<string>;

export function nameFilter(value: unknown): (name: string) => boolean {
  if (typeof value !== "string") throw unsupported("filter must be a string");
  try {
    const patterns = value.split("`").map(pattern => {
      const insensitive = pattern.startsWith("(?i)");
      return new RegExp(insensitive ? pattern.slice(4) : pattern, insensitive ? "i" : "");
    });
    return name => patterns.some(pattern => pattern.test(name));
  } catch {
    throw unsupported(`filter: ${value}`);
  }
}

function entries(value: unknown): [string, Config][] {
  if (value == null) return [];
  if (typeof value !== "object" || Array.isArray(value)) throw unsupported("providers must be a mapping");
  const result = Object.entries(value);
  if (result.length > 32 || result.some(([, p]) => !p || typeof p !== "object" || Array.isArray(p)))
    throw unsupported("invalid providers");
  return result;
}

export async function expandClashProviders(
  source: Config,
  load?: ProviderLoader
): Promise<{ source: Config; members: Map<string, string[]>; localNames: string[] }> {
  const result = structuredClone(source);
  const proxies = result.proxies ?? [];
  if (!Array.isArray(proxies)) throw unsupported("proxies must be an array");
  const localNames = proxies.map(p => p.name);
  const occupied = new Set([...localNames, ...(result["proxy-groups"] ?? []).map((g: Config) => g.name)]);
  const members = new Map<string, string[]>();
  let downloadedBytes = 0;
  async function payload(name: string, provider: Config, proxy: boolean): Promise<any[]> {
    if (provider["age-secret-key"] || provider["path-in-bundle"] || (provider.proxy && provider.proxy !== "DIRECT"))
      throw unsupported(`${name}: provider transport`);
    const interval = provider.interval ?? 3600;
    if (!Number.isSafeInteger(interval) || interval < 0 || interval > 604800) throw unsupported(`${name}: interval`);
    if (provider.format && !["yaml", "text"].includes(provider.format))
      throw unsupported(`${name}: ${provider.format}`);
    if (provider.type === "inline") {
      if (!Array.isArray(provider.payload)) throw unsupported(`${name}: payload`);
      return provider.payload;
    }
    if (provider.type !== "http" || typeof provider.url !== "string" || !load)
      throw unsupported(`${name}: provider loader required`);
    const url = new URL(provider.url);
    if (!["https:", "http:"].includes(url.protocol)) throw unsupported(`${name}: URL`);
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(provider.header ?? {})) {
      const list = Array.isArray(value) ? value : [value];
      if (list.some(v => typeof v !== "string")) throw unsupported(`${name}: header`);
      headers[key] = list.join(", ");
    }
    const raw = await load({ url: url.href, headers, interval });
    const bytes = new TextEncoder().encode(raw).byteLength;
    downloadedBytes += bytes;
    if (
      bytes > 2 * 1024 * 1024 ||
      downloadedBytes > 8 * 1024 * 1024 ||
      (provider["size-limit"] > 0 && bytes > provider["size-limit"])
    )
      throw unsupported(`${name}: provider too large`);
    if (!proxy && provider.format === "text")
      return raw
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !line.startsWith("#"));
    let parsed: any;
    try {
      parsed = parse(raw, { maxAliasCount: 50, logLevel: "silent" });
    } catch {
      throw unsupported(`${name}: invalid provider YAML`);
    }
    const list = parsed?.[proxy ? "proxies" : "payload"];
    if (!Array.isArray(list)) throw unsupported(`${name}: missing ${proxy ? "proxies" : "payload"}`);
    return list;
  }
  // 下载、解析全部成功后才交给调用方持久化；源文件不写入展开结果。
  for (const [name, provider] of entries(result["proxy-providers"])) {
    let nodes = await payload(name, provider, true);
    if (provider.filter) nodes = nodes.filter(node => nameFilter(provider.filter)(node.name));
    if (provider["exclude-filter"]) nodes = nodes.filter(node => !nameFilter(provider["exclude-filter"])(node.name));
    if (provider["exclude-type"])
      nodes = nodes.filter(node => !String(provider["exclude-type"]).split("|").includes(node.type));
    const override = provider.override ?? {};
    if (override["override-expr"] || override["proxy-name"]) throw unsupported(`${name}: name expression`);
    const { "additional-prefix": prefix = "", "additional-suffix": suffix = "", ...fields } = override;
    const tags: string[] = [];
    for (const node of nodes) {
      if (!node || typeof node.name !== "string" || !node.name || typeof node.type !== "string")
        throw unsupported(`${name}: invalid proxy`);
      let tag = `${prefix}${node.name}${suffix}`;
      if (occupied.has(tag)) tag = `${name}:${tag}`;
      if (occupied.has(tag)) throw unsupported(`${name}: duplicate proxy ${node.name}`);
      occupied.add(tag);
      tags.push(tag);
      proxies.push({ ...node, ...fields, name: tag });
    }
    members.set(name, tags);
  }
  result.proxies = proxies;
  const providers = new Map(entries(result["rule-providers"]));
  const cache = new Map<string, string[]>();
  const expanded: string[] = [];
  for (const rule of result.rules ?? []) {
    if (typeof rule !== "string") throw unsupported("invalid rule");
    const parts = rule.split(",").map(p => p.trim());
    if (parts[0] !== "RULE-SET") {
      expanded.push(rule);
      continue;
    }
    const [, name, policy, flag] = parts;
    if (!policy || parts.length > 4 || (flag && flag !== "no-resolve")) throw unsupported(rule);
    const provider = providers.get(name);
    if (!provider) throw unsupported(`rule provider: ${name}`);
    if (!["domain", "ipcidr", "classical"].includes(provider.behavior)) throw unsupported(`${name}: behavior`);
    let lines = cache.get(name);
    if (!lines) {
      const values = await payload(name, provider, false);
      lines = values.map(value => {
        if (typeof value !== "string" || !value.trim()) throw unsupported(`${name}: invalid rule`);
        value = value.trim();
        if (provider.behavior === "classical") {
          // 集合条目仅有匹配条件，策略由 RULE-SET 的引用决定；禁止嵌套集合及 MATCH。
          if (/^(MATCH|FINAL|RULE-SET),/.test(value)) throw unsupported(`${name}: nested/final rule`);
          return value;
        }
        if (provider.behavior === "ipcidr") return `IP-CIDR,${value}`;
        if (value.includes(",")) throw unsupported(`${name}: domain`);
        if (value.startsWith("+.")) return `DOMAIN-SUFFIX,${value.slice(2)}`;
        if (value.startsWith(".")) return `DOMAIN-SUFFIX,${value}`;
        return `${/[?*]/.test(value) ? "DOMAIN-WILDCARD" : "DOMAIN"},${value}`;
      });
      cache.set(name, lines);
    }
    for (const line of lines) {
      const pieces = line.split(",");
      const ownNoResolve = pieces.at(-1) === "no-resolve";
      if (ownNoResolve) pieces.pop();
      expanded.push(
        `${pieces.join(",")},${policy}${(flag || ownNoResolve) && /^(IP-CIDR6?|GEOIP),/.test(line) ? ",no-resolve" : ""}`
      );
    }
    if (expanded.length > 100000) throw unsupported("too many provider rules");
  }
  result.rules = expanded;
  return { source: result, members, localNames };
}

/** 0 表示没有需要自动刷新的远程集合；文件订阅也可单独更新其 provider。 */
export function providerRefreshInterval(raw: string): number {
  try {
    const source = parse(raw, { maxAliasCount: 50, logLevel: "silent" });
    const intervals = [...entries(source?.["proxy-providers"]), ...entries(source?.["rule-providers"])]
      .map(([, p]) => (p.type === "http" ? (p.interval ?? 3600) : 0))
      .filter(value => Number.isSafeInteger(value) && value > 0 && value <= 604800);
    return intervals.length ? Math.min(...intervals) * 1000 : 0;
  } catch {
    return 0;
  }
}
