import { clashRules, unsupportedClash as unsupported } from "./clash-rules.ts";
import { expandClashProviders, nameFilter, type ProviderLoader } from "./clash-providers.ts";
import { parse } from "yaml";
import { parseSingBoxProfile } from "./profiles.ts";

type Config = Record<string, any>;

function validateGroups(groups: Config[]): void {
  const edges = new Map(groups.map(group => [group.tag, group.outbounds as string[]]));
  const visited = new Set<string>(),
    visiting = new Set<string>();
  function visit(tag: string) {
    if (visiting.has(tag) || visiting.size >= 64) throw unsupported(`cyclic or too deeply nested group: ${tag}`);
    if (visited.has(tag) || !edges.has(tag)) return;
    visiting.add(tag);
    for (const member of edges.get(tag)!) visit(member);
    visiting.delete(tag);
    visited.add(tag);
  }
  for (const tag of edges.keys()) visit(tag);
}

// 转换器只负责节点协议；Clash 的策略组和规则由这里转换，禁止悄悄退化成仅节点订阅。
function preserveClashRouting(
  source: Config,
  converted: Config,
  skippedNodes: string[],
  providers = new Map<string, string[]>(),
  localNames?: string[]
): Config {
  if (!Array.isArray(source.proxies ?? []) || !Array.isArray(source["proxy-groups"] ?? []))
    throw unsupported("proxies / proxy-groups must be arrays");
  const outbounds: Config[] = converted.outbounds;
  const targets = new Set(outbounds.map(item => item.tag));
  // sing-box 已移除 SSR，节点转换器会排除它。仅移除已知不支持的候选项，
  // 名称拼错、规则直接引用不可用节点及空策略组仍报错，不能偷偷改走直连。
  const excluded = new Set<string>(
    (source.proxies ?? [])
      .filter((node: Config) => node.type === "ssr" && typeof node.name === "string" && !targets.has(node.name))
      .map((node: Config) => node.name)
  );
  const groups: Config[] = source["proxy-groups"] ?? [];
  const names = new Map<string, string>();
  const occupied = new Set([...targets, ...groups.map(group => group?.name)]);
  for (const group of groups) {
    if (!group || typeof group.name !== "string" || !group.name || targets.has(group.name))
      throw unsupported(`group: ${group?.name}`);
    targets.add(group.name);
    // 客户端保留 direct/select；只重命名冲突的订阅策略，所有引用统一映射。
    let tag = group.name;
    if (["direct", "select"].includes(tag)) {
      tag = `clashnova-group-${group.name}`;
      while (occupied.has(tag)) tag += "-import";
    }
    occupied.add(tag);
    names.set(group.name, tag);
  }
  // Clash 内建策略 REJECT 常被官方订阅放进策略组（广告拦截组等）。规则位置的 REJECT 走
  // sing-box 的 reject 动作（见 clash-rules.ts），而组成员必须是出站标签，因此按需补一个
  // block 出站给它引用，不能整单拒绝导入（issue #5）。
  let rejectTag: string | undefined;
  const rejectDestination = (): string => {
    if (!rejectTag) {
      rejectTag = "clashnova-reject";
      while (occupied.has(rejectTag)) rejectTag += "-import";
      occupied.add(rejectTag);
      outbounds.push({ type: "block", tag: rejectTag });
    }
    return rejectTag;
  };
  const destination = (name: string): string => {
    if (name === "DIRECT") return "direct";
    if (name === "REJECT" || name === "REJECT-DROP") return rejectDestination();
    if (!targets.has(name)) throw unsupported(`target: ${name}`);
    return names.get(name) ?? name;
  };
  const generated: Config[] = [];
  for (const group of groups) {
    if (
      !["select", "url-test", "fallback", "load-balance"].includes(group.type) ||
      !Array.isArray(group.proxies ?? []) ||
      !Array.isArray(group.use ?? [])
    )
      throw unsupported(`${group.name} (${group.type})`);
    for (const option of [
      "interface-name",
      "routing-mark",
      "exclude-type",
      ...(["fallback", "load-balance"].includes(group.type) ? [] : ["disable-udp", "expected-status"]),
    ])
      if (group[option]) throw unsupported(`${group.name}: ${option}`);
    let collected: string[] = [];
    if (group["include-all"] || group["include-all-proxies"]) {
      collected = [...(localNames ?? (source.proxies ?? []).map((node: Config) => node.name))].sort();
      if (group.filter) collected = collected.filter(nameFilter(group.filter));
    }
    const used = group["include-all"] || group["include-all-providers"] ? [...providers.keys()] : (group.use ?? []);
    for (const name of used) {
      const provider = providers.get(name);
      if (!provider) throw unsupported(`provider: ${name}`);
      collected.push(...provider.filter(group.filter ? nameFilter(group.filter) : () => true));
    }
    let candidates = [...new Set<string>([...(group.proxies ?? []), ...collected])];
    if (group["exclude-filter"]) {
      const exclude = nameFilter(group["exclude-filter"]);
      candidates = candidates.filter(name => !exclude(name));
    }
    const members = candidates.filter(name => !excluded.has(name)).map(destination);
    if (!members.length) throw unsupported(`empty group: ${group.name}`);
    const options: Config = {};
    if (["url-test", "fallback", "load-balance"].includes(group.type)) {
      if (group.url) options.url = group.url;
      if (group.interval != null) {
        if (!Number.isSafeInteger(group.interval) || group.interval <= 0 || group.interval > 604800)
          throw unsupported(`${group.name}: interval`);
        options.interval = `${group.interval}s`;
        // sing-box 要求 idle_timeout 不短于探测周期；长周期订阅也必须能启动。
        if (group.type === "url-test" && group.interval > 1800) options.idle_timeout = `${group.interval}s`;
      }
      if (group.type === "url-test" && group.tolerance != null) {
        // sing-box 将 0 解释为默认 50ms，不能把 Clash 的零容差悄悄改成 50ms。
        if (!Number.isInteger(group.tolerance) || group.tolerance <= 0 || group.tolerance > 65535)
          throw unsupported(`${group.name}: tolerance`);
        options.tolerance = group.tolerance;
      }
    } else if (candidates.includes(group["default-selected"]) && !excluded.has(group["default-selected"])) {
      options.default = destination(group["default-selected"]);
    }
    if (["fallback", "load-balance"].includes(group.type)) {
      if (group.url != null) {
        try {
          const url = new URL(group.url);
          if (!["http:", "https:"].includes(url.protocol)) throw Error();
        } catch {
          throw unsupported(`${group.name}: health URL`);
        }
      }
      for (const key of ["lazy", "disable-udp"])
        if (group[key] != null && typeof group[key] !== "boolean") throw unsupported(`${group.name}: ${key}`);
      if (group["expected-status"] != null) {
        const value = String(group["expected-status"]);
        if (
          value !== "*" &&
          (!value ||
            value.split("/").some(part => {
              if (!/^\d{3}(-\d{3})?$/.test(part)) return true;
              const [start, end = start] = part.split("-").map(Number);
              return start < 100 || end > 599 || start > end;
            }))
        )
          throw unsupported(`${group.name}: expected-status`);
      }
      if (group.timeout != null) {
        if (!Number.isInteger(group.timeout) || group.timeout < 1 || group.timeout > 60000)
          throw unsupported(`${group.name}: timeout`);
        options.timeout = `${group.timeout}ms`;
      }
      options.lazy = group.lazy ?? true;
      if (group["disable-udp"]) options.disable_udp = true;
      if (group["expected-status"] != null) options.expected_status = String(group["expected-status"]);
      if (group.type === "load-balance") {
        const strategy = group.strategy ?? "consistent-hashing";
        if (!["round-robin", "consistent-hashing", "sticky-sessions"].includes(strategy))
          throw unsupported(`${group.name}: strategy`);
        if (group["hash-key"] && (group["hash-key"] !== "in-user" || strategy === "round-robin"))
          throw unsupported(`${group.name}: hash-key`);
        options.strategy = strategy;
        if (group["hash-key"]) options.hash_key = group["hash-key"];
      }
    }
    generated.push({
      type: group.type === "select" ? "selector" : group.type === "url-test" ? "urltest" : `clash-${group.type}`,
      tag: names.get(group.name),
      outbounds: members,
      ...options,
    });
  }
  validateGroups(generated);
  outbounds.push(...generated);
  const rules = clashRules(source.rules ?? [], destination);
  // Clash provider 格式不能作为 sing-box 规则集直接传给内核；遇到无法转换的引用应报错而非删除。
  if (rules.length) converted.route = { rules };
  skippedNodes.push(...excluded);
  return converted;
}

