import { parseSubscriptionYaml, rejectSubscriptionPage } from "../subscription-yaml.ts";
import { isClientSubscriptionText } from "../subscription-formats.ts";
import { SingBoxSubscriptionStrategy } from "./singbox.ts";
import { ClashSubscriptionStrategy } from "./clash.ts";
import { IniSubscriptionStrategy } from "./ini.ts";
import { ShareLinkSubscriptionStrategy } from "./links.ts";
import type { SubscriptionFormatStrategy, SubscriptionInput } from "./types.ts";

// Identified by content, not by file extension. Stash reuses Clash and Surge, Loon and QX reuse
// INI, so the same syntax is not implemented twice.
export const subscriptionStrategies: readonly SubscriptionFormatStrategy[] = Object.freeze([
  new IniSubscriptionStrategy(),
  new SingBoxSubscriptionStrategy(),
  new ClashSubscriptionStrategy(),
  new ShareLinkSubscriptionStrategy(),
]);
export function selectSubscriptionStrategy(raw: string): {
  strategy: SubscriptionFormatStrategy;
  input: SubscriptionInput;
} {
  rejectSubscriptionPage(raw);
  const compact = raw.trim().replace(/\s/g, "");
  if (compact.length >= 8 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) {
    try {
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(
        Uint8Array.from(atob(compact.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0))
      );
      if (isClientSubscriptionText(decoded)) raw = decoded;
    } catch {
      /* A plain URI or Base64 set is parsed by the link strategy. */
    }
  }
  let document: unknown;
  if (!isClientSubscriptionText(raw)) {
    try {
      document = parseSubscriptionYaml(raw);
    } catch {
      throw new Error("error.subscriptionNotSingBox");
    }
  }
  const input = { raw, document };
  const strategy = subscriptionStrategies.find(strategy => strategy.matches(input));
  if (!strategy) throw new Error("error.subscriptionNotSingBox");
  return { strategy, input };
}
