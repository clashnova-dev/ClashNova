// components/SpeedGauge.vue: a 270° dial whose low rates get as much room as the high ones, drawn on
// a canvas in the units of its 260 × 245 drawing.
import { Canvas, createAnimatedValue, effect, token, untracked, type CanvasRenderingContext2D } from "nsh";

const CX = 130;
const CY = 135;
const R = 104;
const LABEL_R = R - 25;
const NEEDLE = 90;
const START = 225;
const SWEEP = 270;
const TICKS = [0, 5, 10, 50, 100, 250, 500, 750, 1000];
const font = '-apple-system, "Segoe UI", sans-serif';

/** A clock angle (0 is up, clockwise) in the canvas's radians (0 is right). */
const canvasAngle = (degrees: number) => ((degrees - 90) * Math.PI) / 180;
const point = (radius: number, degrees: number) => ({
  x: CX + radius * Math.cos(canvasAngle(degrees)),
  y: CY + radius * Math.sin(canvasAngle(degrees)),
});

/** The part of the dial a rate fills, 0 to 1, evenly spaced between the ticks. */
export function gaugeFraction(value: number): number {
  const rate = Math.min(Math.max(value, 0), TICKS[TICKS.length - 1]);
  const segments = TICKS.length - 1;
  for (let i = 0; i < segments; i++)
    if (rate <= TICKS[i + 1]) return (i + (rate - TICKS[i]) / (TICKS[i + 1] - TICKS[i])) / segments;
  return 1;
}

export const gaugeReading = (value: number) =>
  !Number.isFinite(value) || value <= 0 ? "0" : value >= 100 ? String(Math.round(value)) : value.toFixed(2);

const color = (name: Parameters<typeof token>[0]) => String(token(name));
/** `#rrggbb` with an alpha. */
const faded = (hex: string, alpha: number) =>
  /^#[0-9a-f]{6}$/i.test(hex)
    ? `${hex}${Math.round(alpha * 255)
        .toString(16)
        .padStart(2, "0")}`
    : hex;

/** A gradient from the bottom left to the top right of the arc up to `end`, as the SVG one spans
 * its path's bounds. */
function arcGradient(cx: CanvasRenderingContext2D, end: number) {
  const points = Array.from({ length: 33 }, (_, i) => point(R, START + ((end - START) * i) / 32));
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  const gradient = cx.createLinearGradient(Math.min(...xs), Math.max(...ys), Math.max(...xs), Math.min(...ys));
  gradient.addColorStop(0, "#2b7fff");
  gradient.addColorStop(0.5, "#1fd1d6");
  gradient.addColorStop(1, "#34d399");
  return gradient;
}

export function SpeedGauge(props: { value: number; width: number }) {
  const needle = createAnimatedValue((START * Math.PI) / 180);
  const fill = createAnimatedValue(canvasAngle(START));

  effect(() => {
    const degrees = START + SWEEP * gaugeFraction(props.value);
    untracked(() => {
      void needle.timing((degrees * Math.PI) / 180, { duration: 250 });
      void fill.timing(canvasAngle(degrees), { duration: 250 });
    });
  });

  function draw(cx: CanvasRenderingContext2D, size: { width: number; height: number }) {
    const value = props.value;
    cx.save();
    cx.scale(size.width / 260, size.width / 260);
    cx.lineCap = "round";
    cx.lineWidth = 16;
    cx.strokeStyle = color("line");
    cx.beginPath();
    cx.arc(CX, CY, R, canvasAngle(START), canvasAngle(START + SWEEP));
    cx.stroke();
    if (value > 0) {
      cx.save();
      cx.strokeStyle = arcGradient(cx, START + SWEEP * gaugeFraction(value));
      cx.shadowColor = "rgba(31, 209, 214, 0.25)";
      cx.shadowBlur = 6;
      cx.beginPath();
      cx.arc(CX, CY, R, canvasAngle(START), fill);
      cx.stroke();
      cx.restore();
    }
    cx.fillStyle = color("muted-foreground");
    cx.font = `500 12px ${font}`;
    cx.fontVariantNumeric = "tabular-nums";
    cx.textAlign = "center";
    cx.textBaseline = "middle";
    TICKS.forEach((tick, i) => {
      const at = point(LABEL_R, START + (SWEEP * i) / (TICKS.length - 1));
      cx.fillText(String(tick), at.x, at.y);
    });
    cx.save();
    cx.translate(CX, CY);
    cx.rotate(needle);
    const shade = cx.createLinearGradient(0, -NEEDLE, 0, 0);
    shade.addColorStop(0, color("foreground"));
    shade.addColorStop(1, faded(color("muted-foreground"), 0.15));
    cx.fillStyle = shade;
    cx.beginPath();
    cx.moveTo(-5, 0);
    cx.lineTo(5, 0);
    cx.lineTo(0, -NEEDLE);
    cx.closePath();
    cx.fill();
    cx.restore();
    cx.fillStyle = color("foreground");
    cx.beginPath();
    cx.arc(CX, CY, 9, 0, Math.PI * 2);
    cx.fill();
    cx.textBaseline = "alphabetic";
    cx.font = `650 24px ${font}`;
    cx.fillText(gaugeReading(value), CX, CY + 42);
    cx.fillStyle = color("muted-foreground");
    cx.font = `500 13px ${font}`;
    cx.fontVariantNumeric = "normal";
    cx.fillText("Mbps", CX, CY + 64);
    cx.restore();
  }

  return (
    <Canvas
      draw={draw}
      style={{ width: props.width, height: (props.width * 245) / 260 }}
      accessibilityLabel={`${gaugeReading(props.value)} Mbps`}
    />
  );
}
