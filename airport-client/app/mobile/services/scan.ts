// The host's camera screen (ios/App/ScanViewController.swift). Which code will do is decided here.
import { host } from "nsh";

export interface ScanTexts {
  title: string;
  hint: string;
  /** Shown in place of the picture when the camera may not be used, or cannot be. */
  denied: string;
  failed: string;
}

/** Shows the camera until `accept` takes a code (its value is the answer) or the user goes back
 * (null). */
export async function scan<T>(texts: ScanTexts, accept: (code: string) => T | null): Promise<T | null> {
  let taken: T | null = null;
  const stop = host.on("app.scanCode", code => {
    if (taken !== null) return;
    taken = accept(String(code));
    if (taken !== null) void host.call("app.scanClose");
  });
  try {
    await host.call("app.scan", { ...texts }, { timeout: 0 });
  } finally {
    stop();
  }
  return taken;
}
