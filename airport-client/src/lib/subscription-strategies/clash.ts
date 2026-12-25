import { expandClashProviders } from "../clash-providers.ts";
import { preserveClashRouting } from "./clash-routing.ts";
import {
  convertedNodes,
  type SubscriptionFormatStrategy,
  type SubscriptionInput,
  type SubscriptionContext,
  type SubscriptionConfig,
} from "./types.ts";
export class ClashSubscriptionStrategy implements SubscriptionFormatStrategy {
  readonly id = "clash";
  matches({ document }: SubscriptionInput): boolean {
    return (
      !!document &&
      typeof document === "object" &&
      ["proxies", "proxy-groups", "proxy-providers", "rules", "rule-providers"].some(key => key in document)
    );
  }
  async convert({ document }: SubscriptionInput, context: SubscriptionContext): Promise<SubscriptionConfig> {
    const expanded = await expandClashProviders(
      document as SubscriptionConfig,
      context.loadProvider,
      context.convertNodes
    );
    let config: SubscriptionConfig = { outbounds: [] };
    if (expanded.source.proxies.length || !expanded.outbounds.length) {
      try {
        config = convertedNodes(await context.convertNodes(JSON.stringify({ proxies: expanded.source.proxies })));
      } catch (error) {
        // 本地节点全部不可用时，已转换的 provider 仍可能有可用节点。
        if (error !== "native.subscriptionNoNodes" || !expanded.outbounds.length) throw error;
      }
    }
    config.outbounds.push(...expanded.outbounds);
    return preserveClashRouting(expanded.source, config, context.skippedNodes, expanded.members, expanded.localNames);
  }
}
