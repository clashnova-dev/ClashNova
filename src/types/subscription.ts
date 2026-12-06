import { type SubscriptionUsage } from "../lib/subscription-info";

// External subscription (a locally imported profile).
export type ExternalProfile = {
  id: string;
  name: string;
  url: string;
  raw: string;
  /** 下载或文件导入的原始文本，未经节点/规则转换。 */
  sourceRaw?: string;
  /** 编辑生成配置后暂停集合自动更新，手动刷新或编辑源文件时恢复。 */
  providerAutoUpdate?: boolean;
  /** 定时重新下载本订阅的周期（小时）；0 或缺省表示关闭。 */
  autoUpdateHours?: number;
  updatedAt: string;
  usage?: SubscriptionUsage;
};

// The currently active subscription for the airport plan.
export type ActiveSubscription = {
  planName: string;
  usedChargedBytes: number;
  limitBytes: number;
  expiresAt?: string | null;
  subscriptionUrl?: string;
};
