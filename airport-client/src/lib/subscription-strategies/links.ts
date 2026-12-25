import {
  convertedNodes,
  type SubscriptionFormatStrategy,
  type SubscriptionInput,
  type SubscriptionContext,
  type SubscriptionConfig,
} from "./types.ts";
export class ShareLinkSubscriptionStrategy implements SubscriptionFormatStrategy {
  readonly id = "share-links";
  matches({ document }: SubscriptionInput): boolean {
    return typeof document === "string";
  }
  async convert({ raw }: SubscriptionInput, context: SubscriptionContext): Promise<SubscriptionConfig> {
    return convertedNodes(await context.convertNodes(raw));
  }
}
