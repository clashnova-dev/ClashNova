// The subscription domain Mock: a download goes through the browser's fetch, while converting a
// format needs the desktop core and returns Unsupported outright rather than faking it.

import { unsupported } from "../contracts/errors";
import { type MockHandlers } from "./state";

export function subscriptionMock(): MockHandlers {
  return {
    fetch_provider: async ({ url, headers, format }) => {
      if (format === "mrs") throw unsupported("error.conversionDesktopOnly");
      const response = await fetch(url, { headers });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.text();
    },
    fetch_subscription: async ({ url }) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.text();
    },
    fetch_subscription_details: async ({ url }) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return { raw: await response.text(), userinfo: response.headers.get("subscription-userinfo") };
    },
    convert_subscription: () => {
      throw unsupported("error.conversionDesktopOnly");
    },
    validate_subscription: () => {
      throw unsupported("error.conversionDesktopOnly");
    },
    load_subscriptions: () => "[]",
    save_subscriptions: () => {},
  };
}
