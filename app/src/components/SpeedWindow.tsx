// src-tauri/src/speed_window.rs and src/speed/main.ts: Windows cannot show text beside a
// notification area icon, so the live rates get a small window of their own, docked over the
// taskbar. It is the same in every language: arrows and units only.
import { effect, platform, signal, Storage, Text, View } from "nsh";
import { displays, Window, type Display } from "nsh/desktop";
import { speedRate } from "../../../src/lib/speed-rate.ts";
import { system } from "../native.ts";
import { showTraySpeed } from "../stores/preferences.ts";

const width = 136;
const height = 40;
/** Also how the native side finds the window to raise it. */
const title = "ClashNova Speed";
const positionKey = "speedWindowPosition";

type Position = { x: number; y: number };

function parsePosition(text: string | null): Position | null {
  try {
    const { x, y } = JSON.parse(text ?? "null") ?? {};
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  } catch {
    return null;
  }
}

const on = (at: Position, { origin, size }: Display["bounds"]) =>
  at.x >= origin.x && at.x < origin.x + size.width && at.y >= origin.y && at.y < origin.y + size.height;

/** Where the user left it, else at the right end of the taskbar, left of the clock. */
function placement(saved: Position | null): Position {
  const screens = displays();
  // On a display that is gone it could never be dragged back.
  if (saved && screens.some(display => on(saved, display.bounds))) return saved;
  const { origin, size } = (screens.find(display => display.primary) ?? screens[0]).bounds;
  return {
    x: origin.x + Math.max(size.width - width - 260, 0),
    y: origin.y + Math.max(size.height - height - 4, 0),
  };
}

function Rate(props: { arrow: string; tint: string; value: string; idle: boolean }) {
  const text = () =>
    `text-[11px] font-semibold leading-[14px] tabular-nums ${props.idle ? "text-[#9aa1ad]" : "text-[#e8eaf0]"}`;
  return (
    <View class="flex-row justify-between gap-2">
      <Text class={`text-[11px] font-semibold leading-[14px] opacity-75 ${props.tint}`}>{props.arrow}</Text>
      <Text class={text()}>{props.value}</Text>
    </View>
  );
}

function Rates() {
  // Null: the reading failed, so no number stands in for it.
  const sample = signal<{ up: number; down: number; running: boolean } | null>({ up: 0, down: 0, running: false });
  effect(() => {
    let stopped = false;
    const read = () =>
      system.traffic().then(
        ({ running, uploadSpeed, downloadSpeed }) => {
          if (!stopped) sample.set({ running, up: running ? uploadSpeed : 0, down: running ? downloadSpeed : 0 });
        },
        () => {
          if (!stopped) sample.set(null);
        }
      );
    void read();
    const reading = setInterval(() => void read(), 1000);
    const raising = setInterval(() => void system.raiseWindow(title).catch(() => {}), 5000);
    return () => {
      stopped = true;
      clearInterval(reading);
      clearInterval(raising);
    };
  });
  const value = (key: "up" | "down") => {
    const now = sample();
    return now ? speedRate(now[key]) : "—";
  };
  return (
    <View
      class="size-full justify-center gap-px rounded-[8px] bg-[#1c1e24db] px-2.5 py-[3px]"
      desktop={{ windowDrag: true }}
    >
      <Rate arrow="↑" tint="text-[#7aa2ff]" value={value("up")} idle={!sample()?.running} />
      <Rate arrow="↓" tint="text-[#5ad08a]" value={value("down")} idle={!sample()?.running} />
    </View>
  );
}

export function SpeedWindow() {
  // Undefined until storage has answered, so the window does not open and then jump.
  const saved = signal<Position | null | undefined>(undefined);
  if (platform.os === "windows") void Storage.getItem(positionKey).then(text => saved.set(parsePosition(text)));
  const shown = () => platform.os === "windows" && showTraySpeed() && saved() !== undefined && displays().length > 0;
  return (
    <Window
      id="speed"
      kind="popup"
      title={title}
      open={shown()}
      defaultSize={{ width, height }}
      defaultPosition={shown() ? placement(saved() ?? null) : undefined}
      transparent
      shadow={false}
      activate={false}
      closable={false}
      closeOnEscape={false}
      closeOnBlur={false}
      // Kept here: the framework's own restore would move a window that sits on the taskbar.
      onBoundsChange={({ bounds }) => {
        saved.set(bounds.origin);
        void Storage.setItem(positionKey, JSON.stringify(bounds.origin));
      }}
    >
      {Rates}
    </Window>
  );
}
