// The one window and the way out. The window is hidden rather than closed, and brought back by the
// tray, a shortcut or a second launch; quitting stops the core and gives the network back first.
import { Application, type WindowRef } from "nsh/desktop";
import { system } from "../native.ts";

let main: WindowRef | undefined;
export const setMainWindow = (window: WindowRef) => (main = window);

export function showWindow() {
  main?.show();
  main?.focus();
}

export const hideWindow = () => main?.hide();

export function toggleWindow() {
  const state = main?.state();
  if (state?.visible && state.focused) hideWindow();
  else showWindow();
}

let quitting = false;
async function leave(how: () => void) {
  if (quitting) return;
  quitting = true;
  try {
    await system.shutdown();
  } finally {
    how();
  }
}

export const quit = () => leave(() => Application.quit());
/** Quits as `quit` does, and starts the app again once it has gone. */
export const restart = () => leave(() => Application.restart());
