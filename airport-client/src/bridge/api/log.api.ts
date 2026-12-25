// The log domain API: reading the core's runtime log.

import type { Transport } from "../transport/transport";

export interface LogApi {
  /** Reads the core's current log lines. */
  read(): Promise<string[]>;
}

export function createLogApi(transport: Transport): LogApi {
  return {
    read: () => transport.invoke("read_logs"),
  };
}
