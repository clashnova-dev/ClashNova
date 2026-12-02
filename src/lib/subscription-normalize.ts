import { parseSingBoxProfile } from "./profiles.ts";
import type { ProviderLoader } from "./clash-providers.ts";
import { selectSubscriptionStrategy } from "./subscription-strategies/index.ts";

// 入口只编排策略选择、统一校验和成功通知；存储与 IPC 接口保持不变。
export async function normalizeSubscription(
  raw: string,
  convertNodes: (raw: string) => Promise<string>,
  onSkippedNodes?: (names: string[]) => void,
  loadProvider?: ProviderLoader
): Promise<string> {
  if (new TextEncoder().encode(raw).byteLength > 2 * 1024 * 1024) throw new Error("error.subscriptionTooLarge");
  const { strategy, input } = selectSubscriptionStrategy(raw);
  const skippedNodes: string[] = [];
  const config = await strategy.convert(input, { convertNodes, loadProvider, skippedNodes });
  const normalized = JSON.stringify(parseSingBoxProfile(JSON.stringify(config)).config);
  if (skippedNodes.length) onSkippedNodes?.(skippedNodes);
  return normalized;
}
