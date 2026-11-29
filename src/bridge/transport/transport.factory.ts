// 平台适配器：按运行环境选择传输实现——桌面（Tauri）或浏览器预览（Mock）。
// 这是唯一感知「当前平台」的地方；上层 Domain API 对平台无感知。

import { isNative } from "../../lib/platform";
import { createTauriTransport } from "./tauri.transport";
import { createMockTransport } from "./mock.transport";
import type { Transport } from "./transport";
import type { MockDeps } from "../mock/state";

export async function createTransport(deps: MockDeps): Promise<Transport> {
  return isNative ? createTauriTransport() : createMockTransport(deps);
}
