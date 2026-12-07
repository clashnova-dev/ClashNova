// The platform adapter: it picks the transport by runtime environment, the desktop (Tauri) or the
// browser preview (Mock).
// This is the only place that knows which platform it is on; the domain APIs above it do not.

import { isNative } from "../../lib/platform";
import { createTauriTransport } from "./tauri.transport";
import { createMockTransport } from "./mock.transport";
import type { Transport } from "./transport";
import type { MockDeps } from "../mock/state";

export async function createTransport(deps: MockDeps): Promise<Transport> {
  return isNative ? createTauriTransport() : createMockTransport(deps);
}
