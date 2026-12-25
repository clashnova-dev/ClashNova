import type { SubscriptionFormatStrategy, SubscriptionInput, SubscriptionConfig } from "./types.ts";
export class SingBoxSubscriptionStrategy implements SubscriptionFormatStrategy {
  readonly id = "sing-box";
  matches({ document }: SubscriptionInput): boolean {
    return !!document && typeof document === "object" && "outbounds" in document;
  }
  async convert({ document }: SubscriptionInput): Promise<SubscriptionConfig> {
    return document as SubscriptionConfig;
  }
}
