import type { ServiceResult } from "../../lib/quality-services";
// 命令契约：集中声明每个 Tauri command 的「入参键名 + 返回类型」。
//
// 这是前端调用 IPC 命令的唯一事实来源：命令名、参数形状、返回类型都在此登记并强类型约束，
// 业务代码不得再散落 invoke 的字符串命令名或裸对象参数。参数键名与 src-tauri 侧 #[tauri::command]
// 的函数签名严格一致（例如 respond_incoming 的 task/accept/dir）。

import type {
  Snapshot,
  ConnectionMode,
  NetworkSettings,
  PortConflict,
  AppPolicy,
  ApplicationPolicyResult,
  SubscriptionDownload,
  ProbeDelay,
  SpeedSample,
  LanLocalDevice,
  LanDiscoveredDevice,
  LanSettings,
  LanTransferTask,
  LanHistoryEntry,
  LanTrustedDevice,
} from "../generated/bindings";

/** 命令 → { 入参, 返回 } 映射。入参为 void 表示该命令不接收参数。 */
export interface CommandMap {
  // —— connection ——
  connection_state: { args: void; result: Snapshot };
  connect: { args: { mode: ConnectionMode }; result: Snapshot };
  disconnect: { args: void; result: Snapshot };
  set_connection_mode: { args: { mode: ConnectionMode; config?: string }; result: void };
  select_node: { args: { tag: string; selector?: string }; result: void };

  // —— profile ——
  save_profile: { args: { config: string }; result: void };
  mirror_profile: { args: { config: string }; result: void };
  clear_profile: { args: void; result: void };

  // —— network ——
  load_network_settings: { args: void; result: NetworkSettings };
  save_network_settings: { args: { settings: NetworkSettings }; result: NetworkSettings };
  proxy_diagnostics: { args: void; result: string };
  flush_dns_cache: { args: void; result: void };
  inspect_proxy_port: { args: void; result: PortConflict | null };
  release_proxy_port: { args: { token: string }; result: void };
  set_application_policy: { args: { app: string; policy: AppPolicy }; result: ApplicationPolicyResult };

  // —— subscription ——
  fetch_provider: {
    args: {
      url: string;
      headers: Record<string, string>;
      maxAge: number;
      force: boolean;
      format?: string;
      behavior?: string;
      sizeLimit?: number;
    };
    result: string;
  };
  fetch_subscription: { args: { url: string }; result: string };
  fetch_subscription_details: { args: { url: string }; result: SubscriptionDownload };
  validate_subscription: { args: { config: string }; result: void };
  convert_subscription: { args: { raw: string }; result: string };
  load_subscriptions: { args: void; result: string };
  save_subscriptions: { args: { data: string }; result: void };

  // —— probe ——
  probe_node: { args: { host: string; port: number }; result: number };
  begin_probe: { args: { config: string; tags: string[] }; result: string };
  probe_unlock: {
    args: { session: string; tag: string; services: string[] };
    result: { items: ServiceResult[]; cancelled: boolean };
  };
  save_quality_report: { args: { png: number[] }; result: boolean };
  probe_delay: { args: { session: string; tag: string }; result: ProbeDelay };
  probe_speed: { args: { session: string; tag: string }; result: SpeedSample };
  probe_speed_up: { args: { session: string; tag: string }; result: SpeedSample };
  end_probe: { args: { session: string }; result: void };

  // —— log ——
  read_logs: { args: void; result: string[] };

