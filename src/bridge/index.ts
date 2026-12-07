// The bridge's entry point. It does initialisation, dependency injection and assembly, and holds
// no business state or business logic.
//
// The layers:
//   transport/  the transport layer (Tauri or Mock, fully isolated from each other, chosen per
//               platform by transport.factory)
//   api/        the domain APIs, built on Transport and split by connection, network,
//               subscription, probe, lan, profile and log
//   contracts/  the command, event and error contracts
//   generated/  the single source of truth for the IPC DTOs
//   mock/       the browser Mock implementation of each domain

import { createTransport } from "./transport/transport.factory";
import { createConnectionApi, type ConnectionApi } from "./api/connection.api";
import { createProfileApi, type ProfileApi } from "./api/profile.api";
import { createNetworkApi, type NetworkApi } from "./api/network.api";
import { createSubscriptionApi, type SubscriptionApi } from "./api/subscription.api";
import { createProbeApi, type ProbeApi } from "./api/probe.api";
import { createLanApi, type LanApi } from "./api/lan.api";
import { createLogApi, type LogApi } from "./api/log.api";
import type { MockDeps } from "./mock/state";

/** What the host (the connection store) injects into the bridge. Only the browser Mock needs it. */
export type BridgeDeps = MockDeps;

/** The layered bridge facade, organised by domain: each domain's interface stands on its own,
 * strongly typed and testable by itself. */
export interface Bridge {
  connection: ConnectionApi;
  profile: ProfileApi;
  network: NetworkApi;
  subscription: SubscriptionApi;
  probe: ProbeApi;
  lan: LanApi;
  log: LogApi;
}

export function createBridge(deps: BridgeDeps): { bridge(): Promise<Bridge> } {
  let instance: Bridge | null = null;
  let pending: Promise<Bridge> | null = null;

  // Assembly: pick the transport implementation, then inject that one transport into every
  // domain API.
  async function build(): Promise<Bridge> {
    const transport = await createTransport(deps);
    return {
      connection: createConnectionApi(transport),
      profile: createProfileApi(transport),
      network: createNetworkApi(transport),
      subscription: createSubscriptionApi(transport),
      probe: createProbeApi(transport),
      lan: createLanApi(transport),
      log: createLogApi(transport),
    };
  }

  // Lazy initialisation that is safe under concurrency: the first call builds, and concurrent
  // calls share the same pending promise. On success it is cached as a singleton; on failure the
  // pending promise is cleared so a later call can retry. Nothing is ever built twice.
  async function bridge(): Promise<Bridge> {
    if (instance) return instance;
    if (!pending) {
      pending = build().then(
        built => (instance = built),
        error => {
          pending = null;
          throw error;
        }
      );
    }
    return pending;
  }

  return { bridge };
}

export type { ConnectionApi, ProfileApi, NetworkApi, SubscriptionApi, ProbeApi, LanApi, LogApi };
export type { Snapshot } from "./generated/bindings";
