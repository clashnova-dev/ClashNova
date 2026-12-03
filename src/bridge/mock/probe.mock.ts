// 测速领域 Mock：预览环境无隔离测速核心，所有探测/测速明确返回 Unsupported（不静默伪造成功）。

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
    // 没有会话可结束，安全空操作。
    end_probe: () => {},
  };
}
