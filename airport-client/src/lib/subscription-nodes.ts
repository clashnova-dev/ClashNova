import { normalizeTls, UnsupportedNodeOption } from "./node-tls.ts";
import { parseSingBoxProfile } from "./profiles.ts";
import type { SubscriptionConfig as Config } from "./subscription-strategies/types.ts";

type Validator = (raw: string) => Promise<void>;

// 仅清理能追溯到失效节点的依赖，不将拼写错误、循环策略或不合法的规则当成节点错误。
function prune(config: Config, skipped: Map<string, string>) {
  if (!skipped.size) return;
  const outbounds: Config[] = config.outbounds;
  const removed = new Set(skipped.keys());
  const direct = new Set(outbounds.filter(o => o.type === "direct").map(o => o.tag));
  direct.add("direct");
  let previous;
  do {
    previous = removed.size;
    for (const o of outbounds) {
      if (removed.has(o.tag)) continue;
      if (removed.has(o.detour)) {
        skipped.set(o.tag, "unavailable detour");
        removed.add(o.tag);
      }
      if (!Array.isArray(o.outbounds) || !o.outbounds.length) continue;
      if (!o.outbounds.some((tag: string) => removed.has(tag))) continue;
      const lostDefault = removed.has(o.default ?? o.outbounds[0]);
      o.outbounds = o.outbounds.filter((tag: string) => !removed.has(tag));
      if (removed.has(o.default)) delete o.default;
      // 原来选择的是代理时，不能因清理而自动切到 DIRECT。
      const next = o.outbounds.find((tag: string) => !direct.has(tag));
      if (!o.outbounds.length || (lostDefault && !next)) removed.add(o.tag);
      else if (lostDefault && o.type === "selector" && direct.has(o.outbounds[0])) o.default = next;
    }
  } while (previous !== removed.size);
  config.outbounds = outbounds.filter(o => !removed.has(o.tag));
  // 不能删除命中失效目标的规则，否则流量可能落入后续 DIRECT。
  for (const rule of config.route?.rules ?? []) {
    if (!removed.has(rule.outbound)) continue;
    delete rule.outbound;
    rule.action = "reject";
  }
  if (removed.has(config.route?.final)) {
    const tag = config.route.final;
    config.outbounds.push({ type: "block", tag });
  }
}

// What to show for the nodes that were left out. A share link that failed to convert arrives as its
// own name and holds credentials, so it is never shown.
export function skippedLabels(reasons: Map<string, string>): string[] {
  return [...reasons].map(([name, reason]) => {
    const label = name.includes("://") ? "…" : name.replace(/[\r\n\t]/g, " ").slice(0, 80);
    return label + " (" + reason + ")";
  });
}

export async function prepareSubscription(config: Config, skipped: Map<string, string>, validate?: Validator) {
  if (!Array.isArray(config.outbounds)) throw new Error("error.subscriptionNoOutbounds");
  let firstError: Error | undefined;
  const tags = new Set<string>();
  for (const node of config.outbounds) {
    if (!node?.tag || typeof node.tag !== "string" || tags.has(node.tag)) throw new Error("error.subscriptionBadTags");
    tags.add(node.tag);
    if (
      node.server_port != null &&
      (!Number.isInteger(node.server_port) || node.server_port < 1 || node.server_port > 65535)
    ) {
      skipped.set(node.tag, "invalid server_port");
      continue;
    }
    try {
      normalizeTls(node);
    } catch (error) {
      if (!(error instanceof UnsupportedNodeOption)) throw error;
      firstError ??= error;
      skipped.set(node.tag, error.detail);
    }
  }
  prune(config, skipped);
  function serialize() {
    try {
      return JSON.stringify(parseSingBoxProfile(JSON.stringify(config)).config);
    } catch (error) {
      if (firstError && error instanceof Error && error.message === "error.subscriptionNoNodes") throw firstError;
      throw error;
    }
  }
  const raw = serialize();
  if (!validate) return raw;
  try {
    await validate(raw);
    return raw;
  } catch (error) {
    // 正常路径只校验一次。失败时二分独立节点，禁止将权限、超时、文件或全局配置错误归因于节点。
    const invalid = (e: unknown) => e === "native.configInvalid";
    if (!invalid(error)) throw error;
    const leaves = (JSON.parse(raw).outbounds as Config[]).filter(
      o => !o.outbounds && !["direct", "block"].includes(o.type)
    );
    if (leaves.length < 2) throw error;
    const nodes = leaves.filter(o => !o.detour && !o.domain_resolver);
    if (!nodes.length) throw error;
    const bad = new Set<string>();
    let budget = 96;
    async function check(batch: Config[]) {
      if (--budget < 0) throw error;
      try {
        await validate!(JSON.stringify({ outbounds: batch }));
      } catch (e) {
        if (!invalid(e)) throw e;
        if (batch.length === 1) bad.add(batch[0].tag);
        else {
          const mid = Math.floor(batch.length / 2);
          await check(batch.slice(0, mid));
          await check(batch.slice(mid));
        }
      }
    }
    await check(nodes);
    if (!bad.size || bad.size === leaves.length) throw error;
    for (const tag of bad) skipped.set(tag, "sing-box validation failed");
    prune(config, skipped);
    const cleaned = serialize();
    await validate(cleaned);
    return cleaned;
  }
}
