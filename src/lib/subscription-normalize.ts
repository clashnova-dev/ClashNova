import { convertWithTls } from "./node-tls.ts";
import { prepareSubscription } from "./subscription-nodes.ts";
import type { ProviderLoader } from "./clash-providers.ts";
import { selectSubscriptionStrategy } from "./subscription-strategies/index.ts";

// The entry point only orchestrates picking a strategy, validating in one place and notifying on
// success; the storage and IPC interfaces are unchanged.
export async function normalizeSubscription(
  raw: string,
  convertNodes: (raw: string) => Promise<string>,
  onSkippedNodes?: (names: string[], reasons: Map<string, string>) => void,
  loadProvider?: ProviderLoader,
  validate?: (raw: string) => Promise<void>
): Promise<string> {
  if (new TextEncoder().encode(raw).byteLength > 2 * 1024 * 1024) throw new Error("error.subscriptionTooLarge");
  const { strategy, input } = selectSubscriptionStrategy(raw);
  const skippedNodes = new Map<string, string>();
  const config = await strategy.convert(input, {
    convertNodes: text => convertWithTls(text, convertNodes, skippedNodes),
    loadProvider,
    skippedNodes,
  });
  const normalized = await prepareSubscription(config, skippedNodes, validate);
  if (skippedNodes.size) onSkippedNodes?.([...skippedNodes.keys()], skippedNodes);
  return normalized;
}
