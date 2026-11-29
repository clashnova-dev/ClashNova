// 日志领域 API：读取核心运行日志。

import type { Transport } from "../transport/transport";

export interface LogApi {
  /** 读取核心当前日志行。 */
  read(): Promise<string[]>;
}

export function createLogApi(transport: Transport): LogApi {
  return {
    read: () => transport.invoke("read_logs"),
  };
}
