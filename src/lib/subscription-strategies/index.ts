import { parse } from "yaml";
import { isClientSubscriptionText } from "../subscription-formats.ts";
import { SingBoxSubscriptionStrategy } from "./singbox.ts";
import { ClashSubscriptionStrategy } from "./clash.ts";
import { IniSubscriptionStrategy } from "./ini.ts";
import { ShareLinkSubscriptionStrategy } from "./links.ts";
import type { SubscriptionFormatStrategy, SubscriptionInput } from "./types.ts";

// 按内容而非文件扩展名识别。Stash 复用 Clash，Surge/Loon/QX 复用 INI，避免同语法重复实现。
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
  const compact = raw.trim().replace(/\s/g, "");
  if (compact.length >= 8 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) {
    try {
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(
        Uint8Array.from(atob(compact.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0))
      );
      if (isClientSubscriptionText(decoded)) raw = decoded;
    } catch {
      /* 普通 URI/Base64 集合交由链接策略解析。 */
    }
  }
  let document: unknown;
  if (!isClientSubscriptionText(raw)) {
    try {
      document = parse(raw, { maxAliasCount: 50, logLevel: "silent" });
    } catch {
      throw new Error("error.subscriptionNotSingBox");
    }
  }
  const input = { raw, document };
  const strategy = subscriptionStrategies.find(strategy => strategy.matches(input));
  if (!strategy) throw new Error("error.subscriptionNotSingBox");
  return { strategy, input };
}
