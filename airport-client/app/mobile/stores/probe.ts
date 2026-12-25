// Latency test results and progress (AppState's `latencies`, `testing` and `probe*` fields). Kept
// apart so the subscription store can drop results without depending on the test runner.
import { signal } from "nsh";

/** Delay in ms by node id; negative when the node did not answer. */
export const latencies = signal<Record<string, number>>({});
export const testing = signal(false);
export const probeDone = signal(0);
export const probeTotal = signal(0);
export const probeAllFailed = signal(false);

/** The subscription the running tunnel was built from, and whether its nodes changed since: the
 * kernel then still dials the old ones. */
export const tunnelSubscription = signal<string | null>(null);
export const tunnelNodesChanged = signal(false);

let cancel = false;
export const cancelProbe = () => {
  cancel = true;
};
export const probeCancelled = () => cancel;
export const resetProbeCancel = () => {
  cancel = false;
};

/** `_clearProbeResults`: a node of the same name may now be another server. */
export function clearProbeResults() {
  if (testing()) cancel = true;
  probeAllFailed.set(false);
  latencies.set({});
}
