// 网络领域 API：网络设置读写、系统代理诊断、代理端口冲突检测/释放、应用级网络策略。

import type { Transport } from "../transport/transport";
import type { NetworkSettings, PortConflict, AppPolicy, ApplicationPolicyResult } from "../generated/bindings";

export interface NetworkApi {
  /** 读取核心侧网络设置。 */
  loadSettings(): Promise<NetworkSettings>;
  /** 保存网络设置，返回核心校正后的实际设置。 */
  saveSettings(settings: NetworkSettings): Promise<NetworkSettings>;
  /** 系统代理诊断（返回诊断文案 / i18n 键）。 */
  proxyDiagnostics(): Promise<string>;
  /** 清理系统 DNS 缓存，必要时由操作系统请求管理员授权。 */
  flushDnsCache(): Promise<void>;
  /** 探测代理端口是否被占用；无冲突返回 null。 */
  inspectProxyPort(): Promise<PortConflict | null>;
  /** 经用户确认后释放占用端口的外部进程（需携带 inspect 返回的令牌）。 */
  releaseProxyPort(token: string): Promise<void>;
  /** 设置某应用的网络策略，返回最新策略集合与应用结果。 */
  setApplicationPolicy(app: string, policy: AppPolicy): Promise<ApplicationPolicyResult>;
}

export function createNetworkApi(transport: Transport): NetworkApi {
  return {
    loadSettings: () => transport.invoke("load_network_settings"),
    saveSettings: settings => transport.invoke("save_network_settings", { settings }),
    proxyDiagnostics: () => transport.invoke("proxy_diagnostics"),
    flushDnsCache: () => transport.invoke("flush_dns_cache"),
    inspectProxyPort: () => transport.invoke("inspect_proxy_port"),
    releaseProxyPort: token => transport.invoke("release_proxy_port", { token }),
    setApplicationPolicy: (app, policy) => transport.invoke("set_application_policy", { app, policy }),
  };
}
