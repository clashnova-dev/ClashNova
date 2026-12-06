// 配置领域 API：把构建好的 sing-box 配置写入核心、或清空当前配置。

import type { Transport } from "../transport/transport";

export interface ProfileApi {
  /** 保存（下发）配置到核心。config 为不透明的 sing-box JSON 字符串。 */
  save(config: string): Promise<void>;
  /** 连接状态下把实时选择镜像到磁盘配置（热切换后供崩溃恢复/看门狗重启使用）。 */
  mirror(config: string): Promise<void>;
  /** 清空核心当前配置。 */
  clear(): Promise<void>;
}

export function createProfileApi(transport: Transport): ProfileApi {
  return {
    save: config => transport.invoke("save_profile", { config }),
    mirror: config => transport.invoke("mirror_profile", { config }),
    clear: () => transport.invoke("clear_profile"),
  };
}
