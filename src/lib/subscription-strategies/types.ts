import type { ProviderLoader } from "../clash-providers.ts";
export type SubscriptionConfig = Record<string, any>;
export interface SubscriptionInput {
  raw: string;
  document: unknown;
}
export interface SubscriptionContext {
  convertNodes(raw: string): Promise<string>;
  loadProvider?: ProviderLoader;
  skippedNodes: Map<string, string>;
}
/** Shaped like a Java Strategy interface: recognition picks the strategy and nothing more, and a
 * failed conversion does not fall back to another format. */
export interface SubscriptionFormatStrategy {
  readonly id: string;
  matches(input: SubscriptionInput): boolean;
  convert(input: SubscriptionInput, context: SubscriptionContext): Promise<SubscriptionConfig>;
}
export function convertedNodes(raw: string): SubscriptionConfig {
  const config = JSON.parse(raw);
  if (!config || !Array.isArray(config.outbounds)) throw new Error("error.subscriptionNoOutbounds");
  return config;
}
