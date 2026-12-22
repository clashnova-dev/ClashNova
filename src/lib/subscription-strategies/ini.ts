import { isClientSubscriptionText, parseClientSubscription } from "../subscription-formats.ts";
import { expandClashProviders } from "../clash-providers.ts";
import { unsupportedClash as unsupported } from "../clash-rules.ts";
import { preserveClashRouting } from "./clash-routing.ts";
import {
  convertedNodes,
  type SubscriptionFormatStrategy,
  type SubscriptionInput,
  type SubscriptionContext,
  type SubscriptionConfig,
} from "./types.ts";
export class IniSubscriptionStrategy implements SubscriptionFormatStrategy {
  readonly id = "client-ini";
  matches({ raw }: SubscriptionInput): boolean {
    return isClientSubscriptionText(raw);
  }
  async convert({ raw }: SubscriptionInput, context: SubscriptionContext): Promise<SubscriptionConfig> {
    const profile = parseClientSubscription(raw, context.skippedNodes)!;
    const expanded = await expandClashProviders(profile.source, context.loadProvider, async text => {
      const nested = parseClientSubscription(text);
      if (!nested) return context.convertNodes(text);
      if (
        nested.source.rules.length ||
        nested.source["proxy-groups"].length ||
        Object.keys(nested.source["proxy-providers"]).length ||
        Object.keys(nested.source["rule-providers"]).length
      )
        throw unsupported("remote node resource must contain only nodes");
      return JSON.stringify({ outbounds: nested.outbounds });
    });
    const local = new Set(profile.outbounds.map(node => node.tag));
    const proxies = expanded.source.proxies.filter((node: SubscriptionConfig) => !local.has(node.name));
    let remote: SubscriptionConfig[] = [];
    if (proxies.length) {
      try {
        remote = convertedNodes(await context.convertNodes(JSON.stringify({ proxies }))).outbounds;
      } catch (error) {
        if (error !== "native.subscriptionNoNodes" || !(profile.outbounds.length || expanded.outbounds.length))
          throw error;
      }
    }
    return preserveClashRouting(
      expanded.source,
      { outbounds: [...profile.outbounds, ...remote, ...expanded.outbounds] },
      context.skippedNodes,
      expanded.members,
      expanded.localNames
    );
  }
}