  // —— lan ——
  lan_get_local_device: { args: void; result: LanLocalDevice };
  lan_add_manual_device: { args: { addr: string }; result: LanDiscoveredDevice };
  lan_get_settings: { args: void; result: LanSettings };
  lan_update_settings: { args: { settings: LanSettings }; result: LanSettings };
  lan_refresh_devices: { args: void; result: void };
  lan_scan_subnet: { args: void; result: void };
  lan_list_transfers: { args: void; result: LanTransferTask[] };
  lan_send_files: { args: { fingerprint: string; paths: string[] }; result: string[] };
  lan_send_text: { args: { fingerprint: string; text: string }; result: LanHistoryEntry };
  lan_respond_incoming: { args: { task: string; accept: boolean; dir: string | null }; result: void };
  lan_pair: { args: { fingerprint: string }; result: void };
  lan_respond_pair: { args: { request: string; accept: boolean }; result: void };
  lan_sync_pull: { args: { fingerprint: string }; result: string };
  lan_respond_sync: { args: { request: string; accept: boolean; payload: string }; result: void };
  lan_list_trusted: { args: void; result: LanTrustedDevice[] };
  lan_unpair: { args: { fingerprint: string }; result: void };
  lan_get_conversation: { args: { fingerprint: string }; result: LanHistoryEntry[] };
  lan_open_path: { args: { path: string }; result: void };
  lan_reveal_path: { args: { path: string }; result: void };
  lan_delete_file: { args: { id: string; path: string | null }; result: void };
  lan_copy_file_to_clipboard: { args: { path: string }; result: void };
  lan_clipboard_files: { args: void; result: string[] };
  lan_pause_transfer: { args: { task: string }; result: void };
  lan_resume_transfer: { args: { task: string }; result: void };
  lan_cancel_transfer: { args: { task: string }; result: void };
  lan_get_history: { args: void; result: LanHistoryEntry[] };
  lan_clear_history: { args: void; result: void };
  lan_start: { args: void; result: void };
  lan_stop: { args: void; result: void };
  lan_pick_files: { args: void; result: string[] };
  lan_pick_save_directory: { args: void; result: string | null };
}

export type CommandName = keyof CommandMap;
export type CommandArgs<C extends CommandName> = CommandMap[C]["args"];
export type CommandResult<C extends CommandName> = CommandMap[C]["result"];

/** 把「入参为 void」的命令在调用点变为可省略参数，非 void 的命令则强制必传。 */
export type InvokeArgs<C extends CommandName> = CommandArgs<C> extends void ? [] : [CommandArgs<C>];

/**
 * 命令名的运行时清单，用于 CI 的「契约一致性」校验（断言每个命令都在 src-tauri 真实注册）。
 * 这是唯一的运行时命令名来源；类型事实来源仍是上面的 CommandMap。
 */
export const COMMAND_NAMES = [
  "connection_state",
  "connect",
  "disconnect",
  "set_connection_mode",
  "select_node",
  "save_profile",
  "mirror_profile",
  "clear_profile",
  "load_network_settings",
  "save_network_settings",
  "proxy_diagnostics",
  "flush_dns_cache",
  "inspect_proxy_port",
  "release_proxy_port",
  "set_application_policy",
  "fetch_subscription",
  "fetch_provider",
  "fetch_subscription_details",
  "convert_subscription",
  "validate_subscription",
  "load_subscriptions",
  "save_subscriptions",
  "probe_node",
  "begin_probe",
  "probe_delay",
  "probe_unlock",
  "save_quality_report",
  "probe_speed",
  "probe_speed_up",
  "end_probe",
  "read_logs",
  "lan_get_local_device",
  "lan_add_manual_device",
  "lan_get_settings",
  "lan_update_settings",
  "lan_refresh_devices",
  "lan_scan_subnet",
  "lan_list_transfers",
  "lan_send_files",
  "lan_send_text",
  "lan_respond_incoming",
  "lan_pair",
  "lan_respond_pair",
  "lan_sync_pull",
  "lan_respond_sync",
  "lan_list_trusted",
  "lan_unpair",
  "lan_get_conversation",
  "lan_open_path",
  "lan_reveal_path",
  "lan_delete_file",
  "lan_copy_file_to_clipboard",
  "lan_clipboard_files",
  "lan_pause_transfer",
  "lan_resume_transfer",
  "lan_cancel_transfer",
  "lan_get_history",
  "lan_clear_history",
  "lan_start",
  "lan_stop",
  "lan_pick_files",
  "lan_pick_save_directory",
] as const satisfies readonly CommandName[];

// 编译期守卫：若 CommandMap 新增了命令却忘记登记到 COMMAND_NAMES，这里会报错，强制两者同步。
type MissingFromRuntimeList = Exclude<CommandName, (typeof COMMAND_NAMES)[number]>;
const _commandListIsComplete: MissingFromRuntimeList extends never ? true : MissingFromRuntimeList = true;
void _commandListIsComplete;
