// Floating taskbar speed widget (Windows): polls the shared native /traffic sampler once a
// second and stays on top of the taskbar. Dragging is native (data-tauri-drag-region), and
// the dragged position is remembered on the Rust side (speed_window.rs). The page is
// language-neutral (arrows and units only), so it needs no i18n wiring.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

type Traffic = { running: boolean; uploadSpeed: number; downloadSpeed: number };

const container = document.getElementById("speed")!;
const up = document.getElementById("up")!;
const down = document.getElementById("down")!;
const appWindow = getCurrentWindow();

function rate(value: number): string {
  if (value < 1024) return `${Math.round(value)} B/s`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(value < 10240 ? 1 : 0)} KB/s`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB/s`;
  return `${(value / 1024 ** 3).toFixed(1)} GB/s`;
}

async function sample() {
  try {
    const traffic = await invoke<Traffic>("connection_traffic");
    const running = traffic.running;
    container.classList.toggle("idle", !running);
    up.textContent = rate(running ? traffic.uploadSpeed : 0);
    down.textContent = rate(running ? traffic.downloadSpeed : 0);
  } catch {
    container.classList.add("idle");
    up.textContent = "—";
    down.textContent = "—";
  }
}

void sample();
setInterval(() => void sample(), 1000);
// The taskbar is itself a topmost window: clicking it pushes this widget underneath.
// Re-asserting always-on-top keeps the "embedded in the taskbar" illusion alive.
setInterval(() => void appWindow.setAlwaysOnTop(true).catch(() => {}), 5000);
