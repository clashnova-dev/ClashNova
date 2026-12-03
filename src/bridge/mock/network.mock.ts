// 网络领域 Mock：在内存中模拟网络设置读写；应用策略复用宿主的持久化（与桌面端行为一致）。

import { writeClientSetting } from "../../lib/settings-store";
import { type MockState, type MockDeps, type MockHandlers } from "./state";

export function networkMock(state: MockState, deps: MockDeps): MockHandlers {
  return {
    load_network_settings: () => state.network,
    save_network_settings: ({ settings }) => {
      state.network = settings;
      return settings;
    },
    flush_dns_cache: () => {
      throw new Error("secnet.repairDesktopOnly");
    },
    proxy_diagnostics: () => "settings.proxyCheckDesktopOnly",
    inspect_proxy_port: () => null,
    release_proxy_port: () => {},
    set_application_policy: async ({ app, policy }) => {
      const policies = { ...deps.appPolicies() };
      if (policy === "inherit") delete policies[app];
      else policies[app] = policy;
      await writeClientSetting("appPolicies", policies);
      return { policies, applied: false, closed: 0 };
    },
  };
}
