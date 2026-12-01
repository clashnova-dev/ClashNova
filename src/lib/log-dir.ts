import { invoke } from "@tauri-apps/api/core";

const native = () => "__TAURI_INTERNALS__" in window;

/** Absolute path of the directory holding this app's config and local logs; empty in the browser preview. */
export async function logDirectory(): Promise<string> {
  if (!native()) return "";
  return invoke<string>("log_directory");
}

/** Open that directory in the system file manager. */
export async function openLogDirectory(): Promise<void> {
  if (!native()) return;
  await invoke("open_log_directory");
}