export async function normalizeSubscription(
  raw: string,
  convertNodes: (raw: string) => Promise<string>,
  onSkippedNodes?: (names: string[]) => void,
  loadProvider?: ProviderLoader
): Promise<string> {
  if (new TextEncoder().encode(raw).byteLength > 2 * 1024 * 1024) throw new Error("error.subscriptionTooLarge");
  let source: unknown;
  try {
    source = parse(raw, { maxAliasCount: 50, logLevel: "silent" });
  } catch {
    throw new Error("error.subscriptionNotSingBox");
  }
  if (source && typeof source === "object" && "outbounds" in source) {
    // 已识别为完整配置时直接校验，不能因某个字段非法而回退成只包含节点的配置。
    return JSON.stringify(parseSingBoxProfile(JSON.stringify(source)).config);
  }
  const isClash =
    source &&
    typeof source === "object" &&
    ["proxies", "proxy-groups", "proxy-providers", "rules", "rule-providers"].some(key => key in source);
  const expanded = isClash ? await expandClashProviders(source as Config, loadProvider) : null;
  // provider 节点必须在节点协议转换之前展开，且原始 sourceRaw 由调用方单独保留。
  const converted = JSON.parse(
    await convertNodes(expanded ? JSON.stringify({ proxies: expanded.source.proxies }) : raw)
  );
  const skippedNodes: string[] = [];
  const config = expanded
    ? preserveClashRouting(expanded.source, converted, skippedNodes, expanded.members, expanded.localNames)
    : converted;
  const normalized = JSON.stringify(parseSingBoxProfile(JSON.stringify(config)).config);
  if (skippedNodes.length) onSkippedNodes?.(skippedNodes);
  return normalized;
}
