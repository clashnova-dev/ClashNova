import type { ProviderLoader } from "../clash-providers.ts";
export type SubscriptionConfig = Record<string, any>;
export interface SubscriptionInput {
  raw: string;
  document: unknown;
}
export interface SubscriptionContext {
  convertNodes(raw: string): Promise<string>;
  loadProvider?: ProviderLoader;
  skippedNodes: string[];
}
/** 与 Java Strategy 接口一致：识别只选择策略，转换失败不回退成其他格式。 */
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
