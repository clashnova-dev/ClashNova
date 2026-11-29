// 局域网领域 Mock。
//
// 浏览器预览不具备真实局域网能力：查询类返回空态（合法的「预览无数据」），
// 真正需要核心网络栈的转换/传输类（发送文本、拉取同步）明确返回 Unsupported。
// 其余动作类在预览环境下入口均不可达（设备列表为空、无事件推送），保留为安全空操作。

import { unsupported } from "../contracts/errors";
import { DEFAULT_LAN_PORT } from "../../lib/lan-transfer";
import { type MockHandlers } from "./state";

export function lanMock(): MockHandlers {
  return {
    lan_get_local_device: () => ({
      alias: "ClashNova",
      fingerprint: "",
      deviceType: "desktop",
      port: DEFAULT_LAN_PORT,
      ip: null,
    }),
    lan_add_manual_device: ({ addr }) => ({
      alias: addr,
      fingerprint: addr,
      address: addr,
      port: DEFAULT_LAN_PORT,
      deviceType: "desktop",
      trusted: false,
    }),
    lan_get_settings: () => ({
      alias: "ClashNova",
      discoverable: true,
      acceptIncoming: true,
      autoAcceptTrusted: false,
      defaultSaveDir: "",
      maxConcurrent: 2,
    }),
    lan_update_settings: ({ settings }) => settings,
    lan_refresh_devices: () => {},
    lan_scan_subnet: () => {},
    lan_list_transfers: () => [],
    lan_send_files: () => [],
    lan_send_text: () => {
      throw unsupported("native.lanNotImplemented");
    },
    lan_respond_incoming: () => {},
    lan_pair: () => {},
    lan_respond_pair: () => {},
    lan_sync_pull: () => {
      throw unsupported("native.lanNotImplemented");
    },
    lan_respond_sync: () => {},
    lan_list_trusted: () => [],
    lan_unpair: () => {},
    lan_get_conversation: () => [],
    lan_open_path: () => {},
    lan_reveal_path: () => {},
    lan_delete_file: () => {},
    lan_copy_file_to_clipboard: () => {},
    lan_clipboard_files: () => [],
    lan_pause_transfer: () => {},
    lan_resume_transfer: () => {},
    lan_cancel_transfer: () => {},
    lan_get_history: () => [],
    lan_clear_history: () => {},
    lan_start: () => {},
    lan_stop: () => {},
    lan_pick_files: () => [],
    lan_pick_save_directory: () => null,
  };
}
