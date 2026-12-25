// The profile domain API: writing a built sing-box config into the core, or clearing the current
// one.

import type { Transport } from "../transport/transport";

export interface ProfileApi {
  /** Saves the config into the core. config is an opaque sing-box JSON string. */
  save(config: string): Promise<void>;
  /** While connected, mirrors the live selection into the on-disk config, which is what crash
   * recovery and a watchdog restart read after a hot switch. */
  mirror(config: string): Promise<void>;
  /** Clears the core's current config. */
  clear(): Promise<void>;
}

export function createProfileApi(transport: Transport): ProfileApi {
  return {
    save: config => transport.invoke("save_profile", { config }),
    mirror: config => transport.invoke("mirror_profile", { config }),
    clear: () => transport.invoke("clear_profile"),
  };
}
