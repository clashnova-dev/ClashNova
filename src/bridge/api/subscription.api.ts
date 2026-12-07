// The subscription domain API: downloading a subscription, downloading one with its usage
// metadata, converting formats, and reading and writing the stored subscription list.

import type { Transport } from "../transport/transport";
import type { SubscriptionDownload } from "../generated/bindings";

export interface SubscriptionApi {
  /** Downloads the subscription's text and nothing more. */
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
  /** Downloads the subscription along with its usage and metadata, the headers included. */
  fetchDetails(url: string): Promise<SubscriptionDownload>;
  /** Converts a share link, YAML or the like into a sing-box config. */
  convert(raw: string): Promise<string>;
  /** Validates offline with the bundled core, starting no proxy and changing nothing about the
   * current config. */
  validate(config: string): Promise<void>;
  /** Reads the stored list of external subscriptions, as an opaque JSON string. */
  load(): Promise<string>;
  /** Saves the list of external subscriptions. */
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
