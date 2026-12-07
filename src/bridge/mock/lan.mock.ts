// The LAN domain Mock.
//
// The browser preview has no real LAN capability, so the queries return an empty state, which is a
// legitimate "nothing to preview". Anything that genuinely needs the core network stack - sending
// text, pulling a sync - returns Unsupported outright.
// The remaining actions cannot be reached at all in the preview, where the device list is empty and
// no event is pushed, so they stay as safe no-ops.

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
