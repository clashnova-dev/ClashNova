import type { ServiceResult } from "../../lib/quality-services";
// The command contract: every Tauri command's argument keys and return type, declared in one
// place.
//
// This is the single source of truth for calling an IPC command from the frontend: the name, the
// argument shape and the return type are all registered here and type-checked, and business code
// must not scatter invoke's string command names or bare object arguments around. The argument
// keys match the #[tauri::command] function signatures on the src-tauri side exactly -
// respond_incoming's task/accept/dir, for instance.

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

/** Command to { arguments, return }. Arguments of void mean the command takes none. */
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

/** Makes the argument optional at the call site for a command whose arguments are void, and
 * required for every other. */
export type InvokeArgs<C extends CommandName> = CommandArgs<C> extends void ? [] : [CommandArgs<C>];

/**
 * The runtime list of command names, which CI's contract-consistency check runs on: it asserts
 * every command really is registered in src-tauri.
 * This is the only runtime source of command names; the type-level source of truth is still the
 * CommandMap above.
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

// A compile-time guard: a command added to CommandMap but not registered in COMMAND_NAMES fails
// here, which is what keeps the two in step.
type MissingFromRuntimeList = Exclude<CommandName, (typeof COMMAND_NAMES)[number]>;
const _commandListIsComplete: MissingFromRuntimeList extends never ? true : MissingFromRuntimeList = true;
void _commandListIsComplete;
