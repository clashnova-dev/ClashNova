// The network domain API: reading and writing the network settings, diagnosing the system proxy,
// detecting and releasing a proxy port conflict, and the per-app network policies.

import type { Transport } from "../transport/transport";
import type { NetworkSettings, PortConflict, AppPolicy, ApplicationPolicyResult } from "../generated/bindings";

export interface NetworkApi {
  /** Reads the network settings on the core's side. */
  loadSettings(): Promise<NetworkSettings>;
  /** Saves the network settings and returns what the core actually settled on. */
  saveSettings(settings: NetworkSettings): Promise<NetworkSettings>;
  /** Diagnoses the system proxy, returning the diagnostic text or an i18n key. */
  proxyDiagnostics(): Promise<string>;
  /** Flushes the system DNS cache, with the OS asking for administrator authorisation where it
   * is needed. */
  flushDnsCache(): Promise<void>;
  /** Checks whether the proxy port is taken; null means no conflict. */
  inspectProxyPort(): Promise<PortConflict | null>;
  /** Releases the external process holding the port, once the user has confirmed. It needs the
   * token inspect returned. */
  releaseProxyPort(token: string): Promise<void>;
  /** Sets one app's network policy and returns the newest policy set along with the outcome. */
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
