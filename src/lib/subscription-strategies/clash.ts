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
    const config =
      !expanded.source.proxies.length && expanded.outbounds.length
        ? { outbounds: [] }
        : convertedNodes(await context.convertNodes(JSON.stringify({ proxies: expanded.source.proxies })));
    config.outbounds.push(...expanded.outbounds);
    return preserveClashRouting(expanded.source, config, context.skippedNodes, expanded.members, expanded.localNames);
  }
}
