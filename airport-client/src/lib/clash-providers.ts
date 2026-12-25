import { parseSubscriptionYaml, rejectSubscriptionPage } from "./subscription-yaml.ts";
import { normalizeClientRule, parseClientSubscription } from "./subscription-formats.ts";
import { unsupportedClash as unsupported } from "./clash-rules.ts";

type Config = Record<string, any>;
export type ProviderRequest = {
  url: string;
  headers: Record<string, string>;
  interval: number;
  format?: string;
  behavior?: string;
  sizeLimit?: number;
};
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
  // ACL4SSR's full ruleset declares 33 rule providers; a cap of 32 rejected the whole subscription.
  if (result.length > 128) throw unsupported("too many providers");
  if (result.some(([, p]) => !p || typeof p !== "object" || Array.isArray(p)))
    throw unsupported("invalid providers");
  return result;
}

export async function expandClashProviders(
  source: Config,
  load?: ProviderLoader,
  convertNodes?: (raw: string) => Promise<string>
): Promise<{ source: Config; members: Map<string, string[]>; localNames: string[]; outbounds: Config[] }> {
  const result = structuredClone(source);
  const declared = result.proxies ?? [];
  if (!Array.isArray(declared)) throw unsupported("proxies must be an array");
  const proxies = declared.filter(p => typeof p?.name === "string" && p.name.trim());
  const localNames = proxies.map((p: Config) => p.name);
  const occupied = new Set([...localNames, ...(result["proxy-groups"] ?? []).map((g: Config) => g.name)]);
  const members = new Map<string, string[]>();
  const outbounds: Config[] = [];
  const convertedNodes = new WeakMap<Config, Config>();
  let downloadedBytes = 0;
  async function payload(name: string, provider: Config, proxy: boolean): Promise<any[]> {
    if (provider["age-secret-key"] || provider["path-in-bundle"] || (provider.proxy && provider.proxy !== "DIRECT"))
      throw unsupported(`${name}: provider transport`);
    const interval = provider.interval ?? 3600;
    if (!Number.isSafeInteger(interval) || interval < 0 || interval > 604800) throw unsupported(`${name}: interval`);
    if (provider.format && !["yaml", "text", ...(!proxy ? ["mrs", "quantumult"] : [])].includes(provider.format))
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
    if (provider["size-limit"] != null && (!Number.isSafeInteger(provider["size-limit"]) || provider["size-limit"] < 0))
      throw unsupported(`${name}: size-limit`);
    const raw = await load({
      url: url.href,
      headers,
      interval,
      ...(provider["size-limit"] > 0 ? { sizeLimit: provider["size-limit"] } : {}),
      ...(provider.format === "mrs" ? { format: "mrs", behavior: provider.behavior } : {}),
    });
    rejectSubscriptionPage(raw);
    const bytes = new TextEncoder().encode(raw).byteLength;
    downloadedBytes += bytes;
    if (
      bytes > (provider.format === "mrs" ? 16 : 2) * 1024 * 1024 ||
      downloadedBytes > 32 * 1024 * 1024 ||
      (provider.format !== "mrs" && provider["size-limit"] > 0 && bytes > provider["size-limit"])
    )
      throw unsupported(`${name}: provider too large`);
    if (!proxy && ["text", "quantumult"].includes(provider.format))
      return raw
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !/^(#|;|\/\/)/.test(line));
    let parsed: any;
    try {
      // An INI node list goes to the shared conversion callback: reading it as YAML first would
      // turn it into the wrong mapping.
      parsed = proxy && parseClientSubscription(raw) ? raw : parseSubscriptionYaml(raw);
    } catch {
      throw unsupported(`${name}: invalid provider YAML`);
    }
    // A URI or base64 set becomes an outbound directly, instead of posing as a Clash node and
    // being converted a second time.
    if (proxy && typeof parsed === "string" && convertNodes) {
      const converted = JSON.parse(await convertNodes(raw));
      if (!Array.isArray(converted.outbounds) || !converted.outbounds.length)
        throw unsupported(`${name}: empty provider`);
      return converted.outbounds.map((outbound: Config) => {
        const aliases: Record<string, string> = { shadowsocks: "ss", socks: "socks5", hysteria2: "hysteria2" };
        const node = { name: outbound.tag, type: aliases[outbound.type] ?? outbound.type };
        convertedNodes.set(node, outbound);
        return node;
      });
    }
    const list = parsed?.[proxy ? "proxies" : "payload"];
    if (!Array.isArray(list)) throw unsupported(`${name}: missing ${proxy ? "proxies" : "payload"}`);
    return list;
  }
  // The caller only persists it once the download and the parse have both succeeded, and the
  // expanded result is never written back into the source file.
  for (const [name, provider] of entries(result["proxy-providers"])) {
    let nodes = (await payload(name, provider, true)).filter(
      node => typeof node?.name === "string" && node.name.trim()
    );
    if (provider.filter) nodes = nodes.filter(node => nameFilter(provider.filter)(node.name));
    if (provider["exclude-filter"]) nodes = nodes.filter(node => !nameFilter(provider["exclude-filter"])(node.name));
    if (provider["exclude-type"])
      nodes = nodes.filter(node => !String(provider["exclude-type"]).split("|").includes(node.type));
    const override = provider.override ?? {};
    if (override["override-expr"] || override["proxy-name"]) throw unsupported(`${name}: name expression`);
    const { "additional-prefix": prefix = "", "additional-suffix": suffix = "", ...fields } = override;
    const tags: string[] = [];
    const renamed = new Map<string, string>();
    const native: Config[] = [];
    for (const node of nodes) {
      let tag = `${prefix}${node.name}${suffix}`;
      if (occupied.has(tag)) tag = `${name}:${tag}`;
      if (occupied.has(tag)) throw unsupported(`${name}: duplicate proxy ${node.name}`);
      occupied.add(tag);
      tags.push(tag);
      renamed.set(node.name, tag);
      const converted = convertedNodes.get(node);
      if (converted) {
        native.push(applyNativeOverride({ ...converted, tag }, fields));
      } else proxies.push({ ...node, ...fields, name: tag });
    }
    // A detour inside a provider has to be updated along with the prefixes, suffixes and the
    // de-duplicated names.
    for (const outbound of native) {
      if (outbound.detour) {
        const target = renamed.get(outbound.detour);
        if (target) outbound.detour = target;
        else if (outbound.detour !== "direct" && !occupied.has(outbound.detour))
          throw unsupported(`${name}: missing detour ${outbound.detour}`);
      }
      outbounds.push(outbound);
    }
    members.set(name, tags);
  }
  result.proxies = proxies;
  const providers = new Map(entries(result["rule-providers"]));
  const cache = new Map<string, string[]>();
  let expandedCount = 0;
  async function expandRules(rules: unknown): Promise<string[]> {
    if (!Array.isArray(rules)) throw unsupported("rules must be an array");
    const expanded: string[] = [];
    for (const rule of rules) {
      if (typeof rule !== "string") throw unsupported("invalid rule");
      const parts = rule.split(",").map(p => p.trim());
      if (parts[0] !== "RULE-SET") {
        expanded.push(rule);
        continue;
      }
      const [, name, policy, ...referenceFlags] = parts;
      if (
        !policy ||
        referenceFlags.some(flag => !["no-resolve", "src"].includes(flag)) ||
        new Set(referenceFlags).size !== referenceFlags.length
      )
        throw unsupported(rule);
      const provider = providers.get(name);
      if (!provider) throw unsupported(`rule provider: ${name}`);
      if (!["domain", "ipcidr", "classical"].includes(provider.behavior)) throw unsupported(`${name}: behavior`);
      let lines = cache.get(name);
      if (!lines) {
        const values = await payload(name, provider, false);
        lines = values.map(value => {
          if (typeof value !== "string" || !value.trim()) throw unsupported(`${name}: invalid rule`);
          value = value.trim();
          if (provider.format === "quantumult") return normalizeClientRule(value);
          if (provider.behavior === "classical") {
            // A set's entries carry match conditions only; the policy comes from whatever
            // RULE-SET refers to it. A nested set and MATCH are both disallowed.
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
        if (provider.format === "quantumult") {
          const pieces = line.split(",");
          let index = pieces.length - 1;
          while (["no-resolve", "src"].includes(pieces[index])) index--;
          if (index < 1 || !pieces[index]) throw unsupported(`${name}: invalid remote policy`);
          if (provider.forcePolicy) pieces[index] = provider.forcePolicy;
          expanded.push(normalizeClientRule(pieces.join(",")));
          continue;
        }
        const pieces = line.split(",");
        const ownFlags: string[] = [];
        while (["no-resolve", "src"].includes(pieces.at(-1)!)) ownFlags.unshift(pieces.pop()!);
        if (new Set(ownFlags).size !== ownFlags.length) throw unsupported(`${name}: duplicate rule flags`);
        const ipRule = ["IP-CIDR", "IP-CIDR6", "GEOIP"].includes(pieces[0]);
        const logicalRule = ["AND", "OR", "NOT"].includes(pieces[0]);
        // The match condition, the policy and the parameters are assembled apart; src and
        // no-resolve are not match values.
        const inherited = referenceFlags.filter(flag => ipRule || (logicalRule && flag === "no-resolve"));
        if (logicalRule && referenceFlags.includes("src")) throw unsupported(`${name}: logical RULE-SET src`);
        const flags = [...new Set([...ownFlags, ...inherited])];
        expanded.push(`${pieces.join(",")},${policy}${flags.length ? `,${flags.join(",")}` : ""}`);
      }
      if (expanded.length > 100000) throw unsupported("too many provider rules");
    }
    expandedCount += expanded.length;
    if (expandedCount > 100000) throw unsupported("too many provider rules");
    return expanded;
  }
  result.rules = await expandRules(result.rules ?? []);
  // Sub-rules share the download cache with the main rules: the sets are expanded first, then
  // the sub-rule's entry condition is appended.
  if (result["sub-rules"] != null) {
    const subRules = result["sub-rules"];
    if (typeof subRules !== "object" || Array.isArray(subRules)) throw unsupported("sub-rules must be a mapping");
    for (const [name, rules] of Object.entries(subRules)) subRules[name] = await expandRules(rules);
  }
  return { source: result, members, localNames, outbounds };
}

/** 0 means no remote set needs refreshing on its own. A file subscription can still update its
 * provider by itself. */
export function providerRefreshInterval(raw: string): number {
  try {
    const source = parseClientSubscription(raw)?.source ?? parseSubscriptionYaml(raw);
    const intervals = [...entries(source?.["proxy-providers"]), ...entries(source?.["rule-providers"])]
      .map(([, p]) => (p.type === "http" ? (p.interval ?? 3600) : 0))
      .filter(value => Number.isSafeInteger(value) && value > 0 && value <= 604800);
    return intervals.length ? Math.min(...intervals) * 1000 : 0;
  } catch {
    return 0;
  }
}

function applyNativeOverride(node: Config, fields: Config): Config {
  node = structuredClone(node);
  for (const [key, value] of Object.entries(fields)) {
    if (["udp", "tfo", "skip-cert-verify"].includes(key) && typeof value !== "boolean")
      throw unsupported(`override: ${key}`);
    if (key === "tfo") node.tcp_fast_open = value;
    else if (key === "udp") {
      if (value === false) node.network = "tcp";
      else delete node.network;
    } else if (key === "skip-cert-verify" || key === "sni") {
      if (!node.tls?.enabled || (key === "sni" && typeof value !== "string"))
        throw unsupported(`override: ${key} requires TLS`);
      node.tls[key === "sni" ? "server_name" : "insecure"] = value;
    } else if (key === "dialer-proxy" && typeof value === "string" && value)
      node.detour = value === "DIRECT" ? "direct" : value;
    else throw unsupported(`URI provider override: ${key}`);
  }
  return node;
}
