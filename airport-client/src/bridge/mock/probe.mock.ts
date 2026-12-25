// The speed-test domain Mock. The preview has no isolated test core, so every probe and test
// returns Unsupported outright rather than quietly faking a success.

import { unsupported } from "../contracts/errors";
import { type MockHandlers } from "./state";

export function probeMock(): MockHandlers {
  return {
    probe_unlock: () => {
      throw unsupported("preview.probeNeedsDesktop");
    },
    save_quality_report: () => {
      throw unsupported("preview.probeNeedsDesktop");
    },
    probe_node: () => {
      throw unsupported("preview.latencyNeedsDesktop");
    },
    begin_probe: () => {
      throw unsupported("preview.probeNeedsDesktop");
    },
    probe_delay: () => {
      throw unsupported("preview.probeNeedsDesktop");
    },
    probe_speed: () => {
      throw unsupported("preview.probeNeedsDesktop");
    },
    probe_speed_up: () => {
      throw unsupported("preview.probeNeedsDesktop");
    },
    // There is no session to end, so this is a safe no-op.
    end_probe: () => {},
  };
}
