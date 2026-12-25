// Floating taskbar speed widget (Windows): polls the shared native /traffic sampler once a
// second and stays on top of the taskbar. Dragging is native (data-tauri-drag-region), and
// the dragged position is remembered on the Rust side (speed_window.rs). The page is
// language-neutral (arrows and units only), so it needs no i18n wiring.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { speedRate } from "../lib/speed-rate";

type Traffic = { running: boolean; uploadSpeed: number; downloadSpeed: number };

const container = document.getElementById("speed")!;
const up = document.getElementById("up")!;
const down = document.getElementById("down")!;
const appWindow = getCurrentWindow();

async function sample() {
  try {
    const traffic = await invoke<Traffic>("connection_traffic");
    const running = traffic.running;
    container.classList.toggle("idle", !running);
    up.textContent = speedRate(running ? traffic.uploadSpeed : 0);
    down.textContent = speedRate(running ? traffic.downloadSpeed : 0);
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
