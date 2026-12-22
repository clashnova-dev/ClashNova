import { type SubscriptionUsage } from "../lib/subscription-info";

// External subscription (a locally imported profile).
export type ExternalProfile = {
  id: string;
  name: string;
  url: string;
  raw: string;
  /** The text as downloaded or imported from a file, before any node or rule conversion. */
  sourceRaw?: string;
  tlsOverrides?: import("../lib/node-tls").TlsOverrides;
  /** Editing the generated config pauses the automatic set updates; a manual refresh or an edit
   * of the source file resumes them. */
  providerAutoUpdate?: boolean;
  /** How often this subscription is downloaded again, in hours. 0 or absent means never. */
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
