// Global shortcuts (src-tauri/src/shortcuts.rs of the Tauri shell): registered with the system while
// enabled, kept in the file both shells read.
import { batch, signal } from "nsh";
import { GlobalShortcut } from "nsh/desktop";
import { msg, type MessageKey, type Text } from "../../../src/i18n/index.ts";
import { shortcuts as file, type ShortcutConfig } from "../native.ts";
import { trayAction } from "../services/tray.ts";
import { toggleWindow } from "../services/window.ts";

export type ShortcutField = "showWindow" | "toggleConnection" | "toggleRoute";
export const shortcutFields: { key: ShortcutField; label: MessageKey }[] = [
  { key: "showWindow", label: "shortcuts.showHideWindow" },
  { key: "toggleConnection", label: "shortcuts.connectDisconnect" },
  { key: "toggleRoute", label: "shortcuts.switchRuleGlobalMode" },
];

const actions: Record<ShortcutField, () => void> = {
  showWindow: toggleWindow,
  toggleConnection: () => void trayAction("toggle-connection"),
  toggleRoute: () => void trayAction("toggle-route"),
};

const defaults: ShortcutConfig = {
  enabled: false,
  showWindow: "CommandOrControl+Shift+A",
  toggleConnection: "CommandOrControl+Shift+X",
  toggleRoute: "CommandOrControl+Shift+M",
};

export const saved = signal<ShortcutConfig>(defaults);
export const draft = signal<ShortcutConfig>(defaults);
export const ready = signal(false);
export const saving = signal(false);
export const shortcutError = signal<Text>("");
/** Whether the saved shortcuts are registered now. */
export const registered = signal(false);

export const setDraft = <K extends keyof ShortcutConfig>(key: K, value: ShortcutConfig[K]) =>
  draft.set({ ...draft(), [key]: value });
export const dirty = () => JSON.stringify(saved()) !== JSON.stringify(draft());
export const status = (): MessageKey =>
  registered()
    ? "shortcuts.shortcutsAreActive"
    : saved().enabled
      ? "shortcuts.shortcutsAreNotActive"
      : "shortcuts.shortcutsAreDisabled";

const modifierNames: Record<string, string> = {
  commandorcontrol: "mod",
  cmdorctrl: "mod",
  control: "ctrl",
  ctrl: "ctrl",
  super: "cmd",
  command: "cmd",
  cmd: "cmd",
  alt: "alt",
  option: "alt",
  shift: "shift",
};

/** An accelerator of the settings file (`Control+Alt+KeyA`) as NSH spells a keystroke (`ctrl+alt+a`). */
export function keystroke(accelerator: string): string {
  const parts = accelerator.split("+").map(part => part.trim());
  const key = parts.pop()!.replace(/^(Key|Digit)(?=.$)/i, "");
  return [...parts.map(part => modifierNames[part.toLowerCase()] ?? part.toLowerCase()), key.toLowerCase()].join("+");
}

/** Registers `config`; returns the accelerator the system refused, having given back the rest. */
async function register(config: ShortcutConfig): Promise<string> {
  GlobalShortcut.unregisterAll();
  registered.set(false);
  if (!config.enabled) return "";
  for (const { key } of shortcutFields) {
    if (!config[key]) continue;
    if (!(await GlobalShortcut.register(keystroke(config[key]), actions[key]))) {
      GlobalShortcut.unregisterAll();
      return config[key];
    }
  }
  registered.set(true);
  return "";
}

const refused = (shortcut: string) => msg("native.shortcutUnavailable", { shortcut });

export async function loadShortcuts() {
  try {
    const { config, error } = await file.load();
    batch(() => {
      saved.set(config);
      draft.set(config);
      shortcutError.set(error ?? "");
    });
    const failed = error ? "" : await register(config);
    if (failed) shortcutError.set(refused(failed));
    ready.set(true);
  } catch (error) {
    shortcutError.set(String(error));
  }
}

/** While a field records, the combinations must reach it rather than act. */
export async function setRecording(recording: boolean) {
  if (!ready()) return;
  if (recording) {
    GlobalShortcut.unregisterAll();
    registered.set(false);
    return;
  }
  const failed = await register(saved());
  if (failed) shortcutError.set(refused(failed));
}

export async function saveShortcuts() {
  if (!ready() || saving() || !dirty()) return;
  const next = draft();
  batch(() => {
    saving.set(true);
    shortcutError.set("");
  });
  try {
    await file.check(next);
    const failed = await register(next);
    if (failed) throw refused(failed);
    await file.save(next);
    saved.set(next);
  } catch (error) {
    // What was saved stays in force.
    await register(saved());
    shortcutError.set(error instanceof Error ? error.message : (error as Text));
  } finally {
    saving.set(false);
  }
}
