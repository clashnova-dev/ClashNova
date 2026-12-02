// 订阅领域 Mock：下载走浏览器 fetch；格式转换需要桌面核心，明确返回 Unsupported（不静默伪造）。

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
