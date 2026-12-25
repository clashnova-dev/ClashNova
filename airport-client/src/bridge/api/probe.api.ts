import type { ServiceResult } from "../../lib/quality-services";
// The speed-test domain API: latency probes, batched test sessions, download and upload tests,
// and the progress events, which are frequent and already throttled.

import { listenThrottled, type Transport, type Unlisten } from "../transport/transport";
import type { ProbeDelay, SpeedSample } from "../generated/bindings";

/** The progress throttle window in milliseconds. About 10fps: smooth enough, and far fewer
 * callbacks. */
const SPEED_PROGRESS_INTERVAL = 100;

export interface ProbeApi {
  /** Probes one node's latency over a direct connection. */
  node(host: string, port: number): Promise<number>;
  /** Opens an isolated test session from a given config and returns its session id. */
  begin(config: string, tags: string[]): Promise<string>;
  /** Measures the latency of a given outbound tag. */
  delay(session: string, tag: string): Promise<ProbeDelay>;
  /** Detects the services through a given node's isolated inbound, bypassing the current system
   * proxy. */
  unlock(session: string, tag: string, services: string[]): Promise<{ items: ServiceResult[]; cancelled: boolean }>;
  /** The download test. */
  speed(session: string, tag: string): Promise<SpeedSample>;
  /** The upload test. */
  speedUp(session: string, tag: string): Promise<SpeedSample>;
  /** Ends the test session. */
  end(session: string): Promise<void>;
  /** Subscribes to download progress. Throttled, with the last frame always delivered. */
  onSpeedProgress(cb: (progress: { mbps: number; bytes: number }) => void): Promise<Unlisten>;
  /** Subscribes to upload progress. Throttled, with the last frame always delivered. */
  onSpeedUpProgress(cb: (progress: { mbps: number; bytes: number }) => void): Promise<Unlisten>;
}

export function createProbeApi(transport: Transport): ProbeApi {
  return {
    node: (host, port) => transport.invoke("probe_node", { host, port }),
    begin: (config, tags) => transport.invoke("begin_probe", { config, tags }),
    unlock: (session, tag, services) => transport.invoke("probe_unlock", { session, tag, services }),
    delay: (session, tag) => transport.invoke("probe_delay", { session, tag }),
    speed: (session, tag) => transport.invoke("probe_speed", { session, tag }),
    speedUp: (session, tag) => transport.invoke("probe_speed_up", { session, tag }),
    end: session => transport.invoke("end_probe", { session }),
    onSpeedProgress: cb => listenThrottled(transport, "probe://speed", SPEED_PROGRESS_INTERVAL, cb),
    onSpeedUpProgress: cb => listenThrottled(transport, "probe://speed-up", SPEED_PROGRESS_INTERVAL, cb),
  };
}
