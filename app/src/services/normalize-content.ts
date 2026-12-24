// What a downloaded or imported subscription becomes: the Tauri shell's own parsing, checked by the
// bundled core. This only wires it to a backend.
import type { ProviderRequest } from "../../../src/lib/clash-providers.ts";
import type { SubscriptionDownload } from "../../../src/lib/subscription-info.ts";
import { skippedLabels } from "../../../src/lib/subscription-nodes.ts";
import { normalizeSubscription } from "../../../src/lib/subscription-normalize.ts";

export type SubscriptionBackend = {
  fetch(url: string): Promise<SubscriptionDownload>;
  convert(raw: string): Promise<string>;
  validate(config: string): Promise<void>;
  provider(request: ProviderRequest, force: boolean): Promise<string>;
  load(): Promise<string>;
  save(data: string): Promise<void>;
};

export async function normalizeContent(
  raw: string,
  backend: SubscriptionBackend,
  /** Download rule providers again even when the cached copy is still fresh. */
  force = true
): Promise<{ config: string; /** Nodes left out as unusable, safe to show. */ skipped: string[] }> {
  let skipped: string[] = [];
  const config = await normalizeSubscription(
    raw,
    content => backend.convert(content),
    (_, reasons) => (skipped = skippedLabels(reasons)),
    request => backend.provider(request, force),
    profile => backend.validate(profile)
  );
  return { config, skipped };
}
