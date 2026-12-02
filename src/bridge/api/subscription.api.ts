// 订阅领域 API：订阅下载、带用量元数据的下载、格式转换，以及订阅列表的持久化读写。

import type { Transport } from "../transport/transport";
import type { SubscriptionDownload } from "../generated/bindings";

export interface SubscriptionApi {
  /** 仅下载订阅原文。 */
  fetchProvider(
    url: string,
    headers: Record<string, string>,
    maxAge: number,
    force: boolean,
    format?: string,
    behavior?: string,
    sizeLimit?: number
  ): Promise<string>;
  fetch(url: string): Promise<string>;
  /** 下载订阅并附带用量/元数据（header 等）。 */
  fetchDetails(url: string): Promise<SubscriptionDownload>;
  /** 把分享链接 / YAML 等转换为 sing-box 配置。 */
  convert(raw: string): Promise<string>;
  /** 使用打包内核离线校验，不启动代理、不修改当前配置。 */
  validate(config: string): Promise<void>;
  /** 读取本地保存的外部订阅列表（不透明 JSON 字符串）。 */
  load(): Promise<string>;
  /** 保存外部订阅列表。 */
  save(data: string): Promise<void>;
}

export function createSubscriptionApi(transport: Transport): SubscriptionApi {
  return {
    fetchProvider: (url, headers, maxAge, force, format, behavior, sizeLimit) =>
      transport.invoke("fetch_provider", { url, headers, maxAge, force, format, behavior, sizeLimit }),
    fetch: url => transport.invoke("fetch_subscription", { url }),
    fetchDetails: url => transport.invoke("fetch_subscription_details", { url }),
    convert: raw => transport.invoke("convert_subscription", { raw }),
    validate: config => transport.invoke("validate_subscription", { config }),
    load: () => transport.invoke("load_subscriptions"),
    save: data => transport.invoke("save_subscriptions", { data }),
  };
}
